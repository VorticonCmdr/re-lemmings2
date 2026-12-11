/**
 * Random but plausible inputs, written into the EMULATOR's memory (h.sync() then copies them
 * to the JS world). Every generator takes the harness `h` and an rng from makeRng(seed), so a
 * failing case is reproducible from its seed and case number.
 */
import { SHARED_SEG } from './machine.js'
import { LEMMING_SIZE, L } from '../../../../src/game/lemmings/record.js'
import { TransitionLemmState } from '../../../../src/game/lemmings/transition.js'
import { parseAsm } from './asm.js'
import { sanitizeLevel, sanitizeSlots, fixRopes } from './hubs-gen.js'

export function makeRng(seed) {
  let s = (seed >>> 0) || 0x9e3779b9
  const next = () => {
    // xorshift32
    s ^= s << 13; s >>>= 0
    s ^= s >>> 17
    s ^= s << 5; s >>>= 0
    return s
  }
  return {
    u32: next,
    int: (n) => next() % n,
    range: (a, b) => a + (next() % (b - a + 1)),
    pick: (arr) => arr[next() % arr.length],
    chance: (p) => next() / 0x100000000 < p,
    /** a 16-bit value biased towards edge cases */
    word: () => (next() % 8 === 0 ? [0, 1, 0x7fff, 0x8000, 0xffff, 0xfffe][next() % 6] : next() & 0xffff),
  }
}

/** Stable seed from a string (test name). */
export function seedOf(str) {
  let x = 0x811c9dc5
  for (let i = 0; i < str.length; i++) { x ^= str.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0 }
  return x
}

const w16 = (h, off, v) => h.cpu.write16(SHARED_SEG, off, v)
const w8 = (h, off, v) => { h.emuShared[off & 0xffff] = v & 0xff }
const r16 = (h, off) => h.cpu.read16(SHARED_SEG, off)

// ------------------------------------------------------------------ terrain (PMASK)

/**
 * Fills the PMASK bitmap with a terrain scene and sets the row stride. Kinds: 'noise' (density
 * 0..255), 'height' (a height-field ground with steps of 1..8 px, walls, gaps, overhang noise).
 * `stride` forces the row stride (default: a random one, incl. odd sizes).
 * Returns {stride, ground(x) | null} for picking interesting lemming positions.
 */
export function fillTerrain(h, rng, kind, stride) {
  stride ??= rng.pick([0x28, 0x50, 0xa0, 0xa2, 0x140, rng.range(1, 0x200)])
  w16(h, h.at.PMASK, stride)
  const pm = h.emuPmask
  if (kind === 'noise') {
    const d = rng.int(256)
    for (let i = 0; i < 0x10000; i++) {
      let b = 0
      const r = rng.u32()
      for (let k = 0; k < 8; k++) if (((r >>> (k * 4)) & 0xf) * 16 < d) b |= 1 << k
      pm[i] = b
    }
    return { stride, ground: null }
  }
  pm.fill(0)
  const width = stride * 8
  const rows = Math.floor(0x10000 / stride)
  const ground = new Int32Array(width)
  let y = rng.range(10, Math.max(11, rows - 10))
  for (let x = 0; x < width;) {
    const run = rng.range(1, 24)
    const r = rng.int(10)
    if (r < 4) y += rng.range(-8, 8) // ledge 1..8
    else if (r === 4) y -= rng.range(9, 30) // wall
    else if (r === 5) y += rng.range(9, 80) // drop
    y = Math.max(6, Math.min(rows - 1, y))
    const gap = rng.chance(0.08)
    for (let k = 0; k < run && x < width; k++, x++) ground[x] = gap ? rows + 100 : y
  }
  const set = (x, yy) => { const o = (stride * yy + (x >> 3)) & 0xffff; pm[o] |= 0x80 >> (x & 7) }
  for (let x = 0; x < width; x++) {
    for (let yy = ground[x]; yy < Math.min(rows, ground[x] + rng.range(3, 40)); yy++) set(x, yy)
  }
  for (let i = rng.int(200); i > 0; i--) { // floating bits and overhangs
    const x = rng.int(width)
    const yy = rng.int(rows)
    for (let k = rng.range(1, 12); k > 0; k--) set(Math.min(width - 1, x + k), yy)
  }
  return { stride, ground: (x) => ground[x] ?? rows }
}

