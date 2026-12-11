import { describe, it, expect } from 'vitest'
import { parseVlemms } from '../src/lib/vlemms.js'
import { readAsset } from './testutil.js'

describe('parseVlemms', () => {
  it('parses all 122 LM?? animations without error', () => {
    const animations = parseVlemms(readAsset('VLEMMS.DAT'))
    expect(animations.length).toBe(122)
    for (const anim of animations) {
      expect(anim.tag.startsWith('LM')).toBe(true)
      expect(anim.frames.length).toBeGreaterThan(0)
    }
  })

  it('every frame decodes to a plausible lemming-sprite size with in-range pixels', () => {
    const animations = parseVlemms(readAsset('VLEMMS.DAT'))
    for (const anim of animations) {
      for (const frame of anim.frames) {
        expect(frame.width).toBeGreaterThan(0)
        expect(frame.width).toBeLessThanOrEqual(32)
        expect(frame.height).toBeGreaterThan(0)
        expect(frame.height).toBeLessThanOrEqual(32)
        expect(frame.pixels.length).toBe(frame.width * frame.height)
        for (const p of frame.pixels) {
          expect(p).toBeGreaterThanOrEqual(0)
          expect(p).toBeLessThanOrEqual(255)
        }
      }
    }
  }, 30_000) // decodes every frame; slow when the emulator tests run in parallel
})
