// Family top: the cursor - FindLemmingsUnderCursor, TryApplySkillAtCursor, CheckCursor,
// original vs. JS.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, randomLemming } from '../harness/index.js'
import { FindLemmingsUnderCursor, TryApplySkillAtCursor, CheckCursor } from '../../../../src/game/lemmings/top/cursor.js'
import { L } from '../../../../src/game/lemmings/record.js'

/** Activations that take the triggering object in DI (and 138 the animation id in CL). */
const NEEDS_OBJECT = new Set([0x5c, 0x6e, 0x81, 0x82, 0x89, 0x8a])

describe('top: cursor', () => {
  const h = setup()
  const S = h.machine.sharedSeg
  const w16 = (off, v) => h.cpu.write16(S, off & 0xffff, v & 0xffff)
  const r16 = (off) => h.cpu.read16(S, off & 0xffff)
  const w8 = (off, v) => { h.emuShared[off & 0xffff] = v & 0xff }

  /** world cursor (cx, cy) through screen CURSOR+0/+2 and scroll MAP+0/+2; sometimes over the panel */
  const placeCursor = (rng, cx, cy) => {
    const mx = rng.pick([0, rng.int(0x200)])
    const my = rng.pick([0, rng.int(0x100)])
    w16(h.at.MAP, mx)
    w16(h.at.MAP + 2, my)
    w16(h.at.CURSOR, cx - mx - 0x18)
    w16(h.at.CURSOR + 2, rng.chance(0.1) ? rng.range(0xb0, 0xc8) : cy - my - 8)
  }
  /** a lemming box around/near (cx, cy): hot spot offsets and box size as LoadLemmStateInit sets them */
  const boxNear = (si, rng, cx, cy) => {
    const hx = -rng.int(12)
    const hy = -rng.int(20)
    w16(si + L.hotX, hx)
    w16(si + L.hotY, hy)
    w16(si + L.boxW, rng.int(16))
    w16(si + L.boxH, rng.int(20))
    w16(si + L.x, cx - hx - rng.range(-4, 16) + 2)
    w16(si + L.y, cy - hy - rng.range(-4, 20) + 2)
  }
  /** the panel: selected icon, click bit, counts, skills (mostly real skill numbers) */
  const panel = (rng) => {
    w16(h.at.PANEL + 4, rng.chance(0.85) ? rng.int(8) : rng.pick([8, 9, 0x0b, rng.word()]))
    w16(h.at.INPUT + 4, rng.chance(0.85) ? rng.int(0x10000) | 1 : rng.int(0x10000) & ~1)
    for (let k = 0; k < 8; k++) {
      w8(h.at.IconVals + k, rng.pick([0, 1, 2, rng.int(256)]))
      w16(h.at.IconsType + k * 2, rng.chance(0.9) ? rng.int(52) : rng.int(0x8b))
    }
    w16(h.at.PANEL + 0x0c, rng.word())
    w8(h.at.PANEL + 0x0e, rng.int(256))
    w16(h.at.FXNumber, rng.pick([0, 0x0d, rng.word()]))
    h.emuShared[h.at.ProcessBusy] = 0
  }
  /** n raw lemming records, most of them with a box around/near the cursor, some free (x = -1) */
  const lemmings = (rng, n, cx, cy) => {
    w16(h.at.TotalReleased, n)
    for (let i = 0; i < n; i++) {
      const si = randomLemming(h, rng, i, { x: 0, y: 0, state: rng.chance(0.7) ? rng.int(0x40) : rng.int(0x8b) })
      if (rng.chance(0.6)) boxNear(si, rng, cx, cy)
      else w16(si + L.x, rng.chance(0.3) ? 0xffff : rng.int(0x300))
    }
  }

  it('FindLemmingsUnderCursor (0xBAA9)', () => {
    const res = compareRoutine(h, {
      routine: 'FindLemmingsUnderCursor',
      cases: 2000,
      sceneEvery: 100,
      setup: ({ rng }) => {
        // the cursor near the level top sometimes: after the first hit the original tests
        // further lemmings against y = 2*slot (cursor.js)
        const cx = rng.range(0x20, 0x280)
        const cy = rng.chance(0.2) ? rng.int(10) : rng.range(0x10, 0x140)
        placeCursor(rng, cx, cy)
        lemmings(rng, rng.pick([0, 1, 3, 10, rng.int(100)]), cx, cy)
        return {}
      },
      js: (w) => { FindLemmingsUnderCursor(w) },
      outcome: () => {
        let n = 0
        for (let k = 0; k < 5; k++) if (r16(h.at.CursorLemmings + k * 2)) n++
        return `hits${Math.min(n, 2)}`
      },
    })
    expectOutcomes(res, ['hits0', 'hits1', 'hits2'], 20)
    expectCoverage(res)
  })

  it('TryApplySkillAtCursor (0xBA2B)', () => {
    const res = compareRoutine(h, {
      routine: 'TryApplySkillAtCursor',
      cases: 3000,
      sceneEvery: 100,
      setup: ({ rng, terrain }) => {
        const x = rng.range(0x20, 0x280)
        const y = terrain.ground ? terrain.ground(x) : rng.range(0x20, 0x140)
        // (not into the states whose activation takes an object in DI: makeLemming has none to give)
        let state = rng.chance(0.6) ? rng.pick([0, 0x40, 0x42]) : rng.int(0x8b)
        if (NEEDS_OBJECT.has(state)) state = 0
        const si = makeLemming(h, rng, rng.int(100), { state, x, y, strict: rng.chance(0.5) })
        panel(rng)
        return { si, di: h.at.CursorLemmings + rng.int(5) * 2, cx: rng.range(1, 5) }
      },
      js: (w, { si, di, cx }) => ({ cf: TryApplySkillAtCursor(w, si, { di, cx }) }),
      outputs: ['cf'],
      outcome: (ctx, out) => (out.cf ? 'refused' : 'applied'),
    })
    expectOutcomes(res, ['refused', 'applied'], 100)
    expectCoverage(res)
  })

  it('CheckCursor (0xB9F2)', () => {
    const res = compareRoutine(h, {
      routine: 'CheckCursor',
      far: true,
      cases: 2000,
      sceneEvery: 100,
      setup: ({ rng }) => {
        const cx = rng.range(0x20, 0x280)
        const cy = rng.range(0x10, 0x140)
        placeCursor(rng, cx, cy)
        lemmings(rng, rng.pick([0, 1, 2, 5, rng.int(100)]), cx, cy)
        panel(rng)
        w16(h.at.CURSOR + 8, 0x1234) // shape offset: MakeCursorCross (real VGA code) sets 0
        return {}
      },
      js: (w) => { CheckCursor(w) },
      outcome: () => (r16(h.at.CURSOR + 8) === 0 ? 'cross' : 'box'),
    })
    expectOutcomes(res, ['cross', 'box'], 50)
    expectCoverage(res)
  })
})
