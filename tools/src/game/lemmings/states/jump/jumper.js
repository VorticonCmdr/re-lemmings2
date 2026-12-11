/** State 1 (JUMPER) and its activation; the flight/landing tails reused by states 44 and 134. */
import { L, ABILITY } from '../../record.js'
import { u16, s16 } from '../../world.js'
import { ScanColumnUpForTerrain } from '../../primitives.js'
import {
  TransitionLemmState, ActivateState65Airborne, setCategory, DivertIfRockClimber, DivertIfClimber, DivertIfSlider,
} from '../../transition.js'
import { TryAttachLemmingToChain } from '../fall.js'
import { solid, ballisticStepTraceRaised, refundFallDistance, applyImpulse } from './common.js'

const FRAME_SEQ_A = 0x4f48 // LemmState01FrameSeqA: 00 00 01 02 03 04 FF
const FRAME_SEQ_B = 0x4f4f // LemmState01FrameSeqB (RUNNER): 00 00 00 00 01 02 03 03 04 FF

/**
 * LemmState01AnimDispatch (PROCESS 0x4F11-0x4F47, tails 0x4F59-0x5029).
 * scratch2C += 1 indexes the frame sequence; a negative byte holds the previous entry (and
 * scratch2C steps back). Then BallisticStepTraceRaised (body 9): reached -> loc_4F74; blocked ->
 * RefundFallDistance, head hit -> loc_4F59, feet hit -> loc_4F93.
 * Quirk kept: the index is the full 16-bit scratch2C, so a stray value reads code bytes.
 */
export function LemmState01AnimDispatch(w, si) {
  const ax = u16(w.rd16(si + L.scratch2C) + 1)
  w.wr16(si + L.scratch2C, ax)
  let di = w.rd16(si + L.flags) & ABILITY.RUNNER ? FRAME_SEQ_B : FRAME_SEQ_A
  di = u16(di + ax)
  let bl = w.cs8(di)
  if (bl & 0x80) {
    di = u16(di - 1)
    w.wr16(si + L.scratch2C, u16(w.rd16(si + L.scratch2C) - 1))
    bl = w.cs8(di)
  }
  w.wr8(si + L.frame, bl)
  const r = ballisticStepTraceRaised(w, si, 9)
  if (r.zf) return LemmState01Flight_4F74(w, si, r.cx, r.dx)
  refundFallDistance(w, si, r.dx)
  if (r.ax & 0x8000) return LemmState01HeadHit_4F59(w, si)
  return LemmState01FeetHit_4F93(w, si, r.cx, r.dx)
}

/** loc_4F59 (0x4F59-0x4F73): head hit - stop at TraceHitXY, velocity 0, state 41h. */
export function LemmState01HeadHit_4F59(w, si) {
  w.wr16(si + L.x, w.rd16(w.at.TraceHitXY))
  w.wr16(si + L.y, w.rd16(w.at.TraceHitXY + 2))
  w.wr16(si + L.vx, 0)
  w.wr16(si + L.vy, 0)
  return TransitionLemmState(w, si, 0x41)
}

/**
 * loc_4F74 (0x4F74-0x4F82, 0x4F8D-0x4F92): free flight - keep the point; fallDist > 27h (signed)
 * -> state 41h, else TryAttachLemmingToChain. (0x4F83-0x4F8C, which zeroes the velocity first,
 * is unreferenced.)
 */
export function LemmState01Flight_4F74(w, si, cx, dx) {
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  if (s16(w.rd16(si + L.fallDist)) > 0x27) return TransitionLemmState(w, si, 0x41)
  TryAttachLemmingToChain(w, si)
  return undefined
}

/**
 * loc_4F93 (0x4F93-0x5029): feet hit at (cx, dx). Free above -> land there; a 1-px lip -> land
 * 1 px higher; else looks behind (x - dir): solid at dy-1 -> land at TraceHitXY; solid at dy ->
 * land 1 px back; free -> a wall: DivertIfRockClimber/Climber/Slider, else x -= dir, turn, and
 * vx = -(vx >> 1) (now facing right) / (-vx) >> 1 (now facing left).
 * Landing (loc_500A): fallDist <= 40h -> WALKER, <= 63h -> 42h, else 5Eh (unsigned).
 */
export function LemmState01FeetHit_4F93(w, si, cx, dx) {
  if (!solid(w, cx, dx - 1)) return land_500A(w, si, cx, dx)
  if (!solid(w, cx, dx - 2)) return land_500A(w, si, cx, u16(dx - 1))
  const dir = w.rd16(si + L.dir)
  if (solid(w, cx - dir, dx - 1)) {
    return land_500A(w, si, w.rd16(w.at.TraceHitXY), w.rd16(w.at.TraceHitXY + 2))
  }
  if (solid(w, cx - dir, dx)) {
    cx = u16(cx - dir)
    return land_500A(w, si, cx, dx)
  }
  // loc_4FE4
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  if (DivertIfRockClimber(w, si)) return undefined
  if (DivertIfClimber(w, si)) return undefined
  if (DivertIfSlider(w, si)) return undefined
  w.wr16(si + L.x, u16(w.rd16(si + L.x) - w.rd16(si + L.dir)))
  const nd = u16(-w.rd16(si + L.dir))
  w.wr16(si + L.dir, nd)
  const vx = w.rd16(si + L.vx)
  if (nd & 0x8000) w.wr16(si + L.vx, u16(s16(u16(-vx)) >> 1))
  else w.wr16(si + L.vx, u16(-(s16(vx) >> 1)))
  return undefined
}

/** loc_500A (0x500A-0x5029). `mov bl,N` (BH not cleared) - harmless, see the veto. */
function land_500A(w, si, cx, dx) {
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  const f = w.rd16(si + L.fallDist)
  return TransitionLemmState(w, si, f <= 0x40 ? 0 : f <= 0x63 ? 0x42 : 0x5e)
}

/**
 * ActivateJumper (0x7EAA-0x7EFE), SkillActivationTable entry 1. Terrain in the 10 px above the
 * feet -> tail jump to ActivateState65Airborne. Else y -= 1 (2 from state 1Fh), state 1,
 * scratch2C = -1, impulse (+-3,-3) / RUNNER (+-4,-4), FX 31h, category 1. No ProcessBusy test.
 */
export function ActivateJumper(w, si) {
  const r = ScanColumnUpForTerrain(w, w.rd16(si + L.x), w.rd16(si + L.y), 9, 0xffff)
  if (!r.zf) return ActivateState65Airborne(w, si)
  if (w.rd16(si + L.state) === 0x1f) w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
  w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
  w.wr16(si + L.state, 1)
  w.wr16(si + L.scratch2C, 0xffff)
  let cx = 3
  let dx = 0xfffd
  if (w.rd16(si + L.flags) & ABILITY.RUNNER) { cx = 4; dx = 0xfffc }
  if (w.rd16(si + L.dir) & 0x8000) cx = -cx
  applyImpulse(w, si, cx, dx)
  w.wr16(w.at.FXNumber, 0x31)
  setCategory(w, 1)
  return 0
}
