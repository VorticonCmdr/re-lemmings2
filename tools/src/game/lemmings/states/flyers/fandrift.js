/**
 * Family "flyers": the eight FanDrift* routines (PROCESS 0x9FA1-0xA5D2) - how a flying lemming
 * moves in the fan field. The fan is centred on the world cursor (CURSOR.mapX/mapY, +4/+6) and
 * pushes away from it with an inverse-square force: force = dword FanPower (shared 1DBh, high
 * word 1DDh) / (|d|^2 + 1), split into components by ScaleBySinCos(asin(|dy| / (|d|+1))).
 * The velocity Lemming.vx/vy (+22h/+24h) is 8.8 fixed point; Lemming.xDecay (+26h, a WORD
 * write, so gravTimer +27h is cleared too) keeps the fan angle.
 *
 * All eight share one body (transcribed once as fanForce) with per-routine differences in the
 * probe point's y offset, the force shift, the overflow guard, where the out-of-range and
 * zero-force exits land, and how the result is applied. In: SI, AX = x, BX = y. Out: BX, DX =
 * new point (MagicCarpet: BX = x unchanged, AX = vx >> 8).
 *
 * Original quirks kept:
 *  - The range check is |dx| <= 7Fh (jg) but |dy| < 7Fh (jl), signed, so an offset of -8000h
 *    (NEG leaves it negative) passes as "in range".
 *  - The overflow guard is a SIGNED `cmp di, FanPower.high; jg`: a FanPower high word >= 8000h
 *    passes and the DIV overflows (#DE, INT 0 - the game would crash). Transcribed as a thrown
 *    DivideError. IcarusWings only checks it when FanPower's low word is 0, so any nonzero low
 *    word with high >= |d|^2+1 overflows too.
 *  - The AsinOfByteRatio CF exit is unreachable: the denominator is sqrt+1 >= 1.
 */
import { L } from '../../record.js'
import { u16, s16 } from '../../world.js'
import { ScaleBySinCos, AsinOfByteRatio, ByteVectorLength, div16, sar16 } from './math.js'

const neg = (v) => u16(-v)

/**
 * The shared body (e.g. 0x9FA1-0xA01A). Returns
 *  - {kind: 'out'}  outside the 7Fh box (nothing written);
 *  - {kind: 'zero'} guard refused (xDecay already written);
 *  - {kind: 'force', ax, cx} the signed force components (after `shift` sars and & 3FFh).
 * `icarus` selects FanDriftIcarusWings' guard (0xA22A-0xA234).
 */
function fanForce(w, si, x, y, yOff, shift, icarus = false) {
  const cur = w.at.CURSOR
  const ax = u16(x - w.rd16(cur + 4))
  let bp = ax & 0x8000 ? neg(ax) : ax
  if (s16(bp) > 0x7f) return { kind: 'out' }
  const bx = u16(u16(y - yOff) - w.rd16(cur + 6))
  bp = bx & 0x8000 ? neg(bx) : bx
  if (!(s16(bp) < 0x7f)) return { kind: 'out' }
  const al = ax & 0xff
  const ah = bx & 0xff // mov ah, bl
  const len = ByteVectorLength(w, al, ah)
  const cl = (len.cx + 1) & 0xff
  const di = u16(len.ax + 1)
  const ady = ah & 0x80 ? (-ah) & 0xff : ah
  const as = AsinOfByteRatio(w, ady, cl)
  if (as.cf) return { kind: 'zero' }
  w.wr16(si + L.xDecay, as.ax)
  const lo = w.rd16(w.at.FanPower)
  const hi = w.rd16(w.at.FanPower + 2)
  let go
  if (icarus) go = lo !== 0 || (hi !== 0 && s16(di) > s16(hi))
  else go = s16(di) > s16(hi)
  if (!go) return { kind: 'zero' }
  const q = div16(hi, lo, di).ax
  const sc = ScaleBySinCos(w, as.ax, q)
  let fx = sar16(sc.ax, shift) & 0x3ff
  let fy = sar16(sc.cx, shift) & 0x3ff
  if (al & 0x80) fx = neg(fx)
  if (ah & 0x80) fy = neg(fy)
  return { kind: 'force', ax: fx, cx: fy }
}

