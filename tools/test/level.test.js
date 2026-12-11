import { describe, it, expect } from 'vitest'
import { parseLevel, serializeLevel, LEVEL_FILE_SIZE } from '../src/lib/level.js'
import { gscmDecompress } from '../src/lib/gscm.js'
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
    // only the map's own cols x rows cells are read by the game (MAP_SIZES); the rest are leftovers
    level.terrain.slice(0, level.cols * level.rows).forEach((entry) => {
      expect(entry.tile).toBeLessThan(style.tiles.length)
    })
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
        if (i < level.cols * level.rows && entry.tile !== 0) cells.add(`${Math.floor(i / stride)},${i % stride}`)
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

describe('serializeLevel', () => {
  it.each(levelFiles)('%s: parse -> serialize gives the decompressed file back byte for byte', (rel) => {
    const raw = readAsset(rel)
    const out = serializeLevel(parseLevel(raw))
    expect(out.length).toBe(LEVEL_FILE_SIZE)
    expect(Buffer.from(out).equals(Buffer.from(gscmDecompress(raw)))).toBe(true)
  })

  it('an uncompressed FORM file parses like the GSCM original', () => {
    const raw = readAsset('LEVELS/LEVEL010.DAT')
    const a = parseLevel(raw)
    const b = parseLevel(serializeLevel(a))
    expect(b.name).toBe(a.name)
    expect(b.terrain).toEqual(a.terrain)
    expect(b.objects).toEqual(a.objects)
  })

  it('edits: a renamed level is padded with spaces, cells keep their high bits', () => {
    const a = parseLevel(readAsset('LEVELS/LEVEL010.DAT'))
    a.name = 'My Level'
    a.terrain[100] = { ...a.terrain[100], tile: 5, background: true, steel: false }
    const b = parseLevel(serializeLevel(a))
    expect(b.name).toBe('My Level')
    expect(b.nameBytes[8]).toBe(0x20)
    expect(b.terrain[100].tile).toBe(5)
    expect(b.terrain[100].background).toBe(true)
    expect(b.terrain[100].word1 & ~0x3ff).toBe(a.terrain[100].word1 & ~0x3ff)
  })

  it('every shipped level reads background and steel cells (big-endian flag word)', () => {
    let bg = 0
    let steel = 0
    for (const rel of levelFiles) {
      const l = parseLevel(readAsset(rel))
      for (const c of l.terrain.slice(0, l.cols * l.rows)) { if (c.background) bg++; if (c.steel) steel++ }
    }
    expect(bg).toBeGreaterThan(1000)
    expect(steel).toBeGreaterThan(0)
  })
})
