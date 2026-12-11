// Family misc: Attractor zone bits and the Blocker field map, original vs. JS.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, randomLemming, pickPos } from './harness/index.js'
import { miscHelpers, withMiscHubs } from './harness/misc-helpers.js'
import { L } from '../../../src/game/lemmings/record.js'
import * as maps from '../../../src/game/lemmings/misc/maps.js'

describe('misc: attractor and blocker maps', () => {
  const h = setup()
  const m = miscHelpers(h)
  const MAP = h.at.MAP

  /** positions that reach every clipping / bounds branch of StampAttractorZone */
  const zonePos = (rng, terrain) => {
    const w = m.r16(MAP + 4); const ht = m.r16(MAP + 6)
    return {
      x: rng.pick([rng.int(0x80), rng.range(0xff71, 0xffff), rng.range(0xff71, 0xff80), rng.range(0x7f00, 0x7fff), rng.int(w + 0x100), m.attractorPos(rng, terrain).x]),
      y: rng.pick([rng.int(0x28), rng.range(0x7fb0, 0x8027), rng.range(0x8028, 0xffff), rng.int(ht + 0x40), pickPos(rng, terrain).y]),
    }
  }
  const sizeOutcome = () => 'done'

  it('StampAttractorZone (0x8BA)', () => {
    const res = compareRoutine(h, {
      routine: 'StampAttractorZone',
      cases: 1500,
      setup: ({ rng, terrain }) => {
        const si = randomLemming(h, rng, rng.int(100), { ...zonePos(rng, terrain), state: 6 })
        return { si, ax: rng.word(), bx: rng.word(), cx: rng.word(), dx: rng.word(), di: rng.word(), bp: rng.word(), es: rng.word() }
      },
      js: (w, { si }) => maps.StampAttractorZone(w, si),
      preserve: ['ax', 'bx', 'cx', 'dx', 'di', 'bp', 'es'],
      outcome: sizeOutcome,
    })
    expectCoverage(res)
  })

  /** TotalReleased lemmings, some in `state`, x kept sane for StampAttractorZone */
  const population = (rng, terrain, state) => {
    const n = rng.pick([0, 1, 5, 40, 100, rng.int(101)])
    for (let i = 0; i < n; i++) {
      if (rng.chance(0.3)) {
        const { x, y } = m.attractorPos(rng, terrain)
        randomLemming(h, rng, i, { x: rng.chance(0.1) ? 0xffff : x, y, state })
      } else m.w16(h.lemmingSi(i) + L.state, rng.int(0x8b))
    }
    m.sanitizeLemmings(rng, terrain)
    m.w16(h.at.TotalReleased, n)
    return n
  }

  it('RestampAllAttractors (0x95C) / ClearAttractorFlags (0x97E)', () => {
    withMiscHubs(h, (stubs) => {
      for (const routine of ['RestampAllAttractors', 'ClearAttractorFlags']) {
        const res = compareRoutine(h, {
          routine,
          cases: 300,
          sceneEvery: 30,
          stubs,
          setup: ({ rng, terrain }) => { population(rng, terrain, 6); return { si: rng.word(), cx: rng.word(), di: rng.word(), es: rng.word() } },
          js: (w) => (routine === 'RestampAllAttractors' ? maps.RestampAllAttractors(w) : maps.ClearAttractorFlags(w)),
          preserve: routine === 'ClearAttractorFlags' ? ['cx', 'di', 'es'] : ['si'],
          outcome: () => 'done',
        })
        expectCoverage(res)
      }
    })
  })

  it('StampBlockerField (0x997) / IsBlockerFieldCell (0x9FC)', () => {
    const res = compareRoutine(h, {
      routine: 'StampBlockerField',
      cases: 2000,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        return { si: randomLemming(h, rng, rng.int(100), { x, y, state: 0x33 }) }
      },
      js: (w, { si }) => maps.StampBlockerField(w, si),
      outputs: ['cf', 'cx'],
      outcome: () => `cf${h.cpu.cf}`,
    })
    expectOutcomes(res, ['cf0', 'cf1'], 50)
    expectCoverage(res, { also: ['IsBlockerFieldCell'] })
  })

  it('RebuildBlockerMap (0xA0A) / ClearBlockerMap (0xA36): Classic only', () => {
    withMiscHubs(h, (stubs) => {
      for (const routine of ['RebuildBlockerMap', 'ClearBlockerMap']) {
        const res = compareRoutine(h, {
          routine,
          cases: 300,
          sceneEvery: 30,
          stubs,
          setup: ({ rng, terrain }) => {
            population(rng, terrain, 0x33)
            m.w16(h.at.CurrentStyle, rng.pick([0, 0, 1, rng.int(12)]))
            return { si: rng.word() }
          },
          js: (w) => (routine === 'RebuildBlockerMap' ? maps.RebuildBlockerMap(w) : maps.ClearBlockerMap(w)),
          preserve: ['si'],
          outcome: () => 'done',
        })
        expectCoverage(res)
      }
    })
  })

  it('ActivateAttractor (0x7FD3) / ActivateBlocker (0x8239)', () => {
    for (const [routine, fn, state] of [['ActivateAttractor', maps.ActivateAttractor, 6], ['ActivateBlocker', maps.ActivateBlocker, 0x33]]) {
      const res = compareRoutine(h, {
        routine,
        cases: 800,
        setup: ({ rng, terrain }) => {
          const { x, y } = state === 6 ? m.attractorPos(rng, terrain) : pickPos(rng, terrain)
          const si = makeLemming(h, rng, rng.int(100), { state: rng.pick([0, 0x40, rng.int(0x8b)]), x, y })
          return { si, dx: m.r16(si + L.state) }
        },
        js: (w, { si, dx }) => ({ cf: fn(w, si, dx) }),
        outputs: ['cf'],
        outcome: () => `cf${h.cpu.cf}`,
      })
      expectOutcomes(res, state === 6 ? ['cf0'] : ['cf0', 'cf1'], 20)
      expectCoverage(res)
    }
  })
})
