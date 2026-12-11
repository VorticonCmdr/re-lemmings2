/**
 * BOBS256.RKO font path (asm/BOBS256.asm 0x30E-0x3D7, 0xCE9-0x159A), transcribed one routine per
 * original routine, faithful first: BOBFontOpen / BOBFontClose and BOBFontDraw with its helpers
 * (printf-style '%' codes, '\' escapes, word wrap, glyph clipping, the three glyph routines).
 *
 * Convention: `fn(b, regs) -> outRegs` (b = createBobsContext). DS (BobSystem, font slot, the
 * BOBFontDraw parameter block, numBuf) defaults to b.sharedSeg; SS (BP-based accesses: the '%'
 * argument words, the glyph routines' [bp+...] reads after SetupGlyphBlit's XCHG) is always
 * b.sharedSeg, as in the game (SS = DS = 1000h).
 *
 * Register leaks the original has between glyphs are kept: ES (the glyph routines leave it at the
 * destination segment; the '%' parser sets it to DS) and CX through the '%' parser (CH feeds
 * %ld's leading-zero state). The Type1/TypeFF routines do not test SetupGlyphBlit's CF: on a
 * fully clipped glyph they run their plane loop on ClipGlyphRect's leftover registers (BX =
 * BobSystem read as a code-table offset, BP = clipped height as a stack offset) - reproduced, not
 * avoided (see GlyphPlaneLoop).
 */
import { BOBDraw, BOBRoutineDraw } from './bobs.js'

const u16 = (v) => v & 0xffff
/** cs:[off] - through the bound code segment when known (the unchecked-CF path reads past the blob) */
const cs16 = (b, off) => (b.codeSeg ? b.r16(b.codeSeg, off) : b.cs16(off))
const s16 = (v) => (v << 16) >> 16

/** BobSystem field offsets (asm/structs.inc) */
export const BS = Object.freeze({
  fontPool: 0x08, fontCount: 0x10, fontMax: 0x18,
  srcPitch: 0x24, srcSeg: 0x2a, dstPitch: 0x3e, phase: 0x40, dstOff: 0x42, dstSeg: 0x44,
  penX: 0x58, penY: 0x5a, fontWorld: 0x5c, wrapX: 0x5e, marginX: 0x60,
  glyphClipL: 0x62, glyphClipR: 0x64, glyphClipT: 0x66, glyphClipB: 0x68, glyphCutL: 0x6a, glyphCutT: 0x6c,
  textColour: 0x6e, glyphPlane0: 0x70, glyphBytes0: 0x78, numMinStart: 0x80, numMaxStart: 0x82,
  glyphRoutineArg: 0x84, glyphRoutine: 0x86, numBuf: 0x88, lineDX: 0x92,
  mapMaskAll: 0xd4, mapMask0: 0xd6, handleList: 0xe0,
})
/** BobFontSlot field offsets */
export const FS = Object.freeze({
  glyphW: 0x00, glyphH: 0x02, glyphType: 0x04, lineGap: 0x06, flags: 0x08, glyphOff: 0x0a, glyphSeg: 0x0c,
  remap: 0x0e, widths: 0x12, glyphBytes: 0x16, glyphRoutine: 0x1a, drawW: 0x1c, drawH: 0x1e,
  rowBytes: 0x22, planeBytes: 0x24, glyphPtr: 0x26, glyphPtrSeg: 0x28, SIZE: 0x2e,
})
/** code offsets of the glyph routines (stored in the font slot / BobSystem.glyphRoutine) */
export const GLYPH = Object.freeze({ Default: 0x10ec, Override: 0x1101, Type1: 0x111a, TypeFF: 0x1258 })
const TABLE = Object.freeze({ GlyphPlaneMaskStep: 0x14bc, GlyphPlanePtrRotate: 0x14d8, GlyphPlaneCarry: 0x1518 })

/** a full font pool: the original's POP AX / STC / near RET from inside a far-called export crashes */
export class BobPoolFull extends Error {}

// ------------------------------------------------------------------ BOBFontOpen

