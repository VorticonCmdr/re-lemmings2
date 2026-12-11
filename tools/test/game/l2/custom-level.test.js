// Levels written by lib/level.js serializeLevel - plain FORM files, not GSCM - in the ORIGINAL
// code (emulator, harness.js): LOAD.RKO's OpenFile reads a file that does not start with "GSCM"
// directly. No shipped level takes that path, so this is what proves an editor's export loads:
//  a) a shipped level re-written uncompressed sets up exactly like the compressed original;
//  b) a level built from nothing (lib/levelmodel.js) sets up identically in the original and the
//     JS setup, and runs in lockstep for 600 frames, with lemmings released and saved.
import { describe, it, expect } from 'vitest'
import { createMachine, runSession, runStartNewGame, diffMemory, readGameFile } from './harness.js'
import { createPair } from './mainloop-harness.js'
import { readAsset } from '../../testutil.js'
import { setupLevel } from '../../../src/game/l2/setup.js'
import { parseLevel, serializeLevel } from '../../../src/lib/level.js'
import { parseStyle } from '../../../src/lib/style.js'
import { createEmptyLevel, setCell, addObject, validateLevel } from '../../../src/lib/levelmodel.js'

const readModule = (n) => readAsset(`${n}.RKO`)
const fmt = (d) => d.map((x) => `${x.where}: a ${x.emu.toString(16)} b ${x.js.toString(16)}`).join('\n')
/** game files, with LEVELS\LEVELnnn.DAT replaced */
const withLevel = (n, bytes) => (p) => (p.toLowerCase().replace(/\//g, '\\') === `levels\\level${String(n).padStart(3, '0')}.dat` ? bytes : readGameFile(p))

function emuSetup(level, readFile) {
  const h = createMachine({ readFile })
  runSession(h)
  runStartNewGame(h, { level, lemmings: 60 })
  return h
}

/** a small playable Classic level: a floor, a wall at the right, an entrance and an exit on the floor */
export function buildTestLevel() {
  const style = parseStyle(readAsset('STYLES/CLASSIC.DAT'))
  const solid = style.tiles.findIndex((t) => t.pixels.every((p) => p !== 0))
  const level = createEmptyLevel({ style: 0, sizeCode: 3, name: 'Editor test', minutes: 3 })
  level.xScreenExtension = 0
  level.yScreenExtension = 0
  for (let col = 1; col < 21; col++) for (const row of [17, 18]) setCell(level, col, row, { tile: solid })
  for (let row = 10; row < 17; row++) setCell(level, 20, row, { tile: solid, steel: true })
  level.skills[0] = { skillId: 7, amount: 10 }
  level.skills[1] = { skillId: 51, amount: 5 }
  addObject(level, { objectId: 0, x: 48, y: 80 })
  addObject(level, { objectId: 1, x: 240, y: 112 })
  return { level, style }
}

describe('custom level files in the original code', () => {
  it('LEVEL010 written uncompressed sets up exactly like the GSCM original', { timeout: 60000 }, () => {
    const plain = serializeLevel(parseLevel(readAsset('LEVELS/LEVEL010.DAT')))
    expect(String.fromCharCode(...plain.subarray(0, 4))).toBe('FORM')
    const a = emuSetup(10, readGameFile)
    const b = emuSetup(10, withLevel(10, plain))
    expect(fmt(diffMemory(a, b.cpu.mem, 8))).toBe('')
  })

  it('a level built from nothing: valid, the original and the JS setup agree', { timeout: 60000 }, () => {
    const { level, style } = buildTestLevel()
    const problems = validateLevel(level, style).filter((p) => p.severity === 'error')
    expect(problems).toEqual([])
    const bytes = serializeLevel(level)
    const readFile = withLevel(5, bytes)
    const h = emuSetup(5, readFile)
    const m = setupLevel({ readModule, readFile, level: 5, lemmings: 60 })
    expect(fmt(diffMemory(h, m.mem, 8))).toBe('')
  })

  it('a level built from nothing runs in lockstep with the original; lemmings are released and saved', { timeout: 120000 }, () => {
    const { level } = buildTestLevel()
    const p = createPair({ level: 5, readFile: withLevel(5, serializeLevel(level)) })
    expect(p.diff()).toEqual([])
    const idle = { mouse: { x: 0xb8, y: 0x60, buttons: 0 }, keys: [], ticks: 4 }
    for (let f = 0; f < 600; f++) {
      const r = p.frame(idle)
      expect(r.js.exit).toBe(r.emu.exit)
      const d = p.diff()
      if (d.length) expect(d, `frame ${f}`).toEqual([])
    }
    const { m } = p
    expect(m.s16(m.at.TotalReleased)).toBeGreaterThan(5)
    expect(m.s16(m.at.TotalHome)).toBeGreaterThan(0)
  })
})
