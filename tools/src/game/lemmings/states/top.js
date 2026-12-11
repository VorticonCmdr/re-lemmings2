/**
 * Family "top" - registration entry point: PROCESS.RKO's level-side code exports and their
 * helpers, i.e. what L2.RKO's level start and frame loop call besides ProcessLemmings
 * (README.md "Families"). Transcriptions in ../top/*.js:
 *   level.js   InitProcess 0x0, InitALemming 0xED
 *   chains.js  ResetChains 0x90F6, ChainInit 0x914D, ProcessChains 0x91F1, ApplyFanToChains
 *              0x9356, ChainRelease 0x948B, FanForceAtPoint 0x9B81, VectorLength32 0x9C12,
 *              AsinOfRatio16 0x9E6B
 *   cursor.js  CheckCursor 0xB9F2, TryApplySkillAtCursor 0xBA2B, FindLemmingsUnderCursor 0xBAA9
 *   draw.js    DrawLemmSprites 0xA53, DrawObjSlots 0xB2F4 (+ ObjSlotTypeCallTable_B31F
 *              handlers), DrawSplashes 0xB462
 * Named-routine convention: fn(w, regs) -> output registers (see README "Calling conventions").
 */
import { InitProcess, InitALemming } from '../top/level.js'
import { ResetChains, ChainInit, ProcessChains, ApplyFanToChains, ChainRelease, FanForceAtPoint, VectorLength32, AsinOfRatio16 } from '../top/chains.js'
import { CheckCursor, TryApplySkillAtCursor, FindLemmingsUnderCursor } from '../top/cursor.js'
import { DrawLemmSprites, DrawObjSlots, DrawSplashes, DrawArrow, DrawThrownObject, DrawSpear, DrawShell, DrawRopeHead, ObjSlotDrawNone } from '../top/draw.js'

/** @param {import('../registry.js').Registrar} reg */
export function register(reg) {
  reg.ext('InitProcess', (w) => { InitProcess(w) })
  reg.ext('InitALemming', (w) => { InitALemming(w) })
  reg.ext('ResetChains', (w, { ax = 0 }) => { ResetChains(w, ax) })
  reg.ext('ChainInit', (w, regs) => ChainInit(w, regs))
  reg.ext('ProcessChains', (w) => { ProcessChains(w) })
  reg.ext('ApplyFanToChains', (w) => { ApplyFanToChains(w) })
  reg.ext('ChainRelease', (w, { bx = 0 }) => { ChainRelease(w, bx) })
  reg.ext('FanForceAtPoint', (w, { ax = 0, bx = 0 }) => FanForceAtPoint(w, ax, bx))
  reg.ext('VectorLength32', (w, { ax = 0, bx = 0 }) => VectorLength32(w, ax, bx))
  reg.ext('AsinOfRatio16', (w, { ax = 0, cx = 0 }) => AsinOfRatio16(w, ax, cx))
  reg.ext('CheckCursor', (w) => { CheckCursor(w) })
  reg.ext('TryApplySkillAtCursor', (w, { si, di, cx }) => ({ cf: TryApplySkillAtCursor(w, si, { di, cx }) }))
  reg.ext('FindLemmingsUnderCursor', (w) => { FindLemmingsUnderCursor(w) })
  reg.ext('DrawLemmSprites', (w) => { DrawLemmSprites(w) })
  reg.ext('DrawObjSlots', (w) => { DrawObjSlots(w) })
  reg.ext('DrawSplashes', (w) => { DrawSplashes(w) })
  reg.ext('DrawArrow', (w, { di }) => { DrawArrow(w, di) })
  reg.ext('DrawThrownObject', (w, { di }) => { DrawThrownObject(w, di) })
  reg.ext('DrawSpear', (w, { di }) => { DrawSpear(w, di) })
  reg.ext('DrawShell', (w, { di }) => { DrawShell(w, di) })
  reg.ext('DrawRopeHead', (w, { di }) => { DrawRopeHead(w, di) })
  reg.ext('ObjSlotDrawNone', () => { ObjSlotDrawNone() })
}
