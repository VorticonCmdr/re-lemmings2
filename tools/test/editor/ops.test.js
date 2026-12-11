import { describe, it, expect } from 'vitest'
import { createEmptyLevel, setCell, addObject } from '../../src/lib/levelmodel.js'
import { CELL } from '../../src/lib/level.js'
import {
  patternFromTiles, stampCells, cellRect, fillRectCells, clearRectCells, floodRegion, fillRegionCells,
  extractPattern, objectsInRect, patternIsEmpty, freeSlots, paintCell,
} from '../../src/editor/ops.js'

const apply = (level, pairs) => { for (const [i, c] of pairs) level.terrain[i] = c; return level }
const tileAt = (level, c, r) => level.terrain[r * level.cols + c].tile

describe('editor ops', () => {
  it('stamps a piece with holes, clipped to the map, only changed cells', () => {
    const level = createEmptyLevel({ sizeCode: 3 })
    const p = patternFromTiles([1, 0, 2, 3], 2, 2)
    const pairs = stampCells(level, p, 4, 5, { background: false, steel: false })
    expect(pairs.length).toBe(3)
    apply(level, pairs)
    expect([tileAt(level, 4, 5), tileAt(level, 5, 5), tileAt(level, 4, 6), tileAt(level, 5, 6)]).toEqual([1, 0, 2, 3])
    expect(stampCells(level, p, 4, 5, { background: false, steel: false })).toEqual([])
    expect(stampCells(level, p, level.cols - 1, level.rows - 1, {}).length).toBe(1)
  })

  it('paint picks the layer flags', () => {
    expect(paintCell({ flags: 0, word1: 7 }, { background: true }).flags).toBe(CELL.BACKGROUND)
    expect(paintCell({ flags: 0, word1: 7 }, { steel: true }).flags).toBe(CELL.STEEL)
    const raw = paintCell({ flags: CELL.STEEL, word1: 9 }, null)
    expect([raw.flags, raw.tile]).toEqual([CELL.STEEL, 9])
  })

  it('fills and clears rectangles, tiling the pattern from the anchor', () => {
    const level = createEmptyLevel({ sizeCode: 3 })
    const rect = cellRect(level, { col: 6, row: 3 }, { col: 2, row: 1 })
    expect(rect).toEqual({ c0: 2, r0: 1, c1: 6, r1: 3, w: 5, h: 3 })
    apply(level, fillRectCells(level, rect, patternFromTiles([1, 2], 2, 1), {}))
    expect([2, 3, 4, 5, 6].map((c) => tileAt(level, c, 2))).toEqual([1, 2, 1, 2, 1])
    apply(level, clearRectCells(level, cellRect(level, { col: 3, row: 1 }, { col: 4, row: 3 })))
    expect([2, 3, 4, 5].map((c) => tileAt(level, c, 2))).toEqual([1, 0, 0, 2])
    expect(cellRect(level, { col: -5, row: -5 }, { col: 999, row: 999 }).w).toBe(level.cols)
  })

  it('flood region is 4-connected and same-kind only', () => {
    const level = createEmptyLevel({ sizeCode: 3 })
    for (let r = 0; r < 4; r++) setCell(level, 3, r, { tile: 5 }) // a wall at column 3, rows 0-3
    for (let c = 0; c < 4; c++) setCell(level, c, 3, { tile: 5 }) // and a floor at row 3
    const inside = floodRegion(level, 0, 0)
    expect(inside.length).toBe(9) // 3x3 pocket
    const wall = floodRegion(level, 3, 0)
    expect(wall.length).toBe(7)
    apply(level, fillRegionCells(level, inside, patternFromTiles([8], 1, 1), {}, 0, 0))
    expect(tileAt(level, 2, 2)).toBe(8)
    expect(tileAt(level, 4, 0)).toBe(0)
    setCell(level, 10, 10, { tile: 5, background: true })
    expect(floodRegion(level, 10, 10).length).toBe(1)
  })

  it('extracts patterns with objects relative to the rectangle', () => {
    const level = createEmptyLevel({ sizeCode: 3 })
    setCell(level, 5, 5, { tile: 4, steel: true })
    addObject(level, { objectId: 2, x: 6 * 16, y: 6 * 8 })
    addObject(level, { objectId: 3, x: 0, y: 0 })
    const rect = cellRect(level, { col: 5, row: 5 }, { col: 7, row: 7 })
    expect(objectsInRect(level, rect)).toEqual([0])
    const p = extractPattern(level, rect)
    expect(p.w).toBe(3)
    expect(p.cells[0]).toEqual({ flags: CELL.STEEL, word1: 4 })
    expect(p.cells[1]).toBeNull()
    expect(p.objects).toEqual([{ objectId: 2, x: 16, y: 8, extendHorizontal: 0, extendVertical: 0 }])
    expect(patternIsEmpty(extractPattern(level, cellRect(level, { col: 20, row: 20 }, { col: 21, row: 21 })))).toBe(true)
    expect(freeSlots(level).length).toBe(62)
  })
})
