/**
 * BOBS256.RKO pools / BOBDraw / bitmap copy (tools/src/game/bobs256/bobs.js) vs the original in
 * the emulator: identical memory + VGA state on both sides, then memory, VRAM planes, VGA
 * registers and the port log compared after every call (harness.js).
 *
 * Draw targets: the GAL.RKO session layout (InitLevelSession: bitmaps 0/1 in A000h from GAL's
 * BitmapOpenParams0/1, worlds 0-2 from WorldOpenParams0-2) and RAM bitmaps/worlds with random
 * geometry. Sources: real L2SS shapes (L2SS sections of game/FRONTEND/GFXIFFS/*.IFF and
 * INTRODAT/GFXIFFS/*.IFF), random valid L2SS streams, random planar data.
 * The last test reports which instructions of the transcribed routines the cases never ran.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { setupBobs, makeRng, SHARED_SEG } from './harness.js'
import { readAsset, listAssets } from '../../testutil.js'
import { parseForm } from '../../../src/lib/iff.js'
import { gscmDecompress } from '../../../src/lib/gscm.js'
import { computeGalLayout } from '../../../src/game/gal/world.js'
import * as J from '../../../src/game/bobs256/bobs.js'

const SYS = 0x3000 // BobSystem (shared)
const PARAMS = 0x2e00 // parameter blocks (shared)
const SPR_SEG = 0x6000 // sprite shapes / planar sources
const RAM_SEG = 0x5000 // RAM bitmaps

const h = setupBobs()
h.b.codeSeg = h.bobsSeg
const { cpu } = h
const S = SHARED_SEG

// ---------------------------------------------------------------- coverage of the emulated original
const executed = new Set()
{
  const step = cpu.step.bind(cpu)
  cpu.step = () => { if (cpu.sr[1] === h.bobsSeg) executed.add(cpu.ip); step() }
}

const w16 = (seg, off, v) => cpu.write16(seg, off & 0xffff, v & 0xffff)
const r16 = (seg, off) => cpu.read16(seg, off & 0xffff)

/** run on both sides from identical state; compare state and the listed output registers */
function both(name, regs, outs = []) {
  h.sync()
  let emuErr = null
  try { h.callEmu(name, regs) } catch (e) { emuErr = e }
  let js = null
  let jsErr = null
  try { js = J[name](h.b, { ds: S, ...regs }) } catch (e) { jsErr = e }
  if (emuErr || jsErr) throw new Error(`${name}: emu ${emuErr?.message} / js ${jsErr?.message}`)
  const d = h.diff()
  if (d) return `${name} ${JSON.stringify(regs)}: ${d}`
  for (const o of outs) {
    const e = o === 'cf' ? (cpu.cf ? 1 : 0) : cpu[o] & 0xffff
    if ((js[o] ?? -1) !== e) return `${name}: out ${o} emu=${e} js=${js[o]}`
  }
  return ''
}

// ---------------------------------------------------------------- sprites
function l2ssShapes() {
  const out = []
  const files = [...listAssets('FRONTEND/GFXIFFS'), ...listAssets('INTRODAT/GFXIFFS')].filter((f) => /\.IFF$/i.test(f))
  for (const f of files) {
    let bytes = readAsset(f)
    if (bytes[0] === 0x47) bytes = gscmDecompress(bytes)
    const ss = parseForm(bytes).sections.get('L2SS')
    if (!ss) continue
    const n = ss[0] | (ss[1] << 8)
    let p = 2
    for (let i = 0; i < n; i++) {
      const len = ss[p] | (ss[p + 1] << 8)
      out.push(ss.subarray(p + 2, p + 2 + len))
      p += 2 + len
    }
  }
  return out
}
const SHAPES = l2ssShapes()

