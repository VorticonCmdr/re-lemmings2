/**
 * Family "projectile" - registration entry point. Scope (states, activations, owned routines):
 * families.js and README.md "Families". The transcriptions live in ../projectile/*.js:
 *   math.js     aim/direction math (ISqrt32, WordVectorLength, AsinLookup, ShiftLeftDxAx,
 *               SplitSignAbs, VectorToDirection32, DirectionOffset, DirectionBetweenPoints,
 *               TraceLineToPMaskHit)
 *   slots.js    ObjSlots/RopeSlots launch side (IsSuperLemmingActive, ClaimObjSlot, ClaimRopeSlot,
 *               Launch*, ExtendRopeTarget, AimLineProjectile, InitRopeSlot, LineProjectileStep,
 *               CheckWaterSplash)
 *   states.js   state handlers 5, 16, 26, 27, 33, 37, 45 + ArcherAimFrame, RoperAimFrame
 *   activate.js SkillActivationTable entries 5, 16, 26, 27, 33, 37, 45
 * Named routines take the original input registers as an object and return the output
 * registers/flags (`w.call(name, regs)`).
 */
import {
  ISqrt32, WordVectorLength, AsinLookup, ShiftLeftDxAx, SplitSignAbs, VectorToDirection32, DirectionOffset,
  DirectionBetweenPoints, TraceLineToPMaskHit,
} from '../projectile/math.js'
import {
  IsSuperLemmingActive, ClaimObjSlot, ClaimRopeSlot, LaunchArrow, LaunchThrownObject, LaunchSpear, LaunchShell,
  LaunchRope, ExtendRopeTarget, AimLineProjectile, InitRopeSlot, LineProjectileStep, CheckWaterSplash,
} from '../projectile/slots.js'
import {
  LemmState05SubDispatch, LemmState16ObjectDock, LemmState26ProbeThenExit, LemmState27ObjectDockVariant,
  LemmState33BounceOrWaitVariant, LemmState37SubDispatch, LemmState45SubDispatch, ArcherAimFrame, RoperAimFrame,
} from '../projectile/states.js'
import {
  ActivateArcher, ActivateThrower, ActivateBazooka, ActivateSpearer, ActivateMortar, ActivateSuperLemming, ActivateRoper,
} from '../projectile/activate.js'

/**
 * The state handlers (LemmStateDispatchTable entries). 5 and 45 dispatch on a phase (vy) through
 * unchecked tables, 16/27/37 write through the object slot their activation claimed (vx): valid
 * only for lemmings their activation put there - as in the game. 5 reads ProcessLemmings' CX/DX
 * (`regs`, see process.js).
 */
export const STATE_HANDLERS = [
  [5, LemmState05SubDispatch],
  [16, LemmState16ObjectDock],
  [26, LemmState26ProbeThenExit],
  [27, LemmState27ObjectDockVariant],
  [33, LemmState33BounceOrWaitVariant],
  [37, LemmState37SubDispatch],
  [45, LemmState45SubDispatch],
]

/** @param {import('../registry.js').Registrar} reg */
export function register(reg) {
  for (const [n, fn] of STATE_HANDLERS) reg.state(n, fn)

  reg.activation(5, ActivateArcher)
  reg.activation(16, ActivateThrower)
  reg.activation(26, ActivateBazooka)
  reg.activation(27, ActivateSpearer)
  reg.activation(33, ActivateMortar)
  reg.activation(37, ActivateSuperLemming)
  reg.activation(45, ActivateRoper)

  // math (hub: TraceLineToPMaskHit, VectorToDirection32, DirectionOffset)
  reg.ext('ISqrt32', (w, r) => ISqrt32(w, ((r.dx << 16) | r.ax) >>> 0))
  reg.ext('WordVectorLength', (w, r) => WordVectorLength(w, r.ax, r.bx))
  reg.ext('AsinLookup', (w, r) => AsinLookup(w, r.ax))
  reg.ext('ShiftLeftDxAx', (w, r) => ShiftLeftDxAx(w, r.dx, r.ax, r.cx))
  reg.ext('SplitSignAbs', (w, r) => SplitSignAbs(w, r.ax, r.bx))
  reg.ext('VectorToDirection32', (w, r) => VectorToDirection32(w, r.ax, r.bx, r.si))
  reg.ext('DirectionOffset', (w, r) => DirectionOffset(w, r.ax, r.si, r.cx, r.dx))
  reg.ext('DirectionBetweenPoints', (w, r) => DirectionBetweenPoints(w, r.ax, r.bx, r.cx, r.dx))
  reg.ext('TraceLineToPMaskHit', (w, r) => TraceLineToPMaskHit(w, r.cx, r.dx, r.ax, r.bx))
  // slots (hub: LineProjectileStep, CheckWaterSplash)
  reg.ext('IsSuperLemmingActive', (w) => IsSuperLemmingActive(w))
  reg.ext('ClaimObjSlot', (w) => ClaimObjSlot(w))
  reg.ext('ClaimRopeSlot', (w) => ClaimRopeSlot(w))
  reg.ext('LaunchArrow', (w, r) => LaunchArrow(w, r.cx, r.dx, r.ax, r.bx))
  reg.ext('LaunchThrownObject', (w, r) => LaunchThrownObject(w, r.di, r.ax, r.bx, r.cx, r.dx))
  reg.ext('LaunchSpear', (w, r) => LaunchSpear(w, r.di, r.ax, r.bx, r.cx, r.dx))
  reg.ext('LaunchShell', (w, r) => LaunchShell(w, r.ax, r.bx, r.cx, r.dx))
  reg.ext('LaunchRope', (w, r) => LaunchRope(w, r.si, r.cx, r.dx, r.ax, r.bx))
  reg.ext('ExtendRopeTarget', (w, r) => ExtendRopeTarget(w, r.ax, r.bx, r.cx, r.dx))
  reg.ext('AimLineProjectile', (w, r) => AimLineProjectile(w, r.di, r.cx, r.dx, r.ax, r.bx))
  reg.ext('InitRopeSlot', (w, r) => InitRopeSlot(w, r.si, r.di))
  reg.ext('LineProjectileStep', (w, r) => LineProjectileStep(w, r.di))
  reg.ext('CheckWaterSplash', (w, r) => CheckWaterSplash(w, r.cx, r.dx))
  // aim frames
  reg.ext('ArcherAimFrame', (w, r) => ArcherAimFrame(w, r.si, r.cx, r.dx))
  reg.ext('RoperAimFrame', (w, r) => RoperAimFrame(w, r.si))
}
