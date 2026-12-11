/**
 * Family "flyers": the fan-field math helpers (PROCESS.RKO), one function per routine.
 * Constant tables are read from the original code bytes (w.cs8/w.cs16):
 *  - SineTable256 (0x94FC): 450 words, sin(deg) * 256 (cos = entry + 90)
 *  - AsinTable (0x9880): bytes, asin(i/256) in degrees
 *  - SquareTable (0x9981): 256 words, i^2 for i < 128, mirrored above
 * Register outputs are returned as objects named after the registers/flags (16-bit values).
 */
import { u16 } from '../../world.js'

export const SINE_TABLE = 0x94fc
export const COS_TABLE = 0x95b0 // SINE_TABLE + 90 words
export const ASIN_TABLE = 0x9880
export const SQUARE_TABLE = 0x9981

/** 16-bit arithmetic shift right. */
export const sar16 = (v, n) => u16(((v << 16) >> 16) >> n)

/** Raised by the transcription where the original's DIV overflows (#DE, INT 0: the game crashes). */
export class DivideError extends Error {}

/** `div r16`: DX:AX / divisor, #DE (DivideError) on a zero divisor or a quotient > FFFFh. */
export function div16(dx, ax, divisor) {
  if (divisor === 0 || dx >= divisor) throw new DivideError(`divide overflow: ${dx.toString(16)}:${ax.toString(16)} / ${divisor.toString(16)}`)
  const n = dx * 0x10000 + ax
  return { ax: Math.floor(n / divisor), dx: n % divisor }
}

/**
 * ScaleBySinCos (0x9BC8-0x9C11). In: AX = angle (degrees; the table holds 0..359 + 90), BP =
 * magnitude. Out: CX = low word of (SineTable256[angle] * BP) >> 6, AX = the same with the
 * cosine entry, DX = high word of the cosine product >> 6, BX = 2 * angle.
 */
export function ScaleBySinCos(w, ax, bp) {
  const bx = u16(ax + ax)
  const ps = w.cs16(u16(bx + SINE_TABLE)) * bp
  const pc = w.cs16(u16(bx + COS_TABLE)) * bp
  const cx = Math.floor(ps / 64) & 0xffff
  const sc = Math.floor(pc / 64)
  return { cx, ax: sc & 0xffff, dx: Math.floor(sc / 0x10000) & 0xffff, bx, bp }
}

/**
 * AsinOfByteRatio (0x9E89-0x9EA2). In: AL = numerator, CL = denominator (CH is forced to 0).
 * Out: CF = 1 if CL = 0 (AX = AL << 8, DX = 0, CX = CL); else CF = 0, BX = (AL << 8) / CL,
 * AX = cbw(AsinTable[BX]) (BX may run past the 257-byte table for small CL: the bytes there
 * are read as they are), DX = remainder.
 */
export function AsinOfByteRatio(w, al, cl) {
  const ax = (al & 0xff) << 8
  const cx = cl & 0xff
  if (cx === 0) return { cf: 1, ax, dx: 0, cx }
  const bx = Math.floor(ax / cx)
  const b = w.cs8(u16(bx + ASIN_TABLE))
  return { cf: 0, ax: b & 0x80 ? b | 0xff00 : b, bx, dx: ax % cx, cx }
}

/**
 * ByteVectorLength (0x9EA3-0x9F5E). In: AL = dx, AH = dy (signed bytes; NEG of 80h stays 80h,
 * which SquareTable's mirrored half maps to 3F01h). Out: AX = SquareTable[|AL|] +
 * SquareTable[|AH|] (16-bit), CX = floor(sqrt(AX)) by an unrolled 8-step bit-by-bit root,
 * DX = remainder, BX = 0, BP = the last trial value.
 */
export function ByteVectorLength(w, al, ah) {
  al &= 0xff
  ah &= 0xff
  if (al & 0x80) al = (-al) & 0xff
  if (ah & 0x80) ah = (-ah) & 0xff
  let dx = u16(w.cs16(SQUARE_TABLE + al * 2) + w.cs16(SQUARE_TABLE + ah * 2))
  const ax = dx
  let cx = 0
  let bx = 0x4000
  let bp = 0
  for (let k = 0; k < 8; k++) {
    bp = u16(cx + bx)
    cx >>>= 1
    if (!(bp > dx)) {
      dx = u16(dx - bp)
      cx = u16(cx + bx)
    }
    bx >>>= 2
  }
  return { ax, cx, dx, bx, bp }
}
