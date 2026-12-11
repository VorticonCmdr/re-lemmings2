import { describe, it, expect } from 'vitest'
import { gscmDecompress } from '../src/lib/gscm.js'
import { planarToLinear } from '../src/lib/planar.js'
import { readAsset, listAssets } from './testutil.js'

describe('full-screen bitmap planar decode', () => {
  const screens = [...listAssets('FRONTEND/SCREENS', 'dat'), ...listAssets('INTRODAT/BCKGRNDS', 'dat')]

  it.each(screens)('%s decodes to 320x200 without error', (rel) => {
    const bytes = gscmDecompress(readAsset(rel))
    const linear = planarToLinear(bytes, 320, 200)
    expect(linear.length).toBe(320 * 200)
  })
})

describe('font.dat (raw planar bitmap, no FORM wrapper, no GSCM)', () => {
  const GLYPH_W = 16
  const GLYPH_H = 11
  const GLYPH_COUNT = 102

  it('is exactly 102 glyphs of 16x11', () => {
    const bytes = readAsset('FONT.DAT')
    expect(bytes.length).toBe(GLYPH_COUNT * GLYPH_W * GLYPH_H)
  })

  // Each glyph is its own independent 16x11 planar block (confirmed by
  // visual dump: this ordering decodes to the printable ASCII range
  // '!' (0x21) through 'z', in order). Decoding the file as one big
  // 1632x11 strip instead produces garbage - the passes don't cross
  // glyph boundaries.
  it('decodes as 102 independent 16x11 planar blocks without error', () => {
    const bytes = readAsset('FONT.DAT')
    const glyphSize = GLYPH_W * GLYPH_H
    for (let g = 0; g < GLYPH_COUNT; g++) {
      const glyph = bytes.subarray(g * glyphSize, (g + 1) * glyphSize)
      const linear = planarToLinear(glyph, GLYPH_W, GLYPH_H)
      expect(linear.length).toBe(glyphSize)
    }
  })
})
