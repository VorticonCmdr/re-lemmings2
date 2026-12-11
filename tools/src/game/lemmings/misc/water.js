/** Water (family misc): IsWaterAt, KAYAK (11), SWIMMER (12), drowning (93) and their activations. */
import { L, ABILITY } from '../record.js'
import { u16, s8 } from '../world.js'
import { TestTerrainBit, RemoveLemming } from '../primitives.js'
import { TransitionLemmState, DivertIfRockClimber, DivertIfClimber, DivertIfSwimmer, isTick, setCategory, activationRefused } from '../transition.js'

/**
 * IsWaterAt (0x37AE-0x37C6): CF = GetPureCollision(CX, DX) is a terrain cell of sub-type 1
 * (water). Returns {cf, ax} (AX = GetPureCollision's AX).
 */
export function IsWaterAt(w, cx, dx) {
  const r = w.call('GetPureCollision', { cx, dx })
  return { cf: r.cf && r.ax === 1 ? 1 : 0, ax: r.ax }
}

/**
 * LemmState12SwimmerWaterMove (0x4B95-0x4C24). Frame 0..0Fh (signed byte compare: a frame
 * >= 80h is stored + 1 unchanged). One step of dir: needs water 4 px further (from the
 * stepped x) and a free pixel above that point. Terrain above it -> hop out (x+=dir+4*dir',
 * y-1, vx = 1, state 83h). No water: pixel 9 above the probe free -> climb out (vx = 0, state
 * 83h); else DivertIfRockClimber/DivertIfClimber, x -= 4 (also when facing left: quirk, the
 * probe offset was -4 then), dir = -dir. "dir" means the sign of Lemming.dir for the 4-px
 * probe offset but the raw word for the step.
 */
export function LemmState12SwimmerWaterMove(w, si) {
  let bl = (w.rd8(si + L.frame) + 1) & 0xff
  if (!(s8(bl) < 0x10)) bl = 0
  w.wr8(si + L.frame, bl)
  const bx = w.rd16(si + L.dir) & 0x8000 ? 0xfffc : 4
  let cx = w.rd16(si + L.x)
  let dx = w.rd16(si + L.y)
  cx = u16(cx + w.rd16(si + L.dir))
  if (!IsWaterAt(w, u16(cx + bx), dx).cf) {
    cx = u16(cx + bx)
    if (!TestTerrainBit(w, cx, u16(dx - 9)).al) {
      w.wr16(si + L.x, cx)
      w.wr16(si + L.y, u16(dx - 9))
      w.wr16(si + L.vx, 0)
      TransitionLemmState(w, si, 0x83)
      return
    }
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, dx)
    if (DivertIfRockClimber(w, si)) return
    if (DivertIfClimber(w, si)) return
    w.wr16(si + L.x, u16(w.rd16(si + L.x) - 4))
    w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
    return
  }
  if (TestTerrainBit(w, u16(cx + bx), u16(dx - 1)).al) {
    w.wr16(si + L.x, u16(cx + bx))
    w.wr16(si + L.y, u16(dx - 1))
    w.wr16(si + L.vx, 1)
    TransitionLemmState(w, si, 0x83)
    return
  }
  // BP = 0: `dec bp; jns` ends the loop after one step
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
}

/**
 * LemmState11KayakWaterMove (0x4C58-0x4D39). vy >= 0 (signed): paddling. Frames < 18h
 * (signed byte) just count up; then 18h..27h loop, and two steps of dir per tick, each needing
 * water at +4 (-5 facing left) px and a free pixel above it. Terrain there -> vx = 1, no water
 * -> vx = 0; both negate vy, frame 18h and fall into the getting-out part with the stepped
 * position. vy < 0: frame - 1 each tick (stores the stepped position) until it goes negative;
 * then vx != 0 steps onto the land (x +4/-4 by the sign of dir, y-1, state 83h); vx = 0 climbs
 * out 9 px up when free (state 83h), else DivertIfRockClimber/DivertIfClimber, x -= offset,
 * DivertIfSwimmer, else drowns (state 5Dh).
 */
