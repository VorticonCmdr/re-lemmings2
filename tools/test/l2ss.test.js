import { describe, it, expect } from 'vitest'
import { gscmDecompress } from '../src/lib/gscm.js'
import { parseForm } from '../src/lib/iff.js'
import { parseL2SSEntries, resolveLayerOffsets, decodeSprite } from '../src/lib/l2ss.js'
import { decodeSpriteOracle } from './l2ss-oracle.js'
import { readAsset, listAssets } from './testutil.js'

const styleFiles = listAssets('STYLES', 'dat')
const iffFiles = [...listAssets('FRONTEND/GFXIFFS', 'iff'), ...listAssets('INTRODAT/GFXIFFS', 'iff')]

describe('l2ss decodeSprite vs. independent geoo-derived oracle', () => {
  it.each(styleFiles)('every L2SS sprite in %s decodes identically under both models', (rel) => {
    const bytes = gscmDecompress(readAsset(rel))
    const form = parseForm(bytes)
    const section = form.sections.get('L2SS')
    expect(section).toBeDefined()

    const { count, entries } = parseL2SSEntries(section)
    expect(entries.length).toBe(count)
    expect(count).toBeGreaterThan(0)

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]
      const offsets = resolveLayerOffsets(entry, i, 'array')
      const mine = decodeSprite(section, offsets, entry.width, entry.height)
      const oracle = decodeSpriteOracle(section, offsets, entry.width, entry.height)
      expect(mine, `${rel} sprite #${i} (${entry.width}x${entry.height})`).toEqual(oracle)
    }
  })
})

describe('l2ss decodeSprite vs. oracle, IFF "self"-relative pointer convention', () => {
  it.each(iffFiles)('every L2SS sprite in %s decodes identically under both models', (rel) => {
    const bytes = gscmDecompress(readAsset(rel))
    const form = parseForm(bytes)
    const section = form.sections.get('L2SS')
    expect(section).toBeDefined()

    const { count, entries } = parseL2SSEntries(section)
    expect(count).toBeGreaterThan(0)

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]
      const offsets = resolveLayerOffsets(entry, i, 'self')
      const mine = decodeSprite(section, offsets, entry.width, entry.height)
      const oracle = decodeSpriteOracle(section, offsets, entry.width, entry.height)
      expect(mine, `${rel} sprite #${i} (${entry.width}x${entry.height})`).toEqual(oracle)
    }
  })
})
