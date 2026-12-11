/**
 * Hubs: lemming ballistic motion (PROCESS.RKO) - ApplyChainReleaseImpulse, LemmingBallisticStep,
 * BallisticStepTrace(Raised), RefundFallDistance, SpawnSplash.
 *
 * Named-routine convention: fn(w, regs) with the input registers as an object, returns the
 * output registers the callers use.
 */
import { L } from '../record.js'
import { u16, s16 } from '../world.js'

/** SpeedToFrameTable (PROCESS cs:0B733h, 9 words): gravity timer per |vy|. */
export const SPEED_TO_FRAME_TABLE = 0xb733

/** cs:[0B733h + 2*n] (16-bit address wrap, as the original). */
const speedToFrame = (w, n) => w.cs16(u16(SPEED_TO_FRAME_TABLE + u16(n * 2)))

/**
 * ApplyChainReleaseImpulse (0xB8B3-0xB902). In: SI lemming, CX = vx, DX = vy.
 * vx = clamp(CX, -8..8), xDecay = 7, vy = clamp(DX, -8..8), gravTimer = low byte of
 * SpeedToFrameTable[|vy|], fallDist = 0. Out: CX = clamped vx, DX = |clamped vy|,
 * BX = table word.
 */
export function ApplyChainReleaseImpulse(w, { si, cx, dx }) {
  cx = u16(cx)
  dx = u16(dx)
  if (cx !== 0) {
    if (!(cx & 0x8000)) { if (s16(cx) > 8) cx = 8 } else if (s16(cx) < -8) cx = 0xfff8
  }
  w.wr16(si + L.vx, cx)
  w.wr8(si + L.xDecay, 7)
  if (!(dx & 0x8000)) { if (s16(dx) > 8) dx = 8 } else if (s16(dx) < -8) dx = 0xfff8
  w.wr16(si + L.vy, dx)
  if (dx & 0x8000) dx = u16(-dx)
  const bx = speedToFrame(w, dx)
  w.wr8(si + L.gravTimer, bx)
  w.wr16(si + L.fallDist, 0)
  return { bx, cx, dx }
}

/**
 * LemmingBallisticStep (0xB903-0xB972). In: SI lemming. Out: CX, DX = new x, y (also stored),
 * BX = last vy / table word.
 * x += vx; unless |vx| = 1 (or 0) xDecay counts down and at -1 |vx| drops by 1 and xDecay = 7.
 * fallDist += vy while vy >= 0, = 0 while rising; y += vy; gravTimer counts down and at -1
 * vy = min(vy + 1, 8) and gravTimer = SpeedToFrameTable[|vy|].
 * Quirk kept: vy is not clamped from below, so a large negative vy indexes past the 9-word
 * table (whatever code follows it); the generators of the game never produce one (impulses
 * are clamped to +-8 by ApplyChainReleaseImpulse).
 */
export function LemmingBallisticStep(w, { si }) {
  let cx = w.rd16(si + L.x)
  let dx = w.rd16(si + L.y)
  let bx = w.rd16(si + L.vx)
  if (bx !== 0) {
    cx = u16(cx + bx)
    if (!(bx & 0x8000)) {
      if (bx !== 1) {
        const t = (w.rd8(si + L.xDecay) - 1) & 0xff
        w.wr8(si + L.xDecay, t)
        if (t & 0x80) {
          w.wr16(si + L.vx, u16(w.rd16(si + L.vx) - 1))
          w.wr8(si + L.xDecay, 7)
        }
      }
    } else if (bx !== 0xffff) {
      const t = (w.rd8(si + L.xDecay) - 1) & 0xff
      w.wr8(si + L.xDecay, t)
      if (t & 0x80) {
        w.wr16(si + L.vx, u16(w.rd16(si + L.vx) + 1))
        w.wr8(si + L.xDecay, 7)
      }
    }
  }
  bx = w.rd16(si + L.vy)
  if (!(bx & 0x8000)) w.wr16(si + L.fallDist, u16(w.rd16(si + L.fallDist) + bx))
  else w.wr16(si + L.fallDist, 0)
  dx = u16(dx + bx)
  const t = (w.rd8(si + L.gravTimer) - 1) & 0xff
  w.wr8(si + L.gravTimer, t)
  if (t & 0x80) {
    bx = u16(bx + 1)
    if (s16(bx) > 8) bx = 8
    w.wr16(si + L.vy, bx)
    if (bx & 0x8000) bx = u16(-bx)
    bx = speedToFrame(w, bx)
    w.wr8(si + L.gravTimer, bx)
  }
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  return { bx, cx, dx }
}

/**
 * BallisticStepTrace (0x5042-0x5058). In: SI lemming, AX = body height. LemmingBallisticStep,
 * its new point -> ProbePointXY, then tail-jumps to TraceToProbePoint (flyers) from the OLD
 * position with AX. Out: TraceToProbePoint's.
 */
export function BallisticStepTrace(w, { si, ax }) {
  const x = w.rd16(si + L.x)
  const y = w.rd16(si + L.y)
  const r = LemmingBallisticStep(w, { si })
  w.wr16(w.at.ProbePointXY, r.cx)
  w.wr16(w.at.ProbePointXY + 2, r.dx)
  return w.call('TraceToProbePoint', { si, ax, cx: x, dx: y, bx: r.bx })
}

/** BallisticStepTraceRaised (0x502A-0x5041): BallisticStepTrace with the trace starting at y - 1. */
export function BallisticStepTraceRaised(w, { si, ax }) {
  const x = w.rd16(si + L.x)
  const y = w.rd16(si + L.y)
  const r = LemmingBallisticStep(w, { si })
  w.wr16(w.at.ProbePointXY, r.cx)
  w.wr16(w.at.ProbePointXY + 2, r.dx)
  return w.call('TraceToProbePoint', { si, ax, cx: x, dx: u16(y - 1), bx: r.bx })
}

/**
 * RefundFallDistance (0x3AD9-0x3AF1). In: SI lemming, DX = y where the trace stopped. If
 * DX < ProbePointY (signed), fallDist -= ProbePointY - DX, and 0 if that went negative.
 * Preserves every register (callers then test TraceToProbePoint's AX).
 */
export function RefundFallDistance(w, { si, dx }) {
  const py = w.rd16(w.at.ProbePointXY + 2)
  if (s16(dx) >= s16(py)) return
  const v = u16(w.rd16(si + L.fallDist) - u16(py - dx))
  w.wr16(si + L.fallDist, v & 0x8000 ? 0 : v)
}

/**
 * SpawnSplash (0xB433-0xB461). In: CX, DX = point. The first inactive SplashSlots entry gets
 * x = CX - 7, y = (DX & ~7) - 14h, frame 0, active 1; all 6 busy: nothing.
 * Out: AX = CX - 7 / CX, BX = (DX & ~7) - 14h / DX & ~7, CX = LOOP counter (6 - index / 0).
 */
export function SpawnSplash(w, { cx, dx }) {
  let ax = u16(cx)
  let bx = u16(dx) & 0xfff8
  let si = w.at.SplashSlots
  for (let n = 6; n !== 0; n--) {
    if (w.rd8(si) === 0) {
      ax = u16(ax - 7)
      bx = u16(bx - 0x14)
      w.wr16(si + 2, ax)
      w.wr16(si + 4, bx)
      w.wr8(si + 1, 0)
      w.wr8(si, 1)
      return { ax, bx, cx: n }
    }
    si = u16(si + 6)
  }
  return { ax, bx, cx: 0 }
}
