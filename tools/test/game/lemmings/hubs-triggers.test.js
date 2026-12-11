// Hubs: CheckLemmingTerrainTriggers and its helpers, NukeNextLemming.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, codeOffset } from './harness/index.js'
import { sanitizeLevel, sanitizeObjects, cellOffset, writeCell } from './harness/hubs-gen.js'
import { L } from '../../../src/game/lemmings/record.js'
import {
  CheckLemmingTerrainTriggers, TestTriggerSubcell, NextRandom, NukeNextLemming, CollisionType10Case0,
} from '../../../src/game/lemmings/hubs/triggers.js'

const hex = (v) => (v & 0xffff).toString(16)

describe('hubs: triggers', () => {
  const h = setup()
  const w16 = (off, v) => h.cpu.write16(h.machine.sharedSeg, off, v & 0xffff)
  const r16 = (off) => h.cpu.read16(h.machine.sharedSeg, off)
  const at = h.at

  it('NextRandom (0xA44)', () => {
    const res = compareRoutine(h, {
      routine: 'NextRandom',
      cases: 300,
      setup: ({ rng }) => { w16(at.RandomSeed, rng.word()); return {} },
      js: (w) => NextRandom(w),
      outputs: ['ax', 'dx'],
      outcome: () => 'done',
    })
    expectCoverage(res)
  })

  it('TestTriggerSubcell (0x823)', () => {
    const res = compareRoutine(h, {
      routine: 'TestTriggerSubcell',
      cases: 3000,
      sceneEvery: 1000,
      setup: ({ rng }) => {
        const si = h.lemmingSi(rng.int(100))
        w16(si + L.x, rng.word()); w16(si + L.y, rng.word())
        const x = r16(si + L.x) & 15
        const y = r16(si + L.y) & 7
        let dx = rng.word()
        let ax = rng.word()
        if (rng.chance(0.6)) { // a trigger point near the lemming's sub-cell position
          const px = (x + rng.pick([0, rng.range(-5, 5)])) & 15
          const py = (y + rng.pick([0, rng.range(-5, 5)])) & 7
          dx = (dx & ~0x0f) | ((px >> 3) & 1) | (py << 1)
          ax = (ax & 0x1fff) | ((px & 7) << 13)
        }
        return { si, ax, dx, cx: rng.word(), bp: rng.word(), di: rng.word() }
      },
      js: (w, regs) => TestTriggerSubcell(w, regs),
      outputs: ['cf', 'ax', 'bx', 'cx', 'bp', 'di'],
      outcome: () => `size${(h.cpu.bx & 6) >> 1}:cf${h.cpu.cf}`,
    })
    expectOutcomes(res, ['size0:cf1', 'size1:cf0', 'size1:cf1', 'size2:cf0', 'size2:cf1', 'size3:cf0', 'size3:cf1'], 10)
    expectCoverage(res)
  })

  // A lemming on a chosen collision cell: object triggers of every class (with object fields
  // that reach each branch), terrain cells (exit/water/ice), attractor zones, out-of-bounds.
  const STATES = [0, 0, 0x40, 0x41, 1, 9, 0x0a, 0x0b, 0x0c, 0x19, 0x26, 0x5d, 0x5e, 0x42, 0x5c, 0x6e, 0x8a, 0x81, 0x6f, 0x45, 0x50, 0x55, 0x5b, 0x6d, 0x02]
  function triggerCase(ctx) {
    const { rng, scene } = ctx
    if (ctx.case % 250 === 0) sanitizeLevel(h, rng)
    sanitizeObjects(h, rng)
    const { width, height, objects } = scene.level
    const cb = at.ClipBounds
    const left = r16(cb + 2); const right = r16(cb); const top = r16(cb + 6); const bottom = r16(cb + 4)
    let x = rng.range(left + 1, Math.max(left + 1, Math.min(right - 1, width - 1)))
    let y = rng.range(top + 1, Math.max(top + 1, Math.min(bottom, height - 1)))
    const r = rng.int(100)
    if (r < 5) x = rng.pick([left, right, rng.word()])
    else if (r < 10) y = rng.pick([top, bottom + 1, rng.word()])
    const si = makeLemming(h, rng, rng.int(100), { state: rng.pick(STATES), x, y })
    if (rng.chance(0.15)) w16(si + L.state, rng.int(139))
    if (rng.chance(0.05)) w16(si + L.x, 0xffff) // free slot: only the Classic Blocker field test
    if (rng.chance(0.3)) w16(at.CurrentStyle, 0)
    h.emuShared[0x1158] = rng.chance(0.2) ? rng.range(1, 255) : 0 // fLeavingIce (unresolved import)
    if (rng.chance(0.25)) return { si }
    // force the cell under the lemming
    const off = cellOffset(h, x, y)
    let size = rng.pick([0, 0, 0, 1, 2, 3])
    const px = rng.chance(0.7) ? x & 15 : rng.int(16)
    const py = rng.chance(0.7) ? y & 7 : rng.int(8)
    const sub = (size << 4) | ((px >> 3) & 1) | (py << 1)
    const hiX = (px & 7) << 13
    const attract = rng.chance(0.15) ? 0x2000 : 0
    const kind = rng.int(10)
    if (kind < 6) { // object trigger
      const k = rng.int(64)
      const e = at.CollIndex + k * 4
      const di = objects.length ? rng.pick(objects) : at.ObjList
      const cls = rng.chance(0.03) ? 13 : rng.int(13)
      w16(e, di); w16(e + 2, cls)
      writeCell(h, off, attract | (k << 6) | sub, 0x0800 | hiX | rng.int(0x400))
      const word = () => rng.pick([0, 1, 2, 0xff, 0xffff, rng.int(0x10000)])
      switch (cls) {
        case 2: case 5: {
          w16(di + 8, di + 0x16)
          w16(di + 0x16, rng.chance(0.8) ? x - (cls === 2 ? 8 : 0x18) : rng.word())
          h.emuShared[di + 6] = rng.pick([0, 0xff, 3])
          break
        }
        case 6: w16(di + 6, rng.pick([0, 0, 1, 0xffff])); break
        case 7: w16(di + 6, rng.int(6)); w16(di + 0x0e, rng.word()); break
        case 8: {
          const st = r16(si + L.state)
          w16(di + 0x0a, rng.chance(0.2) ? st : rng.chance(0.1) ? 0xff00 | rng.int(139) : rng.int(139))
          w16(di + 6, rng.int(8)); w16(di + 8, rng.int(8)); w16(di + 0x1c, rng.int(8))
          break
        }
        case 9: w16(di + 0x0c, rng.int(4)); w16(di + 6, rng.pick([0, 0, 0xff])); w16(di + 8, rng.range(-12, 12)); w16(di + 0x0a, rng.range(-12, 12)); break
        case 10: w16(di + 8, rng.pick([0, 0, 1])); w16(di + 6, rng.int(10)); break
        case 11: w16(di + 6, rng.pick([0, 1, 2])); w16(si + L.vx, rng.range(-10, 10)); break
        case 12: case 13: {
          if (rng.chance(0.7)) w16(at.TeleporterBase + 2 * rng.int(10), di)
          break
        }
        default: word()
      }
    } else if (kind < 9) { // terrain: exit, water, ice, 3
      writeCell(h, off, attract | (rng.int(4) << 6) | sub, 0x1000 | hiX | rng.int(0x400))
    } else { // attractor zone on a plain / clickable cell
      writeCell(h, off, 0x2000 | rng.int(0x40) | (rng.int(64) << 6), rng.pick([0, 0x1800]) | rng.int(0x400))
    }
    return { si }
  }

  it('CheckLemmingTerrainTriggers (0x3EF)', () => {
    const res = compareRoutine(h, {
      routine: 'CheckLemmingTerrainTriggers',
      cases: 4000,
      setup: triggerCase,
      js: (w, regs) => CheckLemmingTerrainTriggers(w, regs),
    })
    expectOutcomes(res, ['removed', '5c', '6e', '89', '8a', '41', '82', '81', '1', '5d', 'c', 'a', '6f', '50', '42'], 3)
    const P = (n) => codeOffset('PROCESS', n)
    expectCoverage(res, { also: [P('CollisionType10Case0'), P('CollisionType10Case1'), P('CollisionType10Case2'), P('CollisionType10Case3')] })
  })

  it('CollisionType10Case0 (0x752) on its own', () => {
    const res = compareRoutine(h, {
      routine: 'CollisionType10Case0',
      cases: 400,
      setup: ({ rng }) => {
        const si = makeLemming(h, rng, rng.int(100), { state: rng.pick([0, 0x4f, 0x50, 0x55, 0x5b, 0x5c, 0x8000, rng.int(139)]), x: rng.int(0x200), y: rng.int(0x100) })
        return { si }
      },
      js: (w, regs) => CollisionType10Case0(w, regs),
    })
    expectOutcomes(res, ['50', '55'], 3)
    expectCoverage(res)
  })

  it('NukeNextLemming (0x3B0)', () => {
    const res = compareRoutine(h, {
      routine: 'NukeNextLemming',
      cases: 1500,
      setup: ({ rng }) => {
        const n = rng.range(0, 100)
        w16(at.TotalReleased, n)
        for (let i = 0; i < 100; i++) {
          const si = h.lemmingSi(i)
          w16(si + L.x, rng.chance(0.4) ? 0xffff : rng.int(0x200))
          w16(si + L.state, rng.pick([0, 0x40, 0x19, rng.int(139)]))
        }
        w16(at.PANEL + 4, rng.pick([8, 0, 1, 0x0b, rng.word()]))
        h.emuShared[at.fNuke] = rng.pick([0, 1, 0xff])
        w16(at.pNextToNuke, at.Lemmings + 0x42 * rng.int(Math.max(1, n + 2)) + (rng.chance(0.05) ? rng.int(0x42) : 0))
        return {}
      },
      js: (w) => NukeNextLemming(w),
      outcome: () => hex(r16(at.pNextToNuke) - at.Lemmings) === '0' ? 'first' : 'other',
    })
    expectCoverage(res)
  })
})
