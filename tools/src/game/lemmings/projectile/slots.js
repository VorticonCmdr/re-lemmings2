/**
 * Family "projectile": the launch side of the ObjSlots / RopeSlots system (PROCESS.RKO), one
 * function per original routine. The per-tick flight (ProcessObjSlots, Update*, InitBallistic,
 * TraceThickLineToPMaskHit, SpawnSplash) belongs to hubs and is called by name.
 */
import { L } from '../record.js'
import { u16, s16 } from '../world.js'
import { TestTerrainBit } from '../primitives.js'
import { PCODE, SplitSignAbs, WordVectorLength, AsinLookup, ShiftLeftDxAx, VectorToDirection32, DirectionOffset } from './math.js'

/** ProcObjSlot field offsets (asm/structs.inc), 10 records of 20h at ObjSlots. */
export const OS = Object.freeze({
  x: 0x00, y: 0x02, x8: 0x04, y8: 0x06, vx: 0x08, vy: 0x0a, dragCount: 0x0c, gravCount: 0x0e,
  tipX: 0x10, tipY: 0x12, lineErr: 0x14, stepRate: 0x16, dir: 0x18, state: 0x1a, prevState: 0x1c, objType: 0x1e,
})
export const OBJ_SLOT_SIZE = 0x20
/** ProcRope field offsets, 2 records of 10Eh at RopeSlots. */
export const RP = Object.freeze({ state: 0, lastX: 2, lastY: 4, count: 6, maxCount: 8, writePtr: 0x0a, headSlot: 0x0c, points: 0x0e })
export const ROPE_SIZE = 0x10e

/** ObjMotionParams (shared 2ACh): [0] max length / drag period, [2] scale shift, [4] rope "aimed left" flag (2B0h). */
const motion = (w, k) => w.at.ObjMotionParams + k

/** IsSuperLemmingActive (0xA5D4-0xA5F4): CF = 1 if a slot with state != 0 has type 5. */
export function IsSuperLemmingActive(w) {
  let di = w.at.ObjSlots
  for (let n = 0; n < 10; n++, di = u16(di + OBJ_SLOT_SIZE)) {
    if (w.rd16(di + OS.state) !== 0 && w.rd16(di + OS.objType) === 5) return { cf: 1 }
  }
  return { cf: 0 }
}

/** ClaimObjSlot (0xA5F5-0xA611): first slot with state 0 gets state 1 -> CF = 0, DI; none: CF = 1 (DI past the 10th). */
export function ClaimObjSlot(w) {
  let di = w.at.ObjSlots
  for (let n = 0; n < 10; n++, di = u16(di + OBJ_SLOT_SIZE)) {
    if (w.rd16(di + OS.state) === 0) {
      w.wr16(di + OS.state, 1)
      return { cf: 0, di }
    }
  }
  return { cf: 1, di }
}

/** ClaimRopeSlot (0xA612-0xA62D): first rope record with state 0 gets state 1 -> CF = 0, SI; none: CF = 1. */
export function ClaimRopeSlot(w) {
  let si = w.at.RopeSlots
  for (let n = 0; n < 2; n++, si = u16(si + ROPE_SIZE)) {
    if (w.rd16(si + RP.state) === 0) {
      w.wr16(si + RP.state, 1)
      return { cf: 0, si }
    }
  }
  return { cf: 1, si }
}

/** 8086 IDIV r16 (signed DX:AX / divisor) - quotient overflow or 0 raises #DE. */
function idiv32(dividend, divisor) {
  const d = s16(divisor)
  if (d === 0) throw new Error('divide error (idiv by 0)')
  const q = Math.trunc(dividend / d)
  if (q > 0x7fff || q < -0x8000) throw new Error('divide error (idiv overflow)')
  return u16(q)
}

/**
 * AimLineProjectile (0xA7AE-0xA8A1). In: DI -> slot, CX, DX = start, AX, BX = target,
 * [2ACh] = max length, [2AEh] = scale shift. Out: CF = 1 when |dx| and |dy| are both < 10h
 * (signed: an |8000h| component counts as small) or the first tip pixel is solid (then slot
 * state = 0); else CF = 0, line flight set up (state 2/3, tip).
 * The elevation factor AngleToDirTable[asin(|dy|*256/len) >> 2] multiplies the (rescaled)
 * vector, then >> [2AEh] (`sar`, count & 31 on a 386).
 */
