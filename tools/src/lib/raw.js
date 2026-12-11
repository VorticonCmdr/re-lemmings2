import { Reader } from './reader.js'
import { gscmDecompress } from './gscm.js'
import { planarToLinear } from './planar.js'
import { decodeSpriteAutoSize } from './l2ss.js'

/**
 * Readers for the handful of files with no FORM wrapper at all:
 * POINTER.DAT (plain planar), and the "Raw Format" used by ICONS.DAT and
 * the tail of PANEL.DAT (an RLE pointer-table, structurally the same
 * command stream as L2SS but with no per-frame width/height stored - see
 * docs/lemmings_2_sprite_file_format_l2ss.txt "Raw Format").
 */

/**
 * POINTER.DAT: 18 independent 16x16 planar blocks, no FORM wrapper, no
 * per-block header at all (same shape as FONT.DAT's glyphs - confirmed by
 * the decompressed size being exactly 18*16*16 with no remainder).
 * Palette: FRONTEND/GFXIFFS/PRACTICE.IFF, id 1, index diff 0x80 (see
 * palette.js's EXTERNAL_PALETTES table).
 */
export function parsePointer(rawBytes) {
  const bytes = gscmDecompress(rawBytes)
  const W = 16
  const H = 16
  const COUNT = 18
  const frameSize = W * H
  if (bytes.length !== COUNT * frameSize) {
    throw new Error(`parsePointer: expected ${COUNT * frameSize} bytes, got ${bytes.length}`)
  }
  const frames = []
  for (let i = 0; i < COUNT; i++) {
    const planar = bytes.subarray(i * frameSize, (i + 1) * frameSize)
    frames.push({ width: W, height: H, pixels: planarToLinear(planar, W, H) })
  }
  return frames
}

/**
 * PANEL.DAT: a plain planar-bitmap region (offsets and sizes below, from
 * docs/lemmings_2_bitmap_file_format_l2bitmap.txt's PAL_DIFF=0x80 comment
 * in lemmings_2_sprite_file_format_l2ss.cpp - verified the four sizes'
 * total, 5520 bytes, lands exactly on 0x1590, where the doc says the RLE
 * portion begins), followed by an RLE pointer table matching ICONS.DAT's
 * "Raw Format".
 *
 * Palette: FRONTEND/GFXIFFS/PRACTICE.IFF, id 1, index diff 0x80.
 */
export function parsePanel(rawBytes) {
  const bytes = gscmDecompress(rawBytes)

  let offset = 0
  const readBitmap = (w, h) => {
    const planar = bytes.subarray(offset, offset + w * h)
    offset += w * h
    return { width: w, height: h, pixels: planarToLinear(planar, w, h) }
  }

  const large = readBitmap(32, 30)
  const medium = readBitmap(32, 20)
  const small = []
  for (let i = 0; i < 59; i++) small.push(readBitmap(8, 8))
  const wide = readBitmap(16, 9)

  if (offset !== 0x1590) throw new Error(`parsePanel: expected planar region to end at 0x1590, ended at 0x${offset.toString(16)}`)

  const rleFrames = parseRawFrameList(bytes, offset, 0x1a)

  return { large, medium, small, wide, rleFrames }
}

/**
 * ICONS.DAT: entirely the RLE pointer-table "Raw Format", 0x36 (54)
 * frames starting at offset 0. Sizes are not documented anywhere
 * available, so frames are decoded with decodeSpriteAutoSize, which
 * infers each one's bounding box from its own pixel data.
 */
export function parseIcons(rawBytes) {
  const bytes = gscmDecompress(rawBytes)
  return parseRawFrameList(bytes, 0, 0x36)
}

/**
 * docs/lemmings_2_sprite_file_format_l2ss.txt "Raw Format": `count`
 * pointers (u16le, relative to `base`), each pointing to a frame with a
 * 4-byte header (xSize/ySize - present in the file but not meaningful
 * without external size documentation, hence ignored here in favor of
 * decodeSpriteAutoSize) followed by 4 layer offsets (u16le, relative to
 * `base`).
 *
 * Note the doc's prose describes a leading "number of entries" field,
 * which does not match real files - the pointer table starts immediately
 * at `base` with no count field, and `count` must be supplied externally
 * (verified against ICONS.DAT: its first stored pointer equals exactly
 * `2 * 0x36`, i.e. the byte length of a 0x36-entry pointer table with no
 * leading count).
 */
function parseRawFrameList(bytes, base, count) {
  const table = new Reader(bytes, base)
  const pointers = []
  for (let i = 0; i < count; i++) pointers.push(table.u16le())

  return pointers.map((framePointer) => {
    const fr = new Reader(bytes, base + framePointer)
    fr.u16le() // xSize - stored but not used; see decodeSpriteAutoSize note above
    fr.u16le() // ySize
    const layerOffsets = [fr.u16le(), fr.u16le(), fr.u16le(), fr.u16le()].map((o) => base + o)
    return decodeSpriteAutoSize(bytes, layerOffsets)
  })
}
