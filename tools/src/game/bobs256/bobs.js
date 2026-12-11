/**
 * BOBS256.RKO (asm/BOBS256.asm), Phase D transcription: the object pools (BOBInit, the
 * bitmap/world/routine *Open exports), BOBWorldClip, BOBRoutineDraw, BOBDraw (SnapshotDrawRect,
 * ComputeDestPlanarAddress, BlitPlanarRect with the planar path and the L2SS sprite path:
 * SkipSpriteStreamRows, SpriteRowCopyRoutine / ...Alt), BOBBitmapSwap and BOBBitmapCopy (VGA
 * latch copy). One function per original routine, original names, code offsets in the comments.
 * BOBFontOpen/BOBFontDraw are in font.js; BOBLineDraw (and the polygon routines) are not
 * transcribed - nothing in GAL.RKO reaches them.
 *
 * Calling convention: `fn(b, regs) -> outRegs`, `b` from context.js, regs per the asm header
 * contract; DS (regs.ds) defaults to the shared segment. All values 16-bit; signed compares as
 * the original's jl/jg/js. The constant tables (PlaneMaskStepTable, PlanePtrRotateTable, ...)
 * are read from BOBS256's own code bytes.
 *
 * The routines' stack frames (BlitPlanarRect's BobSpriteBlitFrame, BOBBitmapCopy's parameter
 * copy) are modelled as JS arrays, not written to the kernel stack.
 */
import { u16, s16 } from './context.js'

export class BobsCrash extends Error {}
export class NotTranscribed extends Error {}

/** BobSystem field offsets (asm/structs.inc) */
export const BS = Object.freeze({
  bitmapPool: 0x02, worldPool: 0x04, routinePool: 0x06, fontPool: 0x08,
  bitmapCount: 0x0a, worldCount: 0x0c, routineCount: 0x0e, fontCount: 0x10,
  bitmapMax: 0x12, worldMax: 0x14, routineMax: 0x16, fontMax: 0x18,
  drawX: 0x1a, drawY: 0x1c, drawW: 0x1e, drawH: 0x20, drawP04: 0x22, srcPitch: 0x24, srcPlaneSize: 0x26,
  srcOff: 0x28, srcSeg: 0x2a, colourAdd: 0x2c, isSprite: 0x2e, clipTop: 0x3a, clipLeft: 0x3c, dstPitch: 0x3e,
  phase: 0x40, dstOff: 0x42, dstSeg: 0x44, drawFlags: 0x46, clippedLeft: 0x4a, clippedRight: 0x4b,
  cbDraw: 0x4c, cbClip: 0x50, cbAddress: 0x54,
  mapMaskAll: 0xd4, mapMask0: 0xd6, mapMask1: 0xd8, mapMask2: 0xda, mapMask3: 0xdc, handleList: 0xe0,
})
/** BobBitmapSlot */
export const BM = Object.freeze({ w: 0, h: 2, p04: 4, flags: 6, showOff: 8, showSeg: 0x0a, drawOff: 0x0c, drawSeg: 0x0e, pitch: 0x10 })
/** BobWorldSlot */
export const WS = Object.freeze({ w: 0, h: 2, bitmap: 4, bmpX: 6, bmpY: 8, clipRight: 0x0a, clipBottom: 0x0c, p0A: 0x0e, p0C: 0x10 })

/** BOBS256 code offsets of the constant tables / default callbacks */
const CODE = Object.freeze({
  PlaneMaskStepTable: 0x5fd,
  PlanePtrRotateTable: 0x854,
  PlaneByteCarryTable: 0x894,
  PlaneSkipCarryTable: 0x8b4,
  SpritePlaneMaskStepTable: 0x8d4,
  DefaultRoutineClipCallback: 0x3d8,
  DefaultRoutineAddressCallback: 0x3dc,
})

const sj = (v) => (v & 0x8000) !== 0 // js / jns
const dsOf = (b, r) => (r.ds ?? b.sharedSeg) & 0xffff

// ------------------------------------------------------------------ pools

/**
 * BOBInit 0x6 (export): DS:SI = BobSystem, AX/BX/CX/DX = bitmaps/worlds/routines/fonts. Pools
 * from SI+120h in the order bitmaps (12h), worlds (12h), routines (0Ch), fonts (2Eh); counts
 * zeroed; Map Mask words at +0D4h..+0DCh.
 */
export function BOBInit(b, r) {
  const ds = dsOf(b, r)
  const si = r.si & 0xffff
  const { ax = 0, bx = 0, cx = 0, dx = 0 } = r
  const w = (o, v) => b.w16(ds, si + o, v)
  w(BS.bitmapMax, ax); w(BS.worldMax, bx); w(BS.routineMax, cx); w(BS.fontMax, dx) // 0x6-0xF
  const bmpBytes = u16(ax * 0x12) // 0x12-0x18 (MUL: low word)
  const routBytes = u16(cx * 0x0c)
  const worldBytes = u16(bx * 0x12)
  let bp = u16(si + 0x120) // 0x3A
  w(BS.bitmapPool, bp); bp = u16(bp + bmpBytes)
  w(BS.worldPool, bp); bp = u16(bp + worldBytes)
  w(BS.routinePool, bp); bp = u16(bp + routBytes)
  w(BS.fontPool, bp)
  w(BS.bitmapCount, 0); w(BS.worldCount, 0); w(BS.routineCount, 0); w(BS.fontCount, 0) // 0x50-0x5B
  w(BS.mapMask0, 0x0102); w(BS.mapMask1, 0x0202); w(BS.mapMask2, 0x0402); w(BS.mapMask3, 0x0802) // 0x5E-0x73
  w(BS.mapMaskAll, 0x0f02) // 0x77
  return { cf: 0, bp: u16(si + 0x120 + bmpBytes + worldBytes + routBytes) }
}

/** the four allocators share one shape; full pool = POP AX / STC / near RET from a far-called export: a crash */
function allocHandle(b, ds, bx, countOff, maxOff, tag, name) {
  const ax = b.r16(ds, bx + countOff)
  if (ax === b.r16(ds, bx + maxOff)) throw new BobsCrash(`${name}: pool full (near RET out of a far-called export - the original crashes)`)
  b.w16(ds, bx + countOff, ax + 1)
  return ax | tag
}

