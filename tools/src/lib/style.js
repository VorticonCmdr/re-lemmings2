import { Reader } from './reader.js'
import { gscmDecompress } from './gscm.js'
import { parseForm } from './iff.js'
import { planarToLinear } from './planar.js'
import { readL2CLPalette } from './palette.js'
import { parseL2SSEntries, resolveLayerOffsets, decodeSprite } from './l2ss.js'

const TILE_W = 16
const TILE_H = 8

/**
 * Parses a full style/graphics file (STYLES/*.DAT), type "L2VG", 12
 * sections. See docs/lemmings_2_style_file_format_l2gfx.txt and
 * docs/Lemmings 2 File Formats.html.
 *
 * Every pointer/offset field in this format is stored in one of a handful
 * of "not counted" conventions relative to some array's start. Two are
 * documented correctly (L2SS's, and L2BA -> L2BF's "cumulative payload
 * size" scheme); the rest were reverse-engineered here by testing
 * hypotheses against every real style file until byte offsets landed
 * exactly on real entry boundaries with zero mismatches - see the comment
 * on each `index*` function below for what was verified and how.
 *
 * @param {Uint8Array} rawBytes file contents, possibly GSCM-compressed
 */
export function parseStyle(rawBytes) {
  const bytes = gscmDecompress(rawBytes)
  const form = parseForm(bytes)
  if (form.type !== 'L2VG') throw new Error(`parseStyle: expected type L2VG, got ${form.type}`)
  const s = form.sections

  const palette = readL2CLPalette(s.get('L2CL'))
  const tiles = parseTiles(s.get('L2BL'))
  const presets = parsePresets(s.get('L2BE'))
  const objects = parseObjects(s.get('L2OB'))
  const previewSprites = parsePreviewSprites(s.get('L2BS'))

  const specialSprites = parseSpecialSprites(s.get('L2SS'))
  const specialSpriteIndex = indexL2SSCumulative(s.get('L2SS'))
  const specialFrames = parseSpecialFrames(s.get('L2SF'))
  const specialFrameIndex = indexFixedSizeEntries(specialFrames.length, 6)
  const specialAnimations = indexL2SAEntries(s.get('L2SA'))
  const specialAnimationPointers = parsePointerList(s.get('L2SI'))

  const animationFrames = indexL2BFEntries(s.get('L2BF'))
  const animations = indexL2BAEntries(s.get('L2BA'))
  const animationPointers = parsePointerList(s.get('L2BI'))

  // Resolve every stored offset to a plain array index up front, so
  // consumers of the returned object never see raw file offsets.
  const resolvedAnimations = animations.entries.map((a) => ({
    tilesWide: a.tilesWide,
    tilesHigh: a.tilesHigh,
    frames: a.frameOffsets.map((o) => animationFrames.entries[lookup(animationFrames.cumulativeToIndex, o, 'L2BA frame -> L2BF')]),
  }))
  const resolvedAnimationPointers = animationPointers.map((o) => lookup(animations.startToIndex, o + 2, 'L2BI -> L2BA'))

  const resolvedSpecialAnimations = specialAnimations.entries.map((a) => ({
    frames: a.frameOffsets.map((o) => specialFrames[lookup(specialFrameIndex, o + 2, 'L2SA frame -> L2SF')]),
  }))
  const resolvedSpecialAnimationPointers = specialAnimationPointers.map((o) => lookup(specialAnimations.startToIndex, o + 2, 'L2SI -> L2SA'))

  return {
    palette,
    tiles,
    presets,
    objects,
    previewSprites,
    specialSprites,
    animations: resolvedAnimations,
    animationPointers: resolvedAnimationPointers,
    specialAnimations: resolvedSpecialAnimations,
    specialAnimationPointers: resolvedSpecialAnimationPointers,

    /**
     * Resolve an L2OB subentry's graphicsId to a decoded animation.
     * docs/lemmings_2_style_file_format_l2gfx.txt, subentry byte 0x0b:
     * graphics ID indexes L2BI (tile-built animation), unless bit5 is set
     * and bit7 is not, in which case it indexes L2SI (special-sprite
     * animation) instead.
     */
    resolveObjectGraphics(subentry) {
      const usesSpecialSprites = (subentry.bitfield3 & 0x20) !== 0 && (subentry.bitfield3 & 0x80) === 0
      if (usesSpecialSprites) {
        const anim = resolvedSpecialAnimations[resolvedSpecialAnimationPointers[subentry.graphicsId]]
        return {
          kind: 'special',
          frames: anim.frames.map((f) => ({
            xOffset: f.xOffset,
            yOffset: f.yOffset,
            sprite: specialSprites[lookup(specialSpriteIndex, f.ssCumulativeOffset, 'L2SF -> L2SS')],
          })),
        }
      }
      const anim = resolvedAnimations[resolvedAnimationPointers[subentry.graphicsId]]
      return {
        kind: 'tile',
        tilesWide: anim.tilesWide,
        tilesHigh: anim.tilesHigh,
        frames: anim.frames.map((f) => f.tileIds.map((id) => tiles[id])),
      }
    },
  }
}

