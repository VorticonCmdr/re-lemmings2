/** States 7 (BOMBER) and 24 (EXPLODER), the bomb blast and BlastNearbyLemmings. */
import { L } from '../../record.js'
import { u16, s16, s8 } from '../../world.js'
import { TestTerrainBit, RemoveLemming } from '../../primitives.js'
import { TransitionLemmState } from '../../transition.js'

/**
 * LemmState07TimedExit (PROCESS 0x52BF-0x52CB), state 7 (BOMBER): frame++, at 0Ah the blast
 * (LemmState07BomberDetonateTail). The lemming is not removed here.
 */
export function LemmState07TimedExit(w, si) {
  const al = (w.rd8(si + L.frame) + 1) & 0xff
  w.wr8(si + L.frame, al)
  if (al === 0x0a) LemmState07BomberDetonateTail(w, si)
}

/**
 * LemmState07BomberDetonateTail (0x52CC-0x5304): TakeBOBFromBack(8001h) crater at
 * (x-0Bh, y-0Fh), AddBOB(0C00Ah) blast at (x-11h, y-14h), BlastNearbyLemmings(x, y),
 * FXNumber = 9. Also called by DrawLemmSprites' fuse path (by name).
 * Surprise kept: BlastNearbyLemmings does not skip the bomber itself - at dx = 0 it is flung
 * straight up (vx 0, vy -5) into state 41h like everybody else within 30h px.
 */
export function LemmState07BomberDetonateTail(w, si) {
  const cx = u16(w.rd16(si + L.x) - 0x0b)
  const dx = u16(w.rd16(si + L.y) - 0x0f)
  w.call('TakeBOBFromBack', { ax: 0x8001, bx: 0, cx, dx })
  w.call('AddBOB', { ax: 0xc00a, bx: 0, cx: u16(cx - 6), dx: u16(dx - 5) })
  BlastNearbyLemmings(w, { cx: w.rd16(si + L.x), dx: w.rd16(si + L.y) })
  w.wr16(w.at.FXNumber, 9)
}

/**
 * BlastNearbyLemmings (0xC93-0xD2A, far): for each of the first TotalReleased records (no cap
 * at 100 - the count is used as is, 0 = none) that is not free and not a MAGNO BOOTER (19h),
 * with -30h < y - DY < 30h and -30h < x - CX < 30h (signed): faces it away from the blast,
 * vx = +-(6 - |dx|/8) (dx = 0: vx 0 and vy -5, else vy = 1 - |vx|),
 * ApplyChainReleaseImpulse(vx, vy) (hub, by name), y--, TransitionLemmState(41h).
 * In: {cx, dx} = blast point. SI is saved.
 */
export function BlastNearbyLemmings(w, { cx, dx }) {
  let si = w.at.Lemmings
  let bp = w.rd16(w.at.TotalReleased)
  if (bp === 0) return
  do {
    if (w.rd16(si + L.state) !== 0x19 && w.rd16(si + L.x) !== 0xffff) {
      const by = s16(u16(w.rd16(si + L.y) - dx))
      const bxx = s16(u16(w.rd16(si + L.x) - cx))
      if (by > -0x30 && by < 0x30 && bxx > -0x30 && bxx < 0x30) {
        let ax = bxx
        if (ax < 0) {
          ax = ((-ax) >> 3) - 6
          w.wr16(si + L.dir, 0xffff)
        } else if (ax > 0) {
          ax = 6 - (ax >> 3)
          w.wr16(si + L.dir, 1)
        }
        let vy
        if (ax === 0) vy = 0xfffb
        else if (ax < 0) vy = u16(ax + 1)
        else vy = u16(-ax + 1)
        w.call('ApplyChainReleaseImpulse', { si, cx: u16(ax), dx: vy })
        w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
        TransitionLemmState(w, si, 0x41)
      }
    }
    si = u16(si + 0x42)
    bp = u16(bp - 1)
  } while (bp !== 0)
}

/**
 * LemmState24ExploderTerrainRemoveGiveUp (0x5FCC-0x6033), state 24 (EXPLODER). Signed byte
 * frame compares throughout.
 *  - frame < 0Fh: frame++, settle onto the ground: y, y+1, y+2 tested in turn, the first solid
 *    row is kept, else y+3 (x is rewritten unchanged).
 *  - frame = 0Fh: TakeBOBFromBack(8008h) crater at (x-8, y-0Eh), FXNumber = 9, then as below.
 *  - frame >= 0Fh: flags |= 8000h, frame++; at 45h (signed) RemoveLemming instead of storing.
 */
export function LemmState24ExploderTerrainRemoveGiveUp(w, si) {
  let bl = w.rd8(si + L.frame)
  if (s8(bl) < 0x0f) {
    bl = (bl + 1) & 0xff
    w.wr8(si + L.frame, bl)
    const cx = w.rd16(si + L.x)
    let dx = w.rd16(si + L.y)
    for (let k = 0; k < 3; k++) {
      if (TestTerrainBit(w, cx, dx).al) break
      dx = u16(dx + 1)
    }
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, dx)
    return
  }
  if (bl === 0x0f) {
    w.call('TakeBOBFromBack', { ax: 0x8008, bx: 0, cx: u16(w.rd16(si + L.x) - 8), dx: u16(w.rd16(si + L.y) - 0x0e) })
    w.wr16(w.at.FXNumber, 9)
  }
  w.wr16(si + L.flags, w.rd16(si + L.flags) | 0x8000)
  bl = (bl + 1) & 0xff
  if (s8(bl) >= 0x45) return RemoveLemming(w, si)
  w.wr8(si + L.frame, bl)
}
