// Differential tests: PROCESS.RKO primitives, original machine code vs. JS transcription.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { setup, makeRng, fillTerrain, pickPos, randomLemming, randomGlobals } from './harness/index.js'
import { TestTerrainBit, ProbeTerrainHeight, ScanColumnUpForTerrain, LookupLemmingAnim, RemoveLemming } from '../../../src/game/lemmings/primitives.js'
import { L } from '../../../src/game/lemmings/record.js'

const pickRegs = (cpu, names) => Object.fromEntries(names.map((n) => [n, cpu[n]]))
const pickObj = (o, names) => Object.fromEntries(names.map((n) => [n, o[n]]))

describe('primitives vs. original', () => {
  const h = setup()
  const rng = makeRng(0x5eed01)
  let unstub
  beforeAll(() => { unstub = h.installStubs(h.stubSet()) })
  afterAll(() => unstub())

  it('TestTerrainBit (0xD2B): AL, AH, DI, ZF, CX, DX', () => {
    let n = 0
    for (const kind of ['noise', 'height', 'noise', 'height']) {
      const t = fillTerrain(h, rng, kind)
      h.sync()
      for (let i = 0; i < 1000; i++) {
        const { x, y } = pickPos(rng, t)
        const cx = rng.chance(0.1) ? (x | (rng.int(256) << 8)) & 0xffff : x
        const cpu = h.callEmu(0xd2b, { cx, dx: y })
        const js = TestTerrainBit(h.world, cx, y)
        const names = ['al', 'ah', 'di', 'zf', 'cx', 'dx']
        expect(pickObj(js, names), `cx=${cx} dx=${y}`).toEqual(pickRegs(cpu, names))
        n++
      }
    }
    expect(n).toBe(4000)
  })

  it('ProbeTerrainHeight (0x4E7F): CX, DX, AL, AH, BX, DI, BP, CF, ZF', () => {
    let n = 0
    for (let scene = 0; scene < 8; scene++) {
      const t = fillTerrain(h, rng, scene % 3 ? 'height' : 'noise')
      for (let i = 0; i < 500; i++) {
        const { x, y } = pickPos(rng, t)
        const si = randomLemming(h, rng, rng.int(100), { x, y })
        h.sync()
        const cpu = h.callEmu(0x4e7f, { si, cx: x, dx: y })
        const js = ProbeTerrainHeight(h.world, si, x, y)
        const names = ['cx', 'dx', 'al', 'ah', 'bx', 'di', 'bp', 'cf', 'zf']
        expect(pickObj(js, names), `x=${x} y=${y}`).toEqual(pickRegs(cpu, names))
        n++
      }
    }
    expect(n).toBe(4000)
  })

  it('ScanColumnUpForTerrain (0x7401): AX, BX, DI, ZF; CX/DX preserved', () => {
    let n = 0
    for (let scene = 0; scene < 4; scene++) {
      const t = fillTerrain(h, rng, scene % 2 ? 'height' : 'noise')
      h.sync()
      for (let i = 0; i < 750; i++) {
        const { x, y } = pickPos(rng, t)
        const ax = rng.range(0, 12)
        const bx = rng.pick([0, 0xffff, 0xfffe, rng.range(0, 4)])
        const cpu = h.callEmu(0x7401, { cx: x, dx: y, ax, bx })
        const js = ScanColumnUpForTerrain(h.world, x, y, ax, bx)
        expect(pickObj(js, ['ax', 'bx', 'di', 'zf']), `x=${x} y=${y} ax=${ax} bx=${bx}`).toEqual(pickRegs(cpu, ['ax', 'bx', 'di', 'zf']))
        expect([cpu.cx, cpu.dx]).toEqual([x, y])
        n++
      }
    }
    expect(n).toBe(3000)
  })

  it('LookupLemmingAnim (0x7E60): memory identical', () => {
    for (let i = 0; i < 2000; i++) {
      randomGlobals(h, rng)
      const si = randomLemming(h, rng, rng.int(100), { x: rng.int(0x10000), y: rng.int(0x10000) })
      const al = rng.chance(0.7) ? h.emuShared[h.at.LemmingLoadList + 1 + 5 * rng.int(h.emuShared[h.at.LemmingLoadList])] : rng.int(256)
      h.sync()
      h.callEmu(0x7e60, { si, ax: al })
      LookupLemmingAnim(h.world, si, al)
      expect(h.memDiff(), `al=${al}`).toBe('')
    }
  })

  it('RemoveLemming (0x3775): memory identical (incl. SUPER LEMMING 25h, LASER BLASTER 17h)', () => {
    for (let i = 0; i < 2000; i++) {
      randomGlobals(h, rng)
      const si = randomLemming(h, rng, rng.int(100), { x: rng.int(0x10000), y: rng.int(0x10000), state: rng.pick([0x25, 0x17, 0, 0x5e, rng.int(0x8b)]) })
      if (rng.chance(0.5)) h.cpu.write16(h.machine.sharedSeg, si + L.vx, (h.at.ChainBase + rng.int(0x200)) & 0xffff)
      h.sync()
      h.callEmu(0x3775, { si })
      RemoveLemming(h.world, si)
      expect(h.memDiff()).toBe('')
    }
  })
})
