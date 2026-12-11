// The shared harness itself (generators, stubs, symbolic diffs, compareRoutine/coverage), on
// the core transcriptions. Also the worked example of "How to add a state" (README.md).
import { describe, it, expect } from 'vitest'
import {
  setup, compareRoutine, expectOutcomes, expectCoverage, makeRng, randomScene, makeLemming, pickPos, codeOffset,
} from './harness/index.js'
import { LemmState66Stunned } from '../../../src/game/lemmings/states/landing.js'
import { LemmStateWalk } from '../../../src/game/lemmings/states/walk.js'
import { DivertIfClimber, DivertIfRockClimber, DivertIfSlider, DivertIfSwimmer } from '../../../src/game/lemmings/transition.js'
import { GetCollision, GetPureCollision } from '../../../src/game/lemmings/imports.js'
import { L } from '../../../src/game/lemmings/record.js'

describe('harness', () => {
  const h = setup()

  // ---- the "How to add a state" example: one state handler, default setup
  it('LemmState66Stunned via compareRoutine: outcomes and full branch coverage', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState66Stunned', // PROCESS label (or code offset 0x7584)
      js: (w, { si }) => LemmState66Stunned(w, si),
      cases: 1500,
      // a lemming in state 42h at a random ground position, set up by the original activation;
      // then the per-state fields this handler branches on: frame and loop count ([22h] byte)
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(100), { state: 0x42, x, y, frame: rng.pick([0x15, 0x22, 8, rng.int(0x24)]) })
        h.emuShared[si + L.vx] = rng.pick([0, 1, 2, rng.int(256)])
        return { si }
      },
    })
    expectOutcomes(res, ['0', '40', '42'], 5) // -> walker, -> fall, still stunned
    expectCoverage(res)
  })

  it('LemmStateWalk via compareRoutine with a custom setup (abilities, turn flag)', () => {
    const res = compareRoutine(h, {
      routine: 'LemmStateWalk',
      cases: 2000,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(100), { state: 0, x, y })
        h.cpu.write16(h.machine.sharedSeg, si + L.flags, rng.pick([0, 0x40, 0x200, 0x2000, rng.int(0x10000)]))
        h.emuShared[si + L.vx] = rng.pick([0, 1])
        return { si }
      },
      js: (w, { si }) => LemmStateWalk(w, si),
    })
    expectOutcomes(res, ['0', '40', '29', '12', '6b'], 5)
    expectCoverage(res)
  })

  it('DivertIf* (0x3736/0x3745/0x37C7/0x37D6): abandon the caller when the ability bit is set', () => {
    for (const [routine, fn] of [['DivertIfRockClimber', DivertIfRockClimber], ['DivertIfClimber', DivertIfClimber], ['DivertIfSlider', DivertIfSlider], ['DivertIfSwimmer', DivertIfSwimmer]]) {
      const res = compareRoutine(h, {
        routine,
        abandons: true,
        cases: 300,
        sceneEvery: 100,
        state: 0,
        js: (w, { si }) => ({ abandoned: fn(w, si) }),
        outcome: (ctx, out) => (out.abandoned ? 'diverted' : 'returned'),
      })
      expectOutcomes(res, ['diverted', 'returned'], 10)
      expectCoverage(res)
    }
  })

  it('GetCollision / GetPureCollision (L2.RKO) on generated levels', () => {
    for (const [name, fn, outputs] of [['GetCollision', GetCollision, ['ax', 'bx', 'cx', 'dx', 'di', 'es']], ['GetPureCollision', GetPureCollision, ['ax', 'bx', 'cx', 'dx', 'di', 'es', 'cf']]]) {
      const res = compareRoutine(h, {
        routine: ['L2', codeOffset('L2', name)],
        cases: 1500,
        setup: ({ rng, scene }) => ({ cx: rng.int(scene.level.width), dx: rng.int(scene.level.height) }),
        js: (w, regs) => fn(w, regs),
        outputs,
        outcome: (ctx) => {
          const cls = (h.cpu.ax & 0xffff)
          return name === 'GetPureCollision' ? `cf${h.cpu.cf}:${cls}` : `class${(cls & 0x1800) >> 11}`
        },
      })
      if (name === 'GetCollision') expectOutcomes(res, ['class0', 'class1', 'class2', 'class3'], 20)
      else expectOutcomes(res, ['cf0:0', 'cf0:1', 'cf0:3', 'cf1:0', 'cf1:1', 'cf1:2'], 10)
    }
  })

  it('makeLemming: activations set the per-state fields', () => {
    const rng = makeRng(77)
    const { terrain } = randomScene(h, rng)
    let parachutes = 0
    for (let i = 0; i < 200; i++) {
      const { x, y } = pickPos(rng, terrain)
      const si = makeLemming(h, rng, i % 100, { state: 0x28, x, y, frame: 'init' })
      expect(h.cpu.read16(h.machine.sharedSeg, si + L.state)).toBe(0x28)
      const vx = h.cpu.read16(h.machine.sharedSeg, si + L.vx)
      if (vx === 0x7d0 || vx === 0xf830) parachutes++
    }
    expect(parachutes).toBe(200) // ActivateParachuter always accepts on a tick
  })

  it('memory diffs name the byte (struct fields, ObjList records, ChainBase, PMASK)', () => {
    const rng = makeRng(5)
    const { level } = randomScene(h, rng)
    h.sync()
    expect(h.diffs()).toEqual([])
    const cases = [
      [h.lemmingSi(3) + L.y, 'Lemmings[3].y'],
      [h.lemmingSi(99) + L.anim + 3, 'Lemmings[99].anim+3'],
      [h.at.ObjSlots + 0x20 + 0x1a, 'ObjSlots[1].state'],
      [h.at.ChainBase + 0x146 + 0x38 + 0x1e + 0x1c, 'ChainBase[1].segs[1].lemming'],
      [h.at.TransitionCategory, 'TransitionCategory'],
    ]
    if (level.objects.length) cases.push([level.objects[0] + 4, `ObjList#0(${level.objects[0].toString(16)}).objType`])
    for (const [off, name] of cases) {
      h.world.shared[off] ^= 1
      expect(h.diffs()[0]?.name).toBe(name)
      h.world.shared[off] ^= 1
    }
    h.world.pmask[0x123] ^= 0x10
    expect(h.diffs()[0].where).toBe('PMASK')
  })
})
