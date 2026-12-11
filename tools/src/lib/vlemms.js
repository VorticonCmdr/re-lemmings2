import { Reader } from './reader.js'
import { gscmDecompress } from './gscm.js'
import { parseForm } from './iff.js'
import { decodeLayer } from './l2ss.js'

/**
 * Parses VLEMMS.DAT (lemming animations), type "L2VL" (docs say "L2VG" -
 * verified wrong against the real file). ~122 "LM??" sections (hex-numbered
 * tags, one per lemming animation), each a small self-contained pointer
 * table of frames.
 *
 * Palette is not stored in this file - it depends on the currently
 * selected tribe (see palette.js's TRIBE_DEPENDENT_PALETTE_FILES); pass
 * the chosen style's L2CL palette in separately when rendering.
 *
 * @param {Uint8Array} rawBytes file contents, possibly GSCM-compressed
 */
export function parseVlemms(rawBytes) {
  const bytes = gscmDecompress(rawBytes)
  const form = parseForm(bytes)
  if (form.type !== 'L2VL') throw new Error(`parseVlemms: expected type L2VL, got ${form.type}`)
  return form.order.map((tag) => ({ tag, frames: parseAnimationSection(form.sections.get(tag)) }))
}

/**
 * Per docs/lemmings_2_sprite_file_format_l2ss.txt "VLEMMS Format" and
 * lemmings_2_sprite_file_format_l2ss.cpp's `drawVlemms`/`drawFrame(VLEMMS)`.
 * Unlike the style-file L2SS pointer scheme, every offset here (the frame
 * pointer table, and each frame's 4 layer pointers) is a plain byte offset
 * relative to the start of this function's `sectionData` - i.e. relative
 * to right after the section's own 8-byte tag+size header, which is
 * exactly what parseForm already slices out. No index-dependent
 * correction is needed.
 *
 * @param {Uint8Array} sectionData one LM?? section's data (post tag+size)
 */
function parseAnimationSection(sectionData) {
  const r = new Reader(sectionData)
  const count = r.u16le()
  const framePointers = []
  for (let i = 0; i < count; i++) framePointers.push(r.u16le())

  return framePointers.map((offset) => {
    const fr = new Reader(sectionData, offset)
    const xOffset = fr.i16le()
    const yOffset = fr.i16le()
    fr.u16le() // "frame pointer pointing to this frame + 6" - self-referential, unused here
    const width = fr.u16le()
    const height = fr.u16le()
    const layerPointers = [fr.u16le(), fr.u16le(), fr.u16le(), fr.u16le()]

    const pixels = new Uint8Array(width * height)
    for (let layer = 0; layer < 4; layer++) {
      decodeLayer(sectionData, layerPointers[layer], layer, width, pixels)
    }
    return { xOffset, yOffset, width, height, pixels }
  })
}
