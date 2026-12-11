// Family "flyers": differential tests of the fan-driven state handlers (4, 14, 22, 38, 40, 43,
// 46, 49, 50) and their activations, original machine code vs. JS transcription.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, pickPos, randomLemming, SHARED_SEG } from './harness/index.js'
import { placeFan, randomVelocity } from './harness/flyers-fan.js'
import { L } from '../../../src/game/lemmings/record.js'
import * as S from '../../../src/game/lemmings/states/flyers/states.js'
import * as A from '../../../src/game/lemmings/states/flyers/activate.js'

describe('flyers states', () => {
  const h = setup()
  const w16 = (off, v) => h.cpu.write16(SHARED_SEG, off, v & 0xffff)
  const w8 = (off, v) => { h.emuShared[off & 0xffff] = v & 0xff }

  /**
   * One lemming in `state` near the terrain (sometimes at the top edge, for the y < 0 removal),
   * random 8.8 velocity, and a fan around it (yOff = the drift routine's probe offset).
   */
  function flyer(ctx, state, yOff, { frame, icarus, top = 0.05 } = {}) {
    const { rng, terrain } = ctx
    let { x, y } = pickPos(rng, terrain)
    if (rng.chance(top)) y = rng.range(0, 2)
    const si = makeLemming(h, rng, rng.int(100), { state, x, y, frame })
    if (rng.chance(0.7)) randomVelocity(h, rng, si)
    if (rng.chance(0.1)) w16(si + L.dir, rng.int(0x10000))
    placeFan(h, rng, x, y, yOff, { icarus })
    return si
  }
  const run = (routine, cases, setupCase, outcomes, cov = {}) => {
    const res = compareRoutine(h, { routine, js: (w, { si }) => S[routine](w, si), cases, setup: (ctx) => ({ si: setupCase(ctx) }) })
    expectOutcomes(res, outcomes, 10)
    expectCoverage(res, cov)
  }

  it('LemmState04EnterAngleMove (state 4 BALLOONER, 0x51CA): drift, pop, popped, removed', () => {
    run('LemmState04EnterAngleMove', 2000, (ctx) => {
      const si = flyer(ctx, 4, 0x14, { frame: ctx.rng.pick([0, 5, 6, 7, 8, 9, 0x0f, 0x10, 0x10, 0x7f, ctx.rng.int(0x11)]) })
      if (ctx.rng.chance(0.08)) w16(si + L.scratch28, 0xc001)
      return si
    }, ['4', '40', 'removed'])
  })

  it('LemmState14AimAndLaunch (state 14 MAGIC CARPET, 0x5913): unroll, ride, stall -> fall, removed', () => {
    run('LemmState14AimAndLaunch', 2000, (ctx) => flyer(ctx, 0x0e, 2, {
      frame: ctx.rng.pick([0, 0x0e, 0x0f, 0x10, 0x1b, 0x80, ctx.rng.range(0x10, 0x1b), ctx.rng.range(0x10, 0x1b)]),
    }), ['e', '40', 'removed'])
  })

  it('LemmState22CyclicPhaseDispatch (state 22 FLOATER, 0x5E69): rise, hover, drop 1-3, land', () => {
    run('LemmState22CyclicPhaseDispatch', 2000, (ctx) => {
      const { rng, terrain } = ctx
      const { x, y } = pickPos(rng, terrain)
      const si = makeLemming(h, rng, rng.int(100), { state: 0x16, x, y })
      w16(si + L.vx, rng.int(16) * 2) // byte offset into LemmState22StepTable (0..1Eh)
      return si
    }, ['16', '0'])
  })

  it('LemmState38HoldAndRetry (state 38 SURFER, 0x6DF3): board, surf, hit land -> jumper, stall -> drown', () => {
    run('LemmState38HoldAndRetry', 2000, (ctx) => {
      const { rng } = ctx
      const si = flyer(ctx, 0x26, 8, { frame: rng.pick([0, 0x0a, 0x0b, 0x0b, 0x13, 0x80, rng.range(0x0b, 0x13), rng.int(0x100)]) })
      w8(si + L.scratch28, rng.pick([1, 1, 2, 0x2d, 0, rng.int(0x100)]))
      return si
    }, ['26', '1', '5d'])
  })

  it('LemmState40TargetSeekOrRespawn (state 40 PARACHUTER, 0x6E59): descend, land', () => {
    run('LemmState40TargetSeekOrRespawn', 2000, (ctx) => flyer(ctx, 0x28, 0x10), ['28', '0'])
  })

  it('LemmState43JetPackGroundFollow (state 43 JET PACK, 0x6EAF): fly, lean, out of fuel, removed', () => {
    run('LemmState43JetPackGroundFollow', 2500, (ctx) => {
      const { rng } = ctx
      const si = flyer(ctx, 0x2b, 5, { frame: rng.pick([1, 2, 3, 4, 5, 6, 0x80, rng.int(8)]) })
      if (rng.chance(0.3)) w16(si + L.scratch28, rng.pick([1, 1, 2, 0, rng.int(0x10000)]))
      if (rng.chance(0.3)) w16(si + L.scratch2A, rng.int(0x10000))
      return si
    }, ['2b', '40', 'removed'])
  })

  it('LemmState46ScanAheadShort (state 46 TWISTER, 0x6F6F): dig, fall, steel -> walker', () => {
    run('LemmState46ScanAheadShort', 2000, (ctx) => {
      const { rng, scene } = ctx
      const si = flyer(ctx, 0x2e, 5)
      // inside the level grid so CheckLevelCollisionAlongDeltaTable sees real map cells
      if (rng.chance(0.4)) {
        w16(si + L.x, rng.int(scene.level.width))
        w16(si + L.y, rng.int(scene.level.height))
      }
      return si
    }, ['2e', '40', '0'], { also: ['TwisterDigStep'] })
  })

  it('LemmState49ProbeMove (state 49 ICARUS WINGS, 0x6FD3): fly, blocked -> fall, removed', () => {
    run('LemmState49ProbeMove', 2000, (ctx) => {
      const si = flyer(ctx, 0x31, 6, { icarus: true })
      if (ctx.rng.chance(0.5)) w16(si + L.scratch28, ctx.rng.pick([0, 1, 8, 0x8000, ctx.rng.int(0x10000)]))
      return si
    }, ['31', '40', 'removed'])
  })

  it('LemmState50ProbeMoveVariant (state 50 HANG GLIDER, 0x7016): glide, land -> walker, head hit -> fall', () => {
    run('LemmState50ProbeMoveVariant', 2000, (ctx) => flyer(ctx, 0x32, 2), ['32', '0', '40'])
  })

  // ---- activations: tick and panel-click path alike (none reads ProcessBusy)
  for (const [n, name] of [[4, 'ActivateBallooner'], [14, 'ActivateMagicCarpet'], [38, 'ActivateSurfer'], [43, 'ActivateJetPack'], [46, 'ActivateTwister'], [49, 'ActivateIcarusWings'], [50, 'ActivateHangGlider']]) {
    it(`${name} (SkillActivationTable ${n})`, () => {
      const res = compareRoutine(h, {
        routine: name,
        cases: 300,
        setup: ({ rng, terrain }) => {
          const { x, y } = pickPos(rng, terrain)
          const si = randomLemming(h, rng, rng.int(100), { x, y, state: rng.pick([0, 0x40, 0x41, rng.int(139)]) })
          h.emuShared[h.at.ProcessBusy] = rng.pick([0xff, 0, 1])
          return { si, dx: h.cpu.read16(SHARED_SEG, si + L.state) }
        },
        js: (w, { si, dx }) => ({ cf: A[name](w, si, dx) }),
        outputs: ['cf'],
        outcome: (ctx) => h.world.rd16(ctx.regs.si + L.state).toString(16), // x may be FFFFh (free slot): still accepted
      })
      expectOutcomes(res, [n.toString(16)], 300)
      expectCoverage(res)
    })
  }
})
