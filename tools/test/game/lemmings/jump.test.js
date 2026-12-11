// Family "jump": state handlers vs. the original (differential, compareRoutine). Hub routines
// run as registered (harness/jump-hubs.js keeps oracles for any that a test registry lacks).
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, pickPos } from './harness/index.js'
import { jumpStubs } from './harness/jump-hubs.js'
import { L } from '../../../src/game/lemmings/record.js'
import { LemmState01AnimDispatch } from '../../../src/game/lemmings/states/jump/jumper.js'
import { LemmState02ProbeTransition } from '../../../src/game/lemmings/states/jump/runner.js'
import { LemmState09ShortWait, LemmState134HopAirborne } from '../../../src/game/lemmings/states/jump/hopper.js'
import { LemmState32ArcMove } from '../../../src/game/lemmings/states/jump/vaulter.js'
import { LemmState35 } from '../../../src/game/lemmings/states/jump/diver.js'
import { LemmState44ShimmierObjectInteract } from '../../../src/game/lemmings/states/jump/shimmier.js'
import { LemmState65Ballistic } from '../../../src/game/lemmings/states/jump/ballistic.js'
import { LemmState92LauncherRight, LemmState110LauncherLeft } from '../../../src/game/lemmings/states/jump/launchers.js'
import { LemmState131Hop, LemmState132HangFromCeiling, LemmState133CeilingBump } from '../../../src/game/lemmings/states/jump/hang.js'

