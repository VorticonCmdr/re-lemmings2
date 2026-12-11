// Family "jump": SkillActivationTable entries and helper routines vs. the original.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, pickPos } from './harness/index.js'
import { jumpStubs } from './harness/jump-hubs.js'
import { L } from '../../../src/game/lemmings/record.js'
import { ActivateJumper } from '../../../src/game/lemmings/states/jump/jumper.js'
import { ActivateHopper, ActivateState134, StartHopImpulse } from '../../../src/game/lemmings/states/jump/hopper.js'
import { ActivatePoleVaulter } from '../../../src/game/lemmings/states/jump/vaulter.js'
import { ActivateDiver } from '../../../src/game/lemmings/states/jump/diver.js'
import { ActivateShimmier } from '../../../src/game/lemmings/states/jump/shimmier.js'
import { ActivateState92, ActivateState110, SetHopVelocity } from '../../../src/game/lemmings/states/jump/launchers.js'
import { ActivateState131, ActivateState132Hang, ActivateState133 } from '../../../src/game/lemmings/states/jump/hang.js'

describe('jump family activations', () => {
  const h = setup()
  const W = (off, v) => h.cpu.write16(h.machine.sharedSeg, off & 0xffff, v & 0xffff)

  /** a lemming in some state (as the transition would find it), ProcessBusy tick or click */
  function lemming(rng, terrain, states) {
    const { x, y } = pickPos(rng, terrain)
    const si = makeLemming(h, rng, rng.int(100), { state: rng.pick(states), x, y })
    h.emuShared[h.at.ProcessBusy] = rng.chance(0.6) ? 0xff : rng.pick([0, 1])
    h.emuShared[h.at.TransitionCategory] = rng.int(256)
    if (rng.chance(0.5)) W(si + L.flags, rng.pick([0, 0x1000, 0x2000, 0x200, 0x1200]))
    return si
  }

  const cases = [
    ['ActivateJumper', ActivateJumper, [0, 2, 0x1f, 0x1f, 1, 0x40], ['1', '41']],
    ['ActivateHopper', ActivateHopper, [0, 0x86, 0x86, 9, 0x40], ['9', '86', 'refused']],
    ['ActivateState134', ActivateState134, [0, 9, 0x86], ['86']],
    ['ActivatePoleVaulter', ActivatePoleVaulter, [0, 2], ['20']],
    ['ActivateDiver', ActivateDiver, [0, 2], ['23']],
    ['ActivateShimmier', ActivateShimmier, [0, 2, 0x1f, 0x84, 0x84], ['2c', 'refused']],
    ['ActivateState131', ActivateState131, [0, 0x0b, 0x0c], ['83']],
    ['ActivateState132Hang', ActivateState132Hang, [0, 0x2c, 0x40], ['84', '0', '2']],
    ['ActivateState133', ActivateState133, [0, 0x2c], ['85', '84', '0', '2']],
  ]
  for (const [routine, fn, states, outs] of cases) {
    it(`${routine} (SkillActivationTable)`, () => {
      const res = compareRoutine(h, {
        routine,
        stubs: jumpStubs(h),
        cases: 1200,
        js: (w, { si, dx }) => ({ cf: fn(w, si, dx) }),
        outputs: ['cf'],
        setup: ({ rng, terrain }) => {
          const si = lemming(rng, terrain, states)
          if (routine === 'ActivateState131') W(si + L.vx, rng.pick([0, 1, 1, 2, rng.int(0x10000)]))
          return { si, dx: h.cpu.read16(h.machine.sharedSeg, si + L.state) }
        },
        outcome: (ctx, out) => (out.cf ? 'refused' : h.world.rd16(ctx.regs.si + L.state).toString(16)),
      })
      expectOutcomes(res, outs, 5)
      expectCoverage(res)
    })
  }

  it('ActivateState92 / ActivateState110: DI = the launcher object', () => {
    for (const [routine, fn, st] of [['ActivateState92', ActivateState92, '5c'], ['ActivateState110', ActivateState110, '6e']]) {
      const res = compareRoutine(h, {
        routine,
        cases: 300,
        js: (w, { si, dx, di }) => ({ cf: fn(w, si, dx, { di }) }),
        outputs: ['cf'],
        setup: ({ rng, terrain }) => {
          const si = lemming(rng, terrain, [0, 0x40, 0x41])
          return { si, dx: 0, di: rng.int(0x10000) }
        },
      })
      expectOutcomes(res, [st], 250) // (x = -1 counts as removed)
      expectCoverage(res)
    }
  })

  it('StartHopImpulse (0x53FD) / SetHopVelocity (0xB88C)', () => {
    for (const [routine, fn] of [['StartHopImpulse', StartHopImpulse], ['SetHopVelocity', SetHopVelocity]]) {
      const res = compareRoutine(h, {
        routine,
        stubs: jumpStubs(h),
        cases: 300,
        js: (w, { si }) => fn(w, si),
        setup: ({ rng, terrain }) => ({ si: lemming(rng, terrain, [0x86, 0x5c]) }),
      })
      expectCoverage(res)
    }
  })
})
