import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'

import { simulateSong as simulateAdlibSong, INTRO as ADLIB_INTRO } from '../src/lib/adlibDriver.js'
import { renderSong as renderAdlibSong } from '../src/lib/adlibPlayer.js'

import { simulateSong as simulateBeepSong, INTRO as BEEP_INTRO } from '../src/lib/beepDriver.js'
import { renderSong as renderBeepSong } from '../src/lib/beepPlayer.js'

import { simulateSong as simulateTandySong, INTRO as TANDY_INTRO } from '../src/lib/tandyDriver.js'
import { renderSong as renderTandySong } from '../src/lib/tandyPlayer.js'

import { simulateSong as simulateRolandSong, INTRO as ROLAND_INTRO } from '../src/lib/rolandDriver.js'
import { buildStandardMidiFile } from '../src/lib/midiFile.js'

/**
 * The 4 INTRO*.BIN files are the same drivers/code as MUSIC/ADLIB.BIN, BEEP.BIN, TANDY.BIN, ROLAND.BIN
 * (confirmed this session: byte-identical pitch/instrument tables, identical channel-state layout,
 * identical MIDI-channel assignment for the Roland variant), just repacked with a single song and a
 * relocated song table to fit the much smaller intro-sequence file - see
 * docs/lemmings_2_audio_driver_notes.md's "Update: the four INTRO*.BIN variants" section.
 */

function rms(samples) {
  let sum = 0
  for (const s of samples) sum += s * s
  return Math.sqrt(sum / samples.length)
}

describe('INTROAD.BIN (AdLib intro variant)', () => {
  const bytes = readAsset('MUSIC/INTROAD.BIN')

  it('decodes its single song with a well-formed register-write schedule', () => {
    const { events, durationSeconds, tempo } = simulateAdlibSong(bytes, 0, { ...ADLIB_INTRO, maxSeconds: 15 })
    expect(tempo).toBeGreaterThan(0)
    expect(durationSeconds).toBeGreaterThan(0)
    expect(events.length).toBeGreaterThan(0)
    expect(events.some((e) => e.reg >= 0xb0 && e.reg <= 0xb8 && (e.val & 0x20) !== 0)).toBe(true)
  })

  it('renders to finite, non-silent PCM', () => {
    const { samples } = renderAdlibSong(bytes, 0, { ...ADLIB_INTRO, maxSeconds: 8, tailSeconds: 0.3, sampleRate: 12000 })
    for (const s of samples) expect(Number.isFinite(s)).toBe(true)
    expect(rms(samples)).toBeGreaterThan(0)
  })
})

describe('INTROBP.BIN (PC speaker intro variant)', () => {
  const bytes = readAsset('MUSIC/INTROBP.BIN')

  it('decodes its single song with a well-formed event schedule', () => {
    const { events, durationSeconds, tempo } = simulateBeepSong(bytes, 0, { ...BEEP_INTRO, maxSeconds: 15 })
    expect(tempo).toBeGreaterThan(0)
    expect(durationSeconds).toBeGreaterThan(0)
    expect(events.some((e) => e.freq !== null)).toBe(true)
  })

  it('renders to finite, non-silent PCM', () => {
    const { samples } = renderBeepSong(bytes, 0, { ...BEEP_INTRO, maxSeconds: 8, tailSeconds: 0.2, sampleRate: 12000 })
    for (const s of samples) expect(Number.isFinite(s)).toBe(true)
    expect(rms(samples)).toBeGreaterThan(0)
  })
})

describe('INTROTY.BIN (Tandy PSG intro variant)', () => {
  const bytes = readAsset('MUSIC/INTROTY.BIN')

  it('decodes its single song with a well-formed register-write schedule', () => {
    const { events, durationSeconds, tempo } = simulateTandySong(bytes, 0, { ...TANDY_INTRO, maxSeconds: 15 })
    expect(tempo).toBeGreaterThan(0)
    expect(durationSeconds).toBeGreaterThan(0)
    expect(events.some((e) => e.byte & 0x80 && !(e.byte & 0x10))).toBe(true)
  })

  it('renders to finite, non-silent PCM', () => {
    const { samples } = renderTandySong(bytes, 0, { ...TANDY_INTRO, maxSeconds: 8, tailSeconds: 0.2, sampleRate: 12000 })
    for (const s of samples) expect(Number.isFinite(s)).toBe(true)
    expect(rms(samples)).toBeGreaterThan(0)
  })
})

describe('INTRORL.BIN (Roland MT-32 intro variant)', () => {
  const bytes = readAsset('MUSIC/INTRORL.BIN')

  it('decodes its single song to a well-formed MIDI event schedule', () => {
    const { events, durationSeconds, tempo } = simulateRolandSong(bytes, 0, { ...ROLAND_INTRO, maxSeconds: 15 })
    expect(tempo).toBeGreaterThan(0)
    expect(durationSeconds).toBeGreaterThan(0)
    expect(events.some((e) => (e.bytes[0] & 0xf0) === 0x90)).toBe(true)
  })

  it('exports to a well-formed Standard MIDI File', () => {
    const { events } = simulateRolandSong(bytes, 0, { ...ROLAND_INTRO, maxSeconds: 15 })
    const midiBytes = buildStandardMidiFile(events)
    expect(midiBytes.slice(0, 4)).toEqual(new Uint8Array([0x4d, 0x54, 0x68, 0x64])) // "MThd"
  })
})
