/** State 32 (POLE VAULTER) and its activation. */
import { L } from '../../record.js'
import { u16, s8, s16 } from '../../world.js'
import { ProbeTerrainHeight } from '../../primitives.js'
import { TransitionLemmState, setCategory } from '../../transition.js'
import { solid, traceToProbePoint, applyImpulse } from './common.js'

/** LemmState32VaultTable (0x49CD): 8-byte records {frame, x step, y rise, point list}, indexed by vx. */
const VAULT = 0x49cd

/**
 * LemmState32ArcMove (0x488A-0x49CC). vx = byte offset into LemmState32VaultTable (+8 a tick).
 *  - byte scratch2A+1 bit 80h (pole hit terrain, set by DrawLemmSprites): vx < C8h -> state 6Ch;
 *    vx = 1B0h with bend (bits 0-6) <= 10h -> continue as normal; otherwise launch.
 *  - run-up (vx < C0h): two ProbeTerrainHeight steps; NO GROUND on either -> WALKER at that
 *    probe position. Header contradiction: a wall does NOT stop the run-up (ProbeTerrainHeight
 *    returns ZF clear for a wall, and only ZF is tested), the lemming walks into it. At vx = 98h
 *    the pole tip (x +- 44h, y) must be solid, else state 6Ch.
 *  - step: frame = record+0 low byte, ProbePointXY = (x +- record+2, y - record+4), scratch28 =
 *    record+6, TraceToProbePoint body 0Ah; position = point reached. Reached: below B0h the pole
 *    tip goes to vy (x) and the word at +26h (y - 47h), byte scratch2A = vx/2 below 80h, else 0;
 *    at vx >= 1B8h -> launch. Blocked -> launch.
 *  - launch: impulse (+-record+2, -record+4) of the CURRENT vx record (already advanced), x step
 *    0 at vx <= E0h becomes 2; state 41h.
 */
export function LemmState32ArcMove(w, si) {
  const ax = w.rd16(si + L.vx)
  if (w.rd8(si + L.scratch2A + 1) & 0x80) {
    if (s16(ax) < 0xc8) return TransitionLemmState(w, si, 0x6c)
    if (ax !== 0x1b0) return launch_498D(w, si)
    if (s8(w.rd8(si + L.scratch2A + 1) & 0x7f) > 0x10) return launch_498D(w, si)
  }
  return runUp_4896(w, si, ax)
}

/** loc_4896 */
function runUp_4896(w, si, ax) {
  if (s16(ax) >= 0xc0) return step_4900(w, si, ax)
  let p = ProbeTerrainHeight(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
  if (p.zf) return toWalker_49BC(w, si, p.cx, p.dx)
  p = ProbeTerrainHeight(w, si, p.cx, p.dx)
  if (p.zf) return toWalker_49BC(w, si, p.cx, p.dx)
  w.wr16(si + L.x, p.cx)
  w.wr16(si + L.y, p.dx)
  ax = w.rd16(si + L.vx)
  if (ax !== 0x98) return step_4900(w, si, ax)
  const tip = w.rd16(si + L.dir) & 0x8000 ? -0x44 : 0x44
  // inline TestTerrainBit (0x48CD-0x48F2)
  if (!solid(w, p.cx + tip, p.dx)) return TransitionLemmState(w, si, 0x6c)
  return step_4900(w, si, w.rd16(si + L.vx))
}

/** loc_4900 (0x4900-0x4974) */
function step_4900(w, si, ax) {
  w.wr16(si + L.vx, u16(w.rd16(si + L.vx) + 8))
  const bx = ax
  w.wr8(si + L.frame, w.cs8(u16(bx + VAULT)))
  let cx = w.cs16(u16(bx + VAULT + 2))
  if (w.rd16(si + L.dir) & 0x8000) cx = u16(-cx)
  w.wr16(w.at.ProbePointXY, u16(w.rd16(si + L.x) + cx))
  w.wr16(si + L.scratch28, w.cs16(u16(bx + VAULT + 6)))
  w.wr16(w.at.ProbePointXY + 2, u16(w.rd16(si + L.y) - w.cs16(u16(bx + VAULT + 4))))
  const r = traceToProbePoint(w, w.rd16(si + L.x), w.rd16(si + L.y), 0x0a)
  w.wr16(si + L.x, r.cx)
  w.wr16(si + L.y, r.dx)
  if (!r.zf) return launch_498D(w, si)
  const v = w.rd16(si + L.vx)
  if (s16(v) < 0xb0) {
    w.wr16(si + L.vy, r.cx)
    w.wr16(si + L.xDecay, u16(r.dx - 0x47)) // word at +26h (xDecay/gravTimer)
    w.wr8(si + L.scratch2A, 0)
    if (s16(v) < 0x80) w.wr8(si + L.scratch2A, (v & 0xff) >> 1)
  }
  if (s16(v) >= 0x1b8) return launch_498D(w, si)
  return undefined
}

/** loc_498D (0x498D-0x49BB) */
function launch_498D(w, si) {
  const bx = w.rd16(si + L.vx)
  let cx = w.cs16(u16(bx + VAULT + 2))
  const dx = w.cs16(u16(bx + VAULT + 4))
  if (cx === 0 && s16(bx) <= 0xe0) cx = 2
  if (w.rd16(si + L.dir) & 0x8000) cx = u16(-cx)
  applyImpulse(w, si, cx, u16(-dx))
  return TransitionLemmState(w, si, 0x41)
}

/** loc_49BC: position = probe result, WALKER. */
function toWalker_49BC(w, si, cx, dx) {
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  return TransitionLemmState(w, si, 0)
}

/** ActivatePoleVaulter (0x83DE-0x83F2), entry 32: state 20h, vx = 0, byte scratch2A+1 = 0, category 1. */
export function ActivatePoleVaulter(w, si) {
  w.wr16(si + L.state, 0x20)
  w.wr16(si + L.vx, 0)
  w.wr8(si + L.scratch2A + 1, 0)
  setCategory(w, 1)
  return 0
}
