import { Reader } from './reader.js'
import { gscmDecompress } from './gscm.js'
import { parseForm } from './iff.js'

/** visible tiles per line by L2MH's tile-arrangement code (the documented value) */
export const TILES_PER_LINE_BY_CODE = [80, 64, 50, 40, 32, 24, 20]
/**
 * The map's cell grid by tile-arrangement code, as L2.RKO's SetMapSize / MapSizeTable sets it
 * (asm/L2.asm): columns = width/16 (= tilesPerLine + 2), rows = height/8. Every size fits in the
 * 1971 cells of L2MP; the cells after cols*rows are never read by the game.
 */
export const MAP_SIZES = Object.freeze([
  { cols: 82, rows: 22 }, { cols: 66, rows: 26 }, { cols: 52, rows: 34 }, { cols: 42, rows: 42 },
  { cols: 34, rows: 52 }, { cols: 26, rows: 66 }, { cols: 22, rows: 82 },
].map((s) => Object.freeze({ ...s, width: s.cols * 16, height: s.rows * 8 })))

export const TERRAIN_ENTRY_COUNT = 1971
export const OBJECT_ENTRY_COUNT = 64
export const SKILL_COUNT = 8
export const NAME_SIZE = 24
/** the decompressed size of every level file: FORM(12) + L2LH(8+74) + L2MH(8+6) + L2MP(8+7884) + L2BO(8+640) */
export const LEVEL_FILE_SIZE = 8648
export const EMPTY_OBJECT = 0xffff

/** map-cell flag word (the cell's first big-endian word) */
export const CELL = Object.freeze({
  BACKGROUND: 0x4000, // drawn, not solid (DrawPlaneMask tests byte 0 & 40h)
  STEEL: 0x1000, // not diggable
  ATTRACTOR: 0x2000, // set at run time
  COLLISION_MASK: 0x0fc0, // collision index / terrain sub-type (0 exit, 1 water, 2 ice)
  TILE_MASK: 0x03ff, // second word: tile id into the style's L2BL tiles
  CLASS_MASK: 0x1800, // second word: 0800h object trigger, 1000h terrain trigger
})

/** a terrain cell from its two big-endian words */
export function makeCell(flags, word1) {
  flags &= 0xffff
  word1 &= 0xffff
  const tile = word1 & CELL.TILE_MASK
  return {
    flags,
    word1,
    tile,
    pieceId: tile, // older name, kept for callers
    background: (flags & CELL.BACKGROUND) !== 0,
    steel: (flags & CELL.STEEL) !== 0,
  }
}

/**
 * Parses a level file (LEVELS/LEVEL*.DAT), type "L2LV", 4 fixed-layout sections. See
 * docs/lemmings_2_level_file_format.txt. Every byte the game does not use is kept (`unknown`,
 * `nameBytes`, the cells outside the map, empty object slots), so serializeLevel(parseLevel(f))
 * gives the decompressed file back byte for byte.
 *
 * Terrain cells are two BIG-endian words (flags, tile word) - the game reads them that way
 * (VGA.RKO DrawPlaneMask: `byte 0 & 40h` = background; tile = word 1 & 3FFh). A cell without the
 * background flag is solid foreground, steel included.
 *
 * @param {Uint8Array} rawBytes file contents, GSCM-compressed or a plain FORM file
 */
export function parseLevel(rawBytes) {
  const bytes = gscmDecompress(rawBytes)
  const form = parseForm(bytes)
  if (form.type !== 'L2LV') throw new Error(`parseLevel: expected type L2LV, got ${form.type}`)
  const s = form.sections
  for (const tag of ['L2LH', 'L2MH', 'L2MP', 'L2BO']) if (!s.get(tag)) throw new Error(`parseLevel: section ${tag} missing`)

  const header = parseHeader(s.get('L2LH'))
  const mapHeader = parseMapHeader(s.get('L2MH'))
  const terrain = parseTerrain(s.get('L2MP'))
  const objects = parseObjects(s.get('L2BO'))

  return { ...header, ...mapHeader, terrain, objects, unknown: { ...header.unknown, ...mapHeader.unknown } }
}

/**
 * L2LH: level name, skill allotments, timer, screen positioning. Offsets are section-relative.
 * The four "screen" words after the start position are the scroll limits of the 320x160 view
 * (the doc's "cut-off" = minimum, "extension" = maximum; MAP+14h..1Ah).
 */