/** A random lemming position: near the ground surface when a height field exists, else anywhere (incl. wrap edges). */
export function pickPos(rng, terrain) {
  const width = terrain.stride * 8
  if (terrain.ground && rng.chance(0.85)) {
    const x = rng.chance(0.03) ? rng.pick([0, 1, width - 1, width - 2]) : rng.int(width)
    const y = Math.min(0xffff, Math.max(0, terrain.ground(x) + rng.range(-9, 9)))
    return { x, y }
  }
  if (rng.chance(0.05)) return { x: rng.pick([0, 1, 7, 8, 0xfffe, 0xffff]), y: rng.pick([0, 1, 2, 3, 4, 5, 0xfffe, 0xffff]) }
  return { x: rng.int(0x10000), y: rng.int(0x10000) }
}

/**
 * pickPos kept to positions a real level can have: x < 8000h except a few left-edge wraps
 * (FF71h..FFFFh), y < 7F00h. Beyond that the original runs into its unbounded paths
 * (StampAttractorZone walks ~64K cells for x in 8080h..FF70h, the traces step by signed
 * compares and walk the long way round across 7FFFh/8000h) - never reached in the game, where
 * CheckLemmingTerrainTriggers removes lemmings outside ClipBounds.
 */
export function sanePos(rng, terrain) {
  const p = pickPos(rng, terrain)
  if (p.x >= 0x8000) p.x = rng.chance(0.1) ? rng.range(0xff71, 0xffff) : p.x & 0x3fff
  if (p.y >= 0x7f00) p.y &= 0x3fff
  return p
}

// ------------------------------------------------------------------ lemmings

const ABILITY_BITS = [0x40, 0x80, 0x100, 0x200, 0x400, 0x800, 0x1000, 0x2000, 0x4000, 0x8000]

/**
 * Writes a random record at slot i (all 42h bytes random, then x, y, dir, state, ability flags,
 * [22h] byte, fallDist, and an animation pointer into h.animSeg); returns si.
 */
export function randomLemming(h, rng, i, { x, y, state, fallDist } = {}) {
  const si = h.lemmingSi(i)
  for (let k = 0; k < LEMMING_SIZE; k++) h.emuShared[(si + k) & 0xffff] = rng.int(256)
  w16(h, si + L.x, x)
  w16(h, si + L.y, y)
  w16(h, si + L.dir, rng.chance(0.95) ? rng.pick([1, 0xffff]) : rng.int(0x10000))
  if (state !== undefined) w16(h, si + L.state, state)
  let flags = 0
  for (const b of ABILITY_BITS) if (rng.chance(0.15)) flags |= b
  w16(h, si + L.flags, flags)
  h.emuShared[(si + L.vx) & 0xffff] = rng.pick([0, 0, 1, rng.int(256)])
  w16(h, si + L.fallDist, fallDist ?? rng.pick([0, 0x0d, 0x0e, 0x0f, 0x10, 0x3e, 0x3f, 0x40, 0x41, 0x61, 0x62, 0x63, 0x64, 0x65, 0xfffe, rng.int(0x10000)]))
  if (rng.chance(0.9)) { w16(h, si + L.anim, rng.int(0x8000) * 2); w16(h, si + L.anim + 2, h.animSeg) }
  return si
}

/**
 * A lemming "as the game would have it" in `state`: a random record (randomLemming) that is
 * then switched into the state by the ORIGINAL TransitionLemmState on the emulator (tick path,
 * ProcessBusy = FFh, harness stubs suspended), so the activation routine and
 * LoadLemmStateInit set up the per-state fields (sprite, hot spot, frame, scratch fields,
 * claimed object slots ...). `regs` are the caller's other registers TransitionLemmState
 * passes to the activation ({di, cx}: the object of 92/110/129/130/137/138, the animation id
 * of 138). If the activation refuses or goes elsewhere, the state is forced and
 * LoadLemmStateInit runs alone - unless `strict`, which leaves the lemming as the original
 * left it (refused: still in `from`; went elsewhere: in that state). Then:
 *   frame: 'init' keeps the initial frame, 'random' (default: half of the cases, never with
 *   `strict`) picks one in 0..frameCount of the animation; fields: {offset: word} overrides.
 * Returns si; `h.lastMake` = {si, ok, state} (ok: the activation accepted into `state`).
 */
