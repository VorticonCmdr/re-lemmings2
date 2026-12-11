// Family "slide": SLIDER (state 41) - original machine code vs. JS transcription.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming } from './harness/index.js'
import { groundPos } from './harness/slide-stubs.js'
import { L } from '../../../src/game/lemmings/record.js'
import { LemmState41TableDrivenTransition } from '../../../src/game/lemmings/states/slide/slider.js'

describe('slide: slider', () => {
  const h = setup()
  it('LemmState41TableDrivenTransition (0x7167): slide frames, land, wall ends (84h)', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState41TableDrivenTransition',
      js: (w, { si }) => LemmState41TableDrivenTransition(w, si),
      cases: 2000,
      setup: ({ rng, terrain }) => {
        // next to a wall: somewhere above the ground, often just above a step
        const { x, y } = groundPos(rng, terrain, 0)
        const si = makeLemming(h, rng, rng.int(100), { state: 0x29, x, y: (y - rng.range(0, 12)) & 0xffff })
        h.emuShared[si + L.frame] = rng.pick([8, 9, 9, 0x0a, 0x0b, 0x0b, 0, 5, 0x7f, 0x80, 0xff, rng.int(256)])
        return { si }
      },
    })
    expectOutcomes(res, ['29', '0', '84'], 20)
    expectCoverage(res)
  })
})
