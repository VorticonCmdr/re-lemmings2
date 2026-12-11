import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'
import { renderSong, renderSfx } from '../src/lib/beepPlayer.js'

const bytes = readAsset('MUSIC/BEEP.BIN')

function rms(samples) {
  let sum = 0
  for (const s of samples) sum += s * s
  return Math.sqrt(sum / samples.length)
}

describe('beepPlayer: renderSong', () => {
  it('renders to finite, non-silent PCM', () => {
    const { samples, sampleRate } = renderSong(bytes, 0, { maxSeconds: 8, tailSeconds: 0.2, sampleRate: 22050 })
    expect(sampleRate).toBe(22050)
    expect(samples.length).toBeGreaterThan(0)
    for (const s of samples) expect(Number.isFinite(s)).toBe(true)
    expect(rms(samples)).toBeGreaterThan(0)
  })

  it('stays within the fixed +/-0.25 square-wave amplitude', () => {
    const { samples } = renderSong(bytes, 0, { maxSeconds: 5, tailSeconds: 0.1, sampleRate: 22050 })
    for (const s of samples) expect(Math.abs(s)).toBeLessThanOrEqual(0.25)
  })
})

describe('beepPlayer: renderSfx', () => {
  it.each([0, 30, 60])('renders SFX #%i to finite PCM with energy', (i) => {
    const { samples } = renderSfx(bytes, i, { sampleRate: 22050 })
    expect(samples.length).toBeGreaterThan(0)
    for (const s of samples) expect(Number.isFinite(s)).toBe(true)
    expect(rms(samples)).toBeGreaterThan(0)
  })
})
