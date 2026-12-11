/**
 * Family "core": the Phase D pilot transcriptions (see README.md). Registers the states,
 * activations and named routines that existed before the family split.
 */
import { LemmStateWalk } from './walk.js'
import { LemmState64Fall } from './fall.js'
import { LemmState66Stunned, LemmStateDeathAnim } from './landing.js'
import { LemmStateNoOp } from '../process.js'
import {
  ActivateWalker, ActivateRunner, ActivateClimber, ActivateFloater, ActivateParachuter, ActivateSlider,
  ActivateRockClimber, ActivateState64Fall, ActivateState65Airborne, ActivateDefault66, ActivateState79OnChain,
  ActivateState94, ActivateState107,
} from '../transition.js'
import { GetCollision, GetPureCollision } from '../imports.js'
import { registerVgaImports, registerVgaDrawImports } from '../../vga/index.js'

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i)

/** @param {import('../registry.js').Registrar} reg */
export function register(reg) {
  reg.state(0, LemmStateWalk)
  reg.state(0x40, LemmState64Fall)
  reg.state(0x42, LemmState66Stunned)
  for (const s of [0x5e, 0x5f, 0x7f, 0x8a]) reg.state(s, LemmStateDeathAnim)
  for (const s of [52, ...range(54, 63), 78, ...range(96, 106), ...range(112, 122), 126, 128]) reg.state(s, LemmStateNoOp)

  reg.activation(0x00, ActivateWalker)
  reg.activation(0x02, ActivateRunner)
  reg.activation(0x12, ActivateClimber)
  reg.activation(0x16, ActivateFloater)
  reg.activation(0x28, ActivateParachuter)
  reg.activation(0x29, ActivateSlider)
  reg.activation(0x2a, ActivateRockClimber)
  reg.activation(0x40, ActivateState64Fall)
  reg.activation(0x41, ActivateState65Airborne)
  reg.activation(0x4f, ActivateState79OnChain)
  reg.activation(0x5e, ActivateState94)
  reg.activation(0x6b, ActivateState107)
  // ActivateDefault66 is the table entry of 52, 55-63, 66, 112-122, 126-128
  for (const s of [52, ...range(55, 63), 66, ...range(112, 122), 126, 127, 128]) reg.activation(s, ActivateDefault66)

  reg.ext('GetCollision', GetCollision)
  reg.ext('GetPureCollision', GetPureCollision)
  registerVgaImports(reg) // VGA.RKO PutBOBInBack, TakeBOBFromBack, PutPixelInBack (tools/src/game/vga)
  registerVgaDrawImports(reg) // VGA.RKO AddBOB, DrawPointList, DrawExpPoints, MakeCursorFan/Box/Cross
}
