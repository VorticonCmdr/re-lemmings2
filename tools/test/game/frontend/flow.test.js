/**
 * The JS ColdStart (frontend/flow.js) against the original L2.RKO ColdStart in the emulator:
 * the same scripted screens (gal answers), levels (TotalHome) and files on both sides; the whole
 * memory from 1000:1000 to A000:0 must be equal at every gal / level entry and at the end, as must
 * the files written (SAVE.DAT), the interrupt vectors, the sound-driver calls, the mouse-driver
 * calls and the DOS prints. See harness.js.
 */
import { describe, expect, test } from 'vitest'
import { runBoth, HW, BIOS_DATE, STUB_DRIVER } from './harness.js'
import { FE } from '../../../src/game/frontend/layout.js'

const MENU = 0x0d, INFO = 0x0a, MAP = 0x0b, MEDALS = 0x0c, PREFS = 0x0e, AWARD = 0x0f, PRACTICE = 0x10, LOAD = 0x12, SAVE = 0x13

const menu = (choice, extra = {}) => ({ script: MENU, words: { 0: choice }, ...extra })
const esc = (script) => ({ script, cf: 1 })
const progress = (fn) => ({ [FE.Progress]: Array.from({ length: 240 }, (_, i) => fn(i >> 1, i & 1)) })
const ascii = (s) => [...s].map((c) => c.charCodeAt(0))

function check(opts) {
  const r = runBoth(opts)
  expect(r.js.end).toBe(r.emu.end)
  expect(r.js.snaps.map((s) => s.what)).toEqual(r.emu.snaps.map((s) => s.what))
  expect(r.diffs).toEqual([])
  expect(r.js.driverLog).toEqual(r.emu.driverLog)
  expect(r.js.int33Log).toEqual(r.emu.int33Log)
  expect(r.js.prints).toEqual(r.emu.prints)
  expect(r.js.vgaLog).toEqual(r.emu.vgaLog)
  expect(r.js.vectors).toEqual(r.emu.vectors)
  expect(Buffer.from(r.js.vgaHw.dac).equals(Buffer.from(r.emu.vgaHw.dac)), 'DAC').toBe(true)
  for (let p = 0; p < 4; p++) expect(Buffer.from(r.js.vgaHw.planes[p]).equals(Buffer.from(r.emu.vgaHw.planes[p])), `plane ${p}`).toBe(true)
  expect([...r.js.vgaHw.crtc]).toEqual([...r.emu.vgaHw.crtc])
  expect([...r.js.vgaHw.seq]).toEqual([...r.emu.vgaHw.seq])
  expect([...r.js.files.files.keys()]).toEqual([...r.emu.files.files.keys()])
  for (const [k, v] of r.emu.files.files) expect(Buffer.from(r.js.files.files.get(k)).equals(Buffer.from(v)), k).toBe(true)
  return r
}

