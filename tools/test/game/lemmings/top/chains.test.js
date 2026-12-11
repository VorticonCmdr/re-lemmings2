// Family top: chains - ResetChains, ChainInit, ProcessChains (+ ApplyFanToChains,
// FanForceAtPoint, VectorLength32, AsinOfRatio16), ChainRelease, original vs. JS.
import { describe, it, expect } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, sanitizeChains } from '../harness/index.js'
import { ResetChains, ChainInit, ProcessChains, ChainRelease, FanForceAtPoint, VectorLength32, AsinOfRatio16 } from '../../../../src/game/lemmings/top/chains.js'
import { L } from '../../../../src/game/lemmings/record.js'

const CHAIN = 0x146
const SEGS = 0x38
const SEG = 0x1e
const ALL = ['ax', 'bx', 'cx', 'dx', 'si', 'di', 'bp', 'es']

describe('top: chains', () => {
  const h = setup()
  const S = h.machine.sharedSeg
  const w16 = (off, v) => h.cpu.write16(S, off & 0xffff, v & 0xffff)
  const r16 = (off) => h.cpu.read16(S, off & 0xffff)

  /**
   * Chains with owners as L2's ObjInitChain makes them: owner = part 4 of a chain object, its
   * 8-byte parts following (segCount of them). randomChains points every owner at ObjList
   * itself; the parts written here go to a scratch area at the end of ObjList's 1000h bytes.
   * FanPower: the low word random, the high word 0 - or, only with a low word of 0, non-zero
   * (FanForceAtPoint's guard then decides; a non-zero high word with a non-zero low word
   * faults the original's DIV, which the game never does; so does a high word >= 8000h with a
   * low word of 0, which the signed guard lets through - see the separate test).
   */
  const chainScene = (rng) => {
    const count = rng.pick([0, 1, 2, 3, 5, 5, rng.int(6)])
    w16(h.at.ChainCount, count)
    sanitizeChains(h, rng)
    for (let c = 0; c < 5; c++) {
      const b = h.at.ChainBase + c * CHAIN
      // 4..9 segments (ChainInit's clamp), sometimes 0 (only segment 0 swings, nothing copied);
      // never negative: the owner copy loop would run 65535 times round the whole segment
      w16(b + 0x12, rng.chance(0.05) ? 0 : rng.range(4, 9))
      if (c < count || rng.chance(0.3)) w16(b + 0x18, rng.chance(0.05) ? 0 : h.at.ObjList + 0xd00 + c * 0x60)
      // amplitudes in ProcessChains' range, sometimes at the edges
      w16(b + 0x14, rng.pick([4, 0x47, rng.range(4, 0x47), rng.range(0, 0x60)]))
      w16(b + 0x34, rng.pick([4, 0x43, rng.range(0, 0x47), rng.range(0, 0x60)]))
      w16(b + 0x16, rng.pick([1, 1, 2, 8, rng.int(9)]))
      const seg0 = b + 0x1a
      w16(seg0 + 0x12, rng.int(0x80) * 4) // anchor angle (cleared by ProcessChains)
      for (let s = 0; s < 9; s++) w16(b + SEGS + s * SEG + 0x12, rng.int(0x80) * 4)
      w16(b + 0x32, rng.int(4))
      for (let s = 0; s < 9; s++) w16(b + SEGS + s * SEG + 0x18, rng.int(4))
    }
    const lo = rng.pick([0, 0, rng.int(0x100), rng.int(0x10000)])
    w16(h.at.FanPower, lo)
    w16(h.at.FanPower + 2, lo === 0 && rng.chance(0.5) ? rng.pick([1, 0x10, 0x7fff, rng.int(0x8000)]) : 0)
    // the cursor near an anchor (strong force), anywhere, or far away (asin refused)
    const c = rng.int(5)
    const ax = r16(h.at.ChainBase + c * CHAIN)
    const ay = r16(h.at.ChainBase + c * CHAIN + 2)
    const r = rng.int(10)
    if (r < 5) { w16(h.at.CURSOR + 4, ax + rng.range(-40, 40)); w16(h.at.CURSOR + 6, ay - 0x26 + rng.range(-40, 40)) }
    else if (r < 6) { w16(h.at.CURSOR + 4, ax); w16(h.at.CURSOR + 6, ay - 0x26) }
    else if (r < 8) { w16(h.at.CURSOR + 4, ax + rng.pick([0x8000, 0x7ff0, -0x7ff0])); w16(h.at.CURSOR + 6, ay + rng.int(0x10000)) }
  }

  it('ResetChains (0x90F6)', () => {
    const res = compareRoutine(h, {
      routine: 'ResetChains',
      far: true,
      cases: 300,
      sceneEvery: 10,
      setup: ({ rng }) => ({ ax: rng.chance(0.5) ? 0 : rng.word(), bx: rng.word(), dx: rng.word(), cx: rng.word(), si: rng.word(), di: rng.word(), bp: rng.word(), es: h.animSeg }),
      js: (w, { ax }) => { ResetChains(w, ax) },
      preserve: ALL,
      outcome: (ctx) => (ctx.regs.ax ? 'soft' : 'clear'),
    })
    expectOutcomes(res, ['soft', 'clear'], 20)
    // 0x9114-0x911C: the odd-byte tail after rep stosw - the count 65Eh is even (see chains.js)
    expectCoverage(res, { allowMissed: [0x9114, 0x9115, 0x9116, 0x9117, 0x9118, 0x9119, 0x911a, 0x911b, 0x911c] })
  })

  it('ChainInit (0x914D)', () => {
    const res = compareRoutine(h, {
      routine: 'ChainInit',
      far: true,
      cases: 1500,
      sceneEvery: 50,
      setup: ({ rng }) => {
        w16(h.at.ChainCount, rng.pick([0, 1, 4, 5, 6, 0xffff, rng.int(6)]))
        return {
          ax: rng.pick([0, 4, 9, 10, 0xffff, 0x8000, rng.int(12), rng.word()]),
          bx: rng.int(5),
          cx: rng.int(0x2a0),
          dx: rng.int(0x150),
          si: rng.chance(0.1) ? 0 : h.at.ObjList + rng.int(0x800),
          di: rng.chance(0.8) ? h.at.ChainBase : (h.at.ChainBase + rng.int(3) * CHAIN),
        }
      },
      js: (w, regs) => ChainInit(w, regs),
      outputs: ['cf', 'ax', 'bx', 'cx', 'dx', 'di'],
      outcome: (ctx, out) => (out.cf ? 'refused' : 'ok'),
    })
    expectOutcomes(res, ['refused', 'ok'], 50)
    expectCoverage(res)
  })

  it('VectorLength32 (0x9C12) and AsinOfRatio16 (0x9E6B)', () => {
    const v = compareRoutine(h, {
      routine: 'VectorLength32',
      cases: 800,
      sceneEvery: 400,
      setup: ({ rng }) => ({ ax: rng.word(), bx: rng.word() }),
      js: (w, { ax, bx }) => VectorLength32(w, ax, bx),
      outputs: ['ax', 'dx', 'cx', 'bx'],
      outcome: () => 'done',
    })
    expectCoverage(v)
    const a = compareRoutine(h, {
      routine: 'AsinOfRatio16',
      cases: 1500,
      sceneEvery: 750,
      setup: ({ rng }) => {
        const ax = rng.pick([rng.int(0x100), rng.int(0x10000), rng.word()])
        return { ax, cx: rng.pick([0, ax + 1, (ax >> 8) + 1, ax >> 8, rng.word(), rng.int(0x200)]) & 0xffff }
      },
      js: (w, { ax, cx }) => AsinOfRatio16(w, ax, cx),
      outputs: ['cf', 'ax', 'dx', 'cx'],
      outcome: (ctx, out) => (out.cf ? 'cf' : 'ok'),
    })
    expectOutcomes(a, ['cf', 'ok'], 50)
    expectCoverage(a)
  })

  it('FanForceAtPoint (0x9B81)', () => {
    const res = compareRoutine(h, {
      routine: 'FanForceAtPoint',
      far: true,
      cases: 1500,
      sceneEvery: 50,
      setup: ({ rng }) => {
        chainScene(rng)
        const c = rng.int(5)
        return { ax: r16(h.at.ChainBase + c * CHAIN), bx: r16(h.at.ChainBase + c * CHAIN + 2) - 0x26 }
      },
      js: (w, { ax, bx }) => FanForceAtPoint(w, ax, bx),
      outputs: ['ax', 'cx'],
      outcome: (ctx, out) => (out.ax || out.cx ? 'force' : 'none'),
    })
    expectOutcomes(res, ['force', 'none'], 50)
    expectCoverage(res)
  })

  it('FanForceAtPoint: the signed overflow guard lets FanPower 8000h:0000 through (#DE on both sides)', () => {
    // FanPower low word 0, high word 8000h: `cmp di,dx; jg` (0x9BB5) is signed, so a divisor
    // of 10h passes and the DIV faults - the JS throws instead of computing a quotient
    w16(h.at.FanPower, 0)
    w16(h.at.FanPower + 2, 0x8000)
    w16(h.at.CURSOR + 4, 0x100)
    w16(h.at.CURSOR + 6, 0x100)
    h.sync()
    const regs = { ax: 0x103, bx: 0x101 } // |d|^2 + 1 = 0Bh
    expect(() => h.callEmu('FanForceAtPoint', regs, true)).toThrow(/INT 00/)
    expect(() => FanForceAtPoint(h.world, regs.ax, regs.bx)).toThrow(/#DE/)
  })

  it('ProcessChains (0x91F1) with ApplyFanToChains (0x9356)', () => {
    const res = compareRoutine(h, {
      routine: 'ProcessChains',
      far: true,
      cases: 1500,
      sceneEvery: 30,
      setup: ({ rng }) => { chainScene(rng); return {} },
      js: (w) => { ProcessChains(w) },
      outcome: () => `n${r16(h.at.ChainCount)}`,
    })
    expectOutcomes(res, ['n0', 'n1', 'n5'], 20)
    expectCoverage(res, { also: ['ApplyFanToChains'] })
  })

  it('ChainRelease (0x948B)', () => {
    const res = compareRoutine(h, {
      routine: 'ChainRelease',
      far: true,
      cases: 1000,
      sceneEvery: 50,
      setup: ({ rng, terrain }) => {
        chainScene(rng)
        const slot = rng.int(5)
        const n = rng.pick([0, 1, 5, 20, rng.int(60)])
        w16(h.at.TotalReleased, n)
        for (let i = 0; i < n; i++) {
          const c = rng.chance(0.7) ? slot : rng.int(5)
          const chain = h.at.ChainBase + h.cpu.read16(h.procSeg, 0x90e2 + c * 2)
          const seg = chain + SEGS + rng.int(rng.pick([2, 9])) * SEG
          const x = rng.int(terrain.stride * 8 || 0x140)
          const si = makeLemming(h, rng, i, { state: rng.chance(0.8) ? 0x4f : rng.int(0x40), x, y: rng.range(0x10, 0x100) })
          w16(si + L.scratch28, seg)
          w16(si + L.scratch2A, chain)
          if (rng.chance(0.05)) w16(si + L.x, 0xffff)
        }
        return { bx: slot }
      },
      js: (w, { bx }) => { ChainRelease(w, bx) },
      outcome: () => {
        let k = 0
        for (let p = h.at.ChainReleaseList; r16(p) !== 0xffff && k < 12; p += 2) k++
        return r16(h.at.TotalReleased) === 0 ? 'none' : k ? 'released' : 'nobody'
      },
    })
    expectOutcomes(res, ['none', 'released', 'nobody'], 10)
    expectCoverage(res)
  })
})
