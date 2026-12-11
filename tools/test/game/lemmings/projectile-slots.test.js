// Family "projectile": the launch side of the object/rope slots vs. the original
// (IsSuperLemmingActive, ClaimObjSlot, ClaimRopeSlot, AimLineProjectile, ExtendRopeTarget,
// InitRopeSlot, Launch*, LineProjectileStep, CheckWaterSplash).
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, pickPos, makeLemming } from './harness/index.js'
import { PROJECTILE_HUB_STUBS as STUBS, OS, slotOf, shapeSlots, w16 } from './harness/projectile-stubs.js'
import {
  IsSuperLemmingActive, ClaimObjSlot, ClaimRopeSlot, AimLineProjectile, ExtendRopeTarget, InitRopeSlot, LaunchArrow,
  LaunchThrownObject, LaunchSpear, LaunchShell, LaunchRope, LineProjectileStep, CheckWaterSplash,
} from '../../../src/game/lemmings/projectile/slots.js'

const cf = (ctx, out) => `cf${out.cf}`

/** A start point on the terrain and a target around it (aim distance classes incl. < 10h). */
function aim(rng, terrain) {
  const { x, y } = pickPos(rng, terrain)
  const d = rng.pick([6, 15, 16, 40, 100, 300])
  return { cx: x, dx: y, ax: (x + rng.range(-d, d)) & 0xffff, bx: (y + rng.range(-d, d)) & 0xffff }
}