function lookup(map, key, label) {
  const v = map.get(key)
  if (v === undefined) throw new Error(`style.js: unresolved ${label} offset ${key}`)
  return v
}

/** L2BL: N tiles of 128 planar bytes each (16x8 px). Palette index 0 is "air" / transparent. */
function parseTiles(section) {
  const r = new Reader(section)
  const count = r.u16le()
  const tiles = []
  for (let i = 0; i < count; i++) {
    const planar = r.bytesSlice(TILE_W * TILE_H)
    tiles.push({ width: TILE_W, height: TILE_H, pixels: planarToLinear(planar, TILE_W, TILE_H) })
  }
  return tiles
}

/** L2BE: editor-facing named rectangular tile groups; not used by the game engine at runtime. */
function parsePresets(section) {
  const r = new Reader(section)
  const count = r.u16le()
  const presets = []
  for (let i = 0; i < count; i++) {
    const start = r.tell()
    const unknown1 = r.u8()
    const unknown2 = r.u8()
    const width = r.u8()
    const height = r.u8()
    const dataSize = r.u16le() // total size of this preset including its own 6-byte header
    const tileIds = []
    for (let i2 = 0; i2 < width * height; i2++) tileIds.push(r.u16le())
    presets.push({ unknown1, unknown2, width, height, tileIds })
    r.seek(start + dataSize)
  }
  return presets
}

/**
 * L2OB: object metadata. Field semantics per
 * docs/lemmings_2_style_file_format_l2gfx.txt "object information" and
 * Appendices B/D - several bitfields there are marked uncertain by the
 * original author (ccexplore); exposed here verbatim, uninterpreted,
 * rather than guessed at.
 */
function parseObjects(section) {
  const r = new Reader(section)
  const count = r.u16le()
  const objects = []
  for (let i = 0; i < count; i++) {
    const subentryCount = r.u16le()
    const type = r.u16le()
    const typeSpecific = r.bytesSlice(14) // 0x04-0x11
    const soundEffectId = r.u16le()
    const subentries = []
    for (let j = 0; j < subentryCount; j++) {
      subentries.push({
        interactionType: r.u8(),
        bitfield1: r.u8(),
        x: r.i16le(),
        y: r.i16le(),
        unused: r.u8(),
        triggerBitfield: r.u16le(),
        solidity: r.u8(),
        graphicsId: r.u8(),
        bitfield3: r.u8(),
      })
    }
    objects.push({ type, soundEffectId, typeSpecific, subentries })
  }
  return objects
}

/** L2BS: 2x1px preview sprites, direct palette indexes (no RLE). */
function parsePreviewSprites(section) {
  const r = new Reader(section)
  const count = r.u16le()
  const sprites = []
  for (let i = 0; i < count; i++) sprites.push([r.u8(), r.u8()])
  return sprites
}

/** L2SS: special-object sprites (cannons, dragon, catapult, ...), decoded eagerly. */
function parseSpecialSprites(section) {
  const { entries } = parseL2SSEntries(section)
  return entries.map((entry, i) => {
    const offsets = resolveLayerOffsets(entry, i, 'array')
    const pixels = decodeSprite(section, offsets, entry.width, entry.height)
    return { width: entry.width, height: entry.height, pixels }
  })
}

/**
 * L2SS entries are read a second time here (cheap - just headers, no pixel
 * decode) to build the cumulative-dataSize -> sprite-index map that L2SF's
 * third field resolves against. This mirrors geoo's `l2ssOffsets` map in
 * lemmings_2_sprite_file_format_l2ss.cpp's `drawStuff`, and was verified
 * against every style file: L2SF's stored offset always equals the sum of
 * `dataSize` for every L2SS entry before the sprite it refers to.
 */
