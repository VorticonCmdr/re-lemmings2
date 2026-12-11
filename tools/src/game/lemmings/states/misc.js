/**
 * Family "misc" - registration entry point. Scope (states, activations, owned routines):
 * families.js and README.md "Families". The transcriptions live in ../misc/*.js.
 *
 * Activations 129, 130, 137, 138 take DI (the object) and 138 also CL (animation id) from their
 * caller, forwarded by TransitionLemmState's `regs`.
 */
import {
  StampAttractorZone, RestampAllAttractors, ClearAttractorFlags, StampBlockerField, IsBlockerFieldCell,
  RebuildBlockerMap, ClearBlockerMap, ActivateAttractor, ActivateBlocker,
} from '../misc/maps.js'
import { PlaceLemmingOnChainSegment, FindChainSegmentAtLemming, LemmState79OnChain } from '../misc/chain.js'
import {
  IsWaterAt, LemmState11KayakWaterMove, LemmState12SwimmerWaterMove, LemmState93Drown, ActivateKayak, ActivateSwimmer,
  ActivateState93,
} from '../misc/water.js'
import { LemmState18BounceOrWait, LemmState42SubDispatch } from '../misc/climb.js'
import { LemmState25DirectionalNavigate, MagnoApplyDirDelta, ActivateMagnoBooter, PMASK_ROUTINES } from '../misc/magno.js'
import {
  LemmState137TrapKill, LemmState51BlockerIdleCycleVariant, LemmState80to91ExitHome, LemmState06AttractorIdleCycle,
  LemmState53ConditionalIdleCycle, LemmState107RiseOutOfTerrain, LemmState108Pause, LemmState125SkillEndPause,
  LemmState124SkillEndPause, LemmState123SkillEndPause, LemmState130OperateSwitch, LemmState129Teleport,
  ActivateState53, ActivateState54, ActivateState78, ActivateState80, ActivateState95, ActivateState108,
  ActivateState123, ActivateState124, ActivateState125, ActivateState129, ActivateState130, ActivateState137, ActivateState138,
} from '../misc/idle.js'

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i)

/** @param {import('../registry.js').Registrar} reg */
export function register(reg) {
  reg.state(6, LemmState06AttractorIdleCycle)
  reg.state(11, LemmState11KayakWaterMove)
  reg.state(12, LemmState12SwimmerWaterMove)
  reg.state(18, LemmState18BounceOrWait)
  reg.state(25, LemmState25DirectionalNavigate)
  reg.state(42, LemmState42SubDispatch)
  reg.state(51, LemmState51BlockerIdleCycleVariant)
  for (const s of [53, ...range(67, 77)]) reg.state(s, LemmState53ConditionalIdleCycle)
  reg.state(79, LemmState79OnChain)
  for (const s of range(80, 91)) reg.state(s, LemmState80to91ExitHome)
  reg.state(93, LemmState93Drown)
  reg.state(107, LemmState107RiseOutOfTerrain)
  reg.state(108, LemmState108Pause)
  reg.state(123, LemmState123SkillEndPause)
  reg.state(124, LemmState124SkillEndPause)
  reg.state(125, LemmState125SkillEndPause)
  reg.state(129, LemmState129Teleport)
  reg.state(130, LemmState130OperateSwitch)
  reg.state(137, LemmState137TrapKill)

  reg.activation(12, ActivateSwimmer)
  reg.activation(25, ActivateMagnoBooter)
  reg.activation(51, ActivateBlocker)
  for (const s of [53, ...range(67, 77)]) reg.activation(s, ActivateState53)
  reg.activation(54, ActivateState54)
  reg.activation(78, ActivateState78)
  for (const s of range(80, 91)) reg.activation(s, ActivateState80)
  reg.activation(93, ActivateState93)
  reg.activation(95, ActivateState95)
  reg.activation(108, ActivateState108)
  reg.activation(123, ActivateState123)
  reg.activation(124, ActivateState124)
  reg.activation(125, ActivateState125)
  reg.activation(129, ActivateState129)
  reg.activation(130, ActivateState130)
  reg.activation(137, ActivateState137)
  reg.activation(138, ActivateState138)
  for (const s of [6, ...range(96, 106)]) reg.activation(s, ActivateAttractor)
  reg.activation(11, ActivateKayak)

  reg.ext('StampAttractorZone', (w, { si }) => { StampAttractorZone(w, si) })
  reg.ext('StampBlockerField', (w, { si }) => StampBlockerField(w, si))
  reg.ext('IsBlockerFieldCell', (w, { es, di }) => IsBlockerFieldCell(w, es, di))
  reg.ext('IsWaterAt', (w, { cx, dx }) => IsWaterAt(w, cx, dx))
  reg.ext('MagnoApplyDirDelta', (w, { si }) => { MagnoApplyDirDelta(w, si) })
  // PMASK cursor probes: in {cx, dx, di, ax (AH = bit mask)}, out the moved cursor, AL, ZF
  for (const [name, fn] of Object.entries(PMASK_ROUTINES)) {
    reg.ext(name, (w, { cx, dx, di, ax }) => {
      const c = { cx, dx, di, ah: (ax >> 8) & 0xff }
      const al = fn(w, c)
      return { cx: c.cx, dx: c.dx, di: c.di, ax: (c.ah << 8) | al, zf: al ? 0 : 1 }
    })
  }
  for (const [name, fn] of Object.entries(MISC_HUBS)) reg.ext(name, fn)
}

/**
 * The hub routines of this family that core's OnLeaveLemmState and TryAttachLemmingToChain call
 * by name (registered above; exported for tests that install them by hand).
 */
export const MISC_HUBS = {
  ClearAttractorFlags: (w) => { ClearAttractorFlags(w) },
  RestampAllAttractors: (w) => { RestampAllAttractors(w) },
  ClearBlockerMap: (w) => { ClearBlockerMap(w) },
  RebuildBlockerMap: (w) => { RebuildBlockerMap(w) },
  PlaceLemmingOnChainSegment: (w, { si, bx }) => { PlaceLemmingOnChainSegment(w, si, bx) },
  FindChainSegmentAtLemming: (w, { si }) => FindChainSegmentAtLemming(w, si),
}
