/**
 * Hubs: the ObjSlots runtime (PROCESS 0xA8DB-0xAD0E, 0xAD0F-0xAE01, 0xAEEA-0xB2F3,
 * 0xB49D-0xB699) and CheckProjectilesVsBalloons (0xB69A-0xB732).
 *
 * ProcObjSlot (20h bytes, 10 at ObjSlots): +0/+2 x,y; +4/+6 x,y in 1/8 px (ballistic) or line end;
 * +8/+0Ah velocity (1/8 px) or line vector; +0Ch drag countdown / line x step; +0Eh gravity
 * countdown / line y step; +10h/+12h tip; +14h line error; +16h steps per tick / frame step;
 * +18h direction 0..31 / frame; +1Ah state; +1Ch previous state (5 = above the map); +1Eh type.
 * ProcRope (10Eh bytes, 2 at RopeSlots): +0 state, +2/+4 last head position, +6 count,
 * +8 maxCount, +0Ah write pointer, +0Ch head slot, +0Eh 64 (x,y) points.
 *
 * Routines of other families are called by name: LineProjectileStep, VectorToDirection32,
 * DirectionOffset, CheckWaterSplash (projectile), BlastNearbyLemmings (terrain), and the
 * VGA/L2 imports AddBOB, PutBOBInBack, TakeBOBFromBack, PutPixelInBack, DrawPointList.
 */
import { u16, s16 } from '../world.js'
import { TestTerrainBit } from '../primitives.js'
import { OutOfTable } from './triggers.js'

const S = Object.freeze({
  x: 0, y: 2, x8: 4, y8: 6, vx: 8, vy: 0x0a, dragCount: 0x0c, gravCount: 0x0e, tipX: 0x10, tipY: 0x12,
  lineErr: 0x14, stepRate: 0x16, dir: 0x18, state: 0x1a, prevState: 0x1c, objType: 0x1e,
})
const R = Object.freeze({ state: 0, lastX: 2, lastY: 4, count: 6, maxCount: 8, writePtr: 0x0a, headSlot: 0x0c, points: 0x0e })
export { S as OBJ_SLOT, R as ROPE }

/** PROCESS code tables */
const SPEED_TO_FRAME_TABLE = 0xb733
const DIR_GRID_9X9 = 0xb77a
const DIR_VECTORS_A = 0xb7cb
const DIR_VECTORS_B = 0xb80b
const DIR_VECTORS_D = 0xb86b

const sar3 = (v) => u16(s16(v) >> 3)
const shl3 = (v) => u16(v << 3)
const neg = (v) => u16(-v)
const abs16 = (v) => (v & 0x8000 ? neg(v) : v)
/** ObjMotionParams (shared 2ACh): drag period word */
const setDragPeriod = (w, v) => w.wr16(w.at.ObjMotionParams, v)
const traceHit = (w) => ({ x: w.rd16(w.at.TraceHitXY), y: w.rd16(w.at.TraceHitXY + 2) })
const setTraceHit = (w, cx, dx) => { w.wr16(w.at.TraceHitXY, cx); w.wr16(w.at.TraceHitXY + 2, dx) }
const pmaskBit = (w, x, y) => TestTerrainBit(w, x, y).al

/** call by name helpers */
const vectorToDirection32 = (w, ax, bx) => w.call('VectorToDirection32', { ax, bx, si: DIR_GRID_9X9 }).ax
const directionOffset = (w, ax, si, cx, dx) => w.call('DirectionOffset', { ax, si, cx, dx })
const checkWaterSplash = (w, di, cx, dx) => w.call('CheckWaterSplash', { cx, dx, di }).cf
/** PutBOBInBack then AddBOB with the same registers (the push/pop pairs around the first call) */
function burnAndShow(w, ax, bx, cx, dx) {
  w.call('PutBOBInBack', { ax, bx, cx, dx })
  w.call('AddBOB', { ax, bx, cx, dx })
}

// ------------------------------------------------------------------ ProcessObjSlots

/**
 * ProcessObjSlots (0xA8DB-0xA918): per slot with state != 0: prevState = state unless it is 5;
 * state 1 skipped; else ObjSlotTypeCallTable_A91A[type]. A handler that aborts (`pop ax; jmp
 * loc_A905`, JS: returns true) frees the slot (state = prevState = 0); a free slot gets
 * prevState = 0. Then ProcessRopes. Types past the 7-entry table throw OutOfTable.
 */
