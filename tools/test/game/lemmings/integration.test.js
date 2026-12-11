// ProcessLemmings over many ticks with EVERY family registered and nothing of PROCESS stubbed
// (only the other modules' imports - AddBOB, PutBOBInBack, AnimateObject, ... - keep the
// harness stubs): the original and the JS world must stay identical tick after tick.
//
// Scenes are the ones the game can produce (gen.js realisticScene: level data inside
// CheckLemmingTerrainTriggers' tables, sane object slots/ropes/chains/globals), and lemmings are
// made the way the game makes them (gen.js spawnLemming: released, falling, maybe walking, then
// a skill click or a tick transition into a random state, all by the ORIGINAL code - never a
// forced state with random fields). The last test reports which of the 139 states and
// activations the JS entered and asserts every reachable one was.
import { describe, it, expect } from 'vitest'
import { setup, compareRoutine, spawnLemming, realisticTick, STATE_COUNT } from './harness/index.js'
import { paintCells } from './harness/slide-stubs.js'
import { ProcessLemmings } from '../../../src/game/lemmings/process.js'
import { L } from '../../../src/game/lemmings/record.js'

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
const TICKS = 500 // per seed
const SCENE_TICKS = 50 // ticks per scene (fresh level, terrain and lemmings)

/** Activations that take the triggering object in DI (and 138 the animation id in CL). */
const NEEDS_OBJECT = new Set([0x5c, 0x6e, 0x81, 0x82, 0x89, 0x8a])

/**
 * States no activation produces (SkillActivationTable aliases, PROCESS 0x7C15), so no lemming
 * is ever in them - their LemmStateDispatchTable entries are dead: 52, 55-63, 112-122, 126-128
 * (ActivateDefault66 -> 42h), 67-77 (ActivateState53 -> 35h), 81-91 (ActivateState80 -> 50h),
 * 96-106 (ActivateAttractor -> 6). No other code writes a state field (every `mov [si+10h], imm`
 * in PROCESS is an activation's own number; the two `mov [si+10h], ax` are the orphan
 * ActivateStyleState42h/6Fh, which nothing calls). All 139 activations are reachable: a class-8
 * trigger object transitions to any state number < 139 (CheckLemmingTerrainTriggers 0x56C).
 */
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i)
const UNREACHABLE_STATES = new Set([52, ...range(55, 63), ...range(67, 77), ...range(81, 91), ...range(96, 106), ...range(112, 122), 126, 127, 128])

/** States dispatched / activations entered by the JS world during the run (world.trace). */
const entered = { state: new Map(), activation: new Map() }

describe('ProcessLemmings integration (all families)', () => {
  const h = setup()
  h.world.trace = (kind, n) => entered[kind].set(n, (entered[kind].get(n) ?? 0) + 1)
  const S = h.machine.sharedSeg
  const r16 = (off) => h.cpu.read16(S, off)

  for (const seed of SEEDS) {
    it(`seed ${seed}: ${TICKS} ticks`, () => {
      let lastScene = null
      const res = compareRoutine(h, {
        routine: 'ProcessLemmings',
        far: true,
        realistic: true,
        cases: TICKS,
        sceneEvery: SCENE_TICKS,
        seed,
        setup: (ctx) => {
          const { rng } = ctx
          if (ctx.scene !== lastScene) {
            lastScene = ctx.scene
            const objects = ctx.scene.level.objects
            const classic = r16(h.at.CurrentStyle) === 0
            const n = rng.pick([10, 40, 100])
            const plan = []
            for (let i = 0; i < n; i++) {
              const { x, y } = ctx.terrain.pos(rng)
              let state = rng.chance(0.15) ? undefined : rng.chance(0.6) ? rng.int(52) : rng.int(STATE_COUNT)
              // Classic + BLOCKER: RebuildBlockerMap's wrapped scan reads the kernel stack
              // (original bug, misc/maps.js), whose live contents only the emulator has
              if (classic && state === 0x33) state = 0
              const regs = {}
              if (NEEDS_OBJECT.has(state)) {
                regs.di = objects.length ? rng.pick(objects) : h.at.ObjList
                regs.cx = rng.int(0x8b)
              }
              // KAYAK needs water under it (a pool of water cells; the sanitized map has few)
              if (state === 11 || (state === 12 && rng.chance(0.5))) {
                for (const dy of [0, 8]) paintCells(h, rng, x, y + dy, { sub: 1, from: -3, to: 3, p: 0.95 })
              }
              plan.push({ i, x, y, state, regs })
            }
            h.sync() // the spawns run on both sides (a differential test of the transitions too)
            for (const p of plan) spawnLemming(h, rng, p.i, { ...p, dual: true })
            expect(h.memDiff(), `spawning, scene at tick ${ctx.case}`).toBe('')
            const c = h.calls()
            expect(c.js, `spawning, scene at tick ${ctx.case}`).toEqual(c.emu)
            h.cpu.write16(S, h.at.TotalReleased, n)
            h.cpu.write16(S, h.at.TotalLemmings, n)
            h.emuShared[h.at.fNuke] = rng.chance(0.1) ? 1 : 0
            h.cpu.write16(S, h.at.pNextToNuke, h.at.Lemmings)
          }
          realisticTick(h, rng)
          return {}
        },
        js: (w) => ProcessLemmings(w),
        outcome: () => 'tick',
        context: () => h.diffs(4).map((d) => {
          const i = Math.floor((d.off - h.at.Lemmings) / 0x42)
          if (d.where !== 'shared' || i < 0 || i >= 100) return ''
          return `L${i}: state ${r16(h.lemmingSi(i) + L.state).toString(16)}/${h.world.rd16(h.lemmingSi(i) + L.state).toString(16)}`
        }).join(', '),
      })
      expect(res.outcomes.get('tick')).toBe(TICKS)
    })
  }

  it('coverage: every reachable state handler and activation was entered', () => {
    const all = [...Array(STATE_COUNT).keys()]
    const missedStates = all.filter((n) => !entered.state.has(n) && !UNREACHABLE_STATES.has(n))
    const missedActs = all.filter((n) => !entered.activation.has(n))
    const hist = [...entered.state].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(' ')
    console.log(`integration coverage: ${entered.state.size}/${STATE_COUNT - UNREACHABLE_STATES.size} reachable states dispatched, ` +
      `${entered.activation.size}/${STATE_COUNT} activations entered, ${[...entered.state.values()].reduce((a, b) => a + b, 0)} lemming-ticks\n  dispatches per state: ${hist}`)
    expect(missedStates, 'reachable states never dispatched').toEqual([])
    expect(missedActs, 'activations never entered').toEqual([])
    // and nothing outside: an unreachable state dispatched means a JS bug (or a wrong list)
    expect(all.filter((n) => entered.state.has(n) && UNREACHABLE_STATES.has(n))).toEqual([])
  })
})