export function makeLemming(h, rng, i, { state = 0, x, y, from, frame, fields, fallDist, regs = {}, strict = false } = {}) {
  const si = randomLemming(h, rng, i, { x, y, state: from ?? rng.pick([0, 0, 0, 0x40, 0x41]), fallDist })
  w16(h, si + L.anim + 2, h.animSeg)
  const ok = transitionOnEmu(h, si, state, regs)
  if (!ok && !strict) {
    w16(h, si + L.state, state)
    h.withoutStubs(() => { try { h.callEmu(0x7d52, { si, dx: 0 }) } catch { /* keep the random fields */ } })
  }
  if (!strict) w16(h, si + L.state, state)
  if (frame === 'random' || (frame === undefined && !strict && rng.chance(0.5))) {
    const count = h.cpu.read16(r16(h, si + L.anim + 2), r16(h, si + L.anim)) & 0xff
    w8(h, si + L.frame, count ? rng.int(count + 1) : rng.int(256))
  } else if (typeof frame === 'number') w8(h, si + L.frame, frame)
  for (const [off, v] of Object.entries(fields ?? {})) w16(h, si + Number(off), v)
  h.lastMake = { si, ok, state: r16(h, si + L.state) }
  return si
}

/**
 * The ORIGINAL TransitionLemmState(bx) on the emulator (tick path unless `click`), harness stubs
 * suspended; true when it accepted and the lemming is in `bx` now.
 */
function transitionOnEmu(h, si, bx, regs = {}, click = false) {
  const busy = h.emuShared[h.at.ProcessBusy]
  h.emuShared[h.at.ProcessBusy] = click ? 0 : 0xff
  let ok = false
  h.withoutStubs(() => {
    try {
      const cpu = h.callEmu(0x7bd8, { ...regs, si, bx })
      ok = !cpu.cf && r16(h, si + L.state) === bx
    } catch { ok = false }
  })
  h.emuShared[h.at.ProcessBusy] = busy
  return ok
}

/** Permanent ability bits the panel grants (flags +12h), without the transient 800h/8000h. */
const PERMANENT_ABILITIES = [0x40, 0x80, 0x100, 0x200, 0x400, 0x1000, 0x2000, 0x4000]

/**
 * A lemming as the game makes one, for multi-tick runs: the record as InitALemming releases it
 * (zeroed, position, facing +1/-1, state 0 -> TransitionLemmState(40h), falling), sometimes
 * already a walker (TransitionLemmState(0)), with some permanent abilities, then - if `state`
 * is given - TransitionLemmState(state, regs) by a panel click (ProcessBusy = 0) or a tick
 * transition (FFh). Every step runs the ORIGINAL on the emulator; nothing is forced: a refusal
 * leaves the lemming walking/falling, an activation that goes elsewhere leaves it there.
 * `dual`: the JS world must equal the emulator's memory on entry (h.sync()); every write and
 * every TransitionLemmState then runs on BOTH sides with the installed stubs (a differential
 * test of the transitions - check h.memDiff()/h.calls() afterwards). Without it the harness
 * stubs are suspended and only the emulator runs. Returns {si, ok, state}.
 */
export function spawnLemming(h, rng, i, { x, y, state, regs = {}, click, dual = false } = {}) {
  const si = h.lemmingSi(i)
  const W = h.world
  const both16 = (off, v) => { w16(h, off, v); if (dual) W.wr16(off, v) }
  const both8 = (off, v) => { w8(h, off, v); if (dual) W.wr8(off, v) }
  const transition = (bx, rg, clk) => {
    if (!dual) return transitionOnEmu(h, si, bx, rg, clk)
    both8(h.at.ProcessBusy, clk ? 0 : 0xff)
    const cpu = h.callEmu(0x7bd8, { ...rg, si, bx })
    const cf = TransitionLemmState(W, si, bx, rg)
    if (cf !== cpu.cf) throw new Error(`spawnLemming: TransitionLemmState(${bx.toString(16)}) CF emu ${cpu.cf} js ${cf}`)
    return !cf && r16(h, si + L.state) === bx
  }
  for (let k = 0; k < LEMMING_SIZE; k += 2) both16(si + k, 0)
  both16(si + L.x, x)
  both16(si + L.y, y)
  both16(si + L.dir, rng.pick([1, 0xffff]))
  both16(si + L.anim, rng.int(0x8000) * 2)
  both16(si + L.anim + 2, h.animSeg)
  transition(0x40, {}, false)
  let flags = r16(h, si + L.flags)
  for (const b of PERMANENT_ABILITIES) if (rng.chance(0.08)) flags |= b
  both16(si + L.flags, flags)
  if (rng.chance(0.7)) transition(0, {}, false)
  let ok = true
  if (state !== undefined) ok = transition(state, regs, click ?? rng.chance(0.5))
  return { si, ok, state: r16(h, si + L.state) }
}

