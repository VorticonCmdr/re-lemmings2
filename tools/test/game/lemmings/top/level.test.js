// Family top: InitProcess and InitALemming (level start, hatches, release), original vs. JS.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, randomLemming } from '../harness/index.js'
import { InitProcess, InitALemming } from '../../../../src/game/lemmings/top/level.js'
import { L } from '../../../../src/game/lemmings/record.js'
import { TILE_SEG } from '../../vga/harness.js'

describe('top: level start', () => {
  const h = setup()
  const S = h.machine.sharedSeg
  const w16 = (off, v) => h.cpu.write16(S, off & 0xffff, v & 0xffff)
  const r16 = (off) => h.cpu.read16(S, off & 0xffff)
  const w8 = (off, v) => { h.emuShared[off & 0xffff] = v & 0xff }
  const r8 = (off) => h.emuShared[off & 0xffff]

  /**
   * Classic style recomputes SpareBlockSeg = MAP+0Eh + (MaxBlockAlloc-7Fh)*8 and clears the
   * Blocker field map there. MAP+0Eh is the tile segment, which the VGA side of the harness pins
   * to TILE_SEG on every sync; MaxBlockAlloc is chosen so that the result is the first segment
   * at or above the harness's blocker segment with the right remainder mod 8, and the JS world
   * gets that segment as a view into its blocker segment (the emulator's memory is flat, so
   * both sides then clear the same bytes, compared with the blocker segment).
   */
  const classicBlockSeg = (rng) => {
    const seg = h.blockSeg + ((TILE_SEG - h.blockSeg) & 7)
    if (!h.world.far[seg]) h.world.far[seg] = h.world.far[h.blockSeg].subarray((seg - h.blockSeg) * 16)
    w16(h.at.MaxBlockAlloc, 0x7f + ((seg - TILE_SEG) & 0xffff) / 8)
    w16(h.at.QSFlag, rng.pick([0, 0xff, 0xff, rng.int(0x100)]))
    // QSFlag = FFh keeps SpareBlockSeg as it is: make it the blocker segment as well
    w16(h.at.SpareBlockSeg, h.blockSeg)
  }

  it('InitProcess (0x0)', () => {
    const res = compareRoutine(h, {
      routine: 'InitProcess',
      far: true,
      cases: 600,
      sceneEvery: 1,
      setup: ({ rng, scene }) => {
        w16(h.at.CurrentStyle, rng.chance(0.4) ? 0 : rng.int(12))
        classicBlockSeg(rng)
        // sometimes no object at all / no hatch
        if (rng.chance(0.1)) w16(h.at.pObjList, h.at.ObjList)
        else if (rng.chance(0.1)) for (const o of scene.level.objects) w16(o + 4, r16(o + 4) === 2 ? 3 : r16(o + 4))
        return {}
      },
      js: (w) => InitProcess(w),
      outcome: () => `${r8(h.at.HatchState) === 0 ? 'hatches' : 'none'}-${r16(h.at.CurrentStyle) === 0 ? (r16(h.at.QSFlag) === 0xff ? 'classicQS' : 'classic') : 'other'}`,
    })
    expectOutcomes(res, ['hatches-classic', 'hatches-classicQS', 'hatches-other', 'none-other', 'none-classic'], 5)
    expectCoverage(res)
  })

  it('InitALemming (0xED)', () => {
    const res = compareRoutine(h, {
      routine: 'InitALemming',
      far: true,
      cases: 2000,
      sceneEvery: 20,
      stubs: { PlayTune: { in: ['ax'], fn: (m, { ax }) => (ax & 1 ? { ax: ax ^ 0x5a5a } : undefined) } },
      setup: ({ rng, scene, case: i }) => {
        if (i % 20 === 0) {
          w16(h.at.CurrentStyle, rng.int(12))
          classicBlockSeg(rng)
          h.withoutStubs(() => h.callEmu('InitProcess', {}, true))
        }
        const style = r16(h.at.CurrentStyle)
        const open = h.cpu.read16(h.procSeg, 0x23b + style * 2)
        // hatch timers near their opening frame, delays near 0 / 0Fh
        for (let p = h.at.HatchPtrList; r16(p) !== 0 && p < h.at.HatchPtrList + 0x14; p += 2) {
          const hatch = r16(p)
          if (rng.chance(0.5)) w16(hatch + 6, rng.pick([0, open - 1, open - 1, open - 2, rng.int(open)]))
        }
        const hs = r8(h.at.HatchState)
        w8(h.at.HatchState, hs === 0xff ? 0xff : rng.pick([0, 0, 1, 2, hs]))
        w8(h.at.HatchStartDelay, rng.pick([0, 0, 0, 1, 0x0f, 0x10, rng.int(0x15)]))
        w16(h.at.QSFlag, rng.pick([0, 0xff]))
        w8(h.at.fNuke, rng.chance(0.1) ? 0xff : rng.pick([0, 1]))
        w16(h.at.CurrentLemDelay, rng.pick([1, 1, 2, 0, rng.int(0x40)]))
        w16(h.at.LemmingDelay, rng.range(1, 0x50))
        const released = rng.int(100)
        w16(h.at.TotalReleased, released)
        w16(h.at.TotalLemmings, rng.chance(0.15) ? released : rng.range(released, 100))
        // pNextHatch: somewhere in the list (incl. the terminator)
        let n = 0
        while (n < 10 && r16(h.at.HatchPtrList + n * 2) !== 0) n++
        if (rng.chance(0.5)) w16(h.at.pNextHatch, h.at.HatchPtrList + rng.int(n + 1) * 2)
        randomLemming(h, rng, released < 100 ? released : 0, { x: 0, y: 0 })
        void scene
        return {}
      },
      js: (w) => InitALemming(w),
      outcome: () => {
        const released = r16(h.at.TotalReleased)
        return released && r16(h.lemmingSi(released - 1) + L.state) === 0x40 ? `hs${Math.min(r8(h.at.HatchState), 3)}` : `hs${Math.min(r8(h.at.HatchState), 3)}-idle`
      },
    })
    expectOutcomes(res, ['hs0-idle', 'hs1', 'hs3'], 3)
    expectCoverage(res)
  })
})