export function ProcessObjSlots(w) {
  let di = w.at.ObjSlots
  for (let n = 0; n < 10; n++, di = u16(di + 0x20)) {
    const ax = w.rd16(di + S.state)
    if (ax === 0) { w.wr16(di + S.prevState, 0); continue }
    if (w.rd16(di + S.prevState) !== 5) w.wr16(di + S.prevState, ax)
    if (ax === 1) continue
    const type = w.rd16(di + S.objType)
    const fn = OBJ_SLOT_TYPE_CALL_TABLE[type]
    if (!fn) throw new OutOfTable(`ObjSlotTypeCallTable_A91A[${type}] at 0xA8FE`)
    if (fn(w, { di })) { // loc_A905
      w.wr16(di + S.state, 0)
      w.wr16(di + S.prevState, 0)
    }
  }
  ProcessRopes(w)
}

/** ObjSlotNoOp (0xA919): types 0 and 5. */
export function ObjSlotNoOp() {}

/**
 * UpdateSpear (0xA928-0xA9CB), type 3. BallisticStep (drag period 9), direction from the
 * velocity; unless freed or above the map: CheckWaterSplash (abort), new tip DirectionOffset
 * (DirVectorsB), TraceTerrainLine_AEEA from the old tip; on a hit the spear is put half a turn
 * back from the hit point, freed and burnt into the terrain (PutBOBInBack 0C006h + AddBOB).
 * Returns true when it aborts (water).
 */
export function UpdateSpear(w, { di }) {
  return spearOrShell(w, di, DIR_VECTORS_B, (hit) => {
    const dir = w.rd16(di + S.dir)
    const o = directionOffset(w, (dir + 0x10) & 0x1f, DIR_VECTORS_B, hit.x, hit.y)
    w.wr16(di + S.x, o.ax)
    w.wr16(di + S.y, o.bp)
    w.wr16(di + S.state, 0)
    burnAndShow(w, 0xc006, w.rd16(di + S.dir) & 0x0f, u16(o.ax - 7), u16(o.bp - 7))
  })
}

/**
 * UpdateShell (0xA9CC-0xAA67), type 4. Flight as UpdateSpear (DirVectorsD); on a hit: freed,
 * TakeBOBFromBack(8001h) at hit - (0Bh, 0Dh), AddBOB(0C00Ah) at hit - (0Fh, 11h), then
 * BlastNearbyLemmings (terrain) at the hit point.
 */
export function UpdateShell(w, { di }) {
  return spearOrShell(w, di, DIR_VECTORS_D, (hit) => {
    w.wr16(di + S.state, 0)
    const cx = u16(hit.x - 0x0b)
    const dx = u16(hit.y - 0x0d)
    w.call('TakeBOBFromBack', { ax: 0x8001, bx: 0, cx, dx })
    w.call('AddBOB', { ax: 0xc00a, bx: 0, cx: u16(cx - 4), dx: u16(dx - 4) })
    const h = traceHit(w)
    w.call('BlastNearbyLemmings', { cx: h.x, dx: h.y })
  })
}

function spearOrShell(w, di, vectors, onHit) {
  setDragPeriod(w, 9)
  BallisticStep(w, { di })
  w.wr16(di + S.dir, vectorToDirection32(w, w.rd16(di + S.vx), w.rd16(di + S.vy)))
  if (w.rd16(di + S.state) === 0) return false
  if (w.rd16(di + S.prevState) === 5) return false
  if (checkWaterSplash(w, di, w.rd16(di + S.x), w.rd16(di + S.y))) return true
  const o = directionOffset(w, w.rd16(di + S.dir), vectors, w.rd16(di + S.x), w.rd16(di + S.y))
  const t = TraceTerrainLine_AEEA(w, { cx: w.rd16(di + S.tipX), dx: w.rd16(di + S.tipY), ax: o.ax, bx: o.bp })
  if (t.zf) {
    w.wr16(di + S.tipX, t.cx)
    w.wr16(di + S.tipY, t.dx)
    return false
  }
  onHit(traceHit(w))
  return false
}

/**
 * UpdateThrownObject (0xAA68-0xAABE), type 2. Frame = (frame + step) & 3, BallisticStep (period
 * 9), CheckWaterSplash (abort), TraceThickLineToPMaskHit (radius 2) from the old to the new
 * position; on a hit: freed, PutBOBInBack(0C007h, frame) + AddBOB at the last free point.
 * Quirk kept: unlike the other types there is no "freed / above the map" test after
 * BallisticStep, so an object that left the map still runs the water test and the trace.
 */
export function UpdateThrownObject(w, { di }) {
  w.wr16(di + S.dir, (w.rd16(di + S.dir) + w.rd16(di + S.stepRate)) & 3)
  const ox = w.rd16(di + S.x)
  const oy = w.rd16(di + S.y)
  setDragPeriod(w, 9)
  BallisticStep(w, { di })
  if (checkWaterSplash(w, di, w.rd16(di + S.x), w.rd16(di + S.y))) return true
  const r = TraceThickLineToPMaskHit(w, { cx: ox, dx: oy, ax: w.rd16(di + S.x), bx: w.rd16(di + S.y), si: 2 })
  if (!r.cf) return false
  w.wr16(di + S.state, 0)
  burnAndShow(w, 0xc007, w.rd16(di + S.dir), r.cx, r.dx)
  return false
}

