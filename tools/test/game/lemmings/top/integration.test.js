// A level played from its start with nothing of PROCESS stubbed, original vs. JS, in the
// order L2.RKO runs the PROCESS exports: level start (ResetChains(0), ResetChains(1), one
// ChainInit per chain object as L2's ObjInitChain calls it, InitProcess), then per frame
// CheckCursor (random cursor moves and clicks, mostly onto lemmings), then - unless paused -
// InitALemming, ProcessChains, ProcessLemmings (three times in fast forward), and
// DrawLemmSprites; now and then a ChainRelease (what L2's CheckBackCollision handler does when a
// chain is clicked) and a nuke. Unlike the per-tick integration runs, the JS world is never
// re-synced from the emulator: both sides run on from the same start, and memory and stub call
// sequences are compared after every single routine.
//
// Constraints on the generated level (each a situation the game cannot produce, or one the
// emulator cannot reproduce for the JS side):
//  - the scene is gen.js realisticScene (its documented sanitizers), plus: hatches and chain
//    objects placed in the level; the Lemmings array zeroed (L2 clears it at level load, 0x3D2)
//    except the animation far pointers, which point into the harness's animation segment: the
//    scene's LemmingLoadList holds 8..32 of the 139 animation ids, so a lemming can enter a
//    state whose animation the level did not load and keep its previous pointer (0:0 after the
//    clear) - the real level loads what its panel can reach (L2 LoadLemmings);
//  - at most 3 chain objects: L2's ObjInitChain/ChainInit offset accumulation (top/chains.js
//    ChainInit) puts a 4th chain past the 5 chain records, into L2's own data;
//  - on the Classic tribe no BLOCKER on the panel (RebuildBlockerMap's wrapped scan reads the
//    kernel stack, README "Original paths that cannot be reproduced"), and QSFlag = FFh so that
//    InitProcess keeps the Blocker map in the harness's blocker segment (the recomputed one
//    lies in the VGA harness's tile pool; top/level.test.js covers that branch);
//  - VGA's unique-block allocator (wBlockAlloc) is reset to wMaxUniqueBlock on both sides when
//    fewer than 40h blocks are left: the harness's tile pool has 400h blocks (tools/test/game/
//    vga/harness.js), and a long level of digging used it up - the dig then abandons the call
//    chain (VgaAbandon; RETF from pTopStack, garbage in a bare emulator call);
//  - ropes keep at least one point every tick (hubs-gen.js fixRopes, mirrored to the JS side);
//  - panel skills are real skill numbers (0..51, IconsType).
import { describe, it, expect } from 'vitest'
import { setup, makeRng, realisticScene, fillAnimations } from '../harness/index.js'
import { fixRopes } from '../harness/hubs-gen.js'
import { DRAW_POINT_LIST_STUB } from '../harness/top-stubs.js'
import { L, LEMMING_SIZE } from '../../../../src/game/lemmings/record.js'
import { ProcessLemmings } from '../../../../src/game/lemmings/process.js'
import { InitProcess, InitALemming } from '../../../../src/game/lemmings/top/level.js'
import { ResetChains, ChainInit, ProcessChains, ChainRelease } from '../../../../src/game/lemmings/top/chains.js'
import { CheckCursor } from '../../../../src/game/lemmings/top/cursor.js'
import { DrawLemmSprites } from '../../../../src/game/lemmings/top/draw.js'
import { V } from '../../../../src/game/vga/layout.js'

// TOP_SEEDS=n runs seeds 100..100+n-1 instead (scratch stress runs)
const SEEDS = process.env.TOP_SEED ? [+process.env.TOP_SEED] : process.env.TOP_SEEDS ? Array.from({ length: +process.env.TOP_SEEDS }, (_, i) => 100 + i) : [11, 12, 13, 14, 15, 16]
const SCENES = 2 // per seed
const TICKS = 500 // per scene

const stats = { ticks: 0, released: 0, applied: 0, chainReleased: 0, attached: 0, maxAlive: 0, states: new Map(), drawCalls: 0 }

