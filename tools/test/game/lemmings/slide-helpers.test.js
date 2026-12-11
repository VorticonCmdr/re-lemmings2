// Family "slide": the small helper routines, each against the original on its own (register
// outputs, preserved registers, memory). Table-reading helpers are fed in-range speeds: past
// their tables they read code bytes, which the game never does (see AdvanceRollFrame).
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming } from './harness/index.js'
import { paintCells, groundPos } from './harness/slide-stubs.js'
import { L } from '../../../src/game/lemmings/record.js'
import {
  ClampVelocityTo50h, ClampVelocityTo5, AlignVxWithFacing, GroundHeightAhead, CheckPureLevelCollision,
} from '../../../src/game/lemmings/states/slide/common.js'
import {
  VelocityToFixed16, VelocityFromFixed16, RollerSlopeTest, RollerFrameFromFixedSpeed, RollerFrameFromSpeed, AdvanceRollFrame,
} from '../../../src/game/lemmings/states/slide/roller.js'
import {
  SkierVelocityToFixed16, SkierVelocityFromFixed16, SkierSlopeTest, SkierGroundFrame, SkierAirFrame,
  SkierTrailFromVelocity, SkierTrailNeutral,
} from '../../../src/game/lemmings/states/slide/skier.js'

const W = (h, off, v) => h.cpu.write16(h.machine.sharedSeg, off, v & 0xffff)
const hex = (v) => (v & 0xffff).toString(16)

