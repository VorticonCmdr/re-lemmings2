/** HOPPER: state 9 (crouch), state 134 (hop in flight), their activations, StartHopImpulse. */
import { L, ABILITY } from '../../record.js'
import { u16, s8, s16 } from '../../world.js'
import { ScanColumnUpForTerrain } from '../../primitives.js'
import {
  TransitionLemmState, TransitionLemmState_thunkA, setCategory, isTick, activationRefused,
  DivertIfRockClimber, DivertIfClimber, DivertIfSlider,
} from '../../transition.js'
import { LandingTail_7572 } from '../fall.js'
import { solid, ballisticStepTrace, refundFallDistance, applyImpulse } from './common.js'
import { LemmState01Flight_4F74, LemmState01HeadHit_4F59 } from './jumper.js'

const FRAME_SEQ_134 = 0x54bd // LemmState134FrameSeq: 01 02 03 03 03 04 FF

/**
 * LemmState09ShortWait (0x53DC-0x53FC): no terrain at the feet -> fall; frame + 1 (signed byte
 * compare) reaching 3 -> TransitionLemmState(86h).
 */
export function LemmState09ShortWait(w, si) {
  if (!solid(w, w.rd16(si + L.x), w.rd16(si + L.y))) return TransitionLemmState_thunkA(w, si)
  const bl = (w.rd8(si + L.frame) + 1) & 0xff
  if (s8(bl) >= 3) return TransitionLemmState(w, si, 0x86)
  w.wr8(si + L.frame, bl)
  return undefined
}

/** StartHopImpulse (0x53FD-0x5413): scratch2E = -1, ApplyChainReleaseImpulse(+-2, -3) (tail jump). */
export function StartHopImpulse(w, si) {
  w.wr16(si + L.scratch2E, 0xffff)
  applyImpulse(w, si, w.rd16(si + L.dir) & 0x8000 ? -2 : 2, 0xfffd)
}

/**
 * LemmState134HopAirborne (0x5414-0x54BC). Frame from LemmState134FrameSeq[scratch2E + 1]
 * (held at a negative byte). BallisticStepTrace body 9: reached -> loc_4F74 (state 1's flight
 * tail), head hit -> loc_4F59. Feet hit: lands at the point or 1 px up, or (looking behind,
 * x - dir) at the point when dy-1 is solid behind - unlike state 1, which takes TraceHitXY there -
 * or 1 px back when dy is solid behind; landing: fallDist > 63h (signed) -> loc_7572 (42h/5Eh),
 * else HOPPER (9) again. A wall: Divert*, then x = point - dir, vy >>= 1, turn, vx quartered and
 * negated (rounding as the shifts fall).
 */
export function LemmState134HopAirborne(w, si) {
  let bx = u16(w.rd16(si + L.scratch2E) + 1)
  let al = w.cs8(u16(bx + FRAME_SEQ_134))
  if (al & 0x80) {
    bx = u16(bx - 1)
    al = w.cs8(u16(bx + FRAME_SEQ_134))
  }
  w.wr8(si + L.frame, al)
  w.wr16(si + L.scratch2E, bx)
  const r = ballisticStepTrace(w, si, 9)
  if (r.zf) return LemmState01Flight_4F74(w, si, r.cx, r.dx)
  refundFallDistance(w, si, r.dx)
  if (r.ax & 0x8000) return LemmState01HeadHit_4F59(w, si)
  let { cx, dx } = r
  if (!solid(w, cx, dx - 1)) return land_5459(w, si, cx, dx)
  if (!solid(w, cx, dx - 2)) return land_5459(w, si, cx, u16(dx - 1))
  // loc_546D
  const dir = w.rd16(si + L.dir)
  if (solid(w, cx - dir, dx - 1)) return land_5459(w, si, cx, dx)
  if (solid(w, cx - dir, dx)) return land_5459(w, si, u16(cx - dir), dx)
  // loc_548B
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  if (DivertIfRockClimber(w, si)) return undefined
  if (DivertIfClimber(w, si)) return undefined
  if (DivertIfSlider(w, si)) return undefined
  cx = u16(cx - w.rd16(si + L.dir))
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  w.wr16(si + L.vy, u16(s16(w.rd16(si + L.vy)) >> 1))
  const nd = u16(-w.rd16(si + L.dir))
  w.wr16(si + L.dir, nd)
  const vx = w.rd16(si + L.vx)
  if (nd & 0x8000) w.wr16(si + L.vx, u16(s16(u16(-vx)) >> 2))
  else w.wr16(si + L.vx, u16(-(s16(vx) >> 2)))
  return undefined
}

/** loc_5459 (0x5459-0x546C) */
function land_5459(w, si, cx, dx) {
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  if (s16(w.rd16(si + L.fallDist)) > 0x63) return LandingTail_7572(w, si)
  return TransitionLemmState(w, si, 9)
}

/**
 * ActivateHopper (0x7FFA-0x8026), entry 9: from state 86h -> state 9, category 1. Else terrain
 * in the 10 px above the feet refuses (category 0, CF); clear -> ActivateState134. No
 * ProcessBusy test.
 */
export function ActivateHopper(w, si, dx) {
  if (w.rd16(si + L.state) === 0x86) {
    w.wr16(si + L.state, 9)
    setCategory(w, 1)
    return 0
  }
  const r = ScanColumnUpForTerrain(w, w.rd16(si + L.x), w.rd16(si + L.y), 9, 0xffff)
  if (!r.zf) return activationRefused(w)
  return ActivateState134(w, si, dx)
}

/**
 * ActivateState134 (0x8B4F-0x8B94), entry 134: state 86h, scratch2E = -1; solid pixel ahead
 * (x + dir at y-1 in a tick, at y from a click) -> x -= dir; StartHopImpulse; category 1.
 */
export function ActivateState134(w, si) {
  w.wr16(si + L.state, 0x86)
  w.wr16(si + L.scratch2E, 0xffff)
  const x = w.rd16(si + L.x)
  const dir = w.rd16(si + L.dir)
  const y = isTick(w) ? u16(w.rd16(si + L.y) - 1) : w.rd16(si + L.y)
  if (solid(w, x + dir, y)) w.wr16(si + L.x, u16(x - dir))
  StartHopImpulse(w, si)
  setCategory(w, 1)
  return 0
}
