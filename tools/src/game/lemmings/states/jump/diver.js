/** State 35 (DIVER) and its activation. */
import { L, ABILITY } from '../../record.js'
import { u16, s8, s16 } from '../../world.js'
import { TransitionLemmState, setCategory } from '../../transition.js'
import { LandingTail_7572 } from '../fall.js'
import { solid, ballisticStepTrace, refundFallDistance, applyImpulse } from './common.js'

const FRAME_SEQ_A = 0x6d9b // LemmState35FrameSeqA, FF-terminated
const FRAME_SEQ_B = 0x6dab // LemmState35FrameSeqB (RUNNER)

/**
 * LemmState35 (0x6D2C-0x6D9A). Frame from the sequence at scratch2C (0FFh holds the frame and
 * the cursor); without RUNNER nothing moves while frame <= 2 (signed). BallisticStepTrace with
 * body height 0: reached -> keep the point; blocked (either end) -> RefundFallDistance, position
 * TraceHitXY + (0, 1); solid there -> loc_7572 (42h/5Eh), else vx = (-vx) >> 2, vy >>= 1,
 * state 41h.
 */
export function LemmState35(w, si) {
  const ax = w.rd16(si + L.scratch2C)
  const di = u16((w.rd16(si + L.flags) & ABILITY.RUNNER ? FRAME_SEQ_B : FRAME_SEQ_A) + ax)
  const bl = w.cs8(di)
  if (bl !== 0xff) {
    w.wr8(si + L.frame, bl)
    w.wr16(si + L.scratch2C, u16(ax + 1))
  }
  if (!(w.rd16(si + L.flags) & ABILITY.RUNNER) && s8(w.rd8(si + L.frame)) <= 2) return undefined
  const r = ballisticStepTrace(w, si, 0)
  if (r.zf) {
    w.wr16(si + L.x, r.cx)
    w.wr16(si + L.y, r.dx)
    return undefined
  }
  refundFallDistance(w, si, r.dx)
  const cx = w.rd16(w.at.TraceHitXY)
  const dx = u16(w.rd16(w.at.TraceHitXY + 2) + 1)
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  if (solid(w, cx, dx)) return LandingTail_7572(w, si)
  w.wr16(si + L.vx, u16(s16(u16(-w.rd16(si + L.vx))) >> 2))
  w.wr16(si + L.vy, u16(s16(w.rd16(si + L.vy)) >> 1))
  return TransitionLemmState(w, si, 0x41)
}

/**
 * ActivateDiver (0x845D-0x8491), entry 35: state 23h, scratch2C = 0, x += 3 (facing exactly +1)
 * or -3 (any other facing), impulse (+-2,-2) / RUNNER (+-3,-3) - negated unless facing is +1;
 * category 1.
 */
export function ActivateDiver(w, si) {
  w.wr16(si + L.state, 0x23)
  w.wr16(si + L.scratch2C, 0)
  let cx = 2
  let dx = 0xfffe
  if (w.rd16(si + L.flags) & ABILITY.RUNNER) { cx = 3; dx = 0xfffd }
  w.wr16(si + L.x, u16(w.rd16(si + L.x) + 3))
  if (w.rd16(si + L.dir) !== 1) {
    cx = -cx
    w.wr16(si + L.x, u16(w.rd16(si + L.x) - 6))
  }
  applyImpulse(w, si, cx, dx)
  setCategory(w, 1)
  return 0
}
