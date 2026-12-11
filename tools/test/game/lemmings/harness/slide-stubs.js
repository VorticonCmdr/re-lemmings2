/**
 * Family "slide" test helpers: oracle stubs for the hub routines the slide code calls (owned by
 * the hubs family, maybe not transcribed yet - the slide tests always stub them so they do not
 * depend on it), and a painter for terrain-class map cells (ice / exit) around a lemming.
 */
import { L } from '../../../../src/game/lemmings/record.js'
import { makeLemming } from './gen.js'

const u16 = (v) => v & 0xffff
const s16 = (v) => (v << 16) >> 16

function mix(...vals) {
  let x = 0x9e3779b9
  for (const v of vals) { x ^= v & 0xffff; x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) >>> 0 }
  return (x ^ (x >>> 13)) >>> 0
}

/**
 * Hub stubs. BallisticStepTraceRaised: a deterministic stand-in for LemmingBallisticStep +
 * TraceToProbePoint - writes ProbePointXY / TraceHitXY and the full-step position, bumps
 * fallDist, and returns {ax, zf, cx, dx}: reached (AX 0, ZF 1), feet hit (AX 1) or head hit
 * (AX -1), with a stop point near the lemming. RefundFallDistance: the real (tiny) routine.
 * ApplyChainReleaseImpulse: clamps to +-8 and sets the timers like the real one (gravity timer
 * simplified). CollisionType10Case0: state 50h.
 */
export const SLIDE_HUB_STUBS = {
  BallisticStepTraceRaised: {
    in: ['si', 'ax'],
    fn(m, { si }) {
      const x = m.rd16(si + L.x)
      const y = m.rd16(si + L.y)
      const vx = m.rd16(si + L.vx)
      const vy = m.rd16(si + L.vy)
      const hsh = mix(x, y, vx, vy, m.rd16(si + L.fallDist), m.rd16(si + L.dir))
      const px = u16(x + Math.max(-8, Math.min(8, s16(vx))))
      const py = u16(y + Math.max(-8, Math.min(8, s16(vy))) + 1)
      m.wr16(m.at.ProbePointXY, px)
      m.wr16(m.at.ProbePointXY + 2, py)
      m.wr16(si + L.x, px)
      m.wr16(si + L.y, py)
      m.wr16(si + L.fallDist, u16(m.rd16(si + L.fallDist) + (hsh >>> 20) % 4))
      const mode = hsh % 8
      if (mode < 2) {
        m.wr16(m.at.TraceHitXY, px)
        m.wr16(m.at.TraceHitXY + 2, py)
        return { ax: 0, zf: 1, cx: px, dx: py }
      }
      const cx = u16(x + ((hsh >>> 3) % 7) - 3)
      const dx = u16(y + ((hsh >>> 6) % 7) - 2)
      m.wr16(m.at.TraceHitXY, u16(cx + ((hsh >>> 9) % 3) - 1))
      m.wr16(m.at.TraceHitXY + 2, u16(dx - ((hsh >>> 11) % 2)))
      return { ax: mode === 7 ? 0xffff : 1, zf: 0, cx, dx }
    },
  },
  RefundFallDistance: {
    in: ['si', 'dx'],
    fn(m, { si, dx }) {
      const py = m.rd16(m.at.ProbePointXY + 2)
      if (s16(dx) < s16(py)) {
        const f = u16(m.rd16(si + L.fallDist) - u16(py - dx))
        m.wr16(si + L.fallDist, f & 0x8000 ? 0 : f)
      }
    },
  },
  ApplyChainReleaseImpulse: {
    in: ['si', 'cx', 'dx'],
    fn(m, { si, cx, dx }) {
      const c = (v) => u16(Math.max(-8, Math.min(8, s16(v))))
      m.wr16(si + L.vx, c(cx))
      m.wr16(si + L.vy, c(dx))
      m.wr8(si + L.xDecay, 7)
      m.wr8(si + L.gravTimer, Math.abs(s16(c(dx))) + 1)
      m.wr16(si + L.fallDist, 0)
    },
  },
  CollisionType10Case0: { in: ['si'], fn(m, { si }) { m.wr16(si + L.state, 0x50) } },
}

