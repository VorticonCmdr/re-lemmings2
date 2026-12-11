// VGA.RKO background/scroll/palette routines (src/game/vga/background.js, scroll.js,
// palette.js) against the original machine code in the emulator, on real levels set up by the
// original's own StartNewGame (emulator) and by the l2 tree (JS): random scroll positions,
// page/row selectors, dirty maps, mode flags, palettes, fade states, fill-emitter records,
// block-object flags/frames and random VRAM, compared after every call: memory, VRAM planes,
// every VGA register (Sequencer, GC, Attribute, CRTC, DAC, latches) and the port log.
import { describe, it, expect } from 'vitest'
import { levelPair, blockPieces, executedIn } from './background-harness.js'
import { makeRng, routineBody, insnText } from '../lemmings/harness/index.js'
import { parseRko } from '../../../src/lib/rko.js'
import { readAsset } from '../../testutil.js'
import { V, MAPF, SCRF } from '../../../src/game/vga/layout.js'
import {
  DrawTheBack, DrawBlock, DrawABackBlock, AnimateBlockObject, AnimateBlockObjectDn, DrawFillPixels, ClearVRAM,
  FILL_PIXEL_PLANES,
} from '../../../src/game/vga/background.js'
import {
  ReplaceBack, DrawTopStrip, DrawBottomStrip, DrawLeftStrip, DrawRightStrip, SetScroll, SetScrollNoPan, WaitBlank,
  DrawStrips, SCROLL_TABLES,
} from '../../../src/game/vga/scroll.js'
import {
  SetLevelColours, FadePalette, CycleOutline, SetMode, GALSetMode, AnimSetMode, SetVGACols, GetVGACols,
  DEFAULT_HIGH_PALETTE,
} from '../../../src/game/vga/palette.js'

const executed = new Set()
const cases = new Map()
const count = (k) => cases.set(k, (cases.get(k) ?? 0) + 1)

it('constant tables match VGA.RKO (DefaultHighPaletteRGB, FillPixelPlaneTable, scroll tables)', () => {
  const code = parseRko(readAsset('VGA.RKO')).code
  expect([...code.subarray(0x3593, 0x3593 + 0x3c)]).toEqual(DEFAULT_HIGH_PALETTE)
  const words = (o, n) => Array.from({ length: n }, (_, i) => code[o + i * 2] | (code[o + i * 2 + 1] << 8))
  expect(words(0x388a, 16)).toEqual(FILL_PIXEL_PLANES)
  const sb = (o) => [...code.subarray(o, o + 4)].map((b) => (b << 24) >> 24)
  expect(sb(0x45e2)).toEqual(SCROLL_TABLES.panA); expect(sb(0x45e6)).toEqual(SCROLL_TABLES.adjA)
  expect(sb(0x45ea)).toEqual(SCROLL_TABLES.panB); expect(sb(0x45ee)).toEqual(SCROLL_TABLES.adjB)
  expect(words(0x45f2, 4)).toEqual(SCROLL_TABLES.rowUp); expect(words(0x45fa, 4)).toEqual(SCROLL_TABLES.rowDown)
})

