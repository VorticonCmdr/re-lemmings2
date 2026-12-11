/**
 * Family "hubs" - registration entry point. Scope (states, activations, owned routines):
 * families.js and README.md "Families". The transcriptions live in ../hubs/*.js; this file
 * and that directory belong to this family only.
 */
import {
  ApplyChainReleaseImpulse, LemmingBallisticStep, BallisticStepTrace, BallisticStepTraceRaised, RefundFallDistance, SpawnSplash,
} from '../hubs/ballistic.js'
import {
  CheckLemmingTerrainTriggers, CollisionType10Case0, TestTriggerSubcell, NextRandom, NukeNextLemming,
} from '../hubs/triggers.js'
import {
  UpdateArrow, UpdateThrownObject, UpdateSpear, UpdateShell, UpdateRopeHead,
  CheckLineProjectileReachedTarget, TraceProjectileTip, BallisticStepAndAim, InitBallistic, BallisticStep,
  TraceTerrainLine_AEEA, TraceThickLineToPMaskHit, ProcessRopes, DrawRopes, RasterizeLine, BuildRopeChainCode,
  StepDirectionCode, CheckProjectilesVsBalloons, ProjectileHitsBalloon, ProcessObjSlots,
} from '../hubs/objslots.js'

/**
 * Everything is registered, including the ProcessLemmings entry points CheckLemmingTerrainTriggers
 * and ProcessObjSlots. They only run correctly on data the game can produce: CollIndex classes
 * 0..12, terrain sub-types 0..3, trap phases 0..5, valve indices 0..9, line-flight steps 0..7
 * (harness/hubs-gen.js sanitizeLevel/sanitizeSlots, used by gen.js realisticScene); past those
 * the original jumps through its unbounded tables into other code (OutOfTable here).
 */
/** @param {import('../registry.js').Registrar} reg */
export function register(reg) {
  reg.ext('ApplyChainReleaseImpulse', ApplyChainReleaseImpulse)
  reg.ext('LemmingBallisticStep', LemmingBallisticStep)
  reg.ext('BallisticStepTrace', BallisticStepTrace)
  reg.ext('BallisticStepTraceRaised', BallisticStepTraceRaised)
  reg.ext('RefundFallDistance', RefundFallDistance)
  reg.ext('SpawnSplash', SpawnSplash)
  reg.ext('CheckLemmingTerrainTriggers', CheckLemmingTerrainTriggers)
  reg.ext('CollisionType10Case0', CollisionType10Case0)
  reg.ext('TestTriggerSubcell', TestTriggerSubcell)
  reg.ext('NextRandom', (w) => NextRandom(w))
  reg.ext('NukeNextLemming', (w) => NukeNextLemming(w))

  // ObjSlots runtime (handlers return true when they abort; by name they report {abort})
  reg.ext('ProcessObjSlots', (w) => ProcessObjSlots(w))
  reg.ext('ObjSlotNoOp', () => {})
  for (const [name, fn] of [['UpdateArrow', UpdateArrow], ['UpdateThrownObject', UpdateThrownObject], ['UpdateSpear', UpdateSpear], ['UpdateShell', UpdateShell], ['UpdateRopeHead', UpdateRopeHead]]) {
    reg.ext(name, (w, r) => ({ abort: fn(w, r) }))
  }
  reg.ext('CheckLineProjectileReachedTarget', CheckLineProjectileReachedTarget)
  reg.ext('TraceProjectileTip', TraceProjectileTip)
  reg.ext('BallisticStepAndAim', BallisticStepAndAim)
  reg.ext('InitBallistic', InitBallistic)
  reg.ext('BallisticStep', BallisticStep)
  reg.ext('TraceTerrainLine_AEEA', TraceTerrainLine_AEEA)
  reg.ext('TraceThickLineToPMaskHit', TraceThickLineToPMaskHit)
  reg.ext('ProcessRopes', (w) => ProcessRopes(w))
  reg.ext('DrawRopes', (w) => DrawRopes(w))
  reg.ext('RasterizeLine', RasterizeLine)
  reg.ext('BuildRopeChainCode', BuildRopeChainCode)
  reg.ext('StepDirectionCode', StepDirectionCode)
  reg.ext('CheckProjectilesVsBalloons', (w) => CheckProjectilesVsBalloons(w))
  reg.ext('BalloonCheckNone', () => {})
  reg.ext('ProjectileHitsBalloon', ProjectileHitsBalloon)
}
