/**
 * Independent reference decoder for L2SS sprite layers, transcribed
 * verbatim from docs/lemmings_2_sprite_file_format_l2ss.cpp's `drawFrame`
 * inner pixel loop (geoo's implementation), for the plain style-file
 * convention: PAL_DIFF=0, RELAT undefined (i.e. "array"-relative pointers).
 *
 * Kept deliberately literal, including the C++ loop's exact termination
 * quirk (the outer `while(byte != 0xFF)` check happens *after* the byte has
 * already been processed for that iteration - not a lookahead), so this
 * serves as a faithful cross-check against the nibble-model decoder in
 * src/lib/l2ss.js, which was built from the independent GuyPerfect writeup.
 */
export function decodeLayerOracle(bytes, offset, layerIndex, width, out) {
  let xPos = layerIndex
  let yPos = 0
  let p = offset
  let byte = 0
  let n = 0
  let m = 0
  let l = 0
  let reminderm = false
  let reminderl = false
  let xPosAdd = 0

  while (byte !== 0xff) {
    byte = bytes[p++]
    if (n || m || l) {
      out[yPos * width + xPos] = byte
      xPos += 4
      if (n) {
        n--
        if (!n) {
          yPos++
          xPos = layerIndex
        }
      }
      if (m) m--
      if (!m && reminderm) {
        xPos += 4 * xPosAdd
        reminderm = false
        xPosAdd = 0
      }
      if (l) l--
      if (!l && reminderl) {
        yPos++
        xPos = layerIndex
        reminderl = false
      }
    } else {
      if (byte === 0x00) {
        yPos++
        xPos = layerIndex
      } else if (byte > 0x7f) {
        if ((byte & 0x0f) > 0x07 && (byte & 0xf0) === 0xe0) {
          xPos += 4 * (byte & 0x0f) - 8
        } else {
          l = byte & 0x0f
          xPos += 4 * ((byte >> 4) - 8)
        }
      } else {
        if (!(byte & 0x0f)) n = byte >> 4
        else if ((byte & 0x0f) < 0x08) m = (byte & 0x0f) + (byte >> 4)
        else {
          m = byte >> 4
          xPosAdd += (byte & 0x0f) - 0x08
          reminderm = true
        }
      }
    }
  }

  return p
}

export function decodeSpriteOracle(bytes, layerOffsets, width, height) {
  const out = new Uint8Array(width * height)
  for (let layer = 0; layer < 4; layer++) {
    decodeLayerOracle(bytes, layerOffsets[layer], layer, width, out)
  }
  return out
}
