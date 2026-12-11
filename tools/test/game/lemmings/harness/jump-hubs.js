/**
 * Family "jump" test helper: stub oracles for the hub routines the jump states call while their
 * owners (hubs, flyers) have not registered them yet. Each oracle is a straight transcription of
 * the original (PROCESS offsets below) working on a side's memory `m`, so both sides see
 * realistic ballistic motion and terrain hits. Once a routine is registered, `jumpStubs` leaves
 * it out and the tests run the real code on both sides.
 */
import { L } from '../../../../src/game/lemmings/record.js'

const u16 = (v) => v & 0xffff
const s16 = (v) => (v << 16) >> 16
const SPEED_TO_FRAME = 0xb733

function bit(m, cx, dx) {
  const stride = m.rd16(m.at.PMASK)
  const di = (stride * dx + (cx >>> 3)) & 0xffff
  return m.pmask[di] & (0x80 >> (cx & 7))
}

/** TraceToProbePoint (0x3A79-0x3AD8) */
function traceToProbePoint(m, cx, dx, bp) {
  const PP = m.at.ProbePointXY
  const TH = m.at.TraceHitXY
  for (;;) {
    const px = m.rd16(PP)
    const py = m.rd16(PP + 2)
    if (u16(px - cx) === 0 && u16(py - dx) === 0) return { ax: 0, cx, dx, zf: 1 }
    m.wr16(TH, cx)
    m.wr16(TH + 2, dx)
    if (dx !== py) {
      dx = s16(dx) < s16(py) ? u16(dx + 1) : u16(dx - 1)
      if (bit(m, cx, dx)) return { ax: 1, cx, dx, zf: 0 }
      if (cx !== px) {
        cx = s16(cx) < s16(px) ? u16(cx + 1) : u16(cx - 1)
        if (bit(m, cx, dx)) return { ax: 1, cx, dx, zf: 0 }
      }
    } else {
      if (cx !== px) cx = s16(cx) < s16(px) ? u16(cx + 1) : u16(cx - 1)
      if (bit(m, cx, dx)) return { ax: 1, cx, dx, zf: 0 }
    }
    if (bit(m, cx, u16(dx - bp))) return { ax: 0xffff, cx, dx, zf: 0 }
  }
}

/** LemmingBallisticStep (0xB903-0xB972) */
function ballisticStep(m, cs16, si) {
  let cx = m.rd16(si + L.x)
  let dx = m.rd16(si + L.y)
  let bx = m.rd16(si + L.vx)
  if (bx !== 0) {
    cx = u16(cx + bx)
    if (bx !== 1 && bx !== 0xffff) {
      const d = (m.rd8(si + L.xDecay) - 1) & 0xff
      m.wr8(si + L.xDecay, d)
      if (d & 0x80) {
        m.wr16(si + L.vx, u16(m.rd16(si + L.vx) + (bx & 0x8000 ? 1 : -1)))
        m.wr8(si + L.xDecay, 7)
      }
    }
  }
  bx = m.rd16(si + L.vy)
  if (bx & 0x8000) m.wr16(si + L.fallDist, 0)
  else m.wr16(si + L.fallDist, u16(m.rd16(si + L.fallDist) + bx))
  dx = u16(dx + bx)
  const g = (m.rd8(si + L.gravTimer) - 1) & 0xff
  m.wr8(si + L.gravTimer, g)
  if (g & 0x80) {
    bx = u16(bx + 1)
    if (s16(bx) > 8) bx = 8
    m.wr16(si + L.vy, bx)
    if (bx & 0x8000) bx = u16(-bx)
    m.wr8(si + L.gravTimer, cs16(u16(bx * 2 + SPEED_TO_FRAME)))
  }
  m.wr16(si + L.x, cx)
  m.wr16(si + L.y, dx)
  return { cx, dx }
}

/** BallisticStepTrace (0x5042) / BallisticStepTraceRaised (0x502A) */
function ballisticStepTrace(m, cs16, si, ax, raised) {
  const x0 = m.rd16(si + L.x)
  const y0 = m.rd16(si + L.y)
  const { cx, dx } = ballisticStep(m, cs16, si)
  m.wr16(m.at.ProbePointXY, cx)
  m.wr16(m.at.ProbePointXY + 2, dx)
  return traceToProbePoint(m, x0, raised ? u16(y0 - 1) : y0, ax)
}

/** RefundFallDistance (0x3AD9-0x3AF1) */
function refundFallDistance(m, si, dx) {
  const py = m.rd16(m.at.ProbePointXY + 2)
  if (s16(dx) >= s16(py)) return
  const v = u16(m.rd16(si + L.fallDist) - u16(py - dx))
  m.wr16(si + L.fallDist, v & 0x8000 ? 0 : v)
}

/** ApplyChainReleaseImpulse (0xB8B3-0xB902) */
function applyChainReleaseImpulse(m, cs16, si, cx, dx) {
  const clamp = (v) => (s16(v) > 8 ? 8 : s16(v) < -8 ? 0xfff8 : v)
  m.wr16(si + L.vx, clamp(cx))
  m.wr8(si + L.xDecay, 7)
  dx = clamp(dx)
  m.wr16(si + L.vy, dx)
  if (dx & 0x8000) dx = u16(-dx)
  m.wr8(si + L.gravTimer, cs16(u16(dx * 2 + SPEED_TO_FRAME)))
  m.wr16(si + L.fallDist, 0)
}

/**
 * Stub specs (harness `stubs` option) for the hub routines not registered yet, plus `extra`.
 * @param {object} h  setup()
 */
export function jumpStubs(h, extra = {}) {
  const cs16 = (off) => h.world.cs16(off)
  const all = {
    BallisticStepTrace: { in: ['si', 'ax'], fn: (m, r) => ballisticStepTrace(m, cs16, r.si, r.ax, false) },
    BallisticStepTraceRaised: { in: ['si', 'ax'], fn: (m, r) => ballisticStepTrace(m, cs16, r.si, r.ax, true) },
    TraceToProbePoint: { in: ['cx', 'dx', 'ax'], fn: (m, r) => traceToProbePoint(m, r.cx, r.dx, r.ax) },
    RefundFallDistance: { in: ['si', 'dx'], fn: (m, r) => { refundFallDistance(m, r.si, r.dx) } },
    ApplyChainReleaseImpulse: { in: ['si', 'cx', 'dx'], fn: (m, r) => { applyChainReleaseImpulse(m, cs16, r.si, r.cx, r.dx) } },
  }
  const out = {}
  for (const [n, s] of Object.entries(all)) if (!h.registry.routines.has(n)) out[n] = s
  return { ...out, ...extra }
}
