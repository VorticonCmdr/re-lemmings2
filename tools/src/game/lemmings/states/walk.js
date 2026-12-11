/** State 0 (WALKER). */
import { L, ABILITY } from '../record.js'
import { u16 } from '../world.js'
import { ProbeTerrainHeight } from '../primitives.js'
import { TransitionLemmState } from '../transition.js'

/**
 * LemmStateWalk (PROCESS 0x4E0A-0x4E7E).
 * Probes one pixel ahead (ProbeTerrainHeight adds the facing) and stores the probed position
 * BEFORE looking at the result, so:
 *  - ground within +-3/4 px: x += dir, y = ground row, turn flag ([si+22h] byte) cleared;
 *  - no ground (ZF): x += dir, y += 3, then SLIDER (40h) -> state 29h, else fall (40h);
 *  - wall (CF): x += dir (into the wall), y unchanged; ROCK CLIMBER (200h) -> 2Ah, CLIMBER
 *    (2000h) -> 12h; if the turn flag is already set (walled in on both sides) x += dir once
 *    more and state 6Bh (rise out of terrain); else turn round (dir = -dir, x back to the
 *    original x, turn flag = 1).
 * Then frame = ((x + hotX) & 7) | (dir & 8).
 */
export function LemmStateWalk(w, si) {
  const p = ProbeTerrainHeight(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
  let cx = p.cx
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, p.dx)
  if (p.cf) {
    const flags = w.rd16(si + L.flags)
    if (flags & ABILITY.ROCK_CLIMBER) return TransitionLemmState(w, si, 0x2a)
    if (flags & ABILITY.CLIMBER) return TransitionLemmState(w, si, 0x12)
    if (w.rd8(si + L.vx) !== 0) {
      w.wr16(si + L.x, u16(w.rd16(si + L.x) + w.rd16(si + L.dir)))
      return TransitionLemmState(w, si, 0x6b)
    }
    w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
    w.wr8(si + L.vx, 1)
    const ax = w.rd16(si + L.dir)
    w.wr16(si + L.x, u16(w.rd16(si + L.x) + ax))
    cx = u16(cx + ax)
  } else if (p.zf) {
    if (w.rd16(si + L.flags) & ABILITY.SLIDER) return TransitionLemmState(w, si, 0x29)
    return TransitionLemmState(w, si, 0x40)
  } else {
    w.wr8(si + L.vx, 0)
  }
  // loc_4E1F
  w.wr8(si + L.frame, ((cx + w.rd16(si + L.hotX)) & 7) | (w.rd16(si + L.dir) & 8))
  return undefined
}
