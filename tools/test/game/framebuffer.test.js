import { describe, it, expect } from 'vitest'
import { Framebuffer } from '../../src/game/engine/framebuffer.js'

describe('Framebuffer', () => {
  it('starts fully black (index 0, palette entry [0,0,0])', () => {
    const fb = new Framebuffer(4, 4)
    const img = fb.toImageData(0, 0, 4, 4)
    for (let i = 0; i < 4 * 4; i++) {
      expect(img.data[i * 4]).toBe(0)
      expect(img.data[i * 4 + 1]).toBe(0)
      expect(img.data[i * 4 + 2]).toBe(0)
      expect(img.data[i * 4 + 3]).toBe(255) // always opaque
    }
  })

  it('setPalette resolves indexes to the right RGB', () => {
    const fb = new Framebuffer(2, 1)
    fb.setPalette([
      [10, 20, 30],
      [40, 50, 60],
    ])
    fb.pixels[0] = 0
    fb.pixels[1] = 1
    const img = fb.toImageData(0, 0, 2, 1)
    expect([...img.data.slice(0, 4)]).toEqual([10, 20, 30, 255])
    expect([...img.data.slice(4, 8)]).toEqual([40, 50, 60, 255])
  })

  it('stampPixels skips the transparent index and clips at buffer edges', () => {
    const fb = new Framebuffer(3, 3)
    fb.setPalette([
      [0, 0, 0],
      [255, 255, 255],
    ])
    // 2x2 source, index 0 = transparent (should not overwrite), stamped
    // partially off the bottom-right edge - only the in-bounds pixel should land.
    const src = new Uint8Array([1, 0, 0, 1])
    fb.stampPixels(src, 2, 2, 2, 2)
    expect(fb.pixels[2 * 3 + 2]).toBe(1) // (2,2) - the one in-bounds, non-transparent source pixel
    expect(fb.pixels[0]).toBe(0) // untouched elsewhere
  })

  it('toImageData renders out-of-bounds viewport pixels as opaque black', () => {
    const fb = new Framebuffer(2, 2)
    fb.setPalette([[9, 9, 9]])
    fb.pixels.fill(0)
    const img = fb.toImageData(-1, -1, 4, 4)
    // (0,0) of the requested viewport maps to source (-1,-1) - out of bounds.
    expect([...img.data.slice(0, 4)]).toEqual([0, 0, 0, 255])
    // (1,1) of the viewport maps to source (0,0) - a real, painted pixel.
    const o = (1 * 4 + 1) * 4
    expect([...img.data.slice(o, o + 4)]).toEqual([9, 9, 9, 255])
  })
})
