/** State 66 (hard landing / stunned) and the death-animation states (94 splat, 95, 127, 138). */
import { L } from '../record.js'
import { TestTerrainBit, RemoveLemming } from '../primitives.js'
import { TransitionLemmState, TransitionLemmState_thunkA } from '../transition.js'

/**
 * LemmState66Stunned (PROCESS 0x7584-0x75AE).
 * No terrain at the feet -> fall. Else frame + 1; on reaching 16h the loop count byte
 * ([si+22h]) is decremented and, unless it hit 0, the frame goes back to 8. Frame 23h -> WALKER.
 * (A loop count of 0 wraps to FFh: 255 more loops.)
 */
export function LemmState66Stunned(w, si) {
  const t = TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y))
  if (!t.al) return TransitionLemmState_thunkA(w, si)
  let al = (w.rd8(si + L.frame) + 1) & 0xff
  if (al === 0x16) {
    const n = (w.rd8(si + L.vx) - 1) & 0xff
    w.wr8(si + L.vx, n)
    if (n !== 0) al = 8
  }
  w.wr8(si + L.frame, al)
  if (al === 0x23) return TransitionLemmState(w, si, 0)
  return undefined
}

/**
 * LemmStateDeathAnim (PROCESS 0x3BD7-0x3BEA): frame + 1; when it equals the animation's frame
 * count (word 0 of the far pointer at Lemming.anim) the lemming is removed.
 */
export function LemmStateDeathAnim(w, si) {
  const off = w.rd16(si + L.anim)
  const seg = w.rd16(si + L.anim + 2)
  const f = (w.rd8(si + L.frame) + 1) & 0xff
  w.wr8(si + L.frame, f)
  if (f === w.farRd16(seg, off)) RemoveLemming(w, si)
}
