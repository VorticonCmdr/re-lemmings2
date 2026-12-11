/**
 * Level editing on top of lib/level.js (pure, DOM-free): new levels, map geometry, cells,
 * object slots, and validation against what the original game can load and run.
 *
 * Coordinates: map pixels; cells are 16x8 (col, row) on the map's cols x rows grid (MAP_SIZES).
 * The view the player scrolls is 320x160 map pixels; its top-left is (x + 16, y + 16) for a
 * scroll position (x, y) as the level header stores it (start position, scroll limits), so the
 * full range for a map is (0, 0) .. (width - 352, height - 176) - what every shipped level that
 * scrolls the whole map uses.
 */
import {
  MAP_SIZES, TILES_PER_LINE_BY_CODE, TERRAIN_ENTRY_COUNT, OBJECT_ENTRY_COUNT, SKILL_COUNT, NAME_SIZE,
  EMPTY_OBJECT, makeCell, CELL,
} from './level.js'

export const VIEW_W = 320
export const VIEW_H = 160
export const VIEW_DX = 16
export const VIEW_DY = 16
export const CELL_W = 16
export const CELL_H = 8

/** L2OB object types (docs/lemmings_2_style_file_format_l2gfx.txt Appendix B) */
export const OBJECT_TYPES = Object.freeze({
  0: 'Swing chain', 1: 'Cannon / slider', 2: 'Entrance', 3: 'Exit', 4: 'Trampoline', 5: 'Steel / decoration',
  6: 'Water', 7: 'Catapult', 8: 'Ice', 9: 'Triggered trap', 10: 'Trap', 11: 'Constant trap', 12: 'Launcher',
  13: 'Switch', 14: 'Teleporter', 15: 'Sand tube',
})

/** the largest scroll position for a map size code: the whole map reachable */
export function fullScrollMax(sizeCode) {
  const s = MAP_SIZES[sizeCode]
  return { x: Math.max(0, s.width - (VIEW_W + 2 * CELL_W)), y: Math.max(0, s.height - (VIEW_H + 16)) }
}

/** the map area the view can reach with the level's scroll limits: {x, y, w, h} in map pixels */
export function playableRect(level) {
  const x0 = (level.xScreenCutoff ?? 0) + VIEW_DX
  const y0 = (level.yScreenCutoff ?? 0) + VIEW_DY
  return { x: x0, y: y0, w: (level.xScreenExtension ?? 0) - (level.xScreenCutoff ?? 0) + VIEW_W, h: (level.yScreenExtension ?? 0) - (level.yScreenCutoff ?? 0) + VIEW_H }
}

/** the 320x160 view at a scroll position (default: the level's start) */
export function viewRect(level, x = level.xScreenStart ?? 0, y = level.yScreenStart ?? 0) {
  return { x: x + VIEW_DX, y: y + VIEW_DY, w: VIEW_W, h: VIEW_H }
}

/**
 * A new level: every cell empty (tile 0), no objects, no skills.
 * @param {object} o  style 0..11, sizeCode 0..6, name, minutes, seconds
 */
export function createEmptyLevel({ style = 0, sizeCode = 3, name = 'New level', minutes = 5, seconds = 0 } = {}) {
  const size = MAP_SIZES[sizeCode]
  if (!size) throw new Error(`createEmptyLevel: size code ${sizeCode}`)
  const max = fullScrollMax(sizeCode)
  return {
    name,
    skills: Array.from({ length: SKILL_COUNT }, () => ({ skillId: 0, amount: 0 })),
    timeMinutes: minutes,
    timeSeconds: seconds,
    styleHint: style,
    xScreenStart: 0,
    yScreenStart: 0,
    xScreenCutoff: 0,
    yScreenCutoff: 0,
    xScreenExtension: max.x,
    yScreenExtension: max.y,
    killableForGold: 0,
    releaseRate: 10,
    style,
    tileArrangementCode: sizeCode,
    tilesPerLine: TILES_PER_LINE_BY_CODE[sizeCode],
    terrainStride: size.cols,
    cols: size.cols,
    rows: size.rows,
    width: size.width,
    height: size.height,
    terrain: Array.from({ length: TERRAIN_ENTRY_COUNT }, () => makeCell(0, 0)),
    objects: Array.from({ length: OBJECT_ENTRY_COUNT }, () => emptyObject()),
    unknown: {},
  }
}