/**
 * The common velocity update (e.g. 0xA01C-0xA04D): v += force, v -= sar(v, 2) (stored),
 * then the step is sar(v + (v < 0 ? 80h : 0), 8). Returns {ax: x step, bp: y step}.
 */
function applyVelocity(w, si, ax, cx) {
  ax = u16(ax + w.rd16(si + L.vx))
  cx = u16(cx + w.rd16(si + L.vy))
  ax = u16(ax - sar16(ax, 2))
  cx = u16(cx - sar16(cx, 2))
  w.wr16(si + L.vx, ax)
  w.wr16(si + L.vy, cx)
  if (ax & 0x8000) ax = u16(ax + 0x80)
  if (cx & 0x8000) cx = u16(cx + 0x80)
  return { ax: sar16(ax, 8), bp: sar16(cx, 8) }
}

/**
 * The lift variant (MagicCarpet 0xA0D8-0xA109, JetPack 0xA195-0xA1C6): the +80h bias is added
 * BEFORE damping (and not after), and vy also loses FanVector+2 (shared 1DFh, the lift the
 * state handler sets). `skipX` enters at the vy part with AX = 0 (JetPack's zero-force exit).
 */
function applyVelocityLift(w, si, ax, cx, skipX = false) {
  if (!skipX) {
    ax = u16(ax + w.rd16(si + L.vx))
    if (ax & 0x8000) ax = u16(ax + 0x80)
  }
  cx = u16(u16(cx + w.rd16(si + L.vy)) - w.rd16(w.at.FanVector + 2))
  if (cx & 0x8000) cx = u16(cx + 0x80)
  ax = u16(ax - sar16(ax, 2))
  cx = u16(cx - sar16(cx, 2))
  w.wr16(si + L.vx, ax)
  w.wr16(si + L.vy, cx)
  return { ax: sar16(ax, 8), bp: sar16(cx, 8) }
}

/**
 * FanDriftBallooner (0x9FA1-0xA056): probe (x, y-14h), full force. Rises 1 px per tick:
 * out of range or zero force -> (x, y-1) with the velocity untouched; else (x + step,
 * y + step - 1).
 */
export function FanDriftBallooner(w, si, x, y) {
  const f = fanForce(w, si, x, y, 0x14, 0)
  if (f.kind !== 'force') return { bx: x, dx: u16(y - 1) }
  const v = applyVelocity(w, si, f.ax, f.cx)
  return { bx: u16(x + v.ax), dx: u16(y + v.bp - 1) }
}

/**
 * FanDriftMagicCarpet (0xA057-0xA10F): probe (x, y-2), force >> 1, lift variant. Out of range:
 * force 0 but the velocity still updates; zero force: nothing updated, AX = 0. Returns BX = x
 * UNCHANGED, DX = y + vy step, AX = vx step - the caller (state 14) ignores AX and moves x by
 * 2*dir itself, so the carpet's horizontal fan velocity never moves it.
 */
export function FanDriftMagicCarpet(w, si, x, y) {
  const f = fanForce(w, si, x, y, 2, 1)
  if (f.kind === 'zero') return { ax: 0, bx: x, dx: y }
  const v = f.kind === 'out' ? applyVelocityLift(w, si, 0, 0) : applyVelocityLift(w, si, f.ax, f.cx)
  return { ax: v.ax, bx: x, dx: u16(y + v.bp) }
}

/**
 * FanDriftJetPack (0xA110-0xA1CE): probe (x, y-5), force >> 2, lift variant. Out of range:
 * force 0, velocity still updates. Zero force (guard refused) enters at 0xA19D, past
 * `add ax, vx`, so the horizontal velocity is replaced by 0 (not kept).
 */
