// Family "terrain": state handlers and helper routines vs. the original (PROCESS.RKO).
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, pickPos } from './harness/index.js'
import { CHAIN_IMPULSE_STUB, writers, placeLemming } from './harness/terrain-util.js'
import { L } from '../../../src/game/lemmings/record.js'
import { CheckLevelCollisionAlongDeltaTable } from '../../../src/game/lemmings/states/terrain/collision.js'
import { LemmState07TimedExit, BlastNearbyLemmings, LemmState24ExploderTerrainRemoveGiveUp } from '../../../src/game/lemmings/states/terrain/bomber.js'
import {
  LemmState08ScooperTerrainRemoveStep, LemmState15MultiPhaseAnim, LemmState17DiggerTerrainRemoveAdvance,
  LemmState20MultiPhaseMove, LemmState21MinerShortMoveDispatch, LemmState23, LemmState23_ScanUp, TestLaserBox,
  LemmState28FencerScanAheadMove, LemmState29StomperTerrainRemoveShort, LemmState36,
} from '../../../src/game/lemmings/states/terrain/diggers.js'
import {
  LemmState03QueueFrameDraw, LemmState19BuilderTerrainAddStep, LemmState31MultiPhaseTimer,
  LemmState34FrameCycleMotion, LemmState39PlanterTerrainAddWait,
} from '../../../src/game/lemmings/states/terrain/builders.js'

const stubs = { ApplyChainReleaseImpulse: CHAIN_IMPULSE_STUB }

