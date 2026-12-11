// Family top: the render side - DrawLemmSprites (with the Bomber fuse), DrawObjSlots and its
// handlers, DrawSplashes, original vs. JS (AddBOB/DrawPointList/DrawExpPoints are VGA imports,
// stubbed and logged on both sides).
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectCoverage, randomLemming } from '../harness/index.js'
import { DrawLemmSprites, DrawObjSlots } from '../../../../src/game/lemmings/top/draw.js'
import { L } from '../../../../src/game/lemmings/record.js'
import { DRAW_POINT_LIST_STUB } from '../harness/top-stubs.js'

/** States DrawLemmSprites draws extras for. */
const DRAW_STATES = [0x04, 0x0f, 0x20, 0x18, 0x17, 0x24, 0x1e, 0x87, 0x28, 0x2b]

describe('top: drawing', () => {
  const h = setup()
  const S = h.machine.sharedSeg
  const w16 = (off, v) => h.cpu.write16(S, off & 0xffff, v & 0xffff)
  const w8 = (off, v) => { h.emuShared[off & 0xffff] = v & 0xff }

  /**
   * n raw lemming records in the drawn states (and some others, some free), Bomber fuses near
   * 0, EXPLODER frames around 10h, LASER BLASTER beam counts 0..6 (the game's beams are
   * short; a "negative" count loops ~65536 AddBOBs), SUPER LEMMINGs carrying an ObjSlot.
   */
  const lemmings = (rng, n) => {
    w16(h.at.TotalReleased, n)
    for (let i = 0; i < n; i++) {
      const state = rng.chance(0.75) ? rng.pick(DRAW_STATES) : rng.pick([0, 0x40, 0x25, rng.int(0x8b)])
      const si = randomLemming(h, rng, i, { x: rng.range(0x10, 0x280), y: rng.range(0x10, 0x140), state })
      if (rng.chance(0.4)) w16(si + L.flags, (h.cpu.read16(S, si + L.flags) | 0x800))
      w16(si + L.fuse, rng.pick([1, 1, 2, 3, 0, 0x10, rng.int(0x50)]))
      w8(si + L.frame, rng.pick([0x0f, 0x10, 0x10, 0x11, 0x12, 0x18, rng.int(0x20)]))
      w16(si + L.scratch2E, rng.chance(0.3) ? 0 : rng.int(7))
      if (state === 0x25) w16(si + L.vx, h.at.ObjSlots + rng.int(10) * 0x20)
      if (rng.chance(0.05)) w16(si + L.x, 0xffff)
    }
  }

  it('DrawLemmSprites (0xA53)', { timeout: 30000 }, () => {
    const res = compareRoutine(h, {
      routine: 'DrawLemmSprites',
      far: true,
      realistic: true,
      cases: 1000,
      sceneEvery: 50,
      stubs: { DrawPointList: DRAW_POINT_LIST_STUB },
      setup: ({ rng }) => {
        w16(h.at.CurrentStyle, rng.chance(0.3) ? 0 : rng.int(12))
        w16(h.at.PANEL + 4, rng.pick([0, 3, 8, 0x0b, 0x0b]))
        lemmings(rng, rng.pick([0, 1, 5, 20, rng.int(100)]))
        return {}
      },
      js: (w) => { DrawLemmSprites(w) },
      outcome: () => 'done',
    })
    expectCoverage(res)
  })

  it('DrawObjSlots (0xB2F4) with its type handlers and DrawSplashes (0xB462)', () => {
    const res = compareRoutine(h, {
      routine: 'DrawObjSlots',
      realistic: true,
      cases: 1000,
      sceneEvery: 20,
      setup: ({ rng }) => {
        w16(h.at.PANEL + 4, rng.pick([0, 8, 0x0b]))
        // every type with every state (0 free, 1 claimed, 2..4 flying), directions 0..31
        for (let k = 0; k < 10; k++) {
          const o = h.at.ObjSlots + k * 0x20
          w16(o + 0x1e, rng.chance(0.1) ? 0 : rng.range(1, 6))
          w16(o + 0x1a, rng.pick([0, 1, 2, 3, 4]))
          w16(o + 0x18, rng.int(32))
        }
        for (let k = 0; k < 6; k++) {
          const o = h.at.SplashSlots + k * 6
          w8(o, rng.int(2)); w8(o + 1, rng.pick([0, 7, 8, rng.int(9)]))
        }
        return {}
      },
      js: (w) => { DrawObjSlots(w) },
      outcome: () => 'done',
    })
    expectCoverage(res, { also: ['ObjSlotDrawNone', 'DrawArrow', 'DrawRopeHead', 'DrawThrownObject', 'DrawShell', 'DrawSpear', 'DrawSplashes'] })
  })
})
