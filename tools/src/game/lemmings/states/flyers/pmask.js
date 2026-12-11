/**
 * Family "flyers": PMASK movement/probe helpers (PROCESS.RKO), one function per routine, plus
 * private stand-ins for two routines other families own (see `callShared`).
 */
import { L } from '../../record.js'
import { u16, s16 } from '../../world.js'
import { TestTerrainBit } from '../../primitives.js'

/** Inline PMASK cursor (the `mul dx / shr ax,3 / and cl,7 / shr ah,cl` block): {di, ah}. */
function cursor(w, cx, dx) {
  return { di: u16(w.rd16(w.at.PMASK) * dx + (cx >>> 3)), ah: 0x80 >> (cx & 7) }
}
const solidAt = (w, cx, dx) => { const c = cursor(w, cx, dx); return (w.pmask[c.di] & c.ah) !== 0 }

/**
 * Calls the registered (or test-stubbed) routine `name` when there is one, else the local
 * transcription. Used for TraceLineToPMaskHit (owner: projectile) and
 * CheckLevelCollisionAlongDeltaTable (owner: terrain), which this family's states need but may
 * not register; the stand-ins are verified against the original by this family's tests and
 * step aside as soon as the owner registers the real one.
 */
export function callShared(w, name, regs, local) {
  if (w.ext[name] || w.registry.routines.has(name)) return w.call(name, regs)
  return local(w, regs)
}

/**
 * ScanPMaskOffsetList (0x3877-0x38B1). In: BX = CS offset of (dx, dy) word pairs ending at a
 * pair with dy = 0, CX, DX = origin. Out: ZF = 0 at the first solid probe, ZF = 1 at the end
 * (CX, DX preserved). A probe is skipped unless ClipBounds.left < x < ClipBounds.right, y >= 0
 * (sign of the 16-bit sum), y > shared word PROCESS+30h and y < MAP+6 (all signed). Quirk kept:
 * PROCESS+30h lies inside HatchPtrList (2Ah..3Dh), not ClipBounds.top (1Ch) - very likely a
 * stale offset in the original.
 */
export function ScanPMaskOffsetList(w, bx, cx, dx) {
  for (;;) {
    const di = w.cs16(bx)
    const bp = w.cs16(u16(bx + 2))
    bx = u16(bx + 4)
    if (bp === 0) return { zf: 1, bx }
    const x = u16(cx + di)
    if (s16(x) <= s16(w.rd16(w.at.ClipBounds + 2))) continue
    if (s16(x) >= s16(w.rd16(w.at.ClipBounds))) continue
    const y = u16(dx + bp)
    if (y & 0x8000) continue
    if (s16(y) <= s16(w.rd16(w.at.PROCESS + 0x30))) continue
    if (s16(y) >= s16(w.rd16(w.at.MAP + 6))) continue
    const t = TestTerrainBit(w, x, y)
    if (!t.zf) return { zf: 0, bx, al: t.al, ah: t.ah }
  }
}

/**
 * MoveToPointStopAtPMask (0x38B2-0x3948). In: SI, CX, DX = start, BX, BP = target. Walks x
 * pixel by pixel toward BX (direction from the sign of BX-CX; ends when CX == BX), stopping one
 * pixel short of a solid pixel; then y toward BP likewise, and a vertical hit also negates
 * Lemming.vy. The start pixel itself is never tested; the y walk tests from wherever the x walk
 * ended. Out: CX, DX = point reached.
 */