/** AllocFontHandle 0x3B3: next font handle (index | 1000h). */
function AllocFontHandle(b, ds, bx) {
  const ax = b.r16(ds, bx + BS.fontCount)
  if (ax === b.r16(ds, bx + BS.fontMax)) throw new BobPoolFull('AllocFontHandle: pool full (0x3C4: the original crashes)')
  b.w16(ds, bx + BS.fontCount, ax + 1)
  return (ax | 0x1000) & 0xffff
}

/** FontSlotAddressFromIndex 0x3C7: DI = [bx+8] + 2Eh*(handle & 0FFFh). */
export function FontSlotAddressFromIndex(b, ds, bx, ax) {
  return u16((ax & 0x0fff) * FS.SIZE + b.r16(ds, bx + BS.fontPool))
}

/** CopyFontOpenParamsIntoSlot 0x35C: 16h parameter bytes, then the derived fields and the glyph routine. */
function CopyFontOpenParamsIntoSlot(b, ds, si, di) {
  for (let i = 0; i < 0x16; i++) b.w8(ds, di + i, b.r8(ds, si + i)) // rep movsb, ES = DS
  const r = (o) => b.r16(ds, di + o)
  const w = (o, v) => b.w16(ds, di + o, v)
  w(FS.glyphBytes, r(FS.glyphW) * r(FS.glyphH)) // 0x36C mul: low word
  let ax = r(FS.glyphW)
  w(FS.drawW, ax)
  w(FS.drawH, r(FS.glyphH))
  w(FS.glyphPtrSeg, r(FS.glyphSeg))
  const round = (ax & 3) !== 0
  ax >>>= 2
  if (round) ax = u16(ax + 1)
  w(FS.rowBytes, ax)
  w(FS.planeBytes, ax * r(FS.drawH))
  let routine = GLYPH.Default // 0x397
  if (r(FS.glyphType) === 1) routine = GLYPH.Type1
  else if (r(FS.glyphType) === 0xff) routine = GLYPH.TypeFF
  w(FS.glyphRoutine, routine)
}

/**
 * BOBFontOpen 0x30E (export): AL = mode 0 (DS:SI params) -> AX = handle; 1 (DS:SI list of param
 * pointers) -> SI = BX+0E0h handle list; 2 (CX = handle) re-opens; AL > 2: nothing.
 */
export function BOBFontOpen(b, { ax = 0, bx, cx = 0, si = 0, ds = b.sharedSeg }) {
  const mode = ax & 0xff
  if (mode === 0) {
    const h = AllocFontHandle(b, ds, bx)
    CopyFontOpenParamsIntoSlot(b, ds, si, FontSlotAddressFromIndex(b, ds, bx, h))
    return { cf: 0, ax: h }
  }
  if (mode === 1) {
    let di = u16(bx + BS.handleList)
    for (;;) {
      const p = b.r16(ds, si); si = u16(si + 2)
      if (p === 0) break
      const h = AllocFontHandle(b, ds, bx)
      CopyFontOpenParamsIntoSlot(b, ds, p, FontSlotAddressFromIndex(b, ds, bx, h))
      b.w16(ds, di, h); di = u16(di + 2)
    }
    b.w16(ds, di, 0)
    return { cf: 0, si: u16(bx + BS.handleList) }
  }
  if (mode === 2) {
    CopyFontOpenParamsIntoSlot(b, ds, si, FontSlotAddressFromIndex(b, ds, bx, cx))
    return { cf: 0 }
  }
  return {}
}

/** BOBFontClose 0x3D7: RETF. */
export function BOBFontClose() { return {} }

// ------------------------------------------------------------------ BOBFontDraw

/**
 * BOBFontDraw 0xCEA (export): BX = BobSystem, AX = font handle, CX = world handle, DS:SI -> {+0
 * routine handle, +2 x, +4 y, +6 colour, +8 far string}, BP -> '%' argument words (SS).
 * Returns { es } (the leaked ES) for callers that care.
 */
