/**
 * Family "jump" - registration entry point. Scope (states, activations, owned routines):
 * families.js and README.md "Families". Put the transcriptions in states/jump/*.js and register
 * them here; this file and states/jump/ belong to this family only.
 *
 * Calls into other owners (by name): BallisticStepTrace, BallisticStepTraceRaised,
 * RefundFallDistance, ApplyChainReleaseImpulse, CheckLemmingTerrainTriggers (hubs),
 * TraceToProbePoint (flyers) - interfaces in states/jump/common.js.
 */
import { LemmState01AnimDispatch, ActivateJumper } from './jump/jumper.js'
import { LemmState02ProbeTransition } from './jump/runner.js'
import { LemmState09ShortWait, LemmState134HopAirborne, ActivateHopper, ActivateState134, StartHopImpulse } from './jump/hopper.js'
import { LemmState32ArcMove, ActivatePoleVaulter } from './jump/vaulter.js'
import { LemmState35, ActivateDiver } from './jump/diver.js'
import { LemmState44ShimmierObjectInteract, ActivateShimmier } from './jump/shimmier.js'
import { LemmState65Ballistic } from './jump/ballistic.js'
import { LemmState92LauncherRight, LemmState110LauncherLeft, ActivateState92, ActivateState110, SetHopVelocity } from './jump/launchers.js'
import {
  LemmState131Hop, LemmState132HangFromCeiling, LemmState133CeilingBump, ActivateState131, ActivateState132Hang, ActivateState133,
} from './jump/hang.js'

/** @param {import('../registry.js').Registrar} reg */
export function register(reg) {
  reg.state(1, LemmState01AnimDispatch)
  reg.state(2, LemmState02ProbeTransition)
  reg.state(9, LemmState09ShortWait)
  reg.state(32, LemmState32ArcMove)
  reg.state(35, LemmState35)
  reg.state(44, LemmState44ShimmierObjectInteract)
  reg.state(65, LemmState65Ballistic)
  reg.state(92, LemmState92LauncherRight)
  reg.state(110, LemmState110LauncherLeft)
  reg.state(131, LemmState131Hop)
  reg.state(132, LemmState132HangFromCeiling)
  reg.state(133, LemmState133CeilingBump)
  reg.state(134, LemmState134HopAirborne)

  reg.activation(1, ActivateJumper)
  reg.activation(9, ActivateHopper)
  reg.activation(32, ActivatePoleVaulter)
  reg.activation(35, ActivateDiver)
  reg.activation(44, ActivateShimmier)
  reg.activation(92, ActivateState92)
  reg.activation(110, ActivateState110)
  reg.activation(131, ActivateState131)
  reg.activation(132, ActivateState132Hang)
  reg.activation(133, ActivateState133)
  reg.activation(134, ActivateState134)

  reg.ext('StartHopImpulse', (w, { si }) => { StartHopImpulse(w, si) })
  reg.ext('SetHopVelocity', (w, { si }) => { SetHopVelocity(w, si) })
}
