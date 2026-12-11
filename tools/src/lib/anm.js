/**
 * Decodes `ARK.ANM` - the 100-frame full-screen animation played by `VGA.RKO`'s exported
 * `DO_THE_ANIM` (its only caller is `L2.RKO` at 0x0BFC, after a check over all 12 tribes' records -
 * i.e. the end-of-game sequence). Every rule below is taken from that routine's instructions
 * (`asm/VGA.asm`, offsets are VGA.RKO code offsets); see `docs/lemmings_2_anm_format_notes.md` for the
 * full evidence table.
 *
 * Layout (no header, no FORM/GSCM wrapper, read strictly sequentially):
 *
 *   0x000  768 bytes   palette: 256 RGB triples, 6-bit VGA DAC values, read verbatim into
 *                      `LevelPalette` (ReadBytes AX=0x300 at 0x4B52..0x4B5A) and faded in as-is by
 *                      `FadePalette`'s fFade bit-3 crossfade (set by `SetLevelColours`, called from
 *                      0x3659) - no scaling, reordering or masking. Multiply by 4 (or 255/63) for 8-bit.
 *   0x300  ...         1 key frame, then 99 delta frames (loop count CX=0x63 at 0x4BAB). Each frame is
 *                      4 plane streams in plane order 0,1,2,3 (Map Mask 0x102/0x202/0x402/0x802),
 *                      each stream producing exactly 16000 (0x3E80) bytes = one 80x200 Mode-X plane.
 *                      Plane p holds the pixels with x % 4 == p, row-major (80 bytes per row; CRTC
 *                      Offset = 0x28 at 0x3655). There is no per-frame or per-plane length field:
 *                      a stream ends when its 16000-byte output counter reaches 0.
 *
 * Plane-stream opcodes (key frame: sub_4C27; delta frames: sub_4C99). "keep" means: key frame writes
 * 0x00 (`mov al,0; rep stosb`), delta frame copies the previous frame's bytes unchanged (`rep movsb`
 * from the previously drawn page, which is what `SwapBuffers` just made the displayed one).
 *
 *   00 n v            run: n copies of v (n = 0 writes nothing)
 *   01..7F            literal: that many following bytes
 *   81..FF            keep (op - 0x80) bytes
 *   80 lo hi          extended, w = hi<<8|lo (little-endian):
 *                       w < 0x8000           keep w bytes
 *                       0x8000..0xBFFF       literal: (w - 0x8000) following bytes
 *                       >= 0xC000            run: (w - 0xC000) copies of the next byte
 *
 * Termination: key-frame streams loop while the counter != 0 (`or dx,dx; jne` at 0x4C94), delta
 * streams while it is > 0 (`je`/`js` at 0x4D20/0x4D22). This decoder requires every stream to land on
 * exactly 0 (the real file does) and throws otherwise.
 */

export const PALETTE_BYTES = 0x300
export const PALETTE_ENTRIES = 256
export const PIXEL_DATA_START = PALETTE_BYTES
export const WIDTH = 320
export const HEIGHT = 200
/** Kept for existing callers: the width is now code-confirmed (CRTC Offset 0x28 = 80 bytes/plane row). */
export const ASSUMED_WIDTH = WIDTH
export const PLANES = 4
export const PLANE_BYTES = 0x3e80 // 16000
export const DELTA_FRAMES = 0x63 // 99
export const FRAME_COUNT = 1 + DELTA_FRAMES

/** Reads the 256 raw RGB triples (each channel 0-63, VGA DAC scale - multiply by 4 for 8-bit display). */
export function readPalette(bytes) {
  const palette = []
  for (let i = 0; i < PALETTE_ENTRIES; i++) {
    const o = i * 3
    palette.push([bytes[o], bytes[o + 1], bytes[o + 2]])
  }
  return palette
}

/**
 * Decodes one plane stream into `plane` (16000 bytes). For a delta frame `plane` must already hold the
 * previous frame's plane - "keep" opcodes leave it untouched; for a key frame they write 0.
 * @returns {number} new read position
 */