export function BOBFontDraw(b, { ax, bx, cx, si, bp = 0, ds = b.sharedSeg, es = b.sharedSeg }) {
  const SS = b.sharedSeg
  const r16 = (o) => b.r16(ds, o)
  const w16 = (o, v) => b.w16(ds, o, v)
  const st = { b, ds, bx, es, bp }
  w16(bx + BS.fontWorld, cx)
  const di = FontSlotAddressFromIndex(b, ds, bx, ax)
  st.di = di
  w16(bx + BS.glyphRoutine, r16(di + FS.glyphRoutine))
  const lod = () => { const v = r16(si); si = u16(si + 2); return v }
  ax = lod()
  if (ax !== 0) { w16(bx + BS.glyphRoutineArg, ax); w16(bx + BS.glyphRoutine, GLYPH.Override) }
  cx = lod()
  ax = lod()
  w16(bx + BS.penX, cx); w16(bx + BS.penY, ax); w16(bx + BS.marginX, cx)
  const wd = u16((r16(bx + BS.fontWorld) & 0x0fff) * 0x12 + r16(bx + 4)) // WorldSlotAddressFromIndex 0x1E6 (0xD19)
  w16(bx + BS.glyphClipL, r16(wd + 6)); w16(bx + BS.glyphClipR, r16(wd + 0x0a))
  w16(bx + BS.glyphClipT, r16(wd + 8)); w16(bx + BS.glyphClipB, r16(wd + 0x0c))
  ax = r16(wd + 0)
  const bm = r16(wd + 4)
  w16(bx + BS.dstOff, r16(bm + 0x0c)); w16(bx + BS.dstSeg, r16(bm + 0x0e)); w16(bx + BS.dstPitch, r16(bm + 0x10))
  cx = r16(bm + 0x10) // 0xD45: CX = pitch
  w16(bx + BS.wrapX, ax - r16(di + FS.glyphW))
  w16(bx + BS.textColour, lod())
  // 0xD57: lds si,[si] -> DX:SI = string
  const strOff = r16(si)
  const strSeg = r16(si + 2)
  si = strOff
  let dx = strSeg
  const getc = () => { const v = b.r8(dx, si); si = u16(si + 1); return v }
  const glyph = (al) => DrawOneGlyph(st, al & 0xff)
  const SSr16 = (o) => b.r16(SS, o)

  /** output loop loc_E9F: AX = first digit address */
  const outputNumber = (start) => {
    const saveSi = si
    let p = r16(bx + BS.numMinStart)
    if (!(p < start)) p = start // jb: keep min
    const mx = r16(bx + BS.numMaxStart)
    if (!(p >= mx)) p = mx
    do {
      const al = b.r8(ds, p); p = u16(p + 1)
      glyph(al - 0x20)
    } while (p !== u16(bx + BS.lineDX))
    si = saveSi
  }

  for (;;) {
    let al = getc() // loc_D5C
    if (al === 0) break
    if (al === 0x0d) continue
    if (al === 0x0a) { FontNewLine(st); continue }
    if (al === 0x25) {
      // loc_DA6: '%'
      st.es = ds
      for (let i = 0; i < 10; i++) b.w8(ds, bx + BS.numBuf + i, 0x20)
      cx = 0
      w16(bx + BS.numMinStart, u16(bx + BS.lineDX))
      w16(bx + BS.numMaxStart, u16(bx + BS.lineDX - 0x0a))
      al = getc()
      if (al === 0x30) { // loc_E09
        for (let i = 0; i < 10; i++) b.w8(ds, bx + BS.numBuf + i, 0x30)
        cx = 0
        al = getc()
      }
      if (al >= 0x31 && al <= 0x39) { // loc_E37
        cx = u16(bx + BS.numBuf)
        w16(bx + BS.numMaxStart, u16(((10 - (al - 0x30)) & 0xff) + cx))
        al = getc()
      }
      if (al === 0x2e) { // loc_DD8
        al = getc()
        if (al >= 0x31 && al <= 0x39) { // loc_E1E
          cx = u16(bx + BS.numBuf)
          w16(bx + BS.numMinStart, u16(((10 - (al - 0x30)) & 0xff) + cx))
          al = getc()
        }
      }
      // loc_DE9
      if (al === 0x64) { // %d loc_ECF
        let v = SSr16(st.bp); st.bp = u16(st.bp + 2)
        const e = { b, ds, di: u16(bx + BS.numBuf + 5), bp: 0, ch: 0, cl: 0 }
        for (const p of [10000, 1000, 100, 10]) v = EmitDecimalDigit16(e, v, p)
        const c = (v + 0x30) & 0xff
        if (e.ch === 0) e.bp = e.di
        b.w8(ds, e.di, c); e.di = u16(e.di + 1)
        cx = (e.ch << 8) | e.cl
        outputNumber(e.bp)
      } else if (al === 0x78) { // %x loc_E66
        let v = SSr16(st.bp); st.bp = u16(st.bp + 2)
        let p = u16(bx + BS.numBuf + 6)
        cx = (cx & 0xff00) | 4
        for (let k = 0; k < 4; k++) {
          v = u16((v << 4) | (v >>> 12))
          b.w8(ds, p, HexNibbleToAscii(v & 0x0f)); p = u16(p + 1)
        }
        outputNumber(u16(bx + BS.numBuf + 6))
      } else if (al === 0x73) { // %s loc_1007
        const saveSi = si
        const sOff = SSr16(st.bp)
        const sSeg = SSr16(st.bp + 2)
        st.bp = u16(st.bp + 4)
        let p = sOff
        for (;;) {
          const c = b.r8(sSeg, p); p = u16(p + 1)
          if (c === 0) break
          glyph(c - 0x20)
        }
        si = saveSi
      } else if (al === 0x63) { // %c loc_1028
        const c = b.r8(SS, st.bp); st.bp = u16(st.bp + 1)
        glyph(c - 0x20)
      } else if (al === 0x6c) { // 'l' loc_E50
        al = getc()
        if (al === 0x64) { // %ld loc_F7B
          let lo = SSr16(st.bp)
          let hi = SSr16(st.bp + 2)
          st.bp = u16(st.bp + 4)
          const e = { b, ds, di: u16(bx + BS.numBuf), ch: (cx >> 8) & 0xff, cl: cx & 0xff }
          for (const p of [1000000000, 100000000, 10000000, 1000000, 100000]) {
            const r = EmitDecimalDigit32(e, ((hi << 16) | lo) >>> 0, p)
            hi = r >>> 16; lo = r & 0xffff
          }
          e.bp = 0
          for (const p of [10000, 1000, 100, 10]) lo = EmitDecimalDigit16(e, lo, p)
          b.w8(ds, e.di, (lo + 0x30) & 0xff); e.di = u16(e.di + 1)
          cx = (e.ch << 8) | e.cl
          outputNumber(u16(bx + BS.numBuf))
        } else if (al === 0x78) { // %lx loc_F32
          let a = SSr16(st.bp)
          let d = SSr16(st.bp + 2)
          st.bp = u16(st.bp + 4)
          let p = u16(bx + BS.numBuf + 2)
          for (let k = 0; k < 8; k++) {
            for (let s = 0; s < 4; s++) {
              const cd = d >>> 15
              d = u16(d << 1)
              const ca = a >>> 15
              a = u16((a << 1) | cd)
              if (ca) d |= 1
            }
            b.w8(ds, p, HexNibbleToAscii(a & 0x0f)); p = u16(p + 1)
          }
          cx = 0
          outputNumber(u16(bx + BS.numBuf + 2))
        }
      }
      continue
    }
    if (al === 0x5c) { // '\' loc_1034
      al = getc()
      if (al === 0x6e) { FontNewLine(st); continue }
      if (al !== 0x74) { glyph(al - 0x20); continue }
      // loc_104C: tab to the next 64-pixel stop
      const m = r16(bx + BS.marginX)
      const x = u16(u16(((r16(bx + BS.penX) - m) & 0xffc0) + 0x40) + m)
      w16(bx + BS.penX, x)
      if (s16(x) > s16(r16(bx + BS.wrapX))) {
        w16(bx + BS.penX, m)
        w16(bx + BS.penY, r16(bx + BS.penY) + r16(di + FS.glyphH) + r16(di + FS.lineGap))
      }
      continue
    }
    al = (al - 0x20) & 0xff // loc_D78
    if (al & 0x80) continue // js
    glyph(al)
  }
  // loc_D86
  w16(bx + BS.mapMask0, 0x0102); w16(bx + BS.mapMask0 + 2, 0x0202); w16(bx + BS.mapMask0 + 4, 0x0402); w16(bx + BS.mapMask0 + 6, 0x0802)
  w16(bx + BS.mapMaskAll, 0x0f02)
  return { es: st.es }
}

