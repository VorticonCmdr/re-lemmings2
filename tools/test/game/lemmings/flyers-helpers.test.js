// Family "flyers": differential tests of the fan math, the PMASK movement helpers and the eight
// FanDrift* routines, original machine code vs. JS transcription.
import { describe, it, expect } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, pickPos, randomLemming, SHARED_SEG } from './harness/index.js'
import { placeFan, randomVelocity, FAN_Y_OFFSET } from './harness/flyers-fan.js'
import { L } from '../../../src/game/lemmings/record.js'
import { ScaleBySinCos, AsinOfByteRatio, ByteVectorLength, DivideError } from '../../../src/game/lemmings/states/flyers/math.js'
import * as fan from '../../../src/game/lemmings/states/flyers/fandrift.js'
import {
  ScanPMaskOffsetList, MoveToPointStopAtPMask, BounceOffPMaskEdge, TraceToProbePoint, CountClearRowsDown,
  TraceLineToPMaskHitLocal, CheckLevelCollisionAlongDeltaTableLocal,
} from '../../../src/game/lemmings/states/flyers/pmask.js'

const hex = (v) => v.toString(16)

describe('flyers helpers', () => {
  const h = setup()
  const w16 = (off, v) => h.cpu.write16(SHARED_SEG, off, v & 0xffff)
  /** a position near the terrain and a nearby point (within `r`) */
  const near = (rng, terrain, r) => {
    const { x, y } = pickPos(rng, terrain)
    return { x, y, tx: (x + rng.range(-r, r)) & 0xffff, ty: (y + rng.range(-r, r)) & 0xffff }
  }

  it('ScaleBySinCos (0x9BC8)', () => {
    const res = compareRoutine(h, {
      routine: 'ScaleBySinCos',
      cases: 1500,
      setup: ({ rng }) => ({ ax: rng.chance(0.8) ? rng.int(91) : rng.int(360), bp: rng.pick([0, 1, rng.int(0x100), rng.int(0x10000), 0xffff]) }),
      js: (w, r) => ScaleBySinCos(w, r.ax, r.bp),
      outputs: ['ax', 'bx', 'cx', 'dx'],
      outcome: () => 'done',
    })
    expectCoverage(res)
  })

  it('AsinOfByteRatio (0x9E89)', () => {
    const res = compareRoutine(h, {
      routine: 'AsinOfByteRatio',
      cases: 1500,
      // quotient AL*256/CL kept within the table + the code after it (AL <= CL, as in every caller:
      // |dy| / (|d|+1)); larger quotients read past the PROCESS code blob in the emulator
      setup: ({ rng }) => {
        const cl = rng.chance(0.1) ? 0 : rng.range(1, 255)
        const al = rng.chance(0.1) ? cl : rng.int(cl + 1)
        return { ax: (rng.int(0x100) << 8) | al, cx: (rng.int(0x100) << 8) | cl, bx: rng.int(0x10000) }
      },
      js: (w, r) => { const o = AsinOfByteRatio(w, r.ax & 0xff, r.cx & 0xff); return { ...o, bx: o.bx ?? r.bx } },
      outputs: ['cf', 'ax', 'bx', 'cx', 'dx'],
      outcome: (ctx, out) => `cf${out.cf}`,
    })
    expectOutcomes(res, ['cf0', 'cf1'], 20)
    expectCoverage(res)
  })

  it('ByteVectorLength (0x9EA3)', () => {
    const res = compareRoutine(h, {
      routine: 'ByteVectorLength',
      cases: 1500,
      setup: ({ rng }) => ({ ax: rng.chance(0.1) ? rng.pick([0, 0x8080, 0x7f81, 0x0080]) : rng.int(0x10000) }),
      js: (w, r) => ByteVectorLength(w, r.ax & 0xff, r.ax >> 8),
      outputs: ['ax', 'bx', 'cx', 'dx', 'bp'],
      outcome: () => 'done',
    })
    expectCoverage(res)
  })

  it('CountClearRowsDown (0x5B61)', () => {
    const res = compareRoutine(h, {
      routine: 'CountClearRowsDown',
      cases: 1500,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        return { cx: x, dx: y, bx: rng.pick([8, 0x0c, rng.range(1, 40)]) }
      },
      js: (w, r) => CountClearRowsDown(w, r.cx, r.dx, r.bx),
      outputs: ['bx', 'zf', 'di'],
      preserve: ['cx', 'dx'],
      outcome: (ctx, out) => `zf${out.zf}`,
    })
    expectOutcomes(res, ['zf0', 'zf1'], 50)
    expectCoverage(res)
  })

  it('ScanPMaskOffsetList (0x3877) on the balloon outline', () => {
    const res = compareRoutine(h, {
      routine: 'ScanPMaskOffsetList',
      cases: 2000,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        // bounds around the point so every skip test fires sometimes
        if (rng.chance(0.5)) {
          w16(h.at.ClipBounds, x + rng.range(-10, 10)) // right
          w16(h.at.ClipBounds + 2, x + rng.range(-10, 10)) // left
          w16(h.at.PROCESS + 0x30, y + rng.range(-35, 5))
          w16(h.at.MAP + 6, y + rng.range(-35, 5))
        } else {
          w16(h.at.ClipBounds, rng.pick([0x7fff, x + 0x40]))
          w16(h.at.ClipBounds + 2, rng.pick([0x8000, x - 0x40]))
          w16(h.at.PROCESS + 0x30, rng.pick([0x8000, 0, y - 0x40]))
          w16(h.at.MAP + 6, rng.pick([0x7fff, y + 0x40]))
        }
        return { bx: 0x529b, cx: x, dx: rng.chance(0.1) ? rng.range(0, 0x30) : y }
      },
      js: (w, r) => ScanPMaskOffsetList(w, r.bx, r.cx, r.dx),
      outputs: ['zf'],
      preserve: ['cx', 'dx'],
      outcome: (ctx, out) => `zf${out.zf}`,
    })
    expectOutcomes(res, ['zf0', 'zf1'], 50)
    expectCoverage(res)
  })

  it('MoveToPointStopAtPMask (0x38B2)', () => {
    const res = compareRoutine(h, {
      routine: 'MoveToPointStopAtPMask',
      cases: 2000,
      setup: ({ rng, terrain }) => {
        const p = near(rng, terrain, 20)
        const si = randomLemming(h, rng, rng.int(100), { x: p.x, y: p.y, state: 4 })
        return { si, cx: p.x, dx: p.y, bx: rng.chance(0.1) ? p.x : p.tx, bp: rng.chance(0.1) ? p.y : p.ty }
      },
      js: (w, r) => MoveToPointStopAtPMask(w, r.si, r.cx, r.dx, r.bx, r.bp),
      outputs: ['cx', 'dx'],
      preserve: ['si'],
      outcome: (ctx, out) => (out.cx === ctx.regs.bx && out.dx === ctx.regs.bp ? 'reached' : 'stopped'),
    })
    expectOutcomes(res, ['reached', 'stopped'], 50)
    expectCoverage(res)
  })

  it('BounceOffPMaskEdge (0x3949)', () => {
    const res = compareRoutine(h, {
      routine: 'BounceOffPMaskEdge',
      cases: 2000,
      setup: ({ rng, terrain }) => {
        const p = near(rng, terrain, 20)
        const si = randomLemming(h, rng, rng.int(100), { x: p.x, y: p.y, state: 0x2b })
        w16(h.at.ProbePointXY, rng.chance(0.1) ? p.x : p.tx)
        w16(h.at.ProbePointXY + 2, rng.chance(0.1) ? p.y : p.ty)
        return { si, cx: p.x, dx: p.y }
      },
      js: (w, r) => BounceOffPMaskEdge(w, r.si, r.cx, r.dx),
      outputs: ['cx', 'dx'],
      outcome: (ctx, out) => (out.cx === h.world.rd16(h.at.ProbePointXY) && out.dx === h.world.rd16(h.at.ProbePointXY + 2) ? 'reached' : 'bounced'),
    })
    expectOutcomes(res, ['reached', 'bounced'], 50)
    expectCoverage(res)
  })

  it('TraceToProbePoint (0x3A79): reached, feet hit, head hit', () => {
    const res = compareRoutine(h, {
      routine: 'TraceToProbePoint',
      cases: 2500,
      setup: ({ rng, terrain }) => {
        const p = near(rng, terrain, 16)
        w16(h.at.ProbePointXY, rng.chance(0.1) ? p.x : p.tx)
        w16(h.at.ProbePointXY + 2, rng.chance(0.1) ? p.y : p.ty)
        return { cx: p.x, dx: p.y, ax: rng.pick([7, 8, 0x0a, rng.int(20)]) }
      },
      js: (w, r) => TraceToProbePoint(w, r.cx, r.dx, r.ax),
      outputs: ['ax', 'zf', 'cx', 'dx', 'bx', 'bp'],
      outcome: (ctx, out) => hex(out.ax),
    })
    expectOutcomes(res, ['0', '1', 'ffff'], 50)
    expectCoverage(res)
  })

  // stand-ins for routines owned by other families (used until they are registered)
  it('TraceLineToPMaskHit stand-in (0x3A25, owner projectile)', () => {
    const res = compareRoutine(h, {
      routine: 'TraceLineToPMaskHit',
      cases: 1500,
      setup: ({ rng, terrain }) => {
        const p = near(rng, terrain, 16)
        return { cx: p.x, dx: p.y, ax: rng.chance(0.1) ? p.x : p.tx, bx: rng.chance(0.1) ? p.y : p.ty }
      },
      js: (w, r) => TraceLineToPMaskHitLocal(w, r),
      outputs: ['zf', 'cx', 'dx'],
      outcome: (ctx, out) => `zf${out.zf}`,
    })
    expectOutcomes(res, ['zf0', 'zf1'], 50)
    expectCoverage(res)
  })

  it('CheckLevelCollisionAlongDeltaTable stand-in (0x3835, owner terrain) with the TWISTER table', () => {
    const res = compareRoutine(h, {
      routine: 'CheckLevelCollisionAlongDeltaTable',
      cases: 1500,
      setup: ({ rng, scene }) => {
        const si = randomLemming(h, rng, rng.int(100), { x: rng.int(scene.level.width), y: rng.int(scene.level.height), state: 0x2e })
        return { si, di: 0x6fc3, ax: rng.pick([1, 2, 4]) }
      },
      js: (w, r) => CheckLevelCollisionAlongDeltaTableLocal(w, r),
      outputs: ['cf', 'bx'],
      outcome: (ctx, out) => `cf${out.cf}`,
    })
    expectOutcomes(res, ['cf0', 'cf1'], 50)
    expectCoverage(res)
  })

  // ---- FanDrift*: every path of the shared body, with the lemming's velocity random
  const caseOf = { FanDriftIcarusWings: { outputs: ['bx', 'dx'], icarus: true }, FanDriftMagicCarpet: { outputs: ['ax', 'bx', 'dx'] } }
  const deadCode = {
    // the AsinOfByteRatio CF exit is unreachable (denominator = sqrt+1 >= 1); fragments in Parachuter never reached
    FanDriftParachuter: [0xa46e, 0xa46f, 0xa470, 0xa4a4, 0xa4a6, 0xa4a8],
  }
  for (const name of Object.keys(FAN_Y_OFFSET)) {
    it(`${name}: out of range, guard refused, force`, () => {
      const res = compareRoutine(h, {
        routine: name,
        cases: 1500,
        setup: (ctx) => {
          const { rng, terrain } = ctx
          const { x, y } = pickPos(rng, terrain)
          const si = makeLemming(h, rng, rng.int(100), { state: rng.pick([4, 0x0e, 0x26, 0x28, 0x2b, 0x2e, 0x31, 0x32]), x, y })
          randomVelocity(h, rng, si)
          if (rng.chance(0.3)) w16(si + L.scratch28, rng.pick([0, 1, 8, 0x8000, rng.int(0x10000)]))
          if (rng.chance(0.2)) w16(si + L.dir, rng.pick([1, 0xffff, rng.int(0x10000)]))
          w16(h.at.FanVector + 2, rng.pick([0xff6a, 0xfed4, 0x200, rng.int(0x10000)]))
          ctx.kind = placeFan(h, rng, x, y, FAN_Y_OFFSET[name], { icarus: !!caseOf[name]?.icarus })
          return { si, ax: x, bx: y }
        },
        js: (w, r) => fan[name](w, r.si, r.ax, r.bx),
        outputs: caseOf[name]?.outputs ?? ['bx', 'dx'],
        preserve: ['si'],
        outcome: (ctx) => ctx.kind,
      })
      expectOutcomes(res, ['out', 'zero', 'force'], 50)
      expectCoverage(res, { allowMissed: deadCode[name] ?? [] })
    })
  }

  it('FanDrift* DIV overflow (FanPower high >= |d|^2+1, signed-negative high word): both sides fault', () => {
    let faults = 0
    for (const name of Object.keys(FAN_Y_OFFSET)) {
      const { rng } = { rng: { int: (n) => 3 % n } }
      const si = h.lemmingSi(5)
      w16(si + L.x, 100)
      w16(si + L.y, 100)
      w16(h.at.CURSOR + 4, 100 + rng.int(5))
      w16(h.at.CURSOR + 6, 100 - FAN_Y_OFFSET[name])
      w16(h.at.FanPower, 1)
      w16(h.at.FanPower + 2, 0x8000)
      h.sync()
      expect(() => h.callEmu(name, { si, ax: 100, bx: 100 }), name).toThrow()
      expect(() => fan[name](h.world, si, 100, 100), name).toThrow(DivideError)
      faults++
    }
    expect(faults).toBe(8)
  })
})
