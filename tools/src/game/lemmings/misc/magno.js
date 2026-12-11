/**
 * MAGNO BOOTER (family misc): LemmState25DirectionalNavigate (state 25), its PMASK cursor
 * steppers (PMaskStep... and PMaskPeek...), MagnoApplyDirDelta and ActivateMagnoBooter.
 *
 * The PMASK cursor (ES:DI byte offset, AH bit mask) and the coordinates (CX, DX) travel
 * together through the original's register-based probe routines; here they are one object
 * `c = {cx, dx, di, ah}` mutated in place, and each probe returns AL (ZF = AL == 0).
 */
import { L } from '../record.js'
import { u16 } from '../world.js'
import { TestTerrainBit } from '../primitives.js'
import { TransitionLemmState, setCategory } from '../transition.js'

const stride = (w) => w.rd16(w.at.PMASK)
const test = (w, c) => w.pmask[c.di] & c.ah
const rolAh = (c) => { const carry = c.ah & 0x80; c.ah = ((c.ah << 1) | (c.ah >> 7)) & 0xff; if (carry) c.di = u16(c.di - 1) }
const rorAh = (c) => { const carry = c.ah & 1; c.ah = ((c.ah >> 1) | (c.ah << 7)) & 0xff; if (carry) c.di = u16(c.di + 1) }

/** PMaskStepLeft (0x63EB-0x63F6): CX - 1, cursor one px left (`rol ah,1`, DI - 1 on wrap), test. */
export function PMaskStepLeft(w, c) { c.cx = u16(c.cx - 1); rolAh(c); return test(w, c) }
/** PMaskStepUpLeft (0x63E6-0x63EA): DX - 1, DI - stride, then PMaskStepLeft. */
export function PMaskStepUpLeft(w, c) { c.dx = u16(c.dx - 1); c.di = u16(c.di - stride(w)); return PMaskStepLeft(w, c) }
/** PMaskStepRight (0x63FC-0x6407): CX + 1, `ror ah,1` (DI + 1 on wrap), test. */
export function PMaskStepRight(w, c) { c.cx = u16(c.cx + 1); rorAh(c); return test(w, c) }
/** PMaskStepDownRight (0x63F7-0x63FB): DX + 1, DI + stride, then PMaskStepRight. */
export function PMaskStepDownRight(w, c) { c.dx = u16(c.dx + 1); c.di = u16(c.di + stride(w)); return PMaskStepRight(w, c) }
/** PMaskStepUp (0x640E-0x6418): DX - 1, DI - stride, test. */
export function PMaskStepUp(w, c) { c.dx = u16(c.dx - 1); c.di = u16(c.di - stride(w)); return test(w, c) }
/** PMaskStepUpRight (0x6408-0x640D): CX + 1, `ror ah,1`, then PMaskStepUp. */
export function PMaskStepUpRight(w, c) { c.cx = u16(c.cx + 1); rorAh(c); return PMaskStepUp(w, c) }
/** PMaskStepDown (0x641F-0x6429): DX + 1, DI + stride, test. */
export function PMaskStepDown(w, c) { c.dx = u16(c.dx + 1); c.di = u16(c.di + stride(w)); return test(w, c) }
/** PMaskStepDownLeft (0x6419-0x641E): CX - 1, `rol ah,1`, then PMaskStepDown. */
export function PMaskStepDownLeft(w, c) { c.cx = u16(c.cx - 1); rolAh(c); return PMaskStepDown(w, c) }
/** PMaskPeekUp (0x6430-0x6439): cursor only (CX/DX unchanged), DI - stride, test. */
export function PMaskPeekUp(w, c) { c.di = u16(c.di - stride(w)); return test(w, c) }
/** PMaskPeekDown (0x643A-0x6443). */
export function PMaskPeekDown(w, c) { c.di = u16(c.di + stride(w)); return test(w, c) }
/** PMaskPeekLeft (0x6444-0x644E). */
export function PMaskPeekLeft(w, c) { rolAh(c); return test(w, c) }
/** PMaskPeekRight (0x644F-0x6459). */
export function PMaskPeekRight(w, c) { rorAh(c); return test(w, c) }
/** PMaskPeekDownLeft (0x645A-0x6468). */
export function PMaskPeekDownLeft(w, c) { c.di = u16(c.di + stride(w)); rolAh(c); return test(w, c) }
/** PMaskPeekUpLeft (0x6469-0x6477). */
export function PMaskPeekUpLeft(w, c) { c.di = u16(c.di - stride(w)); rolAh(c); return test(w, c) }
/** PMaskPeekUpRight (0x6478-0x6486). */
export function PMaskPeekUpRight(w, c) { c.di = u16(c.di - stride(w)); rorAh(c); return test(w, c) }
/** PMaskPeekDownRight (0x6487-0x6495). */
export function PMaskPeekDownRight(w, c) { c.di = u16(c.di + stride(w)); rorAh(c); return test(w, c) }