/** HexNibbleToAscii 0xEC5 */
export function HexNibbleToAscii(al) {
  al = (al + 0x30) & 0xff
  if (al > 0x39) al = (al + 7) & 0xff
  return al
}

/** EmitDecimalDigit16 0xF0D: one digit of DX by subtraction of BX; returns the remainder. */
function EmitDecimalDigit16(e, dx, bx) {
  let cl = 0
  for (;;) { cl = (cl + 1) & 0xff; const borrow = dx < bx; dx = u16(dx - bx); if (borrow) break }
  cl = (cl - 1) & 0xff
  dx = u16(dx + bx)
  e.cl = cl
  if (cl === 0 && e.ch === 0) { e.di = u16(e.di + 1); return dx }
  e.ch = (e.ch - 1) & 0xff
  if (e.ch === 0xff) e.bp = e.di
  e.b.w8(e.ds, e.di, (cl + 0x30) & 0xff); e.di = u16(e.di + 1)
  return dx
}

/** EmitDecimalDigit32 0xFE2: AX:DX value (here one 32-bit number), BX:BP power of ten. */
function EmitDecimalDigit32(e, v, p) {
  let cl = 0
  for (;;) { cl = (cl + 1) & 0xff; const borrow = v < p; v = (v - p) >>> 0; if (borrow) break }
  cl = (cl - 1) & 0xff
  v = (v + p) >>> 0
  e.cl = cl
  if (cl === 0 && e.ch === 0) { e.di = u16(e.di + 1); return v }
  e.ch = (e.ch - 1) & 0xff
  e.b.w8(e.ds, e.di, (cl + 0x30) & 0xff); e.di = u16(e.di + 1)
  return v
}