/** AllocHandleFromPool 0xCD: next bitmap handle (index | 8000h). */
export function AllocHandleFromPool(b, ds, bx) { return allocHandle(b, ds, bx, BS.bitmapCount, BS.bitmapMax, 0x8000, 'AllocHandleFromPool') }
/** AllocWorldHandle 0x184 (| 4000h) */
export function AllocWorldHandle(b, ds, bx) { return allocHandle(b, ds, bx, BS.worldCount, BS.worldMax, 0x4000, 'AllocWorldHandle') }
/** AllocRoutineHandle 0x2C5 (| 2000h) */
export function AllocRoutineHandle(b, ds, bx) { return allocHandle(b, ds, bx, BS.routineCount, BS.routineMax, 0x2000, 'AllocRoutineHandle') }

/** SlotAddressFromIndex 0x125: [BX+2] + 12h*(AX & 0FFFh) */
export function SlotAddressFromIndex(b, ds, bx, ax) { return u16((ax & 0x0fff) * 0x12 + b.r16(ds, bx + BS.bitmapPool)) }
/** WorldSlotAddressFromIndex 0x1E6: [BX+4] + 12h*(AX & 0FFFh) */
export function WorldSlotAddressFromIndex(b, ds, bx, ax) { return u16((ax & 0x0fff) * 0x12 + b.r16(ds, bx + BS.worldPool)) }
/** RoutineSlotAddressFromIndex 0x2D9: [BX+6] + 0Ch*(AX & 0FFFh) */
export function RoutineSlotAddressFromIndex(b, ds, bx, ax) { return u16((ax & 0x0fff) * 0x0c + b.r16(ds, bx + BS.routinePool)) }

/**
 * CopyOpenParamsIntoSlot 0xE1: w, h, +4, flags, pixel far pointer -> +0..+0Ah; draw page +0Ch =
 * pixel offset (+ pitch*height when flags bit0), +0Eh = pixel segment; +10h = pitch.
 */
export function CopyOpenParamsIntoSlot(b, ds, si, di) {
  const p = (o) => b.r16(ds, si + o)
  const w = (o, v) => b.w16(ds, di + o, v)
  w(0, p(0)); w(2, p(2)); w(4, p(4)); w(6, p(6)); w(8, p(8)); w(0x0a, p(0x0a)) // 0xE7-0x105
  const ax = p(6) & 1 ? u16(p(0x0c) * p(2)) : 0 // 0x106-0x111 (MUL low word)
  w(0x0c, ax + p(8)) // 0x113
  w(0x0e, p(0x0a))
  w(0x10, p(0x0c)) // 0x11C
}

/** the mode 0/1/2 shell of the four *Open exports (0x7F BOBBitmapOpen, 0x136 BOBWorldOpen, 0x244 BOBRoutineOpen) */
function openShell(b, r, alloc, slotOf, copy) {
  const ds = dsOf(b, r)
  const bx = r.bx & 0xffff
  const mode = r.ax & 0xff
  if (mode === 0) {
    const ax = alloc(b, ds, bx)
    copy(b, ds, r.si & 0xffff, slotOf(b, ds, bx, ax), bx)
    return { cf: 0, ax }
  }
  if (mode === 1) {
    let di = u16(bx + BS.handleList)
    let si = r.si & 0xffff
    for (;;) {
      const p = b.r16(ds, si); si = u16(si + 2) // lodsw
      if (p === 0) break
      const ax = alloc(b, ds, bx)
      copy(b, ds, p, slotOf(b, ds, bx, ax), bx)
      b.w16(ds, di, ax); di = u16(di + 2) // stosw, no bound check
    }
    b.w16(ds, di, 0)
    return { cf: 0, ax: 0, si: u16(bx + BS.handleList) }
  }
  if (mode === 2) {
    copy(b, ds, r.si & 0xffff, slotOf(b, ds, bx, r.cx & 0xffff), bx)
    return { cf: 0 }
  }
  return {} // AL > 2: RETF, flags/regs as they were
}

/** BOBBitmapOpen 0x7F (export): AL = 0 one (AX = handle), 1 list (SI = BX+0E0h), 2 re-open CX. */
export function BOBBitmapOpen(b, r) { return openShell(b, r, AllocHandleFromPool, SlotAddressFromIndex, (b_, ds, si, di) => CopyOpenParamsIntoSlot(b_, ds, si, di)) }
/** BOBBitmapClose 0x135: RETF. */
export function BOBBitmapClose() { return {} }

/**
 * CopyWorldOpenParamsIntoSlot 0x198: w, h, bitmap record address, bitmap x/y, clip right =
 * min(x + bitmap w, world w), clip bottom = min(y + bitmap h, world h) (unsigned jbe), +0Ah/+0Ch.
 */
export function CopyWorldOpenParamsIntoSlot(b, ds, si, di, bx) {
  const p = (o) => b.r16(ds, si + o)
  const w = (o, v) => b.w16(ds, di + o, v)
  const ww = p(0)
  const wh = p(2)
  w(0, ww); w(2, wh)
  const bmp = SlotAddressFromIndex(b, ds, bx, p(4)) // 0x1AA
  w(4, bmp)
  const x = p(6)
  const y = p(8)
  w(6, x); w(8, y)
  let ax = u16(x + b.r16(ds, bmp + BM.w)) // 0x1C5
  if (ax > ww) ax = ww
  w(0x0a, ax)
  ax = u16(y + b.r16(ds, bmp + BM.h)) // 0x1D1
  if (ax > wh) ax = wh
  w(0x0c, ax)
  w(0x0e, p(0x0a)); w(0x10, p(0x0c)) // 0x1DC-0x1E3
}

/** BOBWorldOpen 0x136 (export): as BOBBitmapOpen for worlds (handle | 4000h). */
export function BOBWorldOpen(b, r) { return openShell(b, r, AllocWorldHandle, WorldSlotAddressFromIndex, CopyWorldOpenParamsIntoSlot) }
/** BOBWorldClose 0x1F6: RETF. */
export function BOBWorldClose() { return {} }

/**
 * BOBWorldClip 0x1F7 (export): BX = system, AX = world, CX/DX = x/y, BP/SI = w/h. Out: CF, or
 * CX/DX = clipped left/top, BP/SI = right-left / bottom-top.
 */
