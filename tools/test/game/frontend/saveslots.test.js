/**
 * The save-slot data layer (frontend/saveslots.js) and the tribe map (frontend/tribemap.js):
 * summaries, validation, the JSON bundle, the synthetic-save builder, MAP.GAL's hit test, and the
 * headless map render.
 */
import { describe, expect, test } from 'vitest'
import {
  buildSaveDat, summarizeSave, summarizeSlot, mostAdvancedSlot, slotProgress, validateSaveDat,
  makeBundle, parseBundle, levelNumber, SAVE_SIZE,
} from '../../../src/game/frontend/saveslots.js'
import { parseSave, serializeSave, emptySave } from '../../../src/lib/save.js'
import { tribeAt, tribeCentroids, renderTribeMap, ARK } from '../../../src/game/frontend/tribemap.js'
import { readGameFile } from '../l2/harness.js'
import { readModule } from './harness.js'

const lv = (n, f) => Array.from({ length: n }, (_, i) => f(i))
const sample = () => buildSaveDat([
  { name: 'Alpha', currentTribe: 3, levels: { 0: lv(10, (i) => [40 + i, 3 - (i % 3)]), 3: lv(4, () => [20, 1]) } },
  null,
  { name: 'Beta', currentTribe: 8, levels: { 8: lv(2, () => [30, 2]) } },
])

describe('buildSaveDat / summaries', () => {
  test('the builder writes the format lib/save.js reads', () => {
    const b = sample()
    expect(b.length).toBe(SAVE_SIZE)
    const s = parseSave(b)
    expect(s.slots[0].name).toBe('Alpha')
    expect(s.slots[0].lastTribe).toBe(3)
    expect(s.slots[0].tribes[0].levels[1]).toEqual({ saved: 41, medal: 2 })
    expect(s.slots[1].name).toBe('<Unsaved Position>')
    expect(s.slots[2].tribes[8].levels[1]).toEqual({ saved: 30, medal: 2 })
    // record (tribe*10 + level) at 0xC8 + slot*0x1E2
    const v = new DataView(b.buffer)
    expect(v.getInt16(0xc8 + 2 * 0x1e2 + (8 * 10 + 1) * 4, true)).toBe(30)
    expect(buildSaveDat()).toEqual(serializeSave(emptySave()))
  })

  test('per slot and per tribe', () => {
    const sum = summarizeSave(sample())
    expect(sum.exists).toBe(true)
    const a = sum.slots[0]
    expect(a).toMatchObject({ index: 0, name: 'Alpha', empty: false, currentTribe: 3, done: 14, gold: 4, silver: 3, bronze: 3 + 4 })
    expect(a.saved).toBe(lv(10, (i) => 40 + i).reduce((x, y) => x + y) + 80)
    expect(a.tribes[0]).toMatchObject({ done: 10, gold: 4, silver: 3, bronze: 3, best: 3, lowest: 1 })
    expect(a.tribes[3]).toMatchObject({ done: 4, bronze: 4, lowest: 0 })
    expect(sum.slots[1].empty).toBe(true)
    expect(sum.slots.filter((s) => !s.empty).map((s) => s.index)).toEqual([0, 2])
  })

  test('no SAVE.DAT yet: 8 empty slots', () => {
    const sum = summarizeSave(null)
    expect(sum.exists).toBe(false)
    expect(sum.slots.every((s) => s.empty)).toBe(true)
    expect(mostAdvancedSlot(sum)).toBe(null)
  })

  test('a named slot with no progress counts as used only once played; a renamed empty one is not empty', () => {
    const s = parseSave(buildSaveDat([{ name: 'Fresh', levels: {} }]))
    expect(summarizeSlot(s.slots[0]).empty).toBe(false)
  })

  test('most advanced slot: levels done, then medals, then lemmings', () => {
    expect(mostAdvancedSlot(summarizeSave(sample()))).toBe(0)
    const tie = buildSaveDat([{ name: 'A', levels: { 0: [[10, 1]] } }, { name: 'B', levels: { 0: [[10, 3]] } }, { name: 'C', levels: { 0: [[50, 3]] } }])
    expect(mostAdvancedSlot(summarizeSave(tie))).toBe(2)
  })

  test('slotProgress is the 0x1E2-byte record the game copies', () => {
    const b = sample()
    const p = slotProgress(b, 2)
    expect(p.length).toBe(0x1e2)
    expect(p[(8 * 10) * 4]).toBe(30)
    expect(new DataView(p.buffer).getUint16(0x1e0, true)).toBe(8)
  })

  test('level numbers', () => {
    expect(levelNumber(0, 0)).toBe(0)
    expect(levelNumber(3, 7)).toBe(37)
    expect(levelNumber(11, 9)).toBe(119)
  })
})