/**
 * Writes terrain-class cells (MapCell word 1 = 1000h, word 0 = sub << 6) in the emulator's map
 * segment at the cells of (x + k*8, y) for k = from..to, each with probability `p` (else the
 * cell is left as it is). Addressing as GetPureCollision (L2 0x36B0).
 */
export function paintCells(h, rng, x, y, { sub = 2, from = -6, to = 6, p = 0.9 } = {}) {
  const rowTbl = h.emuMem.rd16(h.at.MAP + 0x10)
  const mapSeg = h.emuMem.rd16(h.at.MAP + 0x0c)
  for (let k = from; k <= to; k++) {
    if (!rng.chance(p)) continue
    const cx = u16(x + k * 8)
    const row = h.emuMem.rd16(u16(rowTbl + ((y >>> 2) & 0xfffe)))
    const di = u16(row + ((cx >>> 2) & 0xfffc))
    const w0 = (sub << 6) | rng.int(64)
    h.emuMem.farWr8(mapSeg, di, w0 >> 8)
    h.emuMem.farWr8(mapSeg, u16(di + 1), w0 & 0xff)
    h.emuMem.farWr8(mapSeg, u16(di + 2), 0x10)
    h.emuMem.farWr8(mapSeg, u16(di + 3), rng.int(256))
  }
}

/** A height-field ground position (y = first solid row) or pickPos's spread. */
export function groundPos(rng, terrain, spread = 0) {
  const width = terrain.stride * 8
  if (!terrain.ground || rng.chance(0.1)) return { x: rng.int(Math.max(1, width)), y: rng.int(0x10000 / terrain.stride | 0) }
  const x = rng.int(width)
  return { x, y: Math.max(0, Math.min(0xffff, terrain.ground(x) + (spread ? rng.range(-spread, spread) : 0))) }
}

const W = (h, off, v) => h.cpu.write16(h.machine.sharedSeg, off, v & 0xffff)

/**
 * A lemming in `state` on the ground with a momentum velocity (fixed16 when `fixed`, else
 * pixels), a height history and the scratch2C gate; exit cells sometimes painted ahead.
 */
export function momentumLemming(h, rng, terrain, state, { fixed = true } = {}) {
  const { x, y } = groundPos(rng, terrain, rng.chance(0.3) ? 4 : 0)
  const si = makeLemming(h, rng, rng.int(100), { state, x, y })
  W(h, si + L.y, y)
  W(h, si + L.dir, rng.chance(0.93) ? rng.pick([1, 0xffff]) : rng.pick([0, 2, 0xfffe]))
  const v = fixed
    ? () => rng.pick([rng.range(-0x60, 0x60), rng.range(-0x60, 0x60), rng.pick([0x30, -0x30, 0x20, -0x20, 0x1f, -0x1f, 0x40, -0x40, 0x50, -0x50, 0x7fff, -0x8000]), rng.range(-0x10, 0x10)])
    : () => rng.range(-8, 8)
  W(h, si + L.vx, v())
  W(h, si + L.vy, rng.chance(0.3) ? 0 : v())
  for (const f of [L.scratch30, L.scratch32, L.scratch34, L.scratch36]) W(h, si + f, rng.chance(0.4) ? 0 : rng.range(-11, 11))
  W(h, si + L.scratch2E, rng.pick([0, 0, 1, 0xffff, rng.int(0x10000)]))
  h.emuShared[si + L.scratch2C] = rng.pick([0, 0, 0, 0xff, rng.int(256)])
  W(h, si + L.fallDist, rng.pick([0, 0, 5, 0x40, 0x63, 0x64, 0x65, 0x100, rng.int(0x10000)]))
  if (rng.chance(0.25)) paintCells(h, rng, x, y, { sub: 0, from: -4, to: 4, p: 0.5 })
  return si
}