/** a random but well-formed L2SS shape: header w, h, 4 stream offsets; rows of nibble commands */
function randomShape(rng, w, hgt) {
  const streams = []
  for (let pl = 0; pl < 4; pl++) {
    const s = []
    const rows = rng.chance(0.1) ? rng.int(hgt + 1) : hgt // sometimes an early end
    for (let r = 0; r < rows; r++) {
      let budget = rng.range(0, Math.ceil(w / 4) + 3)
      for (;;) {
        const nib = () => (rng.chance(0.4) ? 8 | rng.int(8) : rng.range(1, 7))
        const hi = budget <= 0 || rng.chance(0.08) ? 0 : nib()
        let lo = hi === 0 || rng.chance(0.15) ? 0 : nib()
        if (hi === 0xf && lo === 0xf) lo = 0
        s.push((hi << 4) | lo)
        for (const nb of [hi, lo]) if (nb && !(nb & 8)) for (let k = 0; k < nb; k++) s.push(rng.int(256))
        budget -= (hi & 7) + (lo & 7)
        if (hi === 0 || lo === 0) break
      }
    }
    s.push(0xff)
    streams.push(s)
  }
  const head = 12
  const out = [w & 0xff, w >> 8, hgt & 0xff, hgt >> 8]
  let off = head
  for (const s of streams) { out.push(off & 0xff, off >> 8); off += s.length }
  for (const s of streams) out.push(...s)
  return Uint8Array.from(out)
}

// ---------------------------------------------------------------- GAL session layout
const gal = computeGalLayout((n) => readAsset(`${n}.RKO`))
const galW = (o) => gal.sharedChunk[o] | (gal.sharedChunk[o + 1] << 8)
const galBlock = (o, n) => Array.from({ length: n }, (_, i) => galW(o + 2 * i))

/** BOBInit + GAL's two bitmaps and three worlds + two RAM bitmaps/worlds, on the emulator side */
function buildSystem(rng) {
  h.callEmu('BOBInit', { si: SYS, ax: 4, bx: 6, cx: 2, dx: 1 })
  const put = (off, words) => words.forEach((v, i) => w16(S, off + 2 * i, v))
  const handles = {}
  put(PARAMS, galBlock(0x1558, 8))
  h.callEmu('BOBBitmapOpen', { bx: SYS, ax: 0, si: PARAMS }); handles.bmp0 = cpu.ax
  put(PARAMS, galBlock(0x1568, 8))
  h.callEmu('BOBBitmapOpen', { bx: SYS, ax: 0, si: PARAMS }); handles.bmp1 = cpu.ax
  for (const [name, o, bmp] of [['w0', 0x1578, handles.bmp0], ['w1', 0x1588, handles.bmp1], ['w2', 0x1598, handles.bmp0]]) {
    const p = galBlock(o, 8); p[2] = bmp
    put(PARAMS, p)
    h.callEmu('BOBWorldOpen', { bx: SYS, ax: 0, si: PARAMS }); handles[name] = cpu.ax
  }
  // RAM bitmaps (random geometry, one with two pages) and worlds over them with random placement
  for (const k of [0, 1]) {
    const bw = (rng.chance(0.4) ? rng.range(4, 40) : rng.range(8, 200)) & ~3
    const bh = rng.range(4, 120)
    const pitch = (bw >> 2) + rng.int(4)
    put(PARAMS, [bw, bh, 0, k, rng.int(16), RAM_SEG + k * 0x800, pitch, 0])
    h.callEmu('BOBBitmapOpen', { bx: SYS, ax: 0, si: PARAMS }); handles[`rb${k}`] = cpu.ax
    const ww = rng.chance(0.1) ? rng.range(0x8000, 0xffff) : bw + rng.range(-20, 60) // sometimes 'negative' (signed) sizes
    const wh = rng.chance(0.1) ? rng.range(0x8000, 0xffff) : bh + rng.range(-20, 60)
    put(PARAMS, [ww, wh, handles[`rb${k}`], rng.range(-30, 30), rng.range(-30, 30), 0, 0, 0])
    h.callEmu('BOBWorldOpen', { bx: SYS, ax: 0, si: PARAMS }); handles[`rw${k}`] = cpu.ax
  }
  return handles
}

