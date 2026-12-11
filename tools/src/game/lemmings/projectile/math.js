/**
 * Family "projectile": aim and direction math of PROCESS.RKO (one function per original routine).
 * Register outputs are returned as objects named after the registers/flags (16-bit values).
 * Constant tables are read from the original code bytes (w.cs8/w.cs16), not copied.
 */
import { u16, s16 } from '../world.js'

/** PROCESS code tables used by the projectile routines (offsets in the code blob). */
export const PCODE = Object.freeze({
  AtanTable: 0x9880, // really asin(i/256) in degrees, 257 bytes
  AngleToDirTable: 0xb763, // 23 signed range factors
  DirGrid9x9: 0xb77a,
  DirVectorsA: 0xb7cb,
  DirVectorsB: 0xb80b,
  DirVectorsC: 0xb84b,
  DirVectorsD: 0xb86b,
  ObjCarryOffsetTableA: 0x413c, // (dx, dy) word pairs, SPEARER
  ObjCarryOffsetTableB: 0x439a, // THROWER
  LemmState37DeltaTable: 0x46a6,
  LemmState37RiseTable: 0x4726,
  LemmState45AimPhaseTable: 0x4844,
  LemmState05AimPhaseTable: 0x4de4,
})

/**
 * ISqrt32 (0x9C36-0x9E6A): 32-bit integer square root, 16 unrolled steps with trial bits
 * 4000_0000h >> 2k. In: DX:AX. Out: BX:CX = root (BX = 0), DX:AX = remainder, DI:BP = the last
 * trial value (root-so-far + bit, before the halving).
 */
export function ISqrt32(w, dxax) {
  let v = dxax >>> 0
  let root = 0
  let trial = 0
  for (let k = 0; k < 16; k++) {
    const bit = 2 ** (30 - 2 * k)
    trial = (root + bit) >>> 0 // add/adc: wraps at 32 bits
    root = root >>> 1 // shr bx / rcr cx
    if (!(trial > v)) { // ja = unsigned >
      v = (v - trial) >>> 0
      root = (root + bit) >>> 0
    }
  }
  return { cx: root & 0xffff, bx: root >>> 16, ax: v & 0xffff, dx: v >>> 16, bp: trial & 0xffff, di: trial >>> 16 }
}

/**
 * WordVectorLength (0x9F68-0x9FA0). In: AX = dx, BX = dy (signed). Out: CF = 1 if both are 0;
 * else CX = length. One component 0: CX = |other| (|8000h| stays 8000h), AX/BX unchanged.
 * Else AX/DX = the low/high word of dx*dx + dy*dy (imul), CX = ISqrt32, BX = 0, BP from ISqrt32.
 */
export function WordVectorLength(w, ax, bx) {
  if (ax === 0) {
    if (bx === 0) return { cf: 1, ax, bx }
    return { cf: 0, cx: s16(bx) < 0 ? u16(-bx) : bx, ax, bx }
  }
  if (bx === 0) return { cf: 0, cx: s16(ax) < 0 ? u16(-ax) : ax, ax, bx }
  const sum = (s16(ax) * s16(ax) + s16(bx) * s16(bx)) >>> 0 // add/adc of two imul products, both < 2^31
  const r = ISqrt32(w, sum)
  return { cf: 0, cx: r.cx, bx: r.bx, bp: r.bp, ax: sum & 0xffff, dx: sum >>> 16 }
}

/** AsinLookup (0x9F5F-0x9F67): AX = cbw(AtanTable[AX]); BX = index. */
export function AsinLookup(w, ax) {
  const v = w.cs8(PCODE.AtanTable + ax)
  return { ax: v & 0x80 ? v | 0xff00 : v, bx: ax }
}

/** ShiftLeftDxAx (0xAE02-0xAE08): DX:AX <<= CX via `shl ax,1; rcl dx,1; loop` (CX = 0: 65536 times); CX = 0. */
export function ShiftLeftDxAx(w, dx, ax, cx) {
  let v = ((dx << 16) | ax) >>> 0
  let n = cx === 0 ? 0x10000 : cx
  if (n >= 32) v = 0
  else v = (v << n) >>> 0
  return { dx: v >>> 16, ax: v & 0xffff, cx: 0 }
}

/**
 * SplitSignAbs (0xAE10-0xAE2A). In: AX = dx, BX = dy. Out: SI/BP = sign (+-1, 0 counts as
 * positive), CX/DX = magnitude (|8000h| stays 8000h).
 */
export function SplitSignAbs(w, ax, bx) {
  let si = 1, bp = 1, cx = ax, dx = bx
  if (cx & 0x8000) { si = 0xffff; cx = u16(-cx) }
  if (dx & 0x8000) { bp = 0xffff; dx = u16(-dx) }
  return { si, bp, cx, dx }
}

/** Component quantisation of VectorToDirection32 (0xAE2B-0xAE66): 0 stays 0, else (v >> 3) + 1 if non-negative, clamped to -8..8. */
function quantise(v) {
  if (v === 0) return 0
  let q = s16(v) >> 3
  if (q >= 0) {
    q += 1
    if (q > 8) q = 8
  } else if (q < -8) q = -8
  return q
}