/**
 * UpdateArrow (0xAABF-0xAB06), type 1. Line flight (LineProjectileStep; freed -> done;
 * CheckLineProjectileReachedTarget; above the map -> done), state 4 BallisticStepAndAim (no
 * freed / above-map test after it). CheckWaterSplash (abort), TraceProjectileTip; on a hit
 * PutBOBInBack(0C002h, direction) + AddBOB.
 */
export function UpdateArrow(w, { di }) {
  if (w.rd16(di + S.state) !== 4) {
    w.call('LineProjectileStep', { di })
    if (w.rd16(di + S.state) === 0) return false
    CheckLineProjectileReachedTarget(w, { di })
    if (w.rd16(di + S.prevState) === 5) return false
  } else BallisticStepAndAim(w, { di })
  return stickTip(w, di, 0xc002)
}

/**
 * UpdateRopeHead (0xAB07-0xAB6F), type 6. As UpdateArrow, but the ballistic part is inline
 * (period 13h, then freed / above-map tests, then the direction) and the sprite is 0C00Bh.
 */
export function UpdateRopeHead(w, { di }) {
  if (w.rd16(di + S.state) !== 4) {
    w.call('LineProjectileStep', { di })
    if (w.rd16(di + S.state) === 0) return false
    CheckLineProjectileReachedTarget(w, { di })
    if (w.rd16(di + S.prevState) === 5) return false
  } else {
    setDragPeriod(w, 0x13)
    BallisticStep(w, { di })
    if (w.rd16(di + S.state) === 0) return false
    if (w.rd16(di + S.prevState) === 5) return false
    w.wr16(di + S.dir, vectorToDirection32(w, w.rd16(di + S.vx), w.rd16(di + S.vy)))
  }
  return stickTip(w, di, 0xc00b)
}

/** loc_AADC / loc_AB45: water test, tip trace, stick into the terrain. */
function stickTip(w, di, sprite) {
  if (checkWaterSplash(w, di, w.rd16(di + S.x), w.rd16(di + S.y))) return true
  const t = TraceProjectileTip(w, { di })
  if (!t.cf) return false
  burnAndShow(w, sprite, t.ax, t.cx, t.dx)
  return false
}

/**
 * CheckLineProjectileReachedTarget (0xAB70-0xABBF): once x and y have passed the line end
 * point (+4/+6) in the direction of the step signs (+0Ch/+0Eh; signed compares), InitBallistic
 * from the position with velocity = line vector >> 3 (arithmetic), drag period 13h, state 4.
 */
export function CheckLineProjectileReachedTarget(w, { di }) {
  const cx = w.rd16(di + S.x)
  const dx = w.rd16(di + S.y)
  const ex = s16(w.rd16(di + S.x8))
  const ey = s16(w.rd16(di + S.y8))
  if (!(w.rd16(di + S.dragCount) & 0x8000)) { if (s16(cx) < ex) return } else if (s16(cx) > ex) return
  if (!(w.rd16(di + S.gravCount) & 0x8000)) { if (s16(dx) < ey) return } else if (s16(dx) > ey) return
  setDragPeriod(w, 0x13)
  InitBallistic(w, { di, ax: cx, bx: dx, cx: sar3(w.rd16(di + S.vx)), dx: sar3(w.rd16(di + S.vy)) })
  w.wr16(di + S.state, 4)
}

/**
 * TraceProjectileTip (0xABC0-0xAC14). New tip = DirectionOffset(direction, DirVectorsA) from
 * the position; TraceTerrainLine_AEEA from the old tip. Clear (ZF): the returned end point is
 * the new tip, CF = 0. Hit: position = DirectionOffset(direction + 16) from TraceHitXY, slot
 * freed, CF = 1, CX/DX = position - 7, AX = direction.
 * Quirk kept: when the tip does not move, TraceTerrainLine_AEEA returns CX = 0 (see there), so
 * the stored tip x becomes 0.
 */
export function TraceProjectileTip(w, { di }) {
  const o = directionOffset(w, w.rd16(di + S.dir), DIR_VECTORS_A, w.rd16(di + S.x), w.rd16(di + S.y))
  const t = TraceTerrainLine_AEEA(w, { cx: w.rd16(di + S.tipX), dx: w.rd16(di + S.tipY), ax: o.ax, bx: o.bp })
  if (t.zf) {
    w.wr16(di + S.tipX, t.cx)
    w.wr16(di + S.tipY, t.dx)
    return { cf: 0 }
  }
  const h = traceHit(w)
  const o2 = directionOffset(w, (w.rd16(di + S.dir) + 0x10) & 0x1f, DIR_VECTORS_A, h.x, h.y)
  w.wr16(di + S.x, o2.ax)
  w.wr16(di + S.y, o2.bp)
  w.wr16(di + S.state, 0)
  return { cf: 1, cx: u16(o2.ax - 7), dx: u16(o2.bp - 7), ax: w.rd16(di + S.dir) }
}

