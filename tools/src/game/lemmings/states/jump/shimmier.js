/** State 44 (SHIMMIER) and its activation. */
import { L, ABILITY } from '../../record.js'
import { u16, s8 } from '../../world.js'
import { ScanColumnUpForTerrain, TestTerrainBit, LookupLemmingAnim } from '../../primitives.js'
import { TransitionLemmState, setCategory, DivertIfSlider } from '../../transition.js'
import { solid, ballisticStepTraceRaised, refundFallDistance, applyImpulse } from './common.js'
import { LemmState01Flight_4F74, LemmState01FeetHit_4F93 } from './jumper.js'

const PHASE_SEQ_A = 0x73ed // LemmState44PhaseSeqA: 00 01 02 02 03 03 04 FF
const PHASE_SEQ_B = 0x73f5 // LemmState44PhaseSeqB (RUNNER)

/**
 * LemmState44ShimmierObjectInteract (0x71E3-0x73BA).
 * Frame < 5 (signed): the jump - frame from the phase sequence at scratch2C + 1 (a negative byte
 * keeps frame and cursor), BallisticStepTraceRaised body 9; reached / feet hit -> state 1's
 * tails (loc_4F74 / loc_4F93); head hit: grip point = (x, hit y - 10, +1 if solid just below it)
 * in scratch30/32, hang 10 px below it, velocity 0, hotY -9, frame 0Fh.
 * Frame >= 5: LemmState44PhaseJumpTable[frame] (loc_*). Quirk kept: the grip point is tested
 * with TestTerrainBit first (0x7253) but the result is thrown away (`xor bh,bh` resets ZF before
 * the jump) - the shimmier never notices its hand-hold disappearing.
 */
export function LemmState44ShimmierObjectInteract(w, si) {
  const bl = w.rd8(si + L.frame)
  if (s8(bl) < 5) {
    const bx = u16(w.rd16(si + L.scratch2C) + 1)
    const di = w.rd16(si + L.flags) & ABILITY.RUNNER ? PHASE_SEQ_B : PHASE_SEQ_A
    const al = w.cs8(u16(bx + di))
    if (!(al & 0x80)) {
      w.wr8(si + L.frame, al)
      w.wr16(si + L.scratch2C, bx)
    }
    const r = ballisticStepTraceRaised(w, si, 9)
    if (r.zf) return LemmState01Flight_4F74(w, si, r.cx, r.dx)
    refundFallDistance(w, si, r.dx)
    if (!(r.ax & 0x8000)) return LemmState01FeetHit_4F93(w, si, r.cx, r.dx)
    // loc_721F
    const cx = r.cx
    let dx = u16(r.dx - 0x0a)
    if (solid(w, cx, dx + 1)) dx = u16(dx + 1)
    w.wr16(si + L.scratch30, cx)
    w.wr16(si + L.scratch32, dx)
    dx = u16(dx + 0x0a)
    w.wr16(si + L.vx, 0)
    w.wr16(si + L.vy, 0)
    w.wr16(si + L.hotY, 0xfff7)
    w.wr8(si + L.frame, 0x0f)
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, dx)
    return undefined
  }
  // loc_724D
  TestTerrainBit(w, w.rd16(si + L.scratch30), w.rd16(si + L.scratch32)) // result unused (see above)
  const cx = w.rd16(si + L.x)
  const dx = w.rd16(si + L.y)
  const phase = PHASE[bl]
  if (!phase) {
    // frame 19h..7Fh: the jump goes through code bytes past the 25-entry table
    throw new Error(`LemmState44: frame ${bl.toString(16)} jumps through code bytes past LemmState44PhaseJumpTable`)
  }
  return phase(w, si, cx, dx)
}