/**
 * VectorToDirection32 (0xAE2B-0xAEB5). In: AX = dx, BX = dy, SI = 9x9 grid (cs offset). Out: AX =
 * direction 0..31; BX = grid index, CX = |qdy| (|qdx| for the transposed quadrants: see below),
 * DX = quadrant base (0/8/10h/18h).
 * SignQuadrantJumpTable (0xAE86): quadrant code 0 (dx >= 0, dy >= 0) -> grid[9*|qy| + |qx|] + 0;
 * 2 (dx < 0) -> grid[9*|qx| + |qy|] + 8; 4 (dy < 0) -> grid[9*|qx| + |qy|] + 18h; 6 (both) ->
 * grid[9*|qy| + |qx|] + 10h. Results >= 20h become 0.
 */
export function VectorToDirection32(w, ax, bx, si) {
  let qx = quantise(ax)
  let qy = quantise(bx)
  let code = 0
  if (qx < 0) { qx = -qx; code += 2 }
  if (qy < 0) { qy = -qy; code += 4 }
  // xchg cx,bx: CX = |qy|, BX = code
  const cx = qy
  let dx = 0
  let row
  if (code === 0) row = cx
  else if (code === 6) { dx = 0x10; row = cx } // loc_AE98
  else { // 2: loc_AE91, 4: loc_AE8E (+10h then +8)
    dx = code === 4 ? 0x18 : 8
    row = qx
  }
  // loc_AE9D: bx = row*8 + CX (|qy|) + AX (|qx|): 9*|qy| + |qx|, or 9*|qx| + |qy| when row = |qx|
  const idx = u16(row * 8 + cx + qx)
  let a = w.cs8(u16(idx + si)) + dx
  if (a >= 0x20) a = 0
  return { ax: a, bx: idx, cx, dx }
}

/**
 * DirectionOffset (0xAEB6-0xAEE9). In: AX = direction, SI = octant vector table (cs), CX, DX =
 * origin. (vx, vy) = table[dir & 7], rotated by the quadrant: dir < 8 as is; < 10h (x,y) -> (-y,x);
 * < 18h negated; else (x,y) -> (y,-x) (signed compares of the whole AX). Out: AX = x, BP = y,
 * BX = the direction.
 */
export function DirectionOffset(w, ax, si, cx, dx) {
  const bx = ax
  const t = u16(si + (bx & 7) * 4)
  let x = w.cs16(t)
  let y = w.cs16(u16(t + 2))
  const d = s16(bx)
  if (d >= 8) {
    if (d < 0x10) { const ny = x; x = u16(-y); y = ny } // loc_AEE2: xchg bp,ax; neg ax
    else if (d < 0x18) { x = u16(-x); y = u16(-y) } // loc_AEDC
    else { const nx = y; y = u16(-x); x = nx } // xchg bp,ax; neg bp
  }
  return { ax: u16(x + cx), bp: u16(y + dx), bx }
}

/**
 * DirectionBetweenPoints (0xA7A1-0xA7AD): VectorToDirection32(AX-CX, BY-DX, DirGrid9x9).
 * In: AX, BX = to, CX, DX = from. Out: AX = direction; BX, CX, DX as VectorToDirection32 leaves them.
 */
export function DirectionBetweenPoints(w, ax, bx, cx, dx) {
  return VectorToDirection32(w, u16(ax - cx), u16(bx - dx), PCODE.DirGrid9x9)
}

/**
 * TraceLineToPMaskHit (0x3A25-0x3A78), hub (flyers call it by name). In: CX, DX = start, AX, BX =
 * target. Each step saves the point in TraceHitXY (shared 1Eh/20h), moves x and y one pixel each
 * toward the target (signed compares, independent steps) and tests PMASK there.
 * Out: ZF = 1 target reached (CX, DX = target, BP = DI = 0); ZF = 0 blocked: CX, DX = the solid
 * pixel, DI = its PMASK byte offset, BP = (target - previous point) x|y. AX, BX preserved.
 * (Note: the start point itself is never tested.)
 */
export function TraceLineToPMaskHit(w, cx, dx, ax, bx) {
  for (;;) {
    let di = u16(bx - dx)
    const bp = u16(ax - cx) | di
    if (bp === 0) return { cx, dx, ax, bx, bp, di, zf: 1 }
    w.wr16(w.at.TraceHitXY, cx)
    w.wr16(w.at.TraceHitXY + 2, dx)
    if (cx !== ax) cx = s16(cx) < s16(ax) ? u16(cx + 1) : u16(cx - 1)
    if (dx !== bx) dx = s16(dx) < s16(bx) ? u16(dx + 1) : u16(dx - 1)
    di = u16(Math.imul(w.rd16(w.at.PMASK), dx) + (cx >>> 3))
    if (w.pmask[di] & (0x80 >> (cx & 7))) return { cx, dx, ax, bx, bp, di, zf: 0 }
  }
}