describe('slide: helpers', () => {
  const h = setup()

  /** a lemming with velocity words from `v()` and random history / lean / frame */
  const lem = (rng, terrain, v) => {
    const { x, y } = groundPos(rng, terrain, 6)
    const si = makeLemming(h, rng, rng.int(100), { state: rng.pick([0x0d, 0x1e]), x, y })
    W(h, si + L.dir, rng.chance(0.9) ? rng.pick([1, 0xffff]) : rng.pick([0, 2, 0x8000]))
    W(h, si + L.vx, v())
    W(h, si + L.vy, rng.chance(0.2) ? 0 : v())
    for (const f of [L.scratch30, L.scratch32, L.scratch34, L.scratch36]) W(h, si + f, rng.pick([0, rng.range(-11, 11), rng.range(-11, 11), rng.int(0x10000)]))
    W(h, si + L.scratch2E, rng.pick([0, 0, 1, 0xffff, rng.range(-6, 6), rng.int(0x10000)]))
    h.emuShared[si + L.frame] = rng.pick([0, 1, 2, 3, 0x0f, 0x10, 0x12, 0x13, rng.int(256)])
    return si
  }
  const anyWord = (rng) => () => rng.pick([rng.range(-0x60, 0x60), rng.int(0x10000), 0x8000, 0x7fff, 0xffff, 0x50, -0x50, 0x51, -0x51, 5, -5, 6, -6, 0x10, -0x10, 0x0f, -0x0f])
  const inRange = (rng) => () => rng.pick([rng.range(-0x50, 0x50), rng.range(-0x8f, 0x8f), 0x8000])

  const simple = [
    ['VelocityToFixed16', VelocityToFixed16, anyWord],
    ['SkierVelocityToFixed16', SkierVelocityToFixed16, anyWord],
    ['VelocityFromFixed16', VelocityFromFixed16, anyWord],
    ['SkierVelocityFromFixed16', SkierVelocityFromFixed16, anyWord],
    ['RollerFrameFromFixedSpeed', RollerFrameFromFixedSpeed, inRange],
    ['RollerFrameFromSpeed', RollerFrameFromSpeed, (rng) => () => rng.pick([rng.range(-8, 8), 0x8000])],
    ['SkierGroundFrame', SkierGroundFrame, anyWord],
    ['SkierAirFrame', SkierAirFrame, anyWord],
    ['SkierTrailFromVelocity', SkierTrailFromVelocity, (rng) => () => rng.range(-0x50, 0x50)],
    ['SkierTrailNeutral', SkierTrailNeutral, anyWord],
  ]
  for (const [name, fn, gen] of simple) {
    it(`${name}: memory effects`, () => {
      const res = compareRoutine(h, {
        routine: name,
        js: (w, { si }) => { fn(w, si) },
        cases: 600,
        sceneEvery: 200,
        setup: ({ rng, terrain }) => ({ si: lem(rng, terrain, gen(rng)) }),
        outcome: (ctx) => hex(h.world.rd8(ctx.regs.si + L.frame) & 3),
      })
      expectCoverage(res)
    })
  }

  for (const [name, fn] of [['ClampVelocityTo50h', ClampVelocityTo50h], ['ClampVelocityTo5', ClampVelocityTo5]]) {
    it(`${name}: clamps, CX/DX outputs`, () => {
      const res = compareRoutine(h, {
        routine: name,
        js: (w, { si }) => fn(w, si),
        cases: 600,
        sceneEvery: 200,
        outputs: ['cx', 'dx'],
        setup: ({ rng, terrain }) => ({ si: lem(rng, terrain, anyWord(rng)) }),
        outcome: () => 'done',
      })
      expectCoverage(res)
    })
  }

  it('AlignVxWithFacing: CX takes the facing sign (only dir == 1 is right)', () => {
    const res = compareRoutine(h, {
      routine: 'AlignVxWithFacing',
      js: (w, { si, cx }) => ({ cx: AlignVxWithFacing(w, si, cx) }),
      cases: 600,
      sceneEvery: 200,
      outputs: ['cx'],
      setup: ({ rng, terrain }) => ({ si: lem(rng, terrain, anyWord(rng)), cx: anyWord(rng)() & 0xffff }),
      outcome: () => 'done',
    })
    expectCoverage(res)
  })

  it('AdvanceRollFrame: frame += SpeedPhaseStepTable[max], wrap at 13h', () => {
    const res = compareRoutine(h, {
      routine: 'AdvanceRollFrame',
      js: (w, { si, bx, ax }) => { AdvanceRollFrame(w, si, bx, ax) },
      cases: 600,
      sceneEvery: 200,
      setup: ({ rng, terrain }) => ({ si: lem(rng, terrain, anyWord(rng)), bx: rng.pick([rng.int(9), 0x8000]), ax: rng.pick([rng.int(9), 0x8000]) }),
      outcome: () => 'done',
    })
    expectCoverage(res)
  })

  for (const [name, fn] of [['RollerSlopeTest', RollerSlopeTest], ['SkierSlopeTest', SkierSlopeTest]]) {
    it(`${name}: ZF/SF result, registers saved`, () => {
      const res = compareRoutine(h, {
        routine: name,
        js: (w, { si, ax, bx }) => { const al = fn(w, si, ax, bx); return { zf: al === 0 ? 1 : 0, sf: al >> 7 } },
        cases: 1500,
        sceneEvery: 300,
        outputs: ['zf', 'sf'],
        preserve: ['ax', 'bx', 'cx', 'dx'],
        setup: ({ rng, terrain }) => ({
          si: lem(rng, terrain, anyWord(rng)),
          ax: rng.pick([0, 1, 2, 3, 4, 5, rng.int(6)]),
          bx: rng.pick([rng.range(-5, 5), rng.range(-5, 5), rng.int(0x10000)]) & 0xffff,
          cx: rng.int(0x10000),
          dx: rng.int(0x10000),
        }),
        outcome: () => `zf${h.cpu.zf}sf${h.cpu.sf}`,
      })
      expectOutcomes(res, ['zf1sf0', 'zf0sf0', 'zf0sf1'], 20)
      expectCoverage(res)
    })
  }

  it('GroundHeightAhead: climb / descend, CX/DX/BP outputs, AX/BX saved', () => {
    const res = compareRoutine(h, {
      routine: 'GroundHeightAhead',
      js: (w, { si, cx, dx }) => GroundHeightAhead(w, si, cx, dx),
      cases: 1500,
      sceneEvery: 300,
      outputs: ['cx', 'dx', 'bp'],
      preserve: ['ax', 'bx'],
      setup: ({ rng, terrain }) => {
        const { x, y } = groundPos(rng, terrain, 14)
        return { si: lem(rng, terrain, anyWord(rng)), cx: x, dx: y, ax: rng.int(0x10000), bx: rng.int(0x10000) }
      },
      outcome: () => (h.cpu.bp & 0x8000 ? 'up' : 'down'),
    })
    expectOutcomes(res, ['up', 'down'], 50)
    expectCoverage(res)
  })

  it('CheckPureLevelCollision: CF on exit cells, CX/DX/DI saved', () => {
    const res = compareRoutine(h, {
      routine: 'CheckPureLevelCollision',
      js: (w, { cx, dx }) => CheckPureLevelCollision(w, cx, dx),
      cases: 1500,
      sceneEvery: 300,
      outputs: ['cf'],
      preserve: ['cx', 'dx', 'di'],
      setup: ({ rng, scene }) => {
        const x = rng.int(scene.level.width)
        const y = rng.int(scene.level.height)
        if (rng.chance(0.3)) paintCells(h, rng, x, y, { sub: rng.pick([0, 0, 1, 2, 5]), from: 0, to: 0, p: 1 })
        return { cx: x, dx: y, di: rng.int(0x10000) }
      },
      outcome: () => `cf${h.cpu.cf}`,
    })
    expectOutcomes(res, ['cf0', 'cf1'], 50)
    expectCoverage(res)
  })
})
