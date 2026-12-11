/**
 * Family "projectile" test helpers: oracles for the hub routines the launch side calls by name
 * (owned by hubs, stubbed here on both sides so the projectile tests do not depend on their
 * transcription state), and scene helpers for object slots / rope records / input.
 */
import { SHARED_SEG } from './machine.js'
import { L } from '../../../../src/game/lemmings/record.js'

const OS = { x: 0, y: 2, x8: 4, y8: 6, vx: 8, vy: 0x0a, dragCount: 0x0c, gravCount: 0x0e, tipX: 0x10, tipY: 0x12, lineErr: 0x14, stepRate: 0x16, dir: 0x18, state: 0x1a, prevState: 0x1c, objType: 0x1e }
export { OS }

/** Hub stubs: simple, deterministic oracles with the registers the callers pass. */
export const PROJECTILE_HUB_STUBS = {
  // InitBallistic: position and velocity*8 (enough for LaunchSpear/LaunchShell to read back)
  InitBallistic: {
    in: ['di', 'ax', 'bx', 'cx', 'dx'],
    fn(m, r) {
      m.wr16(r.di + OS.x, r.ax); m.wr16(r.di + OS.y, r.bx)
      m.wr16(r.di + OS.vx, (r.cx << 3) & 0xffff); m.wr16(r.di + OS.vy, (r.dx << 3) & 0xffff)
    },
  },
  // a hit for some start points
  TraceThickLineToPMaskHit: { in: ['cx', 'dx', 'ax', 'bx', 'si'], fn: (m, r) => ({ cf: (r.cx + r.dx) % 3 === 0 ? 1 : 0 }) },
  SpawnSplash: { in: ['cx', 'dx'], fn(m, r) { m.wr16(m.at.SplashSlots + 2, r.cx); m.wr16(m.at.SplashSlots + 4, r.dx) } },
  ApplyChainReleaseImpulse: { in: ['si', 'cx', 'dx'], fn(m, r) { m.wr16(r.si + L.vx, r.cx); m.wr16(r.si + L.vy, r.dx) } },
}

export const w16 = (h, off, v) => h.cpu.write16(SHARED_SEG, off, v & 0xffff)
export const r16 = (h, off) => h.cpu.read16(SHARED_SEG, off)
export const w8 = (h, off, v) => { h.emuShared[off & 0xffff] = v & 0xff }

/** ObjSlots[k] offset. */
export const slotOf = (h, k) => (h.at.ObjSlots + k * 0x20) & 0xffff

/** Frees all, some or none of the 10 ObjSlots (state 0) and the 2 rope records. */
export function shapeSlots(h, rng) {
  const mode = rng.pick(['free', 'free', 'some', 'some', 'full'])
  for (let k = 0; k < 10; k++) {
    const st = mode === 'free' ? 0 : mode === 'full' ? rng.range(1, 4) : rng.pick([0, 0, 1, 2, 4])
    w16(h, slotOf(h, k) + OS.state, st)
  }
  const ropes = rng.pick(['free', 'some', 'full'])
  for (let k = 0; k < 2; k++) w16(h, h.at.RopeSlots + k * 0x10e, ropes === 'free' ? 0 : ropes === 'full' ? rng.range(1, 2) : rng.int(3))
}

/** Mouse button (INPUT+4 bit 0) and the cursor's map position near (x, y) or anywhere. */
export function randomInput(h, rng, x, y) {
  w16(h, h.at.INPUT + 4, rng.pick([0, 1, 0, 1, rng.int(0x10000)]))
  if (rng.chance(0.6)) {
    const d = rng.pick([4, 12, 40, 120])
    w16(h, h.at.CURSOR + 4, x + rng.range(-d, d))
    w16(h, h.at.CURSOR + 6, y + rng.range(-d, d))
  }
}