function indexL2SSCumulative(section) {
  const { entries } = parseL2SSEntries(section)
  const map = new Map()
  let cumulative = 0
  entries.forEach((e, i) => {
    map.set(cumulative, i)
    cumulative += e.dataSize
  })
  return map
}

/** L2SF: per-frame pixel placement offset, plus a pointer resolved (by the caller) into L2SS. */
function parseSpecialFrames(section) {
  const r = new Reader(section)
  const count = r.u16le()
  const frames = []
  for (let i = 0; i < count; i++) {
    frames.push({ xOffset: r.i16le(), yOffset: r.i16le(), ssCumulativeOffset: r.u16le() })
  }
  return frames
}

/** L2SF entries are fixed 6 bytes each, starting at section offset 2 - a byte offset maps to an index by simple arithmetic. */
function indexFixedSizeEntries(count, entrySize) {
  const map = new Map()
  for (let i = 0; i < count; i++) map.set(2 + i * entrySize, i)
  return map
}

/**
 * L2SA: "special animations" - each a list of frame offsets into L2SF.
 * The docs' generic "twice the entryID" correction does not match real
 * data for this pointer kind; a flat `+2` does (verified against every
 * style file - see the `+2` applied where these frameOffsets are resolved
 * in parseStyle).
 */
function indexL2SAEntries(section) {
  const r = new Reader(section)
  const count = r.u16le()
  const entries = []
  const startToIndex = new Map()
  for (let i = 0; i < count; i++) {
    startToIndex.set(r.tell(), i)
    const frameCount = r.u16le()
    const frameOffsets = []
    for (let j = 0; j < frameCount; j++) frameOffsets.push(r.u16le())
    entries.push({ frameOffsets })
  }
  return { entries, startToIndex }
}

/**
 * L2BA: "animations" (object components built from tiles) - each a
 * tile-grid width/height (verified against real data: these are tile
 * counts, not pixels - e.g. a 2x1-tile animation's frames each list
 * exactly 2 L2BL sprite IDs) plus a list of frame offsets into L2BF.
 * Resolving an L2BI pointer to one of these entries uses a flat `+2`
 * (like L2SA, not the cumulative scheme its own frameOffsets use below -
 * verified against every style file).
 */
function indexL2BAEntries(section) {
  const r = new Reader(section)
  const count = r.u16le()
  const entries = []
  const startToIndex = new Map()
  for (let i = 0; i < count; i++) {
    startToIndex.set(r.tell(), i)
    const frameCount = r.u16le()
    const tilesWide = r.u16le()
    const tilesHigh = r.u16le()
    const frameOffsets = []
    for (let j = 0; j < frameCount; j++) frameOffsets.push(r.u16le())
    entries.push({ tilesWide, tilesHigh, frameOffsets })
  }
  return { entries, startToIndex }
}

/**
 * L2BF: animation frames, each a list of L2BL tile indexes. Entries are
 * size-prefixed and variable-length; L2BA's frameOffsets reference them by
 * *cumulative payload byte count of preceding entries* (i.e. as if none of
 * L2BF's own 2-byte size-prefixes existed) rather than by direct byte
 * offset - the one pointer convention in this file that IS documented
 * correctly (docs/Lemmings 2 File Formats.html, "Style Sprites - L2SS"
 * describes the same "not counted" idea; verified here against every
 * style file with zero mismatches).
 */
function indexL2BFEntries(section) {
  const r = new Reader(section)
  const count = r.u16le()
  const entries = []
  const cumulativeToIndex = new Map()
  let cumulative = 0
  for (let i = 0; i < count; i++) {
    cumulativeToIndex.set(cumulative, entries.length)
    const payloadSize = r.u16le()
    const tileIds = []
    for (let j = 0; j < payloadSize / 2; j++) tileIds.push(r.u16le())
    entries.push({ tileIds })
    cumulative += payloadSize
  }
  return { entries, cumulativeToIndex }
}

/** L2BI/L2SI: N raw u16le pointers, one per animation. */
function parsePointerList(section) {
  const r = new Reader(section)
  const count = r.u16le()
  const offsets = []
  for (let i = 0; i < count; i++) offsets.push(r.u16le())
  return offsets
}
