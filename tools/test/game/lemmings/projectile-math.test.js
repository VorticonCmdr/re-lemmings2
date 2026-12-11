// Family "projectile": aim/direction math vs. the original (ISqrt32, WordVectorLength, AsinLookup,
// ShiftLeftDxAx, SplitSignAbs, VectorToDirection32, DirectionOffset, DirectionBetweenPoints,
// TraceLineToPMaskHit).
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, pickPos } from './harness/index.js'
import {
  PCODE, ISqrt32, WordVectorLength, AsinLookup, ShiftLeftDxAx, SplitSignAbs, VectorToDirection32, DirectionOffset,
  DirectionBetweenPoints, TraceLineToPMaskHit,
} from '../../../src/game/lemmings/projectile/math.js'

const small = (rng) => rng.pick([0, 1, 7, 8, 9, 15, 16, 63, 64, 65, rng.int(0x80), rng.int(0x400)])
const sword = (rng) => (rng.chance(0.5) ? small(rng) : rng.chance(0.5) ? (-small(rng)) & 0xffff : rng.word())

describe('projectile math', () => {
  const h = setup()
  const fast = { sceneEvery: 2000 }

  it('ISqrt32 (0x9C36)', () => {
    const res = compareRoutine(h, {
      routine: 'ISqrt32', cases: 3000, ...fast,
      setup: ({ rng }) => {
        let v
        const k = rng.int(5)
        if (k === 0) v = rng.u32()
        else if (k === 1) v = rng.u32() >>> rng.int(32)
        else if (k === 2) { const r = rng.int(0x10000); v = (r * r + rng.pick([-1, 0, 1, r, 2 * r])) >>> 0 }
        else if (k === 3) v = ((rng.pick([0x4000, 0x1000, 0x400, 0x100, 0x40, 0x10, 4, 1, 0x3fff, 0x5000, 0xffff]) << 16) | rng.int(0x10000)) >>> 0
        else v = rng.pick([0, 1, 2, 3, 0xffffffff, 0x40000000, 0x3fffffff])
        return { dx: v >>> 16, ax: v & 0xffff }
      },
      js: (w, r) => ISqrt32(w, ((r.dx << 16) | r.ax) >>> 0),
      outputs: ['ax', 'bx', 'cx', 'dx', 'bp', 'di'],
      outcome: () => 'done',
    })
    expectCoverage(res)
  })

  it('WordVectorLength (0x9F68)', () => {
    const res = compareRoutine(h, {
      routine: 'WordVectorLength', cases: 2000, ...fast,
      setup: ({ rng }) => ({ ax: rng.chance(0.2) ? 0 : sword(rng), bx: rng.chance(0.2) ? 0 : sword(rng), cx: rng.word(), dx: rng.word(), bp: rng.word(), si: rng.word(), di: rng.word() }),
      js: (w, r) => ({ ...r, ...WordVectorLength(w, r.ax, r.bx) }),
      outputs: ['cf', 'cx', 'ax', 'bx', 'dx', 'bp', 'si', 'di'],
      outcome: (ctx, out) => `cf${out.cf}`,
    })
    expectOutcomes(res, ['cf0', 'cf1'], 20)
    expectCoverage(res)
  })

  it('AsinLookup (0x9F5F), SplitSignAbs (0xAE10), ShiftLeftDxAx (0xAE02)', () => {
    compareRoutine(h, {
      routine: 'AsinLookup', cases: 300, ...fast,
      setup: ({ rng }) => ({ ax: rng.int(257) }),
      js: (w, r) => AsinLookup(w, r.ax),
      outputs: ['ax', 'bx'],
      outcome: () => 'done',
    })
    const s = compareRoutine(h, {
      routine: 'SplitSignAbs', cases: 500, ...fast,
      setup: ({ rng }) => ({ ax: sword(rng), bx: sword(rng) }),
      js: (w, r) => ({ ...r, ...SplitSignAbs(w, r.ax, r.bx) }),
      outputs: ['si', 'bp', 'cx', 'dx', 'ax', 'bx'],
      outcome: () => 'done',
    })
    expectCoverage(s)
    const sh = compareRoutine(h, {
      routine: 'ShiftLeftDxAx', cases: 300, ...fast,
      setup: ({ rng }) => ({ dx: rng.word(), ax: rng.word(), cx: rng.chance(0.02) ? 0 : rng.range(1, 40) }),
      js: (w, r) => ShiftLeftDxAx(w, r.dx, r.ax, r.cx),
      outputs: ['dx', 'ax', 'cx'],
      outcome: () => 'done',
    })
    expectCoverage(sh)
  })

  it('VectorToDirection32 (0xAE2B): all quadrants and clamps', () => {
    const res = compareRoutine(h, {
      routine: 'VectorToDirection32', cases: 3000, ...fast,
      setup: ({ rng }) => ({ ax: sword(rng), bx: sword(rng), si: PCODE.DirGrid9x9 }),
      js: (w, r) => ({ ...r, ...VectorToDirection32(w, r.ax, r.bx, r.si) }),
      outputs: ['ax', 'bx', 'cx', 'dx', 'si'],
      outcome: (ctx, out) => `q${out.dx}`,
    })
    expectOutcomes(res, ['q0', 'q8', 'q16', 'q24'], 50)
    expectCoverage(res)
  })

  it('DirectionOffset (0xAEB6) and DirectionBetweenPoints (0xA7A1)', () => {
    const tables = [PCODE.DirVectorsA, PCODE.DirVectorsB, PCODE.DirVectorsC, PCODE.DirVectorsD]
    const res = compareRoutine(h, {
      routine: 'DirectionOffset', cases: 1500, ...fast,
      setup: ({ rng }) => ({ ax: rng.chance(0.9) ? rng.int(32) : rng.word(), si: rng.pick(tables), cx: rng.word(), dx: rng.word() }),
      js: (w, r) => ({ ...r, ...DirectionOffset(w, r.ax, r.si, r.cx, r.dx) }),
      outputs: ['ax', 'bp', 'bx', 'cx', 'dx', 'si'],
      outcome: (ctx) => `o${Math.min(4, Math.max(-1, (ctx.regs.ax << 16 >> 16) >> 3))}`,
    })
    expectOutcomes(res, ['o0', 'o1', 'o2', 'o3', 'o4', 'o-1'], 10)
    expectCoverage(res)
    const d = compareRoutine(h, {
      routine: 'DirectionBetweenPoints', cases: 800, ...fast,
      setup: ({ rng }) => ({ ax: rng.word(), bx: rng.word(), cx: rng.word(), dx: rng.word(), si: rng.word() }),
      js: (w, r) => ({ ...r, ...DirectionBetweenPoints(w, r.ax, r.bx, r.cx, r.dx) }),
      outputs: ['ax', 'bx', 'cx', 'dx', 'si'],
      outcome: () => 'done',
    })
    expectCoverage(d)
  })

  it('TraceLineToPMaskHit (0x3A25): reaches the target or stops at terrain', () => {
    const res = compareRoutine(h, {
      routine: 'TraceLineToPMaskHit', cases: 2000,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        const d = rng.pick([0, 1, 5, 30, 150])
        return { cx: x, dx: y, ax: (x + rng.range(-d, d)) & 0xffff, bx: (y + rng.range(-d, d)) & 0xffff }
      },
      js: (w, r) => TraceLineToPMaskHit(w, r.cx, r.dx, r.ax, r.bx),
      outputs: ['zf', 'cx', 'dx', 'ax', 'bx', 'bp', 'di'],
      outcome: (ctx, out) => `zf${out.zf}`,
    })
    expectOutcomes(res, ['zf0', 'zf1'], 100)
    expectCoverage(res)
  })
})
