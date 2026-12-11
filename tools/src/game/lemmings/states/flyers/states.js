/**
 * Family "flyers": the per-tick handlers of the fan-driven states (PROCESS.RKO) and their
 * local helper TwisterDigStep. Cross-family routines are reached by name (AddBOB,
 * TakeBOBFromBack) or through callShared (TraceLineToPMaskHit, CheckLevelCollisionAlongDeltaTable).
 */
import { L } from '../../record.js'
import { u16, s8, s16 } from '../../world.js'
import { TestTerrainBit, RemoveLemming } from '../../primitives.js'
import { TransitionLemmState, TransitionLemmState_thunkA, TransitionLemmState_thunkB } from '../../transition.js'
import {
  FanDriftBallooner, FanDriftMagicCarpet, FanDriftJetPack, FanDriftIcarusWings, FanDriftHangGlider,
  FanDriftTwister, FanDriftParachuter, FanDriftSurfer,
} from './fandrift.js'
import {
  ScanPMaskOffsetList, MoveToPointStopAtPMask, BounceOffPMaskEdge, TraceToProbePoint, CountClearRowsDown,
  callShared, TraceLineToPMaskHitLocal, CheckLevelCollisionAlongDeltaTableLocal,
} from './pmask.js'

/** PROCESS code tables read by the handlers below. */
export const FLYER_CODE = Object.freeze({
  LemmState04FrameTable: 0x5257, // (frame, dyUp) words, indexed by Lemming.frame
  LemmState04ProbeList: 0x529b, // ScanPMaskOffsetList list, balloon outline
  LemmState22StepJumpTable: 0x5ecc, // entry -1 (the code indexes it at 5ECEh with 2*cbw(step))
  LemmState22StepTable: 0x5ed6, // (frame, step) bytes, indexed by Lemming.vx (byte offset)
  LemmState46ProbeDeltas: 0x6fc3,
})

/**
 * LemmState04EnterAngleMove (0x51CA-0x5256), state 4 BALLOONER. scratch28 = C001h (popped,
 * set by projectiles) -> falling. frame++ (11h wraps to 9). Only when frame > 7 (SIGNED byte
 * compare, so a frame >= 80h after the increment does not drift): FanDriftBallooner; a target
 * y < 0 (signed) removes the lemming; MoveToPointStopAtPMask moves there; a solid pixel on the
 * balloon outline (ScanPMaskOffsetList) pops it: AddBOB(C001h, 0, x-18h, y-38h), FXNumber 3,
 * falling. Otherwise the balloon BOB for DrawLemmSprites: scratch28 = C000h, scratch2A/dy from
 * LemmState04FrameTable[frame], scratch2C/2E = (x-7, y-dy). Frames past the 17-entry table
 * (only from a frame > 10h on entry; the loop keeps 9..10h) read the code after it, as the
 * original does (w.code is the bound, relocated segment, so these reads match too).
 */
