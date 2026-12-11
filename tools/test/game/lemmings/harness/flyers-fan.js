/**
 * Family "flyers" test helpers: a fan (world cursor + FanPower) placed around a lemming, so the
 * FanDrift* routines take every path - out of the 7Fh box, guard refused, force applied - without
 * hitting the original's DIV overflow (#DE: FanPower high word >= |d|^2+1), which would crash the
 * game and stop the emulator. Writes the EMULATOR's memory (h.sync() copies it).
 */
import { SHARED_SEG } from './machine.js'
import { ByteVectorLength } from '../../../../src/game/lemmings/states/flyers/math.js'

const s16 = (v) => (v << 16) >> 16

/** The probe point's y offset per FanDrift routine. */
export const FAN_Y_OFFSET = {
  FanDriftBallooner: 0x14, FanDriftMagicCarpet: 2, FanDriftJetPack: 5, FanDriftIcarusWings: 6,
  FanDriftHangGlider: 2, FanDriftTwister: 5, FanDriftParachuter: 0x10, FanDriftSurfer: 8,
}

/**
 * Puts the world cursor (CURSOR+4/+6) near (x, y - yOff) and picks FanPower (dword at
 * FanPower, high word at FanPower+2). Returns the path the FanDrift routine will take:
 * 'out' | 'zero' | 'force'. `icarus`: FanDriftIcarusWings' guard (low word != 0 always divides).
 */
export function placeFan(h, rng, x, y, yOff, { icarus = false, out = 0.15 } = {}) {
  const w16 = (off, v) => h.cpu.write16(SHARED_SEG, off, v & 0xffff)
  const C = h.at.CURSOR
  const py = (y - yOff) & 0xffff
  const near = rng.pick([4, 16, 0x40, 0x7e, 0x80])
  let cx = (x - rng.range(-near, near)) & 0xffff
  let cy = (py - rng.range(-near, near)) & 0xffff
  if (rng.chance(out)) {
    cx = rng.int(0x10000)
    cy = rng.int(0x10000)
  }
  if (rng.chance(0.03)) cx = (x - rng.pick([0x7f, -0x7f, 0x80, -0x80, 0x8000])) & 0xffff // box edges, -8000h quirk
  if (rng.chance(0.03)) cy = (py - rng.pick([0x7e, -0x7e, 0x7f, -0x7f, 0x8000])) & 0xffff
  w16(C + 4, cx)
  w16(C + 6, cy)
  const dx = (x - cx) & 0xffff
  const dy = (py - cy) & 0xffff
  const abs = (v) => (v & 0x8000 ? (-v) & 0xffff : v)
  const inRange = !(s16(abs(dx)) > 0x7f) && s16(abs(dy)) < 0x7f
  // |d|^2 + 1 exactly as the routine computes it (SquareTable, 80h mirrored)
  const di = (ByteVectorLength(h.world, dx & 0xff, dy & 0xff).ax + 1) & 0xffff
  let lo = rng.pick([0, rng.int(0x100), rng.int(0x10000), 0xffff])
  let hi
  const r = rng.int(10)
  if (r < 5) hi = 0
  else if (r < 8) hi = rng.int(Math.min(di, 0x40)) // divides (hi < di)
  else hi = di + rng.int(0x100) // refused (signed, positive) ...
  if (hi >= 0x8000) hi = 0x7fff
  if (icarus && hi >= di && lo !== 0) lo = 0 // ... Icarus divides whenever lo != 0
  w16(h.at.FanPower, lo)
  w16(h.at.FanPower + 2, hi)
  if (!inRange) return 'out'
  const go = icarus ? (lo !== 0 || (hi !== 0 && s16(di) > s16(hi))) : s16(di) > s16(hi)
  return go ? 'force' : 'zero'
}

/** Random 8.8 velocity (vx, vy) words for a lemming at si. */
export function randomVelocity(h, rng, si) {
  for (const off of [0x22, 0x24]) {
    h.cpu.write16(SHARED_SEG, si + off, rng.pick([0, rng.range(-0x300, 0x300) & 0xffff, rng.int(0x10000), 0x7fff, 0x8000]))
  }
}
