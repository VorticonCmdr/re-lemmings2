// Family misc: water - IsWaterAt, KAYAK (11), SWIMMER (12), drowning (93), original vs. JS.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, pickPos } from './harness/index.js'
import { miscHelpers, isolated } from './harness/misc-helpers.js'
import { L } from '../../../src/game/lemmings/record.js'
import * as water from '../../../src/game/lemmings/misc/water.js'

describe('misc: water', () => {
  const h = setup()
  const m = miscHelpers(h)
  const MAP = h.at.MAP

  /** mark the map cell at (x, y) as water (class 2 terrain, sub-type 1) on the emulator */
  const cellAt = (x, y) => {
    const sym = h.machine.symbols.get('getcollision')
    const c = h.withoutStubs(() => h.callEmu(['L2', sym.off], { cx: x & 0xffff, dx: y & 0xffff }, true))
    return { es: c.es, di: c.di }
  }
  const setCell = (x, y, kind) => {
    const { es, di } = cellAt(x, y)
    const w0 = kind === 'water' ? 1 << 6 : kind === 'exit' ? 0 : 2 << 6
    const w1 = kind === 'none' ? 0 : 0x1000
    h.cpu.write8(es, di, w0 >> 8); h.cpu.write8(es, di + 1, w0 & 0xff)
    h.cpu.write8(es, di + 2, w1 >> 8); h.cpu.write8(es, di + 3, w1 & 0xff)
  }
  /** a band of water cells around the lemming (most cells water, some land/other) */
  const flood = (rng, x, y) => {
    const p = rng.pick([0.95, 0.8, 0.5, 0])
    for (let dx = -32; dx <= 32; dx += 16) { // cells are 16 x 8 px
      for (const dy of [-8, 0, 8]) setCell(x + dx, y + dy, rng.chance(p) ? 'water' : rng.pick(['none', 'ice', 'exit']))
    }
  }
  const inMap = (rng) => ({ x: rng.range(24, Math.max(25, m.r16(MAP + 4) - 24)), y: rng.range(16, Math.max(17, m.r16(MAP + 6) - 16)) })

  it('IsWaterAt (0x37AE)', () => {
    const res = compareRoutine(h, {
      routine: 'IsWaterAt',
      cases: 1500,
      setup: ({ rng }) => {
        const p = rng.chance(0.8) ? inMap(rng) : { x: rng.word(), y: rng.word() }
        if (rng.chance(0.5)) flood(rng, p.x, p.y)
        return { cx: p.x, dx: p.y, di: rng.word() }
      },
      js: (w, { cx, dx }) => water.IsWaterAt(w, cx, dx),
      outputs: ['cf'],
      preserve: ['cx', 'dx', 'di'],
      outcome: () => `cf${h.cpu.cf}`,
    })
    expectOutcomes(res, ['cf0', 'cf1'], 50)
    expectCoverage(res)
  })

  /** a lemming in `state` in a (mostly) flooded area; walls / ceilings from the terrain generator */
  const swimmer = (state, prep) => ({ rng, terrain }) => {
    const p = rng.chance(0.9) ? inMap(rng) : pickPos(rng, terrain)
    if (rng.chance(0.5)) { const g = pickPos(rng, terrain); if (g.x < m.r16(MAP + 4)) { p.x = g.x; p.y = g.y } }
    flood(rng, p.x, p.y)
    const si = makeLemming(h, rng, rng.int(100), { state, x: p.x, y: p.y })
    prep?.(rng, si)
    return { si }
  }

  it('LemmState12SwimmerWaterMove (0x4B95)', () => {
    const res = isolated(h, (stubs) => compareRoutine(h, {
      stubs,
      routine: 'LemmState12SwimmerWaterMove',
      cases: 2500,
      setup: swimmer(0x0c, (rng, si) => {
        m.w8(si + L.frame, rng.pick([0x0f, 0x0e, 0x7f, 0x80, rng.int(256)]))
        m.w16(si + L.flags, rng.pick([0, 0x200, 0x2000, 0x4000, rng.int(0x10000)]))
      }),
      js: (w, { si }) => water.LemmState12SwimmerWaterMove(w, si),
    }))
    expectOutcomes(res, ['c', '83', '12'], 10)
    expectOutcomes(res, ['2a'], 1) // ActivateRockClimber mostly refuses (no wall above)
    expectCoverage(res)
  })

  it('LemmState11KayakWaterMove (0x4C58)', () => {
    const res = isolated(h, (stubs) => compareRoutine(h, {
      stubs,
      routine: 'LemmState11KayakWaterMove',
      cases: 3000,
      setup: swimmer(0x0b, (rng, si) => {
        m.w16(si + L.vy, rng.pick([1, 0, 0xffff, 0x8000, rng.word()]))
        m.w16(si + L.vx, rng.pick([0, 1, rng.word()]))
        m.w8(si + L.frame, rng.pick([0, 1, 0x17, 0x18, 0x27, 0x28, 0x7f, 0x80, rng.int(256)]))
        m.w16(si + L.flags, rng.pick([0, 0x200, 0x2000, 0x4000, rng.int(0x10000)]))
        // getting out this tick, without a landing step: the climb-out / divert / drown tail
        if (rng.chance(0.3)) { m.w16(si + L.vy, 0xffff); m.w8(si + L.frame, 0); m.w16(si + L.vx, 0) }
      }),
      js: (w, { si }) => water.LemmState11KayakWaterMove(w, si),
    }))
    expectOutcomes(res, ['b', '83'], 10)
    expectOutcomes(res, ['5d', '12', 'c'], 2)
    expectCoverage(res)
  })

  it('LemmState93Drown (0x3B98)', () => {
    const res = isolated(h, (stubs) => compareRoutine(h, {
      stubs,
      routine: 'LemmState93Drown',
      cases: 1500,
      setup: swimmer(0x5d, (rng, si) => m.w8(si + L.frame, rng.pick([0x0f, 0x0e, 0x7f, 0x80, rng.int(256)]))),
      js: (w, { si }) => water.LemmState93Drown(w, si),
    }))
    expectOutcomes(res, ['5d', 'removed'], 50)
    expectCoverage(res)
  })

  it('ActivateKayak (0x8059) / ActivateSwimmer (0x807F) / ActivateState93 (0x88A2)', () => {
    for (const [routine, fn] of [['ActivateKayak', water.ActivateKayak], ['ActivateSwimmer', water.ActivateSwimmer], ['ActivateState93', water.ActivateState93]]) {
      const res = compareRoutine(h, {
        routine,
        cases: 800,
        setup: (ctx) => {
          const { si } = swimmer(ctx.rng.pick([0, 0x40]))(ctx)
          h.emuShared[h.at.ProcessBusy] = ctx.rng.pick([0xff, 0, 1])
          m.w16(si + L.flags, ctx.rng.pick([0, 0x4000, ctx.rng.int(0x10000)]))
          return { si, dx: m.r16(si + L.state) }
        },
        js: (w, { si, dx }) => ({ cf: fn(w, si, dx) }),
        outputs: ['cf'],
        outcome: () => `cf${h.cpu.cf}`,
      })
      expectOutcomes(res, routine === 'ActivateState93' ? ['cf0'] : ['cf0', 'cf1'], 20)
      expectCoverage(res)
    }
  })
})