/** DrawOneGlyph 0x107B: AL = character index (char - 20h). */
function DrawOneGlyph(st, al) {
  const { b, ds, bx, di } = st
  const r16 = (o) => b.r16(ds, o)
  const rseg = r16(di + FS.remap + 2)
  if (rseg !== 0) al = b.r8(rseg, r16(di + FS.remap) + al) // xlat
  const m = al * r16(di + FS.glyphBytes) // 0x1097 mul
  b.w16(ds, di + FS.glyphPtr, u16(m) + r16(di + FS.glyphOff))
  const routine = r16(bx + BS.glyphRoutine)
  switch (routine) {
    case GLYPH.Default: GlyphDrawRoutineDefault(st); break
    case GLYPH.Override: GlyphDrawRoutineOverride(st); break
    case GLYPH.Type1: GlyphDrawRoutineType1(st); break
    case GLYPH.TypeFF: GlyphDrawRoutineTypeFF(st); break
    default: throw new Error(`DrawOneGlyph: call ${routine.toString(16)} - not a glyph routine`)
  }
  let ax
  if (r16(di + FS.flags) & 2) {
    // 0x10D5: proportional advance from the width table (ES restored)
    const wOff = r16(di + FS.widths)
    const wSeg = r16(di + FS.widths + 2)
    ax = u16(r16(bx + BS.penX) + b.r8(wSeg, wOff + al))
  } else {
    ax = u16(r16(bx + BS.penX) + r16(di + FS.glyphW))
  }
  b.w16(ds, bx + BS.penX, ax)
  if (s16(ax) > s16(r16(bx + BS.wrapX))) FontNewLine(st) // 0x10BD jle
}

/** FontNewLine 0x10C2 */
function FontNewLine({ b, ds, bx, di }) {
  b.w16(ds, bx + BS.penX, b.r16(ds, bx + BS.marginX))
  b.w16(ds, bx + BS.penY, b.r16(ds, bx + BS.penY) + b.r16(ds, di + FS.glyphH) + b.r16(ds, di + FS.lineGap))
}

/** GlyphDrawRoutineDefault 0x10EC: BOBDraw(SI = slot+1Ch, AX = fontWorld, CX/DX = pen, BP = 1). */
function GlyphDrawRoutineDefault(st) {
  const { b, ds, bx, di } = st
  const out = BOBDraw(b, { bx, ax: b.r16(ds, bx + BS.fontWorld), cx: b.r16(ds, bx + BS.penX), dx: b.r16(ds, bx + BS.penY), si: u16(di + FS.drawW), bp: 1, ds, es: st.es })
  if (out && out.es !== undefined) st.es = out.es
}