function parseHeader(section) {
  const r = new Reader(section)
  const nameBytes = Uint8Array.from(r.bytesSlice(NAME_SIZE))
  const name = decodeName(nameBytes)

  const skillIds = []
  for (let i = 0; i < SKILL_COUNT; i++) skillIds.push(r.u16le())
  const skillAmounts = []
  for (let i = 0; i < SKILL_COUNT; i++) skillAmounts.push(r.u8())
  const skills = skillIds.map((skillId, i) => ({ skillId, amount: skillAmounts[i] }))

  const timeMinutes = r.u8()
  const u45 = r.u8() // overwritten by the game's reader
  const timeSeconds = r.u8()
  const u47 = r.u8() // read into CurrentStyle's low byte, then overwritten

  const styleHint = r.u16le() // overwritten by L2MH's style
  const xScreenStart = r.u16le()
  const yScreenStart = r.u16le()
  const xScreenCutoff = r.u16le()
  const yScreenCutoff = r.u16le()
  const xScreenExtension = r.u16le()
  const yScreenExtension = r.u16le()
  const killableForGold = r.u16le()
  const releaseRate = r.i16le()
  const tail = Uint8Array.from(r.bytesSlice(section.length - 0x46))

  return {
    name,
    nameBytes,
    skills,
    timeMinutes,
    timeSeconds,
    styleHint,
    xScreenStart,
    yScreenStart,
    xScreenCutoff,
    yScreenCutoff,
    xScreenExtension,
    yScreenExtension,
    killableForGold,
    releaseRate,
    unknown: { u45, u47, lhTail: tail },
  }
}

/**
 * L2MH: the style that actually applies, and the map size code. `tilesPerLine` (the documented
 * value) is the visible width; the terrain array's row stride is the map's cell width,
 * tilesPerLine + 2 (MAP_SIZES).
 */
function parseMapHeader(section) {
  const r = new Reader(section)
  const style = r.u16le()
  const tileArrangementCode = r.u16le()
  const size = MAP_SIZES[tileArrangementCode]
  if (!size) throw new Error(`parseMapHeader: unknown tile arrangement code ${tileArrangementCode}`)
  const mhTail = Uint8Array.from(r.bytesSlice(section.length - 4))
  return {
    style,
    tileArrangementCode,
    tilesPerLine: TILES_PER_LINE_BY_CODE[tileArrangementCode],
    terrainStride: size.cols,
    cols: size.cols,
    rows: size.rows,
    width: size.width,
    height: size.height,
    unknown: { mhTail },
  }
}

/** L2MP: 1971 cells, row-major with stride `cols`; cells after cols*rows are leftovers */
function parseTerrain(section) {
  const r = new Reader(section)
  const entries = []
  for (let i = 0; i < TERRAIN_ENTRY_COUNT; i++) {
    const flags = r.u16be()
    const word1 = r.u16be()
    entries.push(makeCell(flags, word1))
  }
  return entries
}

/** L2BO: 64 object slots (objectId FFFFh = empty; empty slots may sit between used ones) */
function parseObjects(section) {
  const r = new Reader(section)
  const objects = []
  for (let i = 0; i < OBJECT_ENTRY_COUNT; i++) {
    objects.push({
      objectId: r.u16le(),
      x: r.i16le(),
      y: r.i16le(),
      extendHorizontal: r.u16le(), // repeat count across, or cannon chain-extension count
      extendVertical: r.u16le(), // repeat count down, or swing chain-element count
    })
  }
  return objects
}

function decodeName(bytes) {
  let end = bytes.indexOf(0)
  if (end === -1) end = bytes.length
  let s = ''
  for (let i = 0; i < end; i++) s += String.fromCharCode(bytes[i])
  return s.trimEnd()
}

/** the 24 name bytes: `nameBytes` when it still decodes to `name`, else the name padded with spaces (as shipped) */
function encodeName(name, nameBytes) {
  if (nameBytes?.length === NAME_SIZE && decodeName(nameBytes) === name) return nameBytes
  const out = new Uint8Array(NAME_SIZE).fill(0x20)
  const n = String(name).slice(0, NAME_SIZE)
  for (let i = 0; i < n.length; i++) out[i] = n.charCodeAt(i) & 0xff
  return out
}

