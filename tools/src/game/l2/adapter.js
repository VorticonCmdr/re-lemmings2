/**
 * Hands a set-up level to the lemming logic (tools/src/game/lemmings/world.js) without copying:
 * the world's shared segment, PMASK bitmap and far segments are views into the setup machine's
 * flat memory, so pointers stored by the setup (LemmingLoadList / Lemming.anim far pointers,
 * MAP.mapSeg, PMASK+6, BlockDataSeg ...) resolve to the same bytes, and whatever the lemming
 * routines write lands in the one address space.
 *
 * world.js needs nothing new for this: `createWorld` already takes `shared`, `pmask` and `far`
 * as Uint8Arrays. The only adaptation is `far`: the setup produces many far segments (every
 * VLEMMS animation is stored at its own seg:0 by LoadLemmingSection), so `far` is a Proxy that
 * returns the 64 KB view at any segment on demand. (If world.js ever wanted this natively, a
 * `memory` option - "flat Uint8Array, far segments are views into it" - would replace the
 * Proxy.)
 */
import { createWorld } from '../lemmings/world.js'

/** a `far` map whose every segment is a 64 KB view into flat memory */
export function farViews(m) {
  const views = new Map()
  return new Proxy({}, {
    get(_, key) {
      if (typeof key !== 'string' || !/^\d+$/.test(key)) return undefined
      const seg = +key
      if (!views.has(seg)) views.set(seg, m.segment(seg))
      return views.get(seg)
    },
    has: (_, key) => typeof key === 'string' && /^\d+$/.test(key),
  })
}

/**
 * @param {object} m  a set-up machine (setup.js setupLevel)
 * @param {object} [o]  registry / ext passed to createWorld
 */
export function createLevelWorld(m, { registry, ext } = {}) {
  const pmaskSeg = m.s16(m.at.PMASK + 6)
  return createWorld({
    at: m.at,
    code: m.layout.processCode,
    shared: m.segment(m.S),
    pmask: m.segment(pmaskSeg),
    far: farViews(m),
    registry,
    ext,
  })
}