// ------------------------------------------------------------------ globals

/**
 * Animation data: small frame counts everywhere in h.animSeg (word per even offset), 0..maxFrames-1
 * (minFrames..maxFrames-1+minFrames with `minFrames`; real animations have at least one frame).
 */
export function fillAnimations(h, rng, maxFrames = 24, minFrames = 0) {
  for (let i = 0; i < 0x10000; i += 2) h.cpu.write16(h.animSeg, i, rng.int(maxFrames) + minFrames)
}

/** Random values for the globals the lemming code reads (PROCESS variables, CurrentStyle, DRAW, ...). */
export function randomGlobals(h, rng) {
  const { at } = h
  const S = h.emuShared
  S[at.ProcessBusy] = rng.chance(0.8) ? 0xff : rng.pick([0, 1])
  w16(h, at.CurrentStyle, rng.int(12))
  w16(h, at.FXNumber, rng.int(0x10000))
  for (let k = 0; k < 8; k += 2) w16(h, at.DRAW + k, rng.int(0x10000))
  S[at.TransitionCategory] = rng.int(256)
  for (let k = 0; k < 3; k++) S[at.SkillCooldownFlags + k] = rng.int(2)
  w16(h, at.RandomSeed, rng.int(0x10000))
  w16(h, at.SpareBlockSeg, h.blockSeg)
  S[at.FanPower] = rng.pick([0, 0, rng.int(256)])
  for (let k = 0; k < 4; k += 2) w16(h, at.FanVector + k, rng.pick([0, rng.range(0, 0x20), (-rng.range(1, 0x20)) & 0xffff, rng.int(0x10000)]))
  // FanPower is a dword (its high word overlaps FanVector's first): the game keeps the high
  // word 0 - a non-zero one makes the FanDrift* DIVs overflow (#DE, a crash in the original)
  w16(h, at.FanPower + 2, 0)
  for (let k = 0; k < 6; k += 2) w16(h, at.ObjMotionParams + k, rng.pick([rng.range(0, 0x40), rng.int(0x10000)]))
  // LemmingLoadList: 1..40 entries with ids 0..8Ah, some duplicates, far pointers into animSeg
  const n = rng.range(1, 40)
  S[at.LemmingLoadList] = n
  for (let k = 0; k < n; k++) {
    const o = at.LemmingLoadList + 1 + k * 5
    S[o] = rng.chance(0.3) ? rng.pick([0, 0x29, 0x40, 0x42, 0x5e, 0x5f, 0x6b, 0x12, 0x2a]) : rng.int(0x8b)
    w16(h, o + 1, rng.int(0x8000) * 2)
    w16(h, o + 3, h.animSeg)
  }
}

// ------------------------------------------------------------------ level: map cells, objects

/**
 * A level's collision world: MAP geometry (one of L2's MapSizeTable sizes, or `width`/`height`),
 * the row/column tables built by the ORIGINAL L2.RKO SetUpMapTable, random map cells in
 * h.mapSeg (MapCell: classes 0 / object trigger (800h) / terrain (1000h: exit, water, ice) /
 * clickable, attractor bit 2000h, trigger sub-cells, CollIndex numbers), ObjList records
 * (LevelObj + ObjectPiece parts), CollIndex entries (collType 0..12), the valve and teleporter
 * lists, ClipBounds and the Blocker field map. Returns {width, height, objects: [record offsets]}.
 */
