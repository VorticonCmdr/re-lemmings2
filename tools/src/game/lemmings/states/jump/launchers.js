/** Launcher objects: states 92 (right) and 110 (left), their activations, SetHopVelocity. */
import { L } from '../../record.js'
import { u16, s8 } from '../../world.js'
import { TransitionLemmState, setCategory } from '../../transition.js'
import { ballisticStepTrace, refundFallDistance } from './common.js'
import { LemmState65FeetHit_7503 } from './ballistic.js'

const PATH_92 = 0x3e5d // LemmState92PathTable: {dx, dy} words
const PATH_110 = 0x3f56 // LemmState110PathTable: {dx, dy (subtracted)} words

/** SetHopVelocity (0xB88C-0xB89E): vx 8, vy -6, xDecay = gravTimer = 7. Fall distance untouched. */
export function SetHopVelocity(w, si) {
  w.wr16(si + L.vx, 8)
  w.wr16(si + L.vy, 0xfffa)
  w.wr8(si + L.xDecay, 7)
  w.wr8(si + L.gravTimer, 7)
}

/**
 * LemmState92LauncherRight (0x3D87-0x3E5C). Frame = phase (signed byte compares):
 *  - < 2Ch (incl. negative): phase + 1, position = object (x+8, y+18h) + path[phase], the object
 *    being [[scratch2C]+8]. Quirk kept: a negative phase indexes far past the table (code bytes).
 *  - 2Ch: flags |= 8000h (BUSY) and ride along at path[2Ch] until the object's +6 is 5; then
 *    scratch2C = 0, phase 2Dh, BUSY cleared, FX 17h then FX 1 (the 17h is overwritten in the
 *    same tick), y -= 0Bh, x += 2, SetHopVelocity - the launch position is NOT updated this tick.
 *  - 2Dh: BallisticStepTrace body 9; reached: phase 2Eh once rising (else stays 2Dh).
 *  - > 2Dh: BallisticStepTrace; reached: phase + 1, at 35h state 41h.
 *  - blocked: RefundFallDistance; head hit -> TraceHitXY, velocity 0, state 41h; feet hit ->
 *    state 41h and LemmState65's feet-hit tail at the position BallisticStepTrace left in the
 *    record (the full step, not the point the trace reached - quirk kept).
 */
export function LemmState92LauncherRight(w, si) {
  const bl = w.rd8(si + L.frame)
  if (bl === 0x2c) {
    w.wr16(si + L.flags, w.rd16(si + L.flags) | 0x8000)
    const obj = w.rd16(u16(w.rd16(si + L.scratch2C) + 8))
    if (w.rd16(u16(obj + 6)) !== 5) return ride_3D9E(w, si, bl)
    w.wr16(si + L.scratch2C, 0)
    w.wr8(si + L.frame, bl + 1)
    w.wr16(si + L.flags, w.rd16(si + L.flags) & 0x7fff)
    w.wr16(w.at.FXNumber, 0x17)
    w.wr16(si + L.y, u16(w.rd16(si + L.y) - 0x0b))
    w.wr16(si + L.x, u16(w.rd16(si + L.x) + 2))
    w.wr16(w.at.FXNumber, 1)
    SetHopVelocity(w, si)
    return undefined
  }
  if (bl === 0x2d) {
    const r = ballisticStepTrace(w, si, 9)
    if (!r.zf) return blocked_3E2F(w, si, r)
    if (w.rd16(si + L.vy) & 0x8000) w.wr8(si + L.frame, 0x2e)
    return undefined
  }
  if (s8(bl) < 0x2d) {
    const nb = (bl + 1) & 0xff
    w.wr8(si + L.frame, nb)
    return ride_3D9E(w, si, nb)
  }
  // loc_3E19
  const r = ballisticStepTrace(w, si, 9)
  if (!r.zf) return blocked_3E2F(w, si, r)
  const nb = (w.rd8(si + L.frame) + 1) & 0xff
  w.wr8(si + L.frame, nb)
  if (nb === 0x35) return TransitionLemmState(w, si, 0x41)
  return undefined
}

/** loc_3D9E: position from the launcher object and LemmState92PathTable[bl]. */
function ride_3D9E(w, si, bl) {
  const bx = bl * 4
  const di = w.rd16(u16(w.rd16(si + L.scratch2C) + 8))
  const cx = u16(w.rd16(di) + 8 + w.cs16(u16(bx + PATH_92)))
  const dx = u16(w.rd16(u16(di + 2)) + 0x18 + w.cs16(u16(bx + PATH_92 + 2)))
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  return undefined
}

/** loc_3E2F (0x3E2F-0x3E5C) */
function blocked_3E2F(w, si, r) {
  refundFallDistance(w, si, r.dx)
  if (!(r.ax & 0x8000)) {
    TransitionLemmState(w, si, 0x41)
    return LemmState65FeetHit_7503(w, si)
  }
  w.wr16(si + L.x, w.rd16(w.at.TraceHitXY))
  w.wr16(si + L.y, w.rd16(w.at.TraceHitXY + 2))
  w.wr16(si + L.vx, 0)
  w.wr16(si + L.vy, 0)
  return TransitionLemmState(w, si, 0x41)
}

/**
 * LemmState110LauncherLeft (0x3F11-0x3F55). Phase + 1, position = object (x+8, y+0Ch) +
 * (dx, -dy) of LemmState110PathTable[phase]; at phase 39h: TransitionLemmState(41h) (its
 * result ignored), SetHopVelocity, vx negated, FX 1.
 */
export function LemmState110LauncherLeft(w, si) {
  const bl = (w.rd8(si + L.frame) + 1) & 0xff
  w.wr8(si + L.frame, bl)
  const bx = bl * 4
  const di = w.rd16(u16(w.rd16(si + L.scratch2C) + 8))
  w.wr16(si + L.x, u16(w.rd16(di) + 8 + w.cs16(u16(bx + PATH_110))))
  w.wr16(si + L.y, u16(w.rd16(u16(di + 2)) + 0x0c - w.cs16(u16(bx + PATH_110 + 2))))
  if (bl !== 0x39) return undefined
  TransitionLemmState(w, si, 0x41)
  SetHopVelocity(w, si)
  w.wr16(si + L.vx, u16(-w.rd16(si + L.vx)))
  w.wr16(w.at.FXNumber, 1)
  return undefined
}

/**
 * ActivateState92 (0x888E-0x88A1) / ActivateState110 (0x8927-0x893A): state 5Ch / 6Eh, facing
 * +1 / -1, scratch2C = DI (the launcher object slot of the caller, CheckLemmingTerrainTriggers),
 * category 1. DI comes in `regs` (TransitionLemmState forwards the caller's registers).
 */
export function ActivateState92(w, si, dx, { di } = {}) {
  w.wr16(si + L.state, 0x5c)
  w.wr16(si + L.dir, 1)
  w.wr16(si + L.scratch2C, u16(di ?? 0))
  setCategory(w, 1)
  return 0
}

export function ActivateState110(w, si, dx, { di } = {}) {
  w.wr16(si + L.state, 0x6e)
  w.wr16(si + L.dir, 0xffff)
  w.wr16(si + L.scratch2C, u16(di ?? 0))
  setCategory(w, 1)
  return 0
}

