/**
 * DOS MZ executable reader/writer, for `L2.EXE` (the module-loading kernel).
 *
 * Splits the file into header fields, the segment-relocation table, any header
 * bytes not covered by those (the gap before the relocation table and the padding
 * after it, up to the header's paragraph-aligned size), the load image, and any
 * bytes past the image (an overlay - `L2.EXE` has none). `serializeMz` is the
 * exact inverse: `serializeMz(parseMz(f))` reproduces `f` byte for byte
 * (tools/test/mz.test.js).
 *
 * All integers little-endian. Field names follow the conventional `e_*` names.
 *
 * @param {Uint8Array} bytes
 */
export function parseMz(bytes) {
  const w = (o) => bytes[o] | (bytes[o + 1] << 8)
  if (bytes[0] !== 0x4d || bytes[1] !== 0x5a) throw new Error('not an MZ executable')

  const header = {
    e_magic: w(0x00),
    e_cblp: w(0x02), // bytes used in the last 512-byte page (0 = whole page)
    e_cp: w(0x04), // 512-byte pages in the file, including the partial last one
    e_crlc: w(0x06), // relocation count
    e_cparhdr: w(0x08), // header size in 16-byte paragraphs
    e_minalloc: w(0x0a),
    e_maxalloc: w(0x0c),
    e_ss: w(0x0e),
    e_sp: w(0x10),
    e_csum: w(0x12),
    e_ip: w(0x14),
    e_cs: w(0x16),
    e_lfarlc: w(0x18), // file offset of the relocation table
    e_ovno: w(0x1a),
  }

  const headerSize = header.e_cparhdr * 16
  const fileSize = header.e_cblp === 0 ? header.e_cp * 512 : (header.e_cp - 1) * 512 + header.e_cblp
  if (fileSize > bytes.length) throw new Error(`MZ header claims ${fileSize} bytes, file has ${bytes.length}`)

  const relocs = []
  for (let i = 0; i < header.e_crlc; i++) {
    const o = header.e_lfarlc + i * 4
    relocs.push({ offset: w(o), segment: w(o + 2) })
  }
  const relocEnd = header.e_lfarlc + header.e_crlc * 4

  return {
    header,
    /** Bytes between the fixed 0x1C-byte header and the relocation table (often empty). */
    preRelocBytes: bytes.slice(0x1c, header.e_lfarlc),
    relocs,
    /** Bytes between the relocation table's end and the paragraph-aligned header end. */
    headerPadding: bytes.slice(relocEnd, headerSize),
    /** The load image: what DOS copies into memory at the load segment. */
    image: bytes.slice(headerSize, fileSize),
    /** Bytes past the end the header declares (overlay data); empty for L2.EXE. */
    overlay: bytes.slice(fileSize),
  }
}

/**
 * Inverse of `parseMz`. `e_crlc`, `e_cparhdr`, `e_cp` and `e_cblp` are recomputed
 * from the parts; every other header field is written as given.
 *
 * @returns {Uint8Array}
 */
export function serializeMz(mz) {
  const { header, preRelocBytes, relocs, headerPadding, image, overlay } = mz
  const relocTableOffset = 0x1c + preRelocBytes.length
  const headerSize = relocTableOffset + relocs.length * 4 + headerPadding.length
  if (headerSize % 16 !== 0) throw new Error(`header size ${headerSize} is not paragraph-aligned`)
  if (header.e_lfarlc !== relocTableOffset) throw new Error(`e_lfarlc ${header.e_lfarlc} does not match layout (${relocTableOffset})`)

  const fileSize = headerSize + image.length
  const out = new Uint8Array(fileSize + overlay.length)
  const put = (o, v) => { out[o] = v & 0xff; out[o + 1] = (v >> 8) & 0xff }

  put(0x00, header.e_magic)
  put(0x02, fileSize % 512)
  put(0x04, Math.ceil(fileSize / 512))
  put(0x06, relocs.length)
  put(0x08, headerSize / 16)
  put(0x0a, header.e_minalloc)
  put(0x0c, header.e_maxalloc)
  put(0x0e, header.e_ss)
  put(0x10, header.e_sp)
  put(0x12, header.e_csum)
  put(0x14, header.e_ip)
  put(0x16, header.e_cs)
  put(0x18, header.e_lfarlc)
  put(0x1a, header.e_ovno)
  out.set(preRelocBytes, 0x1c)
  relocs.forEach((r, i) => {
    put(relocTableOffset + i * 4, r.offset)
    put(relocTableOffset + i * 4 + 2, r.segment)
  })
  out.set(headerPadding, relocTableOffset + relocs.length * 4)
  out.set(image, headerSize)
  out.set(overlay, fileSize)
  return out
}