/** BallisticStepAndAim (0xAC15-0xAC2D): drag period 13h, BallisticStep, direction from the velocity. */
export function BallisticStepAndAim(w, { di }) {
  setDragPeriod(w, 0x13)
  BallisticStep(w, { di })
  w.wr16(di + S.dir, vectorToDirection32(w, w.rd16(di + S.vx), w.rd16(di + S.vy)))
}

/**
 * InitBallistic (0xACCD-0xAD0E). In: DI slot, AX, BX = position, CX, DX = velocity (px/tick),
 * ObjMotionParams (2ACh) = drag period. x,y = AX,BX; x8,y8 = AX<<3, BX<<3; vx,vy = CX<<3, DX<<3;
 * gravity countdown = SpeedToFrameTable[|DX|], drag countdown = the period.
 * Quirk kept: the sign test for |DX| is on DX<<3 (`jns` after the shifts), so |DX| >= 1000h
 * picks the wrong sign (the game's velocities are tiny).
 * Out: AX = drag period, BX = 2*|DX| as computed, CX = vx, DX = vy.
 */
export function InitBallistic(w, { di, ax, bx, cx, dx }) {
  w.wr16(di + S.x, ax)
  w.wr16(di + S.y, bx)
  w.wr16(di + S.x8, shl3(ax))
  w.wr16(di + S.y8, shl3(bx))
  cx = shl3(cx)
  w.wr16(di + S.vx, cx)
  ax = u16(dx)
  dx = shl3(dx)
  w.wr16(di + S.vy, dx)
  if (dx & 0x8000) ax = neg(ax)
  bx = u16(ax * 2)
  w.wr16(di + S.gravCount, w.cs16(u16(SPEED_TO_FRAME_TABLE + bx)))
  ax = w.rd16(w.at.ObjMotionParams)
  w.wr16(di + S.dragCount, ax)
  return { ax, bx, cx, dx }
}

/**
 * BallisticStep (0xAD0F-0xAE01). In: DI slot, ObjMotionParams = drag period. x8 += vx; while
 * |vx| > 8 the drag countdown runs and at -1 |vx| drops by 8 and it reloads; y8 += vy; when the
 * gravity countdown passes -1, vy = min(vy + 8, 40h) and the countdown reloads from
 * SpeedToFrameTable[(|vy| >> 2) & ~1 bytes] + |vx| >> 4. Map bounds on x8>>3 / y8>>3 (signed):
 * x >= MAP.scrollMaxX + 158h or x <= MAP.scrollMinX - 8 -> state = prevState = 0; else
 * y <= MAP.scrollMinY - 8 -> prevState 5; y < MAP.scrollMaxY + 0B8h -> prevState = state.
 * Header contradiction: unlike LineProjectileStep, y >= scrollMaxY + 0B8h (below the map) does
 * NOT free the slot here - it changes nothing (0xADC4 jumps straight to the store).
 */
export function BallisticStep(w, { di }) {
  let cx = w.rd16(di + S.x8)
  let dx = w.rd16(di + S.y8)
  let ax = w.rd16(di + S.vx)
  let bx = w.rd16(di + S.vy)
  let si = w.rd16(di + S.dragCount)
  let bp = w.rd16(di + S.gravCount)
  const period = w.rd16(w.at.ObjMotionParams)
  if (ax !== 0) {
    cx = u16(cx + ax)
    if (!(ax & 0x8000)) {
      if (s16(ax) > 8) {
        si = u16(si - 1)
        if (si & 0x8000) { ax = u16(ax - 8); si = period }
      }
    } else if (s16(ax) < -8) {
      si = u16(si - 1)
      if (si & 0x8000) { ax = u16(ax + 8); si = period }
    }
  }
  dx = u16(dx + bx)
  bp = u16(bp - 1)
  if (bp & 0x8000) {
    bx = u16(bx + 8)
    if (s16(bx) > 0x40) bx = 0x40
    const k = (abs16(bx) >>> 2) & 0xfffe
    bp = w.cs16(u16(SPEED_TO_FRAME_TABLE + k))
    bp = u16(bp + (abs16(ax) >>> 4))
  }
  w.wr16(di + S.vx, ax)
  w.wr16(di + S.vy, bx)
  w.wr16(di + S.dragCount, si)
  w.wr16(di + S.gravCount, bp)
  const M = w.at.MAP
  const px = s16(sar3(cx))
  if (px >= s16(u16(w.rd16(M + 0x18) + 0x158)) || px <= s16(u16(w.rd16(M + 0x14) - 8))) {
    w.wr16(di + S.state, 0)
    w.wr16(di + S.prevState, 0)
  } else {
    const py = s16(sar3(dx))
    if (py < s16(u16(w.rd16(M + 0x1a) + 0xb8))) {
      if (py <= s16(u16(w.rd16(M + 0x16) - 8))) w.wr16(di + S.prevState, 5)
      else w.wr16(di + S.prevState, w.rd16(di + S.state))
    }
  }
  w.wr16(di + S.x8, cx)
  w.wr16(di + S.y8, dx)
  w.wr16(di + S.x, sar3(cx))
  w.wr16(di + S.y, sar3(dx))
}

