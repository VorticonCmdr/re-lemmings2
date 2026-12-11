/**
 * ROLLER: state 13 (rolling, 1/16-px velocity in vx/vy), state 136 (airborne), their helpers
 * and activations. Hubs (BallisticStepTraceRaised, RefundFallDistance, ApplyChainReleaseImpulse,
 * CollisionType10Case0) are called by name.
 */
import { L } from '../../record.js'
import { u16, s16 } from '../../world.js'
import { TestTerrainBit } from '../../primitives.js'
import { TransitionLemmState, setCategory } from '../../transition.js'
import {
  abs16, sar16, sarSM, shlSM, ClampVelocityTo50h, ClampVelocityTo5, AlignVxWithFacing, GroundHeightAhead,
  CheckPureLevelCollision, slopeTest, pushHeight, clearHeights,
} from './common.js'

/** SpeedPhaseStepTable (cs:5901h): 9 words, indexed by max speed (unbounded: larger reads code). */
const SpeedPhaseStepTable = 0x5901

/** LemmState13_DispatchThunk (0x5534): `jmp short` LemmState13TrajectoryMoveA. */
export const LemmState13_DispatchThunk = (w, si) => LemmState13TrajectoryMoveA(w, si)

/**
 * RollerInit (0x5536-0x5550): returns at once if byte scratch2C != 0; else sets it to FFh,
 * zeroes the height history and FALLS THROUGH into LemmState13TrajectoryMoveA, i.e. runs a
 * whole roller tick (nested inside RollerAirborne's landing, 0x57CE).
 */
export function RollerInit(w, si) {
  const al = w.rd8(si + L.scratch2C)
  if (al !== 0) return undefined
  w.wr8(si + L.scratch2C, ~al)
  clearHeights(w, si)
  return LemmState13TrajectoryMoveA(w, si)
}

/**
 * LemmState13TrajectoryMoveA (0x5551-0x56E1), state 13 per-tick.
 * speed = |vx| >> 4 after ClampVelocityTo50h; BX = vy >> 4 (sign-magnitude). From (x, y-1),
 * max(1, speed) steps: GroundHeightAhead, height pushed into the history, RollerSlopeTest
 * (AX = speed, BX = vy>>4):
 *  - 1 (rise): x, y = the position BEFORE this step; speed >= 4 -> y+1, state 42h; else
 *    history cleared, dir/vx/vy negated, frame/y+1 tail (loc_564A).
 *  - FFh (drop): x, y = position before the step; vx/vy /16; vx = remaining step count DI
 *    (signed by dir), vy = 0, ClampVelocityTo5, ApplyChainReleaseImpulse, RollerAirborne, then
 *    vx/vy = the /16 values (vx sign = facing), TransitionLemmState(88h) - whatever
 *    RollerAirborne did -, RollerFrameFromSpeed, y+1, scratch2C = 0.
 *  - level: exit cell below (CheckPureLevelCollision at y+1) -> x, y+1, CollisionType10Case0.
 * After the steps: dy = y - start, clamped +-5, vy = dy*16; dy 0 or -1 -> vx drifts toward
 * +-30h (+-2 below, -+1 above); else vx += dy (+2 if negative), negated when facing left.
 * Then |vx| >> 4 < 2 -> y+1, walker; else ClampVelocityTo50h, RollerFrameFromFixedSpeed, y+1,
 * scratch2C = 0.
 */