export function LemmState11KayakWaterMove(w, si) {
  let cx = w.rd16(si + L.x)
  let dx = w.rd16(si + L.y)
  if (!(w.rd16(si + L.vy) & 0x8000)) {
    let bl = (w.rd8(si + L.frame) + 1) & 0xff
    if (s8(bl) < 0x18) {
      w.wr8(si + L.frame, bl)
      return
    }
    if (!(s8(bl) < 0x28)) bl = 0x18
    w.wr8(si + L.frame, bl)
    const bx = w.rd16(si + L.dir) & 0x8000 ? 0xfffb : 4
    let leaving = false
    for (let bp = 1; bp >= 0; bp--) {
      cx = u16(cx + w.rd16(si + L.dir))
      if (!IsWaterAt(w, u16(cx + bx), dx).cf) {
        w.wr16(si + L.vx, 0)
        leaving = true
        break
      }
      if (TestTerrainBit(w, u16(cx + bx), u16(dx - 1)).al) {
        w.wr16(si + L.vx, 1)
        leaving = true
        break
      }
    }
    if (!leaving) {
      w.wr16(si + L.x, cx)
      w.wr16(si + L.y, dx)
      return
    }
    w.wr16(si + L.vy, u16(-w.rd16(si + L.vy)))
    w.wr8(si + L.frame, 0x18)
  }
  // loc_4CCB
  const bl = (w.rd8(si + L.frame) - 1) & 0xff
  if (!(bl & 0x80)) {
    w.wr8(si + L.frame, bl)
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, dx)
    return
  }
  if (w.rd16(si + L.vx) !== 0) { // loc_4D21
    cx = u16(cx + 4)
    if (w.rd16(si + L.dir) & 0x8000) cx = u16(cx - 8)
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, u16(dx - 1))
    TransitionLemmState(w, si, 0x83)
    return
  }
  const bx = w.rd16(si + L.dir) & 0x8000 ? 0xfffb : 4
  cx = u16(cx + bx)
  if (!TestTerrainBit(w, cx, u16(dx - 9)).al) {
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, u16(dx - 9))
    TransitionLemmState(w, si, 0x83)
    return
  }
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  if (DivertIfRockClimber(w, si)) return
  if (DivertIfClimber(w, si)) return
  w.wr16(si + L.x, u16(w.rd16(si + L.x) - bx))
  if (DivertIfSwimmer(w, si)) return
  TransitionLemmState(w, si, 0x5d)
}

/**
 * LemmState93Drown (0x3B98-0x3BD6). Frame + 1 reaching 10h (signed byte compare) -> removed
 * (the frame is not stored). Else x moves one px by the sign of dir when the point 4 px
 * further on is water, otherwise dir = -dir.
 */
export function LemmState93Drown(w, si) {
  const bl = (w.rd8(si + L.frame) + 1) & 0xff
  if (!(s8(bl) < 0x10)) return RemoveLemming(w, si)
  w.wr8(si + L.frame, bl)
  const neg = w.rd16(si + L.dir) & 0x8000
  const cx = u16(w.rd16(si + L.x) + (neg ? 0xffff : 1))
  if (IsWaterAt(w, u16(cx + (neg ? 0xfffc : 4)), w.rd16(si + L.y)).cf) w.wr16(si + L.x, cx)
  else w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
  return undefined
}

/** ActivateKayak (0x8059-0x807E), entry 11: water at (x, y) -> y &= ~7, state 0Bh, vy = 1; else refused. */
export function ActivateKayak(w, si) {
  if (!IsWaterAt(w, w.rd16(si + L.x), w.rd16(si + L.y)).cf) return activationRefused(w)
  w.wr16(si + L.y, w.rd16(si + L.y) & 0xfff8)
  w.wr16(si + L.state, 0x0b)
  w.wr16(si + L.vy, 1)
  setCategory(w, 1)
  return 0
}

/**
 * ActivateSwimmer (0x807F-0x80B4), entry 12. Click: bit 4000h already set -> refused, else
 * set it, category 2. Tick: y &= ~7, state 0Ch, bit 4000h, category 1.
 */
export function ActivateSwimmer(w, si) {
  if (!isTick(w)) {
    const f = w.rd16(si + L.flags)
    if (f & ABILITY.SWIMMER) return activationRefused(w)
    w.wr16(si + L.flags, f | ABILITY.SWIMMER)
    setCategory(w, 2)
    return 0
  }
  w.wr16(si + L.y, w.rd16(si + L.y) & 0xfff8)
  w.wr16(si + L.state, 0x0c)
  w.wr16(si + L.flags, w.rd16(si + L.flags) | ABILITY.SWIMMER)
  setCategory(w, 1)
  return 0
}

/** ActivateState93 (0x88A2-0x88B7): y &= ~7, state 5Dh, FXNumber 11h, category 1. */
export function ActivateState93(w, si) {
  w.wr16(si + L.y, w.rd16(si + L.y) & 0xfff8)
  w.wr16(si + L.state, 0x5d)
  w.wr16(w.at.FXNumber, 0x11)
  setCategory(w, 1)
  return 0
}

