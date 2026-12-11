// VGA.RKO terrain edits (PutPixelInBack, PutBOBInBack, TakeBOBFromBack and everything they call,
// DrawBackBlock, PrepareForDraw) against the original machine code in the emulator: random
// levels (map cells with background/steel flags, real style tiles + random ones), random PMASK,
// scroll positions, block pools down to exhaustion, real sprites from INTERN.DAT / MASKS.DAT /
// MEDIEVAL.DAT (plus out-of-range ids and frames), compared byte for byte: shared segment, PMASK,
// map cells, tile graphics, VRAM planes, VGA registers and the port log.
import { describe, it, expect } from 'vitest'
import { setup, makeRng, randomLevel, fillTerrain, routineBody, insnText, codeOffset } from '../lemmings/harness/index.js'
import { attachVga, BANK_SEG } from './harness.js'
import { KERNEL_SP } from '../../../src/lib/x86/bind.js'
import { parseRko } from '../../../src/lib/rko.js'
import { readAsset } from '../../testutil.js'
import { PutPixelInBack, PutBOBInBack, TakeBOBFromBack, VgaHang, VgaAbandon } from '../../../src/game/vga/back.js'
import { DrawBackBlock, PrepareForDraw } from '../../../src/game/vga/draw.js'
import { listSpriteFrames } from '../../../src/game/vga/sprites.js'
import { V, MAPF, SCRF, PLANE_SLOT_STRIDE, PLANE_SLOT_ADJUST } from '../../../src/game/vga/layout.js'

const hex = (v) => (typeof v === 'number' ? v.toString(16) : String(v))
class EmuHang extends Error {}