export function BOBWorldClip(b, r) {
  const ds = dsOf(b, r)
  const bx0 = r.bx & 0xffff
  const di = WorldSlotAddressFromIndex(b, ds, bx0, r.ax)
  let cx = r.cx & 0xffff
  let dx = r.dx & 0xffff
  let bp = u16(r.bp + cx - 1) // 0x1FA
  let si = u16(r.si + dx - 1)
  const out = { di, ax: 0, bx: bx0 }
  const ax = b.r16(ds, di + WS.clipRight)
  out.ax = ax
  if (sj(ax)) return { ...out, cx, dx, bp, si, cf: 1 } // 0x205
  let bx = b.r16(ds, di + WS.clipBottom)
  out.bx = bx
  if (sj(bx)) return { ...out, cx, dx, bp, si, cf: 1 }
  if (s16(bp) > s16(ax)) bp = ax // 0x20E
  if (s16(si) > s16(bx)) si = bx
  let lx = b.r16(ds, di + WS.bmpX)
  if (sj(lx)) lx = 0
  bx = b.r16(ds, di + WS.bmpY)
  if (sj(bx)) bx = 0
  if (s16(cx) < s16(lx)) cx = lx // 0x22C
  if (s16(dx) < s16(bx)) dx = bx
  si = u16(si - dx) // 0x238
  if (sj(si)) return { di, ax: lx, bx, cx, dx, bp, si, cf: 1 }
  bp = u16(bp - cx)
  if (sj(bp)) return { di, ax: lx, bx, cx, dx, bp, si, cf: 1 }
  return { di, ax: lx, bx, cx, dx, bp, si, cf: 0 }
}

/**
 * CopyRoutineParamsWithDefaults 0x292: draw pointer as given; a null-segment clip pointer ->
 * CS:3D8h, a null-segment address pointer -> CS:3DCh (CS = b.codeSeg).
 */
export function CopyRoutineParamsWithDefaults(b, ds, si, di) {
  const p = (o) => b.r16(ds, si + o)
  const w = (o, v) => b.w16(ds, di + o, v)
  w(0, p(0)); w(2, p(2)) // 0x297-0x298
  if (p(6) === 0) { w(4, CODE.DefaultRoutineClipCallback); w(6, b.codeSeg) } else { w(4, p(4)); w(6, p(6)) }
  if (p(0x0a) === 0) { w(8, CODE.DefaultRoutineAddressCallback); w(0x0a, b.codeSeg) } else { w(8, p(8)); w(0x0a, p(0x0a)) }
}

/** BOBRoutineOpen 0x244 (export): routine objects (handle | 2000h). */
export function BOBRoutineOpen(b, r) { return openShell(b, r, AllocRoutineHandle, RoutineSlotAddressFromIndex, (b_, ds, si, di) => CopyRoutineParamsWithDefaults(b_, ds, si, di)) }
/** BOBRoutineClose 0x30D: RETF. */
export function BOBRoutineClose() { return {} }

/** LoadRoutineCallbacks 0x2E9: the routine record (12 bytes) -> BobSystem +4Ch..+57h. */
export function LoadRoutineCallbacks(b, ds, bx, ax) {
  const si = RoutineSlotAddressFromIndex(b, ds, bx, ax)
  for (let i = 0; i < 12; i += 2) b.w16(ds, bx + BS.cbDraw + i, b.r16(ds, si + i))
}

/**
 * BOBRoutineDraw 0x3E0 (export): BX = system, DI = routine, AX = world, CX/DX = x/y, DS:SI =
 * BobDrawParams, BP = flags. Calls the clip callback (CF -> done), the address callback and the
 * draw callback (far pointers). The defaults (CS:3D8h / CS:3DCh) are transcribed; any other
 * callback goes to `b.farCall(seg, off, regs, name)` if supplied, else NotTranscribed.
 */
export function BOBRoutineDraw(b, r) {
  const ds = dsOf(b, r)
  const bx = r.bx & 0xffff
  LoadRoutineCallbacks(b, ds, bx, r.di) // 0x3E4
  const di = WorldSlotAddressFromIndex(b, ds, bx, r.ax) // 0x3E8
  let regs = { ...r, ds, bx, di, ax: u16((r.ax & 0x0fff) * 0x12 + b.r16(ds, bx + BS.worldPool)) }
  const cb = (o, name) => {
    const off = b.r16(ds, bx + o)
    const seg = b.r16(ds, bx + o + 2)
    if (seg === b.codeSeg && off === CODE.DefaultRoutineClipCallback) {
      const s = SnapshotDrawRect(b, regs)
      return { ...regs, ...s }
    }
    if (seg === b.codeSeg && off === CODE.DefaultRoutineAddressCallback) {
      ComputeDestPlanarAddress(b, regs)
      return regs
    }
    if (b.farCall) return { ...regs, ...b.farCall(seg, off, regs, name) }
    throw new NotTranscribed(`BOBRoutineDraw: ${name} callback ${seg.toString(16)}:${off.toString(16)}`)
  }
  regs = cb(BS.cbClip, 'clip')
  if (regs.cf) return regs
  regs = cb(BS.cbAddress, 'address')
  regs = cb(BS.cbDraw, 'draw')
  return regs
}

// ------------------------------------------------------------------ BOBDraw

/**
 * BOBDraw 0x3F8 (export): BX = system, AX = world, CX/DX = x/y, DS:SI = BobDrawParams, BP = flags
 * (bit0 clip, bit1 upside down).
 */
export function BOBDraw(b, r) {
  const ds = dsOf(b, r)
  const bx = r.bx & 0xffff
  const di = WorldSlotAddressFromIndex(b, ds, bx, r.ax) // 0x3F9
  const regs = { ds, bx, di, si: r.si & 0xffff, cx: r.cx & 0xffff, dx: r.dx & 0xffff, bp: r.bp & 0xffff }
  const s = SnapshotDrawRect(b, regs) // 0x3FD
  if (s.cf) return { cf: 1 }
  regs.cx = s.cx; regs.dx = s.dx
  ComputeDestPlanarAddress(b, regs) // 0x402
  const w = b.r16(ds, bx + BS.drawW)
  if (w === 0 || sj(w)) return {} // 0x408-0x40C
  const h = b.r16(ds, bx + BS.drawH)
  if (h === 0 || sj(h)) return {}
  BlitPlanarRect(b, { ds, bx }) // 0x417
  return {}
}

/**
 * SnapshotDrawRect 0x41B: 9 parameter words -> BobSystem +1Eh; phase = (x - bitmap x) & 3; clip
 * when BP bit0 (left/right/top/bottom; with bit1 the bottom cut goes to clipTop, the top cut
 * nowhere). Out: {cf, cx, dx}.
 */