export function AimLineProjectile(w, di, cx, dx, ax, bx) {
  w.wr16(di + OS.x, cx)
  w.wr16(di + OS.y, dx)
  ax = u16(ax - cx)
  bx = u16(bx - dx)
  const s = SplitSignAbs(w, ax, bx)
  if (s16(s.cx) < 0x10 && s16(s.dx) < 0x10) return { cf: 1 }
  const len = WordVectorLength(w, ax, bx).cx
  // DX:AX = |dy| << 8 (ah = dl, dl = dh), div cx (unsigned)
  const num = s.dx * 256
  if (len === 0) throw new Error('divide error (div by 0)')
  const q = Math.floor(num / len)
  if (q > 0xffff) throw new Error('divide error (div overflow)')
  const elev = (AsinLookup(w, q).ax >>> 2) & 0xffff
  const f8 = w.cs8(u16(PCODE.AngleToDirTable + elev))
  const factor = f8 & 0x80 ? f8 | 0xff00 : f8 // cbw -> SI
  let d = len
  const max = w.rd16(motion(w, 0))
  if (s16(d) > s16(max)) {
    const shift = w.rd16(motion(w, 2))
    let r = ShiftLeftDxAx(w, s16(ax) < 0 ? 0xffff : 0, ax, shift) // cwd
    const nx = idiv32((r.dx << 16) | r.ax, d)
    r = ShiftLeftDxAx(w, s16(bx) < 0 ? 0xffff : 0, bx, w.rd16(motion(w, 2)))
    bx = idiv32((r.dx << 16) | r.ax, d)
    ax = nx
    d = w.rd16(motion(w, 0))
  }
  w.wr16(motion(w, 0), d)
  w.wr16(di + OS.stepRate, d >>> 3)
  const cl = w.rd16(motion(w, 2)) & 31
  ax = u16(s16(Math.imul(ax, factor) & 0xffff) >> cl) // mul si (low word); sar ax,cl
  bx = u16(s16(Math.imul(bx, factor) & 0xffff) >> cl)
  w.wr16(di + OS.x8, u16(w.rd16(di + OS.x) + ax))
  w.wr16(di + OS.y8, u16(w.rd16(di + OS.y) + bx))
  w.wr16(di + OS.vx, ax)
  w.wr16(di + OS.vy, bx)
  const t = SplitSignAbs(w, ax, bx)
  w.wr16(di + OS.dragCount, t.si)
  w.wr16(di + OS.gravCount, t.bp)
  w.wr16(di + OS.state, 2)
  let major = t.cx
  if (!(s16(t.cx) > s16(t.dx))) {
    w.wr16(di + OS.state, 3)
    major = t.dx
  }
  w.wr16(di + OS.lineErr, major >>> 1)
  const dir = VectorToDirection32(w, w.rd16(di + OS.vx), w.rd16(di + OS.vy), PCODE.DirGrid9x9).ax
  w.wr16(di + OS.dir, dir)
  const tip = DirectionOffset(w, w.rd16(di + OS.dir), PCODE.DirVectorsA, w.rd16(di + OS.x), w.rd16(di + OS.y))
  if (TestTerrainBit(w, tip.ax, tip.bp).al) {
    w.wr16(di + OS.state, 0)
    return { cf: 1 }
  }
  w.wr16(di + OS.tipX, tip.ax)
  w.wr16(di + OS.tipY, tip.bp)
  return { cf: 0 }
}

/**
 * ExtendRopeTarget (0xA762-0xA7A0). In: AX, BX = target, CX, DX = start. m = max(|AX-CX|, |BX-CX|)
 * (signed compares); if 10h <= m < 40h the target is pushed out by 2^n (n = doublings of m to
 * reach 40h). Out: AX, BX. Original bug kept: the y extent is |BX - CX| (start x), not |BX - DX|.
 */
export function ExtendRopeTarget(w, ax, bx, cx, dx) {
  let bp = u16(ax - cx)
  if (bp & 0x8000) bp = u16(-bp)
  let si = u16(bx - cx)
  if (si & 0x8000) si = u16(-si)
  if (s16(si) < s16(bp)) si = bp
  if (s16(si) >= 0x10 && s16(si) < 0x40) {
    let n = 0
    do { n++; si = u16(si + si) } while (s16(si) < 0x40)
    ax = u16((u16(ax - cx) << n) + cx)
    bx = u16((u16(bx - dx) << n) + dx)
  }
  return { ax, bx }
}

/**
 * InitRopeSlot (0xA8A2-0xA8DA). In: SI -> rope record, DI -> head slot. Original bug kept: the
 * 40h-dword clear meant for the point buffer runs at DS:[2ACh] (the launch length, an absolute
 * offset 10h..40h - kernel memory below the shared chunks), not at SI+0Eh.
 */