export function LemmState13TrajectoryMoveA(w, si) {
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
    const al = slopeTest(w, si, ax, bx)
    if (al !== 0) {
      w.wr16(si + L.x, pcx)
      w.wr16(si + L.y, pdx)
      if (al === 1) return rollerRise_566C(w, si, ax)
      return rollerDrop_5698(w, si, di)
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
  if (d === 0 || d === 0xffff) {
    const v = w.rd16(si + L.vx)
    if (v & 0x8000) {
      if (v !== 0xffd0) w.wr16(si + L.vx, s16(v) < -0x30 ? u16(v + 1) : u16(v - 2))
    } else if (v !== 0x30) w.wr16(si + L.vx, s16(v) > 0x30 ? u16(v - 1) : u16(v + 2))
  } else {
    if (d & 0x8000) d = u16(d + 2)
    if (w.rd16(si + L.dir) & 0x8000) d = u16(-d)
    w.wr16(si + L.vx, u16(w.rd16(si + L.vx) + d))
  }
  if (s16(sar16(abs16(w.rd16(si + L.vx)), 4)) < 2) {
    w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
    return TransitionLemmState(w, si, 0)
  }
  return rollerTail_564A(w, si)
}

/** loc_564A: ClampVelocityTo50h, RollerFrameFromFixedSpeed, y+1, scratch2C byte = 0. */
function rollerTail_564A(w, si) {
  ClampVelocityTo50h(w, si)
  RollerFrameFromFixedSpeed(w, si)
  w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
  w.wr8(si + L.scratch2C, 0)
  return undefined
}

/** loc_566C: rise ahead. AX = speed (the asm header's ">= 4 px" is the speed, not a height). */
function rollerRise_566C(w, si, ax) {
  if (s16(ax) >= 4) {
    w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
    return TransitionLemmState(w, si, 0x42)
  }
  clearHeights(w, si)
  for (const f of [L.dir, L.vx, L.vy]) w.wr16(si + f, u16(-w.rd16(si + f)))
  return rollerTail_564A(w, si)
}

/** loc_5698: drop ahead -> airborne (state 88h). DI = remaining step counter. */
function rollerDrop_5698(w, si, di) {
  VelocityFromFixed16(w, si)
  const pvx = w.rd16(si + L.vx)
  const pvy = w.rd16(si + L.vy)
  if (w.rd16(si + L.dir) & 0x8000) di = u16(-di)
  w.wr16(si + L.vx, di)
  w.wr16(si + L.vy, 0)
  ClampVelocityTo5(w, si)
  w.call('ApplyChainReleaseImpulse', { si, cx: w.rd16(si + L.vx), dx: w.rd16(si + L.vy) })
  RollerAirborne(w, si)
  const cx = AlignVxWithFacing(w, si, pvx)
  w.wr16(si + L.vy, pvy)
  w.wr16(si + L.vx, cx)
  TransitionLemmState(w, si, 0x88)
  RollerFrameFromSpeed(w, si)
  w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
  w.wr8(si + L.scratch2C, 0)
  return undefined
}

/** LemmState136RollerAirborne (0x56E2): `jmp short` loc_56F4 (RollerAirborne without its gate). */
export const LemmState136RollerAirborne = (w, si) => rollerAirborneTick_56F4(w, si)

/**
 * RollerAirborne (0x56E4-0x5810): byte scratch2C != 0 -> return; else scratch2C = FFh, y-1,
 * then the per-tick part (loc_56F4).
 */
export function RollerAirborne(w, si) {
  const al = w.rd8(si + L.scratch2C)
  if (al !== 0) return undefined
  w.wr8(si + L.scratch2C, ~al)
  w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
  return rollerAirborneTick_56F4(w, si)
}

/**
 * loc_56F4: BallisticStepTraceRaised (body 9). Reached -> x, y, then y+1,
 * RollerFrameFromSpeed, scratch2C = 0. Blocked: RefundFallDistance; head (AX < 0) -> TraceHit
 * position, vx = vy = 0, state 41h. Feet: (cx, dy-1) free -> land; (cx, dy-2) free -> land
 * 1 px higher; (cx-dir, dy-1) solid -> land at TraceHit; (cx-dir, dy) free -> wall bounce
 * (x = cx-dir, dir negated, vx halved (sar) and negated - order depends on the new dir's sign);
 * else land at cx-dir. Landing (loc_577C): position = TraceHitXY (the CX/DX chosen above are
 * dropped); fallDist > 63h -> y+1, state 5Eh (the 42h branch at 0x57EC is unreachable); else
 * vx +- 1 by facing sign, VelocityToFixed16, vx = (ProbeX - TraceHitX) << 4, vy = 0,
 * ClampVelocityTo50h, y+1, history cleared, RollerInit (which runs a nested state-13 tick when
 * scratch2C is 0, i.e. on state-136 ticks), then vx = the x16 velocity pushed before (the
 * clamped ProbeX-based vx is discarded), vy = 0, TransitionLemmState(0Dh).
 */
function rollerAirborneTick_56F4(w, si) {
  const t = w.call('BallisticStepTraceRaised', { si, ax: 9 })
  let { cx, dx } = t
  if (t.zf) {
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, dx)
    return rollerFlight_5701(w, si)
  }
  w.call('RefundFallDistance', { si, dx })
  if (t.ax & 0x8000) return airHeadHit(w, si)
  if (!TestTerrainBit(w, cx, u16(dx - 1)).zf) {
    if (TestTerrainBit(w, cx, u16(dx - 2)).zf) {
      dx = u16(dx - 1)
    } else {
      const ax = w.rd16(si + L.dir)
      if (TestTerrainBit(w, u16(cx - ax), u16(dx - 1)).zf) {
        if (TestTerrainBit(w, u16(cx - ax), dx).zf) {
          // loc_575B: wall bounce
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
          return rollerFlight_5701(w, si)
        }
      }
    }
  }
  return rollerLand_577C(w, si)
}

