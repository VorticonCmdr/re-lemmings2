// Differential tests: TransitionLemmState and its activation/category routines.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { setup, makeRng, pickPos, randomLemming, randomGlobals, randomScene, sanePos } from './harness/index.js'
import { TransitionLemmState, LoadLemmStateInit, InitWalkerSprite } from '../../../src/game/lemmings/transition.js'
import { L } from '../../../src/game/lemmings/record.js'

const REGS = ['ax', 'bx', 'cx', 'dx', 'si', 'di', 'bp', 'es']

describe('TransitionLemmState vs. original', () => {
  const h = setup()
  const rng = makeRng(0x7a11)
  const targets = [...h.registry.activations.keys()]
  let unstub
  beforeAll(() => { unstub = h.installStubs(h.stubSet()) })
  afterAll(() => unstub())

  it('every transcribed activation, tick and click paths: memory, CF, registers preserved, ext calls', () => {
    let n = 0
    let refused = 0
    const seenCat = new Set()
    for (let scene = 0; scene < 6; scene++) {
      // a level: ActivateAttractor (6, 96-106) stamps the map, ActivateKayak (11) reads it
      const t = randomScene(h, rng, { terrain: scene % 2 ? 'height' : 'noise' }).terrain
      for (let i = 0; i < 800; i++) {
        randomGlobals(h, rng)
        const { x, y } = sanePos(rng, t)
        // old states: the ones with leave-side effects, the veto (19h), the SLIDER special cases, random
        const state = rng.pick([0, 6, 0x33, 0x17, 0x19, 0x19, 0x86, 1, 0x2c, 0x40, 0x42, 0x5e, rng.int(0x8b)])
        const si = randomLemming(h, rng, rng.int(100), { x, y, state })
        h.cpu.write16(h.machine.sharedSeg, si + L.anim + 2, h.animSeg) // ActivateState138 reads the frame records
        if (state === 0x19) h.emuShared[(si + L.frame) & 0xffff] = rng.pick([6, 7, 8, 0x80, rng.int(256)])
        // leaving BLOCKER on Classic: RebuildBlockerMap's wrapped scan reads the kernel stack
        // (original bug, see misc/maps.js) - only the emulator has its live contents
        if (state === 0x33 && h.cpu.read16(h.machine.sharedSeg, h.at.CurrentStyle) === 0) h.cpu.write16(h.machine.sharedSeg, h.at.CurrentStyle, rng.range(1, 11))
        // BH set: the veto ignores negative BX, the table index is BL only
        const bx = (rng.chance(0.05) ? rng.pick([0x8000, 0xff00, 0x0100]) : 0) | rng.pick(targets)
        h.sync()
        const regs = { si, bx, ax: rng.int(0x10000), cx: rng.int(0x10000), dx: rng.int(0x10000), di: rng.int(0x10000), bp: rng.int(0x10000), es: rng.int(0x10000) }
        // activations 137/138 take the trap object in DI (AnimateObject reads it): a real record
        if ([0x89, 0x8a].includes(bx & 0xff)) regs.di = h.at.ObjList + rng.int(0x80) * 2
        const cpu = h.callEmu(0x7bd8, regs)
        const { ax, cx, di, bp, es } = regs
        const cf = TransitionLemmState(h.world, si, bx, { ax, cx, di, bp, es })
        const ctx = `state=${state.toString(16)} bx=${bx.toString(16)} busy=${h.world.rd8(h.at.ProcessBusy)}`
        expect(h.memDiff(), ctx).toBe('')
        expect(cf, ctx).toBe(cpu.cf)
        expect(Object.fromEntries(REGS.map((r) => [r, cpu[r]])), ctx).toEqual(Object.fromEntries(REGS.map((r) => [r, regs[r]])))
        const c = h.calls()
        expect(c.js, ctx).toEqual(c.emu)
        if (cf) refused++
        else seenCat.add(h.world.rd8(h.at.TransitionCategory) & 3)
        n++
      }
    }
    expect(n).toBeGreaterThan(4500)
    expect(refused).toBeGreaterThan(100)
    expect([...seenCat].sort()).toEqual([0, 1, 2, 3])
  })

  it('LoadLemmStateInit (0x7D52) for every state 0..138 and tribe 0..11, both facings', () => {
    let n = 0
    for (let state = 0; state < 139; state++) {
      for (let style = 0; style < 12; style++) {
        for (const dir of [1, 0xffff]) {
          randomGlobals(h, rng)
          h.cpu.write16(h.machine.sharedSeg, h.at.CurrentStyle, style)
          const si = randomLemming(h, rng, rng.int(100), { x: rng.int(0x10000), y: rng.int(0x10000), state })
          h.cpu.write16(h.machine.sharedSeg, si + L.dir, dir)
          const dx = rng.pick([0, 6, 0x33, 0x17, rng.int(0x8b)])
          h.sync()
          h.callEmu(0x7d52, { si, dx })
          LoadLemmStateInit(h.world, si, dx)
          expect(h.memDiff(), `state=${state} style=${style}`).toBe('')
          const c = h.calls()
          expect(c.js).toEqual(c.emu)
          n++
        }
      }
    }
    expect(n).toBe(139 * 24)
  })

  it('InitWalkerSprite (0x7E06)', () => {
    for (let i = 0; i < 1000; i++) {
      randomGlobals(h, rng)
      const si = randomLemming(h, rng, rng.int(100), { x: rng.int(0x10000), y: rng.int(0x10000), state: 0 })
      const dx = rng.pick([0, 6, 0x33, 0x17, rng.int(0x8b)])
      h.sync()
      h.callEmu(0x7e06, { si, dx })
      InitWalkerSprite(h.world, si, dx)
      expect(h.memDiff()).toBe('')
      const c = h.calls()
      expect(c.js).toEqual(c.emu)
    }
  })
})
