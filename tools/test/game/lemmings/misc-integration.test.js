// Family misc together with core: TransitionLemmState into every misc activation (incl. the held
// ones) and ProcessLemmings ticking lemmings in core + misc states, with the family's hubs live.
import { describe, it, expect } from 'vitest'
import { setup, compareRoutine, expectOutcomes, makeLemming, randomLemming } from './harness/index.js'
import { miscHelpers, withMiscHubs, isolated } from './harness/misc-helpers.js'
import { L } from '../../../src/game/lemmings/record.js'
import { TransitionLemmState } from '../../../src/game/lemmings/transition.js'
import { ProcessLemmings } from '../../../src/game/lemmings/process.js'

const CHAIN = 0x146

describe('misc: integration with core', () => {
  const h = setup()
  const m = miscHelpers(h)
  const famOf = (k) => h.registry.owner.get(k)

  /**
   * Runs fn isolated from the other families' work: the JS world gets a registry of core + misc +
   * hubs only, every other family's state and activation is stubbed on both sides, the hubs'
   * ProcessLemmings entry points stay stubbed; the misc hubs run for real on both sides.
   */
  const withHeld = (fn) => withMiscHubs(h, (hubStubs) => isolated(h, fn, hubStubs))
  /** fields the generators cannot know: chain angle history, carried pointers, orientations */
  const realistic = (rng, si) => {
    const st = m.r16(si + L.state)
    if (st === 0x4f) {
      const c = rng.int(5)
      m.w16(si + L.scratch28, h.at.ChainBase + c * CHAIN + 0x38 + rng.int(9) * 0x1e)
      m.w16(si + L.scratch2A, h.at.ChainBase + c * CHAIN)
    }
    if (st === 0x81 || st === 0x82) m.w16(si + L.vx, h.at.ObjList + rng.int(0x80) * 2)
    if (st === 0x19) { const o = rng.int(8); m.w16(si + L.vx, o); m.w16(si + L.vy, o * 8); m.w8(si + L.frame, o * 8 + rng.int(8)) }
  }
  const realisticChains = (rng) => {
    for (let c = 0; c < 5; c++) {
      const b = h.at.ChainBase + c * CHAIN
      if (((m.r16(b + 0x12) << 16) >> 16) > 9) m.w16(b + 0x12, rng.range(4, 9))
      for (let s = 0; s < 9; s++) m.w16(b + 0x38 + s * 0x1e + 0x0c, rng.int(0x40))
    }
  }

  it('TransitionLemmState (0x7BD8) into every misc activation, from every kind of old state', () => {
    const mine = [...Array(139).keys()].filter((n) => famOf(`activation:${n}`) === 'misc')
    const targets = mine
    expect(mine.length).toBe(52)
    withHeld((stubs) => {
      const res = compareRoutine(h, {
        routine: 'TransitionLemmState',
        cases: 2500,
        stubs,
        setup: ({ rng, terrain }) => {
          m.sanitizeLemmings(rng, terrain)
          realisticChains(rng)
          const n = rng.int(101)
          m.w16(h.at.TotalReleased, n)
          const { x, y } = m.attractorPos(rng, terrain)
          const old = rng.pick([0, 6, 0x33, 0x17, 0x19, 0x40, 0x42, 0x4f, rng.int(0x8b)])
          const si = randomLemming(h, rng, rng.int(100), { x, y, state: old })
          m.w16(si + L.anim + 2, h.animSeg) // ActivateState138 reads the frame records
          if (old === 0x19) m.w8(si + L.frame, rng.pick([6, 7, 8, 0x80, rng.int(256)]))
          h.emuShared[h.at.ProcessBusy] = rng.pick([0xff, 0xff, 0, 1])
          // Classic + leaving BLOCKER: RebuildBlockerMap's wrapped scan (CX bug, maps.js) reads the
          // whole segment incl. the kernel stack, whose live contents only the emulator has
          // (TransitionLemmState pushes DX = 33h there); that path is tested in misc-maps
          m.w16(h.at.CurrentStyle, old === 0x33 ? rng.range(1, 11) : rng.pick([0, 0, rng.int(12)]))
          return { si, bx: rng.pick(targets), ax: rng.word(), cx: rng.word(), dx: rng.word(), di: rng.word(), bp: rng.word() }
        },
        js: (w, { si, bx, ...r }) => ({ cf: TransitionLemmState(w, si, bx, r) }),
        outputs: ['cf'],
        preserve: ['ax', 'bx', 'cx', 'dx', 'si', 'di', 'bp'],
        outcome: () => `cf${h.cpu.cf}`,
      })
      expectOutcomes(res, ['cf0', 'cf1'], 50)
    })
  })

  it('ProcessLemmings (0x253): multi-tick runs over core + misc states', () => {
    const states = [...h.registry.states.keys()].filter((s) => ['core', 'misc'].includes(famOf(`state:${s}`)))
    const ticks = 20
    let last = null
    withHeld((stubs) => {
      const res = compareRoutine(h, {
        routine: 'ProcessLemmings',
        far: true,
        stubStates: true,
        stubs,
        cases: 300,
        sceneEvery: ticks,
        setup: (ctx) => {
          const { rng } = ctx
          if (ctx.scene !== last) {
            last = ctx.scene
            realisticChains(rng)
            const n = rng.pick([1, 10, 40, 100])
            for (let i = 0; i < n; i++) {
              const { x, y } = m.attractorPos(rng, ctx.terrain)
              const si = makeLemming(h, rng, i, { state: rng.pick(states), x, y })
              realistic(rng, si)
              if (rng.chance(0.1)) m.w16(si + L.x, 0xffff)
            }
            m.sanitizeLemmings(rng, ctx.terrain)
            m.w16(h.at.TotalReleased, n)
          }
          h.emuShared[h.at.ProcessBusy] = rng.int(256)
          return {}
        },
        js: (w) => ProcessLemmings(w),
        outcome: () => 'tick',
      })
      expect(res.outcomes.get('tick')).toBe(300)
    })
  })
})
