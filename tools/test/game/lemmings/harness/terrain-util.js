/** Helpers for the terrain family's differential tests (states/terrain). */
import { makeLemming, pickPos } from './index.js'
import { L } from '../../../../src/game/lemmings/record.js'

/** Hub stub used by BlastNearbyLemmings while the hubs family has not registered it. */
export const CHAIN_IMPULSE_STUB = {
  in: ['si', 'cx', 'dx'],
  fn(m, { si, cx, dx }) { m.wr16(si + L.vx, cx); m.wr16(si + L.vy, dx) },
}

/** Lemming writers on the emulator side. */
export function writers(h) {
  const S = h.machine.sharedSeg
  return {
    w16: (off, v) => h.cpu.write16(S, off & 0xffff, v & 0xffff),
    w8: (off, v) => { h.emuShared[off & 0xffff] = v & 0xff },
    r16: (off) => h.cpu.read16(S, off & 0xffff),
  }
}

/**
 * A lemming in `state` near the ground (makeLemming), then `frame` (number or chooser) and a
 * random facing that is mostly +-1. Returns si.
 */
export function placeLemming(h, ctx, state, { frame, dirs = [1, 0xffff], fields } = {}) {
  const { rng } = ctx
  const { x, y } = pickPos(rng, ctx.terrain)
  const f = typeof frame === 'function' ? frame(rng) : frame
  const si = makeLemming(h, rng, rng.int(100), { state, x, y, frame: f ?? 'init', fields })
  const { w16 } = writers(h)
  w16(si + L.dir, rng.chance(0.97) ? rng.pick(dirs) : rng.int(0x10000))
  return si
}