export function SnapshotDrawRect(b, { ds, bx, di, si, cx, dx, bp }) {
  for (let i = 0; i < 18; i += 2) b.w16(ds, bx + BS.drawW + i, b.r16(ds, si + i)) // rep movsw 0x428
  const S = (o, v) => b.w16(ds, bx + o, v)
  const G = (o) => b.r16(ds, bx + o)
  S(BS.phase, (cx - b.r16(ds, di + WS.bmpX)) & 3) // 0x42D
  S(BS.clipLeft, 0); S(BS.clipTop, 0)
  if (!(bp & 1)) return { cf: 0, cx, dx } // 0x442-0x448
  S(BS.drawFlags, bp)
  S(BS.clippedLeft, 0) // word: +4Ah and +4Bh
  let ax = u16(b.r16(ds, si) + cx) // 0x454
  let lim = b.r16(ds, di + WS.bmpX)
  if (sj(lim)) lim = 0
  if (s16(cx) < s16(lim)) {
    if (s16(ax) <= s16(lim)) return { cf: 1, cx, dx } // 0x465
    b.w8(ds, bx + BS.clippedLeft, 0xff)
    S(BS.drawW, ax - lim)
    S(BS.clipLeft, lim - cx)
    cx = lim
  }
  lim = b.r16(ds, di + WS.clipRight) // 0x480
  if (s16(lim) > s16(b.r16(ds, di + WS.w))) lim = b.r16(ds, di + WS.w)
  if (s16(ax) > s16(lim)) {
    if (s16(cx) >= s16(lim)) return { cf: 1, cx, dx } // 0x48F
    b.w8(ds, bx + BS.clippedRight, 0xff)
    S(BS.drawW, lim - cx)
  }
  ax = u16(b.r16(ds, si + 2) + dx) // 0x49C
  lim = b.r16(ds, di + WS.bmpY)
  if (sj(lim)) lim = 0
  if (s16(dx) < s16(lim)) {
    if (s16(ax) <= s16(lim)) return { cf: 1, cx, dx } // 0x4B0
    if (G(BS.drawFlags) & 2) {
      S(BS.drawH, ax - lim) // 0x4B9-0x4BE
      dx = lim
    } else {
      const t = u16(lim - dx)
      S(BS.clipTop, t) // 0x4C9
      S(BS.drawH, -(t - G(BS.drawH)))
      dx = lim
    }
  }
  lim = b.r16(ds, di + WS.clipBottom) // 0x4D7
  if (s16(lim) > s16(b.r16(ds, di + WS.h))) lim = b.r16(ds, di + WS.h)
  if (s16(ax) <= s16(lim)) return { cf: 0, cx, dx }
  if (s16(dx) >= s16(lim)) return { cf: 1, cx, dx } // 0x4E8
  if (G(BS.drawFlags) & 2) {
    S(BS.clipTop, ax - lim) // 0x4F1
    S(BS.drawH, lim - dx)
  } else S(BS.drawH, lim - dx) // 0x4FF
  return { cf: 0, cx, dx }
}

/**
 * ComputeDestPlanarAddress 0x50C: drawX/drawY = position in the bitmap; dstOff = (x >> 4... x/4,
 * unsigned) + y*pitch + draw page; with BP bit1 y += height and the pitch is negated.
 */
export function ComputeDestPlanarAddress(b, { ds, bx, di, cx, dx, bp }) {
  cx = u16(cx - b.r16(ds, di + WS.bmpX)) // 0x50C
  dx = u16(dx - b.r16(ds, di + WS.bmpY))
  b.w16(ds, bx + BS.drawX, cx)
  b.w16(ds, bx + BS.drawY, dx)
  if (bp & 2) dx = u16(dx + b.r16(ds, bx + BS.drawH)) // 0x51E
  const bmp = b.r16(ds, di + WS.bitmap)
  const pitch = b.r16(ds, bmp + BM.pitch)
  b.w16(ds, bx + BS.dstPitch, pitch)
  const off = u16((cx >>> 2) + pitch * dx + b.r16(ds, bmp + BM.drawOff)) // 0x526-0x536
  b.w16(ds, bx + BS.dstOff, off)
  b.w16(ds, bx + BS.dstSeg, b.r16(ds, bmp + BM.drawSeg))
  if (bp & 2) b.w16(ds, bx + BS.dstPitch, -pitch) // 0x54A
}

/**
 * BlitPlanarRect 0x54E: GC reset (Set/Reset 0, Enable 0, Rotate 0, Mode 40h, Bit Mask FFh), then
 * the planar copy (0x56E-0x5FC) or, with isSprite, the L2SS sprite path (0x619-0x824).
 */
export function BlitPlanarRect(b, { ds, bx }) {
  b.out(0x3ce, 0x0000, 2); b.out(0x3ce, 0x0001, 2); b.out(0x3ce, 0x0003, 2); b.out(0x3ce, 0x4005, 2); b.out(0x3ce, 0xff08, 2) // 0x54E-0x563
  const G = (o) => b.r16(ds, bx + o)
  const S = (o, v) => b.w16(ds, bx + o, v)
  if (G(BS.isSprite) !== 0) return blitSprite(b, ds, bx) // 0x564-0x56B
  const es = G(BS.dstSeg)
  let di = G(BS.dstOff)
  S(BS.srcOff, G(BS.srcOff) + G(BS.clipLeft)) // 0x574
  S(BS.srcOff, G(BS.srcOff) + G(BS.clipTop) * G(BS.srcPitch)) // 0x57A-0x582 (MUL low word)
  let tbl = CODE.PlaneMaskStepTable + 4 * G(BS.phase) // 0x585-0x58C
  S(BS.drawW, G(BS.drawW) >>> 2) // 0x590-0x597
  let sds = G(BS.srcSeg) // 0x59D
  let sbx = 0
  for (let plane = 0; plane < 4; plane++) {
    b.out(0x3c4, b.cs16(tbl), 2) // 0x5A5-0x5AB
    di = u16(di + b.cs16(tbl + 2)) // 0x5AC
    let si = u16(G(BS.srcOff) + sbx) // 0x5B5
    const w = G(BS.drawW)
    const dstStep = u16(G(BS.dstPitch) - w) // 0x5C6
    const srcStep = u16(G(BS.srcPitch) - w)
    let rows = G(BS.drawH) & 0xff // mov ah,cl: rows = low byte of the height (0 = 256)
    const n = w & 0xff // mov cl,al: bytes per row = low byte of the width
    let d = di
    do {
      for (let i = 0; i < n; i++) { b.w8(es, d, b.r8(sds, si)); d = u16(d + 1); si = u16(si + 1) } // rep movsb
      d = u16(d + dstStep)
      si = u16(si + srcStep)
      rows = (rows - 1) & 0xff
    } while (rows !== 0)
    // 0x5DC-0x5F1: next plane's source: bx += plane size (carry -> DS += 1000h), renormalised
    let ax = sds
    const sum = sbx + G(BS.srcPlaneSize)
    sbx = sum & 0xffff
    if (sum > 0xffff) ax = u16(ax + 0x1000)
    ax = u16(ax + (sbx >>> 4))
    sbx &= 0x0f
    sds = ax
    tbl += 4
  }
}

