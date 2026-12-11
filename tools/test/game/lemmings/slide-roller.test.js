// Family "slide": ROLLER (state 13, airborne 136), RollerInit/RollerAirborne and the
// activations 13/136 - original machine code vs. JS transcription. Hubs are stubbed
// (SLIDE_HUB_STUBS) on both sides.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage } from './harness/index.js'
import { SLIDE_HUB_STUBS, momentumLemming } from './harness/slide-stubs.js'
import { L } from '../../../src/game/lemmings/record.js'
import {
  LemmState13TrajectoryMoveA, LemmState13_DispatchThunk, LemmState136RollerAirborne, RollerAirborne, RollerInit,
  ActivateRoller, ActivateState136RollerLaunch,
} from '../../../src/game/lemmings/states/slide/roller.js'

describe('slide: roller', () => {
  const h = setup()
  const stubs = SLIDE_HUB_STUBS

  it('LemmState13TrajectoryMoveA (0x5551): roll, slopes, bounce, take off, splat-stun, stop, exit', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState13TrajectoryMoveA',
      js: (w, { si }) => LemmState13TrajectoryMoveA(w, si),
      cases: 3000,
      stubs,
      setup: ({ rng, terrain }) => ({ si: momentumLemming(h, rng, terrain, 0x0d) }),
    })
    expectOutcomes(res, ['d', '0', '42', '88', '50'], 20)
    expectCoverage(res)
  })

  it('LemmState13_DispatchThunk (0x5534) = LemmState13TrajectoryMoveA', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState13_DispatchThunk',
      js: (w, { si }) => LemmState13_DispatchThunk(w, si),
      cases: 300,
      stubs,
      setup: ({ rng, terrain }) => ({ si: momentumLemming(h, rng, terrain, 0x0d) }),
    })
    expectOutcomes(res, ['d'], 20)
    expectCoverage(res)
  })

  it('RollerInit (0x5536): gate, then a whole roller tick', () => {
    const res = compareRoutine(h, {
      routine: 'RollerInit',
      js: (w, { si }) => { RollerInit(w, si) },
      cases: 1000,
      stubs,
      setup: ({ rng, terrain }) => ({ si: momentumLemming(h, rng, terrain, 0x0d) }),
    })
    expectOutcomes(res, ['d', '0', '88'], 10)
    // 0x55DD (dy > 5 clamp): with the history just cleared the slope test turns any steep descent into a
    // take-off first; reached in the LemmState13TrajectoryMoveA test (pre-filled history)
    expectCoverage(res, { allowMissed: [0x55dd] })
  })

  it('LemmState136RollerAirborne (0x56E2): flight, wall bounce, head hit, landing (nested roll), splat', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState136RollerAirborne',
      js: (w, { si }) => LemmState136RollerAirborne(w, si),
      cases: 3000,
      stubs,
      setup: ({ rng, terrain }) => ({ si: momentumLemming(h, rng, terrain, 0x88, { fixed: false }) }),
    })
    expectOutcomes(res, ['88', 'd', '41', '5e'], 20)
    // 0x57EC/0x57EE: the 42h landing is unreachable (fallDist > 63h was already tested at 0x5788)
    expectCoverage(res, { allowMissed: [0x57ec, 0x57ee] })
  })

  it('RollerAirborne (0x56E4): first-tick gate (scratch2C) and y-1', () => {
    const res = compareRoutine(h, {
      routine: 'RollerAirborne',
      js: (w, { si }) => { RollerAirborne(w, si) },
      cases: 2000,
      stubs,
      setup: ({ rng, terrain }) => ({ si: momentumLemming(h, rng, terrain, 0x0d, { fixed: false }) }),
    })
    expectOutcomes(res, ['d', '41'], 10)
    expectCoverage(res, { allowMissed: [0x57ec, 0x57ee] })
  })

  for (const [n, name, fn] of [[13, 'ActivateRoller', ActivateRoller], [136, 'ActivateState136RollerLaunch', ActivateState136RollerLaunch]]) {
    it(`${name} (activation ${n})`, () => {
      const res = compareRoutine(h, {
        routine: name,
        js: (w, { si, dx }) => ({ cf: fn(w, si, dx) }),
        cases: 400,
        sceneEvery: 100,
        outputs: ['cf'],
        stubs,
        setup: ({ rng, terrain }) => {
          const si = momentumLemming(h, rng, terrain, rng.pick([0, 0x88, 0x88, 0x0d, 0x40]), { fixed: rng.chance(0.5) })
          return { si, dx: h.emuMem.rd16(si + L.state) }
        },
        outcome: (ctx, out) => `cf${out.cf}:${h.world.rd8(h.at.TransitionCategory)}`,
      })
      expectOutcomes(res, n === 13 ? ['cf0:1', 'cf0:0'] : ['cf0:0'], 10)
      expectCoverage(res)
    })
  }
})
