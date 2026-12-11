// VGA.RKO mouse cursor (src/game/vga/cursor.js) against the original in the emulator on a real
// level (drawharness.js): DrawCursor's save/restore latch copies at every screen edge, all four
// planes / scroll adjusts, the visibility counter (CursorON/OFF, negative, -2), the three shapes
// (MakeCursorFan/Box/Cross, the Cross skip), random VGA register state saved and restored.
// Compared: memory, VRAM planes, latches, VGA registers, port log.
import { describe, it, expect } from 'vitest'
import { levelHarness, executedOffsets, randomView } from './drawharness.js'
import { makeRng, routineBody, insnText } from '../lemmings/harness/index.js'
import { DrawCursor, CursorON, CursorOFF, MakeCursorFan, MakeCursorBox, MakeCursorCross } from '../../../src/game/vga/cursor.js'
import { VS } from '../../../src/game/vga/segs.js'

describe('VGA cursor vs the original', () => {
  const h = levelHarness(12)
  const { at, A, cpu } = h
  const C = A + VS.CURSOR
  const vgaSeg = h.machine.modules.VGA.codeSeg

  /** random register state the cursor code saves and restores */
  function randomRegs(rng) {
    const v = h.emuVga
    v.out(0x3c4, 2); v.out(0x3c5, rng.int(16))
    v.out(0x3ce, 5); v.out(0x3cf, rng.pick([0x40, 0x41]))
    // (only states the hw.js model covers and the game uses: write modes 0/1, no rotate/function)
    v.out(0x3ce, 3); v.out(0x3cf, 0)
    v.out(0x3ce, 8); v.out(0x3cf, 0xff)
    v.out(0x3ce, 1); v.out(0x3cf, rng.pick([0, 0x0f]))
    v.out(0x3ce, rng.int(9)); v.out(0x3c4, rng.int(5))
  }
  // x <= 10h leaves a column count <= 0 and y = 0 a row count of 0 - `loop` with CX = 0 runs
  // 65536 times (the original would scribble over VRAM for seconds); the mouse range keeps the
  // game away from both, so the positions stay inside x 11h.., y 1..
  function position(rng) {
    h.wr16(C, rng.pick([rng.range(0x11, 0x14f), rng.range(0x11, 0x24), 0x150 - rng.int(8), rng.range(0x11, 0x150)]))
    h.wr16(C + 2, rng.pick([rng.range(1, 199), rng.range(1, 0x14), 200 - rng.int(0x14), 0xb0 + rng.range(-4, 4), rng.range(1, 0xd0)]))
  }

  it('DrawCursor / CursorON / CursorOFF / MakeCursor*: random sequences', () => {
    const rng = makeRng(0x17a2)
    const ops = {
      draw: ['DrawCursor', (w) => DrawCursor(w)],
      on: ['CursorON', (w) => CursorON(w)],
      off: ['CursorOFF', (w) => CursorOFF(w)],
      box: ['MakeCursorBox', (w) => MakeCursorBox(w)],
      cross: ['MakeCursorCross', (w) => MakeCursorCross(w)],
    }
    let negatives = 0
    position(rng)
    for (let i = 0; i < 3000; i++) {
      if (i % 200 === 0) randomView(h, rng)
      if (rng.chance(0.05)) h.wr16(A + VS.ScrollAdjust, rng.int(8))
      if (rng.chance(0.05)) h.wr16(A + VS.CursorCounter, rng.pick([0, 1, 2, 5, 0xffff, 0xfffe, 0xfffd, 0x8000]))
      if (rng.chance(0.3)) position(rng)
      if (rng.chance(0.2)) randomRegs(rng)
      h.wr16(at.PANEL + 4, rng.pick([0, 0xa, 3]))
      if ((h.rd16(A + VS.CursorCounter) & 0x8000) !== 0) negatives++
      const k = rng.pick(['draw', 'draw', 'draw', 'draw', 'on', 'off', 'box', 'cross', 'fan'])
      if (k === 'fan') {
        const ax = rng.pick([0, 1, 2, 3, rng.word()])
        const out = h.run('MakeCursorFan', { ax }, (w, g) => MakeCursorFan(w, g), `case ${i}`)
        expect(cpu.ax & 0xffff).toBe(out.ax)
      } else h.run(ops[k][0], {}, ops[k][1], `case ${i}`)
    }
    expect(negatives).toBeGreaterThan(50)
  })

  it('every instruction of the cursor routines executed by the original', () => {
    const executed = executedOffsets(cpu, vgaSeg)
    // 0x1869 (counter clamp after `dec ... jns`) is dead: the counter is known >= 1 there
    const dead = new Set([0x1869])
    const missed = []
    for (const r of ['DrawCursor', 'CursorRestoreUnder', 'CursorRestoreUnderNow', 'CursorSaveUnder', 'CursorDrawIfShown', 'CursorDrawShape',
      'SaveVGARegs', 'RestoreVGARegs', 'CursorOFF', 'CursorON', 'MakeCursorFan', 'MakeCursorBox', 'MakeCursorCross']) {
      for (const o of routineBody('VGA', r)) if (!executed.has(o) && !dead.has(o)) missed.push(`${r}: ${insnText('VGA', o)}`)
    }
    expect(missed).toEqual([])
  })
})