for (const [level, seed] of [[10, 1], [61, 2]]) {
  describe(`random cases on LEVEL${String(level).padStart(3, '0')}`, () => {
    const h = levelPair(level)
    const { at, A } = h
    const M = at.MAP
    const SC = A + V.SCREEN
    const rng = makeRng(0x5ca1 + seed)
    const vgaSeg = h.emu.machine.modules.VGA.codeSeg
    const l2Seg = h.emu.machine.modules.L2.codeSeg

    function run(name, regs, js, ctx = '', far = true) {
      h.sync()
      h.call(name, regs, far)
      js(h.w, { ...regs })
      executedIn(h.cpu, vgaSeg, executed)
      for (const o of executedIn(h.cpu, l2Seg)) executed.add(0x10000 + o)
      count(Array.isArray(name) ? name[1] : name)
      const d = h.diffs(8)
      if (d.length) throw new Error(`${name} differs ${ctx}\n  ${d.join('\n  ')}`)
    }

    const pick = (a) => a[rng.int(a.length)]
    const span = (lo, hi) => (hi > lo ? rng.range(lo, hi) : lo)
    /** random but plausible scroll/page state (emulator side) */
    function scene() {
      const sx = span(h.r16(M + MAPF.scrollMinX), h.r16(M + MAPF.scrollMaxX))
      const sy = span(h.r16(M + MAPF.scrollMinY), h.r16(M + MAPF.scrollMaxY))
      h.w16(M + MAPF.scrollX, rng.chance(0.8) ? sx & 0xfff0 : rng.chance(0.5) ? sx : rng.range(-0x40, 0x10) & 0xffff)
      h.w16(M + MAPF.scrollY, rng.chance(0.8) ? sy & 0xfff8 : sy)
      h.w16(SC + SCRF.xByte, rng.chance(0.7) ? h.r16(M + MAPF.scrollX) >> 2 : rng.int(0x100))
      h.w16(SC + SCRF.pageRowSel, rng.chance(0.7) ? 0xd0 : rng.int(27) * 8)
      h.w16(SC + SCRF.xPhase, pick([0, 2]))
      h.w16(SC + SCRF.drawPage, pick([0x0f60, 0x5d60, 0x0f60 + rng.int(0x60), rng.int(0x10000)]))
      h.w16(SC + SCRF.backPage, pick([0xab60, 0xab60 + rng.int(0x60), rng.int(0x10000)]))
      h.w16(SC + SCRF.modeFlags, pick([0, 0, 0x40, 0x80, 0xc0, rng.int(0x400)]))
      h.call('PrepareForDraw')
      if (rng.chance(0.2)) h.w16(SC + SCRF.xPhase, rng.pick([0, 2, rng.int(0x10000)]))
    }
    function randomVram() {
      for (let p = 0; p < 4; p++) for (let i = 0; i < 0x10000; i += 1 + rng.int(8)) h.emuVga.planes[p][i] = rng.int(256)
    }
    function randomDirty() {
      for (const base of [A + V.DirtyMapA, A + V.DirtyMapB]) {
        const mode = rng.int(4)
        for (let i = 0; i < 0x4e0; i++) {
          const v = mode === 0 ? 0 : mode === 1 ? (rng.chance(0.15) ? 1 : 0) : mode === 2 ? (rng.chance(0.6) ? 1 : rng.int(3)) : 1
          h.w8(base + i, v)
        }
      }
      if (rng.chance(0.2)) { const t = h.r16(A + V.DirtyMapPtrs); h.w16(A + V.DirtyMapPtrs, h.r16(A + V.DirtyMapPtrs + 2)); h.w16(A + V.DirtyMapPtrs + 2, t) }
    }

    it('DrawTheBack (0x1F5)', () => {
      randomVram()
      for (let i = 0; i < 40; i++) { scene(); run('DrawTheBack', {}, DrawTheBack, `case ${i}`) }
    })

    it('ReplaceBack (0x419A): page copies, edge copies, dirty-map runs', () => {
      for (let i = 0; i < 160; i++) {
        if (i % 20 === 0) randomVram()
        scene()
        randomDirty()
        const f = pick([0, 0, 0, 0x100, 0x200, 0x300]) | (rng.int(0x20) & 0x1e) | pick([0, 0, 0x40, 0x80, 0xc0])
        h.w16(SC + SCRF.modeFlags, f)
        if (rng.chance(0.3)) h.w16(SC + SCRF.pageRowSel, rng.int(0x200))
        run('ReplaceBack', {}, ReplaceBack, `case ${i} flags ${f.toString(16)}`)
      }
    })

    it('strips (DrawTop/Bottom/Left/RightStrip) and DrawStrips (L2 0x37DF)', () => {
      randomVram()
      const strips = [['DrawTopStrip', DrawTopStrip], ['DrawBottomStrip', DrawBottomStrip], ['DrawLeftStrip', DrawLeftStrip], ['DrawRightStrip', DrawRightStrip]]
      for (let i = 0; i < 120; i++) {
        scene()
        randomDirty()
        const [name, fn] = strips[i % 4]
        run(name, {}, fn, `case ${i}`)
      }
      const S1 = at.SCREEN1
      for (let i = 0; i < 24; i++) {
        scene()
        randomDirty()
        for (let k = 0; k < 0x22; k++) h.w8(S1 + k, h.r8(SC + k))
        for (let k = 0; k < 0x1c; k++) h.w8(at.MAP1 + k, h.r8(M + k))
        h.w16(S1 + 0x20, rng.int(0x20) & 0x1e)
        h.w8(at.SCROLLflags1, rng.int(0x100))
        run(['L2', 'DrawStrips'], {}, DrawStrips, `case ${i}`)
      }
    })

    it('SetScroll (0x451C), SetScrollNoPan (0x4602), WaitBlank (0x36AC)', () => {
      const S1 = at.SCREEN1
      for (let i = 0; i < 200; i++) {
        h.w16(S1, rng.int(8) * 0x60); h.w16(S1 + 2, rng.int(0x100)); h.w16(S1 + 6, pick([0x0f60, 0x5d60, rng.int(0x10000)]))
        h.w16(S1 + 0x20, pick([0, 1, 0x40, 0x41, rng.int(0x400)]))
        h.w16(at.MAP1, rng.int(0x800))
        h.w8(at.SCROLLflags1, pick([0, 0x20, 0x10, 0x80, 0x48, 0x08, rng.int(0x100)]))
        const ax = pick([0, 1, 2, 3, 4, rng.int(0x10000)])
        run('SetScroll', { ax }, (w, r) => SetScroll(w, r.ax), `case ${i}`)
        if (i % 4 === 0) run('SetScrollNoPan', {}, SetScrollNoPan, `case ${i}`)
        if (i % 4 === 1) run('WaitBlank', {}, WaitBlank, `case ${i}`)
      }
    })

    it('DrawBlock (0x398) and DrawFillPixels (0x3791)', () => {
      randomVram()
      for (let i = 0; i < 300; i++) {
        if (i % 20 === 0) scene()
        const si = A + V.BackBlockScratchObj
        const sx = h.r16(M + MAPF.scrollX)
        const sy = h.r16(M + MAPF.scrollY)
        h.w16(si, (rng.chance(0.85) ? sx + rng.range(-0x20, 0x180) : rng.int(0x10000)) & pick([0xfff0, 0xffff]))
        h.w16(si + 2, (rng.chance(0.85) ? sy + rng.range(-0x10, 0xd0) : rng.int(0x10000)) & pick([0xfff8, 0xffff]))
        h.w16(si + 4, rng.int(0x400))
        if (rng.chance(0.5)) {
          // background flag and partly solid PMASK under the block (the masked blit's pixel paths)
          const x = h.r16(si)
          const y = h.r16(si + 2)
          const cell = (h.r16((h.r16(M + MAPF.rowTable) + (y >>> 3) * 2) & 0xffff) + (x >>> 2)) & 0xffff
          const ms = h.r16(M + MAPF.mapSeg)
          h.cpu.write8(ms, cell, h.cpu.read8(ms, cell) | 0x40)
          const pm = h.r16(at.PMASK + 6)
          const stride = h.r16(at.PMASK)
          for (let r = 0; r < 8; r++) for (let b = 0; b < 2; b++) h.cpu.write8(pm, (((y + r) * stride) & 0xffff) + (x >>> 3) + b, rng.pick([0, 0xff, rng.int(0x100)]))
        }
        run('DrawBlock', { si }, (w, r) => DrawBlock(w, r.si), `case ${i}`)
      }
      for (let i = 0; i < 60; i++) {
        if (i % 10 === 0) scene()
        const sx = h.r16(M + MAPF.scrollX)
        const sy = h.r16(M + MAPF.scrollY)
        for (let g = 0; g < 4; g++) {
          const base = at.FillTable + g * 0x1e8
          h.w16(base, pick([0, 1, 2, 4, 4, rng.int(0x10000)]))
          for (let k = 0; k < 0x50; k++) {
            const r = base + 8 + k * 6
            const zero = rng.chance(0.3)
            h.w16(r, zero ? 0 : (rng.chance(0.9) ? sx + rng.range(-0x10, 0x170) : rng.int(0x10000)))
            h.w16(r + 2, zero ? 0 : (rng.chance(0.9) ? sy + rng.range(-0x10, 0xd0) : rng.int(0x10000)))
            h.w16(r + 4, pick([0, 1, rng.int(0x10000)]))
          }
        }
        run('DrawFillPixels', {}, DrawFillPixels, `case ${i}`)
      }
    })

    it('DrawABackBlock (0x938), AnimateBlockObject (0x0) / Dn (0x3D) on the level\'s block objects', () => {
      const pieces = blockPieces(h)
      expect(pieces.length).toBeGreaterThan(0)
      scene()
      for (let i = 0; i < 400; i++) {
        if (i % 50 === 0) scene()
        const p = pick(pieces)
        const f = h.r16(p + 4)
        h.w16(p + 4, (f & 0x80ff) | (rng.int(0x20) << 8 & 0x1f00))
        h.w16(at.PANEL + 4, pick([0, 0, 0, 8, 0x0b]))
        const def = h.r16((h.r16(at.BlockIndex) + (f & 0xff) * 2) & 0xffff)
        const n = h.r16(def)
        h.w16(p + 6, rng.chance(0.9) ? rng.int(n) : rng.int(0x10000) & 0x7fff)
        if (h.r16(p + 6) >= n && i % 3 === 0) h.w16(p + 6, 0)
        if (h.r16(p + 6) >= n) h.w16(p + 6, 0) // a frame past the table would draw from garbage pointers
        h.w16(A + V.BlockDrawFlags, rng.int(4))
        const k = i % 3
        if (k === 0) run('DrawABackBlock', { si: p }, (w, r) => DrawABackBlock(w, r.si), `case ${i}`)
        else if (k === 1) run('AnimateBlockObject', { di: p, ax: h.r16(p + 4) }, (w, r) => AnimateBlockObject(w, r), `case ${i}`)
        else run('AnimateBlockObjectDn', { di: p, ax: h.r16(p + 4) }, (w, r) => AnimateBlockObjectDn(w, r), `case ${i}`)
      }
    })

    it('ClearVRAM, SetLevelColours, FadePalette, CycleOutline, SetMode, GALSetMode, AnimSetMode, Set/GetVGACols', () => {
      randomVram()
      run('ClearVRAM', {}, ClearVRAM)
      const pal = (base, n, max) => { for (let i = 0; i < n; i++) h.w8(base + i, rng.int(max)) }
      for (let i = 0; i < 60; i++) {
        pal(A + 0x3217, 0x300, rng.chance(0.9) ? 0x40 : 0x100)
        pal(A + 0x3517, 0x300, rng.chance(0.9) ? 0x40 : 0x100)
        h.w16(at.MonoFlag, pick([0, 0, 1]))
        const k = i % 6
        if (k === 0) run('SetLevelColours', {}, SetLevelColours, `case ${i}`)
        else if (k === 1) run('SetMode', {}, SetMode, `case ${i}`)
        else if (k === 2) run('GALSetMode', {}, GALSetMode, `case ${i}`)
        else if (k === 3) run('CycleOutline', {}, CycleOutline, `case ${i}`)
        else if (k === 4) run('SetVGACols', { si: A + 0x3217 + rng.int(0x300), cx: rng.int(0x10000) }, (w, r) => SetVGACols(w, r), `case ${i}`)
        else run('GetVGACols', { di: A + 0x3517 + rng.int(0x200), cx: rng.chance(0.3) ? rng.int(0x100) << 8 : rng.int(0x10000) & 0xff3f }, (w, r) => GetVGACols(w, r), `case ${i}`)
        for (let s = 0; s < 6; s++) {
          h.w8(A + 0x3216, pick([1, 8, 4, 0, 9, 12, rng.int(0x100)]))
          run('FadePalette', {}, FadePalette, `case ${i}.${s}`)
        }
      }
      // fades to completion (the clearing of the fFade bit)
      for (const bit of [1, 8, 4]) {
        h.w8(A + 0x3216, bit)
        for (let s = 0; s < 20; s++) run('FadePalette', {}, FadePalette, `fade ${bit}.${s}`)
        expect(h.r8(A + 0x3216) & bit).toBe(0)
      }
      run('AnimSetMode', {}, (w) => AnimSetMode(w, SetScroll), '', false)
    })
  })
}

