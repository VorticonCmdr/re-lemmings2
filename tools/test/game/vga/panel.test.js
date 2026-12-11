// VGA.RKO skill panel (src/game/vga/panel.js) and the text it prints (src/game/vga/text.js:
// TEXT.RKO PrintText, VGA DrawChar/DrawMChar) against the original in the emulator on real
// levels (drawharness.js; the panel graphics, PANEL.DAT frames, GAL skill icons and the font as
// the original loaded them): DrawPanel's three paths, DrawSelected, DrawText, the field dispatch,
// DTGetVal, DrawIconText, DrawMapSize, ClearPanel, PrintText with random strings over every
// control code, alignment and wrapping. Compared: memory, VRAM planes, latches, registers, ports.
import { describe, it, expect } from 'vitest'
import { levelHarness, executedOffsets } from './drawharness.js'
import { makeRng, routineBody, insnText } from '../lemmings/harness/index.js'
import { DrawPanel, DrawSelected, DrawText, DTGetVal, DrawIconText, DrawMapSize, ClearPanel } from '../../../src/game/vga/panel.js'
import { PrintText, DrawChar, DrawMChar } from '../../../src/game/vga/text.js'
import { VS } from '../../../src/game/vga/segs.js'

const TEXT_FIELDS = ['DTmain_txt', 'DTin_txt', 'DTout_txt', 'DTtime_txt']

