/**
 * SKIER: state 30 (skiing), state 135 (airborne), their helpers and activations. The code is
 * a near copy of the ROLLER's (roller.js) with its own helpers; the differences are listed in
 * each routine's comment. Hubs are called by name.
 */
import { L } from '../../record.js'
import { u16, s16, s8 } from '../../world.js'
import { TestTerrainBit } from '../../primitives.js'
import { TransitionLemmState, setCategory } from '../../transition.js'
import {
  abs16, sar16, sarSM, shlSM, ClampVelocityTo50h, ClampVelocityTo5, AlignVxWithFacing, GroundHeightAhead,
  CheckPureLevelCollision, slopeTest, pushHeight, clearHeights,
} from './common.js'
import { airSplat } from './roller.js'

/** VelocityFrameGrid (cs:6B17h is row 0, column 0; 6-byte rows, signed row index). */
const VelocityFrameGrid0 = 0x6b17

/** LemmState30_DispatchThunk (0x65D7): `jmp short` LemmState30SkierTrajectoryMove. */
export const LemmState30_DispatchThunk = (w, si) => LemmState30SkierTrajectoryMove(w, si)

/** SkierInit (0x65D9-0x65F3): RollerInit's copy - gate on scratch2C, then a nested state-30 tick. */
export function SkierInit(w, si) {
  const al = w.rd8(si + L.scratch2C)
  if (al !== 0) return undefined
  w.wr8(si + L.scratch2C, ~al)
  clearHeights(w, si)
  return LemmState30SkierTrajectoryMove(w, si)
}

/**
 * LemmState30SkierTrajectoryMove (0x65F4-0x6775), state 30 per-tick. As
 * LemmState13TrajectoryMoveA except: rise -> state 42h at speed >= 3 (not 4); slope: vx += dy
 * (+1 if negative, and dy = -1 is NOT treated as level), negated unless dir == 1 (roller: dir
 * < 0); level drift toward +-20h by 1 both ways; the tail runs SkierGroundFrame and
 * SkierTrailFromVelocity; the drop path ends with the TransitionLemmState(87h) jump (no frame
 * update, no y+1, no scratch2C reset after it) and takes vx's sign from dir == 1.
 */
export function LemmState30SkierTrajectoryMove(w, si) {
  ClampVelocityTo50h(w, si)
  const ax = sar16(abs16(w.rd16(si + L.vx)), 4)
  const bx = sarSM(w.rd16(si + L.vy), 4)
  let cx = w.rd16(si + L.x)
  let dx = u16(w.rd16(si + L.y) - 1)
  const dx0 = dx
  let di = u16(ax - 1)
  for (;;) {
    const pcx = cx
    const pdx = dx
    const g = GroundHeightAhead(w, si, cx, dx)
    cx = g.cx
    dx = g.dx
    pushHeight(w, si, g.bp)
    const al = SkierSlopeTest(w, si, ax, bx)
    if (al !== 0) {
      w.wr16(si + L.x, pcx)
      w.wr16(si + L.y, pdx)
      if (al === 1) return skierRise_670C(w, si, ax)
      return skierDrop_6738(w, si, di)
    }
    if (CheckPureLevelCollision(w, cx, u16(dx + 1)).cf) {
      w.wr16(si + L.x, cx)
      w.wr16(si + L.y, u16(dx + 1))
      return w.call('CollisionType10Case0', { si })
    }
    di = u16(di - 1)
    if (di & 0x8000) break
  }
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  let d = u16(dx - dx0)
  if (d & 0x8000) { if (s16(d) < -5) d = 0xfffb } else if (s16(d) > 5) d = 5
  w.wr16(si + L.vy, u16(d << 4))
  if (d === 0) {
    const v = w.rd16(si + L.vx)
    if (v & 0x8000) {
      if (v !== 0xffe0) w.wr16(si + L.vx, s16(v) < -0x20 ? u16(v + 1) : u16(v - 1))
    } else if (v !== 0x20) w.wr16(si + L.vx, s16(v) > 0x20 ? u16(v - 1) : u16(v + 1))
  } else {
    if (d & 0x8000) d = u16(d + 1)
    if (w.rd16(si + L.dir) !== 1) d = u16(-d)
    w.wr16(si + L.vx, u16(w.rd16(si + L.vx) + d))
  }
  if (s16(sar16(abs16(w.rd16(si + L.vx)), 4)) < 2) {
    w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
    return TransitionLemmState(w, si, 0)
  }
  return skierTail_66E7(w, si)
}