export function FanDriftJetPack(w, si, x, y) {
  const f = fanForce(w, si, x, y, 5, 2)
  let v
  if (f.kind === 'out') v = applyVelocityLift(w, si, 0, 0)
  else if (f.kind === 'zero') v = applyVelocityLift(w, si, 0, 0, true)
  else v = applyVelocityLift(w, si, f.ax, f.cx)
  return { bx: u16(x + v.ax), dx: u16(y + v.bp) }
}

/**
 * FanDriftIcarusWings (0xA1CF-0xA2AE): probe (x, y-6), force >> 1, its own guard (see
 * fanForce). The fan only steers: a nonzero x step sets the facing to its sign, then x += dir
 * (the step itself is not added); y += vy step. Every path decrements the scratch28 rise
 * counter (word) and rises 1 px while it is still >= 0. Out of range: x += dir, rise rule.
 */
export function FanDriftIcarusWings(w, si, x, y) {
  const f = fanForce(w, si, x, y, 6, 1, true)
  let bx = x
  let dx = y
  if (f.kind !== 'out') {
    let ax = 0
    let bp = 0
    if (f.kind === 'force') ({ ax, bp } = applyVelocity(w, si, f.ax, f.cx))
    dx = u16(dx + bp)
    if (ax !== 0) w.wr16(si + L.dir, ax & 0x8000 ? 0xffff : 1)
  }
  bx = u16(bx + w.rd16(si + L.dir))
  const c = u16(w.rd16(si + L.scratch28) - 1)
  w.wr16(si + L.scratch28, c)
  if (!(c & 0x8000)) dx = u16(dx - 1)
  return { bx, dx }
}

/**
 * FanDriftHangGlider (0xA2AF-0xA37C): probe (x, y-2), force >> 3. Sinks: y += vy step + 1;
 * x += 2*dir always - the vx step is computed (and vx stored) but not used for the position.
 * Out of range / zero force: (x + 2*dir, y + 1), velocity untouched.
 */
export function FanDriftHangGlider(w, si, x, y) {
  const f = fanForce(w, si, x, y, 2, 3)
  let bp = 0
  if (f.kind === 'force') bp = applyVelocity(w, si, f.ax, f.cx).bp
  const d = w.rd16(si + L.dir)
  return { bx: u16(x + u16(d + d)), dx: u16(y + bp + 1) }
}

/**
 * FanDriftTwister (0xA37D-0xA440): probe (x, y-5), force >> 4. Out of range / zero force:
 * position unchanged, velocity untouched.
 */
export function FanDriftTwister(w, si, x, y) {
  const f = fanForce(w, si, x, y, 5, 4)
  if (f.kind !== 'force') return { bx: x, dx: y }
  const v = applyVelocity(w, si, f.ax, f.cx)
  return { bx: u16(x + v.ax), dx: u16(y + v.bp) }
}

/**
 * FanDriftParachuter (0xA441-0xA504): probe (x, y-10h), force >> 1. Out of range and zero
 * force both apply force 0 with the velocity update (damping still runs). The routine holds
 * two unreachable fragments (DeadEpilogue_A46E, DeadZeroForceExit_A4A4), not transcribed.
 */
export function FanDriftParachuter(w, si, x, y) {
  const f = fanForce(w, si, x, y, 0x10, 1)
  const v = f.kind === 'force' ? applyVelocity(w, si, f.ax, f.cx) : applyVelocity(w, si, 0, 0)
  return { bx: u16(x + v.ax), dx: u16(y + v.bp) }
}

/**
 * FanDriftSurfer (0xA505-0xA5D2): probe (x, y-8), force >> 3; a nonzero x step also sets the
 * facing to its sign. Out of range / zero force: position unchanged, velocity untouched.
 */
export function FanDriftSurfer(w, si, x, y) {
  const f = fanForce(w, si, x, y, 8, 3)
  if (f.kind !== 'force') return { bx: x, dx: y }
  const v = applyVelocity(w, si, f.ax, f.cx)
  if (v.ax !== 0) w.wr16(si + L.dir, v.ax & 0x8000 ? 0xffff : 1)
  return { bx: u16(x + v.ax), dx: u16(y + v.bp) }
}