describe('jump family states', () => {
  const h = setup()
  const W = (off, v) => h.cpu.write16(h.machine.sharedSeg, off & 0xffff, v & 0xffff)
  const B = (off, v) => { h.emuShared[off & 0xffff] = v & 0xff }
  const R = (off) => h.cpu.read16(h.machine.sharedSeg, off & 0xffff)
  const small = (rng, n) => (rng.range(-n, n) & 0xffff)

  /** a lemming in `state` in the air or on the ground, with a ballistic velocity */
  function flyer(rng, terrain, state, { frame } = {}) {
    const { x, y } = pickPos(rng, terrain)
    const yy = rng.chance(0.5) ? (y - rng.int(24)) & 0xffff : y
    const si = makeLemming(h, rng, rng.int(99), { state, x, y: yy, frame })
    // |v| <= 8 as ApplyChainReleaseImpulse/LemmingBallisticStep keep it (larger |vy| makes the
    // hub read SpeedToFrameTable past its end, into relocated code bytes)
    W(si + L.vx, small(rng, 8))
    W(si + L.vy, small(rng, 8))
    B(si + L.xDecay, rng.int(8))
    B(si + L.gravTimer, rng.int(8))
    W(si + L.fallDist, rng.pick([0, 5, 0x27, 0x28, 0x3f, 0x40, 0x41, 0x63, 0x64, 0x90, rng.int(0x80), rng.int(0x10000)]))
    abilities(rng, si)
    return si
  }

  /** ability bits: often exactly one of the diverting ones */
  const abilities = (rng, si) => {
    if (rng.chance(0.5)) W(si + L.flags, rng.pick([0, 0x40, 0x200, 0x1000, 0x2000, 0x2040, 0x100, 0x400, 0x1400]))
  }

  const run = (o) => compareRoutine(h, { stubs: jumpStubs(h, o.extraStubs), ...o })

  it('LemmState01AnimDispatch (state 1, 0x4F11): flight, chain, head/feet hit, landings, bounce', () => {
    const res = run({
      routine: 'LemmState01AnimDispatch',
      js: (w, { si }) => LemmState01AnimDispatch(w, si),
      cases: 2500,
      // the harness chain stub "finds" a segment for some positions (state 4Fh reached)
      extraStubs: { FindChainSegmentAtLemming: true, PlaceLemmingOnChainSegment: true },
      setup: ({ rng, terrain }) => {
        const si = flyer(rng, terrain, 1)
        W(si + L.scratch2C, rng.range(-1, 8)) // never past the sequence end in play (and cs: reads past it hit relocated code)
        return { si }
      },
    })
    expectOutcomes(res, ['1', '0', '41', '42', '5e', '4f', '12', '29'], 3)
    expectOutcomes(res, ['2a'], 1) // ActivateRockClimber mostly refuses (needs a climbable column)
    expectCoverage(res, { allowMissed: [0x4f83, 0x4f88] }) // unreferenced (see the asm header)
  })

  it('LemmState02ProbeTransition (state 2, 0x5059): run, triggers, wall, turn, leap', () => {
    const res = run({
      routine: 'LemmState02ProbeTransition',
      js: (w, { si }) => LemmState02ProbeTransition(w, si),
      cases: 2500,
      extraStubs: {
        CheckLemmingTerrainTriggers: {
          in: ['si'],
          fn(m, { si }) {
            const y = m.rd16(si + L.y)
            if ((y & 7) === 3) m.wr16(si + L.x, 0xffff)
            else if ((y & 7) === 5) m.wr16(si + L.state, 0x40)
          },
        },
      },
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(99), { state: 2, x, y })
        B(si + L.vx, rng.pick([0, 1, rng.int(256)]))
        abilities(rng, si)
        return { si }
      },
    })
    expectOutcomes(res, ['2', '12', '6b', '29', '1', '41', '40', 'removed'], 3)
    expectOutcomes(res, ['2a'], 1)
    expectCoverage(res)
  })

  it('LemmState09ShortWait (state 9, 0x53DC): crouch, fall, hop', () => {
    const res = run({
      routine: 'LemmState09ShortWait',
      js: (w, { si }) => LemmState09ShortWait(w, si),
      cases: 1000,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        return { si: makeLemming(h, rng, rng.int(99), { state: 9, x, y, frame: rng.pick([0, 1, 2, 3, 0x7f, 0x80, rng.int(256)]) }) }
      },
    })
    expectOutcomes(res, ['9', '40', '86'], 5)
    expectCoverage(res)
  })

  it('LemmState32ArcMove (state 32, 0x488A): run-up, pole plant, vault, launch', () => {
    const res = run({
      routine: 'LemmState32ArcMove',
      js: (w, { si }) => LemmState32ArcMove(w, si),
      cases: 3000,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(99), { state: 0x20, x, y })
        const vx = rng.chance(0.25) ? rng.pick([0x98, 0x98, 0xb0, 0xc0, 0xc8, 0x1b0, 0x1b0, 0x1b8, 0xe0, 0xe8]) : rng.int(0x38) * 8
        W(si + L.vx, vx) // table offsets only
        B(si + L.scratch2A + 1, rng.chance(0.4) ? 0x80 | rng.int(0x20) : rng.int(0x80))
        return { si }
      },
    })
    expectOutcomes(res, ['20', '0', '6c', '41'], 5)
    // 0x49A5 (`mov cx,2` for a zero x step at vx <= E0h) is dead with this table: every record
    // with a zero x step lies in the run-up (vx < C0h), where the traced move is (0, 0) and so
    // can never be blocked, and the pole-hit path launches only from vx >= C8h (x step 2).
    expectCoverage(res, { allowMissed: [0x49a5] })
  })

  it('LemmState35 (state 35, 0x6D2C): dive, bounce, landing', () => {
    const res = run({
      routine: 'LemmState35',
      js: (w, { si }) => LemmState35(w, si),
      cases: 2000,
      setup: ({ rng, terrain }) => {
        const si = flyer(rng, terrain, 0x23, { frame: rng.int(10) })
        W(si + L.scratch2C, rng.int(rng.chance(0.5) ? 16 : 13))
        return { si }
      },
    })
    expectOutcomes(res, ['23', '41', '42', '5e'], 5)
    expectCoverage(res)
  })

  it('LemmState44ShimmierObjectInteract (state 44, 0x71E3): jump, grip, shimmy, drop, climb', () => {
    const res = run({
      routine: 'LemmState44ShimmierObjectInteract',
      js: (w, { si }) => LemmState44ShimmierObjectInteract(w, si),
      cases: 4000,
      setup: ({ rng, terrain }) => {
        const hanging = rng.chance(0.6)
        const si = flyer(rng, terrain, 0x2c, { frame: hanging ? rng.range(5, 0x18) : rng.pick([0, 1, 2, 3, 4, 0x80, 0xff]) })
        if (hanging) { // hanging under a ceiling: put the hand-hold 8..12 px above the feet
          const x = R(si + L.x)
          const y = R(si + L.y)
          const stride = R(h.at.PMASK)
          const ceil = (y - rng.range(7, 13)) & 0xffff
          for (let k = -3; k < 6; k++) {
            if (rng.chance(0.15)) continue
            const px = (x + k) & 0xffff
            const yy = (ceil - (rng.chance(0.3) ? rng.int(3) : 0)) & 0xffff
            const thick = rng.chance(0.2) ? rng.range(1, 5) : 1
            for (let t = 0; t < thick; t++) h.emuPmask[(stride * ((yy + t) & 0xffff) + (px >>> 3)) & 0xffff] |= 0x80 >> (px & 7)
          }
        }
        W(si + L.scratch2C, rng.range(-1, 12))
        W(si + L.scratch2E, rng.pick([0xffff, 0, 1, 2, 3, rng.int(0x10000)]))
        return { si }
      },
    })
    expectOutcomes(res, ['2c', '0', '41', '42', '5e', '84', '85', '29'], 3)
    // 0x73AF: phases 0-4 of the jump table (frame >= 5 there). 0x729E / 0x732B (`jmp loc_72B2`
    // when y-9, y-8 AND y-7 ahead are solid) are dead: the ScanColumnUpForTerrain just before
    // tests y..y-7 of the same column and already branched away on a solid y-7.
    expectCoverage(res, { allowMissed: [0x73af, 0x729e, 0x732b] })
  })

  it('LemmState65Ballistic (state 65, 0x7488): flight, floater/parachute, head/feet hit, bounce', () => {
    const res = run({
      routine: 'LemmState65Ballistic',
      js: (w, { si }) => LemmState65Ballistic(w, si),
      cases: 3000,
      scene: { terrain: 'noise' }, // odd hit geometries for the feet-hit tail (step back)
      setup: ({ rng, terrain }) => ({ si: flyer(rng, terrain, 0x41) }),
    })
    expectOutcomes(res, ['41', '16', '28', '40', '42', '5e'], 3)
    expectCoverage(res)
  })

  /** a launcher object for states 92/110: scratch2C -> record whose +8 -> {x, y, ?, state} */
  function launcher(rng, terrain, si, state) {
    const base = h.lemmingSi(99)
    const pos = base + 0x10
    W(si + L.scratch2C, base)
    W(base + 8, pos)
    const { x, y } = pickPos(rng, terrain)
    W(pos, (x - 8 - rng.int(20)) & 0xffff)
    W(pos + 2, (y - 0x18 + rng.range(-4, 4)) & 0xffff)
    W(pos + 6, rng.chance(0.5) ? 5 : rng.int(8))
    void state
  }

  it('LemmState92LauncherRight (state 92, 0x3D87): ride, wait, launch, flight, landing', () => {
    const res = run({
      routine: 'LemmState92LauncherRight',
      js: (w, { si }) => LemmState92LauncherRight(w, si),
      cases: 3000,
      setup: ({ rng, terrain }) => {
        const frame = rng.pick([rng.int(0x2c), 0x2b, 0x2c, 0x2c, 0x2d, 0x2d, 0x2d, rng.range(0x2e, 0x34), 0x34, 0x34, rng.range(0x35, 0x7f)])
        const si = flyer(rng, terrain, 0x5c, { frame })
        W(si + L.dir, rng.pick([1, 0xffff]))
        launcher(rng, terrain, si)
        return { si }
      },
    })
    expectOutcomes(res, ['5c', '41', '42', '5e'], 5)
    expectCoverage(res)
  })

  it('LemmState110LauncherLeft (state 110, 0x3F11): ride and fling', () => {
    const res = run({
      routine: 'LemmState110LauncherLeft',
      js: (w, { si }) => LemmState110LauncherLeft(w, si),
      cases: 1000,
      setup: ({ rng, terrain }) => {
        const si = flyer(rng, terrain, 0x6e, { frame: rng.pick([rng.int(0x39), 0x38, 0x38]) })
        launcher(rng, terrain, si)
        return { si }
      },
    })
    expectOutcomes(res, ['6e', '41'], 5)
    expectCoverage(res)
  })

  it('LemmState131Hop (state 131, 0x3C39)', () => {
    const res = run({
      routine: 'LemmState131Hop',
      js: (w, { si }) => LemmState131Hop(w, si),
      cases: 1000,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(99), { state: 0x83, x, y, frame: rng.pick([rng.int(0x0e), 2, 0x0c, 0x80, rng.range(0x0d, 0x7f)]) })
        W(si + L.vx, rng.pick([0, 0, 1, 0x100, rng.int(0x10000)]))
        return { si }
      },
    })
    expectOutcomes(res, ['83', '0'], 5)
    expectCoverage(res)
  })

  it('LemmState132HangFromCeiling (state 132, 0x3C7A)', () => {
    const res = run({
      routine: 'LemmState132HangFromCeiling',
      js: (w, { si }) => LemmState132HangFromCeiling(w, si),
      cases: 2000,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(99), { state: 0x84, x, y, frame: rng.pick([rng.int(8), 7, 7, 0x80, rng.int(256)]) })
        W(si + L.vx, rng.pick([1, 1, 2, 0, rng.int(0x10000)]))
        if (rng.chance(0.5)) { // a ceiling 9..10 px up
          const stride = R(h.at.PMASK)
          const cy = (y - rng.range(9, 11)) & 0xffff
          for (let k = -2; k < 3; k++) { const px = (x + k) & 0xffff; h.emuPmask[(stride * cy + (px >>> 3)) & 0xffff] |= 0x80 >> (px & 7) }
        }
        return { si }
      },
    })
    expectOutcomes(res, ['84', '0', '40'], 5)
    expectCoverage(res)
  })

  it('LemmState133CeilingBump (state 133, 0x3CDF)', () => {
    const res = run({
      routine: 'LemmState133CeilingBump',
      js: (w, { si }) => LemmState133CeilingBump(w, si),
      cases: 1500,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(99), { state: 0x85, x, y, frame: rng.pick([rng.int(6), 4, 5, 0x80, rng.int(256)]) })
        if (rng.chance(0.6)) {
          const stride = R(h.at.PMASK)
          const cy = (y - 9) & 0xffff
          h.emuPmask[(stride * cy + (x >>> 3)) & 0xffff] |= 0x80 >> (x & 7)
        }
        abilities(rng, si)
        return { si }
      },
    })
    expectOutcomes(res, ['85', '40', '12'], 5)
    expectOutcomes(res, ['2a'], 1)
    expectCoverage(res)
  })

  it('LemmState134HopAirborne (state 134, 0x5414): hop, land, bounce', () => {
    const res = run({
      routine: 'LemmState134HopAirborne',
      js: (w, { si }) => LemmState134HopAirborne(w, si),
      cases: 2500,
      setup: ({ rng, terrain }) => {
        const si = flyer(rng, terrain, 0x86)
        W(si + L.scratch2E, rng.range(-1, 5))
        return { si }
      },
    })
    // no '42': a landing goes to loc_7572 only when fallDist > 63h (signed), where loc_7572
    // always picks 5Eh - a hopper is never stunned, a hard landing is always a splat
    expectOutcomes(res, ['86', '9', '41', '5e', '12', '2a', '29'], 3)
    expectCoverage(res, { allowMissed: [0x7578, 0x757b] }) // loc_7572's 42h branch, see above
  })
})
