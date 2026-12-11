import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'
import { renderSong, renderSfx } from '../src/lib/adlibPlayer.js'
import { constants } from '../src/lib/adlibDriver.js'

const bytes = readAsset('MUSIC/ADLIB.BIN')

function rms(samples) {
  let sum = 0
  for (const s of samples) sum += s * s
  return Math.sqrt(sum / samples.length)
}

// A low sample rate keeps these tests cheap - correctness doesn't depend on the exact rate.
const TEST_OPTS = { sampleRate: 12000 }

describe('adlibPlayer: renderSong', () => {
  it('renders song 0 to finite, non-silent PCM', () => {
    const { samples, sampleRate } = renderSong(bytes, 0, { ...TEST_OPTS, maxSeconds: 2, tailSeconds: 0.3 })
    expect(sampleRate).toBeGreaterThan(0)
    expect(samples.length).toBeGreaterThan(0)
    for (const s of samples) expect(Number.isFinite(s)).toBe(true)
    expect(rms(samples)).toBeGreaterThan(0)
  })

  it.each([0, 1, 2, 17])('song #%i renders without throwing and stays within [-1, 1]-ish headroom', (i) => {
    const { samples } = renderSong(bytes, i, { ...TEST_OPTS, maxSeconds: 1.5, tailSeconds: 0.1 })
    let peak = 0
    for (const s of samples) peak = Math.max(peak, Math.abs(s))
    expect(peak).toBeLessThan(2) // generous - this is an approximate synth, not a loudness-normalized one
  })

  it('rejects an invalid song index', () => {
    expect(() => renderSong(bytes, constants.SONG_COUNT, TEST_OPTS)).toThrow()
  })
})

describe('adlibPlayer: renderSfx', () => {
  it.each([0, 5, 60])('renders SFX #%i to finite PCM with some energy', (i) => {
    const { samples } = renderSfx(bytes, i, TEST_OPTS)
    expect(samples.length).toBeGreaterThan(0)
    for (const s of samples) expect(Number.isFinite(s)).toBe(true)
    expect(rms(samples)).toBeGreaterThan(0)
  })
})