describe('VGA terrain edits', () => {
  const h = attachVga(setup())
  const { cpu, at } = h
  const A = at.VGA
  const M = at.MAP
  const S = h.machine.sharedSeg
  const vgaSeg = h.machine.modules.VGA.codeSeg
  const w16 = (o, v) => cpu.write16(S, o, v)
  const r16 = (o) => cpu.read16(S, o)
  const banks = h.vga.banks
  const groups = {
    0xc000: listSpriteFrames(banks.intern),
    0x8000: listSpriteFrames(banks.masks),
    0x0000: listSpriteFrames(banks.style),
  }

  /** a random VGA scene on the emulator side */
  function vgaScene(rng, { exhaust = false } = {}) {
    const level = randomLevel(h, rng)
    fillTerrain(h, rng, rng.chance(0.5) ? 'height' : 'noise', level.width >> 3)
    w16(at.PMASK + 4, rng.pick([0, 0, rng.int(16)]))
    const span = (lo, hi) => (hi > lo ? rng.range(lo, hi) : lo)
    w16(M + MAPF.scrollX, span(r16(M + MAPF.scrollMinX), r16(M + MAPF.scrollMaxX)) & rng.pick([0xfff8, 0xfff0, 0xffff]))
    w16(M + MAPF.scrollY, span(r16(M + MAPF.scrollMinY), r16(M + MAPF.scrollMaxY)) & rng.pick([0xfff8, 0xffff]))
    w16(A + V.SCREEN + SCRF.xByte, rng.pick([r16(M + MAPF.scrollX) >>> 2, rng.int(0x100)]))
    w16(A + V.SCREEN + SCRF.modeFlags, rng.pick([0, 0x40, 0x80, 0xc0, rng.int(0x400)]))
    h.withoutStubs(() => h.callEmu(['VGA', codeOffset('VGA', 'PrepareForDraw')], {}, true))
    const wMax = rng.pick([1, rng.range(1, 0x300), rng.range(1, 0x300), 0x3ff])
    w16(A + V.wMaxUniqueBlock, wMax)
    w16(at.MaxBlockAlloc, 0x400)
    w16(A + V.wBlockAlloc, exhaust ? rng.range(0x3fa, 0x400) : rng.pick([wMax, rng.range(wMax, 0x380)]))
    // L2 pTopStack: the far frame DigGatherCell's exhaustion RETF returns through = the call's sentinel
    w16(at.pTopStack, KERNEL_SP - 4)
    // some tiles fresh again (the edits keep modifying them)
    const t = h.vga.tiles
    for (let k = 0; k < 64; k++) {
      const ti = rng.int(1024)
      h.vga.markTile(ti)
      const o = ti * 128
      for (let i = 0; i < 128; i++) t[o + i] = rng.chance(0.4) ? 0 : rng.int(256)
    }
    return level
  }

  /** run the original and the transcription on the same input; compares everything */
  let lastRun = null
  function run(name, regs, js, ctx) {
    if (r16(A + V.MaskSeg) !== BANK_SEG) throw new Error(`MaskSeg clobbered before ${name} ${ctx}, last ${JSON.stringify(lastRun)}`)
    lastRun = { name, ctx, regs: Object.fromEntries(Object.entries(regs).map(([k, v]) => [k, hex(v)])), scroll: [r16(M), r16(M + 2), r16(M + 4), r16(M + 6)].map(hex) }
    h.sync()
    let emuEnd = 'ret'
    try {
      h.callEmu(['VGA', codeOffset('VGA', name)], regs, true, 5_000_000)
    } catch (e) {
      if (e instanceof EmuHang) emuEnd = 'hang'
      else throw e
    }
    if (emuEnd === 'ret' && cpu.sp !== KERNEL_SP) throw new Error('emulator stack not balanced')
    let jsEnd = 'ret'
    try { js(h.world, { ...regs }) } catch (e) {
      if (e instanceof VgaHang) jsEnd = 'hang'
      else if (e instanceof VgaAbandon) jsEnd = 'abandon'
      else { e.message += ` - ${name} ${ctx} regs ${JSON.stringify(Object.fromEntries(Object.entries(regs).map(([k, v]) => [k, hex(v)])))}`; throw e }
    }
    // an abandon on the emulator returns through pTopStack = the sentinel: a normal return
    if (h.vga.emu.log.some((e) => e[0] === 'out' && e[1] === 0x3c4)) count(`${name} drew`)
    if (jsEnd === 'abandon') expect(emuEnd, `${name} ${ctx}`).toBe('ret')
    else expect(jsEnd, `${name} end ${ctx}`).toBe(emuEnd)
    const d = h.diffs(6)
    if (d.length) throw new Error(`${name} differs ${ctx} regs ${JSON.stringify(Object.fromEntries(Object.entries(regs).map(([k, v]) => [k, hex(v)])))}\n  ${d.map((x) => `${x.where} ${x.name} [${hex(x.off)}]: emu=${hex(x.emu)} js=${hex(x.js)}`).join('\n  ')}`)
    return jsEnd
  }

  // the two out-of-blocks hangs never return: trap them on the emulator
  for (const off of [codeOffset('VGA', 'HangForever'), 0x1035]) cpu.addTrap(vgaSeg, off, () => { throw new EmuHang() }, 'none')
  h.vgaAuto = false
  cpu.flushCache()

  const bankOf = { 0xc000: banks.intern, 0x8000: banks.masks, 0x0000: banks.style }
  /**
   * A sprite id/frame pair: mostly real, sometimes rejected by the checks (id > the word at the
   * index start, frame > count). Ids/frames that pass the checks without being real (id below
   * that word but past the table, frame == count) make the original read a garbage header - its
   * width/height then run the loops over the whole segment, the kernel stack included - so they
   * are not generated.
   */
  /**
   * Whether a frame covers at most 24 cells at any alignment: the scratch planes hold 24 cells
   * (0xC00 bytes) and the dig list 24 records - a larger sprite (INTERN 1, 48x54, up to 32
   * cells; no PROCESS call burns or digs one) overwrites the cell records with scratch data and
   * the original then writes tile data through garbage segments.
   */
  const fits = (f) => (((f.width + 14) >> 4) + 1) * (((f.height + 6) >> 3) + 1) <= 24
  function pickSprite(rng, kinds) {
    const kind = rng.pick(kinds)
    const g = groups[kind]
    const b = bankOf[kind]
    const first = b.bytes[b.index] | (b.bytes[b.index + 1] << 8)
    if (first < 0x3fff && rng.chance(0.03)) return { ax: kind | rng.range(first + 1, 0x3fff), bx: rng.int(4) }
    for (;;) {
      const id = rng.int(g.length)
      const n = g[id].frames.length
      if (rng.chance(0.05)) return { ax: kind | id, bx: rng.range(n + 1, 0xffff) }
      const frame = rng.int(n)
      if (fits(g[id].frames[frame])) return { ax: kind | id, bx: frame }
    }
  }

  function position(rng, level) {
    const minX = r16(M + MAPF.scrollMinX)
    const maxX = r16(M + MAPF.scrollMaxX) + 0x150
    const minY = r16(M + MAPF.scrollMinY) + 8
    const maxY = r16(M + MAPF.scrollMaxY) + 0xb0
    if (rng.chance(0.08)) return { cx: rng.pick([minX - 1, maxX + 1, minX, maxX, rng.int(0x10000)]) & 0xffff, dx: rng.pick([minY - 1, maxY + 1, minY, maxY, rng.int(0x10000)]) & 0xffff }
    // mostly near the visible area so the redraw reaches VRAM
    const sx = r16(M + MAPF.scrollX)
    const sy = r16(M + MAPF.scrollY)
    const cx = rng.chance(0.7) ? sx + rng.range(-0x10, 0x150) : rng.range(minX, Math.min(maxX, level.width - 1))
    const dy = rng.chance(0.7) ? sy + rng.range(-0x8, 0xb0) : rng.range(minY, Math.min(maxY, level.height - 1))
    return { cx: cx & 0xffff, dx: dy & 0xffff }
  }

  it('constant tables match VGA.RKO (PlaneSlotStrideTable 0xE94, PlaneSlotDestAdjustTable 0xEB4)', () => {
    const code = parseRko(readAsset('VGA.RKO')).code
    const words = (o) => Array.from({ length: 16 }, (_, i) => ((code[o + i * 2] | (code[o + i * 2 + 1] << 8)) << 16) >> 16)
    expect(words(0xe94)).toEqual(PLANE_SLOT_STRIDE)
    expect(words(0xeb4)).toEqual(PLANE_SLOT_ADJUST)
  })

  it('sprite banks: the runtime lookup resolves every real frame to a sane L2SS header', () => {
    for (const [kind, g] of Object.entries(groups)) {
      expect(g.length, `bank ${kind}`).toBeGreaterThan(2)
      for (const { frames } of g) for (const f of frames) {
        expect(f.width).toBeGreaterThan(0); expect(f.width).toBeLessThanOrEqual(64)
        expect(f.height).toBeGreaterThan(0); expect(f.height).toBeLessThanOrEqual(64)
      }
    }
  })

  const outcomes = new Map()
  const count = (k) => outcomes.set(k, (outcomes.get(k) ?? 0) + 1)

  it('PrepareForDraw (0x8EA)', () => {
    const rng = makeRng(0x8ea)
    for (let i = 0; i < 300; i++) {
      w16(M + MAPF.scrollX, rng.pick([rng.int(0x500), rng.int(0x10000)]))
      w16(M + MAPF.scrollY, rng.pick([rng.int(0x200), rng.int(0x10000)]))
      run('PrepareForDraw', {}, (w) => PrepareForDraw(w), `case ${i}`)
    }
  })

  it('DrawBackBlock (0x534): map write modes, visibility, opaque and background blits', () => {
    const rng = makeRng(0x534)
    let level
    for (let i = 0; i < 1500; i++) {
      if (i % 100 === 0) level = vgaScene(rng)
      const si = A + V.BackBlockScratchObj
      const { cx, dx } = position(rng, level)
      w16(si, rng.chance(0.9) ? cx & 0xfff0 : cx)
      w16(si + 2, rng.chance(0.9) ? dx & 0xfff8 : dx)
      w16(si + 4, rng.int(0x400))
      w16(A + V.BlockDrawFlags, rng.pick([0, 0, 1, 2, 3]))
      run('DrawBackBlock', { si }, (w, r) => DrawBackBlock(w, r.si), `case ${i}`)
    }
  })

  it('PutPixelInBack (0xA04): copy-on-write, exhaustion hang, PMASK', () => {
    const rng = makeRng(0xa04)
    let level
    for (let i = 0; i < 3000; i++) {
      if (i % 150 === 0) level = vgaScene(rng, { exhaust: i % 600 === 450 })
      const { cx, dx } = position(rng, level)
      const end = run('PutPixelInBack', { ax: rng.int(0x10000), cx, dx, si: rng.int(0x10000) }, PutPixelInBack, `case ${i}`)
      count(`pixel ${end}`)
      if (end === 'hang') w16(A + V.wBlockAlloc, r16(A + V.wMaxUniqueBlock))
    }
    expect(outcomes.get('pixel hang') ?? 0).toBeGreaterThan(0)
    expect(outcomes.get('PutPixelInBack drew') ?? 0).toBeGreaterThan(1000)
  })

  it('PutBOBInBack (0xB94): burns real INTERN/MASKS/style sprites', () => {
    const rng = makeRng(0xb94)
    let level
    for (let i = 0; i < 3000; i++) {
      if (i % 150 === 0) level = vgaScene(rng, { exhaust: i % 600 === 450 })
      const { ax, bx } = pickSprite(rng, [0xc000, 0xc000, 0x8000, 0x0000])
      const { cx, dx } = position(rng, level)
      const end = run('PutBOBInBack', { ax, bx, cx, dx, si: rng.int(0x10000), di: rng.int(0x10000) }, PutBOBInBack, `case ${i}`)
      count(`burn ${end}`)
      // plane size >= 100h: DecodeL2SSPlaneCopy's skips use AH = plane size >> 8 (the AH quirk)
      const fr = groups[ax & 0xc000]?.[ax & 0x3fff]?.frames[bx]
      if (fr) {
        const x = (cx + fr.xOff) & 0xffff
        const y = (dx + fr.yOff) & 0xffff
        const pw = (((x + fr.width) + 15) & ~15) - (x & ~15)
        const ph = (((y + fr.height) + 7) & ~7) - (y & ~7)
        if ((pw >> 2) * ph >= 0x100) count('burn AH quirk')
      }
      if (end === 'hang') w16(A + V.wBlockAlloc, r16(A + V.wMaxUniqueBlock))
    }
    expect(outcomes.get('burn hang') ?? 0).toBeGreaterThan(0)
    expect(outcomes.get('burn AH quirk') ?? 0).toBeGreaterThan(50)
    expect(outcomes.get('PutBOBInBack drew') ?? 0).toBeGreaterThan(1000)
  })

  it('TakeBOBFromBack (0x10EB): digs real MASKS/INTERN/style sprites', () => {
    const rng = makeRng(0x10eb)
    let level
    for (let i = 0; i < 3000; i++) {
      if (i % 150 === 0) level = vgaScene(rng, { exhaust: i % 600 === 450 })
      const { ax, bx } = pickSprite(rng, [0x8000, 0x8000, 0xc000, 0x0000])
      const { cx, dx } = position(rng, level)
      const end = run('TakeBOBFromBack', { ax, bx, cx, dx, si: rng.int(0x10000), di: rng.int(0x10000) }, TakeBOBFromBack, `case ${i}`)
      count(`dig ${end}`)
      if (end === 'abandon') w16(A + V.wBlockAlloc, r16(A + V.wMaxUniqueBlock))
    }
    expect(outcomes.get('dig abandon') ?? 0).toBeGreaterThan(0)
    expect(outcomes.get('TakeBOBFromBack drew') ?? 0).toBeGreaterThan(1000)
    console.log([...outcomes].map(([k, n]) => `${k}:${n}`).join(' '))
  })

  it('preserved registers (PutPixelInBack AX/CX/DX/SI, PutBOBInBack SI, TakeBOBFromBack SI/DI)', () => {
    const rng = makeRng(77)
    const level = vgaScene(rng)
    for (let i = 0; i < 200; i++) {
      const { cx, dx } = position(rng, level)
      const r = { ax: rng.int(0x10000), bx: 0, cx, dx, si: rng.int(0x10000), di: rng.int(0x10000) }
      h.callEmu(['VGA', codeOffset('VGA', 'PutPixelInBack')], r, true)
      for (const k of ['ax', 'cx', 'dx', 'si']) expect(hex(cpu[k])).toBe(hex(r[k]))
      const s = pickSprite(rng, [0x8000, 0xc000])
      h.callEmu(['VGA', codeOffset('VGA', 'PutBOBInBack')], { ...r, ...s }, true)
      expect(hex(cpu.si)).toBe(hex(r.si))
      h.callEmu(['VGA', codeOffset('VGA', 'TakeBOBFromBack')], { ...r, ...s }, true)
      expect(hex(cpu.si)).toBe(hex(r.si)); expect(hex(cpu.di)).toBe(hex(r.di))
      w16(A + V.wBlockAlloc, r16(A + V.wMaxUniqueBlock))
    }
  })

  it('every instruction of every routine executed by the original', () => {
    const executed = new Set()
    for (const key of cpu.cache.keys()) if (Math.floor(key / 0x10000) === vgaSeg) executed.add(key & 0xffff)
    const routines = ['PrepareForDraw', 'DrawBackBlock', 'PutPixelInBack', 'SetAttrRegister', 'PutBOBInBack', 'BurnSpriteIntoBack',
      'DecodeSpritePlanesIntoScratch', 'DecodeL2SSPlaneCopy', 'DecodeL2SSPlaneIntoBack', 'BurnGatherCell', 'TakeBOBFromBack',
      'DigSpriteFromBack', 'CopyScratchCellToTile', 'DigGatherCell', 'EraseSpritePlanesInScratch', 'DecodeL2SSPlaneErase',
      'ClearL2SSPlaneInPMask']
    // trapped hang loops (the emulator stops at their first instruction)
    const allow = new Set([0x1035, 0x1038, 0x103a])
    const missed = []
    for (const r of routines) for (const o of routineBody('VGA', r)) if (!executed.has(o) && !allow.has(o)) missed.push(`${r}: ${insnText('VGA', o)}`)
    expect(missed).toEqual([])
    void BANK_SEG
  })
})