// ------------------------------------------------------------------ line tracing

/** shared Bresenham setup of TraceTerrainLine_AEEA / TraceThickLineToPMaskHit / RasterizeLine */
function lineSetup(cx, dx, ax, bx) {
  let sx = 1
  let sy = 1
  ax = u16(ax - cx)
  if (ax & 0x8000) { ax = neg(ax); sx = 0xffff }
  bx = u16(bx - dx)
  if (bx & 0x8000) { bx = neg(bx); sy = 0xffff }
  return { sx, sy, adx: ax, ady: bx }
}

/**
 * TraceTerrainLine_AEEA (0xAEEA-0xB08C, far-called within the module). In: CX, DX = from,
 * AX, BX = to. Bresenham from the point after `from` to `to` (major axis by a signed compare
 * of |dx| > |dy|); each point and the one above it are tested in PMASK.
 * No hit: CF = 1, ZF = 1, TraceHitXY = CX,DX = end point. Hit: CF = 0, TraceHitXY = the solid
 * point (the upper one if only that one is solid), CX,DX = that point stepped back one
 * Bresenham step (major axis always, minor axis when the error term allows); ZF = whether
 * the last subtraction of that back step gave 0 (normally clear).
 * Quirk kept: a zero-length line (from = to) returns CX = 0 and TraceHitXY = (0, DX)
 * (`mov cx,bx` with BX = |dy| = 0 at loc_AFA9).
 * Out also: AX = error term, BX = last x.
 */
export function TraceTerrainLine_AEEA(w, { cx, dx, ax, bx }) {
  let X = u16(cx)
  let Y = u16(dx)
  const { sx, sy, adx, ady } = lineSetup(cx, dx, ax, bx)
  ax = adx
  bx = ady
  if ((ax | bx) === 0) { // loc_AFA9 with BX = 0
    setTraceHit(w, bx, dx)
    return { cf: 1, zf: 1, cx: bx, dx, ax, bx }
  }
  let e
  if (s16(adx) > s16(ady)) {
    let n = adx
    e = adx >>> 1
    do {
      bx = u16(X + sx)
      dx = Y
      e = u16(e - ady)
      if (e & 0x8000) { dx = u16(dx + sy); e = u16(e + adx) }
      X = bx
      Y = dx
      let hit = pmaskBit(w, bx, dx)
      if (!hit && pmaskBit(w, bx, u16(dx - 1))) { Y = u16(Y - 1); hit = 1 } // loc_AFBA
      if (hit) { // loc_AFBD
        cx = X
        dx = Y
        setTraceHit(w, cx, dx)
        cx = u16(cx - sx)
        e = u16(u16(e - adx) + ady)
        let zf = 0
        if (!(e & 0x8000)) { dx = u16(dx - sy); zf = dx === 0 ? 1 : 0 }
        return { cf: 0, zf, cx, dx, ax: e, bx }
      }
      n = u16(n - 1)
    } while (n !== 0)
  } else {
    let n = ady
    e = ady >>> 1
    do {
      bx = X
      dx = u16(Y + sy)
      e = u16(e - adx)
      if (e & 0x8000) { bx = u16(bx + sx); e = u16(e + ady) }
      X = bx
      Y = dx
      let hit = pmaskBit(w, bx, dx)
      if (!hit && pmaskBit(w, bx, u16(dx - 1))) { Y = u16(Y - 1); hit = 1 } // loc_B067
      if (hit) { // loc_B06A
        cx = X
        dx = Y
        setTraceHit(w, cx, dx)
        dx = u16(dx - sy)
        e = u16(u16(e - ady) + adx)
        let zf = 0
        if (!(e & 0x8000)) { cx = u16(cx - sx); zf = cx === 0 ? 1 : 0 }
        return { cf: 0, zf, cx, dx, ax: e, bx }
      }
      n = u16(n - 1)
    } while (n !== 0)
  }
  // loc_AFA9
  setTraceHit(w, bx, dx)
  return { cf: 1, zf: 1, cx: bx, dx, ax: e, bx }
}

