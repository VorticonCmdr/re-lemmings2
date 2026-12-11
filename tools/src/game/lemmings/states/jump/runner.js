/** State 2 (RUNNER). Its activation (entry 2) is core's ActivateRunner. */
import { L, ABILITY } from '../../record.js'
import { u16 } from '../../world.js'
import { ProbeTerrainHeight } from '../../primitives.js'
import { TransitionLemmState } from '../../transition.js'
import { applyImpulse } from './common.js'

/**
 * LemmState02ProbeTransition (PROCESS 0x5059-0x50F8). frame = (frame+1) & 7; one walker step
 * (ProbeTerrainHeight, position stored before the result is looked at), then
 * CheckLemmingTerrainTriggers and - still alive and still state 2 - a second step; the turn
 * flag (vx byte) is cleared only after the second step.
 *  - wall: ROCK CLIMBER -> 2Ah, CLIMBER -> 12h, turn flag set -> 6Bh, else turn, flag = 1
 *    (unlike the walker, x stays inside the wall column).
 *  - no ground: SLIDER -> 29h; else TransitionLemmState(1) (ActivateJumper: headroom test,
 *    impulse, FX 31h - or state 41h without headroom) and then, whatever it did, y -= 4,
 *    frame 1, scratch2C = 4, x += dir and the impulse (+-2, 0) overwriting the jumper's one.
 */
export function LemmState02ProbeTransition(w, si) {
  w.wr8(si + L.frame, (w.rd8(si + L.frame) + 1) & 7)
  let p = ProbeTerrainHeight(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
  w.wr16(si + L.x, p.cx)
  w.wr16(si + L.y, p.dx)
  if (p.cf) return wall_5095(w, si)
  if (p.zf) return noGround_50C4(w, si)
  w.call('CheckLemmingTerrainTriggers', { si })
  if (w.rd16(si + L.x) === 0xffff) return undefined
  if (w.rd16(si + L.state) !== 2) return undefined
  p = ProbeTerrainHeight(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
  w.wr16(si + L.x, p.cx)
  w.wr16(si + L.y, p.dx)
  if (p.cf) return wall_5095(w, si)
  if (p.zf) return noGround_50C4(w, si)
  w.wr8(si + L.vx, 0)
  return undefined
}

/** loc_5095 (0x5095-0x50C3) */
function wall_5095(w, si) {
  const f = w.rd16(si + L.flags)
  if (f & ABILITY.ROCK_CLIMBER) return TransitionLemmState(w, si, 0x2a)
  if (f & ABILITY.CLIMBER) return TransitionLemmState(w, si, 0x12)
  if (w.rd8(si + L.vx) !== 0) return TransitionLemmState(w, si, 0x6b)
  w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
  w.wr8(si + L.vx, 1)
  return undefined
}

/** loc_50C4 (0x50C4-0x50F8) */
function noGround_50C4(w, si) {
  if (w.rd16(si + L.flags) & ABILITY.SLIDER) return TransitionLemmState(w, si, 0x29)
  TransitionLemmState(w, si, 1)
  w.wr16(si + L.y, u16(w.rd16(si + L.y) - 4))
  w.wr8(si + L.frame, 1)
  w.wr16(si + L.scratch2C, 4)
  const ax = w.rd16(si + L.dir)
  w.wr16(si + L.x, u16(w.rd16(si + L.x) + ax))
  applyImpulse(w, si, ax & 0x8000 ? -2 : 2, 0)
  return undefined
}