/** GlyphDrawRoutineOverride 0x1101: BOBRoutineDraw with DI = glyphRoutineArg. */
function GlyphDrawRoutineOverride(st) {
  const { b, ds, bx, di } = st
  const out = BOBRoutineDraw(b, { bx, ax: b.r16(ds, bx + BS.fontWorld), cx: b.r16(ds, bx + BS.penX), dx: b.r16(ds, bx + BS.penY), si: u16(di + FS.drawW), di: b.r16(ds, bx + BS.glyphRoutineArg), bp: 1, ds, es: st.es })
  if (out && out.es !== undefined) st.es = out.es
}

/** GlyphDrawRoutineType1 0x111A: opaque, 0 -> textColour low byte, else high byte. */
function GlyphDrawRoutineType1(st) { GlyphPlaneLoop(st, SetupGlyphBlit(st), false) }

/** GlyphDrawRoutineTypeFF 0x1258: transparent, pixel + textColour low byte. */
function GlyphDrawRoutineTypeFF(st) { GlyphPlaneLoop(st, SetupGlyphBlit(st), true) }

/**
 * The four plane blocks of Type1 (0x111E-0x1256) / TypeFF (0x125C-0x138C). `r` = registers as
 * SetupGlyphBlit left them (also on its unchecked CF path): bx = code-table offset, bp = BobSystem
 * (SS-relative), di, cl, es, lds = segment for LODSB.
 */
function GlyphPlaneLoop(st, r, tinted) {
  const b = st.b
  const SS = b.sharedSeg
  let { bx, di } = r
  const { bp, cl, es, lds } = r
  for (let k = 0; k < 4; k++) {
    b.out(0x3c4, cs16(b, bx), 2)
    di = u16(di + cs16(b, bx + 2))
    bx = u16(bx + 4)
    let si = b.r16(SS, bp + BS.glyphPlane0 + 2 * k)
    const ax = b.r16(SS, bp + BS.glyphBytes0 + 2 * k)
    if (ax === 0) continue
    const dx = b.r16(SS, bp + BS.textColour)
    const dstStep = u16(b.r16(SS, bp + BS.dstPitch) - ax)
    const srcStep = u16(b.r16(SS, bp + BS.srcPitch) - ax)
    const cols = ax & 0xff || 0x100
    const rows = cl || 0x100
    let d = di
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const v = b.r8(lds, si); si = u16(si + 1)
        if (tinted) {
          if (v === 0) d = u16(d + 1)
          else { b.w8(es, d, (v + dx) & 0xff); d = u16(d + 1) }
        } else {
          b.w8(es, d, v === 0 ? dx & 0xff : dx >> 8); d = u16(d + 1)
        }
      }
      d = u16(d + dstStep)
      si = u16(si + srcStep)
    }
  }
  st.es = es
}

/**
 * SetupGlyphBlit 0x138E. Returns the registers the glyph routines continue with. On CF (glyph
 * invisible) these are ClipGlyphRect's leftovers: BX = BobSystem, BP = its BP, DI = font slot,
 * CL = its CX, ES/DS untouched.
 */