export function InitRopeSlot(w, si, di) {
  w.wr16(si + RP.writePtr, u16(si + RP.points))
  w.wr16(si + RP.headSlot, di)
  w.wr16(si + RP.lastX, w.rd16(di + OS.x))
  w.wr16(si + RP.lastY, w.rd16(di + OS.y))
  w.wr16(si + RP.state, 2)
  const ax = w.rd16(motion(w, 0))
  w.wr16(si + RP.maxCount, ax)
  w.wr16(si + RP.count, 0)
  for (let k = 0, p = ax; k < 0x40; k++, p = u16(p + 4)) {
    w.wr16(p, 0)
    w.wr16(p + 2, 0)
  }
}

/** LaunchArrow (0xA62E-0xA659). In: CX, DX = start, AX, BX = target. Out: CF, DI = slot. */
export function LaunchArrow(w, cx, dx, ax, bx) {
  const c = ClaimObjSlot(w)
  if (c.cf) return { cf: 1, di: c.di }
  const di = c.di
  w.wr16(di + OS.objType, 1)
  w.wr16(motion(w, 0), 0x40)
  w.wr16(motion(w, 2), 6)
  if (AimLineProjectile(w, di, cx, dx, ax, bx).cf) {
    w.wr16(di + OS.state, 0)
    w.wr16(di + OS.objType, 0)
    return { cf: 1, di }
  }
  return { cf: 0, di }
}

/**
 * LaunchThrownObject (0xA65A-0xA684). In: DI -> slot (claimed by ActivateThrower), AX, BX = start,
 * CX, DX = velocity. Out: CF; slot state 4, or 0 when TraceThickLineToPMaskHit (from the slot
 * position InitBallistic just set to AX, BX - the same point) reports a hit.
 */
export function LaunchThrownObject(w, di, ax, bx, cx, dx) {
  w.wr16(motion(w, 0), 9)
  w.call('InitBallistic', { di, ax, bx, cx, dx })
  const r = w.call('TraceThickLineToPMaskHit', { cx: w.rd16(di + OS.x), dx: w.rd16(di + OS.y), ax, bx, si: 2, di }) ?? {}
  if (r.cf) {
    w.wr16(di + OS.state, 0)
    return { cf: 1 }
  }
  w.wr16(di + OS.state, 4)
  return { cf: 0 }
}

/**
 * LaunchSpear (0xA685-0xA6CD). In: DI -> slot (claimed by ActivateSpearer), AX, BX = start,
 * CX, DX = velocity. Direction from the velocity InitBallistic stored; tip (DirVectorsB) solid ->
 * slot freed, CF = 1; else state 4, tip stored, CF = 0.
 */
export function LaunchSpear(w, di, ax, bx, cx, dx) {
  w.wr16(motion(w, 0), 9)
  w.call('InitBallistic', { di, ax, bx, cx, dx })
  w.wr16(di + OS.dir, VectorToDirection32(w, w.rd16(di + OS.vx), w.rd16(di + OS.vy), PCODE.DirGrid9x9).ax)
  const tip = DirectionOffset(w, w.rd16(di + OS.dir), PCODE.DirVectorsB, w.rd16(di + OS.x), w.rd16(di + OS.y))
  if (TestTerrainBit(w, tip.ax, tip.bp).al) {
    w.wr16(di + OS.state, 0)
    return { cf: 1 }
  }
  w.wr16(di + OS.state, 4)
  w.wr16(di + OS.tipX, tip.ax)
  w.wr16(di + OS.tipY, tip.bp)
  return { cf: 0 }
}

/** LaunchShell (0xA6CE-0xA711). In: AX, BX = start, CX, DX = velocity. Out: CF (no free slot), DI. */
export function LaunchShell(w, ax, bx, cx, dx) {
  const c = ClaimObjSlot(w)
  if (c.cf) return { cf: 1, di: c.di }
  const di = c.di
  w.wr16(di + OS.state, 4)
  w.wr16(di + OS.objType, 4)
  w.wr16(motion(w, 0), 9)
  w.call('InitBallistic', { di, ax, bx, cx, dx })
  w.wr16(di + OS.dir, VectorToDirection32(w, w.rd16(di + OS.vx), w.rd16(di + OS.vy), PCODE.DirGrid9x9).ax)
  const tip = DirectionOffset(w, w.rd16(di + OS.dir), PCODE.DirVectorsD, w.rd16(di + OS.x), w.rd16(di + OS.y))
  w.wr16(di + OS.tipX, tip.ax)
  w.wr16(di + OS.tipY, tip.bp)
  return { cf: 0, di }
}

/**
 * LaunchRope (0xA712-0xA761). In: SI -> lemming, CX, DX = start, AX, BX = target. Out: CF.
 * Quirks kept: the object slot is stored in Lemming.vx before the rope record is claimed, and is
 * NOT released when no rope record is free (it stays claimed, state 1, forever); [2B0h] is only
 * ever set to 1 here (target left of the start), never cleared.
 */
