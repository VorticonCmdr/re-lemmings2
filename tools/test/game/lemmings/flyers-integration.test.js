// Family "flyers": ProcessLemmings over many ticks with lemmings in core's and this family's
// states only (everything registered by the other families is dropped from the registry for
// this file, so their work in progress cannot mask a flyers problem; the shared
// integration.test.js covers all families together).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { setup, realisticTick, compareRoutine, makeLemming, pickPos } from './harness/index.js'
import { placeFan } from './harness/flyers-fan.js'
import { ProcessLemmings } from '../../../src/game/lemmings/process.js'

const KEEP = new Set(['core', 'flyers'])
const FLYER_STATES = [4, 14, 22, 38, 40, 43, 46, 49, 50]
const FAN_Y = { 4: 0x14, 14: 2, 38: 8, 40: 0x10, 43: 5, 46: 5, 49: 6, 50: 2 }

describe('flyers integration', () => {
  const h = setup()
  const removed = []
  beforeAll(() => {
    for (const [key, fam] of h.registry.owner) {
      if (KEEP.has(fam)) continue
      const [kind, name] = key.split(':')
      const map = kind === 'state' ? h.registry.states : kind === 'activation' ? h.registry.activations : h.registry.routines
      const k = kind === 'ext' ? name : Number(name)
      removed.push([map, k, map.get(k)])
      map.delete(k)
    }
  })
  afterAll(() => { for (const [map, k, v] of removed) map.set(k, v) })

  it('multi-tick runs: flyers among core states, one fan per scene', () => {
    const states = [...h.registry.states.keys()]
    for (const s of FLYER_STATES) expect(h.registry.states.has(s)).toBe(true)
    const ticks = 20
    let lastScene = null
    const res = compareRoutine(h, {
      routine: 'ProcessLemmings',
      far: true,
      realistic: true, // level data the game can produce (CheckLemmingTerrainTriggers runs for real)
      stubStates: true,
      cases: 600,
      sceneEvery: ticks,
      setup: (ctx) => {
        const { rng } = ctx
        if (ctx.scene !== lastScene) {
          lastScene = ctx.scene
          const n = rng.pick([1, 10, 40, 100])
          let first = null
          for (let i = 0; i < n; i++) {
            // away from the 7FFFh/8000h edge: the traces step by SIGNED compares, and a target
            // across it walks the long way round (64K steps, past the emulator's step limit)
            let { x, y } = pickPos(rng, ctx.terrain)
            if (x > 0x7f00) x &= 0x3fff
            if (y > 0x7f00) y &= 0x3fff
            const state = rng.chance(0.7) ? rng.pick(FLYER_STATES) : rng.pick(states)
            // BALLOONER frames stay 0..10h in the game; past LemmState04FrameTable the original
            // reads code bytes (matching now that w.code is relocated, but not a game state)
            const si = makeLemming(h, rng, i, { state, x, y, frame: state === 4 ? rng.int(0x11) : undefined })
            // facing +-1 as in the game (a random facing word makes HANG GLIDER jump 2*dir per tick)
            h.cpu.write16(h.machine.sharedSeg, si + 4, rng.pick([1, 0xffff]))
            first ??= { x, y, state }
            if (rng.chance(0.1)) h.cpu.write16(h.machine.sharedSeg, h.lemmingSi(i), 0xffff)
          }
          h.cpu.write16(h.machine.sharedSeg, h.at.TotalReleased, n)
          // a fan around the first lemming; FanPower's high word 0 so no lemming can hit the
          // original's DIV overflow
          placeFan(h, rng, first.x, first.y, FAN_Y[first.state] ?? 5, { icarus: first.state === 49 })
          h.cpu.write16(h.machine.sharedSeg, h.at.FanPower + 2, 0)
        }
        realisticTick(h, rng)
        h.emuShared[h.at.ProcessBusy] = rng.int(256)
        return {}
      },
      js: (w) => ProcessLemmings(w),
      outcome: () => 'tick',
    })
    expect(res.outcomes.get('tick')).toBe(600)
  })
})
