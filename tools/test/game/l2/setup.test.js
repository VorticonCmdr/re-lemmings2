// The level setup (src/game/l2/setup.js) against the ORIGINAL: L2.RKO's session part and
// StartNewGame run in the emulator on the real game files up to the InitProcess call, the JS
// transcription runs on its own memory, and the two must agree byte for byte from the shared
// segment to the end of conventional memory (harness.js diffMemory: everything except LOAD.RKO's
// file-layer scratch and the harness's music-driver pointer).
//
// Default: one level per tribe (12 styles; 5/110/116 also have valves and fill emitters) plus a
// practice-mode run. L2_ALL=1 compares all 124 levels (~2.5 min; last run: all identical).
import { describe, it, expect } from 'vitest'
import { readdirSync } from 'node:fs'
import { createMachine, runSession, runStartNewGame, diffMemory, readGameFile } from './harness.js'
import { readAsset, GAME_ROOT } from '../../testutil.js'
import { setupLevel } from '../../../src/game/l2/setup.js'
import { L2V } from '../../../src/game/l2/layout.js'

const readModule = (n) => readAsset(`${n}.RKO`)
const ALL = !!process.env.L2_ALL
const allLevels = () => readdirSync(`${GAME_ROOT}LEVELS`).filter((n) => /^LEVEL\d{3}\.DAT$/i.test(n)).map((n) => +n.slice(5, 8))
const LEVELS = ALL ? allLevels() : [5, 16, 27, 38, 49, 50, 61, 72, 83, 94, 110, 116]

const fmt = (d) => d.map((x) => `${x.where}: emu ${x.emu.toString(16)} js ${x.js.toString(16)}`).join('\n')

function compare(level, { practice = false, lemmings = 60 } = {}) {
  const h = createMachine()
  runSession(h)
  runStartNewGame(h, { level, practice: practice ? 0xff : 0, lemmings })
  const m = setupLevel({ readModule, readFile: readGameFile, level, practice, lemmings })
  return { h, m, diff: diffMemory(h, m.mem, 8) }
}

describe('level setup vs the original', () => {
  for (const level of LEVELS) {
    it(`LEVEL${String(level).padStart(3, '0')}`, { timeout: 30000 }, () => {
      const { m, diff } = compare(level)
      expect(fmt(diff)).toBe('')
      // sanity: the state is a real level (objects, animations, solid terrain)
      expect(m.s16(m.L(L2V.pObjList))).toBeGreaterThan(m.L(L2V.ObjList))
      expect(m.s8(m.at.LemmingLoadList)).toBeGreaterThan(2)
      const pm = m.segment(m.s16(m.at.PMASK + 6))
      expect(pm.some((b) => b !== 0)).toBe(true)
    })
  }
  it('practice mode (the level\'s skills redirected, 20 uses each), 40 lemmings', { timeout: 30000 }, () => {
    expect(fmt(compare(3, { practice: true, lemmings: 40 }).diff)).toBe('')
  })
})

describe('level setup (JS only)', () => {
  it('sets up every level file without error', { timeout: 30000 }, () => {
    for (const level of allLevels()) {
      const m = setupLevel({ readModule, readFile: readGameFile, level })
      expect(m.s16(m.L(L2V.CurrentStyle)), `level ${level}`).toBeLessThan(12)
    }
  })
})
