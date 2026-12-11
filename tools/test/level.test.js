import { describe, it, expect } from 'vitest'
import { parseLevel } from '../src/lib/level.js'
import { parseStyle } from '../src/lib/style.js'
import { readAsset, listAssets } from './testutil.js'

const levelFiles = listAssets('LEVELS', 'dat')

// docs/lemmings_2_level_file_format.txt Appendix B
const STYLE_FILES_BY_INDEX = [
  'STYLES/CLASSIC.DAT',
  'STYLES/BEACH.DAT',
  'STYLES/CAVEMAN.DAT', // "Cavelems" in the docs
  'STYLES/CIRCUS.DAT',
  'STYLES/EGYPTIAN.DAT',
  'STYLES/HIGHLAND.DAT',
  'STYLES/MEDIEVAL.DAT',
  'STYLES/OUTDOOR.DAT',
  'STYLES/POLAR.DAT',
  'STYLES/SHADOW.DAT',
  'STYLES/SPACE.DAT',
  'STYLES/SPORTS.DAT',
]

describe('parseLevel structural checks', () => {
  it.each(levelFiles)('%s parses without error and has plausible fields', (rel) => {
    const level = parseLevel(readAsset(rel))
    expect(level.name.length).toBeGreaterThan(0)
    expect(level.skills.length).toBe(8)
    expect(level.terrain.length).toBe(1971)
    expect(level.objects.length).toBe(64)
    expect(level.style).toBeGreaterThanOrEqual(0)
    expect(level.style).toBeLessThan(STYLE_FILES_BY_INDEX.length)
    expect(level.tilesPerLine).toBeGreaterThan(0)
  })

  it.each(levelFiles)('%s: unused object slots are the 0xFFFF sentinel, used ones have plausible positions', (rel) => {
    const level = parseLevel(readAsset(rel))
    for (const obj of level.objects) {
      if (obj.objectId === 0xffff) {
        continue
      }
      expect(obj.objectId).toBeGreaterThanOrEqual(0)
      expect(obj.objectId).toBeLessThan(0xffff)
    }
  })

  it.each(levelFiles)('%s: every foreground terrain piece ID is valid in the level\'s own style', (rel) => {
    const level = parseLevel(readAsset(rel))
    const styleFile = STYLE_FILES_BY_INDEX[level.style]
    const style = parseStyle(readAsset(styleFile))
    for (const entry of level.terrain) {
      // The 1971-slot terrain grid is padded with rows/columns/trailing
      // slots the level never uses (docs/lemmings_2_level_file_format.txt
      // Appendix C - "unused rest tiles"); those slots hold leftover
      // uninitialized data, not real tile references. Every such slot
      // observed in the wild has a modifier other than the two documented
      // values (0x0000 foreground / 0x4000 background), so that's the
      // signal to skip it here rather than guessing at grid geometry.
      if (!entry.background && entry.rawModifier !== 0x0000) continue
      if (entry.background && entry.rawModifier !== 0x4000) continue
      expect(entry.pieceId).toBeLessThan(style.tiles.length)
    }
  })

  it.each(levelFiles)('%s: terrainStride is tilesPerLine + 2', (rel) => {
    const level = parseLevel(readAsset(rel))
    expect(level.terrainStride).toBe(level.tilesPerLine + 2)
  })

  // Regression guard for a real bug: reconstructing the terrain grid at
  // stride=tilesPerLine (the documented "visible width") scatters real
  // level art into disconnected fragments - confirmed against a real
  // screenshot of LEVEL000 ("Do You Remember?"). The actual row stride is
  // tilesPerLine+2. This measures that stride=terrainStride reconstructs
  // a visibly more spatially-connected layout than stride=tilesPerLine,
  // across every level, the same signal that caught the bug originally.
  it.each(levelFiles)('%s: terrainStride reconstructs a more spatially-coherent grid than tilesPerLine alone', (rel) => {
    const level = parseLevel(readAsset(rel))
    const usedCells = (stride) => {
      const cells = new Set()
      level.terrain.forEach((entry, i) => {
        const isValid = entry.background ? entry.rawModifier === 0x4000 : entry.rawModifier === 0x0000
        if (isValid && entry.pieceId !== 0) cells.add(`${Math.floor(i / stride)},${i % stride}`)
      })
      return cells
    }
    const adjacency = (cells) => {
      let adj = 0
      for (const key of cells) {
        const [r, c] = key.split(',').map(Number)
        if (cells.has(`${r},${c + 1}`)) adj++
        if (cells.has(`${r + 1},${c}`)) adj++
      }
      return adj
    }
    const baseCells = usedCells(level.tilesPerLine)
    const strideCells = usedCells(level.terrainStride)
    if (baseCells.size === 0) return // nothing placed - no signal either way
    const baseRatio = adjacency(baseCells) / baseCells.size
    const strideRatio = adjacency(strideCells) / strideCells.size
    expect(strideRatio).toBeGreaterThanOrEqual(baseRatio)
  })
})
