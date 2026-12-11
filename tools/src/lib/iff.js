import { Reader } from './reader.js'

/**
 * Walks the "FORM" container shared by level, style and IFF sprite files
 * (docs/Lemmings 2 File Formats.html, "Data File").
 *
 * Layout:
 *   0x00 "FORM"            4 bytes
 *   0x04 file size - 8     u32 big-endian
 *   0x08 type tag          4 bytes, e.g. "L2LV", "L2VG"
 *   0x0c sections...
 *
 * Each section:
 *   0x00 tag                4 bytes
 *   0x04 section data size  u32 big-endian
 *   0x08 data                `size` bytes
 *
 * @param {Uint8Array} bytes decompressed file contents
 * @returns {{ type: string, order: string[], sections: Map<string, Uint8Array> }}
 */
export function parseForm(bytes) {
  const r = new Reader(bytes)
  const magic = r.ascii(4)
  if (magic !== 'FORM') {
    throw new Error(`parseForm: expected "FORM" magic, got ${JSON.stringify(magic)}`)
  }
  const declaredSize = r.u32be()
  const type = r.ascii(4)

  const sections = new Map()
  const order = []

  while (r.remaining >= 8) {
    const tag = r.ascii(4)
    const size = r.u32be()
    const data = r.bytesSlice(size)
    sections.set(tag, data)
    order.push(tag)
  }

  if (r.remaining !== 0) {
    throw new Error(`parseForm: ${r.remaining} trailing bytes after last section`)
  }
  if (declaredSize !== bytes.length - 8) {
    throw new Error(`parseForm: header declared size ${declaredSize}, file provides ${bytes.length - 8}`)
  }

  return { type, order, sections }
}

/**
 * Most sections open with a little-endian entry count immediately after
 * their own 8-byte tag+size header. Convenience for readers that follow
 * that convention (not all do - L2LH/L2MH/L2MP/L2BO in level files are
 * fixed-layout, not entry-counted).
 * @param {Uint8Array} sectionData
 */
export function sectionEntryCount(sectionData) {
  return new Reader(sectionData).u16le()
}