export function randomLevel(h, rng, { width, height } = {}) {
  const { at } = h
  const l2 = h.machine.modules.L2
  if (!width) {
    const tbl = parseAsm('L2.asm').labelOff.get('MapSizeTable')
    const k = rng.int(7)
    width = h.cpu.read16(l2.codeSeg, tbl + k * 6)
    height = h.cpu.read16(l2.codeSeg, tbl + k * 6 + 2)
  }
  const M = at.MAP
  w16(h, M + 0x04, width)
  w16(h, M + 0x06, height)
  w16(h, M + 0x0a, 0)
  w16(h, M + 0x0c, h.mapSeg)
  h.withoutStubs(() => h.callEmu(['L2', parseAsm('L2.asm').labelOff.get('SetUpMapTable')], {}, true))
  w16(h, M + 0x14, 0)
  w16(h, M + 0x16, 0)
  w16(h, M + 0x18, Math.max(0, width - 0x140))
  w16(h, M + 0x1a, Math.max(0, height - 0xa0))
  // ClipBounds as InitProcess computes them (right, left, bottom, top), sometimes random
  const cb = at.ClipBounds
  if (rng.chance(0.9)) {
    w16(h, cb, r16(h, M + 0x18) + 0x150); w16(h, cb + 2, r16(h, M + 0x14) + 0x10)
    w16(h, cb + 4, r16(h, M + 0x1a) + 0xb8); w16(h, cb + 6, r16(h, M + 0x16) + 0x10)
  } else for (let k = 0; k < 8; k += 2) w16(h, cb + k, rng.int(0x10000))

  // ObjList records
  const objects = []
  let p = at.ObjList
  const nObj = rng.range(0, 24)
  for (let k = 0; k < nObj; k++) {
    const parts = rng.range(1, 4)
    const size = 0x16 + parts * 8
    if (p + size > at.ObjList + 0xf00) break
    w16(h, p, parts)
    w16(h, p + 2, size)
    w16(h, p + 4, rng.pick([0, 1, 2, 7, 10, 13, 15, rng.int(0x20)]))
    for (let f = 6; f < 0x16; f += 2) w16(h, p + f, rng.pick([0, 1, 2, rng.range(0, 0x20), rng.int(0x10000)]))
    for (let q = 0; q < parts; q++) {
      const o = p + 0x16 + q * 8
      w16(h, o, rng.int(width)); w16(h, o + 2, rng.int(height))
      w16(h, o + 4, rng.int(0x10000)); w16(h, o + 6, rng.range(0, 20))
    }
    objects.push(p)
    p += size
  }
  w16(h, at.pObjList, p)
  // CollIndex: object + collision class (CollisionClassJumpTable index 0..12)
  const nColl = objects.length ? rng.range(1, 64) : 0
  for (let k = 0; k < 64; k++) {
    w16(h, at.CollIndex + k * 4, objects.length ? rng.pick(objects) : 0)
    w16(h, at.CollIndex + k * 4 + 2, rng.chance(0.95) ? rng.int(13) : rng.int(0x10000))
  }
  w16(h, at.wCollNum, nColl)
  w16(h, at.pCollIndex, at.CollIndex + nColl * 4)
  // valves / teleporters: up to 10 object pointers each, then the count and cursor
  for (const [base, n, ptr] of [[at.ValveBase, at.nValve, at.pValve], [at.TeleporterBase, at.nTeleporter, at.pTeleporter]]) {
    const c = objects.length ? rng.range(0, 10) : 0
    for (let k = 0; k < 10; k++) w16(h, base + k * 2, k < c ? rng.pick(objects) : 0)
    w16(h, n, c)
    w16(h, ptr, base + 2 * c)
  }
  // map cells (big-endian words): flags (word 0), class + tile (word 1)
  const rowBytes = r16(h, M + 0x08)
  const mem = h.emuFar[h.mapSeg]
  const cells = (height >> 3) * rowBytes
  mem.fill(0)
  for (let o = 0; o < cells && o < 0x10000; o += 4) {
    const r = rng.int(100)
    let cls = 0
    let sub = rng.int(64)
    if (r < 10) { cls = 0x0800; sub = rng.int(Math.max(1, nColl)) } // object trigger -> CollIndex entry
    else if (r < 25) { cls = 0x1000; sub = rng.chance(0.9) ? rng.int(3) : rng.int(64) } // exit / water / ice
    else if (r < 28) cls = 0x1800
    let w0 = (sub << 6) | rng.pick([0, 0, rng.int(64)]) // + trigger sub-cell bits
    if (rng.chance(0.15)) w0 |= 0x2000 // attractor zone
    if (rng.chance(0.1)) w0 |= 0x4000 // background
    if (rng.chance(0.05)) w0 |= 0x1000 // steel
    const w1 = cls | rng.int(0x400) | (rng.chance(0.2) ? rng.int(0x10000) & 0xe000 : 0)
    mem[o] = w0 >> 8; mem[o + 1] = w0 & 0xff; mem[o + 2] = w1 >> 8; mem[o + 3] = w1 & 0xff
  }
  randomBlockerMap(h, rng)
  return { width, height, objects }
}

/** Blocker field map (SpareBlockSeg, 148h bytes per row of 4x4 px): mostly 0, some 1/2/3 fields. */
export function randomBlockerMap(h, rng) {
  w16(h, h.at.SpareBlockSeg, h.blockSeg)
  const mem = h.emuFar[h.blockSeg]
  mem.fill(0)
  for (let n = rng.int(40); n > 0; n--) {
    const o = rng.int(0x10000 - 0x148 * 3 - 3)
    for (let r = 0; r < 3; r++) { mem[o + r * 0x148] = 1; mem[o + r * 0x148 + 1] = 3; mem[o + r * 0x148 + 2] = 2 }
  }
}