// frame offsets (BobSpriteBlitFrame)
const F = Object.freeze({
  rowRoutine: 0x00, colourAdd: 0x02, dst3: 0x04, dst2: 0x06, dst1: 0x08, dst0: 0x0a,
  mask3: 0x0c, mask2: 0x0e, mask1: 0x10, mask0: 0x12, skip3: 0x14, skip2: 0x16, skip1: 0x18, skip0: 0x1a,
  bytes3: 0x1c, bytes2: 0x1e, bytes1: 0x20, bytes0: 0x22, stream3: 0x24, stream2: 0x26, stream1: 0x28, stream0: 0x2a,
  pitch: 0x2c, dstOff: 0x2e, clipTop: 0x30, clipLeft: 0x32, h: 0x34, w: 0x36, x: 0x38,
})

/** BlitPlanarRect's sprite path 0x619-0x824 (frame BobSpriteBlitFrame modelled as a byte array) */
function blitSprite(b, ds, bx) {
  const G = (o) => b.r16(ds, bx + o)
  const fr = new Uint8Array(0x3c)
  const fw = (o, v) => { fr[o] = v & 0xff; fr[o + 1] = (v >> 8) & 0xff }
  const fg = (o) => fr[o] | (fr[o + 1] << 8)
  // pushes 0x61A-0x62C
  fw(F.x, G(BS.drawX)); fw(F.w, G(BS.drawW)); fw(F.h, G(BS.drawH)); fw(F.clipLeft, G(BS.clipLeft))
  fw(F.clipTop, G(BS.clipTop)); fw(F.dstOff, G(BS.dstOff)); fw(F.pitch, G(BS.dstPitch))
  const add = G(BS.colourAdd)
  const sds = G(BS.srcSeg) // lds si 0x632
  const ssi = G(BS.srcOff)
  fw(F.colourAdd, add)
  const alt = add !== 0 // 0x63A-0x647: 8F4h or 0ABBh
  fw(F.rowRoutine, alt ? 0x0abb : 0x08f4)
  const st = [b.r16(sds, ssi + 4), b.r16(sds, ssi + 6), b.r16(sds, ssi + 8), b.r16(sds, ssi + 0x0a)] // 0x64A-0x653
  let tb = ((fg(F.clipLeft) & 3) << 3) // 0x656-0x662 (8-bit and/add: low 2 bits * 8)
  if (tb === 0) {
    fw(F.stream0, st[0]); fw(F.stream1, st[1]); fw(F.stream2, st[2]); fw(F.stream3, st[3])
  } else {
    let p = 0 // BP-relative, 0x67A-0x692
    for (let k = 0; k < 4; k++) {
      p = (p + b.cs16(CODE.PlanePtrRotateTable + tb + 2 * k)) & 0xffff
      fw(p, st[k])
    }
  }
  let cx = fg(F.w) >>> 2 // 0x697-0x69C
  const cl = fg(F.clipLeft)
  if (cl !== 0) {
    fw(F.bytes0, cx); fw(F.bytes1, cx); fw(F.bytes2, cx); fw(F.bytes3, cx) // 0x6AA-0x6B3
    let ax = (cl & 0xff00) | ((cl & 0xff) >> 2) // shr al,1 x2: only AL
    const t = CODE.PlaneSkipCarryTable + tb
    ax = u16(ax + b.cs16(t)); fw(F.skip0, ax)
    ax = u16(ax + b.cs16(t + 2)); fw(F.skip1, ax)
    ax = u16(ax + b.cs16(t + 4)); fw(F.skip2, ax)
    ax = u16(ax + b.cs16(t + 6)); fw(F.skip3, ax)
  } else {
    const t = CODE.PlaneByteCarryTable + ((fg(F.w) & 3) << 3) // 0x6DC-0x6E8
    cx = u16(cx + b.cs16(t)); fw(F.bytes0, cx); fw(F.skip0, 0)
    cx = u16(cx + b.cs16(t + 2)); fw(F.bytes1, cx); fw(F.skip1, 0)
    cx = u16(cx + b.cs16(t + 4)); fw(F.bytes2, cx); fw(F.skip2, 0)
    cx = u16(cx + b.cs16(t + 6)); fw(F.bytes3, cx); fw(F.skip3, 0)
  }
  const top = fg(F.clipTop) // 0x713
  if (top !== 0) {
    for (const o of [F.stream0, F.stream1, F.stream2, F.stream3]) fw(o, SkipSpriteStreamRows(b, sds, fg(o), top))
  }
  let di = fg(F.dstOff) // 0x748
  const t = CODE.SpritePlaneMaskStepTable + ((fg(F.x) & 3) << 2) // 0x750-0x75A
  const planes = [[F.mask0, F.dst0], [F.mask1, F.dst1], [F.mask2, F.dst2], [F.mask3, F.dst3]]
  for (let k = 0; k < 4; k++) {
    fw(planes[k][0], b.cs16(t + 4 * k))
    di = u16(di + b.cs16(t + 4 * k + 2))
    fw(planes[k][1], di)
  }
  b.out(0x3ce, 0x0001, 2); b.out(0x3ce, 0x0003, 2); b.out(0x3ce, 0x4005, 2); b.out(0x3ce, 0xff08, 2) // 0x795-0x7A7
  const per = [[F.mask0, F.bytes0, F.stream0, F.dst0, F.skip0], [F.mask1, F.bytes1, F.stream1, F.dst1, F.skip1],
    [F.mask2, F.bytes2, F.stream2, F.dst2, F.skip2], [F.mask3, F.bytes3, F.stream3, F.dst3, F.skip3]]
  for (const [mk, by, sm, ds_, sk] of per) {
    b.out(0x3c4, fg(mk), 2)
    const dx = fg(by)
    if (dx === 0) continue
    const regs = { ds: sds, si: fg(sm), es: 0xa000, di: fg(ds_), cx: fg(F.h), bx: fg(sk), dx }
    if (alt) SpriteRowCopyRoutineAlt(b, regs, fr)
    else SpriteRowCopyRoutine(b, regs, fr)
  }
}

