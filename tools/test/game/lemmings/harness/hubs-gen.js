/**
 * Generators for the hubs family's tests (CheckLemmingTerrainTriggers): keep the random level
 * inside the original's unbounded jump tables, and force a chosen collision cell under a
 * lemming. All write the EMULATOR's memory (h.sync() copies to the JS world).
 */
import { SHARED_SEG } from './machine.js'

const r16 = (h, off) => h.cpu.read16(SHARED_SEG, off)
const w16 = (h, off, v) => h.cpu.write16(SHARED_SEG, off, v & 0xffff)

/** emulator offset of the MapCell GetCollision(x, y) reads (L2 0x3688) */
export function cellOffset(h, x, y) {
  const M = h.at.MAP
  const row = r16(h, (r16(h, M + 0x10) + ((y >>> 2) & 0xfffe)) & 0xffff)
  return (row + ((x >>> 2) & 0xfffc)) & 0xffff
}

/** writes cell words 0 and 1 (stored big-endian) */
export function writeCell(h, off, w0, w1) {
  const m = h.emuFar[h.mapSeg]
  m[off] = (w0 >> 8) & 0xff; m[(off + 1) & 0xffff] = w0 & 0xff
  m[(off + 2) & 0xffff] = (w1 >> 8) & 0xff; m[(off + 3) & 0xffff] = w1 & 0xff
}

/**
 * The game's level data stays inside CheckLemmingTerrainTriggers' jump tables (randomLevel
 * deliberately does not): CollIndex classes 0..12, terrain sub-types 0..3, class-7 object
 * phase ([+6]) 0..5, class-8 target state (low byte of [+0Ah]) < 139, class-10 valve index
 * ([+6]) 0..9 (else the switch toggles an arbitrary word read past ValveBase).
 */
export function sanitizeLevel(h, rng) {
  sanitizeObjects(h, rng)
  const m = h.emuFar[h.mapSeg]
  for (let o = 0; o < 0x10000; o += 4) {
    const w1 = (m[o + 2] << 8) | m[o + 3]
    if ((w1 & 0x1800) !== 0x1000) continue
    const w0 = (m[o] << 8) | m[o + 1]
    if (((w0 & 0x0fc0) >> 6) > 3) { const n = (w0 & ~0x0fc0) | (rng.int(4) << 6); m[o] = n >> 8; m[o + 1] = n & 0xff }
  }
}

/** the CollIndex/object part of sanitizeLevel (objects change while the handlers run: re-run per case) */
export function sanitizeObjects(h, rng) {
  const { at } = h
  for (let k = 0; k < 64; k++) {
    const e = at.CollIndex + k * 4
    if (r16(h, e + 2) > 12) w16(h, e + 2, rng.int(13))
    const obj = r16(h, e)
    const cls = r16(h, e + 2)
    if (cls === 7 && r16(h, obj + 6) > 5) w16(h, obj + 6, rng.int(6))
    if (cls === 10 && r16(h, obj + 6) > 9) w16(h, obj + 6, rng.int(10)) // valve index into ValveBase
    if (cls === 8) { const v = r16(h, obj + 0x0a); if ((v & 0xff) >= 139) w16(h, obj + 0x0a, (v & 0xff00) | rng.int(139)) }
  }
}

/**
 * Active ropes with a point count of 0 make BuildRopeChainCode run 65536 codes over the whole
 * segment (the emulator's stack included): give every rope at least one point.
 */
export function fixRopes(h) {
  for (let k = 0; k < 2; k++) {
    const o = h.at.RopeSlots + k * 0x10e
    if (r16(h, o + 6) === 0) { w16(h, o + 6, 1); w16(h, o + 0x0a, o + 0x0e + 4); if (r16(h, o + 8) < 1) w16(h, o + 8, 1) }
  }
}

/**
 * Object slot k set up for a flight near the terrain: position on/above the ground, velocity,
 * tip a few pixels from the position, state/type as given (else random), in the map's
 * scroll area. Returns di.
 */
export function flyingSlot(h, rng, terrain, k, { state, type } = {}) {
  const di = h.at.ObjSlots + k * 0x20
  const M = h.at.MAP
  const width = Math.max(16, r16(h, M + 4))
  const height = Math.max(16, r16(h, M + 6))
  let x = rng.int(width)
  let y = rng.int(height)
  if (terrain.ground && rng.chance(0.8)) y = Math.max(0, Math.min(0x7fff, terrain.ground(x) + rng.range(-24, 4)))
  if (rng.chance(0.05)) y = rng.pick([0, 2, rng.int(0x10000)])
  st(h, di, 0, x); st(h, di, 2, y)
  st(h, di, 4, x * 8 + rng.int(8)); st(h, di, 6, y * 8 + rng.int(8))
  st(h, di, 8, rng.pick([0, 8, 9, -8, -9, rng.range(-0x40, 0x40), rng.range(-0x100, 0x100)]))
  st(h, di, 0x0a, rng.pick([0, 0x40, 0x38, -8, rng.range(-0x40, 0x40)]))
  st(h, di, 0x0c, rng.pick([0, 1, 0xffff, rng.range(-2, 20)]))
  st(h, di, 0x0e, rng.pick([0, 1, 0xffff, rng.range(-2, 8)]))
  st(h, di, 0x10, x + rng.range(-8, 8)); st(h, di, 0x12, y + rng.range(-8, 8))
  st(h, di, 0x14, rng.range(-20, 20)); st(h, di, 0x16, rng.pick([0, 1, 2, 3, 0xffff]))
  st(h, di, 0x18, rng.int(32))
  st(h, di, 0x1a, state ?? rng.pick([0, 1, 2, 3, 4, 4]))
  st(h, di, 0x1c, rng.pick([0, 2, 4, 5]))
  st(h, di, 0x1e, type ?? rng.range(0, 6))
  return di
}
const st = (h, di, f, v) => w16(h, di + f, v)

/**
 * randomObjSlots/randomRopes values the game never produces and the original cannot survive:
 * line-flight steps per tick (+16h) up to FFFFh move a projectile up to 32K px in one tick, and
 * the rope then rasterizes that line into BigObjWorkBuffer, wrapping through the whole segment
 * (the emulator's stack included). Keeps +16h at 0..7, the line step signs (+0Ch/+0Eh) at +-1,
 * the ballistic 1/8-px position consistent with the pixel one, the tip next to the position, and puts each rope's last
 * position near its head; also fixRopes.
 */
export function sanitizeSlots(h, rng) {
  for (let k = 0; k < 10; k++) {
    const di = h.at.ObjSlots + k * 0x20
    if (r16(h, di + 0x16) > 7) w16(h, di + 0x16, rng.int(8))
    w16(h, di + 0x10, r16(h, di) + rng.range(-8, 8)) // tip next to the position (a far tip traces across the map)
    w16(h, di + 0x12, r16(h, di + 2) + rng.range(-8, 8))
    const st = r16(h, di + 0x1a)
    if (st === 2 || st === 3) for (const f of [0x0c, 0x0e]) w16(h, di + f, rng.pick([1, 0xffff])) // line step signs
    if (st === 4) { w16(h, di + 4, r16(h, di) * 8 + rng.int(8)); w16(h, di + 6, r16(h, di + 2) * 8 + rng.int(8)) }
  }
  for (let k = 0; k < 2; k++) {
    const o = h.at.RopeSlots + k * 0x10e
    const head = r16(h, o + 0x0c)
    w16(h, o + 2, r16(h, head) + rng.range(-8, 8))
    w16(h, o + 4, r16(h, head + 2) + rng.range(-8, 8))
  }
  fixRopes(h)
}
