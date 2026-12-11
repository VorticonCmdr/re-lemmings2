/**
 * Family "terrain" - registration entry point. Scope (states, activations, owned routines):
 * families.js and README.md "Families". Transcriptions in states/terrain/*.js:
 *  - collision.js  CheckLevelCollisionAlongDeltaTable 0x3835 (hub, also used by flyers)
 *  - bomber.js     states 7 (0x52BF + tail 0x52CC), 24 (0x5FCC), BlastNearbyLemmings 0xC93
 *  - diggers.js    states 8 (0x5305), 15 (0x5992), 17 (0x5B97), 20 (0x5CB1), 21 (0x5DBC),
 *                  23 (0x5EF6 + LemmState23_ScanUp 0x5F76, TestLaserBox 0x5F9D), 28 (0x6496),
 *                  29 (0x6579), 36 (0x6DB8)
 *  - builders.js   states 3/47/48 (0x50F9), 19 (0x5C15), 31 (0x6B41), 34 (0x6C06), 39 (0x4C25)
 *  - activate.js   SkillActivationTable entries of all of the above
 */
import { CheckLevelCollisionAlongDeltaTable } from './terrain/collision.js'
import { LemmState07TimedExit, LemmState07BomberDetonateTail, BlastNearbyLemmings, LemmState24ExploderTerrainRemoveGiveUp } from './terrain/bomber.js'
import {
  LemmState08ScooperTerrainRemoveStep, LemmState15MultiPhaseAnim, LemmState17DiggerTerrainRemoveAdvance,
  LemmState20MultiPhaseMove, LemmState21MinerShortMoveDispatch, LemmState23, LemmState23_ScanUp, TestLaserBox,
  LemmState28FencerScanAheadMove, LemmState29StomperTerrainRemoveShort, LemmState36,
} from './terrain/diggers.js'
import {
  LemmState03QueueFrameDraw, LemmState19BuilderTerrainAddStep, LemmState31MultiPhaseTimer,
  LemmState34FrameCycleMotion, LemmState39PlanterTerrainAddWait,
} from './terrain/builders.js'
import * as A from './terrain/activate.js'

/** @param {import('../registry.js').Registrar} reg */
export function register(reg) {
  // 3/47/48 write grain records through vx, the FillTable slot ActivateFiller claims: only
  // valid for a lemming put into the state by its activation (never forced with random fields)
  for (const s of [3, 47, 48]) reg.state(s, LemmState03QueueFrameDraw)
  reg.state(7, LemmState07TimedExit)
  reg.state(8, LemmState08ScooperTerrainRemoveStep)
  reg.state(15, LemmState15MultiPhaseAnim)
  reg.state(17, LemmState17DiggerTerrainRemoveAdvance)
  reg.state(19, LemmState19BuilderTerrainAddStep)
  reg.state(20, LemmState20MultiPhaseMove)
  // 21 and 34 index their phase jump tables with an unchecked frame byte: the game keeps it in
  // range (LoadLemmStateInit's frame, then the handler's own cycle); a random frame jumps into
  // garbage in the original (OutOfTable-style throw here)
  reg.state(21, LemmState21MinerShortMoveDispatch)
  reg.state(34, LemmState34FrameCycleMotion)
  reg.state(23, LemmState23)
  reg.state(24, LemmState24ExploderTerrainRemoveGiveUp)
  reg.state(28, LemmState28FencerScanAheadMove)
  reg.state(29, LemmState29StomperTerrainRemoveShort)
  reg.state(31, LemmState31MultiPhaseTimer)
  reg.state(36, LemmState36)
  reg.state(39, LemmState39PlanterTerrainAddWait)

  reg.activation(3, A.ActivateFiller)
  reg.activation(47, A.ActivateSandPourer)
  reg.activation(48, A.ActivateGluePourer)
  reg.activation(7, A.ActivateBomber)
  reg.activation(8, A.ActivateScooper)
  reg.activation(15, A.ActivateClubBasher)
  reg.activation(17, A.ActivateDigger)
  reg.activation(19, A.ActivateBuilder)
  reg.activation(20, A.ActivateBasher)
  reg.activation(21, A.ActivateMiner)
  reg.activation(23, A.ActivateLaserBlaster)
  reg.activation(24, A.ActivateExploder)
  reg.activation(28, A.ActivateFencer)
  reg.activation(29, A.ActivateStomper)
  reg.activation(31, A.ActivateStacker)
  reg.activation(34, A.ActivatePlatformer)
  reg.activation(36, A.ActivateFlameThrower)
  reg.activation(39, A.ActivatePlanter)

  reg.ext('CheckLevelCollisionAlongDeltaTable', CheckLevelCollisionAlongDeltaTable)
  reg.ext('BlastNearbyLemmings', BlastNearbyLemmings)
  reg.ext('LemmState07BomberDetonateTail', (w, { si }) => LemmState07BomberDetonateTail(w, si))
  reg.ext('LemmState23_ScanUp', LemmState23_ScanUp)
  reg.ext('TestLaserBox', TestLaserBox)
}
