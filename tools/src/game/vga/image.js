/**
 * What the monitor shows: converts the VGA model (hw.js) to an RGBA image the way the CRTC scans
 * VRAM out in the game's unchained 256-colour mode (mode X): 320x200, each row 2 scan lines,
 * row address = start address + row * (CRTC Offset * 2), pixel x of a row = plane (x + pan) & 3
 * at byte (x + pan) >> 2. Start address = CRTC 0Ch/0Dh, pan = Attribute 13h / 2 (256-colour
 * panning counts in half pixels), the split screen at the Line Compare (CRTC 18h + Overflow bit 4
 * + Max Scan Line bit 6, in scan lines) restarts at address 0 - the game's skill panel below
 * line 13Fh. `splitPan` false (the game's setting: VBCallbackInputFX sets Attribute Mode Control
 * bit 5) leaves the split part unpanned. Colours from the DAC (6 bits per component -> 8).
 *
 * Plain object result ({width, height, data: Uint8ClampedArray}) - no DOM needed.
 */
export function vgaToRgba(hw, { width = 320, height = 200, splitPan = false, offset } = {}) {
  const c = hw.crtc
  const start = (c[0x0c] << 8) | c[0x0d]
  const rowBytes = offset ?? (c[0x13] * 2 || 0x60)
  const lineCompare = c[0x18] | ((c[7] & 0x10) << 4) | ((c[9] & 0x40) << 3)
  const pan = (hw.attr[0x13] & 7) >> 1
  const data = new Uint8ClampedArray(width * height * 4)
  const rgb = new Uint8Array(0x300)
  for (let i = 0; i < 0x300; i++) rgb[i] = (hw.dac[i] << 2) | (hw.dac[i] >> 4)
  let addr = start
  let split = false
  for (let y = 0; y < height; y++) {
    // scan lines 2y, 2y+1: the split takes effect after the line equal to the compare value
    if (!split && 2 * y > lineCompare) { split = true; addr = 0 }
    const p0 = split && !splitPan ? 0 : pan
    for (let x = 0; x < width; x++) {
      const px = x + p0
      const v = hw.planes[px & 3][(addr + (px >> 2)) & 0xffff]
      const o = (y * width + x) * 4
      data[o] = rgb[v * 3]; data[o + 1] = rgb[v * 3 + 1]; data[o + 2] = rgb[v * 3 + 2]; data[o + 3] = 255
    }
    addr = (addr + rowBytes) & 0xffff
  }
  return { width, height, data }
}

/** A VRAM area as an image: `rows` rows of `rowBytes` bytes from `addr` (4 pixels per byte). */
export function vramAreaToRgba(hw, addr, rows, rowBytes = 0x60) {
  const width = rowBytes * 4
  const data = new Uint8ClampedArray(width * rows * 4)
  const rgb = new Uint8Array(0x300)
  for (let i = 0; i < 0x300; i++) rgb[i] = (hw.dac[i] << 2) | (hw.dac[i] >> 4)
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < width; x++) {
      const v = hw.planes[x & 3][(addr + y * rowBytes + (x >> 2)) & 0xffff]
      const o = (y * width + x) * 4
      data[o] = rgb[v * 3]; data[o + 1] = rgb[v * 3 + 1]; data[o + 2] = rgb[v * 3 + 2]; data[o + 3] = 255
    }
  }
  return { width, height: rows, data }
}