export function MoveToPointStopAtPMask(w, si, cx, dx, bx, bp) {
  const stride = w.rd16(w.at.PMASK)
  let { di, ah } = cursor(w, cx, dx)
  const pm = w.pmask
  const ror = () => { const c = ah & 1; ah = (ah >> 1) | (c << 7); return c }
  const rol = () => { const c = ah >> 7; ah = ((ah << 1) & 0xff) | c; return c }
  let d = u16(bx - cx)
  if (d !== 0) {
    if (!(d & 0x8000)) {
      for (;;) {
        cx = u16(cx + 1)
        if (ror()) di = u16(di + 1)
        if (pm[di] & ah) {
          cx = u16(cx - 1)
          if (rol()) di = u16(di - 1)
          break
        }
        if (cx === bx) break
      }
    } else {
      for (;;) {
        cx = u16(cx - 1)
        if (rol()) di = u16(di - 1)
        if (pm[di] & ah) {
          cx = u16(cx + 1)
          if (ror()) di = u16(di + 1)
          break
        }
        if (cx === bx) break
      }
    }
  }
  d = u16(bp - dx)
  if (d === 0) return { cx, dx }
  const step = d & 0x8000 ? -1 : 1
  for (;;) {
    dx = u16(dx + step)
    di = u16(step > 0 ? di + stride : di - stride)
    if (pm[di] & ah) {
      dx = u16(dx - step)
      w.wr16(si + L.vy, u16(-w.rd16(si + L.vy)))
      return { cx, dx }
    }
    if (dx === bp) return { cx, dx }
  }
}

/**
 * BounceOffPMaskEdge (0x3949-0x3A24). In: SI, CX, DX = start, ProbePointXY (shared 22h/24h) =
 * target. X first, then y, one pixel per step (direction fixed from the first difference, loop
 * until equal): a step is blocked when the new pixel or the one 10 px above it is solid; a
 * blocked x step backs off and negates Lemming.vx, then the y walk still runs; a blocked y
 * step backs off and negates Lemming.vy. Out: CX, DX = point reached.
 */
export function BounceOffPMaskEdge(w, si, cx, dx) {
  const tx = w.rd16(w.at.ProbePointXY)
  const ty = w.rd16(w.at.ProbePointXY + 2)
  let d = u16(tx - cx)
  if (d !== 0) {
    const bp = d & 0x8000 ? 0xffff : 1
    for (;;) {
      cx = u16(cx + bp)
      if (solidAt(w, cx, dx) || solidAt(w, cx, u16(dx - 10))) {
        cx = u16(cx - bp)
        w.wr16(si + L.vx, u16(-w.rd16(si + L.vx)))
        break
      }
      if (cx === tx) break
    }
  }
  d = u16(ty - dx)
  if (d === 0) return { cx, dx }
  const bp = d & 0x8000 ? 0xffff : 1
  for (;;) {
    dx = u16(dx + bp)
    if (solidAt(w, cx, dx) || solidAt(w, cx, u16(dx - 10))) {
      dx = u16(dx - bp)
      w.wr16(si + L.vy, u16(-w.rd16(si + L.vy)))
      return { cx, dx }
    }
    if (dx === ty) return { cx, dx }
  }
}

/**
 * TraceToProbePoint (0x3A79-0x3AD8), hub (jump, hubs and this family call it). In: CX, DX =
 * start, AX = body height. Per step: TraceHitXY (shared 1Eh/20h) = current point; y one pixel
 * toward ProbePointY, test (feet); x one pixel toward ProbePointX, test (feet); test (x, y-AX)
 * (head). Note the y step's test is skipped when y already matches, and the head test always
 * runs, even when x already matched. Out: CX, DX = point reached (the solid pixel itself for a
 * feet hit); AX = 0, ZF = 1 reached; AX = 1 feet hit, AX = FFFFh head hit (ZF = 0);
 * BX = ProbePointY - DX of the last step's start, BP = body height.
 * Quirk kept: the steps use SIGNED compares, so a target across the 7FFFh/8000h boundary is
 * approached the long way round (up to 64K steps, wrapping) - the same holds for
 * TraceLineToPMaskHit.
 */
