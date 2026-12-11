// Family misc: the small per-tick states and the simple activations, original vs. JS.
import { describe, it, expect } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, pickPos } from './harness/index.js'
import { miscHelpers } from './harness/misc-helpers.js'
import { L } from '../../../src/game/lemmings/record.js'
import * as idle from '../../../src/game/lemmings/misc/idle.js'

describe('misc: small states', () => {
  const h = setup()
  const m = miscHelpers(h)

  /** a lemming in `state` at a ground position with frame near the end of its animation */
  const lemming = (state, { frame, fields } = {}) => ({ rng, terrain }) => {
    if (state === 6) m.sanitizeLemmings(rng, terrain)
    const { x, y } = state === 6 ? m.attractorPos(rng, terrain) : pickPos(rng, terrain)
    const si = makeLemming(h, rng, rng.int(100), { state, x, y, fields })
    m.w8(si + L.frame, frame ? frame(rng, si) : m.pickFrame(rng, si))
    return { si }
  }

  const cases = [
    ['LemmState137TrapKill', idle.LemmState137TrapKill, 0x89, ['removed']],
    ['LemmState51BlockerIdleCycleVariant', idle.LemmState51BlockerIdleCycleVariant, 0x33, ['33', '0']],
    ['LemmState06AttractorIdleCycle', idle.LemmState06AttractorIdleCycle, 6, ['6', '40']],
    ['LemmState107RiseOutOfTerrain', idle.LemmState107RiseOutOfTerrain, 0x6b, ['6b', '0']],
    ['LemmState108Pause', idle.LemmState108Pause, 0x6c, ['6c', '0'], (rng) => rng.pick([0x14, 0x13, 0x15, rng.int(256)])],
    ['LemmState125SkillEndPause', idle.LemmState125SkillEndPause, 0x7d, ['7d', '0', '40'], (rng) => rng.pick([7, 6, 0x7f, 0x80, rng.int(256)])],
    ['LemmState124SkillEndPause', idle.LemmState124SkillEndPause, 0x7c, ['7c', '0', '40'], (rng) => rng.pick([9, 8, 0x7f, 0x80, rng.int(256)])],
    ['LemmState123SkillEndPause', idle.LemmState123SkillEndPause, 0x7b, ['7b', '0', '40'], (rng) => rng.pick([7, 6, 0x7f, 0x80, rng.int(256)])],
  ]
  for (const [routine, fn, state, outs, frame] of cases) {
    it(`${routine}`, () => {
      const res = compareRoutine(h, { routine, js: (w, { si }) => fn(w, si), cases: 1200, setup: lemming(state, { frame }) })
      expectOutcomes(res, outs, 5)
      expectCoverage(res)
    })
  }

  it('LemmState80to91ExitHome (0x3AF2): states 80-91, TotalHome', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState80to91ExitHome',
      js: (w, { si }) => idle.LemmState80to91ExitHome(w, si),
      cases: 1200,
      setup: (ctx) => lemming(ctx.rng.range(80, 91))(ctx),
    })
    expectOutcomes(res, ['removed'], 50)
    expectCoverage(res)
  })

  it('LemmState53ConditionalIdleCycle (0x3B33): states 53/67-77, attractor cell bit', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState53ConditionalIdleCycle',
      js: (w, { si }) => idle.LemmState53ConditionalIdleCycle(w, si),
      cases: 1500,
      setup: (ctx) => {
        const r = lemming(ctx.rng.pick([53, ...Array.from({ length: 11 }, (_, i) => 67 + i)]))(ctx)
        // most lemmings inside an attractor zone (cell bit 2000h -> byte 0 bit 20h)
        if (ctx.rng.chance(0.7)) {
          const x = m.r16(r.si + L.x); const y = m.r16(r.si + L.y)
          const g = h.withoutStubs(() => h.callEmu(['L2', h.machine.symbols.get('getcollision').off], { cx: x, dx: y }, true))
          h.cpu.write8(g.es, g.di, h.cpu.read8(g.es, g.di) | 0x20)
        }
        return r
      },
      outcome: (ctx) => { const s = h.world.rd16(ctx.regs.si + L.state); return s === 0 || s === 0x40 ? s.toString(16) : 'stay' },
    })
    expectOutcomes(res, ['stay', '0', '40'], 20)
    expectCoverage(res)
  })

  it('LemmState130OperateSwitch (0x3D0A)', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState130OperateSwitch',
      js: (w, { si }) => idle.LemmState130OperateSwitch(w, si),
      cases: 1200,
      setup: (ctx) => {
        const r = lemming(0x82)(ctx)
        m.w16(r.si + L.vx, m.objectPtr(ctx.rng, ctx.scene))
        return r
      },
    })
    expectOutcomes(res, ['82', '0'], 20)
    expectCoverage(res)
  })

  it('LemmState129Teleport (0x3D2E): forward, jump, backward, back to walker / magno booter', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState129Teleport',
      js: (w, { si }) => idle.LemmState129Teleport(w, si),
      cases: 2000,
      setup: (ctx) => {
        const { rng } = ctx
        const back = rng.chance(0.5)
        const r = lemming(0x81, { frame: back ? (rr) => rr.pick([10, 9, 11, rr.int(256)]) : undefined })(ctx)
        m.w16(r.si + L.vx, m.objectPtr(rng, ctx.scene))
        m.w16(r.si + L.vy, back ? 0xffff : rng.pick([1, 0, 0xfffe]))
        m.w16(r.si + L.xDecay, rng.pick([0x19, 0, 0x40, 0x119, rng.int(0x8b)]))
        return r
      },
    })
    expectOutcomes(res, ['81', '0', '19'], 20)
    expectCoverage(res)
  })

  // ---------------------------------------------------------------- activations
  const acts = [
    ['ActivateState53', idle.ActivateState53, [53, 67, 77]],
    ['ActivateState54', idle.ActivateState54, [54]],
    ['ActivateState78', idle.ActivateState78, [78]],
    ['ActivateState80', idle.ActivateState80, [80, 85, 91]],
    ['ActivateState95', idle.ActivateState95, [95]],
    ['ActivateState108', idle.ActivateState108, [108]],
    ['ActivateState123', idle.ActivateState123, [123]],
    ['ActivateState124', idle.ActivateState124, [124]],
    ['ActivateState125', idle.ActivateState125, [125]],
  ]
  for (const [routine, fn] of acts) {
    it(`${routine}`, () => {
      const res = compareRoutine(h, {
        routine,
        js: (w, { si, dx }) => ({ cf: fn(w, si, dx) }),
        cases: 600,
        setup: ({ rng, terrain }) => {
          const { x, y } = pickPos(rng, terrain)
          const si = makeLemming(h, rng, rng.int(100), { state: rng.pick([0, 0x40, 0x42, 0x12, 0x2a]), x, y })
          return { si, dx: m.r16(si + L.state) }
        },
        outputs: ['cf'],
      })
      if (routine === 'ActivateState125') expectOutcomes(res, ['7d', '40'], 20)
      expectCoverage(res)
    })
  }

  it('ActivateState129/130/137/138 (DI/CL from the caller, forwarded by TransitionLemmState)', () => {
    for (const [routine, fn] of [['ActivateState129', idle.ActivateState129], ['ActivateState130', idle.ActivateState130], ['ActivateState137', idle.ActivateState137], ['ActivateState138', idle.ActivateState138]]) {
      const res = compareRoutine(h, {
        routine,
        js: (w, regs) => ({ cf: fn(w, regs.si, regs.dx, regs) }),
        cases: 500,
        setup: (ctx) => {
          const { rng, terrain } = ctx
          const { x, y } = pickPos(rng, terrain)
          const si = makeLemming(h, rng, rng.int(100), { state: rng.pick([0, 0x19, 0x40, 0x42]), x, y })
          const ll = h.at.LemmingLoadList
          const n = m.r8(ll)
          const cx = rng.chance(0.8) && n ? m.r8(ll + 1 + rng.int(n) * 5) : rng.int(0x10000)
          return { si, dx: m.r16(si + L.state), di: m.objectPtr(rng, ctx.scene), cx }
        },
        outputs: ['cf'],
      })
      expectCoverage(res)
    }
    expect(h.registry.activations.has(129)).toBe(true)
  })
})
