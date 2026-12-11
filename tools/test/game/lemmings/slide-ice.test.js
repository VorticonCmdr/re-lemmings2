// Family "slide", ice: SKATER (10), ice slide (111), ice turn (109), ScanCollisionAndTransition
// and the activations 10/109/111 - original machine code vs. JS transcription.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming } from './harness/index.js'
import { paintCells, groundPos, SLIDE_HUB_STUBS } from './harness/slide-stubs.js'
import { L } from '../../../src/game/lemmings/record.js'
import {
  LemmState10TableDrivenAnim, LemmState111IceSlide, LemmState109IceTurn, ScanCollisionAndTransition,
  ActivateSkater, ActivateState109, ActivateState111,
} from '../../../src/game/lemmings/states/slide/ice.js'

const W = (h, off, v) => h.cpu.write16(h.machine.sharedSeg, off, v)

/** A lemming in `state` standing on (mostly) ice. */
function iceLemming(h, rng, terrain, state, fields = {}) {
  const { x, y } = groundPos(rng, terrain, rng.chance(0.2) ? 3 : 0)
  const si = makeLemming(h, rng, rng.int(100), { state, x, y })
  W(h, si + L.y, y)
  W(h, si + L.dir, rng.chance(0.95) ? rng.pick([1, 0xffff]) : rng.pick([0, 2, 0xfffe]))
  if (rng.chance(0.85)) paintCells(h, rng, x, y, { sub: 2, p: rng.pick([1, 0.9, 0.6]) })
  if (rng.chance(0.2)) paintCells(h, rng, x, y, { sub: rng.int(3), from: -3, to: 3, p: 0.3 })
  for (const [off, v] of Object.entries(fields)) W(h, si + Number(off), typeof v === 'function' ? v() : v)
  return si
}

describe('slide: ice', () => {
  const h = setup()
  const stubs = SLIDE_HUB_STUBS

  it('LemmState10TableDrivenAnim (0x54C4): skate on, fall, leave the ice / hit a wall', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState10TableDrivenAnim',
      js: (w, { si }) => LemmState10TableDrivenAnim(w, si),
      cases: 2000,
      stubs,
      setup: ({ rng, terrain }) => ({
        si: iceLemming(h, rng, terrain, 0x0a, { [L.vx]: () => rng.pick([0xffff, rng.int(0x20), 0x1f, 0x20, 0x7fff, 0xfff0, 0xff80]) }),
      }),
    })
    expectOutcomes(res, ['a', '0', '40'], 20)
    expectCoverage(res)
  })

  it('ScanCollisionAndTransition (0x75EC): AX+1 steps on ice, edge, wall, fLeavingIce toggle', () => {
    const res = compareRoutine(h, {
      routine: 'ScanCollisionAndTransition',
      js: (w, { si, cx, dx, ax }) => { ScanCollisionAndTransition(w, si, cx, dx, ax) },
      cases: 1500,
      stubs,
      setup: ({ rng, terrain }) => {
        const si = iceLemming(h, rng, terrain, rng.pick([0x0a, 0x6f]))
        h.emuShared[0x1158] = rng.pick([0, 0xff, rng.int(256)])
        return { si, cx: h.emuMem.rd16(si + L.x), dx: h.emuMem.rd16(si + L.y), ax: rng.pick([0, 1, 2, 0xffff, rng.int(8)]) }
      },
    })
    expectOutcomes(res, ['a', '6f', '0'], 20)
    expectCoverage(res)
  })

  it('LemmState111IceSlide (0x75AF): slide cycles, turn into 109, fall', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState111IceSlide',
      js: (w, { si }) => LemmState111IceSlide(w, si),
      cases: 2000,
      stubs,
      setup: ({ rng, terrain }) => {
        const si = iceLemming(h, rng, terrain, 0x6f, { [L.vx]: () => rng.pick([1, 1, 2, 0, rng.int(0x10000)]) })
        h.emuShared[si + L.frame] = rng.pick([7, 7, 0, 3, 6, 0x7f, 0x80, 0xff, rng.int(256)])
        if (rng.chance(0.5)) W(h, si + L.vy, h.emuMem.rd16(si + L.dir))
        return { si }
      },
    })
    expectOutcomes(res, ['6f', '6d', '0', '40'], 20)
    expectCoverage(res)
  })

  it('LemmState109IceTurn (0x7629): holds at frames 4/9, turn (SKATER keeps dir), fall', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState109IceTurn',
      js: (w, { si }) => LemmState109IceTurn(w, si),
      cases: 2000,
      stubs,
      setup: ({ rng, terrain }) => {
        const si = iceLemming(h, rng, terrain, 0x6d, { [L.vx]: () => rng.pick([1, 1, 2, 6, 0, rng.int(0x10000)]) })
        h.emuShared[si + L.frame] = rng.pick([4, 9, 0x0d, 0x0d, 3, 8, 0x0e, 0x7f, 0x80, rng.int(256)])
        return { si }
      },
    })
    expectOutcomes(res, ['6d', '6f', '40'], 20)
    expectCoverage(res)
  })

  for (const [n, name, fn] of [[10, 'ActivateSkater', ActivateSkater], [109, 'ActivateState109', ActivateState109], [111, 'ActivateState111', ActivateState111]]) {
    it(`${name} (activation ${n}): tick and click paths`, () => {
      const res = compareRoutine(h, {
        routine: name,
        js: (w, { si, dx }) => ({ cf: fn(w, si, dx) }),
        cases: 400,
        sceneEvery: 100,
        outputs: ['cf'],
        setup: ({ rng, terrain }) => {
          const { x, y } = groundPos(rng, terrain, 9)
          const si = makeLemming(h, rng, rng.int(100), { state: rng.pick([0, 0x6d, 0x6f, 0x0a, 0x40]), x, y })
          h.emuShared[h.at.ProcessBusy] = rng.pick([0xff, 0xff, 0, 1])
          return { si, dx: h.emuMem.rd16(si + L.state) }
        },
        outcome: (ctx, out) => `cf${out.cf}:${h.world.rd8(h.at.TransitionCategory)}`,
      })
      if (n === 10) expectOutcomes(res, ['cf0:1', 'cf0:2', 'cf1:0'], 10)
      else expectOutcomes(res, ['cf0:1'], 10)
      expectCoverage(res)
    })
  }
})