export const emptyObject = () => ({ objectId: EMPTY_OBJECT, x: 0, y: 0, extendHorizontal: 0, extendVertical: 0 })
export const isEmptyObject = (o) => !o || o.objectId === EMPTY_OBJECT

export const cellIndex = (level, col, row) => row * level.cols + col
export const inMap = (level, col, row) => col >= 0 && row >= 0 && col < level.cols && row < level.rows
export function getCell(level, col, row) { return inMap(level, col, row) ? level.terrain[cellIndex(level, col, row)] : null }

/** replaces a cell (patch: tile, background, steel, flags, word1); returns the previous cell */
export function setCell(level, col, row, patch) {
  if (!inMap(level, col, row)) return null
  const i = cellIndex(level, col, row)
  const prev = level.terrain[i]
  let flags = patch.flags ?? prev.flags
  if (patch.background !== undefined) flags = patch.background ? flags | CELL.BACKGROUND : flags & ~CELL.BACKGROUND
  if (patch.steel !== undefined) flags = patch.steel ? flags | CELL.STEEL : flags & ~CELL.STEEL
  const tile = patch.tile ?? prev.tile
  // a plain tile edit drops the old class bits (they belong to the old piece)
  const word1 = patch.word1 ?? (patch.tile !== undefined ? tile : (prev.word1 & ~CELL.TILE_MASK) | tile)
  level.terrain[i] = makeCell(flags, word1)
  return prev
}

/** changes the map size, keeping cells at the same (col, row) where they still fit */
export function resizeLevel(level, sizeCode, { shiftCols = 0, shiftRows = 0 } = {}) {
  const size = MAP_SIZES[sizeCode]
  const old = level.terrain
  const terrain = Array.from({ length: TERRAIN_ENTRY_COUNT }, () => makeCell(0, 0))
  for (let row = 0; row < size.rows; row++) {
    for (let col = 0; col < size.cols; col++) {
      const sc = col - shiftCols
      const sr = row - shiftRows
      if (sc >= 0 && sr >= 0 && sc < level.cols && sr < level.rows) terrain[row * size.cols + col] = old[sr * level.cols + sc]
    }
  }
  const max = fullScrollMax(sizeCode)
  const objects = level.objects.map((o) => (isEmptyObject(o) ? o : { ...o, x: o.x + shiftCols * CELL_W, y: o.y + shiftRows * CELL_H }))
  return {
    ...level,
    tileArrangementCode: sizeCode,
    tilesPerLine: TILES_PER_LINE_BY_CODE[sizeCode],
    terrainStride: size.cols,
    cols: size.cols,
    rows: size.rows,
    width: size.width,
    height: size.height,
    terrain,
    objects,
    xScreenCutoff: Math.min(level.xScreenCutoff, max.x),
    yScreenCutoff: Math.min(level.yScreenCutoff, max.y),
    xScreenExtension: Math.min(level.xScreenExtension, max.x),
    yScreenExtension: Math.min(level.yScreenExtension, max.y),
    xScreenStart: Math.min(level.xScreenStart, max.x),
    yScreenStart: Math.min(level.yScreenStart, max.y),
  }
}

/** places an object in the first free slot; returns the slot index or -1 */
export function addObject(level, ob) {
  const i = level.objects.findIndex(isEmptyObject)
  if (i < 0) return -1
  level.objects[i] = { extendHorizontal: 0, extendVertical: 0, ...ob }
  return i
}

export function removeObject(level, i) { level.objects[i] = emptyObject() }

/** the characters the game's font draws (FONT.DAT: '!' .. 'z', plus space) */
export const NAME_CHARS = /^[ -z]*$/

/**
 * What the original game would trip over, and what makes a level unplayable or odd. The game
 * itself validates nothing (lib/level.js, l2/loaders.js), so every limit here comes from its
 * code: object tables, the 1-digit minute counter, LemmingDelay = 21 - release rate, ...
 *
 * @param {object} level  parseLevel / createEmptyLevel shape
 * @param {object} style  parseStyle
 * @returns {Array<{severity: 'error'|'warning', code: string, message: string, cell?: {col,row}, object?: number}>}
 */
