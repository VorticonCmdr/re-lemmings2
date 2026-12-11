// VGA.RKO sprite drawing (src/game/vga/bobs.js, points.js) against the original machine code in
// the emulator, on a real level set up by the original (drawharness.js): the BOB queue (AddBOB,
// ResetBOBLst, DrawBOBs), frame stepping, DrawLemmings with both draw handlers (real VLEMMS
// animations, silhouettes, all 16 compiled figures), DrawSpriteShape's clipping at every view
// edge and x phase, DrawPointList (the real PROCESS pole/ski lists, rope buffers, mirroring, PMASK
// stops) and DrawExpPoints (the real particle frames). Compared: memory from the shared segment to
// A000:0, VRAM planes, latches, VGA registers, port log.
import { describe, it, expect } from 'vitest'
import { levelHarness, executedOffsets, randomView } from './drawharness.js'
import { makeRng, codeOffset, routineBody, insnText } from '../lemmings/harness/index.js'
import { parseRko } from '../../../src/lib/rko.js'
import { readAsset } from '../../testutil.js'
import {
  ResetBOBLst, AddBOB, DrawBOBs, AnimateSpriteObject, AnimateSpriteObjectDn, DrawLemmings, DrawSpriteShape, DrawSpriteShapeSilhouette,
  SPRITE_CLIP_SLOT_STRIDE, SPRITE_CLIP_WIDTH_ADJUST, SPRITE_XPHASE_WIDTH_ADJUST, SPRITE_CLIP_SKIP_ADJUST, SPRITE_PLANE_MAPMASK,
} from '../../../src/game/vga/bobs.js'
import { DrawPointList, DrawExpPoints } from '../../../src/game/vga/points.js'
import { SHARED, CODE, VS } from '../../../src/game/vga/segs.js'
import { DRAW_TABLES } from '../../../src/game/lemmings/top/draw.js'

const words = (code, o, n) => Array.from({ length: n }, (_, i) => ((code[o + i * 2] | (code[o + i * 2 + 1] << 8)) << 16) >> 16)

