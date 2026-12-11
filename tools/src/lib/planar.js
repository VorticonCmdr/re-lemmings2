/**
 * Reorders the "4-pass" planar pixel layout used throughout L2 graphics
 * (tiles, fonts, cursor, panel icons, full-screen bitmaps) into normal
 * row-major order.
 *
 * docs/Lemmings 2 File Formats.html, "Graphics Representation":
 * every 4th pixel is drawn per pass, left-to-right then top-to-bottom,
 * for 4 passes offset by 1 pixel each. GuyPerfect's closed-form reorder:
 *
 *   Quarter = Width * Height / 4
 *   Output[Byte % Quarter * 4 + Byte / Quarter] = Data[Byte]
 *
 * @param {Uint8Array} data planar-order palette-index bytes, length W*H
 * @param {number} width
 * @param {number} height
 * @returns {Uint8Array} row-major palette-index bytes, length W*H
 */
export function planarToLinear(data, width, height) {
  const expected = width * height
  if (data.length !== expected) {
    throw new Error(`planarToLinear: expected ${expected} bytes for ${width}x${height}, got ${data.length}`)
  }
  const quarter = expected / 4
  const out = new Uint8Array(expected)
  for (let b = 0; b < expected; b++) {
    const pos = (b % quarter) * 4 + Math.floor(b / quarter)
    out[pos] = data[b]
  }
  return out
}