export function LemmState04EnterAngleMove(w, si) {
  if (w.rd16(si + L.scratch28) === 0xc001) return TransitionLemmState_thunkA(w, si)
  let al = (w.rd8(si + L.frame) + 1) & 0xff
  if (al === 0x11) al = 9
  w.wr8(si + L.frame, al)
  if (s8(al) > 7) {
    const f = FanDriftBallooner(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
    if (f.dx & 0x8000) return RemoveLemming(w, si)
    const m = MoveToPointStopAtPMask(w, si, w.rd16(si + L.x), w.rd16(si + L.y), f.bx, f.dx)
    w.wr16(si + L.x, m.cx)
    w.wr16(si + L.y, m.dx)
    if (!ScanPMaskOffsetList(w, FLYER_CODE.LemmState04ProbeList, m.cx, m.dx).zf) {
      w.call('AddBOB', { ax: 0xc001, bx: 0, cx: u16(m.cx - 0x18), dx: u16(m.dx - 0x38) })
      w.wr16(w.at.FXNumber, 3)
      return TransitionLemmState(w, si, 0x40)
    }
  }
  const di = u16(FLYER_CODE.LemmState04FrameTable + w.rd8(si + L.frame) * 4)
  w.wr16(si + L.scratch28, 0xc000)
  w.wr16(si + L.scratch2A, w.cs16(di))
  w.wr16(si + L.scratch2C, u16(w.rd16(si + L.x) - 7))
  w.wr16(si + L.scratch2E, u16(w.rd16(si + L.y) - w.cs16(u16(di + 2))))
  return undefined
}

/**
 * LemmState14AimAndLaunch (0x5913-0x5991), state 14 MAGIC CARPET. Frames below 10h (signed)
 * unroll the carpet (frame++, y-- on reaching 10h). Then frames loop 10h..1Bh; lift
 * (FanVector+2, shared 1DFh) = FF6Ah, or (8 - clear rows below) << 6 when ground is within 8
 * rows; FanDriftMagicCarpet; the target is (x + 2*dir, drift y) - the drift's own x step is
 * ignored - into ProbePointXY; target y < 0 removes the lemming; BounceOffPMaskEdge moves there,
 * and not moving at all -> falling.
 */
export function LemmState14AimAndLaunch(w, si) {
  let bl = w.rd8(si + L.frame)
  if (s8(bl) < 0x10) {
    bl = (bl + 1) & 0xff
    w.wr8(si + L.frame, bl)
    if (bl === 0x10) w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
    return undefined
  }
  bl = (bl + 1) & 0xff
  if (bl === 0x1c) bl = 0x10
  w.wr8(si + L.frame, bl)
  const lift = w.at.FanVector + 2
  w.wr16(lift, 0xff6a)
  const x = w.rd16(si + L.x)
  const y = w.rd16(si + L.y)
  const c = CountClearRowsDown(w, x, y, 8)
  if (!c.zf) w.wr16(lift, u16((8 - c.bx) << 6))
  const f = FanDriftMagicCarpet(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
  const d = w.rd16(si + L.dir)
  const tx = u16(f.bx + d + d)
  w.wr16(w.at.ProbePointXY, tx)
  w.wr16(w.at.ProbePointXY + 2, f.dx)
  if (f.dx & 0x8000) return RemoveLemming(w, si)
  const ox = w.rd16(si + L.x)
  const oy = w.rd16(si + L.y)
  const b = BounceOffPMaskEdge(w, si, ox, oy)
  w.wr16(si + L.x, b.cx)
  w.wr16(si + L.y, b.dx)
  if (ox === b.cx && oy === b.dx) TransitionLemmState(w, si, 0x40)
  return undefined
}

/**
 * LemmState22CyclicPhaseDispatch (0x5E69-0x5ECB), state 22 FLOATER. Lemming.vx is a byte
 * offset into LemmState22StepTable: frame = entry low byte; vx = (vx == 1Eh ? 0Eh : vx) + 2;
 * the high byte (signed) picks the step through LemmState22StepJumpTable (base 5ECEh, so step
 * -1 reads 5ECCh): -1 -> y -= 1 (it RISES one pixel), 0 -> y += 0, 1/2/3 -> fall up to 1/2/3
 * px, testing the current foot pixel before each 1-px drop and becoming a walker when it is
 * solid. Correction to the asm header ("0..2 = drop up to 3/2/1 px"): step k drops up to k px.
 * A vx outside the table (odd, or past 1Eh) jumps wherever the bytes there point, as the
 * original would; only the four real targets are transcribed (others throw).
 */
export function LemmState22CyclicPhaseDispatch(w, si) {
  let bx = w.rd16(si + L.vx)
  const ax = w.cs16(u16(bx + FLYER_CODE.LemmState22StepTable))
  w.wr8(si + L.frame, ax)
  if (bx === 0x1e) bx = 0x0e
  bx = u16(bx + 2)
  w.wr16(si + L.vx, bx)
  const step = s8(ax >> 8)
  const target = w.cs16(u16(FLYER_CODE.LemmState22StepJumpTable + 2 + step * 2))
  let drops
  switch (target) {
    case 0x5e8e: // loc_5E8E: y += cbw(step)
      w.wr16(si + L.y, u16(w.rd16(si + L.y) + step))
      return undefined
    case 0x5e92: drops = 3; break
    case 0x5ea5: drops = 2; break
    case 0x5eb8: drops = 1; break
    default: throw new Error(`LemmState22: step ${step} jumps to ${target.toString(16)} (vx ${bx.toString(16)} outside the table)`)
  }
  for (let k = 0; k < drops; k++) {
    const dx = w.rd16(si + L.y)
    if (!TestTerrainBit(w, w.rd16(si + L.x), dx).zf) return TransitionLemmState_thunkB(w, si)
    w.wr16(si + L.y, u16(dx + 1))
  }
  return undefined
}

/**
 * LemmState38HoldAndRetry (0x6DF3-0x6E58), state 38 SURFER. Frames below 0Bh (signed): frame++
 * only. Then FanDriftSurfer moves x (its y is ignored). No x movement: byte scratch28 counts
 * down -> drown (5Dh) at 0; else frame++ looping 0Bh..13h. Movement: frame 0Bh, scratch28 =
 * 2Dh, and a solid pixel at (x + 10*dir, y) -> y--, state 1 (JUMPER).
 */
export function LemmState38HoldAndRetry(w, si) {
  let bl = w.rd8(si + L.frame)
  if (s8(bl) < 0x0b) {
    w.wr8(si + L.frame, bl + 1)
    return undefined
  }
  const ox = w.rd16(si + L.x)
  const f = FanDriftSurfer(w, si, ox, w.rd16(si + L.y))
  w.wr16(si + L.x, f.bx)
  if (ox === f.bx) {
    const c = (w.rd8(si + L.scratch28) - 1) & 0xff
    w.wr8(si + L.scratch28, c)
    if (c === 0) { TransitionLemmState(w, si, 0x5d); return undefined }
    bl = (bl + 1) & 0xff
    if (bl >= 0x14) bl = 0x0b
    w.wr8(si + L.frame, bl)
    return undefined
  }
  w.wr8(si + L.frame, 0x0b)
  w.wr8(si + L.scratch28, 0x2d)
  const d = w.rd16(si + L.dir)
  const cx = u16(w.rd16(si + L.x) + d + d + (d << 3))
  const dx = w.rd16(si + L.y)
  if (TestTerrainBit(w, cx, dx).zf) return undefined
  w.wr16(si + L.y, u16(dx - 1))
  return TransitionLemmState(w, si, 1)
}

/**
 * LemmState40TargetSeekOrRespawn (0x6E59-0x6EAE), state 40 PARACHUTER. frame = (frame+1) & 0Fh;
 * FanDriftParachuter gives the next x - its y is discarded: the lemming always traces toward
 * (drift x, y+1) with TraceLineToPMaskHit, so the fan's vertical push only changes the stored
 * vy. Free -> move, canopy BOB (scratch28 = C013h, scratch2A = frame, scratch2C/2E = (x-8,
 * y-11h)); blocked -> TraceHitXY (last free point), walker.
 */
export function LemmState40TargetSeekOrRespawn(w, si) {
  const bl = (w.rd8(si + L.frame) + 1) & 0x0f
  w.wr8(si + L.frame, bl)
  const f = FanDriftParachuter(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
  const y = w.rd16(si + L.y)
  const t = callShared(w, 'TraceLineToPMaskHit', { cx: w.rd16(si + L.x), dx: y, ax: f.bx, bx: u16(y + 1) }, TraceLineToPMaskHitLocal)
  if (t.zf) {
    w.wr16(si + L.x, t.cx)
    w.wr16(si + L.y, t.dx)
    w.wr16(si + L.scratch28, 0xc013)
    w.wr16(si + L.scratch2A, w.rd8(si + L.frame) & 0x0f)
    w.wr16(si + L.scratch2C, u16(t.cx - 8))
    w.wr16(si + L.scratch2E, u16(t.dx - 0x11))
    return undefined
  }
  w.wr16(si + L.x, w.rd16(w.at.TraceHitXY))
  w.wr16(si + L.y, w.rd16(w.at.TraceHitXY + 2))
  return TransitionLemmState(w, si, 0)
}

/**
 * LemmState43JetPackGroundFollow (0x6EAF-0x6F6E), state 43 JET PACK. Lift (shared 1DFh) =
 * (11h - clear rows below) << 6 with ground within 0Ch rows (inline CountClearRowsDown), else
 * FED4h. FanDriftJetPack -> ProbePointXY; y < 0 removes; BounceOffPMaskEdge moves there.
 * scratch28 (fuel word) -1, 0 -> falling. scratch2A = (scratch2A+1) & 7 (flame). Body frame:
 * x == target x -> 4; x < target (signed; blocked short of it while flying right) -> frame 6
 * stays, else frame+1 if > 3 (signed) else 4; x > target -> frame 2 stays, else frame+1 if
 * <= 2 (signed) else 1.
 */
export function LemmState43JetPackGroundFollow(w, si) {
  const lift = w.at.FanVector + 2
  const c = CountClearRowsDown(w, w.rd16(si + L.x), w.rd16(si + L.y), 0x0c)
  w.wr16(lift, c.zf ? 0xfed4 : u16((0x11 - c.bx) << 6))
  const f = FanDriftJetPack(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
  w.wr16(w.at.ProbePointXY, f.bx)
  w.wr16(w.at.ProbePointXY + 2, f.dx)
  if (f.dx & 0x8000) return RemoveLemming(w, si)
  const b = BounceOffPMaskEdge(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
  w.wr16(si + L.x, b.cx)
  w.wr16(si + L.y, b.dx)
  const fuel = u16(w.rd16(si + L.scratch28) - 1)
  w.wr16(si + L.scratch28, fuel)
  if (fuel === 0) { TransitionLemmState(w, si, 0x40); return undefined }
  w.wr16(si + L.scratch2A, (w.rd16(si + L.scratch2A) + 1) & 7)
  let al = w.rd8(si + L.frame)
  const tx = w.rd16(w.at.ProbePointXY)
  if (b.cx === tx) { w.wr8(si + L.frame, 4); return undefined }
  if (s16(b.cx) < s16(tx)) {
    if (al === 6) return undefined
    al = (al + 1) & 0xff
    w.wr8(si + L.frame, s8(al) > 3 ? al : 4)
    return undefined
  }
  if (al === 2) return undefined
  al = (al + 1) & 0xff
  w.wr8(si + L.frame, s8(al) <= 2 ? al : 1)
  return undefined
}

/**
 * TwisterDigStep (0x6FAE-0x6FC1): TakeBOBFromBack(800Ah, 0, x + hotX, y + hotY); CX, DX kept.
 */
export function TwisterDigStep(w, si, cx, dx) {
  w.call('TakeBOBFromBack', { ax: 0x800a, bx: 0, cx: u16(cx + w.rd16(si + L.hotX)), dx: u16(dx + w.rd16(si + L.hotY)) })
}

/**
 * LemmState46ScanAheadShort (0x6F6F-0x6FAD), state 46 TWISTER. frame = (frame+1) & 0Fh;
 * FanDriftTwister moves the lemming; TwisterDigStep removes terrain there; no solid pixel in
 * the 5 rows y..y+4 -> falling; else CheckLevelCollisionAlongDeltaTable(LemmState46ProbeDeltas,
 * 4) -> walker on steel. Quirk kept: the walker transition loads only BL = 0 (`mov bl, 0`), BH is
 * whatever CheckLevelCollisionAlongDeltaTable left (the cell word's high byte); harmless, since
 * only MagnoBootTransitionVeto reads BH and it needs state 19h.
 */
export function LemmState46ScanAheadShort(w, si) {
  w.wr8(si + L.frame, (w.rd8(si + L.frame) + 1) & 0x0f)
  const f = FanDriftTwister(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
  const cx = f.bx
  let dx = f.dx
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  TwisterDigStep(w, si, cx, dx)
  let found = false
  for (let k = 0; k < 5; k++) {
    if (!TestTerrainBit(w, cx, dx).zf) { found = true; break }
    dx = u16(dx + 1)
  }
  if (!found) return TransitionLemmState(w, si, 0x40)
  const r = callShared(w, 'CheckLevelCollisionAlongDeltaTable', { si, di: FLYER_CODE.LemmState46ProbeDeltas, ax: 4 }, CheckLevelCollisionAlongDeltaTableLocal)
  if (!r.cf) return undefined
  return TransitionLemmState(w, si, (r.bx ?? 0) & 0xff00)
}

/**
 * LemmState49ProbeMove (0x6FD3-0x7015), state 49 ICARUS WINGS. frame = (frame+1) & 0Fh;
 * FanDriftIcarusWings -> ProbePointXY; y < 0 removes; TraceToProbePoint (body 8): reached ->
 * move; blocked (feet or head) -> x = hit x - dir, y = hit y, falling.
 */
export function LemmState49ProbeMove(w, si) {
  w.wr8(si + L.frame, (w.rd8(si + L.frame) + 1) & 0x0f)
  const f = FanDriftIcarusWings(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
  w.wr16(w.at.ProbePointXY, f.bx)
  w.wr16(w.at.ProbePointXY + 2, f.dx)
  if (f.dx & 0x8000) return RemoveLemming(w, si)
  const t = TraceToProbePoint(w, w.rd16(si + L.x), w.rd16(si + L.y), 8)
  if (t.zf) {
    w.wr16(si + L.x, t.cx)
    w.wr16(si + L.y, t.dx)
    return undefined
  }
  w.wr16(si + L.x, u16(t.cx - w.rd16(si + L.dir)))
  w.wr16(si + L.y, t.dx)
  return TransitionLemmState(w, si, 0x40)
}

/**
 * LemmState50ProbeMoveVariant (0x7016-0x7055), state 50 HANG GLIDER. FanDriftHangGlider ->
 * ProbePointXY (no y < 0 removal here, unlike 14/43/49); TraceToProbePoint (body 7): reached ->
 * move; feet hit -> x = hit x - dir, walker; head hit -> stop there, falling.
 */
export function LemmState50ProbeMoveVariant(w, si) {
  const f = FanDriftHangGlider(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
  w.wr16(w.at.ProbePointXY, f.bx)
  w.wr16(w.at.ProbePointXY + 2, f.dx)
  const t = TraceToProbePoint(w, w.rd16(si + L.x), w.rd16(si + L.y), 7)
  if (t.zf) {
    w.wr16(si + L.x, t.cx)
    w.wr16(si + L.y, t.dx)
    return undefined
  }
  if (!(t.ax & 0x8000)) {
    w.wr16(si + L.x, u16(t.cx - w.rd16(si + L.dir)))
    w.wr16(si + L.y, t.dx)
    return TransitionLemmState(w, si, 0)
  }
  w.wr16(si + L.x, t.cx)
  w.wr16(si + L.y, t.dx)
  return TransitionLemmState(w, si, 0x40)
}