describe('VGA sprite drawing vs the original', () => {
  const h = levelHarness(5)
  const { at, A, cpu } = h
  const M = A + VS.MAP
  const vgaSeg = h.machine.modules.VGA.codeSeg
  const procSeg = h.machine.modules.PROCESS.codeSeg
  const outcomes = new Map()
  const count = (k) => outcomes.set(k, (outcomes.get(k) ?? 0) + 1)

  // the three sprite banks: {es, index, groups: [frame count]}
  const banks = {}
  for (const [kind, segOff, idx] of [[0xc000, VS.InternSeg, at.InternIndex], [0x8000, VS.MaskSeg, at.MaskIndex], [0x0000, VS.SpriteShapeSeg, at.SpriteIndex]]) {
    const es = h.rd16(A + segOff)
    const index = h.rd16(idx)
    const groups = []
    for (let k = 0; k < 0x100; k++) {
      const g = h.frd16(es, index + k * 2)
      const n = g < index ? h.frd16(es, g) : 0
      if (n < 1 || n > 100) break
      groups.push(n)
    }
    banks[kind] = { es, index, groups }
  }
  // the level's VLEMMS animations (LemmingLoadList: count, then {id, offset, segment})
  const anims = []
  for (let i = 0, n = h.rd8(at.LemmingLoadList); i < n; i++) {
    const r = at.LemmingLoadList + 1 + i * 5
    const off = h.rd16(r + 1)
    const seg = h.rd16(r + 3)
    anims.push({ off, seg, n: h.frd16(seg, off) })
  }

  it('setup sanity: real banks and animations', () => {
    expect(banks[0xc000].groups.length).toBeGreaterThan(5)
    expect(banks[0x8000].groups.length).toBeGreaterThan(5)
    expect(banks[0].groups.length).toBeGreaterThan(0)
    expect(anims.length).toBeGreaterThan(10)
  })

  it('constant tables match VGA.RKO', () => {
    const code = parseRko(readAsset('VGA.RKO')).code
    expect(words(code, 0x2d36, 16)).toEqual(SPRITE_CLIP_SLOT_STRIDE)
    expect(words(code, 0x2d56, 16)).toEqual(SPRITE_CLIP_WIDTH_ADJUST)
    expect(words(code, 0x2d76, 16)).toEqual(SPRITE_XPHASE_WIDTH_ADJUST)
    expect(words(code, 0x2d96, 16)).toEqual(SPRITE_CLIP_SKIP_ADJUST)
    expect(words(code, 0x2db6, 16)).toEqual(SPRITE_PLANE_MAPMASK)
  })

  const view = (rng) => randomView(h, rng)
  /** a position around the view, often across an edge */
  function pos(rng, w = 32, hgt = 32) {
    const vx = h.rd16(M) + 0x10
    const vy = h.rd16(M + 2)
    const x = rng.pick([vx - w + rng.int(w), vx + 0x170 - rng.int(w), vx + rng.int(0x170), vx + rng.range(-0x30, 0x1a0), rng.word()])
    const y = rng.pick([vy - hgt + rng.int(hgt), vy + 0xb0 - rng.int(hgt), vy + rng.int(0xb0), vy + rng.range(-0x30, 0xe0)])
    return { cx: x & 0xffff, dx: y & 0xffff }
  }
  function spriteId(rng) {
    const kind = rng.pick([0xc000, 0x8000, 0x0000])
    const b = banks[kind]
    const id = rng.int(b.groups.length)
    return { ax: kind | id | (rng.chance(0.3) ? 0x1000 : 0) | (rng.chance(0.2) ? 0x800 : 0), n: b.groups[id] }
  }

  it('ResetBOBLst / AddBOB (0x1EDB / 0x1E57): queue, auto-advance, one-shot, frozen, full', () => {
    const rng = makeRng(0x1e57)
    for (let i = 0; i < 1500; i++) {
      if (i % 60 === 0) {
        h.run('ResetBOBLst', {}, (w) => ResetBOBLst(w))
        if (rng.chance(0.3)) h.wr16(A + VS.BOBListPtr, A + VS.BOBListEnd - 10 * rng.int(4))
      }
      h.wr16(at.PANEL + 4, rng.pick([0, 1, 8, 8, 3]))
      const { ax, n } = spriteId(rng)
      const bx = rng.pick([rng.int(n), n - 1, rng.int(0x10000)])
      const r = { ax, bx, cx: rng.word(), dx: rng.word() }
      const out = h.run('AddBOB', r, (w, g) => AddBOB(w, g), `case ${i}`)
      count(out.cf ? 'full' : 'added')
      if (!out.cf) {
        expect(cpu.ax & 0xffff).toBe(out.ax)
        expect(cpu.bx & 0xffff).toBe(out.bx)
        if (out.bx === 0 && (ax & 0x1000)) count('wrapped')
      }
      expect(cpu.cf ? 1 : 0).toBe(out.cf)
    }
    expect(outcomes.get('full')).toBeGreaterThan(20)
    expect(outcomes.get('wrapped')).toBeGreaterThan(20)
  })

  it('AnimateSpriteObject / Dn (0x1DB5 / 0x1E06)', () => {
    const rng = makeRng(0x1db5)
    const di = at.ObjList + 0x40
    for (let i = 0; i < 1500; i++) {
      h.wr16(at.PANEL + 4, rng.pick([0, 0, 8]))
      const { ax, n } = spriteId(rng)
      h.wr16(di + 6, rng.pick([rng.int(n), n - 1, 0, 1, rng.word()]))
      const up = rng.chance(0.5)
      const out = h.run(up ? 'AnimateSpriteObject' : 'AnimateSpriteObjectDn', { ax, di }, (w, g) => (up ? AnimateSpriteObject(w, g) : AnimateSpriteObjectDn(w, g)), `case ${i}`)
      expect(cpu.cf ? 1 : 0).toBe(out.cf)
    }
  })

  it('DrawBOBs (0x1D69): real bank sprites at every edge and phase, skipped entries', () => {
    const rng = makeRng(0x1d69)
    for (let s = 0; s < 250; s++) {
      view(rng)
      h.callEmu('ResetBOBLst')
      const n = rng.pick([1, 3, 10, 40, 128])
      let p = A + VS.BOBList
      for (let k = 0; k < n; k++, p += 10) {
        const { ax, n: frames } = spriteId(rng)
        const b = banks[ax & 0xc000]
        const { cx, dx } = pos(rng)
        h.wr16(p, cx); h.wr16(p + 2, dx)
        h.wr16(p + 4, rng.chance(0.03) ? frames + rng.int(3) : rng.int(frames))
        h.wr16(p + 6, h.frd16(b.es, b.index + (ax & 0xff) * 2)); h.wr16(p + 8, b.es)
        if (rng.chance(0.02)) h.wr16(p + 8, 0)
        if (rng.chance(0.02)) { h.wr16(p + 6, 0); h.wr16(p + 8, 0) }
      }
      h.run('DrawBOBs', {}, (w) => DrawBOBs(w), `scene ${s}`)
    }
  })

  /** every sprite frame header of the banks and the animations: [{ds, si}] */
  const shapes = []
  for (const b of Object.values(banks)) {
    b.groups.forEach((n, id) => {
      const g = h.frd16(b.es, b.index + id * 2)
      for (let f = 0; f < n; f++) shapes.push({ ds: b.es, si: h.frd16(b.es, h.frd16(b.es, g + 2 + f * 2) + 4) })
    })
  }
  for (const a of anims) for (let f = 0; f < a.n; f++) shapes.push({ ds: a.seg, si: h.frd16(a.seg, h.frd16(a.seg, a.off + 2 + f * 2) + 4) })
  // (the group lists' ends are guessed: drop what is not a plausible shape header)
  const sane = shapes.filter((sh) => { const wd = h.frd16(sh.ds, sh.si); const ht = h.frd16(sh.ds, sh.si + 2); return wd > 0 && wd <= 320 && ht > 0 && ht <= 200 })
  shapes.length = 0
  shapes.push(...sane)

  it('DrawSpriteShape / DrawSpriteShapeSilhouette (0x2A4F / 0x2A58): every bank and VLEMMS frame, all edges and phases', () => {
    const rng = makeRng(0x2a4f)
    const sil = codeOffset('VGA', 'DrawSpriteShapeSilhouette')
    for (let i = 0; i < 4000; i++) {
      if (i % 100 === 0) view(rng)
      const sh = i < shapes.length ? shapes[i] : rng.pick(shapes)
      const wdt = h.frd16(sh.ds, sh.si)
      const hgt = h.frd16(sh.ds, sh.si + 2)
      const { cx, dx } = pos(rng, wdt, hgt)
      if (rng.chance(0.5)) {
        h.run('DrawSpriteShape', { cx, dx, ds: sh.ds, si: sh.si }, (w, g) => DrawSpriteShape(w, g), `case ${i}`)
      } else {
        const al = rng.pick([0x94, rng.int(256)])
        h.run(['VGA', sil], { ax: al, cx, dx, ds: sh.ds, si: sh.si }, (w, g) => DrawSpriteShapeSilhouette(w, { ...g, al }), `case ${i}`)
      }
    }
  })

  /** random lemming records (both draw handlers) */
  function lemmings(rng) {
    const n = rng.pick([1, 5, 20, 60, 100])
    h.wr16(at.TotalReleased, n)
    for (let i = 0; i < n; i++) {
      const si = at.Lemmings + i * 0x42
      const fig = rng.chance(0.3)
      const { cx, dx } = pos(rng, 24, 24)
      h.wr16(si, rng.chance(0.05) ? 0xffff : cx)
      h.wr16(si + 2, dx)
      h.wr16(si + 4, rng.pick([1, 0xffff, 0x8000, 0, 0x10, 0x8008]))
      h.wr16(si + 0x12, rng.chance(0.05) ? 0x8000 : rng.chance(0.2) ? 1 << rng.pick([6, 7, 8, 9, 10, 12, 13, 14]) : rng.int(0x40))
      if (fig) {
        h.wr16(si + 0x0a, 0x1f5c)
        h.wr16(si + 6, rng.pick([8, 8, rng.int(40)])); h.wr16(si + 8, rng.pick([10, 10, rng.int(40)]))
        h.wr8(si + 0x14, rng.int(16))
        h.wr16(si + 0x1a, rng.pick([0xfffe, rng.range(-8, 8) & 0xffff])); h.wr16(si + 0x1c, rng.pick([0xfff6, rng.range(-16, 8) & 0xffff]))
      } else {
        const a = rng.pick(anims)
        h.wr16(si + 0x0a, 0x1ef3)
        h.wr16(si + 0x16, a.off); h.wr16(si + 0x18, a.seg)
        if (rng.chance(0.02)) { h.wr16(si + 0x16, 0); h.wr16(si + 0x18, 0) }
        const left = rng.int(Math.max(1, a.n))
        h.wr8(si + 0x15, rng.chance(0.03) ? rng.int(256) : left)
        h.wr8(si + 0x14, rng.chance(0.03) ? rng.int(256) : rng.int(Math.max(1, a.n - left)))
        h.wr16(si + 0x1a, rng.range(-8, 8) & 0xffff); h.wr16(si + 0x1c, rng.range(-16, 8) & 0xffff)
      }
    }
  }

  it('DrawLemmings (0x1D48): sprite and compiled-figure handlers, silhouettes', () => {
    const rng = makeRng(0x1d48)
    for (let s = 0; s < 250; s++) {
      view(rng)
      lemmings(rng)
      h.run('DrawLemmings', {}, (w) => DrawLemmings(w), `scene ${s}`)
    }
  })

  it('DrawPointList (0x38AA): PROCESS pole/ski lists (DS = code), rope buffers (DS = shared), mirror, PMASK stop', () => {
    const rng = makeRng(0x38aa)
    const pmaskSeg = h.rd16(at.PMASK + 6)
    for (let i = 0; i < 1500; i++) {
      if (i % 50 === 0) view(rng)
      const { cx, dx } = pos(rng, 40, 40)
      const kind = rng.int(3)
      let regs
      if (kind < 2) {
        // real lists: table of near pointers in PROCESS code (pole 0..?, ski 0..?)
        const si = kind === 0 ? DRAW_TABLES.PointListState32 : DRAW_TABLES.PointListState30
        const nlists = (h.frd16(procSeg, si) - si) >> 1
        count(`lists ${kind}: ${nlists}`)
        const bx = rng.int(nlists)
        const cnt = h.frd8(procSeg, h.frd16(procSeg, si + bx * 2))
        const ax = (rng.pick([0, 0x80, 0x40, 0xc0]) << 8) | rng.pick([0, 0, rng.range(1, cnt)])
        regs = { ax, bx, cx, dx, si, ds: procSeg }
      } else {
        // a rope: PointListBufferPtr -> PointListBuffer with random chain codes (DS = shared)
        const buf = at.PointListBuffer
        h.wr16(at.PointListBufferPtr, buf)
        const steps = rng.range(1, 60)
        h.wr8(buf, steps)
        h.wr8(buf + 1, rng.range(-5, 5) & 0xff); h.wr8(buf + 2, rng.range(-5, 5) & 0xff)
        for (let k = 0; k < 0x20; k++) h.wr8(buf + 3 + k, (rng.int(8) << 4) | rng.int(8))
        regs = { ax: (rng.pick([0, 0x40]) << 8) | rng.pick([0, steps]), bx: 0, cx, dx, si: at.PointListBufferPtr, ds: 0x1000 }
      }
      if (rng.chance(0.3)) for (let k = 0; k < 64; k++) cpu.mem[(pmaskSeg << 4) + rng.int(0x10000)] = rng.int(256)
      const js = (w, g) => DrawPointList(w, { ...g, ds: g.ds === procSeg ? CODE : SHARED })
      const out = h.run(['VGA', codeOffset('VGA', 'DrawPointList')], regs, js, `case ${i}`)
      expect(cpu.ax & 0xffff).toBe(out.ax)
      expect(cpu.cf ? 1 : 0).toBe(out.cf)
      count(out.cf ? 'pole stopped' : 'pole done')
    }
    expect(outcomes.get('pole stopped')).toBeGreaterThan(20)
  })

  it('DrawExpPoints (0x3B32): the real particle frames (DS = PROCESS code, AL = its segment)', () => {
    const rng = makeRng(0x3b32)
    for (let i = 0; i < 600; i++) {
      if (i % 50 === 0) view(rng)
      const { cx, dx } = pos(rng, 60, 60)
      const si = DRAW_TABLES.ExplosionParticleFrames + rng.int(53) * 0xa0
      const ax = rng.pick([procSeg, rng.word()])
      h.run(['VGA', codeOffset('VGA', 'DrawExpPoints')], { ax, cx, dx, si, ds: procSeg }, (w, g) => DrawExpPoints(w, { ...g, ds: CODE }), `case ${i}`)
    }
  })

  it('every instruction of the routines executed by the original', () => {
    const executed = executedOffsets(cpu, vgaSeg)
    const routines = ['ResetBOBLst', 'AddBOB', 'DrawBOBs', 'AnimateSpriteObject', 'AnimateSpriteObjectDn', 'DrawLemmings',
      'CallLemmingDrawHandler', 'DrawHandler_SpriteShape', 'DrawHandler_CompiledFigure',
      ...Array.from({ length: 16 }, (_, i) => `CompiledFigureFrame${String(i).padStart(2, '0')}`),
      'DrawSpriteShape', 'DrawSpriteShapeSilhouette', 'DrawSpriteShapeBody', 'ClipSpriteToView', 'SkipL2SSRows',
      'SpriteShapePlaneDraw_Normal', 'SpriteShapePlaneDraw_Alt',
      'DrawPointList', 'PointStepUp', 'PointStepDown', 'PointStepDownRight', 'PointStepUpRight', 'PointStepRight',
      'PointStepDownLeft', 'PointStepUpLeft', 'PointStepLeft', 'DrawExpPoints']
    const missed = []
    for (const r of routines) for (const o of routineBody('VGA', r)) if (!executed.has(o)) missed.push(`${r}: ${insnText('VGA', o)}`)
    console.log([...outcomes].map(([k, n]) => `${k}:${n}`).join(' '))
    expect(missed).toEqual([])
  })
})