// ------------------------------------------------------------------ chains, object slots, ropes, splashes

/** ChainCount chains of 4..9 segments at ChainBase (ProcChain/ProcChainSeg), some segments carrying a lemming. */
export function randomChains(h, rng, { width = 0x2a0, height = 0x150 } = {}) {
  const { at } = h
  const count = rng.range(0, 5)
  w16(h, at.ChainCount, count)
  for (let c = 0; c < 5; c++) {
    const b = at.ChainBase + c * 0x146
    for (let k = 0; k < 0x146; k += 2) w16(h, b + k, rng.int(0x10000))
    if (c >= count) { w16(h, b + 0x18, 0); continue }
    const ax = rng.int(width)
    const ay = rng.int(height)
    const segs = rng.range(4, 9)
    const len = segs * 0x0c
    w16(h, b, ax); w16(h, b + 2, ay)
    w16(h, b + 4, ax + len); w16(h, b + 6, ay + 0x0c + len); w16(h, b + 8, ax - len); w16(h, b + 0x0a, ay + 0x0c)
    w16(h, b + 0x12, segs)
    w16(h, b + 0x14, rng.range(4, 0x47))
    w16(h, b + 0x18, at.ObjList)
    for (let s = 0; s < 9; s++) {
      const o = b + 0x38 + s * 0x1e
      w16(h, o, ax + rng.range(-len, len)); w16(h, o + 2, ay + s * 0x0c)
      w16(h, o + 0x12, rng.int(0x80) * 4)
      w16(h, o + 0x1c, rng.chance(0.2) ? h.lemmingSi(rng.int(100)) : 0)
    }
  }
}

/** The 10 ObjSlots (ProcObjSlot): state 0..4, objType 1..6, positions, velocities, directions. */
export function randomObjSlots(h, rng, { width = 0x2a0, height = 0x150 } = {}) {
  for (let k = 0; k < 10; k++) {
    const o = h.at.ObjSlots + k * 0x20
    const st = rng.pick([0, 0, 1, 2, 3, 4])
    w16(h, o, rng.int(width)); w16(h, o + 2, rng.int(height))
    w16(h, o + 4, rng.int(width * 8)); w16(h, o + 6, rng.int(height * 8))
    w16(h, o + 8, rng.range(-0x40, 0x40) & 0xffff); w16(h, o + 0x0a, rng.range(-0x40, 0x40) & 0xffff)
    for (let f = 0x0c; f < 0x18; f += 2) w16(h, o + f, rng.pick([0, 1, 0xffff, rng.range(0, 8), rng.int(0x10000)]))
    w16(h, o + 0x18, rng.int(32))
    w16(h, o + 0x1a, st)
    w16(h, o + 0x1c, rng.pick([st, 5, rng.int(6)]))
    w16(h, o + 0x1e, rng.range(1, 6))
  }
}

/** The 2 RopeSlots (ProcRope): state 0..2, point lists with a consistent count/write pointer, head slot. */
export function randomRopes(h, rng, { width = 0x2a0, height = 0x150 } = {}) {
  for (let k = 0; k < 2; k++) {
    const o = h.at.RopeSlots + k * 0x10e
    const count = rng.range(0, 64)
    w16(h, o, rng.int(3))
    w16(h, o + 2, rng.int(width)); w16(h, o + 4, rng.int(height))
    w16(h, o + 6, count); w16(h, o + 8, rng.range(count, 64))
    w16(h, o + 0x0a, o + 0x0e + count * 4)
    w16(h, o + 0x0c, h.at.ObjSlots + rng.int(10) * 0x20)
    for (let p = 0; p < 64; p++) { w16(h, o + 0x0e + p * 4, rng.int(width)); w16(h, o + 0x10 + p * 4, rng.int(height)) }
  }
}

/** The 6 SplashSlots (ProcSplash). */
export function randomSplashes(h, rng) {
  for (let k = 0; k < 6; k++) {
    const o = h.at.SplashSlots + k * 6
    w8(h, o, rng.int(2)); w8(h, o + 1, rng.int(9)); w16(h, o + 2, rng.int(0x2a0)); w16(h, o + 4, rng.int(0x150))
  }
}

