import { Reader } from './reader.js'
import { gscmDecompress } from './gscm.js'
import { parseForm } from './iff.js'

const TILES_PER_LINE_BY_CODE = [80, 64, 50, 40, 32, 24, 20]
const TERRAIN_ENTRY_COUNT = 1971
const OBJECT_ENTRY_COUNT = 64
const SKILL_COUNT = 8

/**
 * Parses a level file (LEVELS/LEVEL*.DAT), type "L2LV", 4 fixed-layout
 * sections. See docs/lemmings_2_level_file_format.txt.
 *
 * @param {Uint8Array} rawBytes file contents, possibly GSCM-compressed
 */
export function parseLevel(rawBytes) {
  const bytes = gscmDecompress(rawBytes)
  const form = parseForm(bytes)
  if (form.type !== 'L2LV') throw new Error(`parseLevel: expected type L2LV, got ${form.type}`)
  const s = form.sections

  const header = parseHeader(s.get('L2LH'))
  const mapHeader = parseMapHeader(s.get('L2MH'))
  const terrain = parseTerrain(s.get('L2MP'))
  const objects = parseObjects(s.get('L2BO'))

  return { ...header, ...mapHeader, terrain, objects }
}

/**
 * L2LH: level name, skill allotments, timer, screen positioning. Offsets
 * below are section-relative (i.e. relative to the byte right after
 * L2LH's own 8-byte tag+size header) - the doc states them as absolute
 * file offsets, which line up exactly since L2LH is the file's first
 * section; this function subtracts that fixed base itself.
 */
function parseHeader(section) {
  const r = new Reader(section)
  const name = readCString(r, 24)

  const skillIds = []
  for (let i = 0; i < SKILL_COUNT; i++) skillIds.push(r.u16le())
  const skillAmounts = []
  for (let i = 0; i < SKILL_COUNT; i++) skillAmounts.push(r.u8())
  const skills = skillIds.map((skillId, i) => ({ skillId, amount: skillAmounts[i] }))

  const timeMinutes = r.u8()
  r.u8() // unknown
  const timeSeconds = r.u8()
  r.u8() // unknown

  const styleHint = r.u16le() // documented as "has no effect (?)" - the real style is L2MH's
  const xScreenStart = r.u16le()
  const yScreenStart = r.u16le()
  const xScreenCutoff = r.u16le()
  const yScreenCutoff = r.u16le()
  const xScreenExtension = r.u16le()
  const yScreenExtension = r.u16le()
  const killableForGold = r.u16le()
  const releaseRate = r.i16le()

  return {
    name,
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
  }
}

/**
 * L2MH: the style that actually applies, and the map's tile-grid width.
 *
 * `tilesPerLine` (the documented value) is the *visible* playfield width.
 * The L2MP terrain array's actual row stride is 2 wider than that -
 * confirmed empirically against every one of the 124 level files (a
 * spatial-adjacency measure peaks sharply at tilesPerLine+2 and nowhere
 * else) and visually against a real screenshot of LEVEL000 ("Do You
 * Remember?"): reshaping its terrain at stride 80 scatters recognizable
 * architecture (columns, ladders, an archway) into disconnected
 * fragments, while stride 82 reassembles it correctly. This matches
 * Appendix C's "+1 unused column each left and right to the actual
 * field" - that padding column is apparently part of the stored row
 * width, not outside it. `terrainStride` is what 2D reconstruction of
 * `terrain` should use; `tilesPerLine` is kept for anything that
 * genuinely wants the documented visible-width value (e.g. matching it
 * against xScreenCutoff/xScreenExtension).
 */
function parseMapHeader(section) {
  const r = new Reader(section)
  const style = r.u16le()
  const tileArrangementCode = r.u16le()
  const tilesPerLine = TILES_PER_LINE_BY_CODE[tileArrangementCode]
  if (tilesPerLine === undefined) throw new Error(`parseMapHeader: unknown tile arrangement code ${tileArrangementCode}`)
  return { style, tileArrangementCode, tilesPerLine, terrainStride: tilesPerLine + 2 }
}

/**
 * L2MP: 1971 fixed terrain-tile slots (padded grid - see
 * docs/lemmings_2_level_file_format.txt Appendix C for the border/padding
 * layout). Each entry's terrain-piece ID is big-endian, unlike every other
 * integer field in this format - verified against real data: interpreting
 * it little-endian produces tile indexes far larger than any style's tile
 * count, while big-endian values land well within range.
 *
 * Padding slots (outside the level's actual tilesPerLine x height grid -
 * see Appendix C) hold leftover, never-written data. In every real level
 * file checked, such a slot's `rawModifier` is neither 0x0000 nor 0x4000;
 * that's the reliable signal a slot isn't real terrain, since the padded
 * grid's exact dimensions aren't otherwise recoverable from the file.
 */
function parseTerrain(section) {
  const r = new Reader(section)
  const entries = []
  for (let i = 0; i < TERRAIN_ENTRY_COUNT; i++) {
    const rawModifier = r.u16le() // 0x4000 = background, 0x0000 = foreground
    const pieceId = r.u16be()
    entries.push({ background: rawModifier === 0x4000, rawModifier, pieceId })
  }
  return entries
}

/** L2BO: up to 64 object placements. */
function parseObjects(section) {
  const r = new Reader(section)
  const objects = []
  for (let i = 0; i < OBJECT_ENTRY_COUNT; i++) {
    objects.push({
      objectId: r.u16le(),
      x: r.i16le(),
      y: r.i16le(),
      extendHorizontal: r.u16le(), // steel-block horizontal count, or cannon chain-extension count
      extendVertical: r.u16le(), // steel-block vertical count, or swing chain-element count
    })
  }
  return objects
}

function readCString(r, maxLen) {
  const bytes = r.bytesSlice(maxLen)
  let end = bytes.indexOf(0)
  if (end === -1) end = bytes.length
  let s = ''
  for (let i = 0; i < end; i++) s += String.fromCharCode(bytes[i])
  return s.trimEnd()
}
