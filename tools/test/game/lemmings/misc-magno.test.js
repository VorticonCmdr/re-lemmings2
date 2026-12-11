// Family misc: MAGNO BOOTER (25) - the state handler, its PMASK probes, MagnoApplyDirDelta and
// the activation, original vs. JS.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, pickPos } from './harness/index.js'
import { miscHelpers } from './harness/misc-helpers.js'
import { L } from '../../../src/game/lemmings/record.js'
import { LemmState25DirectionalNavigate, MagnoApplyDirDelta, ActivateMagnoBooter, PMASK_ROUTINES } from '../../../src/game/lemmings/misc/magno.js'

describe('misc: magno booter', () => {
  const h = setup()
  const m = miscHelpers(h)

  it('PMaskStep* / PMaskPeek* (0x63E6-0x6495): cursor and coordinates', () => {
    for (const name of Object.keys(PMASK_ROUTINES)) {
      const res = compareRoutine(h, {
        routine: name,
        cases: 300,
        sceneEvery: 100,
        scene: { terrain: 'noise' },
        setup: ({ rng }) => {
          const ah = rng.chance(0.4) ? rng.pick([0x80, 0x01]) : 1 << rng.int(8)
          return { cx: rng.word(), dx: rng.word(), di: rng.word(), ax: (ah << 8) | rng.int(256), es: h.pmaskSeg }
        },
        js: (w, regs) => h.registry.routines.get(name)(w, regs),
        outputs: ['ax', 'cx', 'dx', 'di', 'zf'],
        outcome: () => `zf${h.cpu.zf}`,
      })
      expectOutcomes(res, ['zf0', 'zf1'], 10)
      expectCoverage(res)
    }
  })

  it('MagnoApplyDirDelta (0x63C0)', () => {
    const res = compareRoutine(h, {
      routine: 'MagnoApplyDirDelta',
      cases: 500,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(100), { state: 0x19, x, y })
        m.w8(si + L.frame, rng.int(256))
        return { si, bx: rng.word(), cx: rng.word(), dx: rng.word() }
      },
      js: (w, { si }) => MagnoApplyDirDelta(w, si),
      preserve: ['bx', 'cx', 'dx'],
    })
    expectCoverage(res)
  })

  it('ActivateMagnoBooter (0x8292)', () => {
    const res = compareRoutine(h, {
      routine: 'ActivateMagnoBooter',
      cases: 300,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(100), { state: rng.pick([0, 0x40]), x, y })
        return { si, dx: m.r16(si + L.state) }
      },
      js: (w, { si, dx }) => ({ cf: ActivateMagnoBooter(w, si, dx) }),
      outputs: ['cf'],
    })
    expectCoverage(res)
  })

  it('LemmState25DirectionalNavigate (0x6034): straight, convex/concave turns, stuck, fall off', () => {
    let prev = null
    const res = compareRoutine(h, {
      routine: 'LemmState25DirectionalNavigate',
      cases: 6000,
      sceneEvery: 300,
      setup: (ctx) => {
        const { rng, terrain } = ctx
        // half of the cases tick the previous lemming again (walks along the terrain)
        if (prev !== null && ctx.case % 300 !== 0 && rng.chance(0.6) && h.world.rd16(prev + L.state) === 0x19 && h.world.rd16(prev + L.x) !== 0xffff) return { si: prev }
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(100), { state: 0x19, x, y })
        const o = rng.int(8)
        m.w16(si + L.vx, o)
        m.w16(si + L.vy, o * 8)
        m.w8(si + L.frame, rng.chance(0.8) ? o * 8 + rng.int(8) : rng.int(256))
        m.w16(si + L.scratch2E, rng.pick([0, 0x0d, 0x0e, rng.int(0x10)]))
        m.w16(si + L.scratch30, rng.pick([x, x + 1, x + 4, x + 0x100, rng.word()]))
        m.w16(si + L.scratch32, rng.pick([y, y + 2, y + 0x100, rng.word()]))
        prev = si
        return { si }
      },
      js: (w, { si }) => LemmState25DirectionalNavigate(w, si),
      outcome: (ctx) => {
        const si = ctx.regs.si
        if (h.world.rd16(si + L.state) !== 0x19) return h.world.rd16(si + L.state).toString(16)
        return `o${h.world.rd16(si + L.vx)}`
      },
    })
    expectOutcomes(res, ['40', 'o0', 'o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7'], 10)
    expectCoverage(res)
  })
})
