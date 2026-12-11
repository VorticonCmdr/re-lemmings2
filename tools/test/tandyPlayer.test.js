import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'
import { renderSong } from '../src/lib/tandyPlayer.js'
import { constants } from '../src/lib/tandyDriver.js'

const bytes = readAsset('MUSIC/TANDY.BIN')

function rms(samples) {
  let sum = 0
  for (const s of samples) sum += s * s
  return Math.sqrt(sum / samples.length)
}

describe('tandyPlayer: renderSong', () => {
  it('renders to finite, non-silent PCM', () => {
    const { samples, sampleRate } = renderSong(bytes, 0, { maxSeconds: 5, tailSeconds: 0.2, sampleRate: 22050 })
    expect(sampleRate).toBe(22050)
    expect(samples.length).toBeGreaterThan(0)
    for (const s of samples) expect(Number.isFinite(s)).toBe(true)
    expect(rms(samples)).toBeGreaterThan(0)
  })

  it.each([0, 1, 5, 17])('song #%i renders without throwing and stays within reasonable headroom', (i) => {
    const { samples } = renderSong(bytes, i, { maxSeconds: 4, tailSeconds: 0.1, sampleRate: 22050 })
    let peak = 0
    for (const s of samples) peak = Math.max(peak, Math.abs(s))
    expect(peak).toBeLessThan(2)
  })

  it('rejects an invalid song index', () => {
    expect(() => renderSong(bytes, constants.SONG_COUNT, { sampleRate: 22050 })).toThrow()
  })
})