const DRAW = 0x2f00 // BobDrawParams
function setDrawParams(p) {
  for (const [i, v] of [p.w, p.h, p.p04 ?? 0, p.srcPitch ?? 0, p.planeSize ?? 0, p.off, p.seg, p.colourAdd ?? 0, p.isSprite ?? 0].entries()) w16(S, DRAW + 2 * i, v)
}

describe('BOBS256 pools', () => {
  it('BOBInit + Bitmap/World/Routine Open in all modes, random parameters', () => {
    const rng = makeRng(11)
    for (let k = 0; k < 60; k++) {
      // random pool memory and parameters
      for (let i = 0; i < 0x400; i++) cpu.write8(S, SYS + i, rng.int(256))
      for (let i = 0; i < 0x100; i++) cpu.write8(S, PARAMS + i, rng.int(256))
      const sizes = { si: SYS, ax: rng.range(1, 6), bx: rng.range(1, 6), cx: rng.range(1, 4), dx: rng.range(1, 3) }
      expect(both('BOBInit', sizes, ['bp'])).toBe('')
      h.callEmu('BOBInit', sizes)
      for (let j = 0; j < 4; j++) {
        const kind = rng.pick(['BOBBitmapOpen', 'BOBWorldOpen', 'BOBRoutineOpen'])
        const mode = rng.pick([0, 0, 1, 2, 3])
        // routine params: null segments sometimes
        if (kind === 'BOBRoutineOpen') for (const o of [2, 6, 10]) if (rng.chance(0.5)) w16(S, PARAMS + o, 0)
        if (mode === 1) {
          const n = rng.range(0, 2)
          for (let q = 0; q < n; q++) w16(S, PARAMS + 0x80 + 2 * q, PARAMS + 0x20 * q)
          w16(S, PARAMS + 0x80 + 2 * n, 0)
          const count = { BOBBitmapOpen: [0x0a, 0x12], BOBWorldOpen: [0x0c, 0x14], BOBRoutineOpen: [0x0e, 0x16] }[kind]
          if (r16(S, SYS + count[0]) + n > r16(S, SYS + count[1])) continue // pool full = original crash
          expect(both(kind, { bx: SYS, ax: 1, si: PARAMS + 0x80 }, ['si'])).toBe('')
        } else {
          const count = { BOBBitmapOpen: [0x0a, 0x12], BOBWorldOpen: [0x0c, 0x14], BOBRoutineOpen: [0x0e, 0x16] }[kind]
          if (mode === 0 && r16(S, SYS + count[0]) >= r16(S, SYS + count[1])) continue
          expect(both(kind, { bx: SYS, ax: mode | (rng.int(256) << 8), si: PARAMS, cx: rng.int(3) | (rng.pick([0x8000, 0x4000, 0x2000])) }, mode === 0 ? ['ax'] : [])).toBe('')
        }
        h.callEmu(kind, { bx: SYS, ax: 0, si: PARAMS }) // keep growing the pools the same way
        if (kind !== 'BOBRoutineOpen' && false) break
      }
    }
  })

  it('no-op exports', () => {
    for (const n of ['BOBBitmapClose', 'BOBWorldClose', 'BOBRoutineClose', 'BOBBitmapMove', 'BOBBitmapClear']) expect(both(n, { bx: SYS })).toBe('')
  })

  it('pool full throws (original crash)', () => {
    h.callEmu('BOBInit', { si: SYS, ax: 1, bx: 1, cx: 1, dx: 1 })
    h.sync()
    J.BOBBitmapOpen(h.b, { bx: SYS, ax: 0, si: PARAMS })
    expect(() => J.BOBBitmapOpen(h.b, { bx: SYS, ax: 0, si: PARAMS })).toThrow(J.BobsCrash)
  })

  it('BOBWorldClip, BOBBitmapSwap', () => {
    const rng = makeRng(12)
    for (let k = 0; k < 150; k++) {
      const hd = buildSystem(rng)
      const world = rng.pick([hd.w0, hd.w1, hd.w2, hd.rw0, hd.rw1])
      expect(both('BOBWorldClip', { bx: SYS, ax: world, cx: rng.range(-400, 700), dx: rng.range(-300, 400), bp: rng.range(-20, 500), si: rng.range(-20, 300) }, ['cf', 'cx', 'dx', 'bp', 'si'])).toBe('')
      expect(both('BOBBitmapSwap', { bx: SYS, ax: rng.pick([hd.bmp0, hd.bmp1, hd.rb0, hd.rb1]) }, ['ax'])).toBe('')
    }
  })
})