describe('ColdStart vs the original', () => {
  test('play: menu, level select, two levels with results (next, menu), exit', () => {
    const r = check({ script: [
      menu(5), { script: INFO, words: { 0: 0 } }, { level: { home: 7 } }, { script: MEDALS, words: { 8: 2, 0x0a: 3 } },
      { script: INFO, words: { 0: 1 } }, { level: { home: 3 } }, { script: MEDALS, words: { 8: 1, 0x0a: 1 } },
      menu(0x0a),
    ] })
    expect(r.emu.end).toBe('exit')
    expect(r.emu.snaps.length).toBe(9)
  })

  test('results: replay keeps the better run, Escape on results, a worse run is not stored', () => {
    check({ script: [
      menu(5), { script: INFO, words: { 0: 2 } }, { level: { home: 20 } }, { script: MEDALS, words: { 8: 3, 0x0a: 2 } },
      { script: INFO, words: { 0: 2 } }, { level: { home: 10 } }, { script: MEDALS, words: { 8: 1, 0x0a: 2 } },
      { script: INFO, words: { 0: 2 } }, { level: { home: 30 } }, esc(MEDALS),
      menu(0x0a),
    ] })
  })

  test('map: trophy with unplayed levels, tribe choice, level select escape, menu escape', () => {
    check({ script: [
      menu(6, { l2: progress((n, k) => (n < 25 ? (k ? 2 : 5) : 0)) }),
      { script: MAP, words: { 0: 0x0c } }, { script: AWARD },
      { script: MAP, words: { 0: 2 } }, esc(INFO),
      menu(6), esc(MAP),
      esc(MENU),
    ] })
  })

  test('preferences change, then the menu tune again', () => {
    check({ script: [
      menu(7), { script: PREFS, words: { 0: 0, 2: 2, 4: 1, 6: 1, 8: 1, 0x0c: 1 } },
      menu(7), esc(PREFS),
      menu(0x0a),
    ] })
  })

  test('save then load: SAVE.DAT bytes and the restored progress', () => {
    const names = { [0x3e8 + 25]: ascii('VALIANT\0'), [0x3e8 + 50]: ascii('slot three\0') }
    const first = check({ script: [
      menu(9, { l2: progress((n, k) => (k ? n % 4 : n * 3 + 1)) }), { script: SAVE, words: { 0x64: 3, 0x6e: 1 }, bytes: names },
      menu(9), { script: SAVE, words: { 0x64: 1, 0x6e: 0 } },
      menu(8, { l2: progress(() => 0) }), { script: LOAD, words: { 0x64: 3, 0x6e: 1 } },
      menu(0x0a),
    ] })
    const save = first.emu.files.read('save.dat')
    expect(save.length).toBe(0xfd8)
    // second session starts from that file: load slot 3, then save into slot 8
    check({ files: { 'save.dat': save }, script: [
      menu(8), { script: LOAD, words: { 0x64: 3, 0x6e: 1 } },
      menu(9), { script: SAVE, words: { 0x64: 8, 0x6e: 1 } },
      menu(0x0a),
    ] })
  })

  test('restricted machine (BIOS date differs): Load/Save/Practice/Intro refused, cheat off', () => {
    const hw = { ...HW, biosDate: Uint8Array.from(BIOS_DATE, (b, i) => (i === 0 ? b + 1 : b)) }
    check({ hw, script: [menu(8), menu(9), menu(0x0b), menu(0x0d), menu(5), { script: INFO, words: { 0: 0 } }, { level: { home: 1 } }, { script: MEDALS, words: { 8: 1, 0x0a: 3 } }, menu(0x0a)] })
  })

  test('practice level', () => {
    check({ script: [menu(0x0b), { script: PRACTICE, words: { 0x10: 13 } }, { level: { home: 4 } }, menu(0x0b), { script: PRACTICE, words: { 0x10: 7 } }, { level: { home: 0 } }, menu(0x0b), esc(PRACTICE), menu(0x0a)] })
  })

  test('all gold: trophy, DO_THE_ANIM and the five ending scripts', () => {
    const r = check({ script: [
      menu(5, { l2: progress((n, k) => (k ? 3 : 40)) }), { script: INFO, words: { 0: 9 } }, { level: { home: 50 } },
      { script: MEDALS, words: { 8: 3, 0x0a: 4 } }, { script: AWARD }, ...[0x14, 0x15, 0x16, 0x17, 0x18].map((s) => ({ script: s })),
      menu(0x0a),
    ] })
    expect(r.emu.vgaLog).toContain('DO_THE_ANIM')
  })

  test('all played, not all gold: TOUGH.GAL; level 9 of a tribe done with the cheat INI', () => {
    check({ script: [
      menu(5, { l2: progress((n, k) => (k ? 1 + (n % 3) : 2)) }), { script: INFO, words: { 0: 9 } }, { level: { home: 5 } },
      { script: MEDALS, words: { 8: 1, 0x0a: 4 } }, { script: AWARD }, { script: 0x1a },
      menu(0x0a),
    ] })
    const ini = new TextEncoder().encode('[l2prefs]\r\nBios = 650\r\nBoot = 23087\r\nCheat = 1\r\nInput = 0\r\nSensitivity = 2\r\n')
    check({ files: { 'l2.ini': ini }, script: [
      menu(6), { script: MAP, words: { 0: 7 } }, { script: INFO, words: { 0: 9 } }, { level: { home: 5 } },
      { script: MEDALS, words: { 8: 1, 0x0a: 3 } }, { script: INFO, words: { 0: 9 } }, { level: { home: 6 } }, { script: MEDALS, words: { 8: 2, 0x0a: 1 } },
      menu(0x0a),
    ] })
  })

  test('sound + FX + intro drivers (stub driver files): intro sequence, driver calls around a level', () => {
    const ini = new TextEncoder().encode('[l2prefs]\r\nBios = 650\r\nBoot = 23087\r\nMusic = 1\r\nSoundFX = 1\r\nSoundName = "music\\adlib.bin"\r\nFXName = "music\\sblast.bin"\r\nIntroName = "music\\introad.bin"\r\nInput = 0\r\n')
    const files = { 'l2.ini': ini, 'music\\adlib.bin': STUB_DRIVER, 'music\\sblast.bin': STUB_DRIVER, 'music\\introad.bin': STUB_DRIVER }
    const r = check({ files, script: [
      menu(0x0d), { script: 2 }, { script: 3 }, { script: 4, cf: 1 },
      menu(5), { script: INFO, words: { 0: 0 } }, { level: { home: 1 } }, { script: MEDALS, words: { 8: 1, 0x0a: 1 } },
      menu(7), { script: PREFS, words: { 0: 0, 2: 0, 4: 0, 6: 1, 0x0c: 0 } },
      menu(0x0a),
    ] })
    expect(r.emu.driverLog.length).toBeGreaterThan(8)
  })

  test('Sound Blaster (EMS for the sample bank): FX driver + SBLAST.VOC loaded, intro, practice level, shutdown', () => {
    const ini = new TextEncoder().encode('[l2prefs]\r\nBios = 650\r\nBoot = 23087\r\nMusic = 1\r\nSoundFX = 1\r\nSoundName = "music\\adlib.bin"\r\nFXName = "music\\sblast.bin"\r\nIntroName = "music\\introad.bin"\r\nInput = 0\r\n')
    const files = { 'l2.ini': ini, 'music\\adlib.bin': STUB_DRIVER, 'music\\sblast.bin': STUB_DRIVER, 'music\\introad.bin': STUB_DRIVER }
    const r = check({ ems: true, files, script: [
      menu(0x0d), { script: 2 }, { script: 3 }, { script: 4, cf: 1 },
      menu(0x0b), { script: PRACTICE, words: { 0x10: 3 } }, { level: { home: 2 } },
      menu(5), { script: INFO, words: { 0: 0 } }, { level: { home: 1 } }, { script: MEDALS, words: { 8: 1, 0x0a: 1 } },
      menu(0x0a),
    ] })
    expect(r.emu.prints).toContain('FX Initialising')
    expect(r.emu.prints).not.toContain('FX Failed to Load')
  })

  test('joystick input device (INI Input = 1): JOYSTICK.GAL, then Escape there falls back to the mouse', () => {
    const ini = (n) => new TextEncoder().encode(`[l2prefs]\r\nBios = 650\r\nBoot = 23087\r\nInput = ${n}\r\nSensitivity = 0\r\n`)
    check({ files: { 'l2.ini': ini(1) }, script: [{ script: 0x11 }, menu(0x0a)] })
    check({ files: { 'l2.ini': ini(1) }, script: [{ script: 0x11, l2: { [FE.IniInput]: 0xffff } }, menu(7), { script: PREFS, words: { 0: 1 } }, { script: 0x11 }, menu(0x0a)] })
    check({ files: { 'l2.ini': ini(2) }, script: [menu(0x0a)] })
  })
})
