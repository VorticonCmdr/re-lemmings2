import { describe, it, expect } from 'vitest'
import { planarToLinear } from '../src/lib/planar.js'

/**
 * Brute-force reference implementation, transcribed directly from the prose
 * in docs/Lemmings 2 File Formats.html ("Graphics Representation"): 4
 * passes, each drawing every 4th pixel starting `pass` pixels in, moving
 * left-to-right then top-to-bottom.
 */
function planarToLinearBruteForce(data, width, height) {
  const out = new Uint8Array(width * height)
  let b = 0
  for (let pass = 0; pass < 4; pass++) {
    for (let y = 0; y < height; y++) {
      for (let x = pass; x < width; x += 4) {
        out[y * width + x] = data[b++]
      }
    }
  }
  return out
}

function randomBytes(n, seed) {
  const out = new Uint8Array(n)
  let s = seed
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    out[i] = s & 0xff
  }
  return out
}

describe('planarToLinear', () => {
  const sizes = [
    [16, 8], // style/level tile
    [4, 4],
    [32, 30], // panel bitmap
    [32, 20],
    [8, 8],
    [16, 11], // font glyph
    [16, 16], // pointer
    [320, 200], // full screen
  ]

  it.each(sizes)('matches the brute-force pass simulation for %ix%i', (w, h) => {
    const data = randomBytes(w * h, w * 1000 + h)
    expect(planarToLinear(data, w, h)).toEqual(planarToLinearBruteForce(data, w, h))
  })

  it('rejects mismatched buffer length', () => {
    expect(() => planarToLinear(new Uint8Array(10), 4, 4)).toThrow()
  })
})
