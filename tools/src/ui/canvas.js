/**
 * Shared canvas rendering for indexed-pixel images (the output shape every
 * reader in src/lib/ produces: a Uint8Array of palette indexes plus a
 * width/height). Palette index 0 renders transparent everywhere in this
 * project (it's "air" for tiles, "unset" for sprites).
 */

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {Uint8Array} pixels row-major palette indexes, length width*height
 * @param {number} width
 * @param {number} height
 * @param {[number, number, number][]} palette
 * @param {number} dx destination x
 * @param {number} dy destination y
 * @param {number} scale integer pixel scale (nearest-neighbor)
 */
export function drawIndexed(ctx, pixels, width, height, palette, dx, dy, scale) {
  const imageData = ctx.createImageData(width, height)
  const data = imageData.data
  for (let i = 0; i < width * height; i++) {
    const idx = pixels[i]
    const o = i * 4
    if (idx === 0) {
      data[o + 3] = 0
      continue
    }
    const [r, g, b] = palette[idx] ?? [255, 0, 255]
    data[o] = r
    data[o + 1] = g
    data[o + 2] = b
    data[o + 3] = 255
  }
  if (scale === 1) {
    ctx.putImageData(imageData, dx, dy)
    return
  }
  // Scale via an offscreen canvas so nearest-neighbor is preserved (putImageData can't scale).
  const off = new OffscreenCanvas(width, height)
  const offCtx = off.getContext('2d')
  offCtx.putImageData(imageData, 0, 0)
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(off, 0, 0, width, height, dx, dy, width * scale, height * scale)
}

/** Draws a 320x200 (or arbitrary) opaque bitmap - no transparency, used for full-screen backgrounds. */
export function drawOpaqueIndexed(ctx, pixels, width, height, palette, dx, dy, scale) {
  const imageData = ctx.createImageData(width, height)
  const data = imageData.data
  for (let i = 0; i < width * height; i++) {
    const idx = pixels[i]
    const [r, g, b] = palette[idx] ?? [255, 0, 255]
    const o = i * 4
    data[o] = r
    data[o + 1] = g
    data[o + 2] = b
    data[o + 3] = 255
  }
  if (scale === 1) {
    ctx.putImageData(imageData, dx, dy)
    return
  }
  const off = new OffscreenCanvas(width, height)
  const offCtx = off.getContext('2d')
  offCtx.putImageData(imageData, 0, 0)
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(off, 0, 0, width, height, dx, dy, width * scale, height * scale)
}

/** Renders a hex + printable-ASCII dump of a byte buffer into a <pre>-friendly string. */
export function hexDump(bytes, bytesPerRow = 16) {
  const lines = []
  for (let offset = 0; offset < bytes.length; offset += bytesPerRow) {
    const row = bytes.subarray(offset, offset + bytesPerRow)
    const hex = Array.from(row, (b) => b.toString(16).padStart(2, '0')).join(' ')
    const ascii = Array.from(row, (b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('')
    lines.push(`${offset.toString(16).padStart(6, '0')}  ${hex.padEnd(bytesPerRow * 3 - 1, ' ')}  ${ascii}`)
  }
  return lines.join('\n')
}
