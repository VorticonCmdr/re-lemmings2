/**
 * Map editing operations, DOM-free: what each tool computes. They return the cells to change
 * ([index, cell] pairs) rather than writing them, so the editor routes every write through its
 * History and redraws exactly those cells.
 *
 * A pattern (a stamp) is a block of cells: { w, h, cells: Array<{flags, word1} | null>,
 * objects?: [{objectId, x, y, extendHorizontal, extendVertical}] } - `null` cells are holes (the
 * map keeps what is there); object positions are map pixels relative to the pattern's top-left.
 */
import { makeCell, CELL } from '../lib/level.js'
import { isEmptyObject, CELL_W, CELL_H } from '../lib/levelmodel.js'

export const EMPTY_CELL = makeCell(0, 0)

/** a pattern of style tiles (tile 0 = hole), e.g. an L2BE piece: tileIds row-major, w x h */
export function patternFromTiles(tileIds, w, h) {
  return { w, h, cells: tileIds.slice(0, w * h).map((t) => (t ? { flags: 0, word1: t & CELL.TILE_MASK } : null)) }
}

/**
 * The cell a pattern cell becomes. `paint` = { background, steel } overrides the layer (tiles
 * and pieces from the palette); without it the pattern's own words are kept (copied cells).
 */
export function paintCell(pc, paint) {
  if (!paint) return makeCell(pc.flags, pc.word1)
  let flags = 0
  if (paint.background) flags |= CELL.BACKGROUND
  else if (paint.steel) flags |= CELL.STEEL
  return makeCell(flags, pc.word1 & CELL.TILE_MASK)
}

const sameCell = (a, b) => a.flags === b.flags && a.word1 === b.word1

const inMap = (level, col, row) => col >= 0 && row >= 0 && col < level.cols && row < level.rows

/** pattern at (col, row): [[index, cell], ...] for the cells that change */
export function stampCells(level, pattern, col, row, paint) {
  const out = []
  for (let y = 0; y < pattern.h; y++) {
    for (let x = 0; x < pattern.w; x++) {
      const pc = pattern.cells[y * pattern.w + x]
      if (!pc) continue
      const c = col + x
      const r = row + y
      if (!inMap(level, c, r)) continue
      const i = r * level.cols + c
      const cell = paintCell(pc, paint)
      if (!sameCell(level.terrain[i], cell)) out.push([i, cell])
    }
  }
  return out
}

/** normalised cell rectangle from two corners (inclusive): {c0, r0, c1, r1, w, h}, clipped to the map */
export function cellRect(level, a, b) {
  const c0 = Math.max(0, Math.min(a.col, b.col))
  const r0 = Math.max(0, Math.min(a.row, b.row))
  const c1 = Math.min(level.cols - 1, Math.max(a.col, b.col))
  const r1 = Math.min(level.rows - 1, Math.max(a.row, b.row))
  return { c0, r0, c1, r1, w: c1 - c0 + 1, h: r1 - r0 + 1 }
}

const mod = (a, n) => ((a % n) + n) % n

/** the pattern tiled over a rectangle, aligned to (anchorCol, anchorRow) (default: the rect's corner) */
export function fillRectCells(level, rect, pattern, paint, anchorCol = rect.c0, anchorRow = rect.r0) {
  const out = []
  for (let r = rect.r0; r <= rect.r1; r++) {
    for (let c = rect.c0; c <= rect.c1; c++) {
      if (!inMap(level, c, r)) continue
      const pc = pattern.cells[mod(r - anchorRow, pattern.h) * pattern.w + mod(c - anchorCol, pattern.w)]
      if (!pc) continue
      const i = r * level.cols + c
      const cell = paintCell(pc, paint)
      if (!sameCell(level.terrain[i], cell)) out.push([i, cell])
    }
  }
  return out
}

