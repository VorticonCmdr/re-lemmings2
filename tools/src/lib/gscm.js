/**
 * GSCM decompression (docs/Lemmings 2 File Formats.html, "Compression Format").
 *
 * Each chunk rebuilds a 256-symbol dictionary (initialized to identity byte
 * values), patches it with a list of (dest, srcA, srcB) concatenations, then
 * expands a stream of symbol-index bytes through that dictionary. Chunks
 * repeat until one is flagged as the last chunk.
 */

/**
 * @param {Uint8Array} bytes
 * @returns {Uint8Array} decompressed data, or `bytes` unchanged if it does
 *   not start with the "GSCM" magic.
 */
export function gscmDecompress(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0x47 || bytes[1] !== 0x53 || bytes[2] !== 0x43 || bytes[3] !== 0x4d) {
    // Not "GSCM" - data is already uncompressed.
    return bytes
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const unpackedSize = view.getUint32(4, true)
  const out = new Uint8Array(unpackedSize)
  let outPos = 0
  let p = 8

  while (p < bytes.length) {
    const lastChunkFlag = bytes[p]
    p += 1
    const symbolCount = view.getUint16(p, true)
    p += 2

    const names = bytes.subarray(p, p + symbolCount)
    p += symbolCount
    const valuesA = bytes.subarray(p, p + symbolCount)
    p += symbolCount
    const valuesB = bytes.subarray(p, p + symbolCount)
    p += symbolCount

    // symbols[i] = the expansion for dictionary index i, as a byte array.
    const symbols = new Array(256)
    for (let i = 0; i < 256; i++) symbols[i] = [i]
    for (let i = 0; i < symbolCount; i++) {
      symbols[names[i]] = symbols[valuesA[i]].concat(symbols[valuesB[i]])
    }

    const dataSize = view.getUint16(p, true)
    p += 2
    const data = bytes.subarray(p, p + dataSize)
    p += dataSize

    for (let i = 0; i < data.length; i++) {
      const expansion = symbols[data[i]]
      out.set(expansion, outPos)
      outPos += expansion.length
    }

    if (lastChunkFlag !== 0) break
  }

  if (outPos !== unpackedSize) {
    throw new Error(`GSCM: expanded ${outPos} bytes, header declared ${unpackedSize}`)
  }

  return out
}
