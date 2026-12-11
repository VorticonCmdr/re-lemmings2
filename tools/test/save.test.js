import { describe, it, expect } from 'vitest'
import { parseSave, serializeSave, emptySave, SAVE_SIZE } from '../src/lib/save.js'
import { runOriginal } from './game/frontend/harness.js'
import { FE } from '../src/game/frontend/layout.js'

/**
 * No savegame ships with the game, so the bytes come from the original code itself: L2.RKO's
 * ColdStart runs in the emulator (tools/test/game/frontend/harness.js) and saves twice through the
 * SAVE screen (its .GAL script answered by the harness) - SAVE.DAT as the game writes it.
 */
function originalSave() {
  const progress = Array.from({ length: 240 }, (_, i) => ((i & 1) ? (i >> 1) % 4 : (i >> 1) * 3 - 7))
  const names = (s) => [...s, '\0'].map((c) => c.charCodeAt(0))
  const r = runOriginal({ snap: false, script: [
    { script: 0x0d, words: { 0: 9 }, l2: { [FE.Progress]: progress, [FE.CurrentTribe]: 7 } },
    { script: 0x13, words: { 0x64: 3, 0x6e: 1 }, bytes: { [0x3e8 + 50]: names('Polar run') } },
    { script: 0x0d, words: { 0: 9 }, l2: { [FE.CurrentTribe]: 11 } },
    { script: 0x13, words: { 0x64: 8, 0x6e: 1 }, bytes: { [0x3e8 + 175]: names('x'.repeat(24)) } },
    { script: 0x0d, words: { 0: 0x0a } },
  ] })
  return r.files.read('save.dat')
}

describe('SAVE.DAT', () => {
  const bytes = originalSave()

  it('parses the file the original writes', () => {
    expect(bytes.length).toBe(SAVE_SIZE)
    const { slots } = parseSave(bytes)
    expect(slots.map((s) => s.name)).toEqual(['<Unsaved Position>', '<Unsaved Position>', 'Polar run', '<Unsaved Position>', '<Unsaved Position>', '<Unsaved Position>', '<Unsaved Position>', 'x'.repeat(24)])
    for (const n of [2, 7]) {
      slots[n].tribes.forEach((t, ti) => t.levels.forEach((lv, li) => {
        const k = ti * 10 + li
        expect(lv).toEqual({ saved: k * 3 - 7, medal: k % 4 })
      }))
    }
    expect(slots[2].lastTribe).toBe(7)
    expect(slots[7].lastTribe).toBe(11)
    // the untouched slots are the game's default image
    const empty = emptySave().slots[0]
    for (const n of [0, 1, 3, 4, 5, 6]) expect(slots[n]).toEqual(empty)
  })

  it('serializes back to the same bytes', () => {
    expect(Buffer.from(serializeSave(parseSave(bytes))).equals(Buffer.from(bytes))).toBe(true)
  })
})