function SetupGlyphBlit(st) {
  const { b, ds, bx, di } = st
  const r16 = (o) => b.r16(ds, o)
  const w16 = (o, v) => b.w16(ds, o, v)
  const c = ClipGlyphRect(st)
  if (c.cf) return { bx, bp: c.bp, di, cl: c.cx & 0xff, es: st.es, lds: ds }
  const savedBp = c.bp
  const width = c.ax
  let cx = u16(c.cx - r16(bx + BS.glyphClipL))
  w16(bx + BS.phase, cx & 3)
  const dx = u16(c.dx - r16(bx + BS.glyphClipT))
  let ax = u16(r16(bx + BS.dstPitch) * dx)
  cx >>>= 2
  ax = u16(ax + r16(bx + BS.dstOff) + cx)
  const es = r16(bx + BS.dstSeg)
  const dest = ax
  if ((r16(bx + BS.glyphCutL) | r16(bx + BS.glyphCutT)) !== 0) {
    // 0x13C3: clipped glyph, plane pointers rotated by the left cut
    let bpv = u16(r16(bx + BS.glyphCutL) - r16(bx + BS.glyphClipL))
    cx = u16(r16(di + FS.glyphPtr) + (bpv >>> 2))
    const rb = r16(di + FS.rowBytes)
    w16(bx + BS.srcPitch, rb)
    cx = u16(cx + u16(u16(r16(bx + BS.glyphCutT) - r16(bx + BS.glyphClipT)) * rb))
    bpv = (bpv & 3) * 16 + TABLE.GlyphPlanePtrRotate
    for (let k = 0; k < 4; k++) {
      if (k > 0) cx = u16(cx + r16(di + FS.planeBytes))
      cx = u16(cx + cs16(b, bpv + 4 * k + 2))
      w16(bx + cs16(b, bpv + 4 * k), cx)
    }
    w16(bx + BS.srcSeg, r16(di + FS.glyphPtrSeg))
  } else {
    // loc_1484
    let p = r16(di + FS.glyphPtr)
    for (let k = 0; k < 4; k++) { if (k > 0) p = u16(p + r16(di + FS.planeBytes)); w16(bx + BS.glyphPlane0 + 2 * k, p) }
    w16(bx + BS.srcSeg, r16(di + FS.glyphPtrSeg))
    w16(bx + BS.srcPitch, r16(di + FS.rowBytes))
  }
  // loc_142A
  const n = width & 3
  let q = width >>> 2
  if (n === 0) {
    for (let k = 0; k < 4; k++) w16(bx + BS.glyphBytes0 + 2 * k, q)
  } else {
    const t = n * 8 + TABLE.GlyphPlaneCarry
    for (let k = 0; k < 4; k++) { q = u16(q + cs16(b, t + 2 * k)); w16(bx + BS.glyphBytes0 + 2 * k, q) }
  }
  // loc_145D
  const table = u16(r16(bx + BS.phase) * 4 + TABLE.GlyphPlaneMaskStep)
  const lds = b.r16(b.sharedSeg, bx + BS.srcSeg) // mov ds,[bp+2Ah] (SS)
  b.out(0x3ce, 0x0000, 2); b.out(0x3ce, 0x0001, 2); b.out(0x3ce, 0x0003, 2); b.out(0x3ce, 0x4005, 2); b.out(0x3ce, 0xff08, 2)
  return { bx: table, bp: bx, di: dest, cl: savedBp & 0xff, es, lds }
}

/** ClipGlyphRect 0x1538: returns {cf, ax, bp, cx, dx} (registers on both exits). */
function ClipGlyphRect(st) {
  const { b, ds, bx, di } = st
  const r16 = (o) => b.r16(ds, o)
  b.w16(ds, bx + BS.glyphCutL, 0); b.w16(ds, bx + BS.glyphCutT, 0)
  let cx = r16(bx + BS.penX)
  let dx = r16(bx + BS.penY)
  let ax = u16(r16(di + FS.drawW) + cx)
  let bp = u16(r16(di + FS.drawH) + dx)
  const fail = () => ({ cf: 1, ax, bp, cx, dx })
  let si = r16(bx + BS.glyphClipL)
  if (s16(cx) < s16(si)) {
    if (s16(ax) < s16(si)) return fail()
    b.w16(ds, bx + BS.glyphCutL, si - cx)
    cx = si
  }
  if (!(s16(ax) < s16(r16(bx + BS.glyphClipR)))) ax = r16(bx + BS.glyphClipR)
  si = r16(bx + BS.glyphClipT)
  if (s16(dx) < s16(si)) {
    if (s16(bp) < s16(si)) return fail()
    b.w16(ds, bx + BS.glyphCutT, si - dx)
    dx = si
  }
  if (!(s16(bp) < s16(r16(bx + BS.glyphClipB)))) bp = r16(bx + BS.glyphClipB)
  ax = u16(ax - cx)
  if (ax === 0 || (ax & 0x8000)) return fail()
  bp = u16(bp - dx)
  if (bp === 0 || (bp & 0x8000)) return fail()
  return { cf: 0, ax, bp, cx, dx }
}