/** loc_5701: y+1, RollerFrameFromSpeed, scratch2C = 0. */
function rollerFlight_5701(w, si) {
  w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
  RollerFrameFromSpeed(w, si)
  w.wr8(si + L.scratch2C, 0)
  return undefined
}

const traceHit = (w) => ({ cx: w.rd16(w.at.TraceHitXY), dx: w.rd16(w.at.TraceHitXY + 2) })

/** loc_57E0 / loc_687F: splat landing (fallDist > 63h always here, so 42h is never chosen). */
export function airSplat(w, si, cx, dx) {
  dx = u16(dx + 1)
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  return TransitionLemmState(w, si, s16(w.rd16(si + L.fallDist)) > 0x63 ? 0x5e : 0x42)
}

/** loc_577C: landing. */
function rollerLand_577C(w, si) {
  const { cx, dx } = traceHit(w)
  if (s16(w.rd16(si + L.fallDist)) > 0x63) return airSplat(w, si, cx, dx)
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  const vx = w.rd16(si + L.vx)
  w.wr16(si + L.vx, w.rd16(si + L.dir) & 0x8000 ? u16(vx - 1) : u16(vx + 1))
  VelocityToFixed16(w, si)
  const pvx = w.rd16(si + L.vx)
  w.wr16(si + L.vx, u16(u16(w.rd16(w.at.ProbePointXY) - w.rd16(w.at.TraceHitXY)) << 4))
  w.wr16(si + L.vy, 0)
  ClampVelocityTo50h(w, si)
  w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
  clearHeights(w, si)
  RollerInit(w, si)
  w.wr16(si + L.vy, 0)
  w.wr16(si + L.vx, pvx)
  return TransitionLemmState(w, si, 0x0d)
}

/** loc_57F6: head hit - TraceHit position, vx = vy = 0, state 41h. */
function airHeadHit(w, si) {
  const { cx, dx } = traceHit(w)
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  w.wr16(si + L.vx, 0)
  w.wr16(si + L.vy, 0)
  return TransitionLemmState(w, si, 0x41)
}

/** VelocityToFixed16 (0x5811-0x583B): vx, vy x16 (sign-magnitude shl 4). */
export function VelocityToFixed16(w, si) {
  w.wr16(si + L.vx, shlSM(w.rd16(si + L.vx), 4))
  w.wr16(si + L.vy, shlSM(w.rd16(si + L.vy), 4))
}