/**
 * The inverse of parseLevel: a plain (uncompressed) FORM/L2LV file of LEVEL_FILE_SIZE bytes,
 * which the game loads as is (LOAD.RKO OpenFile only decompresses files starting with "GSCM").
 * Missing fields get the shipped defaults (empty skills, empty object slots, zero cells).
 */
export function serializeLevel(level) {
  const out = new Uint8Array(LEVEL_FILE_SIZE)
  const v = new DataView(out.buffer)
  const tag = (o, t) => { for (let i = 0; i < 4; i++) out[o + i] = t.charCodeAt(i) }
  tag(0, 'FORM'); v.setUint32(4, LEVEL_FILE_SIZE - 8, false); tag(8, 'L2LV')
  const unk = level.unknown ?? {}

  // L2LH
  let o = 12
  tag(o, 'L2LH'); v.setUint32(o + 4, 74, false)
  let p = o + 8
  out.set(encodeName(level.name ?? '', level.nameBytes), p)
  const skills = level.skills ?? []
  for (let i = 0; i < SKILL_COUNT; i++) {
    v.setUint16(p + 0x18 + i * 2, skills[i]?.skillId ?? 0, true)
    out[p + 0x28 + i] = skills[i]?.amount ?? 0
  }
  out[p + 0x30] = level.timeMinutes ?? 0
  out[p + 0x31] = unk.u45 ?? 0
  out[p + 0x32] = level.timeSeconds ?? 0
  out[p + 0x33] = unk.u47 ?? 0
  const words = [level.styleHint ?? level.style ?? 0, level.xScreenStart, level.yScreenStart, level.xScreenCutoff, level.yScreenCutoff,
    level.xScreenExtension, level.yScreenExtension, level.killableForGold]
  words.forEach((w, i) => v.setUint16(p + 0x34 + i * 2, (w ?? 0) & 0xffff, true))
  v.setInt16(p + 0x44, level.releaseRate ?? 0, true)
  if (unk.lhTail) out.set(unk.lhTail.subarray(0, 4), p + 0x46)

  // L2MH
  o = p + 74
  tag(o, 'L2MH'); v.setUint32(o + 4, 6, false)
  p = o + 8
  v.setUint16(p, level.style ?? 0, true)
  v.setUint16(p + 2, level.tileArrangementCode ?? 0, true)
  if (unk.mhTail) out.set(unk.mhTail.subarray(0, 2), p + 4)

  // L2MP
  o = p + 6
  tag(o, 'L2MP'); v.setUint32(o + 4, TERRAIN_ENTRY_COUNT * 4, false)
  p = o + 8
  const terrain = level.terrain ?? []
  for (let i = 0; i < TERRAIN_ENTRY_COUNT; i++) {
    const c = terrain[i]
    if (!c) continue
    v.setUint16(p + i * 4, cellFlags(c), false)
    v.setUint16(p + i * 4 + 2, cellWord1(c), false)
  }

  // L2BO
  o = p + TERRAIN_ENTRY_COUNT * 4
  tag(o, 'L2BO'); v.setUint32(o + 4, OBJECT_ENTRY_COUNT * 10, false)
  p = o + 8
  const objects = level.objects ?? []
  for (let i = 0; i < OBJECT_ENTRY_COUNT; i++) {
    const b = p + i * 10
    const ob = objects[i]
    if (!ob) { v.setUint16(b, EMPTY_OBJECT, true); continue }
    v.setUint16(b, ob.objectId & 0xffff, true)
    v.setInt16(b + 2, ob.x ?? 0, true)
    v.setInt16(b + 4, ob.y ?? 0, true)
    v.setUint16(b + 6, ob.extendHorizontal ?? 0, true)
    v.setUint16(b + 8, ob.extendVertical ?? 0, true)
  }
  return out
}

/** a cell's flag word: `flags` with `background` / `steel` applied (editors may set just those) */
export function cellFlags(c) {
  let f = c.flags ?? 0
  if (c.background !== undefined) f = c.background ? f | CELL.BACKGROUND : f & ~CELL.BACKGROUND
  if (c.steel !== undefined) f = c.steel ? f | CELL.STEEL : f & ~CELL.STEEL
  return f & 0xffff
}

/** a cell's tile word: `word1`'s high bits with `tile` in the low 10 */
export function cellWord1(c) {
  const tile = c.tile ?? c.pieceId ?? 0
  return (((c.word1 ?? 0) & ~CELL.TILE_MASK) | (tile & CELL.TILE_MASK)) & 0xffff
}
