/**
 * Family "slide" - registration entry point. Scope (states, activations, owned routines):
 * families.js and README.md "Families". Put the transcriptions in states/slide/*.js and register
 * them here; this file and states/slide/ belong to this family only.
 *
 * SKATER 10, ROLLER 13 (+ airborne 136), SKIER 30 (+ airborne 135), SLIDER 41, ice turn 109,
 * ice slide 111. Tests: tools/test/game/lemmings/slide*.test.js.
 */
import {
  LemmState10TableDrivenAnim, LemmState111IceSlide, LemmState109IceTurn, ScanCollisionAndTransition,
  ActivateSkater, ActivateState109, ActivateState111,
} from './slide/ice.js'
import { LemmState41TableDrivenTransition } from './slide/slider.js'
import {
  LemmState13_DispatchThunk, LemmState136RollerAirborne, RollerInit, LemmState13TrajectoryMoveA, RollerAirborne,
  VelocityToFixed16, VelocityFromFixed16, RollerSlopeTest, RollerFrameFromFixedSpeed, RollerFrameFromSpeed,
  AdvanceRollFrame, ActivateRoller, ActivateState136RollerLaunch,
} from './slide/roller.js'
import {
  LemmState30_DispatchThunk, LemmState135SkierAirborne, SkierInit, LemmState30SkierTrajectoryMove, SkierAirborne,
  SkierVelocityToFixed16, SkierVelocityFromFixed16, SkierSlopeTest, SkierGroundFrame, SkierAirFrame,
  SkierTrailFromVelocity, SkierTrailNeutral, ActivateSkier, ActivateState135SkierLaunch,
} from './slide/skier.js'
import {
  ClampVelocityTo50h, ClampVelocityTo5, AlignVxWithFacing, GroundHeightAhead, CheckPureLevelCollision,
} from './slide/common.js'

/** @param {import('../registry.js').Registrar} reg */
export function register(reg) {
  reg.state(10, LemmState10TableDrivenAnim)
  reg.state(13, LemmState13_DispatchThunk)
  reg.state(30, LemmState30_DispatchThunk)
  reg.state(41, LemmState41TableDrivenTransition)
  reg.state(109, LemmState109IceTurn)
  reg.state(111, LemmState111IceSlide)
  reg.state(135, LemmState135SkierAirborne)
  reg.state(136, LemmState136RollerAirborne)

  reg.activation(10, ActivateSkater)
  reg.activation(13, ActivateRoller)
  reg.activation(30, ActivateSkier)
  reg.activation(109, ActivateState109)
  reg.activation(111, ActivateState111)
  reg.activation(135, ActivateState135SkierLaunch)
  reg.activation(136, ActivateState136RollerLaunch)

  // named routines (register conventions: regs in, output registers/flags out)
  const flagsOf = (al) => ({ al, zf: al === 0 ? 1 : 0, sf: al >> 7 })
  reg.ext('CheckPureLevelCollision', (w, { cx, dx }) => CheckPureLevelCollision(w, cx, dx))
  reg.ext('ScanCollisionAndTransition', (w, { si, cx, dx, ax }) => { ScanCollisionAndTransition(w, si, cx, dx, ax) })
  reg.ext('RollerInit', (w, { si }) => { RollerInit(w, si) })
  reg.ext('LemmState13TrajectoryMoveA', (w, { si }) => { LemmState13TrajectoryMoveA(w, si) })
  reg.ext('RollerAirborne', (w, { si }) => { RollerAirborne(w, si) })
  reg.ext('VelocityToFixed16', (w, { si }) => { VelocityToFixed16(w, si) })
  reg.ext('VelocityFromFixed16', (w, { si }) => { VelocityFromFixed16(w, si) })
  reg.ext('RollerSlopeTest', (w, { si, ax, bx }) => flagsOf(RollerSlopeTest(w, si, ax, bx)))
  reg.ext('RollerFrameFromFixedSpeed', (w, { si }) => { RollerFrameFromFixedSpeed(w, si) })
  reg.ext('RollerFrameFromSpeed', (w, { si }) => { RollerFrameFromSpeed(w, si) })
  reg.ext('AdvanceRollFrame', (w, { si, bx, ax }) => { AdvanceRollFrame(w, si, bx, ax) })
  reg.ext('SkierInit', (w, { si }) => { SkierInit(w, si) })
  reg.ext('LemmState30SkierTrajectoryMove', (w, { si }) => { LemmState30SkierTrajectoryMove(w, si) })
  reg.ext('SkierAirborne', (w, { si }) => { SkierAirborne(w, si) })
  reg.ext('SkierVelocityToFixed16', (w, { si }) => { SkierVelocityToFixed16(w, si) })
  reg.ext('SkierVelocityFromFixed16', (w, { si }) => { SkierVelocityFromFixed16(w, si) })
  reg.ext('SkierSlopeTest', (w, { si, ax, bx }) => flagsOf(SkierSlopeTest(w, si, ax, bx)))
  reg.ext('SkierGroundFrame', (w, { si }) => { SkierGroundFrame(w, si) })
  reg.ext('SkierAirFrame', (w, { si }) => { SkierAirFrame(w, si) })
  reg.ext('SkierTrailFromVelocity', (w, { si }) => { SkierTrailFromVelocity(w, si) })
  reg.ext('SkierTrailNeutral', (w, { si }) => { SkierTrailNeutral(w, si) })
  reg.ext('ClampVelocityTo50h', (w, { si }) => ClampVelocityTo50h(w, si))
  reg.ext('ClampVelocityTo5', (w, { si }) => ClampVelocityTo5(w, si))
  reg.ext('AlignVxWithFacing', (w, { si, cx }) => ({ cx: AlignVxWithFacing(w, si, cx) }))
  reg.ext('GroundHeightAhead', (w, { si, cx, dx }) => GroundHeightAhead(w, si, cx, dx))
}
