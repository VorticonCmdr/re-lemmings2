/** State 64 (fall), the landing tails, and TryAttachLemmingToChain. */
import { L, ABILITY } from '../record.js'
import { u16, s16 } from '../world.js'
import { TestTerrainBit } from '../primitives.js'
import { TransitionLemmState } from '../transition.js'

/**
 * LemmState64Fall (PROCESS 0x7419-0x7487).
 * Frame cycles 0..3. Tests the three rows below the feet (y+1..y+3; the TestTerrainBit at y
 * itself only sets up DI/AH, its result is ignored), adding 1 to fallDist per row tested.
 *  - solid row y+k: y = y+k, landing (loc_3754).
 *  - free fall: PARACHUTER (100h) with fallDist >= 10h -> TransitionLemmState(28h) via JMP,
 *    so y is NOT advanced that tick and no chain check runs; PARACHUTER with fallDist < 10h
 *    skips the FLOATER test. FLOATER (400h) with fallDist >= 10h -> TransitionLemmState(16h)
 *    via CALL, then (whatever the result) y += 3 and TryAttachLemmingToChain still run.
 *    Otherwise y += 3 and TryAttachLemmingToChain.
 */
export function LemmState64Fall(w, si) {
  w.wr8(si + L.frame, (w.rd8(si + L.frame) + 1) & 3)
  const bx = w.rd16(w.at.PMASK)
  let bp = w.rd16(si + L.y)
  const t = TestTerrainBit(w, w.rd16(si + L.x), bp)
  let di = t.di
  for (let k = 0; k < 3; k++) {
    bp = u16(bp + 1)
    w.wr16(si + L.fallDist, u16(w.rd16(si + L.fallDist) + 1))
    di = u16(di + bx)
    if (w.pmask[di] & t.ah) {
      w.wr16(si + L.y, bp)
      return LandAfterFall_3754(w, si)
    }
  }
  const flags = w.rd16(si + L.flags)
  if (flags & ABILITY.PARACHUTER) {
    if (s16(w.rd16(si + L.fallDist)) >= 0x10) return TransitionLemmState(w, si, 0x28)
  } else if (flags & ABILITY.FLOATER) {
    if (s16(w.rd16(si + L.fallDist)) >= 0x10) TransitionLemmState(w, si, 0x16)
  }
  w.wr16(si + L.y, bp)
  TryAttachLemmingToChain(w, si)
  return undefined
}

/** loc_3754 (0x3754-0x3762): fallDist <= 40h (unsigned) -> WALKER, else LandingTail_7572. */
export function LandAfterFall_3754(w, si) {
  if (w.rd16(si + L.fallDist) <= 0x40) return TransitionLemmState(w, si, 0)
  return LandingTail_7572(w, si)
}

/** loc_7572 (0x7572-0x7583, shared with state 65): fallDist <= 63h (unsigned) -> 42h, else splat 5Eh. */
export function LandingTail_7572(w, si) {
  return TransitionLemmState(w, si, w.rd16(si + L.fallDist) <= 0x63 ? 0x42 : 0x5e)
}

/**
 * TryAttachLemmingToChain (0x9473-0x948A). FindChainSegmentAtLemming ({si} -> {cf, bx: segment,
 * di: chain record}) and PlaceLemmingOnChainSegment ({si, bx, di}) are called by name.
 */
export function TryAttachLemmingToChain(w, si) {
  const r = w.call('FindChainSegmentAtLemming', { si })
  if (!r.cf) return
  w.wr16(r.bx + 0x1c, si) // ProcChainSeg.lemming
  w.wr16(si + L.scratch28, r.bx)
  w.wr16(si + L.scratch2A, r.di)
  w.call('PlaceLemmingOnChainSegment', { si, bx: r.bx, di: r.di })
  TransitionLemmState(w, si, 0x4f)
}