/** The 16 probe routines by original name (explicit keys: registration must not rely on fn.name). */
export const PMASK_ROUTINES = {
  PMaskStepUpLeft, PMaskStepLeft, PMaskStepDownRight, PMaskStepRight, PMaskStepUpRight, PMaskStepUp, PMaskStepDownLeft, PMaskStepDown,
  PMaskPeekUp, PMaskPeekDown, PMaskPeekLeft, PMaskPeekRight, PMaskPeekDownLeft, PMaskPeekUpLeft, PMaskPeekUpRight, PMaskPeekDownRight,
}

/** Code offset -> routine, for the probe tables (read from the original bytes). */
export const PMASK_PROBES = new Map([
  [0x63e6, PMaskStepUpLeft], [0x63eb, PMaskStepLeft], [0x63f7, PMaskStepDownRight], [0x63fc, PMaskStepRight],
  [0x6408, PMaskStepUpRight], [0x640e, PMaskStepUp], [0x6419, PMaskStepDownLeft], [0x641f, PMaskStepDown],
  [0x6430, PMaskPeekUp], [0x643a, PMaskPeekDown], [0x6444, PMaskPeekLeft], [0x644f, PMaskPeekRight],
  [0x645a, PMaskPeekDownLeft], [0x6469, PMaskPeekUpLeft], [0x6478, PMaskPeekUpRight], [0x6487, PMaskPeekDownRight],
])

const NEXT = 0x62a0 // MagnoDirNextTable
const STEP_FLAGS = 0x62e0 // MagnoDirStepFlags
const DELTAS = 0x62f0 // MagnoDirDeltas
const EXIT_FACING = 0x6310 // MagnoDirExitFacing
const PROBE_A = 0x6320
const PROBE_B = 0x6340
const PROBE_C = 0x6360
const PROBE_D = 0x6380

/** `call word ptr cs:[bx+table]`: the probe routine named by the original table entry. */
function probe(w, table, bx, c) {
  const target = w.cs16(u16(bx + table))
  const fn = PMASK_PROBES.get(target)
  if (!fn) throw new Error(`MAGNO probe table ${table.toString(16)}+${bx.toString(16)} -> ${target.toString(16)} is not a PMask routine`)
  return fn(w, c)
}

/** The inline cursor setup (0x60E4-0x6103 and copies): DI = stride*DX + CX/8, AH = 80h >> (CX & 7). */
function cursorAt(w, cx, dx) {
  return { cx, dx, di: u16(stride(w) * dx + (cx >>> 3)), ah: 0x80 >> (cx & 7) }
}

/**
 * MagnoApplyDirDelta (0x63C0-0x63E5): x/y += MagnoDirDeltas[frame >> 3] (word index
 * `(frame >> 1) & FCh`).
 */
export function MagnoApplyDirDelta(w, si) {
  const bx = (w.rd8(si + L.frame) >> 1) & 0xfc
  w.wr16(si + L.x, u16(w.rd16(si + L.x) + w.cs16(bx + DELTAS)))
  w.wr16(si + L.y, u16(w.rd16(si + L.y) + w.cs16(bx + DELTAS + 2)))
}