/**
 * SkipSpriteStreamRows 0x825: advances SI over CX rows of one L2SS plane stream (0FFh = end:
 * returns at once). Per command byte: high nibble then low nibble; 0 ends the row, bit 3 clear =
 * literal run (its data bytes skipped), bit 3 set = skip (no data).
 */
export function SkipSpriteStreamRows(b, ds, si, cx) {
  for (;;) {
    let al = b.r8(ds, si); si = u16(si + 1)
    if (al === 0xff) return si // 0x826
    let dl = al
    for (;;) {
      if (!(al & 0xf0)) break // 0x82C
      al >>= 4
      if (!(al & 8)) si = u16(si + al)
      al = dl
      if (!(al & 0x0f)) break
      if (!(al & 8)) si = u16(si + (al & 7))
      al = b.r8(ds, si); si = u16(si + 1); dl = al // 0x84C
    }
    cx = (cx - 1) & 0xffff // loop 0x851
    if (cx === 0) return si
  }
}

/**
 * The row decoder shared by SpriteRowCopyRoutine (0x8F4) and SpriteRowCopyRoutineAlt (0xABB):
 * the two are instruction-for-instruction the same state machine (Alt adds the frame's colour
 * byte to each literal pixel and guards its byte loops with JCXZ, which REP MOVSB does
 * implicitly). Transcribed as the original's control flow over registers and an explicit stack;
 * labels are the copy routine's (Alt's equivalents in brackets).
 *  - 0x8FF [AC6] row start with a left skip (BX != 0): 0FFh ends everything.
 *  - 0x90B [AD2] skip phase, high nibble; 0x948 [B1A] low nibble; 0x97F [B59] next byte.
 *    A literal run that ends the skip copies its remainder WITHOUT counting it against DX, and
 *    a skip command that overshoots advances DI by the excess, also uncounted.
 *  - 0x990 [B6B] counted phase (DX = bytes left), high nibble; 0x9C5 [BB4] low; 0x9F4 [BF1] next.
 *  - 0x9F7 [BF5] / 0xA0A [C0B] / 0xA1A [C1B] drain: consume the rest of the row's commands.
 *  - 0x982 [B5D] end of row (skip mode): DI = row start + pitch, --CX.
 *  - 0xA1D [C1E] no-skip rows; 0xA26 [C2A], 0xA5B [C76], 0xA8A [CB3], drain 0xA98/0xAAB/0xAB8
 *    [CC6/CD9/CE6], end of row 0xA8D [CB7].
 * The row count is CX with CH cleared (xor ch,ch): heights >= 256 lose their high byte.
 */