describe('projectile slots', () => {
  const h = setup()

  it('IsSuperLemmingActive (0xA5D4), ClaimObjSlot (0xA5F5), ClaimRopeSlot (0xA612)', () => {
    const shape = ({ rng }) => {
      shapeSlots(h, rng)
      for (let k = 0; k < 10; k++) w16(h, slotOf(h, k) + OS.objType, rng.pick([1, 2, 3, 4, 5, 6]))
      return { cx: 0x1234, di: 0x5678, si: 0x9abc }
    }
    for (const [routine, fn, outputs] of [
      ['IsSuperLemmingActive', IsSuperLemmingActive, ['cf', 'cx', 'di']],
      ['ClaimObjSlot', ClaimObjSlot, ['cf', 'di', 'cx']],
      ['ClaimRopeSlot', ClaimRopeSlot, ['cf', 'si', 'cx']],
    ]) {
      const res = compareRoutine(h, { routine, cases: 600, sceneEvery: 600, setup: shape, js: (w, r) => ({ ...r, ...fn(w) }), outputs, outcome: cf })
      expectOutcomes(res, ['cf0', 'cf1'], 10)
      expectCoverage(res)
    }
  })

  it('AimLineProjectile (0xA7AE): too close, rescale, x/y-major, tip in terrain', () => {
    const res = compareRoutine(h, {
      routine: 'AimLineProjectile', cases: 3000,
      setup: ({ rng, terrain }) => {
        w16(h, h.at.ObjMotionParams, rng.pick([0x40, 0x40, 9, 0x13, rng.range(1, 0x200)]))
        w16(h, h.at.ObjMotionParams + 2, rng.chance(0.003) ? 0 : rng.pick([6, 6, 3, rng.range(1, 8)]))
        return { di: slotOf(h, rng.int(10)), ...aim(rng, terrain) }
      },
      js: (w, r) => AimLineProjectile(w, r.di, r.cx, r.dx, r.ax, r.bx),
      outputs: ['cf'],
      outcome: (ctx, out) => `cf${out.cf}:${h.world.rd16(ctx.regs.di + OS.state)}`,
    })
    expectOutcomes(res, ['cf1:0', 'cf0:2', 'cf0:3'], 20)
    expectCoverage(res)
  })

  it('ExtendRopeTarget (0xA762) and InitRopeSlot (0xA8A2)', () => {
    const e = compareRoutine(h, {
      routine: 'ExtendRopeTarget', cases: 1500, sceneEvery: 1500,
      setup: ({ rng }) => {
        const cx = rng.int(0x400)
        const dx = rng.int(0x200)
        const d = rng.pick([8, 20, 40, 70, 0x8000])
        return { cx, dx, ax: (cx + rng.range(-d, d)) & 0xffff, bx: (rng.chance(0.5) ? cx : dx) + rng.range(-d, d) & 0xffff, si: 0x1111, bp: 0x2222 }
      },
      js: (w, r) => ({ ...r, ...ExtendRopeTarget(w, r.ax, r.bx, r.cx, r.dx) }),
      outputs: ['ax', 'bx', 'cx', 'dx', 'si', 'bp'],
      outcome: (ctx, out) => (out.ax === ctx.regs.ax && out.bx === ctx.regs.bx ? 'kept' : 'extended'),
    })
    expectOutcomes(e, ['kept', 'extended'], 50)
    expectCoverage(e)
    const i = compareRoutine(h, {
      routine: 'InitRopeSlot', cases: 300, sceneEvery: 300,
      setup: ({ rng }) => {
        w16(h, h.at.ObjMotionParams, rng.range(0x10, 0x40))
        return { si: h.at.RopeSlots + rng.int(2) * 0x10e, di: slotOf(h, rng.int(10)) }
      },
      js: (w, r) => InitRopeSlot(w, r.si, r.di),
      outputs: [],
      outcome: () => 'done',
    })
    expectCoverage(i)
  })

  it('LaunchArrow (0xA62E), LaunchShell (0xA6CE), LaunchThrownObject (0xA65A), LaunchSpear (0xA685)', () => {
    const vel = (rng) => ({ cx: rng.range(-9, 9) & 0xffff, dx: rng.range(-9, 9) & 0xffff })
    const a = compareRoutine(h, {
      routine: 'LaunchArrow', cases: 1500,
      setup: ({ rng, terrain }) => { shapeSlots(h, rng); return aim(rng, terrain) },
      js: (w, r) => LaunchArrow(w, r.cx, r.dx, r.ax, r.bx),
      outputs: ['cf'], outcome: cf,
    })
    expectOutcomes(a, ['cf0', 'cf1'], 50)
    expectCoverage(a)
    const s = compareRoutine(h, {
      routine: 'LaunchShell', cases: 800, stubs: STUBS,
      setup: ({ rng, terrain }) => { shapeSlots(h, rng); const { x, y } = pickPos(rng, terrain); return { ax: x, bx: y, ...vel(rng) } },
      js: (w, r) => LaunchShell(w, r.ax, r.bx, r.cx, r.dx),
      outputs: ['cf'], outcome: cf,
    })
    expectOutcomes(s, ['cf0', 'cf1'], 20)
    expectCoverage(s)
    for (const [routine, fn] of [['LaunchThrownObject', LaunchThrownObject], ['LaunchSpear', LaunchSpear]]) {
      const res = compareRoutine(h, {
        routine, cases: 1000, stubs: STUBS,
        setup: ({ rng, terrain }) => { const { x, y } = pickPos(rng, terrain); return { di: slotOf(h, rng.int(10)), ax: x, bx: y, ...vel(rng) } },
        js: (w, r) => fn(w, r.di, r.ax, r.bx, r.cx, r.dx),
        outputs: ['cf'], outcome: cf,
      })
      expectOutcomes(res, ['cf0', 'cf1'], 50)
      expectCoverage(res)
    }
  })

  it('LaunchRope (0xA712): no slot, no rope record, aim refused, left/right', () => {
    const res = compareRoutine(h, {
      routine: 'LaunchRope', cases: 2000,
      setup: ({ rng, terrain }) => {
        shapeSlots(h, rng)
        w16(h, h.at.ObjMotionParams + 4, rng.int(2))
        const a = aim(rng, terrain)
        const si = makeLemming(h, rng, rng.int(100), { state: 0, x: a.cx, y: a.dx })
        return { si, ...a }
      },
      js: (w, r) => LaunchRope(w, r.si, r.cx, r.dx, r.ax, r.bx),
      outputs: ['cf'], outcome: cf,
    })
    expectOutcomes(res, ['cf0', 'cf1'], 100)
    expectCoverage(res)
  })

  it('LineProjectileStep (0xAC2E): x/y-major steps and the map-bounds rules', () => {
    const res = compareRoutine(h, {
      routine: 'LineProjectileStep', cases: 3000,
      setup: ({ rng, scene }) => {
        const di = slotOf(h, rng.int(10))
        const W = scene.level.width
        const H = scene.level.height
        w16(h, di + OS.x, rng.chance(0.9) ? rng.range(-0x20, W + 0x20) : rng.word())
        w16(h, di + OS.y, rng.chance(0.9) ? rng.range(-0x20, H + 0x20) : rng.word())
        w16(h, di + OS.vx, rng.range(-0x40, 0x40)); w16(h, di + OS.vy, rng.range(-0x40, 0x40))
        w16(h, di + OS.dragCount, rng.pick([1, 0xffff])); w16(h, di + OS.gravCount, rng.pick([1, 0xffff]))
        w16(h, di + OS.stepRate, rng.pick([0, 1, 7, 8, 0xffff, rng.int(16)]))
        w16(h, di + OS.lineErr, rng.int(0x40))
        w16(h, di + OS.state, rng.pick([2, 3, 2, 3, 4]))
        w16(h, di + OS.objType, rng.pick([1, 6, 5, 3]))
        return { di }
      },
      js: (w, r) => LineProjectileStep(w, r.di),
      outputs: ['cx', 'dx', 'ax', 'bx', 'si', 'bp'],
      outcome: (ctx) => {
        const di = ctx.regs.di
        return h.world.rd16(di + OS.objType) === 5 ? 'type5' : `prev${h.world.rd16(di + OS.prevState)}`
      },
    })
    expectOutcomes(res, ['type5', 'prev0', 'prev2', 'prev3', 'prev5'], 20)
    expectCoverage(res)
  })

  it('CheckWaterSplash (0xB419): GetPureCollision classes, splash on water', () => {
    const res = compareRoutine(h, {
      routine: 'CheckWaterSplash', cases: 2000, stubs: STUBS,
      setup: ({ rng, scene }) => ({ cx: rng.int(scene.level.width), dx: rng.int(scene.level.height), di: 0x4321 }),
      js: (w, r) => ({ ...r, ...CheckWaterSplash(w, r.cx, r.dx) }),
      outputs: ['cf', 'ax', 'bx', 'di'],
      outcome: (ctx, out) => `cf${out.cf}:${out.ax}`,
    })
    expectOutcomes(res, ['cf1:1', 'cf0:0', 'cf0:2'], 20)
    expectCoverage(res)
  })
})