function decodePlane(bytes, pos, plane, isKey, stats) {
  let out = 0
  const need = (n) => {
    if (pos + n > bytes.length) throw new Error(`anm: stream runs past EOF at 0x${pos.toString(16)}`)
  }
  const keep = (n) => {
    if (isKey) plane.fill(0, out, out + n)
    out += n
  }
  const literal = (n) => {
    need(n)
    plane.set(bytes.subarray(pos, pos + n), out)
    pos += n
    out += n
  }
  const run = (n, v) => {
    plane.fill(v, out, out + n)
    out += n
  }
  while (out < PLANE_BYTES) {
    need(1)
    const op = bytes[pos++]
    if (op === 0x00) {
      need(2)
      const n = bytes[pos]
      const v = bytes[pos + 1]
      pos += 2
      run(n, v)
      if (stats) stats.run++
    } else if (op < 0x80) {
      literal(op)
      if (stats) stats.literal++
    } else if (op === 0x80) {
      need(2)
      const w = bytes[pos] | (bytes[pos + 1] << 8)
      pos += 2
      if (w < 0x8000) keep(w)
      else if (w < 0xc000) literal(w - 0x8000)
      else {
        need(1)
        run(w - 0xc000, bytes[pos++])
      }
      if (stats) stats.extended++
    } else {
      keep(op - 0x80)
      if (stats) stats.keep++
    }
  }
  if (out !== PLANE_BYTES) throw new Error(`anm: plane overran by ${out - PLANE_BYTES} bytes`)
  return pos
}

/** Converts 4 Mode-X planes (each 80x200) into a row-major 320x200 index buffer. */
export function planesToLinear(planes) {
  const out = new Uint8Array(WIDTH * HEIGHT)
  for (let p = 0; p < PLANES; p++) {
    const plane = planes[p]
    for (let i = 0; i < PLANE_BYTES; i++) {
      const y = (i / 80) | 0
      const x = (i % 80) * 4 + p
      out[y * WIDTH + x] = plane[i]
    }
  }
  return out
}

/**
 * Decodes the whole file: palette plus all 100 frames.
 * @param {Uint8Array} bytes
 * @returns {{palette: number[][], frames: Uint8Array[], width: number, height: number,
 *   bytesConsumed: number, trailingBytes: number, frameOffsets: number[],
 *   opcodeCounts: {run:number, literal:number, extended:number, keep:number}}}
 */
export function decodeAnmFrames(bytes) {
  const palette = readPalette(bytes)
  const planes = Array.from({ length: PLANES }, () => new Uint8Array(PLANE_BYTES))
  const frames = []
  const frameOffsets = []
  const opcodeCounts = { run: 0, literal: 0, extended: 0, keep: 0 }
  let pos = PIXEL_DATA_START
  for (let f = 0; f < FRAME_COUNT; f++) {
    frameOffsets.push(pos)
    for (let p = 0; p < PLANES; p++) pos = decodePlane(bytes, pos, planes[p], f === 0, opcodeCounts)
    frames.push(planesToLinear(planes))
  }
  return {
    palette,
    frames,
    width: WIDTH,
    height: HEIGHT,
    bytesConsumed: pos,
    trailingBytes: bytes.length - pos,
    frameOffsets,
    opcodeCounts,
  }
}

/**
 * Backwards-compatible single-image entry point: returns the key frame (frame 0) plus, as extras,
 * every frame. The `width` argument is accepted for API compatibility but the format is fixed 320x200.
 * @param {Uint8Array} bytes
 * @returns {{palette: number[][], pixels: Uint8Array, width: number, height: number, frames: Uint8Array[]}}
 */
export function decodeAnm(bytes, _width = WIDTH) {
  const { palette, frames } = decodeAnmFrames(bytes)
  return { palette, pixels: frames[0], width: WIDTH, height: HEIGHT, frames }
}