function spriteRows(b, r, fr, alt) {
  const ds = r.ds
  const es = r.es
  let si = r.si & 0xffff
  let di = r.di & 0xffff
  let cx = (r.cx & 0xff) // xor ch,ch
  let bx = r.bx & 0xffff
  let dx = r.dx & 0xffff
  let ax = 0 // xor ah,ah (al loaded before use)
  const add = fr[2]
  const pitch = fr[0x2c] | (fr[0x2d] << 8)
  const stack = []
  const push = (v) => stack.push(v & 0xffff)
  const pop = () => stack.pop()
  const lodsb = () => { ax = (ax & 0xff00) | b.r8(ds, si); si = u16(si + 1) }
  const movs = (n) => {
    for (let i = 0; i < n; i++) {
      const v = b.r8(ds, si)
      b.w8(es, di, alt ? (v + add) & 0xff : v)
      si = u16(si + 1); di = u16(di + 1)
    }
  }
  const al = () => ax & 0xff
  const setAl = (v) => { ax = (ax & 0xff00) | (v & 0xff) }
  let L = bx !== 0 ? 0x8ff : 0xa1d // 0x8F8
  for (;;) {
    switch (L) {
      // ---- left-skip rows
      case 0x8ff:
        lodsb()
        if (al() === 0xff) return // 0x904 -> 0x98F
        push(di); push(dx); push(cx); push(bx)
        L = 0x90b; break
      case 0x90b: {
        if (!(al() & 0xf0)) { L = 0x982; break }
        push(ax)
        setAl(al() >> 4)
        if (al() & 8) {
          setAl(al() & 7)
          bx = u16(bx - ax)
          if (bx === 0) { L = 0x9c5; break }
          if (!sj(bx)) { L = 0x948; break }
          bx = u16(-bx); di = u16(di + bx); L = 0x9c5; break
        }
        cx = (cx & 0xff00) | al() // mov cl,al (0x92E)
        bx = u16(bx - ax)
        if (bx !== 0 && !sj(bx)) { si = u16(si + ax); L = 0x948; break }
        bx = u16(bx + ax); si = u16(si + bx); bx = u16(bx - ax); bx = u16(-bx) // 0x93A-0x940
        cx = bx; movs(cx); cx = 0
        L = 0x9c5; break
      }
      case 0x948:
        ax = pop()
        if (!(al() & 0x0f)) { L = 0x982; break }
        if (al() & 8) {
          setAl(al() & 7)
          bx = u16(bx - ax)
          if (bx === 0) { L = 0x9f4; break }
          if (!sj(bx)) { L = 0x97f; break }
          bx = u16(-bx); di = u16(di + bx); L = 0x9f4; break
        }
        setAl(al() & 7)
        cx = (cx & 0xff00) | al()
        bx = u16(bx - ax)
        if (bx !== 0 && !sj(bx)) { si = u16(si + ax); L = 0x97f; break }
        bx = u16(bx + ax); si = u16(si + bx); bx = u16(bx - ax); bx = u16(-bx) // 0x971-0x977
        cx = bx; movs(cx); cx = 0
        L = 0x9f4; break
      case 0x97f:
        lodsb(); L = 0x90b; break
      case 0x982:
        bx = pop(); cx = pop(); dx = pop(); di = pop()
        di = u16(di + pitch)
        cx = u16(cx - 1)
        if (cx === 0) return
        L = 0x8ff; break
      // ---- counted phase after the skip
      case 0x990:
        if (!(al() & 0xf0)) { L = 0x982; break }
        push(ax)
        setAl(al() >> 4)
        if (al() & 8) {
          setAl(al() & 7)
          dx = u16(dx - ax)
          if (dx === 0 || sj(dx)) { L = 0xa0a; break }
          di = u16(di + ax); L = 0x9c5; break
        }
        cx = (cx & 0xff00) | al()
        dx = u16(dx - ax)
        if (dx !== 0 && !sj(dx)) { movs(cx); cx = 0; L = 0x9c5; break } // 0x9C3
        push(dx); dx = u16(dx + ax); cx = dx; movs(cx); cx = 0 // 0x9B5-0x9BA
        ax = pop(); ax = u16(-ax); si = u16(si + ax)
        L = 0xa0a; break
      case 0x9c5:
        ax = pop()
        if (!(al() & 0x0f)) { L = 0x982; break }
        if (al() & 8) {
          setAl(al() & 7)
          dx = u16(dx - ax)
          if (dx === 0 || sj(dx)) { L = 0xa1a; break }
          di = u16(di + ax); L = 0x9f4; break
        }
        setAl(al() & 7)
        cx = (cx & 0xff00) | al()
        dx = u16(dx - ax)
        if (dx !== 0 && !sj(dx)) { movs(cx); cx = 0; L = 0x9f4; break } // 0x9F2
        push(dx); dx = u16(dx + ax); cx = dx; movs(cx); cx = 0 // 0x9E4
        ax = pop(); ax = u16(-ax); si = u16(si + ax)
        L = 0xa1a; break
      case 0x9f4:
        lodsb(); L = 0x990; break
      // ---- drain (skip mode)
      case 0x9f7:
        if (!(al() & 0xf0)) { L = 0x982; break }
        push(ax)
        setAl(al() >> 4)
        if (!(al() & 8)) si = u16(si + ax)
        L = 0xa0a; break
      case 0xa0a:
        ax = pop()
        if (!(al() & 0x0f)) { L = 0x982; break }
        if (!(al() & 8)) { setAl(al() & 7); si = u16(si + ax) }
        L = 0xa1a; break
      case 0xa1a:
        lodsb(); L = 0x9f7; break
      // ---- rows without a left skip
      case 0xa1d:
        bx = di
        lodsb()
        if (al() === 0xff) return // 0xA97
        push(dx); push(cx)
        L = 0xa26; break
      case 0xa26:
        if (!(al() & 0xf0)) { L = 0xa8d; break }
        push(ax)
        setAl(al() >> 4)
        if (al() & 8) {
          setAl(al() & 7)
          dx = u16(dx - ax)
          if (dx === 0 || sj(dx)) { L = 0xaab; break }
          di = u16(di + ax); L = 0xa5b; break
        }
        cx = (cx & 0xff00) | al()
        dx = u16(dx - ax)
        if (dx !== 0 && !sj(dx)) { movs(cx); cx = 0; L = 0xa5b; break } // 0xA59
        push(dx); dx = u16(dx + ax); cx = dx; movs(cx); cx = 0 // 0xA4B
        ax = pop(); ax = u16(-ax); si = u16(si + ax)
        L = 0xaab; break
      case 0xa5b:
        ax = pop()
        if (!(al() & 0x0f)) { L = 0xa8d; break }
        if (al() & 8) {
          setAl(al() & 7)
          dx = u16(dx - ax)
          if (dx === 0 || sj(dx)) { L = 0xab8; break }
          di = u16(di + ax); L = 0xa8a; break
        }
        setAl(al() & 7)
        cx = (cx & 0xff00) | al()
        dx = u16(dx - ax)
        if (dx !== 0 && !sj(dx)) { movs(cx); cx = 0; L = 0xa8a; break } // 0xA88
        push(dx); dx = u16(dx + ax); cx = dx; movs(cx); cx = 0 // 0xA7A
        ax = pop(); ax = u16(-ax); si = u16(si + ax)
        L = 0xab8; break
      case 0xa8a:
        lodsb(); L = 0xa26; break
      case 0xa8d:
        cx = pop(); dx = pop()
        di = u16(bx + pitch)
        cx = u16(cx - 1) // loop 0xA94
        if (cx === 0) return
        L = 0xa1d; break
      case 0xa98:
        if (!(al() & 0xf0)) { L = 0xa8d; break }
        push(ax)
        setAl(al() >> 4)
        if (!(al() & 8)) si = u16(si + ax)
        L = 0xaab; break
      case 0xaab:
        ax = pop()
        if (!(al() & 0x0f)) { L = 0xa8d; break }
        if (!(al() & 8)) { setAl(al() & 7); si = u16(si + ax) }
        L = 0xab8; break
      case 0xab8:
        lodsb(); L = 0xa98; break
      default: throw new Error(`spriteRows: label ${L.toString(16)}`)
    }
  }
}

/** SpriteRowCopyRoutine 0x8F4: one plane of an L2SS sprite, pixels copied unchanged (see spriteRows). */
export function SpriteRowCopyRoutine(b, r, frame) { spriteRows(b, r, frame, false) }
/** SpriteRowCopyRoutineAlt 0xABB: as SpriteRowCopyRoutine, frame colour byte added to each pixel. */
export function SpriteRowCopyRoutineAlt(b, r, frame) { spriteRows(b, r, frame, true) }

// ------------------------------------------------------------------ bitmap swap / copy

/** BOBBitmapSwap 0x2192 (export): flags bit0 -> show/draw page pointers exchanged; AX = new show offset. */
export function BOBBitmapSwap(b, r) {
  const ds = dsOf(b, r)
  const di = SlotAddressFromIndex(b, ds, r.bx & 0xffff, r.ax)
  if (!(b.r16(ds, di + BM.flags) & 1)) return { ax: di, di }
  const g = (o) => b.r16(ds, di + o)
  const s = (o, v) => b.w16(ds, di + o, v)
  const seg = g(BM.showSeg); s(BM.showSeg, g(BM.drawSeg)); s(BM.drawSeg, seg)
  const off = g(BM.showOff); s(BM.showOff, g(BM.drawOff)); s(BM.drawOff, off)
  return { ax: g(BM.showOff), di }
}
/** BOBBitmapMove 0x21AF: RETF. */
export function BOBBitmapMove() { return {} }
/** BOBBitmapClear 0x21B0: RETF. */
export function BOBBitmapClear() { return {} }