describe('validateSaveDat', () => {
  test('accepts the game format', () => {
    expect(validateSaveDat(sample())).toMatchObject({ ok: true })
    expect(validateSaveDat(serializeSave(emptySave())).ok).toBe(true)
  })
  test('rejects other sizes and foreign contents', () => {
    expect(validateSaveDat(new Uint8Array(100))).toMatchObject({ ok: false })
    expect(validateSaveDat(new Uint8Array(SAVE_SIZE + 1)).ok).toBe(false)
    expect(validateSaveDat('x').ok).toBe(false)
    const badMedal = sample()
    badMedal[0xc8 + 2] = 7
    expect(validateSaveDat(badMedal).error).toMatch(/medal/)
    const badTribe = sample()
    badTribe[0xc8 + 0x1e0] = 12
    expect(validateSaveDat(badTribe).error).toMatch(/tribe/)
    const badName = sample()
    badName[0] = 0x01
    expect(validateSaveDat(badName).error).toMatch(/name/)
  })
})

describe('JSON bundle', () => {
  test('round trip', () => {
    const save = sample()
    const ini = new TextEncoder().encode('[l2prefs]\r\nMusic=1\r\n')
    const text = makeBundle({ 'SAVE.DAT': save, 'l2.ini': ini, missing: null }, '2026-12-11T00:00:00.000Z')
    const back = parseBundle(text)
    expect(back.created).toBe('2026-12-11T00:00:00.000Z')
    expect(Object.keys(back.files).sort()).toEqual(['l2.ini', 'save.dat'])
    expect(back.files['save.dat']).toEqual(save)
    expect(back.files['l2.ini']).toEqual(ini)
  })
  test('rejects foreign JSON and broken saves', () => {
    expect(() => parseBundle('nope')).toThrow(/JSON/)
    expect(() => parseBundle('{"a":1}')).toThrow(/backup/)
    expect(() => parseBundle(makeBundle({ 'save.dat': new Uint8Array(10) }))).toThrow(/exactly/)
  })
})

describe('tribe map', () => {
  test("MAP.GAL's hit test", () => {
    expect(tribeAt(ARK.x, ARK.y)).toBe(12)
    expect(tribeAt(255, 75)).toBe(3) // the circus tent (the e2e test's click)
    // one point per sector, around the Ark
    const pts = { 0: [280, 110], 6: [230, 170], 4: [170, 190], 3: [280, 80], 5: [220, 30], 8: [165, 30], 9: [70, 80], 2: [110, 30], 10: [150, 30], 11: [70, 110], 1: [90, 160], 7: [140, 190] }
    for (const [t, [x, y]] of Object.entries(pts)) expect([x, y, tribeAt(x, y)]).toEqual([x, y, Number(t)])
    const c = tribeCentroids()
    for (let t = 0; t < 12; t++) expect(tribeAt(c[t].x, c[t].y)).toBe(t)
  })

  test('renders the game screen; the talisman pieces move with progress', () => {
    const none = renderTribeMap({ readModule, readFile: readGameFile })
    expect(none.width).toBe(320)
    expect(none.data.length).toBe(320 * 200 * 4)
    const again = renderTribeMap({ readModule, readFile: readGameFile, progress: new Uint8Array(0x1e2) })
    expect(Buffer.from(again.data).equals(Buffer.from(none.data))).toBe(true)
    const all = buildSaveDat([{ name: 'All', levels: Object.fromEntries(lv(12, (t) => [t, lv(10, () => [50, 3])])) }])
    const done = renderTribeMap({ readModule, readFile: readGameFile, progress: slotProgress(all, 0) })
    let diff = 0
    for (let i = 0; i < done.data.length; i += 4) if (done.data[i] !== none.data[i] || done.data[i + 1] !== none.data[i + 1]) diff++
    expect(diff).toBeGreaterThan(1000)
  }, 20000)
})