/** CURSOR (CursorVars): screen and map position. */
export function randomCursor(h, rng, { width = 0x2a0, height = 0x150 } = {}) {
  const c = h.at.CURSOR
  w16(h, c, rng.int(0x140)); w16(h, c + 2, rng.int(0xc8))
  w16(h, c + 4, rng.chance(0.9) ? rng.int(width) : rng.int(0x10000)); w16(h, c + 6, rng.chance(0.9) ? rng.int(height) : rng.int(0x10000))
}

/**
 * A whole scene: terrain, globals, level (map/objects/blocker map), chains, object slots,
 * ropes, splashes, cursor. opts.terrain: 'height' | 'noise' (default: 3 of 4 height);
 * opts.level: false to skip the level part (it keeps the previous one).
 * Returns {terrain, level}.
 */
export function randomScene(h, rng, opts = {}) {
  const level = opts.level === false ? null : randomLevel(h, rng, opts)
  const width = level?.width ?? r16(h, h.at.MAP + 4)
  const height = level?.height ?? r16(h, h.at.MAP + 6)
  const kind = opts.terrain ?? (rng.chance(0.75) ? 'height' : 'noise')
  const terrain = fillTerrain(h, rng, kind, rng.chance(0.7) ? width >> 3 : undefined)
  randomGlobals(h, rng)
  const dims = { width, height }
  randomChains(h, rng, dims)
  randomObjSlots(h, rng, dims)
  randomRopes(h, rng, dims)
  randomSplashes(h, rng)
  randomCursor(h, rng, dims)
  return { terrain, level }
}

// ------------------------------------------------------------------ realistic scenes (multi-tick runs)

/**
 * Chains as ChainInit/ProcessChains keep them: at most 9 segments, each segment's oldest angle
 * history word (+0Ch, angle >> 3) in 0..3Fh - a larger one indexes past ChainSegmentOffsets
 * (32 entries) into code.
 */
export function sanitizeChains(h, rng) {
  for (let c = 0; c < 5; c++) {
    const b = h.at.ChainBase + c * 0x146
    if (((r16(h, b + 0x12) << 16) >> 16) > 9) w16(h, b + 0x12, rng.range(4, 9))
    for (let k = 0; k < 9; k++) w16(h, b + 0x38 + k * 0x1e + 0x0c, rng.int(0x40))
  }
}

/**
 * Globals as a level has them: LemmingLoadList with at most 32 distinct animation ids (the list
 * ends at IconsType, 161 bytes on), FanPower's high word 0, the 4 FillTable slots free (L2's
 * ProcessFillParticles, which frees them, does not run in the tests).
 */
export function sanitizeGlobals(h, rng) {
  const { at } = h
  const n = rng.range(8, 32)
  const ids = new Set()
  while (ids.size < n) ids.add(rng.int(0x8b))
  h.emuShared[at.LemmingLoadList] = n
  let k = 0
  for (const id of ids) {
    const o = at.LemmingLoadList + 1 + k++ * 5
    h.emuShared[o] = id
    w16(h, o + 1, rng.int(0x8000) * 2)
    w16(h, o + 3, h.animSeg)
  }
  w16(h, at.FanPower + 2, 0)
  for (let k = 0; k < 4; k++) w16(h, at.FillTable + k * 0x1e8, 0)
}

/**
 * A scene the original can run for many ticks: like randomScene, plus the game's invariants -
 * PMASK row stride = level width / 8, ClipBounds as InitProcess computes them, a sparser map
 * (sanitizeCells), level data inside CheckLemmingTerrainTriggers' jump tables and object
 * slots/ropes inside the ObjSlots runtime's (harness/hubs-gen.js sanitizeLevel/sanitizeSlots),
 * chains (sanitizeChains), globals (sanitizeGlobals). Animations should have been filled with
 * fillAnimations(h, rng, 24, 1). Per tick, call `realisticTick(h, rng)` (object phases: the
 * object animation that wraps them, L2 AnimateObject, is stubbed). Returns {terrain, level};
 * terrain.pos(rng) picks a lemming position inside the level, mostly near the ground.
 */
