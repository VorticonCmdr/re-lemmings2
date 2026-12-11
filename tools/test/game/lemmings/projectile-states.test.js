// Family "projectile": state handlers 5, 16, 26, 27, 33, 37, 45 (+ ArcherAimFrame, RoperAimFrame)
// and their activations vs. the original.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, pickPos } from './harness/index.js'
import { PROJECTILE_HUB_STUBS as STUBS, OS, slotOf, shapeSlots, randomInput, w16, w8 } from './harness/projectile-stubs.js'
import { L } from '../../../src/game/lemmings/record.js'
import {
  LemmState05SubDispatch, LemmState16ObjectDock, LemmState26ProbeThenExit, LemmState27ObjectDockVariant,
  LemmState33BounceOrWaitVariant, LemmState37SubDispatch, LemmState45SubDispatch, RoperAimFrame,
} from '../../../src/game/lemmings/projectile/states.js'
import {
  ActivateArcher, ActivateThrower, ActivateBazooka, ActivateSpearer, ActivateMortar, ActivateSuperLemming, ActivateRoper,
} from '../../../src/game/lemmings/projectile/activate.js'

describe('projectile states', () => {
  const h = setup()

  /** A lemming in `state` at a ground position with input/cursor around it. */
  const lemming = (rng, terrain, state, frame) => {
    const { x, y } = pickPos(rng, terrain)
    randomInput(h, rng, x, y)
    return makeLemming(h, rng, rng.int(100), { state, x, y, frame })
  }

  it('LemmState05SubDispatch (ARCHER, 0x4D3A): aim, shoot, run out, fall', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState05SubDispatch', cases: 3000, stubs: STUBS,
      setup: ({ rng, terrain }) => {
        shapeSlots(h, rng)
        const vy = rng.pick([0, 2, 2, 4])
        const si = lemming(rng, terrain, 5, vy === 0 ? rng.pick([0x0f, 0x0f, 3]) : vy === 4 ? rng.pick([0x39, 0x3a, 0x3b, 0x20, 0xf0]) : rng.int(0x40))
        w16(h, si + L.vy, vy)
        w8(h, si + L.gravTimer, rng.pick([1, 2, 6]))
        w8(h, si + L.xDecay, rng.pick([1, 2, 0x0a]))
        return { si, cx: rng.word(), dx: rng.word() }
      },
      js: (w, r) => LemmState05SubDispatch(w, r.si, r),
    })
    expectOutcomes(res, ['5', '0', '40'], 20)
    expectCoverage(res)
  })

  for (const [name, fn, state, frames] of [
    ['LemmState16ObjectDock', LemmState16ObjectDock, 16, [0x0c, 0x0d, 0x14, 0x15, 0x18, 0x19, 0x1a, 0x1b, 0x27, 0x28]],
    ['LemmState27ObjectDockVariant', LemmState27ObjectDockVariant, 27, [0x0c, 0x0d, 0x14, 0x15, 0x18, 0x19, 0x1a, 0x1b, 0x27, 0x28, 0x90]],
  ]) {
    it(`${name} (state ${state}): carry, throw, RUNNER walk, drop`, () => {
      const res = compareRoutine(h, {
        routine: name, cases: 3000, stubs: STUBS,
        setup: ({ rng, terrain }) => {
          shapeSlots(h, rng)
          const runner = rng.chance(0.5)
          // normal path with the object held: frames past 0Dh index the carry table out of range,
          // into code - unreachable
          // in play (the frame only counts up to the throw at 0Dh), so not generated
          const held = rng.pick([1, 1, 0, 4])
          const pool = runner || held !== 1 ? frames : frames.filter((f) => f <= 0x0d)
          const si = lemming(rng, terrain, state, rng.chance(0.7) ? rng.pick(pool) : rng.int(runner || held !== 1 ? 0x2a : 0x0d))
          const di = slotOf(h, rng.int(10))
          w16(h, si + L.vx, di)
          w16(h, di + OS.state, held)
          w16(h, si + L.xDecay, runner ? 0x1000 : 0)
          w16(h, si + L.vy, rng.pick([1, 2, 3]))
          return { si }
        },
        js: (w, r) => fn(w, r.si),
      })
      expectOutcomes(res, [state.toString(16), '0', '40'], 20)
      expectCoverage(res)
    })
  }

  for (const [name, fn, state, frames, vys] of [
    ['LemmState26ProbeThenExit', LemmState26ProbeThenExit, 26, [9, 0x1a, 0x1b, 0x7f, 0xf0], [5]],
    ['LemmState33BounceOrWaitVariant', LemmState33BounceOrWaitVariant, 33, [0, 0x0b, 0x0c, 0x0d, 0x0a, 0x80], [1, 0xffff]],
  ]) {
    it(`${name} (state ${state}): fire a shell, finish, fall`, () => {
      const res = compareRoutine(h, {
        routine: name, cases: 1500, stubs: STUBS,
        setup: ({ rng, terrain }) => {
          shapeSlots(h, rng)
          const si = lemming(rng, terrain, state, rng.chance(0.7) ? rng.pick(frames) : rng.int(0x20))
          w16(h, si + L.vy, rng.pick(vys))
          return { si }
        },
        js: (w, r) => fn(w, r.si),
      })
      expectOutcomes(res, [state.toString(16), '0', '40'], 20)
      expectCoverage(res)
    })
  }

  it('LemmState37SubDispatch (SUPER LEMMING, 0x43CE): take-off, flight, turn, rise, hover, landing, hits', () => {
    const frameFor = (rng, sub) => ({
      1: rng.pick([0x12, 0x13, 5]), 2: rng.int(0x34), 3: rng.int(0x34),
      4: rng.pick([0x14, 0x1b, 0x1c, 0x2b, 0x2c, 0x2d, 0x33, rng.range(0x14, 0x33)]), 5: rng.pick([0x33, 0x34, 0x3e, 0x3f]),
      6: rng.pick([0x40, 0x4e, 0x4f]), 7: rng.pick([0x4f, 0x52, 0x53]), 8: rng.pick([0x0b, 0x12, 0x13]), 9: rng.pick([0, 1, 0x0c]),
    })[sub] ?? 0
    const res = compareRoutine(h, {
      routine: 'LemmState37SubDispatch', cases: 4000, stubs: STUBS,
      setup: ({ rng, terrain }) => {
        const sub = rng.pick([0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 6, 6, 7, 8, 9])
        const si = lemming(rng, terrain, 37, 0)
        w8(h, si + L.frame, frameFor(rng, sub))
        const x = h.cpu.read16(h.machine.sharedSeg, si + L.x)
        const y = h.cpu.read16(h.machine.sharedSeg, si + L.y)
        const di = slotOf(h, rng.int(10))
        w16(h, si + L.vx, di)
        w16(h, di + OS.state, sub)
        w16(h, di + OS.objType, rng.chance(0.9) ? 5 : 1)
        w16(h, di + OS.x, x); w16(h, di + OS.y, y)
        w16(h, di + OS.x8, rng.range(-12, 12)); w16(h, di + OS.y8, rng.range(-12, 12))
        w16(h, di + OS.vx, rng.range(-0x40, 0x40)); w16(h, di + OS.vy, rng.range(-0x40, 0x40))
        w16(h, di + OS.tipX, x + rng.range(-6, 6)); w16(h, di + OS.tipY, y + rng.range(-6, 6))
        w16(h, di + OS.dir, rng.int(32))
        if (rng.chance(0.3)) { // cursor right next to the lemming
          w16(h, h.at.CURSOR + 4, x + rng.range(-7, 7)); w16(h, h.at.CURSOR + 6, y + rng.range(-14, 7))
        }
        return { si }
      },
      js: (w, r) => LemmState37SubDispatch(w, r.si),
    })
    expectOutcomes(res, ['25', '0', '40', '41', '42', '5d'], 10)
    expectCoverage(res)
  })

  it('LemmState45SubDispatch (ROPER, 0x473E) and RoperAimFrame (0x4864)', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState45SubDispatch', cases: 3000, stubs: STUBS,
      setup: ({ rng, terrain }) => {
        shapeSlots(h, rng)
        const vy = rng.pick([0, 2, 2, 4, 6])
        const frame = vy === 0 ? rng.pick([8, 0x1c, 0x13, 0x0f]) : vy === 4 ? rng.pick([0x30, 0x33, 0x75, 0x20]) : rng.int(0x40)
        const si = lemming(rng, terrain, 45, frame)
        w16(h, si + L.vy, vy)
        w16(h, si + L.xDecay, rng.pick([0, 1, 6]))
        w16(h, si + L.scratch28, rng.pick([1, 0xffff]))
        const di = slotOf(h, rng.int(10))
        w16(h, si + L.vx, di)
        w16(h, di + OS.state, rng.pick([0, 5, 2, 3]))
        return { si }
      },
      js: (w, r) => LemmState45SubDispatch(w, r.si),
    })
    expectOutcomes(res, ['2d', '0', '40'], 20)
    expectCoverage(res)
    const a = compareRoutine(h, {
      routine: 'RoperAimFrame', cases: 500,
      setup: ({ rng, terrain }) => ({ si: lemming(rng, terrain, 45, 0) }),
      js: (w, r) => RoperAimFrame(w, r.si),
      outputs: [],
    })
    expectCoverage(a)
  })

  it('activations 5, 16, 26, 27, 33, 37, 45 (click and tick paths, slots full/free, cooldowns)', () => {
    for (const [routine, fn, n] of [
      ['ActivateArcher', ActivateArcher, 5], ['ActivateThrower', ActivateThrower, 16], ['ActivateBazooka', ActivateBazooka, 26],
      ['ActivateSpearer', ActivateSpearer, 27], ['ActivateMortar', ActivateMortar, 33],
      ['ActivateSuperLemming', ActivateSuperLemming, 37], ['ActivateRoper', ActivateRoper, 45],
    ]) {
      const res = compareRoutine(h, {
        routine, cases: 600,
        setup: ({ rng, terrain }) => {
          shapeSlots(h, rng)
          for (let k = 0; k < 10; k++) w16(h, slotOf(h, k) + OS.objType, rng.pick([1, 2, 5, 6]))
          for (let k = 0; k < 2; k++) w8(h, h.at.SkillCooldownFlags + k, rng.int(2))
          h.emuShared[h.at.ProcessBusy] = rng.pick([0xff, 0xff, 0])
          const { x, y } = pickPos(rng, terrain)
          const si = makeLemming(h, rng, rng.int(100), { state: rng.pick([0, 0x40]), x, y })
          w16(h, si + L.flags, rng.pick([0, 0x1000, rng.int(0x10000)]))
          return { si, dx: h.cpu.read16(h.machine.sharedSeg, si + L.state) }
        },
        js: (w, r) => ({ cf: fn(w, r.si, r.dx) }),
        outputs: ['cf'],
        outcome: (ctx, out) => `cf${out.cf}`,
      })
      expectOutcomes(res, [26, 33].includes(n) ? ['cf0'] : ['cf0', 'cf1'], 10)
      expectCoverage(res)
    }
  })
})