/**
 * TraceThickLineToPMaskHit (0xB08D-0xB2F3). In: CX, DX = from, AX, BX = to, SI = radius r.
 * Bresenham as TraceTerrainLine_AEEA; at each point (x, y) it tests (x+r, y), (x+2r, y+r),
 * (x+r, y+2r), (x, y+r) in PMASK. Clear: CF = 0, CX = last x, DX = last y + r (the probe walk
 * leaves DX there). Hit: CF = 1, CX,DX = the point stepped back: x-major: CX = x - sx and
 * DX = y - sy when the error term allows.
 * Quirk kept: on the y-major path the first three probes jump to the x-major back step
 * (loc_B1C5: x - sx, error - |dx| + |dy|, y - sy if >= 0) and only the fourth probe uses the
 * y-major one (loc_B2DA: y - sy, error - |dy| + |dx|, x - sx if >= 0).
 * A zero-length line returns CF = 0, CX = 0 (as TraceTerrainLine_AEEA).
 * Out also: AX = error term, BX = last probe x.
 */
export function TraceThickLineToPMaskHit(w, { cx, dx, ax, bx, si }) {
  let X = u16(cx)
  let Y = u16(dx)
  const r = u16(si)
  const { sx, sy, adx, ady } = lineSetup(cx, dx, ax, bx)
  if ((adx | ady) === 0) return { cf: 0, cx: ady, dx, ax: adx, bx: ady }
  let e
  const backX = () => { // loc_B1C5
    let cx2 = u16(X - sx)
    let dx2 = Y
    e = u16(u16(e - adx) + ady)
    if (!(e & 0x8000)) dx2 = u16(dx2 - sy)
    return { cf: 1, cx: cx2, dx: dx2, ax: e, bx }
  }
  const backY = () => { // loc_B2DA
    let cx2 = X
    const dx2 = u16(Y - sy)
    e = u16(u16(e - ady) + adx)
    if (!(e & 0x8000)) cx2 = u16(cx2 - sx)
    return { cf: 1, cx: cx2, dx: dx2, ax: e, bx }
  }
  const xMajor = s16(adx) > s16(ady)
  let n = xMajor ? adx : ady
  e = n >>> 1
  do {
    if (xMajor) {
      bx = u16(X + sx)
      dx = Y
      e = u16(e - ady)
      if (e & 0x8000) { dx = u16(dx + sy); e = u16(e + adx) }
    } else {
      bx = X
      dx = u16(Y + sy)
      e = u16(e - adx)
      if (e & 0x8000) { bx = u16(bx + sx); e = u16(e + ady) }
    }
    X = bx
    Y = dx
    bx = u16(bx + r)
    if (pmaskBit(w, bx, dx)) return backX()
    bx = u16(bx + r); dx = u16(dx + r)
    if (pmaskBit(w, bx, dx)) return backX()
    bx = u16(bx - r); dx = u16(dx + r)
    if (pmaskBit(w, bx, dx)) return backX()
    bx = u16(bx - r); dx = u16(dx - r)
    if (pmaskBit(w, bx, dx)) return xMajor ? backX() : backY()
    n = u16(n - 1)
  } while (n !== 0)
  return { cf: 0, cx: bx, dx, ax: e, bx } // loc_B1BD
}

// ------------------------------------------------------------------ ropes

/**
 * ProcessRopes (0xB49D-0xB533). Per active rope: head slot prevState 0 or 5 -> rope freed.
 * Else RasterizeLine from the last head position to the head into BigObjWorkBuffer and append
 * the points (count + 1 each; reaching maxCount -> the head's prevState = 0 and the rope is
 * freed, writePtr/count NOT stored). If the head stopped (state 0): every point is plotted with
 * PutPixelInBack(AL = 4), DrawRopes, head prevState = 0, rope freed.
 * Quirks kept: for a zero-length move RasterizeLine leaves CX = the old x, used as the copy
 * count (stale buffer points are appended); a count of 0 loops 65536 times.
 */
