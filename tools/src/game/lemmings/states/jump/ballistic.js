/** State 65 (ballistic flight; activation 65 is core's ActivateState65Airborne). */
import { L, ABILITY } from '../../record.js'
import { u16, s16 } from '../../world.js'
import { TransitionLemmState, TransitionLemmState_thunkA } from '../../transition.js'
import { LandingTail_7572 } from '../fall.js'
import { solid, ballisticStepTrace, refundFallDistance } from './common.js'

/**
 * LemmState65Ballistic (0x7488-0x7502, feet-hit tail 0x7503-0x7571, landing loc_7572 in
 * fall.js). Frame cycles 0..7. BallisticStepTrace body 9:
 *  - reached: keep the point; rising -> done; |vx| < 2 (signed, so vx = 8000h counts as small)
 *    -> FLOATER (400h) state 16h, else PARACHUTER (100h) state 28h.
 *  - blocked: RefundFallDistance, position = point reached; feet hit -> loc_7503; head hit:
 *    TraceHitXY; when its x equals ProbePointX the lemming is put 1 px lower and, if that is
 *    ProbePointY, falls (thunkA) - else back up; velocity 0 (both the aligned and the other case).
 */
export function LemmState65Ballistic(w, si) {
  w.wr8(si + L.frame, (w.rd8(si + L.frame) + 1) & 7)
  const r = ballisticStepTrace(w, si, 9)
  if (r.zf) {
    w.wr16(si + L.x, r.cx)
    w.wr16(si + L.y, r.dx)
    if (w.rd16(si + L.vy) & 0x8000) return undefined
    let ax = w.rd16(si + L.vx)
    if (ax & 0x8000) ax = u16(-ax)
    if (s16(ax) >= 2) return undefined
    const f = w.rd16(si + L.flags)
    if (f & ABILITY.FLOATER) return TransitionLemmState(w, si, 0x16)
    if (f & ABILITY.PARACHUTER) return TransitionLemmState(w, si, 0x28)
    return undefined
  }
  refundFallDistance(w, si, r.dx)
  w.wr16(si + L.x, r.cx)
  w.wr16(si + L.y, r.dx)
  if (!(r.ax & 0x8000)) return LemmState65FeetHit_7503(w, si)
  const cx = w.rd16(w.at.TraceHitXY)
  let dx = w.rd16(w.at.TraceHitXY + 2)
  if (cx === w.rd16(w.at.ProbePointXY)) {
    dx = u16(dx + 1)
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, dx)
    if (dx === w.rd16(w.at.ProbePointXY + 2)) return TransitionLemmState_thunkA(w, si)
    dx = u16(dx - 1)
    w.wr16(si + L.y, dx)
  }
  // loc_74C4
  w.wr16(si + L.vx, 0)
  w.wr16(si + L.vy, 0)
  return undefined
}

/**
 * loc_7503 (0x7503-0x7571): feet hit at the lemming's stored position. Free above -> land
 * there; 1-px lip -> 1 px up; looking behind (x - dir): solid at y-1 -> land at TraceHitXY, solid
 * at y -> land 1 px back; free -> bounce: x -= dir, vy >>= 1, turn, vx quartered and negated.
 * Landing = loc_7572 (fallDist <= 63h -> 42h, else 5Eh). Also the tail of state 92 (0x3E5A).
 */
export function LemmState65FeetHit_7503(w, si) {
  let cx = w.rd16(si + L.x)
  let dx = w.rd16(si + L.y)
  const land = (x, y) => {
    w.wr16(si + L.x, x)
    w.wr16(si + L.y, y)
    return LandingTail_7572(w, si)
  }
  if (!solid(w, cx, dx - 1)) return land(cx, dx)
  if (!solid(w, cx, dx - 2)) return land(cx, u16(dx - 1))
  const dir = w.rd16(si + L.dir)
  if (solid(w, cx - dir, dx - 1)) return land(w.rd16(w.at.TraceHitXY), w.rd16(w.at.TraceHitXY + 2))
  if (solid(w, cx - dir, dx)) return land(u16(cx - dir), dx)
  // loc_754E
  cx = u16(cx - dir)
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