export function realisticScene(h, rng, opts = {}) {
  const level = randomLevel(h, rng, opts)
  const { width, height } = level
  const M = h.at.MAP
  const cb = h.at.ClipBounds
  w16(h, cb, r16(h, M + 0x18) + 0x150); w16(h, cb + 2, r16(h, M + 0x14) + 0x10)
  w16(h, cb + 4, r16(h, M + 0x1a) + 0xb8); w16(h, cb + 6, r16(h, M + 0x16) + 0x10)
  const terrain = fillTerrain(h, rng, opts.terrain ?? (rng.chance(0.85) ? 'height' : 'noise'), width >> 3)
  terrain.pos = (r) => {
    const x = r.range(0x14, Math.max(0x15, width - 0x14))
    const g = terrain.ground ? terrain.ground(x) : r.int(height)
    const y = r.chance(0.8) && g < height ? g + r.range(-4, 2) : r.range(0x14, Math.max(0x15, height - 0x10))
    return { x, y: Math.max(0x12, Math.min(height - 1, y)) }
  }
  randomGlobals(h, rng)
  const dims = { width, height }
  randomChains(h, rng, dims)
  randomObjSlots(h, rng, dims)
  randomRopes(h, rng, dims)
  randomSplashes(h, rng)
  randomCursor(h, rng, dims)
  sanitizeCells(h, rng)
  sanitizeLevel(h, rng)
  sanitizeObjectRoles(h, rng, level.objects)
  sanitizeSlots(h, rng)
  sanitizeChains(h, rng)
  sanitizeGlobals(h, rng)
  return { terrain, level }
}

/**
 * randomLevel's map is dense with classes (a quarter of the cells are exits, water, ice or object
 * triggers); a real level has a few: keeps 1 in 6 terrain-class cells, 1 in 3 trigger cells,
 * 1 in 3 attractor bits.
 */
export function sanitizeCells(h, rng) {
  const m = h.emuFar[h.mapSeg]
  for (let o = 0; o < 0x10000; o += 4) {
    const cls = m[o + 2] & 0x18
    if ((cls === 0x10 && !rng.chance(1 / 6)) || (cls === 0x08 && !rng.chance(1 / 3))) m[o + 2] &= ~0x18
    if ((m[o] & 0x20) && !rng.chance(1 / 3)) m[o] &= ~0x20
  }
}

/**
 * Per-tick part of realisticScene: ropes keep at least one point (fixRopes). The object fields
 * the trigger classes read stay in range by themselves once every object has one role
 * (sanitizeObjectRoles): only L2's AnimateObject, stubbed here, would move them.
 */
export function realisticTick(h, rng) {
  void rng
  fixRopes(h)
}

/**
 * One role per level object, as in a real level (randomLevel lets one object appear under
 * several CollIndex classes and in the valve/teleporter lists at once, so e.g. a switch toggles
 * a class-7 trap's phase word (+6) to FFh and the trap's unchecked sub-table jump lands in L2's
 * code). Every CollIndex entry of an object gets the class of its first entry; teleporters
 * (class 12) are exactly TeleporterBase, in pairs (partner = index ^ 1); valves (ValveBase) are
 * objects without a trigger class of their own (none, or the no-op classes 0/1/3/4), and a
 * switch's valve index (+6) is below nValve (no valves: the switches become class 0).
 */
export function sanitizeObjectRoles(h, rng, objects) {
  const { at } = h
  const cls = new Map()
  for (let k = 0; k < 64; k++) {
    const e = at.CollIndex + k * 4
    const obj = r16(h, e)
    if (!cls.has(obj)) cls.set(obj, r16(h, e + 2))
  }
  const tele = objects.filter((o) => cls.get(o) === 12).slice(0, 10)
  if (tele.length & 1) tele.pop()
  for (const o of objects) if (cls.get(o) === 12 && !tele.includes(o)) cls.set(o, 0)
  const free = objects.filter((o) => !cls.has(o) || [0, 1, 3, 4].includes(cls.get(o)))
  const nValve = Math.min(10, free.length, rng.int(11))
  const valves = free.slice(0, nValve)
  if (nValve === 0) for (const o of objects) if (cls.get(o) === 10) cls.set(o, 0)
  for (let k = 0; k < 64; k++) {
    const e = at.CollIndex + k * 4
    const obj = r16(h, e)
    const c = cls.get(obj)
    w16(h, e + 2, c)
    if (c === 10) w16(h, obj + 6, rng.int(nValve))
  }
  for (const [base, n, ptr, list] of [[at.ValveBase, at.nValve, at.pValve, valves], [at.TeleporterBase, at.nTeleporter, at.pTeleporter, tele]]) {
    for (let k = 0; k < 10; k++) w16(h, base + k * 2, k < list.length ? list[k] : 0)
    w16(h, n, list.length)
    w16(h, ptr, base + 2 * list.length)
  }
}