/**
 * LemmState25DirectionalNavigate (0x6034-0x629F), MAGNO BOOTER. vx = orientation (word, 0..7),
 * vy = orientation * 8, frame = orientation * 8 + phase, xDecay/gravTimer/scratch28/+29 = the
 * candidate next orientations, scratch2A/2C = foot point, scratch2E = stuck counter,
 * scratch30/32 = last moved position.
 *
 * Phase = (frame + 1) & 7 (the orientation bits are dropped from frame first); the foot point
 * is the position minus the delta of the OLD frame's orientation and is stored at once. No
 * terrain there -> loc_627C (fall off). Then the candidate orientations from MagnoDirNextTable
 * (+8 facing left). MagnoDirStepFlags[phase + 8 if vx & 4] = 0 -> no move this tick (loc_626D).
 * Stuck check: (dx & FCh) of the x and y differences to scratch30/32 both 0 -> counter + 1,
 * reaching 0Fh falls off; else the last position is reset. Quirk: only bits 2..7 of the
 * differences are tested, so a move of a multiple of 100h px (wraps) counts as "no move".
 * The four probe tables then decide: straight on, a convex or a concave turn (see the
 * branch comments). Quirks kept: on the turn paths that end in loc_61EE the stepped cursor
 * coordinates are discarded (x/y stay the foot point before MagnoApplyDirDelta), and the
 * cursor is re-set up from scratch2A/2C with results that are never used (0x618E/0x61BB).
 */
export function LemmState25DirectionalNavigate(w, si) {
  const old = w.rd8(si + L.frame)
  w.wr8(si + L.frame, (old + 1) & 7)
  let bx = (old >> 1) & 0xfc
  let cx = u16(w.rd16(si + L.x) - w.cs16(bx + DELTAS))
  let dx = u16(w.rd16(si + L.y) - w.cs16(bx + DELTAS + 2))
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  if (!TestTerrainBit(w, cx, dx).al) return fallOff(w, si)

  bx = w.rd16(si + L.vx)
  if (w.rd16(si + L.dir) & 0x8000) bx = u16(bx + 8)
  bx = u16(bx * 4)
  w.wr16(si + L.xDecay, w.cs16(u16(bx + NEXT))) // +26h, +27h
  w.wr16(si + L.scratch28, w.cs16(u16(bx + NEXT + 2))) // +28h, +29h
  bx >>>= 1
  let di = w.rd8(si + L.frame) & 7
  if (w.rd16(si + L.vx) & 4) di += 8
  if (!w.cs8(di + STEP_FLAGS)) return advanceFrame(w, si) // loc_626D

  cx = w.rd16(si + L.x)
  dx = w.rd16(si + L.y)
  if (((cx - w.rd16(si + L.scratch30)) & 0xfc) === 0 && ((dx - w.rd16(si + L.scratch32)) & 0xfc) === 0) {
    const n = u16(w.rd16(si + L.scratch2E) + 1)
    if (n === 0x0f) return fallOff(w, si)
    w.wr16(si + L.scratch2E, n)
  } else {
    w.wr16(si + L.scratch30, cx)
    w.wr16(si + L.scratch32, dx)
    w.wr16(si + L.scratch2E, 0)
  }
  // loc_60DE
  w.wr16(si + L.scratch2A, cx)
  w.wr16(si + L.scratch2C, dx)
  const foot = () => cursorAt(w, w.rd16(si + L.scratch2A), w.rd16(si + L.scratch2C))
  let c = cursorAt(w, cx, dx)
  probe(w, PROBE_A, bx, c)
  const saved = { di: c.di, ah: c.ah }
  const peek = probe(w, PROBE_B, bx, c) // its cursor move is undone by the pop ax/pop di
  c.di = saved.di
  c.ah = saved.ah
  if (peek) { // loc_617F
    probe(w, PROBE_C, bx, c)
    if (probe(w, PROBE_C, bx, c)) { // loc_618E: dead cursor work, then orientation scratch29
      c = foot()
      if (!probe(w, PROBE_A, bx, c)) c = foot()
      w.wr16(si + L.vx, w.rd8(si + L.scratch28 + 1))
      return turn(w, si, w.rd8(si + L.scratch28)) // loc_61EE
    }
    // loc_6240
    if (!probe(w, PROBE_A, bx, c) || probe(w, PROBE_C, bx, c)) { // loc_620E
      c = foot()
      probe(w, PROBE_C, bx, c)
      probe(w, PROBE_A, bx, c)
      return moveTo(w, si, c) // loc_6268
    }
    w.wr16(si + L.vx, w.rd8(si + L.scratch28))
    return setOrientation(w, si) // loc_6256
  }
  if (test(w, c)) return moveTo(w, si, c) // straight on: loc_6268
  // loc_611E
  if (!probe(w, PROBE_D, bx, c)) { // loc_616A
    w.wr16(si + L.vx, w.rd8(si + L.gravTimer))
    return turn(w, si, w.rd8(si + L.xDecay)) // loc_61EE
  }
  if (!probe(w, PROBE_A, bx, c)) { // loc_615F
    w.wr16(si + L.vx, w.rd8(si + L.xDecay))
    return setOrientation(w, si) // loc_6256
  }
  c = foot()
  probe(w, PROBE_A, bx, c)
  probe(w, PROBE_D, bx, c)
  return moveTo(w, si, c) // loc_6268
}

