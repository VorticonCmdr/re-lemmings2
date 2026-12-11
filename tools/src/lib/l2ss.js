import { Reader } from './reader.js'

/**
 * L2SS sprite RLE codec, per docs/Lemmings 2 File Formats.html
 * ("Style Sprites - L2SS"). Used for the handful of objects not built from
 * 16x8 terrain tiles (cannons, the Medieval dragon/catapult), for every
 * IFF frontend/intro graphic, and (with a different container) for
 * VLEMMS.DAT and the raw icon/panel/font/pointer bitmaps.
 *
 * Pixel data is split into 4 "layers": layer N holds the pixels at
 * x-positions 4n+N. Each layer is a stream of command bytes; each byte
 * splits into two 4-bit nibbles (high processed first), each nibble a
 * `mode:1|count:3` field. mode 0 = Copy `count` bytes from the stream as
 * pixel values, advancing X by `count`. mode 1 = Skip `count` pixels
 * (advance X, write nothing). After a byte's two nibbles are processed, if
 * that byte's low nibble was 0, X resets to 0 and Y increments ("newline").
 * A layer ends when, at the start of a command byte with X already 0, the
 * high nibble is 0xF (the whole-byte 0xFF end marker is the common case).
 */

/**
 * Decode a single pixel layer, writing into `out` (row-major, `width`
 * wide). Pixel value 0 means "not drawn" (transparent) and is simply never
 * written, since layers only encode non-transparent runs.
 *
 * @param {Uint8Array} bytes
 * @param {number} offset absolute offset of the layer's first command byte
 * @param {number} layerIndex 0-3
 * @param {number} width sprite width in pixels
 * @param {Uint8Array} out row-major width*height buffer to draw into
 * @returns {number} offset of the first byte after this layer's 0xFF terminator
 */
export function decodeLayer(bytes, offset, layerIndex, width, out) {
  let x = 0
  let y = 0
  let p = offset

  for (;;) {
    if (p >= bytes.length) throw new Error('decodeLayer: ran off end of buffer without a terminator')
    const high = bytes[p] >> 4
    if (x === 0 && high === 0xf) {
      p++
      break
    }
    const byte = bytes[p++]
    const low = byte & 0x0f

    for (const nibble of [high, low]) {
      const mode = nibble >> 3 // 0 = copy, 1 = skip
      const count = nibble & 0x7
      if (mode === 0) {
        for (let i = 0; i < count; i++) {
          const value = bytes[p++]
          const fx = x * 4 + layerIndex
          out[y * width + fx] = value
          x++
        }
      } else {
        x += count
      }
    }

    if (low === 0) {
      x = 0
      y++
    }
  }

  return p
}

/**
 * Decode a full sprite (all 4 layers) into a row-major width*height
 * palette-index buffer. Unset pixels are 0.
 *
 * @param {Uint8Array} bytes section bytes (or any buffer containing all 4 layers)
 * @param {number[]} layerOffsets 4 absolute offsets, one per layer
 * @param {number} width
 * @param {number} height
 * @returns {Uint8Array}
 */
export function decodeSprite(bytes, layerOffsets, width, height) {
  const out = new Uint8Array(width * height)
  for (let layer = 0; layer < 4; layer++) {
    decodeLayer(bytes, layerOffsets[layer], layer, width, out)
  }
  return out
}

/**
 * Same command stream as decodeLayer, but collects (x, y, value) triples
 * instead of writing into a pre-sized buffer. Used where a sprite's pixel
 * dimensions aren't stored anywhere and aren't documented externally
 * either (ICONS.DAT and the RLE tail of PANEL.DAT - see raw.js) - the
 * bounding box can only be recovered by decoding first and measuring.
 *
 * @returns {{pixels: {x: number, y: number, value: number}[], next: number}}
 */