describe('BOBDraw', () => {
  /** one random draw: planar or sprite, into a GAL VRAM world or a RAM world */
  function drawCase(rng, hd, opts = {}) {
    const sprite = opts.sprite ?? rng.chance(0.65)
    const world = opts.world ?? rng.pick([hd.w0, hd.w0, hd.w1, hd.w2, hd.rw0, hd.rw1])
    let p
    if (sprite) {
      const shape = rng.chance(0.6) && SHAPES.length ? rng.pick(SHAPES) : randomShape(rng, rng.range(1, 90), rng.range(1, 70))
      cpu.mem.set(shape, (SPR_SEG << 4))
      const w = shape[0] | (shape[1] << 8)
      const hh = shape[2] | (shape[3] << 8)
      p = { w, h: hh, off: 0, seg: SPR_SEG, colourAdd: rng.chance(0.5) ? rng.range(1, 0x1ff) : 0, isSprite: rng.range(1, 0xffff), p04: rng.int(65536) }
    } else {
      const w = rng.range(0, 120)
      const hh = rng.range(0, 90)
      const srcPitch = (w >> 2) + rng.int(5)
      for (let i = 0; i < 0x8000; i++) cpu.mem[(SPR_SEG << 4) + i] = rng.int(256)
      p = { w, h: hh, off: rng.int(64), seg: SPR_SEG, srcPitch, planeSize: rng.chance(0.3) ? rng.range(0xfff1, 0xffff) : srcPitch * hh + rng.int(3) * rng.int(0x5000), colourAdd: rng.int(3), isSprite: 0 }
    }
    setDrawParams(p)
    const ws = r16(S, r16(S, SYS + 4) + 0x12 * (world & 0xfff))
    const flags = opts.flags ?? rng.pick([1, 1, 1, 3, 3, 0, 2])
    const span = (a) => rng.range(-a - 40, a + 40)
    let x = span(Math.max(ws, 100))
    let y = rng.range(-p.h - 30, 260)
    if (!(flags & 1)) { x = rng.range(0, 200); y = rng.range(0, 120) } // unclipped draws stay sane
    return both('BOBDraw', { bx: SYS, ax: world, cx: x, dx: y, si: DRAW, bp: flags })
  }

  it('real and random L2SS sprites, planar images, VRAM and RAM worlds, clipping/flip', () => {
    const rng = makeRng(13)
    const fails = []
    let wrote = 0
    let hd = null
    for (let k = 0; k < 2000 && fails.length < 3; k++) {
      if (k % 40 === 0) hd = buildSystem(rng)
      const d = drawCase(rng, hd)
      if (d) fails.push(`case ${k}: ${d}`)
      if (h.jsVga.dirty) wrote++
    }
    expect(fails.join('\n')).toBe('')
    expect(wrote).toBeGreaterThan(500) // VRAM draws that wrote pixels (RAM-world draws do not set dirty)
  })

  it('BOBRoutineDraw with the default clip/address callbacks (draw callback = a RETF)', () => {
    const rng = makeRng(14)
    const RETF = 0x135 // BOBBitmapClose
    h.b.farCall = (seg, off) => { if (seg === h.bobsSeg && off === RETF) return {}; throw new Error('unexpected callback') }
    const hd = buildSystem(rng)
    w16(S, PARAMS + 0x40, RETF); w16(S, PARAMS + 0x42, h.bobsSeg)
    w16(S, PARAMS + 0x44, 0); w16(S, PARAMS + 0x46, 0); w16(S, PARAMS + 0x48, 0); w16(S, PARAMS + 0x4a, 0)
    expect(both('BOBRoutineOpen', { bx: SYS, ax: 0, si: PARAMS + 0x40 }, ['ax'])).toBe('')
    h.callEmu('BOBRoutineOpen', { bx: SYS, ax: 0, si: PARAMS + 0x40 })
    const routine = cpu.ax
    for (let k = 0; k < 40; k++) {
      setDrawParams({ w: rng.range(1, 80), h: rng.range(1, 60), off: 0, seg: SPR_SEG })
      expect(both('BOBRoutineDraw', { bx: SYS, di: routine, ax: rng.pick([hd.w0, hd.rw0]), cx: rng.range(-60, 340), dx: rng.range(-60, 220), si: DRAW, bp: rng.pick([0, 1, 3]) })).toBe('')
    }
  })
})