/** loc_66E7: ClampVelocityTo50h, SkierGroundFrame, y+1, SkierTrailFromVelocity, scratch2C = 0. */
function skierTail_66E7(w, si) {
  ClampVelocityTo50h(w, si)
  SkierGroundFrame(w, si)
  w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
  SkierTrailFromVelocity(w, si)
  w.wr8(si + L.scratch2C, 0)
  return undefined
}

/** loc_670C: rise ahead; speed >= 3 -> y+1, state 42h; else bounce back. */
function skierRise_670C(w, si, ax) {
  if (s16(ax) >= 3) {
    w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
    return TransitionLemmState(w, si, 0x42)
  }
  clearHeights(w, si)
  for (const f of [L.dir, L.vx, L.vy]) w.wr16(si + f, u16(-w.rd16(si + f)))
  return skierTail_66E7(w, si)
}

/** loc_6738: drop ahead -> airborne (state 87h). */
function skierDrop_6738(w, si, di) {
  SkierVelocityFromFixed16(w, si)
  const pvx = w.rd16(si + L.vx)
  const pvy = w.rd16(si + L.vy)
  if (w.rd16(si + L.dir) !== 1) di = u16(-di)
  w.wr16(si + L.vx, di)
  w.wr16(si + L.vy, 0)
  ClampVelocityTo5(w, si)
  w.call('ApplyChainReleaseImpulse', { si, cx: w.rd16(si + L.vx), dx: w.rd16(si + L.vy) })
  SkierAirborne(w, si)
  const cx = AlignVxWithFacing(w, si, pvx)
  w.wr16(si + L.vx, cx)
  w.wr16(si + L.vy, pvy)
  return TransitionLemmState(w, si, 0x87)
}

/** LemmState135SkierAirborne (0x678A): `jmp short` loc_679C (SkierAirborne without its gate). */
export const LemmState135SkierAirborne = (w, si) => skierAirborneTick_679C(w, si)

/** SkierAirborne (0x678C-0x68BB): RollerAirborne's gate (scratch2C, y-1), then loc_679C. */
export function SkierAirborne(w, si) {
  const al = w.rd8(si + L.scratch2C)
  if (al !== 0) return undefined
  w.wr8(si + L.scratch2C, ~al)
  w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
  return skierAirborneTick_679C(w, si)
}

/**
 * loc_679C: as RollerAirborne's tick except: flight tail = SkierAirFrame, y+1,
 * SkierTrailNeutral; head hit keeps vy if >= 0, halved (sar), vx = 0; landing: vx +- 1 by
 * dir == 1 (not dir's sign), y = TraceHitY + 2 (an extra `inc dx`), no ClampVelocityTo50h and
 * no history clearing before SkierInit, and vx = AlignVxWithFacing(the x16 velocity pushed
 * before) - the ProbeX-based vx is again discarded.
 */
function skierAirborneTick_679C(w, si) {
  const t = w.call('BallisticStepTraceRaised', { si, ax: 9 })
  let { cx, dx } = t
  if (t.zf) {
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, dx)
    return skierFlight_67A9(w, si)
  }
  w.call('RefundFallDistance', { si, dx })
  if (t.ax & 0x8000) return skierHeadHit_6895(w, si)
  if (!TestTerrainBit(w, cx, u16(dx - 1)).zf) {
    if (TestTerrainBit(w, cx, u16(dx - 2)).zf) {
      dx = u16(dx - 1)
    } else {
      const ax = w.rd16(si + L.dir)
      if (TestTerrainBit(w, u16(cx - ax), u16(dx - 1)).zf) {
        if (TestTerrainBit(w, u16(cx - ax), dx).zf) {
          // loc_6806: wall bounce
          cx = u16(cx - ax)
          const nd = u16(-w.rd16(si + L.dir))
          w.wr16(si + L.dir, nd)
          if (nd & 0x8000) {
            w.wr16(si + L.vx, u16(-w.rd16(si + L.vx)))
            w.wr16(si + L.vx, sar16(w.rd16(si + L.vx), 1))
          } else {
            w.wr16(si + L.vx, sar16(w.rd16(si + L.vx), 1))
            w.wr16(si + L.vx, u16(-w.rd16(si + L.vx)))
          }
          w.wr16(si + L.x, cx)
          w.wr16(si + L.y, dx)
          return skierFlight_67A9(w, si)
        }
      }
    }
  }
  return skierLand_6827(w, si)
}

