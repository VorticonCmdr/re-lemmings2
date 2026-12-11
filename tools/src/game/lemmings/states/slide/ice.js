/**
 * Ice: SKATER (state 10), ice slide (111) and ice turn (109), the shared mover
 * ScanCollisionAndTransition, and their activations.
 */
import { L, ABILITY } from '../../record.js'
import { u16, s8 } from '../../world.js'
import { TestTerrainBit } from '../../primitives.js'
import { TransitionLemmState, TransitionLemmState_thunkA, isTick, setCategory, activationRefused } from '../../transition.js'
import { fLeavingIceOf } from './common.js'

/** LemmState10FrameTable (cs:54F4h): 32 x {frame, step} bytes. */
const LemmState10FrameTable = 0x54f4

/**
 * LemmState10TableDrivenAnim (0x54C4-0x54F3), SKATER. No ground at (x, y) -> fall. vx counts
 * 0..1Fh (signed `jl 20h`: any negative vx+1 is kept and indexes the table with BX*2 wrapping,
 * reading code bytes); frame = table low byte, then ScanCollisionAndTransition with AX =
 * signed step - 1.
 */
export function LemmState10TableDrivenAnim(w, si) {
  const cx = w.rd16(si + L.x)
  const dx = w.rd16(si + L.y)
  if (TestTerrainBit(w, cx, dx).zf) return TransitionLemmState_thunkA(w, si)
  let bx = u16(w.rd16(si + L.vx) + 1)
  if (!(bx & 0x8000) && bx >= 0x20) bx = 0
  w.wr16(si + L.vx, bx)
  const ax = w.cs16(u16(bx + bx) + LemmState10FrameTable)
  w.wr8(si + L.frame, ax)
  return ScanCollisionAndTransition(w, si, cx, dx, u16(s8(ax >> 8) - 1))
}

/**
 * ScanCollisionAndTransition (0x75EC-0x7628). AX + 1 steps (at least one) of x += dir; each
 * must land on a terrain cell of sub-type 2 (ice, GetPureCollision) with a free pixel at y-1.
 * Done -> x, y stored. Off the ice -> x -= dir; wall (pixel at y-1 solid) -> also y - 1; then
 * fLeavingIce is toggled (NOT, not set) and TransitionLemmState(0).
 */
export function ScanCollisionAndTransition(w, si, cx, dx, ax) {
  let bx = ax
  for (;;) {
    cx = u16(cx + w.rd16(si + L.dir))
    const r = w.call('GetPureCollision', { cx, dx })
    if (!r.cf || r.ax !== 2) break
    if (!TestTerrainBit(w, cx, u16(dx - 1)).zf) {
      dx = u16(dx - 1)
      break
    }
    bx = u16(bx - 1)
    if (bx & 0x8000) {
      w.wr16(si + L.x, cx)
      w.wr16(si + L.y, dx)
      return undefined
    }
  }
  cx = u16(cx - w.rd16(si + L.dir))
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  const f = fLeavingIceOf(w)
  w.wr8(f, ~w.rd8(f))
  return TransitionLemmState(w, si, 0)
}

/**
 * LemmState111IceSlide (0x75AF-0x75EB). No ground -> fall. frame+1 (signed byte) < 8 ->
 * store, one step of ScanCollisionAndTransition. At 8: vx-- (word); not 0 -> frame 0 and step;
 * 0 -> (frame NOT stored) if vy (the facing saved by the activation) != dir, x -= dir; then
 * TransitionLemmState(6Dh).
 */
export function LemmState111IceSlide(w, si) {
  const cx = w.rd16(si + L.x)
  const dx = w.rd16(si + L.y)
  if (TestTerrainBit(w, cx, dx).zf) return TransitionLemmState_thunkA(w, si)
  let bl = (w.rd8(si + L.frame) + 1) & 0xff
  if (s8(bl) >= 8) {
    const vx = u16(w.rd16(si + L.vx) - 1)
    w.wr16(si + L.vx, vx)
    if (vx === 0) {
      const bx = w.rd16(si + L.dir)
      if (w.rd16(si + L.vy) !== bx) w.wr16(si + L.x, u16(cx - bx))
      return TransitionLemmState(w, si, 0x6d)
    }
    bl = 0
  }
  w.wr8(si + L.frame, bl)
  return ScanCollisionAndTransition(w, si, cx, dx, 0)
}

/**
 * LemmState109IceTurn (0x7629-0x7675). No ground -> fall. Frame 4 is held while --vx != 0
 * (then vx = 4 and on), frame 9 likewise (vx = 6); other frames advance. Frame >= 0Eh (signed
 * byte): dir = -dir unless SKATER (80h), TransitionLemmState(6Fh).
 */
export function LemmState109IceTurn(w, si) {
  if (TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y)).zf) return TransitionLemmState_thunkA(w, si)
  let bl = w.rd8(si + L.frame)
  let advance = true
  if (bl === 4 || bl === 9) {
    const vx = u16(w.rd16(si + L.vx) - 1)
    w.wr16(si + L.vx, vx)
    if (vx !== 0) advance = false
    else w.wr16(si + L.vx, bl === 4 ? 4 : 6)
  }
  if (advance) bl = (bl + 1) & 0xff
  w.wr8(si + L.frame, bl)
  if (s8(bl) < 0x0e) return undefined
  if (!(w.rd16(si + L.flags) & ABILITY.SKATER)) w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
  return TransitionLemmState(w, si, 0x6f)
}

/**
 * ActivateSkater (0x8027-0x8058), entry 10. Click: refuse if SKATER (80h) is set, else set it
 * (category 2). Tick: y &= ~7, state 0Ah, vx = -1 (first tick makes it 0), category 1.
 */
export function ActivateSkater(w, si) {
  if (!isTick(w)) {
    const f = w.rd16(si + L.flags)
    if (f & ABILITY.SKATER) return activationRefused(w)
    w.wr16(si + L.flags, f | ABILITY.SKATER)
    setCategory(w, 2)
    return 0
  }
  w.wr16(si + L.y, w.rd16(si + L.y) & 0xfff8)
  w.wr16(si + L.state, 0x0a)
  w.wr16(si + L.vx, 0xffff)
  setCategory(w, 1)
  return 0
}

/** ActivateState111 (0x8906-0x8926): y &= ~7; unless coming from 6Dh, vy = dir; state 6Fh, vx = 2. */
export function ActivateState111(w, si) {
  w.wr16(si + L.y, w.rd16(si + L.y) & 0xfff8)
  if (w.rd16(si + L.state) !== 0x6d) w.wr16(si + L.vy, w.rd16(si + L.dir))
  w.wr16(si + L.state, 0x6f)
  w.wr16(si + L.vx, 2)
  setCategory(w, 1)
  return 0
}

/** ActivateState109 (0x893B-0x894F): y &= ~7, state 6Dh, vx = 6. */
export function ActivateState109(w, si) {
  w.wr16(si + L.y, w.rd16(si + L.y) & 0xfff8)
  w.wr16(si + L.state, 0x6d)
  w.wr16(si + L.vx, 6)
  setCategory(w, 1)
  return 0
}