export function TraceToProbePoint(w, cx, dx, ax) {
  const bp = ax
  const P = w.at.ProbePointXY
  const T = w.at.TraceHitXY
  let di = 0
  for (;;) {
    const tx = w.rd16(P)
    const ty = w.rd16(P + 2)
    const bx = u16(ty - dx)
    if ((u16(tx - cx) | bx) === 0) return { ax: 0, zf: 1, cx, dx, bx, bp, di }
    w.wr16(T, cx)
    w.wr16(T + 2, dx)
    if (dx !== ty) {
      dx = u16(s16(dx) < s16(ty) ? dx + 1 : dx - 1)
      const t = TestTerrainBit(w, cx, dx)
      di = t.di
      if (!t.zf) return { ax: 1, zf: 0, cx, dx, bx, bp, di }
      if (cx !== w.rd16(P)) {
        cx = u16(s16(cx) < s16(w.rd16(P)) ? cx + 1 : cx - 1)
        const t2 = TestTerrainBit(w, cx, dx)
        di = t2.di
        if (!t2.zf) return { ax: 1, zf: 0, cx, dx, bx, bp, di }
      }
    } else {
      if (cx !== w.rd16(P)) cx = u16(s16(cx) < s16(w.rd16(P)) ? cx + 1 : cx - 1)
      const t2 = TestTerrainBit(w, cx, dx)
      di = t2.di
      if (!t2.zf) return { ax: 1, zf: 0, cx, dx, bx, bp, di }
    }
    const h = TestTerrainBit(w, cx, u16(dx - bp))
    di = h.di
    if (!h.zf) return { ax: 0xffff, zf: 0, cx, dx, bx, bp, di }
  }
}

/**
 * CountClearRowsDown (0x5B61-0x5B96). In: CX, DX = start, BX = maximum rows. Out: BX = clear
 * rows before the first solid pixel (the start row included), ZF = 0 if one was hit, ZF = 1
 * when BX rows were clear (CX, DX preserved). Quirk: BX = 0 scans 65536 rows.
 */
export function CountClearRowsDown(w, cx, dx, bx) {
  const stride = w.rd16(w.at.PMASK)
  let { di, ah } = cursor(w, cx, dx)
  let n = bx
  bx = 0
  for (;;) {
    if (w.pmask[di] & ah) return { bx, zf: 0, di }
    di = u16(di + stride)
    bx = u16(bx + 1)
    n = u16(n - 1)
    if (n === 0) return { bx, zf: 1, di }
  }
}

/**
 * Stand-in for TraceLineToPMaskHit (0x3A25-0x3A78, owner: projectile). In: CX, DX = start,
 * AX, BX = target. Each step saves the point to TraceHitXY, moves x and y one pixel each
 * toward the target (independent signed steps), and stops on a solid pixel. Out: ZF = 1 at
 * the target, ZF = 0 blocked with CX, DX = the solid pixel.
 */
export function TraceLineToPMaskHitLocal(w, { cx, dx, ax, bx }) {
  const T = w.at.TraceHitXY
  for (;;) {
    if ((u16(ax - cx) | u16(bx - dx)) === 0) return { zf: 1, cx, dx }
    w.wr16(T, cx)
    w.wr16(T + 2, dx)
    if (cx !== ax) cx = u16(s16(cx) < s16(ax) ? cx + 1 : cx - 1)
    if (dx !== bx) dx = u16(s16(dx) < s16(bx) ? dx + 1 : dx - 1)
    if (solidAt(w, cx, dx)) return { zf: 0, cx, dx }
  }
}

/**
 * Stand-in for CheckLevelCollisionAlongDeltaTable (0x3835-0x3876, owner: terrain). In: SI,
 * DI = CS offset of (dx, dy) pairs, AX = count. Each point (x + dx (negated unless dir = 1),
 * y - 1 + dy) goes through GetCollision; cell word 0 with 1000h set and 4000h clear is steel:
 * FXNumber = 6, CF = 1. Out also BX = the last cell word 0.
 */
export function CheckLevelCollisionAlongDeltaTableLocal(w, { si, di, ax }) {
  const cx = w.rd16(si + L.x)
  const dx = u16(w.rd16(si + L.y) - 1)
  let bx
  for (;;) {
    let ox = w.cs16(di)
    if (w.rd16(si + L.dir) !== 1) ox = u16(-ox)
    const g = w.call('GetCollision', { cx: u16(cx + ox), dx: u16(dx + w.cs16(u16(di + 2))) })
    bx = g.bx
    if (!(bx & 0x4000) && (bx & 0x1000)) {
      w.wr16(w.at.FXNumber, 6)
      return { cf: 1, bx }
    }
    di = u16(di + 4)
    ax = u16(ax - 1)
    if (ax === 0) return { cf: 0, bx }
  }
}
