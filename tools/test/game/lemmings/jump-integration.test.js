// Family "jump": ProcessLemmings over many ticks with lemmings in the jump states (and the core
// walk/fall/stunned states they lead to). The same check as
// integration.test.js, narrowed to this family so it stays meaningful while other families'
// states are in flux (states entered from them run as registered).
import { describe, it, expect } from 'vitest'
import { setup, realisticTick, compareRoutine, makeLemming, pickPos } from './harness/index.js'
import { jumpStubs } from './harness/jump-hubs.js'
import { ProcessLemmings } from '../../../src/game/lemmings/process.js'
import { L } from '../../../src/game/lemmings/record.js'

const JUMP_STATES = [1, 2, 9, 32, 35, 44, 65, 92, 110, 131, 132, 133, 134]
const OTHERS = [0, 0x40, 0x42, 0x5e]

describe('jump family in ProcessLemmings', () => {
  const h = setup()
  it('multi-tick runs over the jump states', () => {
    // (states the jump states lead to run as registered; a test could stub one by name,
    // `LemmState_<n>`, which w.ext resolves before the registry)
    const stubs = jumpStubs(h)
    const ticks = 20
    let lastScene = null
    const res = compareRoutine(h, {
      routine: 'ProcessLemmings',
      far: true,
      realistic: true, // level data the game can produce (CheckLemmingTerrainTriggers runs for real)
      stubStates: true,
      stubs,
      cases: 600,
      sceneEvery: ticks,
      setup: (ctx) => {
        const { rng } = ctx
        if (ctx.scene !== lastScene) {
          lastScene = ctx.scene
          const n = rng.pick([1, 10, 40, 100])
          const obj = h.lemmingSi(99)
          for (let i = 0; i < n; i++) {
            const { x, y } = pickPos(rng, ctx.terrain)
            const state = rng.pick([...JUMP_STATES, ...JUMP_STATES, ...OTHERS])
            const si = makeLemming(h, rng, i, { state, x, y, frame: 'init' })
            // makeLemming forces the state with random fields when the activation goes elsewhere
            // (ActivateJumper without headroom -> 41h, ...): put the cursors back into their
            // tables (past them the original reads code bytes - a path the game never takes)
            const S = h.machine.sharedSeg
            if (state === 1) h.cpu.write16(S, si + L.scratch2C, rng.range(-1, 5) & 0xffff)
            if (state === 35) h.cpu.write16(S, si + L.scratch2C, rng.int(13))
            if (state === 44) h.cpu.write16(S, si + L.scratch2C, rng.range(-1, 6) & 0xffff)
            if (state === 134) h.cpu.write16(S, si + L.scratch2E, rng.range(-1, 5) & 0xffff)
            if (state === 32) h.cpu.write16(S, si + L.vx, rng.int(0x37) * 8)
            if (![32, 131, 132].includes(state)) { // |v| <= 8 as in play (else SpeedToFrameTable is overrun)
              h.cpu.write16(h.machine.sharedSeg, si + L.vx, rng.range(-8, 8) & 0xffff)
              h.cpu.write16(h.machine.sharedSeg, si + L.vy, rng.range(-8, 8) & 0xffff)
            }
            if (state === 92 || state === 110) { // a launcher object (slot 99's bytes)
              h.cpu.write16(h.machine.sharedSeg, si + L.scratch2C, obj)
              h.cpu.write16(h.machine.sharedSeg, obj + 8, obj + 0x10)
            }
            if (rng.chance(0.1)) h.cpu.write16(h.machine.sharedSeg, h.lemmingSi(i), 0xffff)
          }
          h.cpu.write16(h.machine.sharedSeg, h.at.TotalReleased, Math.min(n, 99))
        }
        realisticTick(h, rng)
        h.emuShared[h.at.ProcessBusy] = rng.int(256)
        return {}
      },
      js: (w) => ProcessLemmings(w),
      outcome: () => 'tick',
      context: () => h.diffs(4).map((d) => { const i = Math.floor((d.off - h.at.Lemmings) / 0x42); return `L${i}: state ${h.cpu.read16(h.machine.sharedSeg, h.lemmingSi(i) + L.state).toString(16)}/${h.world.rd16(h.lemmingSi(i) + L.state).toString(16)} flags ${h.world.rd16(h.lemmingSi(i) + L.flags).toString(16)}` }).join(', '),
    })
    expect(res.outcomes.get('tick')).toBe(600)
  })
})
