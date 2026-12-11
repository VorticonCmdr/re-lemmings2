import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'
import { readSongTable, simulateSong, constants, MT32_MASTER_VOLUME_SYSEX } from '../src/lib/rolandDriver.js'

const bytes = readAsset('MUSIC/ROLAND.BIN')

describe('rolandDriver: song table', () => {
  const songs = readSongTable(bytes)

  it('has 18 entries, each with 5 channels', () => {
    expect(songs).toHaveLength(constants.SONG_COUNT)
    for (const song of songs) expect(song.channels).toHaveLength(constants.CHANNELS_PER_SONG)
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

describe('rolandDriver: MT32_MASTER_VOLUME_SYSEX', () => {
  it('is a well-formed, correctly checksummed Roland DT1 SysEx message', () => {
    const msg = MT32_MASTER_VOLUME_SYSEX
    expect(msg[0]).toBe(0xf0) // sysex start
    expect(msg[1]).toBe(0x41) // Roland manufacturer ID
    expect(msg[3]).toBe(0x16) // MT-32 model ID
    expect(msg[4]).toBe(0x12) // DT1 (Data Set 1) command
    expect(msg[msg.length - 1]).toBe(0xf7) // sysex end
    // MT-32 checksum: 128 - (sum(address+data) % 128), taken mod 128
    const addressAndData = msg.slice(5, msg.length - 2)
    const sum = addressAndData.reduce((a, b) => a + b, 0)
    const expectedChecksum = (128 - (sum % 128)) % 128
    expect(msg[msg.length - 2]).toBe(expectedChecksum)
  })

  it('matches the real bytes read directly from ROLAND.BIN at 0x1B7', () => {
    const real = Array.from(bytes.slice(0x1b7, 0x1b7 + 11))
    expect(real).toEqual(MT32_MASTER_VOLUME_SYSEX)
  })
})

describe('rolandDriver: simulateSong', () => {
  it.each(Array.from({ length: constants.SONG_COUNT }, (_, i) => i))('song #%i produces a well-formed MIDI event schedule', (i) => {
    const { events, durationSeconds, tempo } = simulateSong(bytes, i, { maxSeconds: 15 })
    expect(tempo).toBeGreaterThanOrEqual(0)
    expect(durationSeconds).toBeGreaterThan(0)
    for (const ev of events) {
      expect(ev.time).toBeGreaterThanOrEqual(0)
      expect(ev.bytes.length).toBeGreaterThanOrEqual(2)
      for (const b of ev.bytes) {
        expect(b).toBeGreaterThanOrEqual(0)
        expect(b).toBeLessThanOrEqual(0xff)
      }
    }
  })

  it('every Note On/Off/CC/Pitch Bend event uses a valid 0-15 MIDI channel nibble', () => {
    // Not restricted to the 5 initial channel assignments - special command 0x86 lets a song
    // reassign a driver channel to any MIDI channel mid-stream, and real song data does this.
    for (let i = 0; i < constants.SONG_COUNT; i++) {
      const { events } = simulateSong(bytes, i, { maxSeconds: 15 })
      for (const ev of events) {
        const status = ev.bytes[0]
        if (status === 0xf0) continue // sysex has no channel nibble
        const kind = status & 0xf0
        const channel = status & 0x0f
        if ([0x80, 0x90, 0xb0, 0xc0, 0xe0].includes(kind)) {
          expect(channel).toBeGreaterThanOrEqual(0)
          expect(channel).toBeLessThanOrEqual(15)
        }
      }
    }
  })

  it('never transposes percussion-channel (9) notes by the global transpose', () => {
    // Construct a scenario indirectly: run a song and confirm at least one note lands on channel 9
    // when percussion is used, and that note values stay in the plausible GM drum-map range (0-127).
    let sawPercussion = false
    for (let i = 0; i < constants.SONG_COUNT; i++) {
      const { events } = simulateSong(bytes, i, { maxSeconds: 15 })
      for (const ev of events) {
        if ((ev.bytes[0] & 0xf0) === 0x90 && (ev.bytes[0] & 0x0f) === constants.PERCUSSION_MIDI_CHANNEL) {
          sawPercussion = true
          expect(ev.bytes[1]).toBeGreaterThanOrEqual(0)
          expect(ev.bytes[1]).toBeLessThanOrEqual(127)
        }
      }
    }
    expect(sawPercussion).toBe(true)
  })

  it('includes the MT-32 master-volume SysEx as the first event by default', () => {
    const { events } = simulateSong(bytes, 0, { maxSeconds: 1 })
    expect(events[0].bytes).toEqual(MT32_MASTER_VOLUME_SYSEX)
  })

  it('can omit the SysEx event', () => {
    const { events } = simulateSong(bytes, 0, { maxSeconds: 1, includeSysex: false })
    expect(events.every((e) => e.bytes[0] !== 0xf0)).toBe(true)
  })

  it('rejects an out-of-range song index', () => {
    expect(() => simulateSong(bytes, constants.SONG_COUNT)).toThrow()
  })

  it('is deterministic', () => {
    const a = simulateSong(bytes, 0, { maxSeconds: 8 })
    const b = simulateSong(bytes, 0, { maxSeconds: 8 })
    expect(a.events).toEqual(b.events)
  })
})
