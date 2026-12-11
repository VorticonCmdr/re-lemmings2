// Family "projectile": ProcessLemmings over many ticks with lemmings in the projectile states
// (5, 16, 26, 27, 33, 37, 45) next to walkers/fallers - the same check as integration.test.js,
// narrowed to this family. Exercises the state handlers with the real dispatch registers (the
// ARCHER's phase-0 aim reads ProcessLemmings' CX/DX) and the states they lead to.
import { describe, it, expect } from 'vitest'
import { setup, realisticTick, compareRoutine, makeLemming, pickPos } from './harness/index.js'
import { OS, slotOf, randomInput, w16 } from './harness/projectile-stubs.js'
import { ProcessLemmings } from '../../../src/game/lemmings/process.js'
import { L } from '../../../src/game/lemmings/record.js'

const STATES = [5, 16, 26, 27, 33, 37, 45]
const OTHERS = [0, 0x40, 0x42]

describe('projectile family in ProcessLemmings', () => {
  const h = setup()
  it('multi-tick runs over the projectile states', () => {
    const ticks = 25
    let lastScene = null
    const S = () => h.machine.sharedSeg
    const res = compareRoutine(h, {
      routine: 'ProcessLemmings',
      far: true,
      realistic: true, // level data the game can produce (CheckLemmingTerrainTriggers runs for real)
      stubStates: true,
      cases: 300,
      sceneEvery: ticks,
      setup: (ctx) => {
        const { rng } = ctx
        if (ctx.scene !== lastScene) {
          lastScene = ctx.scene
          for (let k = 0; k < 10; k++) w16(h, slotOf(h, k) + OS.state, rng.chance(0.8) ? 0 : 4)
          for (let k = 0; k < 2; k++) w16(h, h.at.RopeSlots + k * 0x10e, 0)
          const n = rng.pick([1, 10, 40])
          for (let i = 0; i < n; i++) {
            const { x, y } = pickPos(rng, ctx.terrain)
            const state = rng.pick([...STATES, ...STATES, ...OTHERS])
            for (let k = 0; k < 2; k++) h.emuShared[h.at.SkillCooldownFlags + k] = 1
            const si = makeLemming(h, rng, i, { state, x, y, frame: 'init' })
            // makeLemming forces the state with random fields when the activation refuses (no
            // free slot): give such lemmings what the activation would have set up
            if (state === 5 && (h.cpu.read16(S(), si + L.vy) & 0xfff9) !== 0) w16(h, si + L.vy, 0)
            if (state === 45 && (h.cpu.read16(S(), si + L.vy) & 0xfff9) !== 0) w16(h, si + L.vy, 0)
            if (state === 16 || state === 27 || state === 37) {
              const vx = h.cpu.read16(S(), si + L.vx)
              if ((vx - h.at.ObjSlots) % 0x20 !== 0 || vx < h.at.ObjSlots || vx >= h.at.ObjSlots + 0x140) {
                const di = slotOf(h, rng.int(10))
                w16(h, si + L.vx, di)
                w16(h, di + OS.state, 1)
              }
            }
            if (state === 37) w16(h, h.cpu.read16(S(), si + L.vx) + OS.objType, 5)
            if (rng.chance(0.1)) w16(h, h.lemmingSi(i), 0xffff)
          }
          w16(h, h.at.TotalReleased, n)
        }
        const { x, y } = pickPos(rng, ctx.terrain)
        randomInput(h, rng, x, y)
        realisticTick(h, rng)
        h.emuShared[h.at.ProcessBusy] = rng.int(256)
        return {}
      },
      js: (w) => ProcessLemmings(w),
      outcome: () => 'tick',
      context: () => h.diffs(4).map((d) => { const i = Math.floor((d.off - h.at.Lemmings) / 0x42); return `L${i}: state ${h.cpu.read16(S(), h.lemmingSi(i) + L.state).toString(16)}/${h.world.rd16(h.lemmingSi(i) + L.state).toString(16)}` }).join(', '),
    })
    expect(res.outcomes.get('tick')).toBe(300)
  })
})
