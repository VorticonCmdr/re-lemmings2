// Family "terrain": SkillActivationTable entries vs. the original (PROCESS.RKO).
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage } from './harness/index.js'
import { writers, placeLemming } from './harness/terrain-util.js'
import { L } from '../../../src/game/lemmings/record.js'
import * as A from '../../../src/game/lemmings/states/terrain/activate.js'

describe('terrain family activations', () => {
  const h = setup()
  const { w16, w8, r16 } = writers(h)

  /** [routine, fn, extra setup, outcomes] */
  const list = [
    ['ActivateFiller', A.ActivateFiller],
    ['ActivateSandPourer', A.ActivateSandPourer],
    ['ActivateGluePourer', A.ActivateGluePourer],
    ['ActivateBomber', A.ActivateBomber],
    ['ActivateScooper', A.ActivateScooper],
    ['ActivateClubBasher', A.ActivateClubBasher],
    ['ActivateDigger', A.ActivateDigger],
    ['ActivateBuilder', A.ActivateBuilder],
    ['ActivateBasher', A.ActivateBasher],
    ['ActivateMiner', A.ActivateMiner],
    ['ActivateLaserBlaster', A.ActivateLaserBlaster],
    ['ActivateExploder', A.ActivateExploder],
    ['ActivateFencer', A.ActivateFencer],
    ['ActivateStomper', A.ActivateStomper],
    ['ActivateStacker', A.ActivateStacker],
    ['ActivatePlatformer', A.ActivatePlatformer],
    ['ActivateFlameThrower', A.ActivateFlameThrower],
    ['ActivatePlanter', A.ActivatePlanter],
  ]

  it('all 18 activations: state, per-state fields, category, CF', () => {
    for (const [routine, fn] of list) {
      const res = compareRoutine(h, {
        routine,
        cases: 300,
        sceneEvery: 100,
        setup: (ctx) => {
          const { rng } = ctx
          const si = placeLemming(h, ctx, rng.pick([0, 0, 0x40, 0x7c, 0x7b, 0x13, 0x22, rng.int(0x8b)]), { frame: 'random' })
          h.emuShared[h.at.ProcessBusy] = rng.pick([0xff, 0xff, 0, 1])
          for (let k = 0; k < 4; k++) w16(h.at.FillTable + k * 0x1e8, rng.chance(0.6) ? rng.pick([1, 0x100]) : 0)
          w8(h.at.SkillCooldownFlags + 2, rng.pick([0, 1, 2]))
          w16(si + L.fallDist, rng.pick([0, 0, 1, rng.int(0x10000)]))
          if (rng.chance(0.3)) w16(si + L.flags, r16(si + L.flags) ^ 0x800)
          return { si, dx: r16(si + L.state) }
        },
        js: (w, { si, dx }) => ({ cf: fn(w, si, dx) }),
        outputs: ['cf'],
        outcome: () => `cf${h.cpu.cf}:${h.emuShared[h.at.TransitionCategory]}`,
      })
      const expect = {
        ActivateFiller: ['cf0:1', 'cf1:0'], ActivateSandPourer: ['cf0:1', 'cf1:0'], ActivateGluePourer: ['cf0:1', 'cf1:0'],
        ActivateLaserBlaster: ['cf0:1', 'cf1:0'], ActivateExploder: ['cf0:1', 'cf0:2', 'cf1:0'],
        ActivateStacker: ['cf0:0', 'cf0:1'], ActivatePlatformer: ['cf0:0', 'cf0:1'],
      }[routine] ?? ['cf0:1']
      expectOutcomes(res, expect, 3)
      expectCoverage(res)
    }
  })
})