/** loc_7264 (frames 7-9, 17-19): move on if the hand-hold ahead is within reach. */
function move_7264(w, si, cx, dx) {
  cx = u16(cx + w.rd16(si + L.dir))
  if (!ScanColumnUpForTerrain(w, cx, dx, 7, 0).zf) return blocked_72A0(w, si, cx, dx)
  if (!solid(w, cx, dx - 9)) return advance_739B(w, si, cx, dx)
  if (!solid(w, cx, dx - 8)) return advance_739B(w, si, cx, dx)
  if (!solid(w, cx, dx - 7)) return advance_739B(w, si, cx, dx)
  return drop_72B2(w, si, cx, dx)
}

/** loc_72A0: terrain within 7 rows ahead at feet level. Solid at the feet column -> WALKER. */
function blocked_72A0(w, si, cx, dx) {
  cx = u16(cx - w.rd16(si + L.dir))
  if (solid(w, cx, dx)) {
    // loc_73B0
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, dx)
    return TransitionLemmState(w, si, 0)
  }
  return drop_72B2(w, si, u16(cx + w.rd16(si + L.dir)), dx)
}

/** loc_72B2: no hold - DivertIfSlider, else x -= 2*dir and state 84h (hang). */
function drop_72B2(w, si, cx, dx) {
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  if (DivertIfSlider(w, si)) return undefined
  cx = u16(cx - w.rd16(si + L.dir))
  cx = u16(cx - w.rd16(si + L.dir))
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  return TransitionLemmState(w, si, 0x84)
}

/** loc_72CB: ceiling too high ahead - x -= 4*dir; CLIMBER/ROCK CLIMBER -> 85h, else turn and 84h. */
function wall_72CB(w, si, cx, dx) {
  cx = u16(cx - u16(w.rd16(si + L.dir) * 4))
  const f = w.rd16(si + L.flags)
  if (f & (ABILITY.ROCK_CLIMBER | ABILITY.CLIMBER)) {
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, dx)
    return TransitionLemmState(w, si, 0x85)
  }
  w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  return TransitionLemmState(w, si, 0x84)
}

/** loc_72FA (frames 10, 20): like loc_7264 but measures the ceiling step into scratch2E. */
function measure_72FA(w, si, cx, dx) {
  cx = u16(cx + w.rd16(si + L.dir))
  if (!ScanColumnUpForTerrain(w, cx, dx, 7, 0).zf) return blocked_72A0(w, si, cx, dx)
  if (!solid(w, cx, dx - 9)) {
    // loc_732D: ceiling higher - how much (1..3)?
    if (solid(w, cx, dx - 0x0a)) return setStep(w, si, cx, dx, 1)
    if (solid(w, cx, dx - 0x0b)) return setStep(w, si, cx, dx, 2)
    if (solid(w, cx, dx - 0x0c)) return setStep(w, si, cx, dx, 3)
    return wall_72CB(w, si, cx, dx)
  }
  if (!solid(w, cx, dx - 8)) return setStep(w, si, cx, dx, 0) // loc_7369
  if (!solid(w, cx, dx - 7)) return reset_7385(w, si, cx, u16(dx + 2)) // loc_7370
  return drop_72B2(w, si, cx, dx)
}

function setStep(w, si, cx, dx, n) {
  w.wr16(si + L.scratch2E, n)
  return advance_739B(w, si, cx, dx)
}

/** loc_7375 (frames 11, 21): scratch2E - 1; went negative -> y + 1 and reset. */
function stepDown_7375(w, si, cx, dx) {
  const v = u16(w.rd16(si + L.scratch2E) - 1)
  w.wr16(si + L.scratch2E, v)
  if (!(v & 0x8000)) return advance_739B(w, si, cx, dx)
  return reset_7385(w, si, cx, u16(dx + 1))
}

/** loc_737D (frames 12, 13, 22, 23): scratch2E - 1; still >= 0 -> y - 1; else reset. */
function stepUp_737D(w, si, cx, dx) {
  const v = u16(w.rd16(si + L.scratch2E) - 1)
  w.wr16(si + L.scratch2E, v)
  if (v & 0x8000) return reset_7385(w, si, cx, dx)
  return advance_739B(w, si, cx, u16(dx - 1))
}