/**
 * one axis of BOBBitmapCopy's clipping (x: 0x21D7-0x22DA, y: 0x22DD-0x23E2, same code with the
 * frame words dst +0/+2, src +4/+6, size +8/+0Ah and the slots' w / h). Returns false when
 * nothing is left (jmp 0x24E8).
 */
function clipAxis(f, oDst, oSrc, oSize, srcLim, dstLim) {
  let ax = f[oSize]
  let cx = f[oSrc]
  let dx = f[oDst]
  if (sj(cx)) {
    if (sj(dx)) {
      let si = u16(cx + ax)
      if (si === 0 || sj(si)) return false
      let di = u16(dx + ax)
      if (di === 0 || sj(di)) return false
      if (s16(si) > s16(di)) { f[oDst] = 0; f[oSrc] = u16(cx - dx); f[oSize] = di } else { f[oSrc] = 0; f[oDst] = u16(dx - cx); f[oSize] = si }
    } else {
      const si = u16(cx + ax)
      if (si === 0 || sj(si)) return false
      f[oSize] = si; f[oSrc] = 0; f[oDst] = u16(dx - cx)
    }
  } else if (sj(dx)) {
    const si = u16(dx + ax)
    if (si === 0 || sj(si)) return false
    f[oSize] = si; f[oSrc] = u16(cx - dx); f[oDst] = 0
  }
  ax = f[oSize]; cx = f[oSrc]; dx = f[oDst]
  let si = srcLim
  let di = dstLim
  if (!(s16(cx) < s16(si))) return false
  if (!(s16(dx) < s16(di))) return false
  cx = u16(cx + ax); dx = u16(dx + ax)
  if (s16(cx) > s16(si)) {
    if (s16(dx) > s16(di)) {
      si = u16(si - f[oSrc]); if (si === 0 || sj(si)) return false
      di = u16(di - f[oDst]); if (di === 0 || sj(di)) return false
      f[oSize] = s16(di) > s16(si) ? si : di
    } else {
      si = u16(si - f[oSrc]); if (si === 0 || sj(si)) return false
      f[oSize] = si
    }
  } else if (s16(dx) > s16(di)) {
    di = u16(di - f[oDst]); if (di === 0 || sj(di)) return false
    f[oSize] = di
  }
  return true
}

/**
 * BOBBitmapCopy 0x21B1 (export): BX = system, AX = source bitmap, CX = destination bitmap, DS:SI
 * = BobCopyParams. Clips, computes normalised far pointers (source -> +28h/+2Ah, destination ->
 * +2Ch/+2Eh), copies bottom-up when the destination rows start inside the source rows (same
 * test whatever the bitmaps), Graphics Mode 41h + Map Mask 0Fh, ceil(w/4) bytes per row with REP
 * MOVSB. Out: DS = the source segment when the copy ran (the routine leaves it so).
 */
export function BOBBitmapCopy(b, r) {
  const ds = dsOf(b, r)
  const bx = r.bx & 0xffff
  const si0 = r.si & 0xffff
  const p = (o) => b.r16(ds, si0 + o)
  // frame: +0 dstX, +2 dstY, +4 srcX, +6 srcY, +8 w, +0Ah h (0x21B1-0x21C5)
  const f = { 0: p(4), 2: p(6), 4: p(0), 6: p(2), 8: p(8), 0x0a: p(0x0a) }
  const src = SlotAddressFromIndex(b, ds, bx, r.ax) // 0x21C9
  const dst = SlotAddressFromIndex(b, ds, bx, r.cx)
  const g = (slot, o) => b.r16(ds, slot + o)
  if (!clipAxis(f, 0, 4, 8, g(src, BM.w), g(dst, BM.w))) return { ds }
  if (!clipAxis(f, 2, 6, 0x0a, g(src, BM.h), g(dst, BM.h))) return { ds }
  const S = (o, v) => b.w16(ds, bx + o, v)
  const G = (o) => b.r16(ds, bx + o)
  const farOf = (slot, y, x) => { // 0x23E7-0x241C
    const lin = (g(slot, BM.pitch) * y + (x >>> 2)) >>> 0 // MUL (32-bit) + ADC
    return { seg: u16(((lin >>> 4) & 0xffff) + g(slot, BM.drawSeg)), off: u16((lin & 0x0f) + g(slot, BM.drawOff)) }
  }
  const s = farOf(src, f[6], f[4])
  S(BS.srcSeg, s.seg); S(BS.srcOff, s.off)
  const d = farOf(dst, f[2], f[0])
  S(BS.isSprite, d.seg); S(BS.colourAdd, d.off)
  S(BS.dstPitch, g(dst, BM.pitch)) // 0x2457
  S(BS.phase, g(dst, BM.pitch) * g(dst, BM.h))
  S(BS.srcPitch, g(src, BM.pitch))
  S(BS.srcPlaneSize, g(src, BM.pitch) * g(src, BM.h))
  let ax = f[8] // 0x2479-0x2488: ceil(w / 4)
  const rnd = ax & 3
  ax >>>= 2
  if (rnd) ax = u16(ax + 1)
  f[8] = ax
  ax = f[6] // srcY
  const dy = f[2]
  if (!(dy < ax) && dy < u16(ax + f[0x0a])) { // 0x2491-0x249A, unsigned
    S(BS.colourAdd, G(BS.colourAdd) + G(BS.dstPitch) * u16(f[0x0a] - 1)) // 0x249C-0x24A5
    S(BS.srcOff, G(BS.srcOff) + G(BS.srcPitch) * u16(f[0x0a] - 1))
    S(BS.dstPitch, -G(BS.dstPitch))
    S(BS.srcPitch, -G(BS.srcPitch))
  }
  b.out(0x3ce, 0x4105, 2) // 0x24BA-0x24C7
  b.out(0x3c4, 0x0f02, 2)
  const sp = G(BS.srcPitch)
  const dp = G(BS.dstPitch)
  const es = G(BS.isSprite)
  let di = G(BS.colourAdd)
  const sds = G(BS.srcSeg)
  let si = G(BS.srcOff)
  let rows = f[0x0a]
  do { // 0x24D7-0x24E6 (loop: CX = 0 would be 65536 rows; the clip leaves h > 0)
    let a = si
    let c = di
    for (let i = 0; i < f[8]; i++) { b.w8(es, c, b.r8(sds, a)); a = u16(a + 1); c = u16(c + 1) }
    si = u16(si + sp)
    di = u16(di + dp)
    rows = u16(rows - 1)
  } while (rows !== 0)
  return { ds: sds }
}