describe('top: level integration (InitProcess .. DrawLemmSprites, never re-synced)', () => {
  const h = setup()
  const S = h.machine.sharedSeg
  const W = h.world
  const r16 = (off) => h.cpu.read16(S, off & 0xffff)
  const r8 = (off) => h.emuShared[off & 0xffff]
  /** writes to both sides (after the initial sync) */
  const both16 = (off, v) => { h.cpu.write16(S, off & 0xffff, v & 0xffff); W.wr16(off, v) }
  const both8 = (off, v) => { h.emuShared[off & 0xffff] = v & 0xff; W.wr8(off, v) }
  const e16 = (off, v) => h.cpu.write16(S, off & 0xffff, v & 0xffff)

  /** one compared routine: emulator, then JS, then memory and stub calls */
  const step = (label, name, regs, js) => {
    h.oracle.log.length = 0
    let cpu
    try { cpu = h.callEmu(name, regs, true) } catch (e) { throw new Error(`${label}: ${name} (emulator): ${e.message}`) }
    const out = js() ?? {}
    const d = h.memDiff()
    if (d) throw new Error(`${label}: ${name} - memory differs: ${d}\n  calls emu: ${h.calls().emu.join(' | ')}\n  calls js:  ${h.calls().js.join(' | ')}`)
    const c = h.calls()
    expect(c.js, `${label}: ${name} - stub calls`).toEqual(c.emu)
    stats.drawCalls += name === 'DrawLemmSprites' ? c.emu.length : 0
    return { cpu, out }
  }

  /** the level: hatches, chain objects, panel; emulator only (synced afterwards) */
  const buildLevel = (rng, scene) => {
    const { terrain, level } = scene
    const at = h.at
    const groundY = (x) => Math.min(level.height - 0x10, Math.max(0x20, terrain.ground ? terrain.ground(x) : level.height >> 1))
    // hatches: 0..3 of the objects become type 2, part 0 above the ground
    const objs = level.objects.slice()
    const nHatch = objs.length ? rng.pick([0, 1, 1, 2, 3]) : 0
    const style = r16(at.CurrentStyle)
    const spawn = []
    for (let k = 0; k < nHatch && objs.length; k++) {
      const o = objs.splice(rng.int(objs.length), 1)[0]
      e16(o + 4, (r16(o + 4) & 0xff00) | 2)
      const x = rng.range(0x20, level.width - 0x40)
      const y = Math.max(0x10, groundY(x) - rng.range(0x30, 0xa0))
      e16(o + 0x16, x)
      e16(o + 0x18, y)
      // where InitALemming puts the lemmings (StyleSpawnOffsetTable)
      spawn.push({ x: x + h.cpu.read16(h.procSeg, 0x20b + style * 4), y: y + h.cpu.read16(h.procSeg, 0x20d + style * 4) })
    }
    for (const o of objs) if ((r16(o + 4) & 0xff) === 2) e16(o + 4, r16(o + 4) & 0xff00)
    // chain objects appended to ObjList (type 0, 4 + segments parts), anchors above the ground
    const chains = []
    let p = r16(at.pObjList)
    for (let k = rng.pick([0, 1, 2, 3, 3]); k > 0; k--) {
      const segs = rng.range(4, 9)
      const parts = segs + 4
      const size = 0x16 + parts * 8
      if (p + size > at.ObjList + 0x1000) break
      for (let q = 0; q < size; q += 2) e16(p + q, 0)
      e16(p, parts)
      e16(p + 2, size)
      // mostly hanging right below a hatch, so that falling lemmings grab it
      // (FindChainSegmentAtLemming: x in seg.x+5..seg.x+0Bh, y in seg.y+0Ah..seg.y+16h)
      let x = rng.range(0x30, level.width - 0x30)
      let y = groundY(x) - rng.range(0x40, 0x80)
      if (spawn.length && rng.chance(0.8)) {
        const sp = rng.pick(spawn)
        x = sp.x - 8 + rng.range(-3, 3)
        y = sp.y - rng.range(0x0c, 0x18)
      }
      const part4 = p + 0x16 + 0x20
      e16(part4, x)
      e16(part4 + 2, y + 0x0c)
      chains.push({ obj: p, part4, segs })
      p += size
    }
    e16(at.pObjList, p)
    // Lemmings zeroed, counts and release rate
    for (let i = 0; i < 100 * LEMMING_SIZE; i += 2) e16(at.Lemmings + i, 0)
    for (let i = 0; i < 100; i++) { e16(h.lemmingSi(i) + L.anim, rng.int(0x8000) * 2); e16(h.lemmingSi(i) + L.anim + 2, h.animSeg) }
    e16(at.TotalLemmings, rng.range(40, 100))
    e16(at.LemmingDelay, rng.range(1, 5))
    e16(at.CurrentLemDelay, rng.range(1, 8))
    // Classic: InitProcess would move the Blocker map to MAP+0Eh + (MaxBlockAlloc-7Fh)*8, the
    // top of the tile pool the VGA harness keeps (and pins MAP+0Eh to); QSFlag = FFh (quick
    // restart) keeps it at the harness's blocker segment instead
    const classic = r16(at.CurrentStyle) === 0
    e16(at.QSFlag, classic ? 0xff : 0)
    e16(at.SpareBlockSeg, h.blockSeg)
    // panel: 8 skills with counts (no BLOCKER on Classic)
    for (let k = 0; k < 8; k++) {
      let s = rng.int(52)
      if (classic && s === 0x33) s = 0
      e16(at.IconsType + k * 2, s)
      h.emuShared[at.IconVals + k] = rng.range(1, 30)
    }
    e16(at.PANEL + 4, 0)
    return chains
  }

  /** a cursor move: onto a live lemming (its hit box) or anywhere; maybe a click */
  const moveCursor = (rng, level) => {
    const at = h.at
    const n = r16(at.TotalReleased)
    let cx = rng.int(level.width)
    let cy = rng.int(level.height)
    if (n && rng.chance(0.85)) {
      const si = h.lemmingSi(rng.int(n))
      if (r16(si + L.x) !== 0xffff) {
        cx = (r16(si + L.x) + r16(si + L.hotX) + rng.int(r16(si + L.boxW) + 1)) & 0xffff
        cy = (r16(si + L.y) + r16(si + L.hotY) + rng.int(r16(si + L.boxH) + 1)) & 0xffff
      }
    }
    const mx = Math.max(0, Math.min(Math.max(0, level.width - 0x140), cx - 0xa0))
    const my = Math.max(0, Math.min(Math.max(0, level.height - 0xa0), cy - 0x50))
    both16(at.MAP, mx)
    both16(at.MAP + 2, my)
    both16(at.CURSOR, cx - mx - 0x18)
    both16(at.CURSOR + 2, cy - my - 8)
    both16(at.INPUT + 4, (r16(at.INPUT + 4) & ~1) | (rng.chance(0.5) ? 1 : 0))
  }

  for (const seed of SEEDS) {
    it(`seed ${seed}: ${SCENES} levels x ${TICKS} frames`, () => {
      const rng = makeRng(seed)
      const uninstall = h.installStubs(h.stubSet({ stubs: { DrawPointList: DRAW_POINT_LIST_STUB } }))
      h.world.trace = (kind, n) => { if (kind === 'state') stats.states.set(n, (stats.states.get(n) ?? 0) + 1) }
      try {
        fillAnimations(h, rng, 24, 1)
        for (let sc = 0; sc < SCENES; sc++) {
          const scene = realisticScene(h, rng)
          const chains = buildLevel(rng, scene)
          h.sync()
          const lbl = (t) => `seed ${seed} level ${sc} frame ${t}`
          // level start, as L2's StartNewGame/LevelInit
          step(lbl('init'), 'ResetChains', { ax: 0 }, () => ResetChains(W, 0))
          step(lbl('init'), 'ResetChains', { ax: 1 }, () => ResetChains(W, 1))
          let di = h.at.ChainBase
          chains.forEach((c, k) => {
            const regs = { ax: c.segs, bx: k, cx: r16(c.part4), dx: (r16(c.part4 + 2) - 0x0c) & 0xffff, si: c.part4, di, bp: 0 }
            const { cpu, out } = step(lbl('init'), 'ChainInit', regs, () => ChainInit(W, regs))
            expect(out.di).toBe(cpu.di)
            expect(out.cf).toBe(cpu.cf)
            di = cpu.di
          })
          step(lbl('init'), 'InitProcess', {}, () => InitProcess(W))
          let nuked = false
          for (let t = 0; t < TICKS; t++) {
            stats.ticks++
            // fixRopes on the emulator, mirrored
            fixRopes(h)
            for (let k = 0; k < 0x21c; k++) W.wr8(h.at.RopeSlots + k, h.emuShared[h.at.RopeSlots + k])
            // the harness's tile pool is 400h blocks: refill VGA's unique-block allocator, both sides
            const alloc = h.at.VGA + V.wBlockAlloc
            if (r16(alloc) + 0x40 > r16(h.at.MaxBlockAlloc)) both16(alloc, r16(h.at.VGA + V.wMaxUniqueBlock))
            const icon = rng.chance(0.9) ? rng.int(8) : rng.pick([8, 0x0a, 0x0b, 0x0b])
            both16(h.at.PANEL + 4, icon)
            if (rng.chance(0.9)) moveCursor(rng, scene.level)
            const vals = Array.from({ length: 8 }, (_, k) => r8(h.at.IconVals + k))
            step(lbl(t), 'CheckCursor', {}, () => CheckCursor(W))
            for (let k = 0; k < 8; k++) if (r8(h.at.IconVals + k) !== vals[k]) stats.applied++
            if (icon !== 8) {
              for (let rep = icon === 0x0b ? 3 : 1; rep > 0; rep--) {
                const before = r16(h.at.TotalReleased)
                step(lbl(t), 'InitALemming', {}, () => InitALemming(W))
                stats.released += r16(h.at.TotalReleased) - before
                step(lbl(t), 'ProcessChains', {}, () => ProcessChains(W))
                step(lbl(t), 'ProcessLemmings', {}, () => ProcessLemmings(W))
              }
            }
            // the chain a lemming hangs on (slot k: ChainBase + ChainBaseOffsets[k]), else any chain
            let onChain = -1
            for (let i = 0; i < r16(h.at.TotalReleased) && onChain < 0; i++) {
              const si = h.lemmingSi(i)
              if (r16(si + L.state) !== 0x4f) continue
              for (let k = 0; k < 5; k++) if (r16(si + L.scratch2A) === h.at.ChainBase + h.cpu.read16(h.procSeg, 0x90e2 + k * 2)) onChain = k
            }
            if (chains.length && rng.chance(onChain >= 0 ? 0.08 : 0.01)) {
              const bx = onChain >= 0 && rng.chance(0.8) ? onChain : rng.int(chains.length)
              step(lbl(t), 'ChainRelease', { bx }, () => ChainRelease(W, bx))
              if (r16(h.at.TotalReleased) && r16(h.at.ChainReleaseList) !== 0xffff) stats.chainReleased++
            }
            if (!nuked && t > TICKS / 2 && rng.chance(0.01)) {
              nuked = true
              both16(h.at.pNextToNuke, h.at.Lemmings)
              both8(h.at.fNuke, 0xff)
            }
            step(lbl(t), 'DrawLemmSprites', {}, () => DrawLemmSprites(W))
            let alive = 0
            for (let i = 0; i < r16(h.at.TotalReleased); i++) {
              const si = h.lemmingSi(i)
              if (r16(si + L.x) !== 0xffff) alive++
              if (r16(si + L.state) === 0x4f) stats.attached++
            }
            stats.maxAlive = Math.max(stats.maxAlive, alive)
          }
        }
      } finally {
        uninstall()
        h.world.trace = undefined
      }
    })
  }

  it('the run reached the interesting paths', () => {
    console.log(`top integration: ${stats.ticks} frames, ${stats.released} lemmings released, max ${stats.maxAlive} alive, ` +
      `${stats.applied} skills applied by click, ${stats.chainReleased} chain releases with lemmings released, ` +
      `${stats.attached} lemming-frames on a chain, ${stats.states.size} states dispatched, ${stats.drawCalls} draw calls`)
    expect(stats.released).toBeGreaterThan(600)
    expect(stats.applied).toBeGreaterThan(100)
    expect(stats.chainReleased).toBeGreaterThan(5)
    expect(stats.attached).toBeGreaterThan(30)
    expect(stats.states.size).toBeGreaterThan(30)
  })
})
