// Hubs in the tick loop: ProcessLemmings over core states with the hubs' entry points
// (CheckLemmingTerrainTriggers, ProcessObjSlots, CheckProjectilesVsBalloons, NukeNextLemming)
// running for real on both sides, on level/slot data inside the game's ranges (realistic scenes
// plus this family's harness/hubs-gen.js sanitizers).
// Other families' states and activations are left out (stubbed) so that a failure here is ours.
import { describe, it, expect } from 'vitest'
import { setup, realisticTick, compareRoutine, makeLemming, pickPos } from './harness/index.js'
import { sanitizeLevel, sanitizeObjects, sanitizeSlots, fixRopes } from './harness/hubs-gen.js'
import { ProcessLemmings } from '../../../src/game/lemmings/process.js'

describe('hubs: ProcessLemmings integration (core + hubs)', () => {
  const h = setup()
  const reg = h.registry // the cached registry of THIS test file's module graph (vitest isolates files)
  for (const [key, fam] of [...reg.owner]) {
    if (fam === 'hubs' || fam === 'core') continue
    const [kind, n] = key.split(':')
    if (kind === 'state') reg.states.delete(+n)
    if (kind === 'activation') reg.activations.delete(+n)
  }

  for (const seed of [1, 2]) {
    it(`multi-tick run, seed ${seed}`, () => {
      const states = [0, 0, 0x40, 0x42, 4, 0x41, 1, 0x10, 0x18, 0x0c, 0x5d]
      let lastScene = null
      const res = compareRoutine(h, {
        routine: 'ProcessLemmings',
        far: true,
      realistic: true, // level data the game can produce (CheckLemmingTerrainTriggers runs for real)
        stubStates: true,
        cases: 500,
        sceneEvery: 20,
        seed,
        setup: (ctx) => {
          const { rng } = ctx
          if (ctx.scene !== lastScene) {
            lastScene = ctx.scene
            sanitizeLevel(h, rng)
            sanitizeSlots(h, rng)
            const n = rng.pick([1, 10, 40, 100])
            for (let i = 0; i < n; i++) {
              const { x, y } = pickPos(rng, ctx.terrain)
              makeLemming(h, rng, i, { state: rng.pick(states), x, y })
            }
            h.cpu.write16(h.machine.sharedSeg, h.at.TotalReleased, n)
            h.emuShared[h.at.fNuke] = rng.chance(0.2) ? 1 : 0
            h.cpu.write16(h.machine.sharedSeg, h.at.pNextToNuke, h.at.Lemmings + 0x42 * rng.int(n)) // InitProcess resets it
          }
          sanitizeObjects(h, rng)
          fixRopes(h)
          realisticTick(h, rng)
        h.emuShared[h.at.ProcessBusy] = rng.int(256)
          return {}
        },
        js: (w) => ProcessLemmings(w),
        outcome: () => 'tick',
      })
      expect(res.outcomes.get('tick')).toBe(500)
    })
  }
})