export function LaunchRope(w, si, cx, dx, ax, bx) {
  const c = ClaimObjSlot(w)
  if (c.cf) return { cf: 1 }
  const di = c.di
  w.wr16(si + L.vx, di)
  const r = ClaimRopeSlot(w)
  if (r.cf) return { cf: 1 }
  const rope = r.si
  w.wr16(di + OS.objType, 6)
  w.wr16(motion(w, 0), 0x40)
  w.wr16(motion(w, 2), 6)
  const e = ExtendRopeTarget(w, ax, bx, cx, dx)
  if (AimLineProjectile(w, di, cx, dx, e.ax, e.bx).cf) {
    w.wr16(di + OS.state, 0)
    w.wr16(di + OS.objType, 0)
    w.wr16(rope + RP.state, 0)
    return { cf: 1 }
  }
  if (s16(ax) < s16(cx)) w.wr16(motion(w, 4), 1)
  InitRopeSlot(w, rope, di)
  return { cf: 0 }
}

/**
 * LineProjectileStep (0xAC2E-0xACCC), hub. In: DI -> slot (state 2 = x-major, else y-major).
 * stepRate+1 Bresenham steps (`dec bx; jns`: a negative stepRate makes one step); then, except
 * for type 5 (SUPER LEMMING), the map-bounds rules (signed): x >= MAP+18h+158h, x <= MAP+14h-8 or
 * y >= MAP+1Ah+0B8h -> state = prevState = 0; y <= MAP+16h-8 -> prevState 5; else prevState =
 * state. x, y stored. Out: CX, DX = new point, AX, BX, SI, BP as left by the code.
 */
export function LineProjectileStep(w, di) {
  let cx = w.rd16(di + OS.x)
  let dx = w.rd16(di + OS.y)
  let si = w.rd16(di + OS.vx)
  let bp = w.rd16(di + OS.vy)
  if (si & 0x8000) si = u16(-si)
  if (bp & 0x8000) bp = u16(-bp)
  let bx = w.rd16(di + OS.stepRate)
  let ax = w.rd16(di + OS.lineErr)
  const sx = w.rd16(di + OS.dragCount)
  const sy = w.rd16(di + OS.gravCount)
  if (w.rd16(di + OS.state) === 2) {
    do {
      cx = u16(cx + sx)
      ax = u16(ax - bp)
      if (ax & 0x8000) { dx = u16(dx + sy); ax = u16(ax + si) }
      bx = u16(bx - 1)
    } while (!(bx & 0x8000))
  } else {
    do {
      dx = u16(dx + sy)
      ax = u16(ax - si)
      if (ax & 0x8000) { cx = u16(cx + sx); ax = u16(ax + bp) }
      bx = u16(bx - 1)
    } while (!(bx & 0x8000))
  }
  w.wr16(di + OS.lineErr, ax)
  if (w.rd16(di + OS.objType) !== 5) {
    const M = w.at.MAP
    bx = u16(w.rd16(M + 0x18) + 0x150 + 8)
    let free = s16(cx) >= s16(bx)
    if (!free) {
      bx = u16(w.rd16(M + 0x14) - 8)
      free = s16(cx) <= s16(bx)
    }
    if (!free) {
      bx = u16(w.rd16(M + 0x1a) + 0xb0 + 8)
      free = s16(dx) >= s16(bx)
    }
    if (free) {
      w.wr16(di + OS.state, 0)
      w.wr16(di + OS.prevState, 0)
    } else {
      bx = u16(w.rd16(M + 0x16) - 8)
      if (s16(dx) <= s16(bx)) w.wr16(di + OS.prevState, 5)
      else {
        ax = w.rd16(di + OS.state)
        w.wr16(di + OS.prevState, ax)
      }
    }
  }
  w.wr16(di + OS.x, cx)
  w.wr16(di + OS.y, dx)
  return { cx, dx, ax, bx, si, bp }
}

/**
 * CheckWaterSplash (0xB419-0xB432), hub. In: CX, DX = point. GetPureCollision: terrain cell
 * (its CF) of sub-type 1 (water) -> SpawnSplash, CF = 1; else CF = 0. Out also AX, BX from
 * GetPureCollision.
 */
export function CheckWaterSplash(w, cx, dx) {
  const r = w.call('GetPureCollision', { cx, dx })
  if (!r.cf) return { cf: 0, ax: r.ax, bx: r.bx }
  if (r.ax !== 1) return { cf: 0, ax: r.ax, bx: r.bx }
  w.call('SpawnSplash', { cx, dx })
  return { cf: 1, ax: r.ax, bx: r.bx }
}
