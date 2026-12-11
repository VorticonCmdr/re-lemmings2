/** Wall climbers (family misc): CLIMBER (18) and ROCK CLIMBER (42) per-tick handlers. */
import { L } from '../record.js'
import { u16, s8, s16 } from '../world.js'
import { TestTerrainBit } from '../primitives.js'
import { TransitionLemmState } from '../transition.js'

/**
 * LemmState18BounceOrWait (0x403E-0x4092), CLIMBER. frame = (frame + 1) & 7. Frames 4..7:
 * y - 1, ceiling test at (x - dir, y - 8); solid -> dir = -dir, x += 2 * dir, state 40h.
 * Frames 0..3: wall test at (x, y - 7 - frame); clear -> y -= 6 + frame, state 7Dh.
 */
export function LemmState18BounceOrWait(w, si) {
  const bx = (w.rd8(si + L.frame) + 1) & 7
  w.wr8(si + L.frame, bx)
  if (bx > 3) {
    w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
    const cx = u16(w.rd16(si + L.x) - w.rd16(si + L.dir))
    if (!TestTerrainBit(w, cx, u16(w.rd16(si + L.y) - 8)).al) return
    w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
    const d = w.rd16(si + L.dir)
    w.wr16(si + L.x, u16(w.rd16(si + L.x) + d + d))
    TransitionLemmState(w, si, 0x40)
    return
  }
  if (TestTerrainBit(w, w.rd16(si + L.x), u16(w.rd16(si + L.y) - 7 - bx)).al) return
  w.wr16(si + L.y, u16(w.rd16(si + L.y) - 6 - bx))
  TransitionLemmState(w, si, 0x7d)
}

/** LemmState42JumpTableA/B (0x7147/0x7157): which phases (frame & 7) run the climb step. */
const CLIMB_A = 0x7147
const CLIMB_B = 0x7157
const LOC_7080 = 0x7080

/**
 * LemmState42SubDispatch (0x7056-0x7146), ROCK CLIMBER. frame = (frame & F0h) | ((frame+1) & 0Fh);
 * LemmState42JumpTableA (B for frames 20h..2Fh, signed byte compares) by frame & 7 selects a
 * climb step (loc_7080) or nothing. The climb step probes the head pixel (x, y-9) and 1..3 px
 * back from the wall to choose a lean BX in -1..2 (or top out / fall away directly).
 * Quirks kept: the lean is combined with the vx byte as `mov ax,bx; add al,[vx]` - no carry
 * into AH - so lean -1 with vx 1..FFh gives AX = FF00h.. (<= -1: tops out) and lean 0..2 with
 * a vx byte >= 80h gives AX >= 80h (> 2: falls away); vx then stores the new lean (not the
 * sum - the header's "lean is added to byte vx" is only true of the test); the `mov ax,3` for
 * a negative sum (0x710F) is unreachable. On the step: x = the probe x, y = y - 1, hotX -10
 * (-5 unless dir = 1), frame = sum * 16 + (frame & 0Fh).
 */
export function LemmState42SubDispatch(w, si) {
  const f = w.rd8(si + L.frame)
  const bl = ((f & 0xf0) + ((f + 1) & 0x0f)) & 0xff
  w.wr8(si + L.frame, bl)
  const di = s8(bl) >= 0x20 && s8(bl) <= 0x2f ? CLIMB_B : CLIMB_A
  if (w.cs16(di + (bl & 7) * 2) !== LOC_7080) return // loc_712A
  climbStep(w, si)
}

/** loc_7080-0x7146 of LemmState42SubDispatch. */
function climbStep(w, si) {
  let cx = w.rd16(si + L.x)
  const dx = u16(w.rd16(si + L.y) - 9)
  const dir = () => w.rd16(si + L.dir)
  const solid = (x) => TestTerrainBit(w, x, dx).al !== 0
  let bx
  let back = false // loc_70C0
  if (solid(cx)) {
    if (solid(u16(cx - dir()))) back = true
    else bx = 0
  } else if (solid(u16(cx - dir()))) back = true
  else if (!solid(u16(cx + dir()))) return topOut(w, si, cx, dx)
  else bx = 0xffff
  if (back) {
    cx = u16(cx - dir())
    if (!solid(u16(cx - dir()))) bx = 1
    else {
      cx = u16(cx - dir())
      if (solid(u16(cx - dir()))) return fallAway(w, si, cx, dx)
      bx = 2
    }
  }
  // loc_70E6
  const ax = (bx & 0xff00) | ((bx + w.rd8(si + L.vx)) & 0xff)
  if (s16(ax) > 2) return fallAway(w, si, cx, dx)
  if (s16(ax) <= -1) return topOut(w, si, cx, dx)
  w.wr8(si + L.vx, bx)
  w.wr16(si + L.hotX, w.rd16(si + L.dir) === 1 ? 0xfff6 : 0xfffb)
  w.wr8(si + L.frame, (ax << 4) + (w.rd8(si + L.frame) & 0x0f))
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, u16(dx + 8))
}

/** loc_712B: y = probe y + 1, state 7Dh (top out). */
function topOut(w, si, cx, dx) {
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, u16(dx + 1))
  TransitionLemmState(w, si, 0x7d)
}

/** loc_7139: y = probe y + 0Ah, state 84h (fall away). */
function fallAway(w, si, cx, dx) {
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, u16(dx + 0x0a))
  TransitionLemmState(w, si, 0x84)
}