export function ProcessRopes(w) {
  let di = w.at.RopeSlots
  for (let n = 0; n < 2; n++, di = u16(di + 0x10e)) {
    if (w.rd16(di + R.state) === 0) continue
    let si = w.rd16(di + R.headSlot)
    const prev = w.rd16(si + S.prevState)
    if (prev === 0 || prev === 5) { w.wr16(di + R.state, 0); continue }
    const cx0 = w.rd16(di + R.lastX)
    const dx0 = w.rd16(di + R.lastY)
    const ax0 = w.rd16(si + S.x)
    const bx0 = w.rd16(si + S.y)
    w.wr16(di + R.lastX, ax0)
    w.wr16(di + R.lastY, bx0)
    let cx = RasterizeLine(w, { cx: cx0, dx: dx0, ax: ax0, bx: bx0, si: w.at.BigObjWorkBuffer }).cx
    let src = w.at.BigObjWorkBuffer
    let ax = w.rd16(di + R.count)
    const bx = w.rd16(di + R.maxCount)
    let dst = w.rd16(di + R.writePtr)
    let full = false
    for (;;) {
      w.wr16(dst, w.rd16(src)); src = u16(src + 2); dst = u16(dst + 2)
      w.wr16(dst, w.rd16(src)); src = u16(src + 2); dst = u16(dst + 2)
      ax = u16(ax + 1)
      if (s16(ax) >= s16(bx)) { full = true; break }
      cx = u16(cx - 1)
      if (cx === 0) break
    }
    if (!full) {
      w.wr16(di + R.writePtr, dst)
      w.wr16(di + R.count, ax)
      si = w.rd16(di + R.headSlot)
      if (w.rd16(si + S.state) !== 0) continue
      let p = u16(di + R.points)
      let c = w.rd16(di + R.count)
      do {
        const px = w.rd16(p)
        const py = w.rd16(p + 2)
        p = u16(p + 4)
        w.call('PutPixelInBack', { al: 4, cx: px, dx: py })
        c = u16(c - 1)
      } while (c !== 0)
      DrawRopes(w)
      // DrawRopes does not preserve DI: it leaves it past the second rope (RopeSlots + 21Ch =
      // BigObjWorkBuffer), so loc_B51B/loc_B523 below clear THAT "record" - not this rope,
      // not its head (both are cleaned up one tick later: the head slot is free, so
      // ProcessObjSlots zeroes its prevState and the next ProcessRopes frees the rope).
      const stray = u16(w.at.RopeSlots + 2 * 0x10e)
      w.wr16(w.rd16(stray + R.headSlot) + S.prevState, 0)
      w.wr16(stray + R.state, 0)
      continue
    }
    w.wr16(w.rd16(di + R.headSlot) + S.prevState, 0) // loc_B51B
    w.wr16(di + R.state, 0) // loc_B523
  }
}

/**
 * DrawRopes (0xB534-0xB564): per active rope BuildRopeChainCode, PointListBufferPtr =
 * PointListBuffer, DrawPointList(AX = code count, BX = 0, CX,DX = first point, SI =
 * &PointListBufferPtr).
 */
export function DrawRopes(w) {
  let di = w.at.RopeSlots
  for (let n = 0; n < 2; n++, di = u16(di + 0x10e)) {
    if (w.rd16(di + R.state) === 0) continue
    const ax = BuildRopeChainCode(w, { di }).cx
    const si = w.at.PointListBufferPtr
    w.wr16(si, w.at.PointListBuffer)
    w.call('DrawPointList', { ax, bx: 0, cx: w.rd16(di + R.points), dx: w.rd16(di + R.points + 2), si })
  }
}

/**
 * RasterizeLine (0xB565-0xB5EC). In: CX,DX = from (excluded), AX,BX = to, SI -> buffer.
 * Writes the Bresenham points (x, y words); y-major when |dy| > |dx| (signed). Out: CX = the
 * point count; identical points: nothing written, CX unchanged. Also AX/BX = |dx|/|dy|,
 * DX = last y, SI past the last point.
 */
export function RasterizeLine(w, { cx, dx, ax, bx, si }) {
  const { sx, sy, adx, ady } = lineSetup(cx, dx, ax, bx)
  if ((adx | ady) === 0) return { cx, dx, ax: adx, bx: ady, si }
  const yMajor = s16(ady) > s16(adx)
  const n = yMajor ? ady : adx
  let e = n >>> 1
  let k = n
  do {
    if (yMajor) {
      dx = u16(dx + sy)
      e = u16(e - adx)
      if (e & 0x8000) { cx = u16(cx + sx); e = u16(e + ady) }
    } else {
      cx = u16(cx + sx)
      e = u16(e - ady)
      if (e & 0x8000) { dx = u16(dx + sy); e = u16(e + adx) }
    }
    w.wr16(si, cx)
    w.wr16(si + 2, dx)
    si = u16(si + 4)
    k = u16(k - 1)
  } while (k !== 0)
  return { cx: n, dx, ax: adx, bx: ady, si }
}

/**
 * BuildRopeChainCode (0xB5ED-0xB66B). In: DI rope. PointListBuffer = 3 zero bytes, then one
 * StepDirectionCode per point step, two per byte (high nibble first). Out: CX = code count.
 * Quirk kept: it makes `count` codes from `count` + 1 points - the last one reads the stale
 * slot after the stored points; a count of 0 runs 65536 codes over the whole segment.
 */