/** VelocityFromFixed16 (0x583C-0x5866): vx, vy /16 (sign-magnitude sar 4, rounds toward 0). */
export function VelocityFromFixed16(w, si) {
  w.wr16(si + L.vx, sarSM(w.rd16(si + L.vx), 4))
  w.wr16(si + L.vy, sarSM(w.rd16(si + L.vy), 4))
}

/** RollerSlopeTest (0x5867-0x58A9): see slopeTest (common.js). Returns the AL value; ZF = (AL == 0), SF = AL bit 7. */
export const RollerSlopeTest = (w, si, ax, bx) => slopeTest(w, si, ax, bx)

/** RollerFrameFromFixedSpeed (0x58AA-0x58D1): frame (unsigned) <= 2 -> +1; else AdvanceRollFrame(|vx|>>4, |vy|>>4). */
export function RollerFrameFromFixedSpeed(w, si) {
  const bl = w.rd8(si + L.frame)
  if (bl <= 2) {
    w.wr8(si + L.frame, bl + 1)
    return
  }
  AdvanceRollFrame(w, si, sar16(abs16(w.rd16(si + L.vx)), 4), sar16(abs16(w.rd16(si + L.vy)), 4))
}

/** RollerFrameFromSpeed (0x58D2-0x58E5): AdvanceRollFrame(|vx|, |vy|). */
export function RollerFrameFromSpeed(w, si) {
  AdvanceRollFrame(w, si, abs16(w.rd16(si + L.vx)), abs16(w.rd16(si + L.vy)))
}

/**
 * AdvanceRollFrame (0x58E6-0x5900): BX = max(BX, AX) (unsigned); frame byte +=
 * SpeedPhaseStepTable[BX] (cs:[2*BX + 5901h], 16-bit wrap); unsigned >= 13h -> -10h.
 * Speeds above 8 read past the table into code (w.code is the bound, relocated segment, so the
 * JS reads the same bytes as the game). Real speeds stay <= 8 (ClampVelocityTo5 /
 * ApplyChainReleaseImpulse clamp them); the same applies to LemmState10FrameTable and
 * VelocityFrameGrid.
 */
export function AdvanceRollFrame(w, si, bx, ax) {
  if (bx < ax) bx = ax
  let al = (w.rd8(si + L.frame) + w.cs16(u16(u16(bx << 1) + SpeedPhaseStepTable))) & 0xff
  if (al >= 0x13) al = (al - 0x10) & 0xff
  w.wr8(si + L.frame, al)
}

/**
 * ActivateRoller (0x80B5-0x8101), entry 13: scratch2C byte = 0, state 0Dh. Old state 88h:
 * history cleared, category 0. Else vx = +-40h (sign of dir), vy = 0, history cleared,
 * category 1.
 */
export function ActivateRoller(w, si) {
  w.wr8(si + L.scratch2C, 0)
  const ax = w.rd16(si + L.state)
  w.wr16(si + L.state, 0x0d)
  if (ax === 0x88) {
    clearHeights(w, si)
    setCategory(w, 0)
    return 0
  }
  w.wr16(si + L.vx, 0x40)
  if (w.rd16(si + L.dir) & 0x8000) w.wr16(si + L.vx, u16(-w.rd16(si + L.vx)))
  w.wr16(si + L.vy, 0)
  clearHeights(w, si)
  setCategory(w, 1)
  return 0
}

/**
 * ActivateState136RollerLaunch (0x8102-0x811D), entry 136: state 88h, scratch2C byte = 0,
 * ClampVelocityTo5, ApplyChainReleaseImpulse(vx, vy), category 0.
 */
export function ActivateState136RollerLaunch(w, si) {
  w.wr16(si + L.state, 0x88)
  w.wr8(si + L.scratch2C, 0)
  ClampVelocityTo5(w, si)
  w.call('ApplyChainReleaseImpulse', { si, cx: w.rd16(si + L.vx), dx: w.rd16(si + L.vy) })
  setCategory(w, 0)
  return 0
}