/** loc_67A9: SkierAirFrame, y+1, SkierTrailNeutral, scratch2C = 0. */
function skierFlight_67A9(w, si) {
  SkierAirFrame(w, si)
  w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
  SkierTrailNeutral(w, si)
  w.wr8(si + L.scratch2C, 0)
  return undefined
}

/** loc_6827: landing. */
function skierLand_6827(w, si) {
  const cx = w.rd16(w.at.TraceHitXY)
  let dx = w.rd16(w.at.TraceHitXY + 2)
  if (s16(w.rd16(si + L.fallDist)) > 0x63) return airSplat(w, si, cx, dx)
  const vx = w.rd16(si + L.vx)
  w.wr16(si + L.vx, w.rd16(si + L.dir) === 1 ? u16(vx + 1) : u16(vx - 1))
  dx = u16(dx + 1)
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  SkierVelocityToFixed16(w, si)
  const pvx = w.rd16(si + L.vx)
  w.wr16(si + L.vx, u16(u16(w.rd16(w.at.ProbePointXY) - w.rd16(w.at.TraceHitXY)) << 4))
  w.wr16(si + L.vy, 0)
  w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
  SkierInit(w, si)
  const ncx = AlignVxWithFacing(w, si, pvx)
  w.wr16(si + L.vx, ncx)
  w.wr16(si + L.vy, 0)
  TransitionLemmState(w, si, 0x1e)
  return undefined
}

/** loc_6895: head hit - TraceHit position, vx = 0, vy = max(vy, 0) sar 1, state 41h. */
function skierHeadHit_6895(w, si) {
  w.wr16(si + L.x, w.rd16(w.at.TraceHitXY))
  w.wr16(si + L.y, w.rd16(w.at.TraceHitXY + 2))
  w.wr16(si + L.vx, 0)
  if (w.rd16(si + L.vy) & 0x8000) w.wr16(si + L.vy, 0)
  w.wr16(si + L.vy, sar16(w.rd16(si + L.vy), 1))
  return TransitionLemmState(w, si, 0x41)
}

/** SkierVelocityToFixed16 (0x692E-0x6958): identical copy of VelocityToFixed16. */
export function SkierVelocityToFixed16(w, si) {
  w.wr16(si + L.vx, shlSM(w.rd16(si + L.vx), 4))
  w.wr16(si + L.vy, shlSM(w.rd16(si + L.vy), 4))
}

/** SkierVelocityFromFixed16 (0x6959-0x6983): identical copy of VelocityFromFixed16. */
export function SkierVelocityFromFixed16(w, si) {
  w.wr16(si + L.vx, sarSM(w.rd16(si + L.vx), 4))
  w.wr16(si + L.vy, sarSM(w.rd16(si + L.vy), 4))
}

/** SkierSlopeTest (0x69C9-0x6A0B): identical copy of RollerSlopeTest (common.js slopeTest). */
export const SkierSlopeTest = (w, si, ax, bx) => slopeTest(w, si, ax, bx)

/**
 * SkierGroundFrame (0x6A0C-0x6AA3). speed = |vx| >> 4.
 *  - speed < 3 and lean (scratch2E) == 0: frame = (frame+1) & 0Fh.
 *  - speed < 3 and lean != 0: QUIRK - AX is reloaded with the lean word and that is used as
 *    the "speed" below (so the frame is 11h unless the lean word is >= 3); lean cleared.
 *  - base = 3*(max(speed, 3) - 3) + 11h. lean != 0 (only reachable from speed >= 3): frame =
 *    base + lean, lean = 0. Else by vy: vy >> 4 >= 1 -> base-1, lean = -1; vy (sign-magnitude
 *    >> 4) <= -1 -> base+1, lean = 1; otherwise base, lean = 0.
 */
