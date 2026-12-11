// Family misc: CLIMBER (18) and ROCK CLIMBER (42), original vs. JS.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, pickPos } from './harness/index.js'
import { miscHelpers, isolated } from './harness/misc-helpers.js'
import { L } from '../../../src/game/lemmings/record.js'
import { LemmState18BounceOrWait, LemmState42SubDispatch } from '../../../src/game/lemmings/misc/climb.js'

describe('misc: climbers', () => {
  const h = setup()
  const m = miscHelpers(h)

  it('LemmState18BounceOrWait (0x403E), CLIMBER', () => {
    const res = isolated(h, (stubs) => compareRoutine(h, {
      stubs,
      routine: 'LemmState18BounceOrWait',
      cases: 2000,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(100), { state: 0x12, x, y })
        m.w8(si + L.frame, rng.int(256))
        return { si }
      },
      js: (w, { si }) => LemmState18BounceOrWait(w, si),
    }))
    expectOutcomes(res, ['12', '40', '7d'], 20)
    expectCoverage(res)
  })

  it('LemmState42SubDispatch (0x7056), ROCK CLIMBER: lean, top out, fall away', () => {
    const res = isolated(h, (stubs) => compareRoutine(h, {
      stubs,
      routine: 'LemmState42SubDispatch',
      cases: 4000,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(100), { state: 0x2a, x, y })
        // phase low nibble + lean high nibble, incl. 20h..2Fh (table B) and negative bytes
        m.w8(si + L.frame, rng.pick([rng.int(0x40), rng.range(0x1f, 0x30), rng.int(256)]))
        m.w8(si + L.vx, rng.pick([0, 1, 2, 0xff, 0x80, 3, rng.int(256)]))
        return { si }
      },
      js: (w, { si }) => LemmState42SubDispatch(w, si),
    }))
    expectOutcomes(res, ['2a', '7d', '84'], 20)
    // 0x710F `mov ax,3`: the sum is in 0..2 there (the two compares before exclude the rest)
    expectCoverage(res, { allowMissed: [0x710f] })
  })
})