/** every cell of a rectangle emptied */
export function clearRectCells(level, rect) {
  const out = []
  for (let r = rect.r0; r <= rect.r1; r++) {
    for (let c = rect.c0; c <= rect.c1; c++) {
      if (!inMap(level, c, r)) continue
      const i = r * level.cols + c
      if (!sameCell(level.terrain[i], EMPTY_CELL)) out.push([i, EMPTY_CELL])
    }
  }
  return out
}

/** default region key for flood fill: tile + layer bits (pass a style-aware key to merge blank tiles) */
export const cellKey = (c) => `${c.tile}:${c.background ? 1 : 0}:${c.steel ? 1 : 0}`

/** the 4-connected region of cells with the same key as (col, row): cell indices */
export function floodRegion(level, col, row, key = cellKey) {
  if (!inMap(level, col, row)) return []
  const { cols, rows, terrain } = level
  const want = key(terrain[row * cols + col])
  const seen = new Uint8Array(cols * rows)
  const out = []
  const stack = [row * cols + col]
  seen[stack[0]] = 1
  while (stack.length) {
    const i = stack.pop()
    out.push(i)
    const c = i % cols
    const r = (i - c) / cols
    const nb = [[c - 1, r], [c + 1, r], [c, r - 1], [c, r + 1]]
    for (const [nc, nr] of nb) {
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue
      const j = nr * cols + nc
      if (seen[j]) continue
      seen[j] = 1
      if (key(terrain[j]) === want) stack.push(j)
    }
  }
  return out.sort((a, b) => a - b)
}

/** flood fill: the region's cells set from the pattern, tiled from (anchorCol, anchorRow) */
export function fillRegionCells(level, indices, pattern, paint, anchorCol, anchorRow) {
  const out = []
  for (const i of indices) {
    const c = i % level.cols
    const r = (i - c) / level.cols
    const pc = pattern.cells[mod(r - anchorRow, pattern.h) * pattern.w + mod(c - anchorCol, pattern.w)]
    const cell = pc ? paintCell(pc, paint) : EMPTY_CELL
    if (!sameCell(level.terrain[i], cell)) out.push([i, cell])
  }
  return out
}

/** objects whose position lies in the rectangle's pixels: slot indices */
export function objectsInRect(level, rect) {
  const x0 = rect.c0 * CELL_W
  const y0 = rect.r0 * CELL_H
  const x1 = (rect.c1 + 1) * CELL_W
  const y1 = (rect.r1 + 1) * CELL_H
  const out = []
  level.objects.forEach((o, i) => { if (!isEmptyObject(o) && o.x >= x0 && o.x < x1 && o.y >= y0 && o.y < y1) out.push(i) })
  return out
}

/** a pattern from a map rectangle: empty cells become holes; objects inside come along */
export function extractPattern(level, rect, { objects = true, isEmpty = (c) => c.tile === 0 && !c.flags } = {}) {
  const cells = []
  for (let r = rect.r0; r <= rect.r1; r++) {
    for (let c = rect.c0; c <= rect.c1; c++) {
      const cell = level.terrain[r * level.cols + c]
      cells.push(!cell || isEmpty(cell) ? null : { flags: cell.flags, word1: cell.word1 })
    }
  }
  const objs = objects ? objectsInRect(level, rect).map((i) => {
    const o = level.objects[i]
    return { objectId: o.objectId, x: o.x - rect.c0 * CELL_W, y: o.y - rect.r0 * CELL_H, extendHorizontal: o.extendHorizontal, extendVertical: o.extendVertical }
  }) : []
  return { w: rect.w, h: rect.h, cells, objects: objs }
}

/** true when a pattern has nothing in it */
export const patternIsEmpty = (p) => !p.cells.some(Boolean) && !(p.objects?.length)

/** the rectangle a pattern covers when placed at (col, row) */
export const patternRect = (p, col, row) => ({ c0: col, r0: row, c1: col + p.w - 1, r1: row + p.h - 1, w: p.w, h: p.h })

/** free object slots, in slot order */
export const freeSlots = (level) => level.objects.map((o, i) => (isEmptyObject(o) ? i : -1)).filter((i) => i >= 0)