export function decodeLayerSparse(bytes, offset, layerIndex) {
  let x = 0
  let y = 0
  let p = offset
  const pixels = []

  for (;;) {
    if (p >= bytes.length) throw new Error('decodeLayerSparse: ran off end of buffer without a terminator')
    const high = bytes[p] >> 4
    if (x === 0 && high === 0xf) {
      p++
      break
    }
    const byte = bytes[p++]
    const low = byte & 0x0f

    for (const nibble of [high, low]) {
      const mode = nibble >> 3
      const count = nibble & 0x7
      if (mode === 0) {
        for (let i = 0; i < count; i++) {
          const value = bytes[p++]
          pixels.push({ x: x * 4 + layerIndex, y, value })
          x++
        }
      } else {
        x += count
      }
    }

    if (low === 0) {
      x = 0
      y++
    }
  }

  return { pixels, next: p }
}

/**
 * Decodes all 4 layers of a sprite whose width/height are not stored,
 * inferring the bounding box from the decoded pixels themselves.
 * @returns {{width: number, height: number, pixels: Uint8Array}}
 */
export function decodeSpriteAutoSize(bytes, layerOffsets) {
  const allPixels = []
  let maxX = -1
  let maxY = -1
  for (let layer = 0; layer < 4; layer++) {
    const { pixels } = decodeLayerSparse(bytes, layerOffsets[layer], layer)
    for (const px of pixels) {
      if (px.x > maxX) maxX = px.x
      if (px.y > maxY) maxY = px.y
    }
    allPixels.push(...pixels)
  }
  const width = maxX + 1
  const height = maxY + 1
  const out = new Uint8Array(Math.max(width, 0) * Math.max(height, 0))
  for (const { x, y, value } of allPixels) out[y * width + x] = value
  return { width, height, pixels: out }
}

/**
 * Parses the sequential list of Sprite headers in an L2SS section (style
 * files) or equivalent L2SS section (IFF files) - NOT the section's leading
 * count field, which the caller strips first.
 *
 * @param {Uint8Array} sectionBytes section data, starting at the u16le count field
 * @returns {{count: number, entries: {entryOffset: number, dataSize: number, width: number, height: number, pointers: number[]}[]}}
 */
export function parseL2SSEntries(sectionBytes) {
  const r = new Reader(sectionBytes)
  const count = r.u16le()
  const entries = []
  for (let i = 0; i < count; i++) {
    const entryOffset = r.tell() // offset from the byte right after `count`, i.e. from the "Sprites array" start
    const dataSize = r.u16le()
    const width = r.u16le()
    const height = r.u16le()
    const pointers = [r.u16le(), r.u16le(), r.u16le(), r.u16le()]
    entries.push({ entryOffset, dataSize, width, height, pointers })
    r.seek(entryOffset + 2 + dataSize) // advance past this entry's ImageData to the next
  }
  return { count, entries }
}

/**
 * Resolves an L2SS entry's 4 layer pointers to absolute offsets within
 * `sectionBytes` (the section's data, starting at the count field).
 *
 * Two conventions exist (docs/lemmings_2_sprite_file_format_l2ss.txt):
 *  - 'array' (style files' standalone L2SS section): pointers are relative
 *    to the start of the Sprites array (i.e. section offset 2), and must be
 *    bumped by 2*(spriteIndex+1) to account for the DataSize fields of all
 *    preceding entries not being counted in the stored offset.
 *  - 'self' (IFF files, "DIFF_IFF"): pointers are relative to this entry's
 *    own start, bumped by just 2 (this entry's own DataSize field).
 *
 * @param {{entryOffset: number, pointers: number[]}} entry
 * @param {number} spriteIndex 0-based index of this entry in the section
 * @param {'array'|'self'} convention
 */
export function resolveLayerOffsets(entry, spriteIndex, convention) {
  const sectionDataStart = 2 // past the count field
  if (convention === 'array') {
    return entry.pointers.map((p) => sectionDataStart + p + 2 * (spriteIndex + 1))
  }
  if (convention === 'self') {
    return entry.pointers.map((p) => entry.entryOffset + p + 2)
  }
  throw new Error(`resolveLayerOffsets: unknown convention ${convention}`)
}
