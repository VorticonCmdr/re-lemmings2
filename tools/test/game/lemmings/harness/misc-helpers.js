/** Small helpers for the family-misc differential tests (writes go to the EMULATOR's memory). */
import { L } from '../../../../src/game/lemmings/record.js'
import { pickPos } from './gen.js'
import { MISC_HUBS } from '../../../../src/game/lemmings/states/misc.js'
import { buildRegistry } from '../../../../src/game/lemmings/registry.js'
import { FAMILIES } from '../../../../src/game/lemmings/families.js'
import { activationStub, stateStub, STD_STUBS } from './machine.js'

export function miscHelpers(h) {
  const S = h.machine.sharedSeg
  const w16 = (off, v) => h.cpu.write16(S, off & 0xffff, v & 0xffff)
  const r16 = (off) => h.cpu.read16(S, off & 0xffff)
  const w8 = (off, v) => { h.emuShared[off & 0xffff] = v & 0xff }
  const r8 = (off) => h.emuShared[off & 0xffff]
  /** frame count of the lemming's animation (word 0 at Lemming.anim) */
  const frameCount = (si) => h.cpu.read16(r16(si + L.anim + 2), r16(si + L.anim))
  /** a frame near the end of the animation, or a random one */
  const pickFrame = (rng, si, extra = []) => {
    const n = frameCount(si) & 0xff
    return rng.pick([(n - 1) & 0xff, n, (n - 2) & 0xff, rng.int(256), rng.int(24), ...extra])
  }
  /** a pointer to a level object record (ObjList), or into the ObjList area */
  const objectPtr = (rng, scene) => (scene.level?.objects?.length && rng.chance(0.8) ? rng.pick(scene.level.objects) : h.at.ObjList + rng.int(0x100) * 2)
  /**
   * pickPos with x kept below 8000h (real level widths) except for a few left-edge wraps:
   * StampAttractorZone walks ~64K cells on the original for x in 8080h..FF70h (see maps.js),
   * far too slow on the emulator for thousands of cases.
   */
  const attractorPos = (rng, terrain) => {
    const p = pickPos(rng, terrain)
    if (p.x >= 0x8000) p.x = rng.chance(0.1) ? rng.range(0xff71, 0xffff) : p.x & 0x7fff
    return p
  }
  /** all TotalReleased records: x sane for attractors (RestampAllAttractors walks them all) */
  const sanitizeLemmings = (rng, terrain) => {
    for (let i = 0; i < 100; i++) {
      const si = h.lemmingSi(i)
      const x = r16(si + L.x)
      if (x !== 0xffff && x >= 0x8000) w16(si + L.x, attractorPos(rng, terrain).x)
    }
  }
  return { attractorPos, sanitizeLemmings, w16, r16, w8, r8, frameCount, pickFrame, objectPtr }
}

/**
 * Runs fn with the family's hubs (states/misc.js MISC_HUBS, which the harness stubs by default
 * while unregistered) live on both sides: fn receives the `stubs` object (`false` = real code)
 * to pass to compareRoutine. Registered hubs run from the registry; unregistered ones (a test's
 * reduced registry) get the transcription through w.ext.
 */
export function withMiscHubs(h, fn, names = Object.keys(MISC_HUBS)) {
  const stubs = {}
  const set = []
  for (const n of names) {
    stubs[n] = false
    if (h.world.registry.routines.has(n)) continue
    if (Object.prototype.hasOwnProperty.call(h.world.ext, n)) throw new Error(`ext ${n} already set`)
    h.world.ext[n] = MISC_HUBS[n]
    set.push(n)
  }
  try { return fn(stubs) } finally { for (const n of set) delete h.world.ext[n] }
}

/**
 * Runs fn(stubs) isolated from the other families' work in progress: the JS world gets a
 * registry of core + misc + hubs only, every other family's state handler and activation is
 * stubbed on both sides (harness stubs), and the hubs' STD_STUBS routines stay stubbed.
 * Pass `stubs` on to compareRoutine (merged with `extra`).
 */
export function isolated(h, fn, extra = {}) {
  const famOf = (k) => h.registry.owner.get(k)
  const own = ['core', 'misc']
  const stubs = {}
  for (let n = 0; n < 139; n++) {
    const fa = famOf(`activation:${n}`)
    if (fa && !own.includes(fa)) stubs[`Activate_${n}`] = activationStub(n)
    const fs = famOf(`state:${n}`)
    if (fs && !own.includes(fs)) stubs[`LemmState_${n}`] = stateStub()
  }
  for (const n of ['CheckLemmingTerrainTriggers', 'ProcessObjSlots', 'CheckProjectilesVsBalloons', 'NukeNextLemming']) stubs[n] = STD_STUBS[n]
  const saved = h.world.registry
  h.world.registry = buildRegistry(FAMILIES.filter((f) => [...own, 'hubs'].includes(f.name)))
  try { return fn({ ...stubs, ...extra }) } finally { h.world.registry = saved }
}