describe('VGA panel and text vs the original', () => {
  const h = levelHarness(40)
  const { at, A, cpu } = h
  const vgaSeg = h.machine.modules.VGA.codeSeg
  const textSeg = h.machine.modules.TEXT.codeSeg
  // the game's first DrawPanel (full build) loads PANEL+0 / PT's font pointer
  h.wr8(at.PANEL + 0x0e, 0)
  h.callEmu('DrawPanel')
  // the on-disk records, restored now and then
  const original = new Map(TEXT_FIELDS.map((n) => [n, Array.from({ length: 0x20 }, (_, i) => h.rd8(at[n] + i))]))
  const ptOriginal = Array.from({ length: 0x10 }, (_, i) => h.rd8(at.PT + i))

  /** a random string (printables, '%', control codes 1..0Dh with their operands), NUL-terminated */
  function randomString(rng, max) {
    const out = []
    const word = (v) => out.push(v & 0xff, (v >> 8) & 0xff)
    while (out.length < max - 9) {
      const r = rng.int(100)
      if (r < 70) out.push(rng.range(0x20, 0x7a))
      else if (r < 72) out.push(0x25)
      else if (r < 76) out.push(0x20)
      else {
        const c = rng.range(1, 13)
        out.push(c)
        if (c === 1) { word(rng.int(0x140)); word(rng.int(0x20)) }
        if (c === 7) { word(rng.int(0xc0)); word(rng.int(0x18)); word(rng.pick([0x140 - rng.int(0xc0), rng.range(8, 0x60)])); word(0x28) }
      }
    }
    out.push(0)
    return out
  }
  function randomPanelState(rng) {
    h.wr16(at.PANEL + 4, rng.int(12))
    h.wr16(at.PANEL + 6, rng.chance(0.5) ? h.rd16(at.PANEL + 4) : rng.int(12))
    h.wr16(at.PANEL + 0x0c, rng.pick([0, 0xfff, rng.int(0x1000), 1 << rng.int(12)]))
    h.wr8(at.PANEL + 0x0e, rng.int(16) | (rng.chance(0.8) ? 8 : 0))
    for (let i = 0; i < 8; i++) {
      h.wr8(at.IconVals + i, rng.pick([rng.int(100), rng.int(100), rng.range(100, 199), rng.int(256)]))
      h.wr16(at.IconsType + i * 2, rng.pick([0, rng.range(1, 60)]))
    }
    h.wr16(A + VS.CURSOR + 2, rng.pick([rng.int(0xa0), rng.range(0xa0, 0xc7)]))
    if (rng.chance(0.2)) h.wr16(A + VS.CursorCounter, rng.pick([0, 1, 0xffff]))
    for (const n of TEXT_FIELDS) {
      const rec = original.get(n)
      if (rng.chance(0.3)) rec.forEach((b, i) => h.wr8(at[n] + i, b))
      else if (n !== 'DTmain_txt') {
        // keep the 6-byte header (03h, 01h, x, y), new text
        const len = n === 'DTtime_txt' ? 4 : 2
        Array.from({ length: len }, () => rng.range(0x20, 0x7a)).concat([0]).forEach((b, i) => h.wr8(at[n] + 6 + i, b))
      }
    }
    if (rng.chance(0.5)) randomString(rng, 31).forEach((b, i) => h.wr8(at.DTmain_txt + i, b))
    ptOriginal.forEach((b, i) => h.wr8(at.PT + i, b))
  }

  it('DrawPanel (0x3BF0): full build, DrawText path, selection change; DrawSelected, DrawText', () => {
    const rng = makeRng(0x3bf0)
    for (let i = 0; i < 400; i++) {
      randomPanelState(rng)
      const k = rng.pick(['DrawPanel', 'DrawPanel', 'DrawPanel', 'DrawSelected', 'DrawText'])
      const fn = { DrawPanel, DrawSelected, DrawText }[k]
      h.run(k, {}, (w) => fn(w), `case ${i}`)
    }
  })

  it('PrintText (TEXT 0x0001): random strings over all control codes, alignment, wrapping', () => {
    const rng = makeRng(0x0001)
    const buf = at.FillTable // runtime-only scratch in the shared segment
    for (let i = 0; i < 1500; i++) {
      ptOriginal.forEach((b, k) => h.wr8(at.PT + k, b))
      h.wr16(at.PT, rng.int(0x40)); h.wr16(at.PT + 2, rng.int(0x10)); h.wr16(at.PT + 4, rng.pick([0x140, rng.range(0x10, 0x100)])); h.wr16(at.PT + 6, 0x28)
      h.wr16(at.PT + 0x93, rng.int(0x100)); h.wr16(at.PT + 0x95, rng.int(0x10))
      h.wr8(at.PT + 0x0a, (h.rd8(at.PT + 0x0a) & 0xc2) | rng.pick([0, 1, 4, 5, 8, 0x10, 0x20, 0x21]))
      const str = randomString(rng, rng.range(4, 120))
      str.forEach((b, k) => h.wr8(buf + k, b))
      const ctx = `case ${i} PT ${Array.from({ length: 0x10 }, (_, k) => h.rd8(at.PT + k).toString(16)).join(' ')} pen ${h.rd16(at.PT + 0x93).toString(16)},${h.rd16(at.PT + 0x95).toString(16)} str ${str.map((b) => b.toString(16)).join(' ')}`
      const out = h.run(['TEXT', 1], { si: buf, bp: at.PT }, (w, g) => PrintText(w, g), ctx)
      expect(cpu.si & 0xffff).toBe(out.si)
    }
  })

  it('DrawChar / DrawMChar (0x4078 / 0x4119), every character', () => {
    const rng = makeRng(0x4078)
    const font = { ds: h.rd16(at.PT + 0x0d), si: h.rd16(at.PT + 0x0f) }
    for (let i = 0; i < 600; i++) {
      const r = { ax: rng.pick([rng.int(0x140), rng.int(0x180)]), bx: rng.int(0x30), dx: i < 0x5b * 2 ? 0x20 + (i >> 1) : rng.range(0x20, 0x7a), ...font, es: 0xa000 }
      if (i & 1) h.run('DrawMChar', r, (w, g) => DrawMChar(w, g), `case ${i}`)
      else h.run('DrawChar', r, (w, g) => DrawChar(w, g), `case ${i}`)
    }
  })

  it('DTGetVal / DrawIconText / DrawMapSize / ClearPanel', () => {
    const rng = makeRng(0x3f2a)
    for (let v = 0; v < 256; v++) {
      const out = h.run('DTGetVal', { ax: v | (rng.int(256) << 8) }, (w, g) => DTGetVal(w, g), `value ${v}`)
      expect(cpu.ax & 0xffff).toBe(out.ax)
      expect(cpu.bx & 0xffff).toBe(out.bx)
    }
    for (let i = 0; i < 300; i++) {
      const d = () => 0x30 + rng.pick([rng.int(10), rng.int(10), rng.int(20)])
      h.run('DrawIconText', { ax: d() | (rng.pick([0x30 + rng.int(10), 0x30 + rng.int(10)]) << 8), cx: rng.int(0x140), dx: rng.int(0x20) }, (w, g) => DrawIconText(w, g), `case ${i}`)
    }
    for (let ax = 0; ax < 14; ax++) h.run('DrawMapSize', { ax }, (w, g) => DrawMapSize(w, g), `ax ${ax}`)
    h.run('ClearPanel', {}, (w) => ClearPanel(w))
  })

  it('every instruction of the panel and text routines executed by the original', () => {
    // not reached: DrawPanel's JMPF MEMError (GetMemPointer failing: PanelMemError in JS) and
    // PrintText's BOBFontDraw path (flag bit 1 clear: PT has 22h and nothing clears it - code 0Ch
    // is the OR 0FDh bug; BOBFontDraw is not transcribed, the JS calls it by name)
    const dead = { VGA: new Set([0x3cb5]), TEXT: new Set([0x55, 0x58, 0x5c, 0x5f, 0x62, 0x66, 0x67, 0x6a, 0x6f, 0x70, 0x73]) }
    const missed = []
    const vga = executedOffsets(cpu, vgaSeg)
    for (const r of ['DrawPanel', 'DrawSelected', 'DrawPanelSlot', 'DrawText', 'DrawTextDispatchChangedFields', 'DrawPanelField_ViaDTGetValIconText',
      'DrawPanelField_ViaTextRkoPrintText', 'DTGetVal', 'DrawIconText', 'DrawMapSize', 'ClearPanel', 'BlitL2SSToVRAM', 'BlitL2SSPlaneToVRAM', 'DrawChar', 'DrawMChar']) {
      for (const o of routineBody('VGA', r)) if (!vga.has(o) && !dead.VGA.has(o)) missed.push(`${r}: ${insnText('VGA', o)}`)
    }
    const text = executedOffsets(cpu, textSeg)
    for (const r of ['PrintText', 'MeasureWordWidth']) for (const o of routineBody('TEXT', r)) if (!text.has(o) && !dead.TEXT.has(o)) missed.push(`${r}: ${insnText('TEXT', o)}`)
    expect(missed).toEqual([])
  })
})
