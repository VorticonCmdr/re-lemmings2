// Hubs: ballistic stepping, ApplyChainReleaseImpulse, RefundFallDistance, SpawnSplash.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, pickPos } from './harness/index.js'
import { L } from '../../../src/game/lemmings/record.js'
import {
  ApplyChainReleaseImpulse, LemmingBallisticStep, BallisticStepTrace, BallisticStepTraceRaised, RefundFallDistance, SpawnSplash,
} from '../../../src/game/lemmings/hubs/ballistic.js'

const hex = (v) => (v & 0xffff).toString(16)

describe('hubs: ballistic', () => {
  const h = setup()
  const w16 = (off, v) => h.cpu.write16(h.machine.sharedSeg, off, v & 0xffff)
  const r16 = (off) => h.cpu.read16(h.machine.sharedSeg, off)
  /** a lemming in a ballistic state with velocity / timers at edge values */
  const ballisticLemming = ({ rng, terrain }) => {
    const { x, y } = pickPos(rng, terrain)
    const si = makeLemming(h, rng, rng.int(100), { state: rng.pick([0x41, 1, 9, 0x40]), x, y })
    w16(si + L.vx, rng.pick([0, 1, 0xffff, 2, 0xfffe, 8, 0xfff8, rng.range(-12, 12), rng.int(0x10000)]))
    // vy: a large negative vy would index past SpeedToFrameTable into unrelated code (see LemmingBallisticStep)
    w16(si + L.vy, rng.pick([0, 1, 0xffff, 7, 8, 9, 0xfff8, 0xfff7, rng.range(-12, 12), rng.range(-1000, 0x7fff), 0x7fff, 0x8000]))
    h.emuShared[si + L.xDecay] = rng.pick([0, 1, 0x80, 0x81, 0xff, 7, rng.int(256)])
    h.emuShared[si + L.gravTimer] = rng.pick([0, 1, 0x80, 0xff, rng.int(256)])
    w16(si + L.fallDist, rng.pick([0, 5, 0x7fff, 0xfffe, rng.int(0x10000)]))
    return si
  }

  it('ApplyChainReleaseImpulse (0xB8B3)', () => {
    const res = compareRoutine(h, {
      routine: 'ApplyChainReleaseImpulse',
      cases: 1500,
      setup: (ctx) => ({ si: ballisticLemming(ctx), cx: ctx.rng.word(), dx: ctx.rng.pick([ctx.rng.word(), ctx.rng.range(-10, 10) & 0xffff]) }),
      js: (w, regs) => ApplyChainReleaseImpulse(w, regs),
      outputs: ['bx', 'cx', 'dx'],
      outcome: (ctx) => `vx${hex(r16(ctx.regs.si + L.vx))}`,
    })
    expectOutcomes(res, ['vx0', 'vx8', 'vxfff8'], 5)
    expectCoverage(res)
  })

  it('LemmingBallisticStep (0xB903)', () => {
    const res = compareRoutine(h, {
      routine: 'LemmingBallisticStep',
      cases: 2000,
      setup: (ctx) => ({ si: ballisticLemming(ctx) }),
      js: (w, regs) => LemmingBallisticStep(w, regs),
      outputs: ['bx', 'cx', 'dx'],
      outcome: () => 'done',
    })
    expectCoverage(res)
  })

  // TraceToProbePoint (flyers) stubbed with a deterministic oracle of its inputs
  const traceStub = {
    TraceToProbePoint: {
      in: ['ax', 'cx', 'dx'],
      fn(m, { ax, cx, dx }) {
        const k = (cx ^ dx ^ ax) & 3
        return { ax: [0, 1, 0xffff, 1][k], zf: k === 0 ? 1 : 0, cx: (cx + k) & 0xffff, dx: (dx - k) & 0xffff }
      },
    },
  }
  for (const [name, fn] of [['BallisticStepTrace', BallisticStepTrace], ['BallisticStepTraceRaised', BallisticStepTraceRaised]]) {
    it(`${name} (${name === 'BallisticStepTrace' ? '0x5042' : '0x502A'})`, () => {
      const res = compareRoutine(h, {
        routine: name,
        cases: 600,
        setup: (ctx) => ({ si: ballisticLemming(ctx), ax: ctx.rng.pick([0, 8, 0x0a, ctx.rng.int(0x10000)]) }),
        js: (w, regs) => fn(w, regs),
        stubs: traceStub,
        outputs: ['ax', 'cx', 'dx', 'zf'],
        outcome: () => 'done',
      })
      expectCoverage(res)
    })
  }

  it('RefundFallDistance (0x3AD9)', () => {
    const res = compareRoutine(h, {
      routine: 'RefundFallDistance',
      cases: 1500,
      setup: (ctx) => {
        const { rng } = ctx
        const si = ballisticLemming(ctx)
        w16(h.at.ProbePointXY + 2, rng.word())
        w16(si + L.fallDist, rng.pick([0, 3, 0x40, rng.int(0x10000)]))
        const py = r16(h.at.ProbePointXY + 2)
        return { si, dx: rng.chance(0.5) ? (py - rng.range(-5, 40)) & 0xffff : rng.word(), ax: rng.word(), bx: rng.word(), cx: rng.word() }
      },
      js: (w, regs) => RefundFallDistance(w, regs),
      preserve: ['ax', 'bx', 'cx', 'dx'],
      outcome: (ctx) => {
        const f = r16(ctx.regs.si + L.fallDist)
        return f === 0 ? 'zero' : 'other'
      },
    })
    expectOutcomes(res, ['zero', 'other'], 20)
    expectCoverage(res)
  })

  it('SpawnSplash (0xB433)', () => {
    const res = compareRoutine(h, {
      routine: 'SpawnSplash',
      cases: 1000,
      setup: ({ rng }) => {
        // mostly busy slots so that the "all busy" exit is reached too
        for (let k = 0; k < 6; k++) h.emuShared[h.at.SplashSlots + k * 6] = rng.chance(0.75) ? rng.range(1, 255) : 0
        return { cx: rng.word(), dx: rng.word(), si: rng.word() }
      },
      js: (w, regs) => SpawnSplash(w, regs),
      outputs: ['ax', 'bx', 'cx'],
      preserve: ['si', 'dx'],
      outcome: (ctx) => (h.cpu.cx === 0 ? 'full' : 'spawned'),
    })
    expectOutcomes(res, ['full', 'spawned'], 20)
    expectCoverage(res)
  })
})
