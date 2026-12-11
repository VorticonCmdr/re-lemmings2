// Differential tests: lemming state handlers (0 walk, 64 fall, 66 stunned, 94.. death) and
// ProcessLemmings, original machine code vs. JS transcription.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { setup, makeRng, fillTerrain, pickPos, randomLemming, randomGlobals } from './harness/index.js'
import { LemmStateWalk } from '../../../src/game/lemmings/states/walk.js'
import { LemmState64Fall } from '../../../src/game/lemmings/states/fall.js'
import { LemmState66Stunned, LemmStateDeathAnim } from '../../../src/game/lemmings/states/landing.js'
import { ProcessLemmings } from '../../../src/game/lemmings/process.js'
import { L } from '../../../src/game/lemmings/record.js'

/** Runs `cases` random cases of one state handler; returns a histogram of resulting states. */
function runState(h, rng, { off, fn, state, cases, prep }) {
  const outcome = new Map()
  const perScene = 400
  for (let done = 0, scene = 0; done < cases; scene++) {
    const t = fillTerrain(h, rng, scene % 4 === 3 ? 'noise' : 'height')
    for (let i = 0; i < perScene && done < cases; i++, done++) {
      randomGlobals(h, rng)
      const { x, y } = pickPos(rng, t)
      const si = randomLemming(h, rng, rng.int(100), { x, y, state })
      prep?.(si)
      h.sync()
      h.callEmu(off, { si })
      fn(h.world, si)
      const ctx = `case ${done} x=${x} y=${y} flags=${h.world.rd16(si + L.flags).toString(16)} fall=${h.emuShared[si + L.fallDist]}`
      expect(h.memDiff(), ctx).toBe('')
      const c = h.calls()
      expect(c.js, ctx).toEqual(c.emu)
      const k = h.world.rd16(si) === 0xffff ? 'removed' : h.world.rd16(si + L.state).toString(16)
      outcome.set(k, (outcome.get(k) ?? 0) + 1)
    }
  }
  return outcome
}

describe('lemming states vs. original', () => {
  const h = setup()
  const rng = makeRng(0x1e33)
  let unstub
  // core in isolation: the chain hubs keep the harness stub (it "finds" a segment for some
  // positions, so state 4Fh is reached) and the ProcessLemmings hubs stay stubbed (random level)
  const CORE_STUBS = { FindChainSegmentAtLemming: true, PlaceLemmingOnChainSegment: true, CheckLemmingTerrainTriggers: true, ProcessObjSlots: true }
  beforeAll(() => { unstub = h.installStubs(h.stubSet({ stubStates: true, stubs: CORE_STUBS })) })
  afterAll(() => unstub())
  // animation frame counts: small words everywhere in the animation segment
  for (let i = 0; i < 0x10000; i += 2) h.cpu.write16(h.animSeg, i, rng.int(24))

  it('LemmStateWalk (state 0, 0x4E0A): walk, step up/down, turn, fall, climb, slide, rise', () => {
    const out = runState(h, rng, { off: 0x4e0a, fn: LemmStateWalk, state: 0, cases: 4000 })
    // walking (0), falling (40), sliding (29), climbing (12), rock climbing (2a, or refused -> 0), rise (6b)
    for (const s of ['0', '40', '29', '12', '6b']) expect(out.get(s), `reached state ${s}: ${[...out]}`).toBeGreaterThan(5)
  })

  it('LemmState64Fall (state 64, 0x7419): fall, land, hard landing, splat, parachute, float, chain', () => {
    const out = runState(h, rng, {
      off: 0x7419, fn: LemmState64Fall, state: 0x40, cases: 4000,
      prep: (si) => { h.emuShared[(si + L.frame) & 0xffff] = h.emuShared[(si + L.frame) & 0xffff] & 7 },
    })
    for (const s of ['0', '40', '42', '5e', '28', '16', '4f']) expect(out.get(s), `reached state ${s}: ${[...out]}`).toBeGreaterThan(5)
  })

  it('LemmState66Stunned (state 66, 0x7584): loop count, frame 23h -> walker, no ground -> fall', () => {
    const out = runState(h, rng, {
      off: 0x7584, fn: LemmState66Stunned, state: 0x42, cases: 3000,
      prep: (si) => {
        h.emuShared[(si + L.frame) & 0xffff] = rng.pick([0x15, 0x22, 8, 0x14, rng.int(0x24), rng.int(256)])
        h.emuShared[(si + L.vx) & 0xffff] = rng.pick([0, 1, 2, rng.int(256)])
      },
    })
    for (const s of ['0', '40', '42']) expect(out.get(s), `reached state ${s}: ${[...out]}`).toBeGreaterThan(5)
  })

  it('LemmStateDeathAnim (states 94/95/127/138, 0x3BD7): plays once, then removed', () => {
    const out = runState(h, rng, {
      off: 0x3bd7, fn: LemmStateDeathAnim, state: 0x5e, cases: 2000,
      prep: (si) => {
        const S = h.machine.sharedSeg
        h.cpu.write16(S, si + L.state, rng.pick([0x5e, 0x5f, 0x7f, 0x8a, 0x25, 0x17]))
        h.cpu.write16(S, si + L.anim + 2, h.animSeg)
        const off = rng.int(0x8000) * 2
        h.cpu.write16(S, si + L.anim, off)
        const fc = h.cpu.read16(h.animSeg, off)
        h.emuShared[(si + L.frame) & 0xffff] = rng.chance(0.5) ? (fc - 1) & 0xff : rng.int(256)
      },
    })
    expect(out.get('removed')).toBeGreaterThan(500)
  })

  it('ProcessLemmings (0x253): dispatch over all slots, TotalIn, ProcessBusy, ext call order', () => {
    const states = [0, 0, 0x40, 0x40, 0x42, 0x5e, 0x5f, 0x7f, 0x8a, 52, 78, 100, 128]
    for (const s of states) expect(h.registry.states.has(s)).toBe(true)
    let ticks = 0
    for (let scene = 0; scene < 12; scene++) {
      const t = fillTerrain(h, rng, scene % 4 === 3 ? 'noise' : 'height')
      randomGlobals(h, rng)
      const total = rng.pick([0, 1, 5, 40, 100])
      for (let i = 0; i < 100; i++) {
        const { x, y } = pickPos(rng, t)
        const si = randomLemming(h, rng, i, { x: rng.chance(0.15) ? 0xffff : x, y, state: rng.pick(states) })
        h.cpu.write16(h.machine.sharedSeg, si + L.anim + 2, h.animSeg)
      }
      h.cpu.write16(h.machine.sharedSeg, h.at.TotalReleased, total)
      h.cpu.write16(h.machine.sharedSeg, h.at.TotalIn, rng.int(0x10000))
      // a level runs for many ticks: repeat, carrying the state forward on both sides
      for (let tick = 0; tick < 25; tick++) {
        h.emuShared[h.at.ProcessBusy] = rng.int(256)
        h.sync()
        h.callEmu(0x253, {}, true)
        ProcessLemmings(h.world)
        const ctx = `scene ${scene} tick ${tick} total ${total}`
        expect(h.memDiff(), ctx).toBe('')
        const c = h.calls()
        expect(c.js, ctx).toEqual(c.emu)
        ticks++
      }
    }
    expect(ticks).toBe(300)
  })
})
