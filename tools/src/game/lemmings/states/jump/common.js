/**
 * Family "jump": small shared bits - the hub calls (by name, owned by hubs/flyers) and the
 * PMASK bit test as a boolean.
 *
 * Hub interfaces assumed (register outputs as the original leaves them):
 *  - BallisticStepTrace / BallisticStepTraceRaised {si, ax: body height} -> {zf, ax, cx, dx}
 *    (TraceToProbePoint's outputs; ZF set = target reached, AX = 1 feet hit / -1 head hit).
 *  - TraceToProbePoint {cx, dx, ax} -> {zf, ax, cx, dx}.
 *  - RefundFallDistance {si, dx} -> nothing (AX, CX, DX kept by the original).
 *  - ApplyChainReleaseImpulse {si, cx, dx} -> nothing used.
 */
import { u16 } from '../../world.js'
import { TestTerrainBit } from '../../primitives.js'

/** TestTerrainBit(cx, dx) != 0 (the callers only branch on ZF). */
export const solid = (w, cx, dx) => TestTerrainBit(w, u16(cx), u16(dx)).al !== 0

export const ballisticStepTrace = (w, si, ax) => w.call('BallisticStepTrace', { si, ax })
export const ballisticStepTraceRaised = (w, si, ax) => w.call('BallisticStepTraceRaised', { si, ax })
export const traceToProbePoint = (w, cx, dx, ax) => w.call('TraceToProbePoint', { cx, dx, ax })
export const refundFallDistance = (w, si, dx) => { w.call('RefundFallDistance', { si, dx }) }
export const applyImpulse = (w, si, cx, dx) => { w.call('ApplyChainReleaseImpulse', { si, cx: u16(cx), dx: u16(dx) }) }
