// Hubs: the ObjSlots runtime (projectile flight, ropes) and CheckProjectilesVsBalloons.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, pickPos, makeLemming, codeOffset } from './harness/index.js'
import { fixRopes, flyingSlot } from './harness/hubs-gen.js'
import * as O from '../../../src/game/lemmings/hubs/objslots.js'


describe('hubs: object slots', () => {
  const h = setup()
  const w16 = (off, v) => h.cpu.write16(h.machine.sharedSeg, off, v & 0xffff)
  const r16 = (off) => h.cpu.read16(h.machine.sharedSeg, off)
  const at = h.at
  const slotState = (di) => r16(di + 0x1a)
  const P = (n) => codeOffset('PROCESS', n)

  /** a line from a lemming-ish position to a nearby point (or anywhere) */
  const linePoints = ({ rng, terrain }) => {
    const a = pickPos(rng, terrain)
    const r = rng.pick([1, 3, 8, 20, 60])
    const b = rng.chance(0.9) ? { x: (a.x + rng.range(-r, r)) & 0xffff, y: (a.y + rng.range(-r, r)) & 0xffff } : pickPos(rng, terrain)
    if (rng.chance(0.03)) { b.x = a.x; b.y = a.y }
    return { cx: a.x, dx: a.y, ax: b.x, bx: b.y }
  }

  it('TraceTerrainLine_AEEA (0xAEEA, far)', () => {
    const res = compareRoutine(h, {
      routine: 'TraceTerrainLine_AEEA',
      far: true,
      cases: 2500,
      setup: (ctx) => linePoints(ctx),
      js: (w, regs) => O.TraceTerrainLine_AEEA(w, regs),
      outputs: ['cf', 'zf', 'cx', 'dx', 'ax', 'bx'],
      outcome: () => `cf${h.cpu.cf}zf${h.cpu.zf}`,
    })
    expectOutcomes(res, ['cf1zf1', 'cf0zf0'], 20)
    expectCoverage(res)
  })

  it('TraceThickLineToPMaskHit (0xB08D)', () => {
    const res = compareRoutine(h, {
      routine: 'TraceThickLineToPMaskHit',
      cases: 2500,
      setup: (ctx) => ({ ...linePoints(ctx), si: ctx.rng.pick([0, 1, 2, 2, 3, ctx.rng.word()]) }),
      js: (w, regs) => O.TraceThickLineToPMaskHit(w, regs),
      outputs: ['cf', 'cx', 'dx', 'ax', 'bx'],
      outcome: () => `cf${h.cpu.cf}`,
    })
    expectOutcomes(res, ['cf0', 'cf1'], 20)
    expectCoverage(res)
  })

  it('InitBallistic (0xACCD)', () => {
    const res = compareRoutine(h, {
      routine: 'InitBallistic',
      cases: 800,
      setup: ({ rng }) => {
        w16(at.ObjMotionParams, rng.pick([9, 0x13, rng.word()]))
        return { di: at.ObjSlots + rng.int(10) * 0x20, ax: rng.word(), bx: rng.word(), cx: rng.word(), dx: rng.range(-8, 8) & 0xffff }
      },
      js: (w, regs) => O.InitBallistic(w, regs),
      outputs: ['ax', 'bx', 'cx', 'dx'],
      outcome: () => 'done',
    })
    expectCoverage(res)
  })

  it('BallisticStep (0xAD0F) and BallisticStepAndAim (0xAC15)', () => {
    for (const [routine, fn] of [['BallisticStep', O.BallisticStep], ['BallisticStepAndAim', O.BallisticStepAndAim]]) {
      const res = compareRoutine(h, {
        routine,
        cases: 1500,
        setup: ({ rng, terrain }) => {
          const di = flyingSlot(h, rng, terrain, rng.int(10))
          w16(at.ObjMotionParams, rng.pick([9, 0x13, 0, 1]))
          if (rng.chance(0.2)) { // near / past the map edges
            const M = at.MAP
            const ex = rng.pick([r16(M + 0x18) + 0x158, r16(M + 0x14) - 8, rng.int(0x10000)])
            const ey = rng.pick([r16(M + 0x1a) + 0xb8, r16(M + 0x16) - 8, rng.int(0x10000)])
            if (rng.chance(0.5)) w16(di + 4, (ex * 8 + rng.range(-16, 16)) & 0xffff)
            else w16(di + 6, (ey * 8 + rng.range(-16, 16)) & 0xffff)
          }
          return { di }
        },
        js: (w, regs) => fn(w, regs),
        outcome: (ctx) => `st${slotState(ctx.regs.di)}p${r16(ctx.regs.di + 0x1c)}`,
      })
      expectOutcomes(res, ['st0p0', 'st4p4', 'st4p5'], 5)
      expectCoverage(res)
    }
  })

  it('CheckLineProjectileReachedTarget (0xAB70)', () => {
    const res = compareRoutine(h, {
      routine: 'CheckLineProjectileReachedTarget',
      cases: 1000,
      setup: ({ rng, terrain }) => {
        const di = flyingSlot(h, rng, terrain, rng.int(10), { state: rng.pick([2, 3]) })
        w16(di + 4, (r16(di) + rng.range(-2, 2)) & 0xffff)
        w16(di + 6, (r16(di + 2) + rng.range(-2, 2)) & 0xffff)
        w16(di + 0x0c, rng.pick([1, 0xffff, 0])); w16(di + 0x0e, rng.pick([1, 0xffff, 0]))
        return { di }
      },
      js: (w, regs) => O.CheckLineProjectileReachedTarget(w, regs),
      outcome: (ctx) => `st${slotState(ctx.regs.di)}`,
    })
    expectOutcomes(res, ['st4', 'st2', 'st3'], 20)
    expectCoverage(res)
  })

  it('TraceProjectileTip (0xABC0)', () => {
    const res = compareRoutine(h, {
      routine: 'TraceProjectileTip',
      cases: 1500,
      setup: ({ rng, terrain }) => ({ di: flyingSlot(h, rng, terrain, rng.int(10), { state: 4 }) }),
      js: (w, regs) => O.TraceProjectileTip(w, regs),
      outputs: ['cf'],
      outcome: () => `cf${h.cpu.cf}`,
    })
    expectOutcomes(res, ['cf0', 'cf1'], 20)
    expectCoverage(res)
  })

  // the per-type updaters: one slot of the type, run through ProcessObjSlots' own call (abort path)
  for (const [type, name] of [[1, 'UpdateArrow'], [2, 'UpdateThrownObject'], [3, 'UpdateSpear'], [4, 'UpdateShell'], [6, 'UpdateRopeHead']]) {
    it(`${name} via ProcessObjSlots (type ${type})`, () => {
      const res = compareRoutine(h, {
        routine: 'ProcessObjSlots',
        cases: 1200,
        setup: ({ rng, terrain }) => {
          fixRopes(h)
          for (let k = 0; k < 10; k++) w16(at.ObjSlots + k * 0x20 + 0x1a, 0)
          for (let k = 0; k < 2; k++) w16(at.RopeSlots + k * 0x10e, 0)
          const di = flyingSlot(h, rng, terrain, rng.int(10), { type, state: rng.pick([2, 3, 4, 4, 1]) })
          return { di }
        },
        js: (w) => O.ProcessObjSlots(w),
        outcome: (ctx) => `st${slotState(ctx.regs.di)}`,
      })
      expectOutcomes(res, ['st0', type === 2 ? 'st3' : 'st4'], 5)
      expectCoverage({ ...res, routine: P(name) })
    })
  }

  it('ProcessObjSlots (0xA8DB) over random slots and ropes', () => {
    const res = compareRoutine(h, {
      routine: 'ProcessObjSlots',
      cases: 800,
      setup: ({ rng, terrain }) => {
        fixRopes(h)
        for (let k = 0; k < 10; k++) if (rng.chance(0.5)) flyingSlot(h, rng, terrain, k)
        return {}
      },
      js: (w) => O.ProcessObjSlots(w),
      outcome: () => 'done',
    })
    expectCoverage(res, { also: [P('ObjSlotNoOp')] })
  })

  it('ProcessRopes (0xB49D) / DrawRopes / RasterizeLine / BuildRopeChainCode / StepDirectionCode', () => {
    const res = compareRoutine(h, {
      routine: 'ProcessRopes',
      cases: 2000,
      setup: ({ rng }) => {
        fixRopes(h)
        for (let k = 0; k < 2; k++) {
          const o = at.RopeSlots + k * 0x10e
          const head = r16(o + 0x0c)
          w16(head + 0x1c, rng.pick([0, 5, 2, 4, 4]))
          w16(head + 0x1a, rng.pick([0, 0, 4, 2]))
          // the head moved a little from the last position (sometimes not at all)
          const lx = r16(o + 2)
          const ly = r16(o + 4)
          w16(head, (lx + rng.pick([0, rng.range(-6, 6), rng.range(-40, 40)])) & 0xffff)
          w16(head + 2, (ly + rng.pick([0, rng.range(-6, 6), rng.range(-40, 40)])) & 0xffff)
          if (rng.chance(0.1)) w16(o + 2, rng.pick([0, 1, 2]))
          if (rng.chance(0.5)) w16(o + 8, 64)
          w16(o, rng.pick([0, 1, 2, 2]))
        }
        return {}
      },
      js: (w) => O.ProcessRopes(w),
      outcome: () => 'done',
    })
    expectCoverage(res, { also: [P('DrawRopes'), P('RasterizeLine'), P('BuildRopeChainCode'), P('StepDirectionCode')] })
  })

  it('StepDirectionCode (0xB66C) on its own', () => {
    const res = compareRoutine(h, {
      routine: 'StepDirectionCode',
      cases: 1000,
      sceneEvery: 1000,
      setup: ({ rng }) => {
        const ax = rng.word()
        const bx = rng.word()
        return { ax, bx, cx: rng.chance(0.8) ? (ax + rng.range(-1, 1)) & 0xffff : rng.word(), dx: rng.chance(0.8) ? (bx + rng.range(-1, 1)) & 0xffff : rng.word() }
      },
      js: (w, regs) => O.StepDirectionCode(w, regs),
      outputs: ['ax'],
      outcome: () => `al${h.cpu.al}`,
    })
    expectOutcomes(res, ['al0', 'al1', 'al2', 'al3', 'al4', 'al5', 'al6', 'al7'], 10)
    expectCoverage(res)
  })

  it('CheckProjectilesVsBalloons (0xB69A) / ProjectileHitsBalloon', () => {
    const res = compareRoutine(h, {
      routine: 'CheckProjectilesVsBalloons',
      cases: 800,
      setup: ({ rng, terrain }) => {
        const n = rng.range(0, 12)
        w16(at.TotalReleased, n)
        const balloons = []
        for (let i = 0; i < n; i++) {
          const { x, y } = pickPos(rng, terrain)
          const si = makeLemming(h, rng, i, { state: rng.pick([4, 4, 0, 0x40]), x, y })
          if (rng.chance(0.1)) w16(si, 0xffff)
          balloons.push(si)
        }
        for (let k = 0; k < 10; k++) {
          const di = at.ObjSlots + k * 0x20
          w16(di + 0x1a, rng.pick([0, 1, 4]))
          w16(di + 0x1e, rng.range(0, 6))
          if (balloons.length && rng.chance(0.7)) { // tip around a balloon's box
            const si = rng.pick(balloons)
            w16(di + 0x10, (r16(si) + rng.range(-8, 8)) & 0xffff)
            w16(di + 0x12, (r16(si + 2) + rng.range(-0x20, -0x08)) & 0xffff)
          }
        }
        return {}
      },
      js: (w) => O.CheckProjectilesVsBalloons(w),
      outcome: () => 'done',
    })
    expectCoverage(res, { also: [P('ProjectileHitsBalloon'), P('BalloonCheckNone')] })
  })
})
