import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'
import {
  readSongTable,
  resolveInstrument,
  resolveSfx,
  simulateSong,
  simulateSfx,
  constants,
} from '../src/lib/adlibDriver.js'

const bytes = readAsset('MUSIC/ADLIB.BIN')

describe('adlibDriver: song table', () => {
  const songs = readSongTable(bytes)

  it('has 18 entries', () => {
    expect(songs).toHaveLength(constants.SONG_COUNT)
  })

  it('every song has 6 channel anchors, all within the file', () => {
    for (const song of songs) {
      expect(song.channels).toHaveLength(constants.CHANNELS_PER_SONG)
      for (const ch of song.channels) {
        expect(ch.anchorAddr).toBeGreaterThan(0)
        expect(ch.anchorAddr).toBeLessThan(bytes.length - 1)
      }
    }
  })

  it('every anchor dereferences to a stream start within the file', () => {
    for (const song of songs) {
      for (const ch of song.channels) {
        const streamStart = bytes[ch.anchorAddr] | (bytes[ch.anchorAddr + 1] << 8)
        expect(streamStart).toBeGreaterThan(0)
        expect(streamStart).toBeLessThan(bytes.length)
      }
    }
  })
})

describe('adlibDriver: instrument table', () => {
  it('resolves a contiguous, 11-byte-stride record array starting at the pointer table itself', () => {
    // Cross-check the pointer table's own stride, independent of resolveInstrument()'s logic.
    const base = readWord(constants.INSTRUMENT_PTR_TABLE)
    for (let i = 1; i < 48; i++) {
      const ptr = readWord(constants.INSTRUMENT_PTR_TABLE + i * 2)
      expect(ptr).toBe(base + i * constants.INSTRUMENT_RECORD_SIZE)
    }
  })

  it('resolveInstrument splits a record into carrier/modulator/feedback with the right byte offsets', () => {
    const instr = resolveInstrument(bytes, 0)
    expect(instr.raw).toHaveLength(11)
    expect(instr.carrier.attackDecay).toBe(instr.raw[0])
    expect(instr.carrier.kslTotalLevel).toBe(instr.raw[3])
    expect(instr.modulator.attackDecay).toBe(instr.raw[5])
    expect(instr.modulator.kslTotalLevel).toBe(instr.raw[8])
    expect(instr.feedbackAlgorithm).toBe(instr.raw[10])
  })

  function readWord(addr) {
    return bytes[addr] | (bytes[addr + 1] << 8)
  }
})

describe('adlibDriver: SFX table', () => {
  it('has a contiguous 21-byte stride across all 61 real entries', () => {
    const readWord = (addr) => bytes[addr] | (bytes[addr + 1] << 8)
    const base = readWord(constants.SFX_PTR_TABLE)
    for (let i = 1; i < constants.SFX_COUNT; i++) {
      const ptr = readWord(constants.SFX_PTR_TABLE + i * 2)
      expect(ptr).toBe(base + i * constants.SFX_RECORD_SIZE)
    }
  })

  it('rejects out-of-range indices (AL >= 0x3D is silently ignored by the real AH=14)', () => {
    expect(() => resolveSfx(bytes, 61)).toThrow()
    expect(() => resolveSfx(bytes, -1)).toThrow()
  })

  it.each([0, 1, 30, 60])('resolves SFX #%i to a well-formed record', (i) => {
    const sfx = resolveSfx(bytes, i)
    expect(sfx.raw).toHaveLength(21)
    expect(sfx.registerData).toHaveLength(11)
  })
})

describe('adlibDriver: simulateSong', () => {
  it.each(Array.from({ length: constants.SONG_COUNT }, (_, i) => i))('song #%i produces a well-formed register-write schedule', (i) => {
    const { events, durationSeconds, tempo } = simulateSong(bytes, i, { maxSeconds: 20 })
    expect(tempo).toBeGreaterThanOrEqual(0)
    expect(durationSeconds).toBeGreaterThan(0)
    for (const ev of events) {
      expect(ev.time).toBeGreaterThanOrEqual(0)
      expect(ev.time).toBeLessThanOrEqual(durationSeconds)
      expect(ev.reg).toBeGreaterThanOrEqual(0)
      expect(ev.reg).toBeLessThanOrEqual(0xff)
      expect(ev.val).toBeGreaterThanOrEqual(0)
      expect(ev.val).toBeLessThanOrEqual(0xff)
    }
  })

  it('emits at least one note-on (a 0xB0-0xB8 write with the key-on bit set) for most songs', () => {
    let songsWithNotes = 0
    for (let i = 0; i < constants.SONG_COUNT; i++) {
      const { events } = simulateSong(bytes, i, { maxSeconds: 20 })
      const hasKeyOn = events.some((e) => e.reg >= 0xb0 && e.reg <= 0xb8 && (e.val & 0x20) !== 0)
      if (hasKeyOn) songsWithNotes++
    }
    expect(songsWithNotes).toBeGreaterThan(constants.SONG_COUNT / 2)
  })

  it('rejects an out-of-range song index', () => {
    expect(() => simulateSong(bytes, 18)).toThrow()
  })

  it('is deterministic', () => {
    const a = simulateSong(bytes, 0, { maxSeconds: 5 })
    const b = simulateSong(bytes, 0, { maxSeconds: 5 })
    expect(a.events).toEqual(b.events)
  })
})

describe('adlibDriver: simulateSfx', () => {
  it.each([0, 1, 30, 60])('SFX #%i produces exactly the 14-write trigger sequence, register-exact', (i) => {
    const { events, durationSeconds } = simulateSfx(bytes, i)
    expect(events).toHaveLength(14)
    expect(events[0]).toMatchObject({ reg: 0xb8 })
    // final two writes are always F-number low then F-number-high/block/key-on for channel 8
    expect(events[12].reg).toBe(0xa8)
    expect(events[13].reg).toBe(0xb8)
    expect(events[13].val & 0x20).toBe(0x20) // key-on bit set
    expect(durationSeconds).toBeGreaterThan(0)
  })
})
