import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'
import { readSongTable, resolveSfx, simulateSong, simulateSfx, constants } from '../src/lib/beepDriver.js'

const bytes = readAsset('MUSIC/BEEP.BIN')

describe('beepDriver: song table', () => {
  it('has exactly one real entry in the shipped file', () => {
    const songs = readSongTable(bytes)
    expect(songs).toHaveLength(1)
    expect(songs[0].channels).toHaveLength(constants.CHANNELS_PER_SONG)
  })

  it('every channel anchor dereferences to a stream start within the file', () => {
    const [song] = readSongTable(bytes)
    for (const ch of song.channels) {
      const streamStart = bytes[ch.anchorAddr] | (bytes[ch.anchorAddr + 1] << 8)
      expect(streamStart).toBeGreaterThan(0)
      expect(streamStart).toBeLessThan(bytes.length)
    }
  })
})

describe('beepDriver: pitch table', () => {
  it('is monotonically decreasing (higher note index = smaller PIT divisor = higher pitch)', () => {
    let prev = Infinity
    for (let i = 0; i < constants.PITCH_TABLE_SIZE; i++) {
      const addr = constants.PITCH_TABLE + i * 2
      const val = bytes[addr] | (bytes[addr + 1] << 8)
      expect(val).toBeLessThan(prev)
      prev = val
    }
  })

  it('each octave (12 semitones) is close to half the divisor of the one below', () => {
    for (let i = 0; i + 12 < constants.PITCH_TABLE_SIZE; i++) {
      const lo = bytes[constants.PITCH_TABLE + i * 2] | (bytes[constants.PITCH_TABLE + i * 2 + 1] << 8)
      const hi = bytes[constants.PITCH_TABLE + (i + 12) * 2] | (bytes[constants.PITCH_TABLE + (i + 12) * 2 + 1] << 8)
      expect(hi / lo).toBeGreaterThan(0.49)
      expect(hi / lo).toBeLessThan(0.51)
    }
  })
})

describe('beepDriver: SFX table', () => {
  it('rejects out-of-range indices', () => {
    expect(() => resolveSfx(bytes, constants.SFX_COUNT)).toThrow()
    expect(() => resolveSfx(bytes, -1)).toThrow()
  })

  it.each([0, 1, 30, 60])('resolves SFX #%i to a well-formed record', (i) => {
    const sfx = resolveSfx(bytes, i)
    expect(sfx.raw).toHaveLength(constants.SFX_STRIDE)
  })
})

describe('beepDriver: simulateSong', () => {
  it('produces a well-formed, time-ordered event schedule', () => {
    const { events, durationSeconds, tempo } = simulateSong(bytes, 0, { maxSeconds: 20 })
    expect(tempo).toBeGreaterThan(0)
    expect(durationSeconds).toBeGreaterThan(0)
    expect(events.length).toBeGreaterThan(0)
    for (let i = 1; i < events.length; i++) expect(events[i].time).toBeGreaterThanOrEqual(events[i - 1].time)
    for (const ev of events) {
      if (ev.freq !== null) {
        expect(ev.freq).toBeGreaterThan(0)
        expect(Number.isFinite(ev.freq)).toBe(true)
      }
    }
  })

  it('emits at least one real (non-null) frequency', () => {
    const { events } = simulateSong(bytes, 0, { maxSeconds: 20 })
    expect(events.some((e) => e.freq !== null)).toBe(true)
  })

  it('is deterministic', () => {
    const a = simulateSong(bytes, 0, { maxSeconds: 10 })
    const b = simulateSong(bytes, 0, { maxSeconds: 10 })
    expect(a.events).toEqual(b.events)
  })

  it('rejects an out-of-range song index', () => {
    expect(() => simulateSong(bytes, 1)).toThrow()
  })
})

describe('beepDriver: simulateSfx', () => {
  it.each([0, 1, 30, 60])('SFX #%i produces a single-tone schedule', (i) => {
    const { events, durationSeconds } = simulateSfx(bytes, i)
    expect(events).toHaveLength(1)
    expect(durationSeconds).toBeGreaterThan(0)
  })
})