export function BuildRopeChainCode(w, { di }) {
  let c = w.rd16(di + R.count)
  let n = 0
  let s = u16(di + R.points)
  let d = w.at.PointListBuffer
  let px = w.rd16(s)
  let py = w.rd16(s + 2)
  s = u16(s + 4)
  w.wr8(d, 0)
  w.wr16(d + 1, 0)
  d = u16(d + 3)
  for (;;) {
    let cx = w.rd16(s)
    let dx = w.rd16(s + 2)
    s = u16(s + 4)
    let code = StepDirectionCode(w, { ax: px, bx: py, cx, dx }).ax
    px = cx; py = dx
    w.wr8(d, (code << 4) & 0xff)
    n = u16(n + 1)
    c = u16(c - 1)
    if (c === 0) return { cx: n }
    cx = w.rd16(s)
    dx = w.rd16(s + 2)
    s = u16(s + 4)
    code = StepDirectionCode(w, { ax: px, bx: py, cx, dx }).ax
    px = cx; py = dx
    w.wr8(d, w.rd8(d) | (code & 0xff))
    d = u16(d + 1)
    n = u16(n + 1)
    c = u16(c - 1)
    if (c === 0) return { cx: n }
  }
}

/**
 * StepDirectionCode (0xB66C-0xB699). In: AX,BX = previous point, CX,DX = next point. Out: AL =
 * 0 up, 1 up-right, 2 right, 3 down-right, 4 down / no move, 5 down-left, 6 left, 7 up-left
 * (AH kept). Quirk kept: x uses a signed compare (jg), but "up/down" for a sideways step is the
 * SIGN of the 16-bit difference dy - by (js/jns), not a signed compare.
 */
export function StepDirectionCode(w, { ax, bx, cx, dx }) {
  let al
  if (cx === ax) al = s16(dx) < s16(bx) ? 0 : 4
  else {
    const up = u16(dx - bx) & 0x8000
    if (s16(cx) > s16(ax)) al = dx === bx ? 2 : up ? 1 : 3
    else al = dx === bx ? 6 : up ? 7 : 5
  }
  return { ax: (ax & 0xff00) | al }
}

// ------------------------------------------------------------------ balloons

/**
 * CheckProjectilesVsBalloons (0xB69A-0xB6DD): for each of the TotalReleased lemmings that is
 * live and in state 4 (BALLOONER), every slot with state != 0 and type != 0 goes through
 * ObjSlotTypeCallTable_B6DE[type - 1] (ProjectileHitsBalloon, BalloonCheckNone for type 2).
 */
export function CheckProjectilesVsBalloons(w) {
  let si = w.at.Lemmings
  let c = w.rd16(w.at.TotalReleased)
  if (c === 0) return
  do {
    if (w.rd16(si) !== 0xffff && w.rd16(si + 0x10) === 4) {
      let di = w.at.ObjSlots
      for (let n = 0; n < 10; n++, di = u16(di + 0x20)) {
        if (w.rd16(di + S.state) === 0) continue
        const t = w.rd16(di + S.objType)
        if (t === 0) continue
        const fn = BALLOON_CALL_TABLE[u16(t - 1)]
        if (!fn) throw new OutOfTable(`ObjSlotTypeCallTable_B6DE[${u16(t - 1)}] at 0xB6CA`)
        fn(w, { si, di })
      }
    }
    si = u16(si + 0x42)
    c = u16(c - 1)
  } while (c !== 0)
}

/** BalloonCheckNone (0xB6EA): type 2. */
export function BalloonCheckNone() {}

/**
 * ProjectileHitsBalloon (0xB6EB-0xB732). In: SI lemming (state 4), DI slot. Tip inside
 * x-7 < tipX < x+7, y-1Eh < tipY < y-0Ah (signed): frame 12h, +28h = 0C001h, +2Ah = 0,
 * +2Ch = x-20h, +2Eh = y-40h.
 */
export function ProjectileHitsBalloon(w, { si, di }) {
  const x = w.rd16(si)
  const y = w.rd16(si + 2)
  let cx = u16(x - 7)
  let dx = u16(y - 0x14)
  const tx = s16(w.rd16(di + S.tipX))
  const ty = s16(w.rd16(di + S.tipY))
  if (tx <= s16(cx)) return
  cx = u16(cx + 0x0e)
  if (tx >= s16(cx)) return
  dx = u16(dx + 0x0a)
  if (ty >= s16(dx)) return
  dx = u16(dx - 0x14)
  if (ty <= s16(dx)) return
  w.wr8(si + 0x14, 0x12)
  w.wr16(si + 0x28, 0xc001)
  w.wr16(si + 0x2a, 0)
  w.wr16(si + 0x2c, u16(x - 0x20))
  w.wr16(si + 0x2e, u16(y - 0x40))
}

const OBJ_SLOT_TYPE_CALL_TABLE = [ObjSlotNoOp, UpdateArrow, UpdateThrownObject, UpdateSpear, UpdateShell, ObjSlotNoOp, UpdateRopeHead]
const BALLOON_CALL_TABLE = [ProjectileHitsBalloon, BalloonCheckNone, ProjectileHitsBalloon, ProjectileHitsBalloon, ProjectileHitsBalloon, ProjectileHitsBalloon]