describe('terrain family', () => {
  const h = setup()
  const { w16, w8 } = writers(h)

  /** one state handler: [routine, js, state, frame chooser, extra setup, expected outcomes, opts] */
  const stateCase = (routine, fn, state, frame, outcomes, { prep, cases = 1500, also = [], min = 3 } = {}) => () => {
    const res = compareRoutine(h, {
      routine,
      js: (w, { si }) => fn(w, si),
      cases,
      stubs,
      setup: (ctx) => {
        const si = placeLemming(h, ctx, typeof state === 'function' ? state(ctx.rng) : state, { frame })
        prep?.(si, ctx)
        return { si }
      },
    })
    expectOutcomes(res, outcomes, min)
    expectCoverage(res, { also })
  }

  it('CheckLevelCollisionAlongDeltaTable (0x3835)', () => {
    const tables = [[0x53d0, 3], [0x5c09, 3], [0x5d70, 3], [0x5e5d, 3], [0x6551, 2], [0x65c7, 2], [0x5adb, 2], [0x5ae3, 2], [0x5b0b, 2]]
    const res = compareRoutine(h, {
      routine: 'CheckLevelCollisionAlongDeltaTable',
      cases: 2000,
      setup: (ctx) => {
        const si = placeLemming(h, ctx, ctx.rng.pick([8, 0x11, 0x14]))
        const [di, ax] = ctx.rng.pick(tables)
        return { si, di, ax }
      },
      js: (w, regs) => CheckLevelCollisionAlongDeltaTable(w, regs),
      outputs: ['cf', 'ax', 'bx', 'cx', 'dx', 'di'],
      outcome: () => `cf${h.cpu.cf}`,
    })
    expectOutcomes(res, ['cf0', 'cf1'], 20)
    expectCoverage(res)
  })

  it('BlastNearbyLemmings (0xC93, far)', () => {
    const res = compareRoutine(h, {
      routine: 'BlastNearbyLemmings',
      far: true,
      cases: 400,
      sceneEvery: 50,
      stubs,
      setup: ({ rng, terrain }) => {
        const { x: px, y: py } = pickPos(rng, terrain)
        const n = rng.pick([0, 1, 5, 30, 100, rng.range(1, 100)])
        for (let i = 0; i < 100; i++) {
          const near = rng.chance(0.7)
          const x = near ? (px + rng.range(-0x34, 0x34)) & 0xffff : rng.int(0x10000)
          const y = near ? (py + rng.range(-0x34, 0x34)) & 0xffff : rng.int(0x10000)
          const si = makeLemming(h, rng, i, { state: rng.pick([0, 0, 7, 0x40, 0x19, 0x14]), x, y, frame: 'init' })
          if (rng.chance(0.05)) w16(si + L.x, 0xffff)
          if (rng.chance(0.03)) w16(si + L.x, px) // exactly above/below: vx 0, vy -5
        }
        w16(h.at.TotalReleased, n)
        return { cx: px, dx: py }
      },
      js: (w, regs) => BlastNearbyLemmings(w, regs),
      outcome: () => {
        let k = 0
        for (let i = 0; i < 100; i++) if (h.world.rd16(h.lemmingSi(i) + L.state) === 0x41) k++
        return k ? 'hit' : 'none'
      },
    })
    expectOutcomes(res, ['hit', 'none'], 10)
    expectCoverage(res)
  })

  it('LemmState03QueueFrameDraw (states 3/47/48, 0x50F9)', stateCase('LemmState03QueueFrameDraw', LemmState03QueueFrameDraw,
    (rng) => rng.pick([3, 0x2f, 0x30]), (rng) => rng.pick([4, 4, 4, 9, 0x0a, rng.int(12), rng.int(256)]),
    ['0', '3', '2f', '30'], {
      cases: 2000,
      prep: (si, { rng }) => {
        const slot = h.at.FillTable + rng.int(4) * 0x1e8
        w16(si + L.vx, slot)
        w16(slot, rng.pick([0, 1]))
        w16(slot + 2, rng.pick([0, 0, 2, 0x4c, 0x4e, rng.int(0x27) * 2]))
        w16(slot + 4, rng.pick([1, 0xffff, rng.int(0x10000)]))
      },
    }))

  it('LemmState07TimedExit (0x52BF) + LemmState07BomberDetonateTail (0x52CC)', stateCase('LemmState07TimedExit', LemmState07TimedExit,
    7, (rng) => rng.pick([9, 9, 8, rng.int(256)]), ['7', '41'], { cases: 600, also: ['LemmState07BomberDetonateTail'],
      prep: (si, { rng }) => w16(h.at.TotalReleased, rng.range(1, 100)) }))

  it('LemmState08ScooperTerrainRemoveStep (0x5305)', stateCase('LemmState08ScooperTerrainRemoveStep', LemmState08ScooperTerrainRemoveStep,
    // frame bytes 14h..FEh index past LemmState08StepDeltas into code bytes, which differ from
    // the raw blob where relocations were applied; not generated
    8, (rng) => rng.pick([rng.int(0x14), 0x10, 0x11, 0x12, 0x13, 0xff]), ['8', '40', '0'], { cases: 3000 }))

  it('LemmState15MultiPhaseAnim (0x5992)', stateCase('LemmState15MultiPhaseAnim', LemmState15MultiPhaseAnim,
    0x0f, (rng) => rng.pick([0x11, rng.int(0x20), rng.int(256)]), ['f', '40', '0'], { cases: 3000 }))

  it('LemmState17DiggerTerrainRemoveAdvance (0x5B97)', stateCase('LemmState17DiggerTerrainRemoveAdvance', LemmState17DiggerTerrainRemoveAdvance,
    0x11, (rng) => rng.pick([0x0f, 7, rng.int(256)]), ['11', '40', '0'], { cases: 3000 }))

  it('LemmState19BuilderTerrainAddStep (0x5C15)', stateCase('LemmState19BuilderTerrainAddStep', LemmState19BuilderTerrainAddStep,
    0x13, (rng) => rng.pick([0x0f, 0x0f, 8, 9, rng.int(256)]), ['13', '0', '7b'], {
      cases: 2500, prep: (si, { rng }) => w16(si + L.vx, rng.pick([1, 2, 3, 4, 0x0c, 0, rng.int(0x10000)])),
    }))

  it('LemmState20MultiPhaseMove (0x5CB1)', stateCase('LemmState20MultiPhaseMove', LemmState20MultiPhaseMove,
    0x14, (rng) => rng.pick([4, rng.int(0x20), rng.int(256)]), ['14', '40', '0'], { cases: 3000 }))

  it('LemmState21MinerShortMoveDispatch (0x5DBC)', stateCase('LemmState21MinerShortMoveDispatch', LemmState21MinerShortMoveDispatch,
    // frame bytes 18h..FEh jump past the 24-entry table in the original (garbage); not generated
    0x15, (rng) => rng.pick([0, 1, 2, 0x0e, 0x17, 0xff, rng.int(0x18)]), ['15', '40', '0'], { cases: 3000 }))

  it('LemmState23 (LASER BLASTER, 0x5EF6) + LemmState23_ScanUp + TestLaserBox', stateCase('LemmState23', LemmState23,
    0x17, (rng) => rng.int(256), ['17', '40', '0'], {
      cases: 2500,
      prep: (si, { rng }) => {
        w16(si + L.vx, rng.pick([0, 0, 0, 1, 0x0f, rng.int(0x10000)]))
        w16(si + L.vy, rng.pick([0xffff, 0, 1, 5, 0x0b, 0x0c, rng.int(0x10)]))
      },
    }))

  it('LemmState23_ScanUp (0x5F76) and TestLaserBox (0x5F9D)', () => {
    const scan = compareRoutine(h, {
      routine: 'LemmState23_ScanUp',
      cases: 1500,
      setup: (ctx) => {
        const si = placeLemming(h, ctx, 0x17)
        if (ctx.rng.chance(0.2)) w16(si + L.y, ctx.rng.int(0x80)) // near the top: y goes negative
        return { si }
      },
      js: (w, regs) => LemmState23_ScanUp(w, regs),
      outputs: ['bx', 'cx', 'dx', 'bp'],
      outcome: () => `bx${h.cpu.bx}`,
    })
    expectOutcomes(scan, ['bx0', 'bx1', 'bx12'], 3)
    expectCoverage(scan)
    const box = compareRoutine(h, {
      routine: 'TestLaserBox',
      cases: 1500,
      setup: ({ rng }) => ({ cx: rng.int(0x10000), dx: rng.int(0x10000) }),
      js: (w, regs) => TestLaserBox(w, regs),
      outputs: ['zf', 'cx', 'dx'],
      outcome: () => `zf${h.cpu.zf}`,
    })
    expectOutcomes(box, ['zf0', 'zf1'], 20)
    expectCoverage(box)
  })

  it('LemmState24ExploderTerrainRemoveGiveUp (0x5FCC)', stateCase('LemmState24ExploderTerrainRemoveGiveUp', LemmState24ExploderTerrainRemoveGiveUp,
    0x18, (rng) => rng.pick([0x0e, 0x0f, 0x44, 0x43, 0x7f, rng.int(0x10), rng.int(256)]), ['18', 'removed'], { cases: 2000 }))

  it('LemmState28FencerScanAheadMove (0x6496)', stateCase('LemmState28FencerScanAheadMove', LemmState28FencerScanAheadMove,
    0x1c, (rng) => rng.pick([3, 6, 7, 0x0a, 0x0b, 0x0e, rng.int(256)]), ['1c', '40', '0'], { cases: 3000 }))

  it('LemmState29StomperTerrainRemoveShort (0x6579)', stateCase('LemmState29StomperTerrainRemoveShort', LemmState29StomperTerrainRemoveShort,
    0x1d, (rng) => rng.pick([6, 6, rng.int(256)]), ['1d', '40', '0'], { cases: 2500 }))

  it('LemmState31MultiPhaseTimer (0x6B41)', stateCase('LemmState31MultiPhaseTimer', LemmState31MultiPhaseTimer,
    0x1f, (rng) => rng.pick([0x1f, 0x0f, 6, 0x16, 0x0a, 0x0b, rng.int(256)]), ['1f', '0', '7b'], {
      cases: 2500, prep: (si, { rng }) => w16(si + L.vx, rng.pick([1, 2, 3, 4, 0x0c, rng.int(0x10000)])),
    }))

  it('LemmState34FrameCycleMotion (0x6C06)', stateCase('LemmState34FrameCycleMotion', LemmState34FrameCycleMotion,
    // frame bytes 7Fh..FEh give a negative signed frame past the 26h cap: garbage jump; not generated
    0x22, (rng) => rng.pick([0x25, 9, 0x1b, rng.int(0x26), rng.int(0x7f), 0xff]), ['22', '0', '7c'], {
      cases: 3000, prep: (si, { rng }) => w16(si + L.vx, rng.pick([1, 2, 3, 4, 0x0b, rng.int(0x10000)])),
    }))

  it('LemmState36 (FLAME THROWER, 0x6DB8)', stateCase('LemmState36', LemmState36,
    0x24, undefined, ['24', '40', '0'], { cases: 1500, prep: (si, { rng }) => w16(si + L.vx, rng.pick([0x0f, rng.int(0x10), rng.int(0x10000)])) }))

  it('LemmState39PlanterTerrainAddWait (0x4C25)', stateCase('LemmState39PlanterTerrainAddWait', LemmState39PlanterTerrainAddWait,
    0x27, (rng) => rng.pick([0x1d, 0x15, 0x16, 0x95, 0x96, rng.int(0x20), rng.int(256)]), ['27', '0'], { cases: 1000 }))

  void w8
})
