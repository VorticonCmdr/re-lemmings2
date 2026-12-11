import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'
import { readSongTable, simulateSong, constants } from '../src/lib/tandyDriver.js'

const bytes = readAsset('MUSIC/TANDY.BIN')

describe('tandyDriver: song table', () => {
  const songs = readSongTable(bytes)

  it('has 18 entries, each with 4 channels', () => {
    expect(songs).toHaveLength(constants.SONG_COUNT)
    for (const song of songs) expect(song.channels).toHaveLength(4)
  })

  it('every channel anchor dereferences to a stream start within the file', () => {
    for (const song of songs) {
      for (const ch of song.channels) {
        const streamStart = bytes[ch.anchorAddr] | (bytes[ch.anchorAddr + 1] << 8)
        expect(streamStart).toBeGreaterThan(0)
        expect(streamStart).toBeLessThan(bytes.length)
      }
    }
  })
})

describe('tandyDriver: pitch table', () => {
  it('is monotonically decreasing from index 33 onward (the understood, non-repeating region)', () => {
    let prev = Infinity
    for (let i = 33; i < 84; i++) {
      const val = bytes[constants.PITCH_TABLE + i * 2] | (bytes[constants.PITCH_TABLE + i * 2 + 1] << 8)
      expect(val).toBeLessThan(prev)
      prev = val
    }
  })
})

describe('tandyDriver: simulateSong', () => {
  it.each(Array.from({ length: constants.SONG_COUNT }, (_, i) => i))('song #%i produces a well-formed register-write schedule', (i) => {
    const { events, durationSeconds, tempo } = simulateSong(bytes, i, { maxSeconds: 15 })
    expect(tempo).toBeGreaterThanOrEqual(0)
    expect(durationSeconds).toBeGreaterThan(0)
    for (const ev of events) {
      expect(ev.time).toBeGreaterThanOrEqual(0)
      expect(ev.byte).toBeGreaterThanOrEqual(0)
      expect(ev.byte).toBeLessThanOrEqual(0xff)
    }
  })

  it('emits at least one tone-frequency latch byte (0x80-0x9F range without the volume bit) for most songs', () => {
    let songsWithNotes = 0
    for (let i = 0; i < constants.SONG_COUNT; i++) {
      const { events } = simulateSong(bytes, i, { maxSeconds: 15 })
      const hasTone = events.some((e) => e.byte & 0x80 && !(e.byte & 0x10))
      if (hasTone) songsWithNotes++
    }
    expect(songsWithNotes).toBeGreaterThan(constants.SONG_COUNT / 2)
  })

  it('rejects an out-of-range song index', () => {
    expect(() => simulateSong(bytes, constants.SONG_COUNT)).toThrow()
  })

  it('is deterministic', () => {
    const a = simulateSong(bytes, 0, { maxSeconds: 8 })
    const b = simulateSong(bytes, 0, { maxSeconds: 8 })
    expect(a.events).toEqual(b.events)
  })

  it('untilLoop stops where the pattern lists jump back (the same length as ADLIB.BIN\'s tune)', () => {
    const r = simulateSong(readAsset('MUSIC/TANDY.BIN'), 12, { untilLoop: true, maxSeconds: 600, maxOuterTicks: 1e9 })
    expect(r.loops).toBe(true)
    expect(r.durationSeconds).toBeCloseTo(76.7, 0)
    expect(r.events.at(-1).time).toBeLessThan(r.durationSeconds)
  })
})
