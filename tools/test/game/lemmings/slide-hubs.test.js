// Family "slide" with the REAL hub routines (BallisticStepTraceRaised, RefundFallDistance,
// ApplyChainReleaseImpulse, CollisionType10Case0 - the hubs family's transcriptions on the JS
// side, the original on the emulator) instead of SLIDE_HUB_STUBS. Skipped while hubs has not
// registered them.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes } from './harness/index.js'
import { momentumLemming } from './harness/slide-stubs.js'
import { LemmState13TrajectoryMoveA, LemmState136RollerAirborne } from '../../../src/game/lemmings/states/slide/roller.js'
import { LemmState30SkierTrajectoryMove, LemmState135SkierAirborne } from '../../../src/game/lemmings/states/slide/skier.js'

const HUBS = ['BallisticStepTraceRaised', 'RefundFallDistance', 'ApplyChainReleaseImpulse', 'CollisionType10Case0']

describe('slide with the real hubs', () => {
  const h = setup()
  const ready = HUBS.every((n) => h.registry.routines.has(n))
  for (const [routine, fn, state, fixed, outs] of [
    ['LemmState13TrajectoryMoveA', LemmState13TrajectoryMoveA, 0x0d, true, ['d', '0', '88']],
    ['LemmState136RollerAirborne', LemmState136RollerAirborne, 0x88, false, ['88', 'd', '41', '5e']],
    ['LemmState30SkierTrajectoryMove', LemmState30SkierTrajectoryMove, 0x1e, true, ['1e', '0', '87']],
    ['LemmState135SkierAirborne', LemmState135SkierAirborne, 0x87, false, ['87', '1e', '41', '5e']],
  ]) {
    it.skipIf(!ready)(`${routine}: original vs. JS, hubs not stubbed`, () => {
      const res = compareRoutine(h, {
        routine,
        js: (w, { si }) => fn(w, si),
        cases: 1000,
        setup: ({ rng, terrain }) => ({ si: momentumLemming(h, rng, terrain, state, { fixed }) }),
      })
      expectOutcomes(res, outs, 1)
    })
  }
})