/** loc_61EE-0x620D: frame |= orientation * 8 (BX from the candidate byte), MagnoApplyDirDelta, vy = vx * 8. */
function turn(w, si, orientation) {
  w.wr8(si + L.frame, w.rd8(si + L.frame) | ((orientation * 8) & 0xff))
  MagnoApplyDirDelta(w, si)
  w.wr16(si + L.vy, u16(w.rd16(si + L.vx) * 8))
}

/** loc_6256: back to the foot point, vy = vx * 8, then loc_6268. */
function setOrientation(w, si) {
  w.wr16(si + L.vy, u16(w.rd16(si + L.vx) * 8))
  moveTo(w, si, { cx: w.rd16(si + L.scratch2A), dx: w.rd16(si + L.scratch2C) })
}

/** loc_6268: x, y = the cursor coordinates, then loc_626D. */
function moveTo(w, si, c) {
  w.wr16(si + L.x, c.cx)
  w.wr16(si + L.y, c.dx)
  advanceFrame(w, si)
}

/** loc_626D: frame += vy low byte, tail-jump MagnoApplyDirDelta. */
function advanceFrame(w, si) {
  w.wr8(si + L.frame, w.rd8(si + L.frame) + w.rd8(si + L.vy))
  MagnoApplyDirDelta(w, si)
}

/**
 * loc_627C-0x629F: MagnoApplyDirDelta (phase-only frame: delta 0), facing from
 * MagnoDirExitFacing[(vx & 7) + 8 unless dir = 1] (1 = keep, else reverse), state 40h.
 */
function fallOff(w, si) {
  MagnoApplyDirDelta(w, si)
  const di = EXIT_FACING + (w.rd16(si + L.dir) === 1 ? 0 : 8)
  if (w.cs8(di + (w.rd16(si + L.vx) & 7)) !== 1) w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
  TransitionLemmState(w, si, 0x40)
}

/** ActivateMagnoBooter (0x8292-0x82AC), entry 25: state 19h, vx = vy = scratch2E = 0, category 1. */
export function ActivateMagnoBooter(w, si) {
  w.wr16(si + L.state, 0x19)
  w.wr16(si + L.vx, 0)
  w.wr16(si + L.vy, 0)
  w.wr16(si + L.scratch2E, 0)
  setCategory(w, 1)
  return 0
}
