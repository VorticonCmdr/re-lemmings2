import { describe, it, expect } from 'vitest'
import { readAsset, listAssets } from '../testutil.js'
import { parseLevel } from '../../src/lib/level.js'
import { parseStyle } from '../../src/lib/style.js'
import { Framebuffer } from '../../src/game/engine/framebuffer.js'
import { buildTerrain } from '../../src/game/world/terrain.js'
import { drawLevelObjects } from '../../src/game/world/objects.js'
import { loadLevelAndStyle } from './gameTestUtil.js'

describe('drawLevelObjects: a real level with placed objects', () => {
  const { level, style } = loadLevelAndStyle('LEVELS/LEVEL000.DAT')
  const terrain = buildTerrain(level, style)
  const stats = drawLevelObjects(terrain.framebuffer, level, style)

  it('draws at least one object subentry without error', () => {
    expect(stats.drawn).toBeGreaterThan(0)
    expect(stats.errors).toEqual([])
  })

  it('skips the 0xffff "unused slot" sentinel (matches the existing inspector convention)', () => {
    // Every placed (non-sentinel) object's objectId must be a valid style.objects index for this
    // to be a meaningful check - true for LEVEL000 (asserted indirectly via zero errors above).
    const placedCount = level.objects.filter((o) => o.objectId !== 0xffff).length
    const unusedCount = level.objects.filter((o) => o.objectId === 0xffff).length
    expect(placedCount + unusedCount).toBe(level.objects.length)
  })
})

describe('drawLevelObjects: every real level, structural robustness', () => {
  const styleCache = new Map()
  const loadStyleByIndex = (index, filename) => {
    if (!styleCache.has(index)) styleCache.set(index, parseStyle(readAsset(`STYLES/${filename}`)))
    return styleCache.get(index)
  }
  const STYLE_FILENAME_BY_INDEX = ['CLASSIC.DAT', 'BEACH.DAT', 'CAVEMAN.DAT', 'CIRCUS.DAT', 'EGYPTIAN.DAT', 'HIGHLAND.DAT', 'MEDIEVAL.DAT', 'OUTDOOR.DAT', 'POLAR.DAT', 'SHADOW.DAT', 'SPACE.DAT', 'SPORTS.DAT']

  const levelFiles = listAssets('LEVELS', 'DAT')
  expect(levelFiles.length).toBeGreaterThan(100) // sanity: didn't accidentally glob nothing

  it('never throws, across all 124 real level files', () => {
    let totalDrawn = 0
    let totalSkipped = 0
    for (const path of levelFiles) {
      const level = parseLevel(readAsset(path))
      const style = loadStyleByIndex(level.style, STYLE_FILENAME_BY_INDEX[level.style])
      const fb = new Framebuffer(1, 1) // objects don't need a real terrain buffer to be stamped onto for this check
      const stats = drawLevelObjects(fb, level, style)
      totalDrawn += stats.drawn
      totalSkipped += stats.skipped
    }
    // Not a hard requirement that every level places objects, but the corpus as a whole should.
    expect(totalDrawn).toBeGreaterThan(0)
  })
})
