// Family "slide": SKIER (state 30, airborne 135), SkierInit/SkierAirborne and the activations
// 30/135 - original machine code vs. JS transcription. Hubs are stubbed (SLIDE_HUB_STUBS).
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage } from './harness/index.js'
import { SLIDE_HUB_STUBS, momentumLemming } from './harness/slide-stubs.js'
import { L } from '../../../src/game/lemmings/record.js'
import {
  LemmState30SkierTrajectoryMove, LemmState30_DispatchThunk, LemmState135SkierAirborne, SkierAirborne, SkierInit,
  ActivateSkier, ActivateState135SkierLaunch,
} from '../../../src/game/lemmings/states/slide/skier.js'

describe('slide: skier', () => {
  const h = setup()
  const stubs = SLIDE_HUB_STUBS

  it('LemmState30SkierTrajectoryMove (0x65F4): ski, slopes, bounce, take off, splat-stun, stop, exit', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState30SkierTrajectoryMove',
      js: (w, { si }) => LemmState30SkierTrajectoryMove(w, si),
      cases: 3000,
      stubs,
      setup: ({ rng, terrain }) => ({ si: momentumLemming(h, rng, terrain, 0x1e) }),
    })
    expectOutcomes(res, ['1e', '0', '42', '87', '50'], 20)
    expectCoverage(res)
  })

  it('LemmState30_DispatchThunk (0x65D7) = LemmState30SkierTrajectoryMove', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState30_DispatchThunk',
      js: (w, { si }) => LemmState30_DispatchThunk(w, si),
      cases: 300,
      stubs,
      setup: ({ rng, terrain }) => ({ si: momentumLemming(h, rng, terrain, 0x1e) }),
    })
    expectOutcomes(res, ['1e'], 20)
    expectCoverage(res)
  })

  it('SkierInit (0x65D9): gate, then a whole skier tick', () => {
    const res = compareRoutine(h, {
      routine: 'SkierInit',
      js: (w, { si }) => { SkierInit(w, si) },
      cases: 1000,
      stubs,
      setup: ({ rng, terrain }) => ({ si: momentumLemming(h, rng, terrain, 0x1e) }),
    })
    expectOutcomes(res, ['1e', '0', '87'], 10)
    // 0x6682 (dy > 5 clamp): with the history just cleared a steep descent becomes a take-off
    // first; reached in the LemmState30SkierTrajectoryMove test (pre-filled history)
    expectCoverage(res, { allowMissed: [0x6682] })
  })

  it('LemmState135SkierAirborne (0x678A): flight, wall bounce, head hit, landing (nested ski), splat', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState135SkierAirborne',
      js: (w, { si }) => LemmState135SkierAirborne(w, si),
      cases: 3000,
      stubs,
      setup: ({ rng, terrain }) => ({ si: momentumLemming(h, rng, terrain, 0x87, { fixed: false }) }),
    })
    expectOutcomes(res, ['87', '1e', '41', '5e'], 20)
    // 0x688B/0x688D: the 42h landing is unreachable (fallDist > 63h was already tested at 0x6833)
    expectCoverage(res, { allowMissed: [0x688b, 0x688d] })
  })

  it('SkierAirborne (0x678C): first-tick gate (scratch2C) and y-1', () => {
    const res = compareRoutine(h, {
      routine: 'SkierAirborne',
      js: (w, { si }) => { SkierAirborne(w, si) },
      cases: 2000,
      stubs,
      setup: ({ rng, terrain }) => ({ si: momentumLemming(h, rng, terrain, 0x1e, { fixed: false }) }),
    })
    expectOutcomes(res, ['1e', '41'], 10)
    expectCoverage(res, { allowMissed: [0x688b, 0x688d] })
  })

  for (const [n, name, fn] of [[30, 'ActivateSkier', ActivateSkier], [135, 'ActivateState135SkierLaunch', ActivateState135SkierLaunch]]) {
    it(`${name} (activation ${n})`, () => {
      const res = compareRoutine(h, {
        routine: name,
        js: (w, { si, dx }) => ({ cf: fn(w, si, dx) }),
        cases: 400,
        sceneEvery: 100,
        outputs: ['cf'],
        stubs,
        setup: ({ rng, terrain }) => {
          const si = momentumLemming(h, rng, terrain, rng.pick([0, 0x87, 0x87, 0x1e, 0x40]), { fixed: rng.chance(0.5) })
          return { si, dx: h.emuMem.rd16(si + L.state) }
        },
        outcome: (ctx, out) => `cf${out.cf}:${h.world.rd8(h.at.TransitionCategory)}`,
      })
      expectOutcomes(res, [n === 30 ? 'cf0:1' : 'cf0:0'], 10)
      expectCoverage(res)
    })
  }
})