describe('BOBBitmapCopy', () => {
  it('latch copies: random rects, negative/clipped coordinates, overlap', () => {
    const rng = makeRng(15)
    const fails = []
    let hd = null
    for (let k = 0; k < 1200 && fails.length < 3; k++) {
      if (k % 50 === 0) {
        hd = buildSystem(rng)
        for (let p = 0; p < 4; p++) for (let i = 0; i < 0x10000; i += 7) h.emuVga.planes[p][i] = rng.int(256)
      }
      const pairs = [[hd.bmp1, hd.bmp0], [hd.bmp0, hd.bmp0], [hd.bmp1, hd.bmp1], [hd.bmp0, hd.bmp1], [hd.rb0, hd.bmp0]]
      const [src, dst] = rng.pick(pairs)
      const c = () => rng.pick([() => rng.range(-400, -1), () => rng.range(0, 330), () => rng.range(250, 700)])()
      const r = () => rng.pick([() => rng.range(-300, -1), () => rng.range(0, 210), () => rng.range(150, 500)])()
      const sz = () => rng.pick([() => rng.range(-60, 0), () => rng.range(1, 340), () => rng.range(200, 800)])()
      for (const [i, v] of [c(), r(), c(), r(), sz(), sz(), rng.int(65536), rng.int(65536)].entries()) w16(S, PARAMS + 2 * i, v)
      if (rng.chance(0.35)) { // exact 'start + size == 0' (the clip's zero exits 0x21F0/0x21FC/0x222C/0x224D and y twins)
        const sizeO = rng.pick([8, 10])
        const coordO = rng.pick([0, 4]) + (sizeO === 10 ? 2 : 0)
        const other = coordO ^ 4
        w16(S, PARAMS + coordO, rng.range(-200, -1))
        if (rng.chance(0.5)) w16(S, PARAMS + other, rng.range(-200, -1))
        w16(S, PARAMS + sizeO, -r16(S, PARAMS + (rng.chance(0.5) ? coordO : other)))
      }
      const d = both('BOBBitmapCopy', { bx: SYS, ax: src, cx: dst, si: PARAMS })
      if (d) fails.push(`case ${k}: ${d}`)
    }
    expect(fails.join('\n')).toBe('')
  })
})

describe('coverage', () => {
  it('instructions of the transcribed routines run by the cases', () => {
    const asm = readFileSync(new URL('../../../../asm/BOBS256.asm', import.meta.url), 'utf8')
    const starts = [...asm.matchAll(/^\s+(?!db |dw )\S.*;@([0-9a-f]+)\s*$/gm)].map((m) => parseInt(m[1], 16))
    const mine = (o) => (o >= 0x6 && o < 0x30e) || (o >= 0x3d8 && o < 0xce8) || (o >= 0x2192 && o < 0x24ee)
    const missed = starts.filter((o) => mine(o) && !executed.has(o))
    console.log(`BOBS256 pools/draw/copy: ${starts.filter(mine).length - missed.length}/${starts.filter(mine).length} instructions executed; never: ${missed.map((o) => o.toString(16)).join(' ')}`)
    expect(missed.length).toBeLessThan(starts.filter(mine).length)
  })
})
