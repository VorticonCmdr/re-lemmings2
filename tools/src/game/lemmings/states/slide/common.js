/**
 * Family "slide": helpers shared by the ROLLER (13/136) and SKIER (30/135) code and the ice
 * routines (ClampVelocity*, GroundHeightAhead, AlignVxWithFacing, CheckPureLevelCollision,
 * the sign-magnitude shifts). PROCESS code offsets in the comments.
 */
import { L } from '../../record.js'
import { u16, s16 } from '../../world.js'
import { TestTerrainBit } from '../../primitives.js'

/** `and ax,ax; jns; neg ax` - absolute value of a word (8000h stays 8000h). */
export const abs16 = (v) => (v & 0x8000 ? u16(-v) : v)
/** `sar ax, n` on a 16-bit word. */
export const sar16 = (v, n) => u16(s16(v) >> n)
/** Sign-magnitude shift right: `neg; sar; neg` for negatives, plain sar otherwise (rounds toward 0). */
export const sarSM = (v, n) => (v & 0x8000 ? u16(-sar16(u16(-v), n)) : sar16(v, n))
/** Sign-magnitude shift left: `neg; shl; neg` for negatives. */
export const shlSM = (v, n) => (v & 0x8000 ? u16(-u16(u16(-v) << n)) : u16(v << n))

/** Clamp a signed word to +-lim (the `and; jns; cmp; jge/jle; mov` pattern). */
function clampWord(v, lim) {
  if (v & 0x8000) return s16(v) < -lim ? u16(-lim) : v
  return s16(v) > lim ? lim : v
}

/**
 * ClampVelocityTo50h (0x68BC-0x68F4): vx, vy clamped to +-50h (5 px in 1/16 units).
 * Out: CX = vx, DX = vy (the new values).
 */
export function ClampVelocityTo50h(w, si) {
  const cx = clampWord(w.rd16(si + L.vx), 0x50)
  w.wr16(si + L.vx, cx)
  const dx = clampWord(w.rd16(si + L.vy), 0x50)
  w.wr16(si + L.vy, dx)
  return { cx, dx }
}

/** ClampVelocityTo5 (0x68F5-0x692D): vx, vy clamped to +-5. Out: CX = vx, DX = vy. */
export function ClampVelocityTo5(w, si) {
  const cx = clampWord(w.rd16(si + L.vx), 5)
  w.wr16(si + L.vx, cx)
  const dx = clampWord(w.rd16(si + L.vy), 5)
  w.wr16(si + L.vy, dx)
  return { cx, dx }
}

/**
 * AlignVxWithFacing (0x6776-0x6789): CX gets the sign of the facing. Quirk: only dir == 1
 * counts as "right"; any other dir (incl. 0) makes CX non-positive.
 */
export function AlignVxWithFacing(w, si, cx) {
  if (w.rd16(si + L.dir) === 1) return cx & 0x8000 ? u16(-cx) : cx
  return cx & 0x8000 ? cx : u16(-cx)
}

/**
 * GroundHeightAhead (0x6984-0x69C8). In: CX, DX. CX += dir; if (CX, DX) is solid, climbs
 * while solid (10 tests up: BP 9..0), else descends until solid (11 tests down: BP 10..0).
 * Out: CX = x + dir, BP = height change (climb: -1..-10, -11 = still solid 10 px up; descend:
 * 0..10, 11 = nothing solid 11 px down), DX = DX + BP. AX, BX saved.
 */
export function GroundHeightAhead(w, si, cx, dx) {
  const dx0 = dx
  cx = u16(cx + w.rd16(si + L.dir))
  let bp
  if (!TestTerrainBit(w, cx, dx).zf) {
    bp = 9
    for (;;) {
      dx = u16(dx - 1)
      if (TestTerrainBit(w, cx, dx).zf) break
      bp = u16(bp - 1)
      if (bp & 0x8000) break
    }
    bp = u16(bp - 0x0a)
  } else {
    bp = 0x0a
    for (;;) {
      dx = u16(dx + 1)
      if (!TestTerrainBit(w, cx, dx).zf) break
      bp = u16(bp - 1)
      if (bp & 0x8000) break
    }
    bp = u16(-bp + 0x0a)
  }
  return { cx, dx: u16(dx0 + bp), bp }
}

/**
 * CheckPureLevelCollision (0x3795-0x37AD): CF = 1 when (CX, DX) is a terrain cell of sub-type
 * 0 (exit), via L2.RKO GetPureCollision (by name).
 */
export function CheckPureLevelCollision(w, cx, dx) {
  const r = w.call('GetPureCollision', { cx, dx })
  if (!r.cf) return { cf: 0 }
  return { cf: r.ax === 0 ? 1 : 0 }
}

/**
 * The 4-word height-history test shared by RollerSlopeTest (0x5867-0x58A9) and its copy
 * SkierSlopeTest (0x69C9-0x6A0B). In: AX (speed, used as entry count), BX (vy >> 4).
 * Returns AL: 1 (BX-5 above one of the first max(1, AX-1) history words; ZF 0 SF 0),
 * 0FFh (hist[0]+hist[1] > hist[2]+hist[3]+1 (+1 more when AX < 4); SF 1), else 0 (ZF 1).
 * Only flags reach the caller (AX is popped back before the ret).
 */
export function slopeTest(w, si, ax, bx) {
  let di = u16(si + L.scratch30)
  let cx = u16(ax - 2)
  bx = u16(bx - 5)
  for (;;) {
    if (s16(bx) > s16(w.rd16(di))) return 1
    di = u16(di + 2)
    cx = u16(cx - 1)
    if (cx & 0x8000) break
  }
  di = u16(si + L.scratch30)
  cx = u16(w.rd16(di) + w.rd16(di + 2))
  let dx = u16(w.rd16(di + 4) + w.rd16(di + 6) + 1)
  if (s16(ax) < 4) dx = u16(dx + 1)
  return s16(cx) > s16(dx) ? 0xff : 0
}

/** Shifts a new height into the history: scratch36 <- 34 <- 32 <- 30 <- BP (0x5583-0x5595 / 0x6626-0x6638). */
export function pushHeight(w, si, bp) {
  w.wr16(si + L.scratch36, w.rd16(si + L.scratch34))
  w.wr16(si + L.scratch34, w.rd16(si + L.scratch32))
  w.wr16(si + L.scratch32, w.rd16(si + L.scratch30))
  w.wr16(si + L.scratch30, bp)
}

/** Zeroes the 4-word height history scratch30..scratch36. */
export function clearHeights(w, si) {
  for (const f of [L.scratch30, L.scratch32, L.scratch34, L.scratch36]) w.wr16(si + f, 0)
}

/**
 * fLeavingIce: imported by PROCESS but exported by no module; the kernel resolves it to
 * UnresolvedExternalTrap's offset, so the game toggles shared byte 1158h (inside VGA.RKO's
 * BOBBackPlaneBuffers). See asm/PROCESS.asm 0x7A6 / 0x761F.
 */
export const fLeavingIceOf = (w) => w.at.fLeavingIce // computeLayout: shared 1158h
