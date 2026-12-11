/**
 * The frame-stepped API on its own (no emulator): MENU.GAL as L2's RunMainMenuScript calls it,
 * pointer moved onto the buttons and clicked - the choice comes back in context word 0, as
 * L2.RKO reads it (@0x75D); Escape ends the intro with CF (PlayIntroSequence then skips the rest).
 */
import { describe, it, expect } from 'vitest'
import { readAsset } from '../../testutil.js'
import { readGameFile } from '../l2/harness.js'
import { createSetupMachine } from '../../../src/game/l2/machine.js'
import { createVgaHw } from '../../../src/game/vga/hw.js'
import { createGalRuntime, startGal } from '../../../src/game/gal/runtime.js'

const GAL_DATA = 0x7545
function fresh() {
  const m = createSetupMachine({ readModule: (n) => readAsset(`${n}.RKO`), readFile: readGameFile })
  m.w16(0x40, 0x63, 0x3d4)
  m.ws16((m.at.BIOS + 2) & 0xffff, 0x3d4)
  const hw = createVgaHw()
  hw.out(0x3d4, 0x2813, 2)
  return { m, hw, rt: createGalRuntime(m, { hw }) }
}

/** wait `n` frames, then hold the pointer on (x, y) and click */
function clickAt(s, x, y) {
  for (let n = 0; n < 250; n++) s.step({ mouse: { x, y, buttons: 0 } })
  for (let n = 0; n < 400 && !s.done; n++) s.step({ mouse: { x, y, buttons: n % 20 < 3 ? 1 : 0 } })
}

describe('GAL runtime step API', () => {
  for (const [label, x, y, want] of [['PLAY', 40, 133, 5], ['MAP', 40, 158, 6], ['PREFS', 40, 184, 7], ['LOAD', 272, 133, 8], ['SAVE', 272, 158, 9], ['EXIT', 272, 184, 10], ['PRACTICE', 160, 184, 11], ['INTRO', 160, 158, 13]]) {
    it(`main menu: clicking ${label} returns ${want}`, () => {
      const { m, rt } = fresh()
      const s = startGal(rt, { ax: 0x0d, bx: 7, cx: 3, dx: 0x0a, es: m.S, di: GAL_DATA })
      clickAt(s, x, y)
      expect(s.done).toBe(true)
      expect(s.cf).toBe(0)
      expect(m.r16(m.S, GAL_DATA)).toBe(want)
    })
  }
  it('intro: Escape leaves with CF', () => {
    const { m, rt } = fresh()
    const s = startGal(rt, { ax: 2, bx: 3, cx: 0x83, dx: 2, es: m.S, di: GAL_DATA })
    // Esc pressed and released in different frames (GAL needs to see 1Bh, then 0), every 100
    // frames - the logo part of INTRO.GAL turns the abort off (SessionActiveFlag 0) at first
    let n = 0
    for (; n < 1000 && !s.done; n++) s.step({ keys: n % 100 === 50 ? [0x01] : n % 100 === 52 ? [0x81] : [] })
    expect(s.done).toBe(true)
    expect(s.cf).toBe(1)
  })
})