it('every instruction of every routine executed by the original', () => {
  const routines = ['DrawTheBack', 'BlitTile16x8', 'DrawBlock', 'DrawABackBlock', 'NextBlockFrame', 'AnimateBlockObject',
    'AnimateBlockObjectDn', 'DrawFillPixels', 'ClearVRAM', 'ReplaceBack', 'CopyRightEdgeToDrawPage', 'CopyLeftEdgeToDrawPage',
    'CopyTopRowToDrawPage', 'CopyBottomRowToDrawPage', 'DrawTopStrip', 'DrawBottomStrip', 'DrawLeftStrip', 'DrawRightStrip',
    'DrawTileRowToBack', 'DrawTileColumnToBack', 'BlitTile16x8Column', 'SetScroll', 'SetScrollNoPan', 'SetCRTCStartAndPan',
    'WaitBlank', 'SetLevelColours', 'FadePalette', 'CycleOutline', 'SetVGACols', 'GetVGACols', 'SetMode', 'GALSetMode',
    'AnimSetMode', 'SetCRTCLineCompare']
  const missed = []
  // CycleOutline always passes CL = 3: its `inc ch` (count 0 = 256) never runs
  executed.add(0x3746)
  for (const r of routines) for (const o of routineBody('VGA', r)) if (!executed.has(o)) missed.push(`${r}: ${insnText('VGA', o)}`)
  for (const o of routineBody('L2', 'DrawStrips')) if (!executed.has(0x10000 + o)) missed.push(`L2 DrawStrips: ${insnText('L2', o)}`)
  // DrawBlock's unreachable old inline blit (0x421..0x52F) is not part of its body (no flow into it)
  expect(missed).toEqual([])
  console.log([...cases].map(([k, n]) => `${k}:${n}`).join(' '))
})