export function SkierGroundFrame(w, si) {
  const bl0 = w.rd8(si + L.frame)
  let ax = sar16(abs16(w.rd16(si + L.vx)), 4)
  if (s16(ax) < 3) {
    ax = w.rd16(si + L.scratch2E)
    if (ax === 0) {
      w.wr8(si + L.frame, (bl0 + 1) & 0x0f)
      return
    }
    w.wr16(si + L.scratch2E, 0)
  }
  if (s16(ax) < 3) ax = 3
  ax = u16(ax - 3)
  let bx = u16(u16(ax * 4) - ax + 0x11)
  const lean = w.rd16(si + L.scratch2E)
  if (lean !== 0) {
    bx = u16(bx + lean)
  } else {
    const vy = w.rd16(si + L.vy)
    if (vy !== 0) {
      if (!(vy & 0x8000)) {
        if (s16(sar16(vy, 4)) >= 1) {
          w.wr16(si + L.scratch2E, 0xffff)
          w.wr8(si + L.frame, bx - 1)
          return
        }
      } else if (s16(sarSM(vy, 4)) <= -1) {
        w.wr16(si + L.scratch2E, 1)
        w.wr8(si + L.frame, bx + 1)
        return
      }
    }
  }
  w.wr16(si + L.scratch2E, 0)
  w.wr8(si + L.frame, bx)
}

/** SkierAirFrame (0x6AA4-0x6AC6): frame = 3*(max(|vx|, 3) - 3) + 10h (pixel vx). */
export function SkierAirFrame(w, si) {
  let ax = abs16(w.rd16(si + L.vx))
  if (s16(ax) < 3) ax = 3
  ax = u16(ax - 3)
  w.wr8(si + L.frame, u16(ax * 4) - ax + 0x10)
}

/**
 * SkierTrailFromVelocity (0x6AC7-0x6AF8): scratch38 = sign-extended
 * VelocityFrameGrid[|vx|>>4 + 6*(vy>>4 sign-magnitude)] (cs:6B17h + index, 16-bit wrap).
 */
export function SkierTrailFromVelocity(w, si) {
  const bx = sar16(abs16(w.rd16(si + L.vx)), 4)
  let ax = sarSM(w.rd16(si + L.vy), 4)
  ax = u16(ax << 1)
  ax = u16(ax + u16(ax << 1))
  w.wr16(si + L.scratch38, u16(s8(w.cs8(u16(bx + ax + VelocityFrameGrid0)))))
}

/** SkierTrailNeutral (0x6B3B-0x6B40): scratch38 = 5. */
export function SkierTrailNeutral(w, si) {
  w.wr16(si + L.scratch38, 5)
}

/**
 * ActivateSkier (0x833A-0x8373), entry 30: scratch2C byte = 0, state 1Eh; unless the old state
 * was 87h: vx = +-20h (negated unless dir == 1), vy = 0, scratch30..scratch38 cleared. Always
 * category 1 - unlike its twin ActivateRoller, which returns category 0 when resuming from 88h.
 */
export function ActivateSkier(w, si) {
  w.wr8(si + L.scratch2C, 0)
  const ax = w.rd16(si + L.state)
  w.wr16(si + L.state, 0x1e)
  if (ax !== 0x87) {
    w.wr16(si + L.vx, 0x20)
    if (w.rd16(si + L.dir) !== 1) w.wr16(si + L.vx, u16(-w.rd16(si + L.vx)))
    w.wr16(si + L.vy, 0)
    clearHeights(w, si)
    w.wr16(si + L.scratch38, 0)
  }
  setCategory(w, 1)
  return 0
}

/**
 * ActivateState135SkierLaunch (0x8374-0x838F), entry 135: scratch2C byte = 0, state 87h,
 * ClampVelocityTo5, ApplyChainReleaseImpulse(vx, vy), category 0.
 */
export function ActivateState135SkierLaunch(w, si) {
  w.wr8(si + L.scratch2C, 0)
  w.wr16(si + L.state, 0x87)
  ClampVelocityTo5(w, si)
  w.call('ApplyChainReleaseImpulse', { si, cx: w.rd16(si + L.vx), dx: w.rd16(si + L.vy) })
  setCategory(w, 0)
  return 0
}
