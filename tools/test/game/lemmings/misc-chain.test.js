// Family misc: lemmings on chains - FindChainSegmentAtLemming, PlaceLemmingOnChainSegment,
// state 79, and core's TryAttachLemmingToChain running on them, original vs. JS.
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, pickPos } from './harness/index.js'
import { miscHelpers, withMiscHubs } from './harness/misc-helpers.js'
import { L } from '../../../src/game/lemmings/record.js'
import { FindChainSegmentAtLemming, PlaceLemmingOnChainSegment, LemmState79OnChain } from '../../../src/game/lemmings/misc/chain.js'
import { TryAttachLemmingToChain } from '../../../src/game/lemmings/states/fall.js'

const CHAIN = 0x146
const SEGS = 0x38
const SEG = 0x1e

describe('misc: chains', () => {
  const h = setup()
  const m = miscHelpers(h)

  /**
   * Segment +0Ch (oldest angleHist word, angle >> 3 in the game: 0..3Fh) kept realistic: a
   * larger value indexes past ChainSegmentOffsets (32 entries) into code, which the game
   * never does.
   */
  const realisticAngles = (rng) => {
    for (let c = 0; c < 5; c++) {
      for (let s = 0; s < 9; s++) m.w16(h.at.ChainBase + c * CHAIN + SEGS + s * SEG + 0x0c, rng.int(0x40))
    }
  }
  /** a position on/near a random segment of a random chain (or anywhere) */
  const nearChain = (rng, terrain) => {
    const c = rng.int(5)
    const s = rng.int(9)
    const seg = h.at.ChainBase + c * CHAIN + SEGS + s * SEG
    if (rng.chance(0.2)) return pickPos(rng, terrain)
    return { x: (m.r16(seg) + rng.range(-4, 16)) & 0xffff, y: (m.r16(seg + 2) + rng.range(6, 26)) & 0xffff }
  }
  /**
   * ChainCount 0..5; chains past randomChains' own count hold random words, so their segCount is
   * clamped to the game's 4..9 when larger (a segment scan of thousands of 1Eh-byte records wraps
   * round the segment into the emulator's live kernel stack, which the JS side cannot see).
   */
  const chainCount = (rng) => {
    m.w16(h.at.ChainCount, rng.pick([0, 1, 3, 5, 5, rng.int(6)]))
    for (let c = 0; c < 5; c++) {
      const o = h.at.ChainBase + c * CHAIN + 0x12
      if (((m.r16(o) << 16) >> 16) > 9) m.w16(o, rng.range(4, 9))
    }
  }

  it('FindChainSegmentAtLemming (0x93D5)', () => {
    const res = compareRoutine(h, {
      routine: 'FindChainSegmentAtLemming',
      cases: 3000,
      sceneEvery: 50,
      setup: ({ rng, terrain }) => {
        chainCount(rng)
        // segCount <= 0 and targetAmp edge cases sometimes
        if (rng.chance(0.1)) m.w16(h.at.ChainBase + rng.int(5) * CHAIN + 0x12, rng.pick([0, 0xffff, 1]))
        if (rng.chance(0.1)) m.w16(h.at.ChainBase + rng.int(5) * CHAIN + 0x14, rng.word())
        const { x, y } = nearChain(rng, terrain)
        return { si: makeLemming(h, rng, rng.int(100), { state: 0x40, x, y }), bp: rng.word() }
      },
      js: (w, { si }) => FindChainSegmentAtLemming(w, si),
      outputs: ['cf'],
      preserve: ['si', 'bp'],
      outcome: () => `cf${h.cpu.cf}`,
      context: (ctx) => {
        const si = ctx.regs.si
        const parts = [`x=${m.r16(si).toString(16)} y=${m.r16(si + 2).toString(16)} count=${m.r16(h.at.ChainCount)}`]
        for (let c = 0; c < 5; c++) {
          const b = h.at.ChainBase + c * CHAIN
          parts.push(`c${c}: box ${[8, 0x0a, 4, 6].map((o) => m.r16(b + o).toString(16))} n=${m.r16(b + 0x12).toString(16)} amp=${m.r16(b + 0x14).toString(16)} segs ${Array.from({ length: 9 }, (_, k) => m.r16(b + SEGS + k * SEG).toString(16) + ',' + m.r16(b + SEGS + k * SEG + 2).toString(16)).join(' ')}`)
        }
        return parts.join('\n')
      },
    })
    expectOutcomes(res, ['cf0', 'cf1'], 100)
    expectCoverage(res)
  })

  it('PlaceLemmingOnChainSegment (0x767F)', () => {
    const res = compareRoutine(h, {
      routine: 'PlaceLemmingOnChainSegment',
      cases: 1000,
      setup: ({ rng, terrain }) => {
        realisticAngles(rng)
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(100), { state: 0x4f, x, y })
        const bx = h.at.ChainBase + rng.int(5) * CHAIN + SEGS + rng.int(9) * SEG
        return { si, bx, di: rng.word() }
      },
      js: (w, { si, bx }) => PlaceLemmingOnChainSegment(w, si, bx),
    })
    expectCoverage(res)
  })

  it('LemmState79OnChain (0x7676) and TryAttachLemmingToChain (core, 0x9473) on the real hubs', () => {
    withMiscHubs(h, (stubs) => {
      const res = compareRoutine(h, {
        routine: 'LemmState79OnChain',
        cases: 1000,
        stubs,
        setup: ({ rng, terrain }) => {
          realisticAngles(rng)
          const { x, y } = pickPos(rng, terrain)
          const c = rng.int(5)
          const si = makeLemming(h, rng, rng.int(100), { state: 0x4f, x, y })
          m.w16(si + L.scratch28, h.at.ChainBase + c * CHAIN + SEGS + rng.int(9) * SEG)
          m.w16(si + L.scratch2A, h.at.ChainBase + c * CHAIN)
          return { si }
        },
        js: (w, { si }) => LemmState79OnChain(w, si),
      })
      expectCoverage(res)

      const att = compareRoutine(h, {
        routine: 'TryAttachLemmingToChain',
        cases: 2000,
        sceneEvery: 50,
        stubs,
        setup: ({ rng, terrain }) => {
          realisticAngles(rng)
          chainCount(rng)
          const { x, y } = nearChain(rng, terrain)
          return { si: makeLemming(h, rng, rng.int(100), { state: 0x40, x, y }) }
        },
        js: (w, { si }) => TryAttachLemmingToChain(w, si),
      })
      expectOutcomes(att, ['40', '4f'], 50)
      expectCoverage(att)
    })
  })
})