export function validateLevel(level, style) {
  const out = []
  const err = (code, message, extra) => out.push({ severity: 'error', code, message, ...extra })
  const warn = (code, message, extra) => out.push({ severity: 'warning', code, message, ...extra })

  if (!MAP_SIZES[level.tileArrangementCode]) err('size', `Unknown map size code ${level.tileArrangementCode}`)
  if (level.style < 0 || level.style > 11) err('style', 'The tribe style must be 0..11')
  if ((level.styleHint ?? level.style) !== level.style) warn('style-hint', 'The two style fields differ; the game uses the map header\'s')

  const name = level.name ?? ''
  if (!name.trim()) warn('name', 'The level has no name')
  if (name.length > NAME_SIZE) err('name', `The name is longer than ${NAME_SIZE} characters`)
  if (!NAME_CHARS.test(name)) err('name', 'The name uses characters the game\'s font does not have (letters, digits, space and ASCII punctuation up to z)')

  if (!(level.timeMinutes >= 0 && level.timeMinutes <= 9)) err('time', 'Minutes must be 0..9 (the game shows one digit)')
  if (!(level.timeSeconds >= 0 && level.timeSeconds <= 59)) err('time', 'Seconds must be 0..59')
  if (level.timeMinutes === 0 && level.timeSeconds === 0) warn('time', 'The time limit is zero')
  if (!(level.releaseRate >= 0 && level.releaseRate <= 20)) err('release', 'The release rate must be 0..20')
  if (!(level.killableForGold >= 0 && level.killableForGold <= 60)) warn('gold', 'Lemmings that may be lost for gold is outside 0..60')

  // skills
  const used = level.skills.filter((s) => s.skillId)
  if (!used.length) warn('skills', 'No skills: the lemmings can only walk')
  const seen = new Set()
  level.skills.forEach((s, i) => {
    if (!s.skillId) return
    if (s.skillId < 1 || s.skillId > 51) err('skills', `Skill slot ${i + 1}: unknown skill id ${s.skillId}`)
    if (!(s.amount >= 0 && s.amount <= 99)) err('skills', `Skill slot ${i + 1}: amount must be 0..99`)
    if (seen.has(s.skillId)) warn('skills', `Skill slot ${i + 1}: the same skill twice`)
    seen.add(s.skillId)
  })

  // scroll / view
  const max = fullScrollMax(level.tileArrangementCode)
  const lim = [['xScreenCutoff', max.x], ['yScreenCutoff', max.y], ['xScreenExtension', max.x], ['yScreenExtension', max.y], ['xScreenStart', max.x], ['yScreenStart', max.y]]
  for (const [k, m] of lim) if (!(level[k] >= 0 && level[k] <= m)) err('scroll', `${k} must be 0..${m} for this map size`)
  if (level.xScreenCutoff > level.xScreenExtension || level.yScreenCutoff > level.yScreenExtension) err('scroll', 'The scroll minimum is past the maximum')
  if (level.xScreenStart < level.xScreenCutoff || level.xScreenStart > level.xScreenExtension || level.yScreenStart < level.yScreenCutoff || level.yScreenStart > level.yScreenExtension) warn('start', 'The start view is outside the scroll limits')

  // cells
  const tiles = style?.tiles?.length ?? 1024
  for (let row = 0; row < level.rows; row++) {
    for (let col = 0; col < level.cols; col++) {
      const c = level.terrain[row * level.cols + col]
      if (c.tile >= tiles) { err('tile', `Cell ${col},${row}: tile ${c.tile} does not exist in this style (${tiles} tiles)`, { cell: { col, row } }); return out }
    }
  }

  // objects
  const counts = {}
  const objs = style?.objects ?? []
  level.objects.forEach((o, i) => {
    if (isEmptyObject(o)) return
    const def = objs[o.objectId]
    if (!def) { err('object', `Object slot ${i}: object ${o.objectId} does not exist in this style`, { object: i }); return }
    counts[def.type] = (counts[def.type] ?? 0) + 1
    if (o.x < -64 || o.y < -64 || o.x > level.width || o.y > level.height) warn('object-pos', `Object slot ${i} (${OBJECT_TYPES[def.type] ?? def.type}) is outside the map`, { object: i })
  })
  if (!counts[2]) err('entrance', 'No entrance: lemmings would fall from the top-left corner')
  if (counts[2] > 10) err('entrance', `${counts[2]} entrances: the game has room for 10`)
  if (!counts[3]) warn('exit', 'No exit: no lemming can be saved')
  if (counts[14] > 10) err('teleporter', `${counts[14]} teleporters: the game registers 10`)
  if (counts[12] > 10) err('launcher', `${counts[12]} launchers: the game registers 10`)
  if (counts[15] > 4) err('sandtube', `${counts[15]} sand tubes: the game has 4 slots`)
  if (counts[0] > 2) err('chain', `${counts[0]} swing chains: only 2 work in the game`)
  return out
}
