/**
 * The L2 publics the frontend .GAL scripts call by name (frontend/publics.js), against the
 * original: called from inside the scripted screens on both sides (harness.js `pubs`), then the
 * whole memory, the VGA state (DAC: CreateSmallMap's palette), the driver and mouse calls compared.
 */
import { describe, expect, test } from 'vitest'
import { runBoth, STUB_DRIVER, emuRuns } from './harness.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readAsset, GAME_ROOT } from '../../testutil.js'

const menu = (choice) => ({ script: 0x0d, words: { 0: choice } })
const ascii = (s) => [...s].map((c) => c.charCodeAt(0))

function check(opts) {
  const r = runBoth(opts)
  expect(r.js.end).toBe(r.emu.end)
  expect(r.diffs).toEqual([])
  expect(r.js.driverLog).toEqual(r.emu.driverLog)
  expect(r.js.int33Log).toEqual(r.emu.int33Log)
  expect(r.js.vectors).toEqual(r.emu.vectors)
  expect(Buffer.from(r.js.vgaHw.dac).equals(Buffer.from(r.emu.vgaHw.dac)), 'DAC').toBe(true)
  return r
}

describe('frontend publics vs the original', () => {
  test('CreateSmallMap: level previews across tribes (style change, palette, carried-over lemmings)', () => {
    const calls = [[3, 0], [3, 2], [7, 9], [0, 0], [11, 5], [0, 1]]
    const script = [menu(5), { script: 0x0a, cf: 1, l2: { 0x291b: Array.from({ length: 240 }, (_, i) => (i * 7) % 50) } }, menu(5)]
    // each preview runs in its own INFO answer so the memory is compared after every one
    for (const [t, l] of calls) script.push({ script: 0x0a, words: { 0x100: t, 0x102: l }, pubs: [{ name: 'CreateSmallMap', si: 0x100 }], cf: 1 }, menu(5))
    script.push({ script: 0x0a, cf: 1 }, menu(0x0a))
    check({ script })
  })

  test('FanFare, SetSensitivity', () => {
    const ini = new TextEncoder().encode('[l2prefs]\r\nBios = 650\r\nBoot = 23087\r\nMusic = 1\r\nSoundFX = 1\r\nSoundName = "music\\adlib.bin"\r\nInput = 0\r\n')
    const r = check({ files: { 'l2.ini': ini, 'music\\adlib.bin': STUB_DRIVER }, script: [
      menu(7), { script: 0x0e, words: { 0x100: 0, 0x102: 2, 0x104: 1, 0x106: 3 }, cf: 1, pubs: [
        { name: 'FanFare', si: 0x100 }, { name: 'FanFare', si: 0x104 }, { name: 'FanFare', si: 0x106 },
        { name: 'SetSensitivity', si: 0x100 }, { name: 'SetSensitivity', si: 0x104 },
      ] },
      menu(0x0a),
    ] })
    expect(r.emu.driverLog.filter((d) => d.ah === 2).map((d) => d.al)).toEqual([0x0d, 0x0e, 0x11, 0x0f, 0x0d]) // fanfares are tunes
  })

  test('GetInput: typing, backspace, cursor keys, delete, overflow, Enter / Escape', () => {
    const blk = { 0x200: 0x20, 0x202: 0 } // bufStart (block-relative), editState
    const step = (keys) => ({ name: 'GetInput', si: 0x200, keys })
    const k = (s) => ascii(s)
    check({ script: [
      menu(9), { script: 0x13, words: blk, cf: 1, pubs: [step([]), step(k('Ab')), step(k('c')), step([8]), step([0, 0x4b]), step([0, 0x4b]), step([0, 0x4d]), step([0, 0x53]), step(k('Zz{~ 9')), step([0, 0x47]), step([0x7f]), step([0x0d]), step(k('x'))] },
      menu(9), { script: 0x13, words: blk, cf: 1, pubs: [step(k('0123456789')), step(k('0123456789')), step(k('01')), step([0, 0x4b]), step([0x1b])] },
      menu(9), { script: 0x13, words: blk, cf: 1, pubs: [step([0, 0x4b]), step([8]), step([0, 0x4d]), step([0, 0x53]), step([0x1b])] },
      menu(0x0a),
    ] })
  })

  test('IntroPlayFX through the intro driver', () => {
    const ini = new TextEncoder().encode('[l2prefs]\r\nBios = 650\r\nBoot = 23087\r\nMusic = 1\r\nSoundFX = 1\r\nSoundName = "music\\adlib.bin"\r\nIntroName = "music\\introad.bin"\r\n')
    const r = check({ files: { 'l2.ini': ini, 'music\\adlib.bin': STUB_DRIVER, 'music\\introad.bin': STUB_DRIVER }, script: [
      menu(0x0d), { script: 2, words: { 0x100: 0x36, 0x102: 0x40 }, pubs: [{ name: 'IntroPlayFX', si: 0x100 }, { name: 'IntroPlayFX', si: 0x102 }] }, { script: 3, cf: 1 },
      menu(0x0a),
    ] })
    expect(r.emu.driverLog.filter((d) => d.ah === 0x0e).length).toBe(2)
  })

  test('Sound Blaster (FXName = music\\sblast.bin): IntroPlayFX and FanFare as digitized samples, staging copies', () => {
    const ini = new TextEncoder().encode('[l2prefs]\r\nBios = 650\r\nBoot = 23087\r\nMusic = 1\r\nSoundFX = 1\r\nSoundName = "music\\adlib.bin"\r\nFXName = "music\\sblast.bin"\r\nIntroName = "music\\introad.bin"\r\n')
    const files = { 'l2.ini': ini, 'music\\adlib.bin': STUB_DRIVER, 'music\\sblast.bin': STUB_DRIVER, 'music\\introad.bin': STUB_DRIVER }
    // every intro id (36h..4Fh, 4Fh ignored) plus a few below; each script answer compares the memory (staging buffer)
    const ids = [0, 5, 0x31, ...Array.from({ length: 0x1a }, (_, i) => 0x36 + i)]
    const words = Object.fromEntries(ids.map((id, i) => [0x100 + 2 * i, id]))
    const pubs = ids.map((_, i) => ({ name: 'IntroPlayFX', si: 0x100 + 2 * i }))
    const half = pubs.length >> 1
    const fan = { 0x180: 0, 0x182: 1, 0x184: 2, 0x186: 3 }
    // EMS for the type-1 sample bank (676 KB: no room in conventional memory)
    const r = check({ ems: true, files, script: [
      menu(0x0d), { script: 2, words, pubs: pubs.slice(0, half) }, { script: 3, words, pubs: pubs.slice(half) }, { script: 4, cf: 1 },
      menu(7), { script: 0x0e, words: fan, cf: 1, pubs: [0, 1, 2, 3].map((k) => ({ name: 'FanFare', si: 0x180 + 2 * k })) },
      menu(0x0a),
    ] })
    const fx = r.emu.driverLog.filter((d) => d.ah === 0x0e)
    expect(fx.length).toBe(ids.length - 1 + 4)
    expect(fx.every((d) => d.cx !== undefined)).toBe(true) // all went to the FX driver with a pointer
    // some samples were staged (all share the staging buffer's pointer), some were not
    const staged = r.js.fe.m.s16(r.js.fe.m.L(0x5d3a))
    expect(fx.some((d) => d.cx === staged && d.bx === r.js.fe.m.s16(r.js.fe.m.L(0x5d38)))).toBe(true)
    expect(fx.some((d) => d.cx !== staged)).toBe(true)
    // the EMS page frame as both left it, and the bank LoadFileTailToHandle read into EMS
    expect(Buffer.from(r.js.fe.m.mem.subarray(0xe0000, 0xf0000)).equals(Buffer.from(r.emu.cpu.mem.subarray(0xe0000, 0xf0000))), 'EMS frame').toBe(true)
    const { m } = r.js.fe
    const voc = readAsset('MUSIC/SBLAST.VOC')
    for (const off of [0, 0x4000, 0x12345, voc.length - 0x210]) {
      const p = m.kmem.pointer(m.s16(m.L(0x5d46)), off)
      expect(Buffer.from(m.mem.subarray((p.es << 4) + p.di, (p.es << 4) + p.di + 16)).equals(Buffer.from(voc.subarray(0x200 + off, 0x210 + off))), `bank +${off.toString(16)}`).toBe(true)
    }
  })

  test('instruction coverage: IntroPlayFX + CopySampleAndTriggerSB (0x465D-0x46E8) fully executed by the original above', () => {
    const hit = new Set()
    for (const r of emuRuns) { r.collect(); for (const o of r.hits) hit.add(o) }
    const asm = readFileSync(join(GAME_ROOT, '..', 'asm', 'L2.asm'), 'utf8')
    const offs = []
    for (const line of asm.split('\n')) {
      const mm = /^\s+(?!db |dw |dd )\S.*;@([0-9a-f]+)\s*$/.exec(line)
      if (mm) offs.push(parseInt(mm[1], 16))
    }
    const missed = offs.filter((o) => o >= 0x465d && o < 0x46e9 && !hit.has(o))
    expect(missed.map((o) => o.toString(16))).toEqual([])
  })
})