/**
 * loc_7385 (frames 14, 24): frame = 4 below 0Fh (dead store of 0Eh first), scratch2E = -1,
 * then loc_739B (so frame 5 or 19h->5).
 */
function reset_7385(w, si, cx, dx) {
  let bl = w.rd8(si + L.frame)
  w.wr8(si + L.frame, 0x0e)
  if (s8(bl) < 0x0f) bl = 4
  w.wr8(si + L.frame, bl)
  w.wr16(si + L.scratch2E, 0xffff)
  return advance_739B(w, si, cx, dx)
}

/** loc_739B: frame + 1, above 18h back to 5 (signed); store the position. */
function advance_739B(w, si, cx, dx) {
  let bl = (w.rd8(si + L.frame) + 1) & 0xff
  if (s8(bl) > 0x18) bl = 5
  w.wr8(si + L.frame, bl)
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  return undefined
}

const ret_73AF = () => undefined

/** LemmState44PhaseJumpTable (0x73BB), 25 entries; 0-4 unreachable (frame >= 5 here). */
const PHASE = [
  ret_73AF, ret_73AF, ret_73AF, ret_73AF, ret_73AF, advance_739B, advance_739B, move_7264,
  move_7264, move_7264, measure_72FA, stepDown_7375, stepUp_737D, stepUp_737D, reset_7385, advance_739B,
  advance_739B, move_7264, move_7264, move_7264, measure_72FA, stepDown_7375, stepUp_737D, stepUp_737D,
  reset_7385,
]

/**
 * ActivateShimmier (0x8627-0x86CF), entry 44. From state 84h (hanging): state 2Ch, turn round,
 * own sprite (box 10h x 0Dh, hot (-7 / -8 when now facing left, -9), frame 0Fh, left offset 19h,
 * DRAW, animation 2Ch), grip point (x, y - 0Ah), category 0. Else terrain within 11 px above
 * refuses (category 0, CF); clear -> scratch2C = -1, y -= 1 (2 from state 1Fh), impulse
 * (+-3,-3) / RUNNER (+-4,-4), state 2Ch, category 1.
 */
export function ActivateShimmier(w, si) {
  if (w.rd16(si + L.state) === 0x84) {
    w.wr16(si + L.state, 0x2c)
    w.wr16(si + L.boxW, 0x10)
    w.wr16(si + L.boxH, 0x0d)
    w.wr16(si + L.hotY, 0xfff7)
    w.wr16(si + L.hotX, 0xfff9)
    const nd = u16(-w.rd16(si + L.dir))
    w.wr16(si + L.dir, nd)
    if (nd & 0x8000) w.wr16(si + L.hotX, 0xfff8)
    w.wr8(si + L.frame, 0x0f)
    w.wr8(si + L.frameLeft, 0x19)
    w.wr16(si + L.drawHandler, w.rd16(w.at.DRAW))
    LookupLemmingAnim(w, si, 0x2c)
    w.wr16(si + L.scratch30, w.rd16(si + L.x))
    w.wr16(si + L.scratch32, u16(w.rd16(si + L.y) - 0x0a))
    setCategory(w, 0)
    return 0
  }
  const r = ScanColumnUpForTerrain(w, w.rd16(si + L.x), w.rd16(si + L.y), 0x0a, 0xffff)
  if (!r.zf) {
    setCategory(w, 0)
    return 1
  }
  w.wr16(si + L.scratch2C, 0xffff)
  if (w.rd16(si + L.state) === 0x1f) w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
  w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
  let cx = 4
  let dx = 0xfffc
  if (!(w.rd16(si + L.flags) & ABILITY.RUNNER)) { cx = 3; dx = 0xfffd }
  if (w.rd16(si + L.dir) & 0x8000) cx = -cx
  applyImpulse(w, si, cx, dx)
  w.wr16(si + L.state, 0x2c)
  setCategory(w, 1)
  return 0
}
