/**
 * Text drawing: TEXT.RKO's PrintText (0x0001, far; the panel's free-text fields are its only
 * caller) with MeasureWordWidth (0x208), and the VGA.RKO glyph blitters it calls, DrawChar
 * (0x4078, far) and DrawMChar (0x4119, far). Faithful transcriptions (asm/TEXT.asm,
 * asm/VGA.asm); VRAM/ports through `world.vga`.
 *
 * PrintText runs on a TextContext at SS:BP (shared segment; the panel uses PT) and a string at
 * DS:SI (shared for the panel). Context: +0/+2/+4/+6 window x/y/w/h, +8 BOB world, +0Ah flags
 * (bit 0 DrawMChar, bit 1 draw to VGA directly, bit 2 measure whole runs, bits 3/4/5 centre /
 * right / left alignment), +0Bh BOB font, +0Dh/+0Fh font segment/offset, +27h 96 glyph widths,
 * +87h BOBFontDraw block, +93h/+95h pen x/y, +99h current character.
 */
import { NotTranscribed } from '../lemmings/world.js'
import { SHARED, segBytes, rd16, u16, s16 } from './segs.js'

/** DrawCharPlaneTable (0x40FD): (Map Mask, DI delta) pairs, read from pair x&3 */
export const DRAW_CHAR_PLANES = Object.freeze([0x102, 0, 0x202, 0, 0x402, 0, 0x802, 0, 0x102, 1, 0x202, 0, 0x402, 0])
const GC_WRITE_MODE0 = [0x0001, 0x0003, 0x4005, 0xff08]

/** a hang of the original (a loop that only ends on memory it never changes) */
export class TextHang extends Error {}

/**
 * DrawChar. In: AX = x, BX = y (pixels), DX = character, DS:SI -> font (64 bytes per glyph from
 * 20h: 4 planes x 8 rows x 2 bytes). Opaque 8x8 at y*60h + x>>2. ES must be A000h (not set
 * here: PrintText, the only caller, sets it); the JS always writes VRAM.
 */
export function DrawChar(w, { ax = 0, bx = 0, dx = 0, si = 0, ds } = {}) {
  const F = segBytes(w, ds)
  const vga = w.vga
  let bp = (ax & 3) * 2
  let di = u16((ax >>> 2) + u16(u16(bx << 5) * 3))
  for (const v of GC_WRITE_MODE0) vga.out(0x3ce, v, 2)
  si = u16(si + u16((dx - 0x20) << 6))
  for (let k = 0; k < 4; k++, bp += 2) {
    vga.out(0x3c4, DRAW_CHAR_PLANES[bp], 2)
    di = u16(di + DRAW_CHAR_PLANES[bp + 1])
    let d = di
    for (let r = 0; r < 8; r++) {
      vga.write(d, F[si]); si = u16(si + 1); d = u16(d + 1)
      vga.write(d, F[si]); si = u16(si + 1); d = u16(d + 0x5f)
    }
  }
}

/**
 * DrawMChar: as DrawChar, transparent (zero bytes skipped); space draws nothing and the glyphs
 * start at 21h (font + (DX-21h)*64).
 */
export function DrawMChar(w, { ax = 0, bx = 0, dx = 0, si = 0, ds } = {}) {
  dx = u16(dx - 0x20)
  if (dx === 0) return
  const F = segBytes(w, ds)
  const vga = w.vga
  si = u16(si + u16(u16(dx - 1) << 6))
  let bp = (ax & 3) * 2
  let di = u16((ax >>> 2) + u16(u16(bx << 5) * 3))
  for (const v of GC_WRITE_MODE0) vga.out(0x3ce, v, 2)
  for (let k = 0; k < 4; k++, bp += 2) {
    vga.out(0x3c4, DRAW_CHAR_PLANES[bp], 2)
    di = u16(di + DRAW_CHAR_PLANES[bp + 1])
    let d = di
    for (let r = 0; r < 8; r++) {
      const a = F[si]; si = u16(si + 1)
      if (a !== 0) vga.write(d, a)
      const b = F[si]; si = u16(si + 1)
      if (b !== 0) vga.write(u16(d + 1), b)
      d = u16(d + 0x60)
    }
  }
}

/**
 * MeasureWordWidth (TEXT 0x208, near): CX = sum of the widths of the characters 20h..7Fh from
 * DS:SI (one character unless flag bit 2 is set); SI is left ON the first character not
 * measured (or on the single measured one). AL = each character - 20h, then (if measured) AX =
 * its width: returns {cx, si, ax} (AX matters to the alignment codes, see there).
 */
function MeasureWordWidth(w, S, si, bp, ax = 0) {
  let cx = 0
  for (;;) {
    const al = (S[si] - 0x20) & 0xff
    si = u16(si + 1)
    ax = (ax & 0xff00) | al
    if (al & 0x80 || al > 0x5f) break
    ax = w.rd8(u16(bp + 0x27 + al))
    cx = u16(cx + ax)
    if (!(w.rd8(bp + 0x0a) & 4)) break
  }
  return { cx, si: u16(si - 1), ax }
}

/**
 * PrintText (TEXT.RKO 0x0001). In: DS:SI -> string, BP -> TextContext (shared). Characters >= 20h
 * (signed: 80h..FFh are control codes) except '%' are drawn at (penX, penY + winY) with
 * DrawChar/DrawMChar (flag bit 1; DS:SI = the context's font) or BOBFontDraw (bit 1 clear, by
 * name: not transcribed), pen x += width; then (unless bit 2 is set and the next character is
 * not a space) the next run is measured and wraps (pen y + 12, re-align) when it passes winX +
 * winW. Control codes 00h..0Dh: end, set pen, set/clear DrawMChar, left/centre/right align, set
 * window (pen = 0,0), no-op, set/clear bit 2, set bit 1, 0Ch (original bug: ORs 0FDh instead of
 * clearing bit 1), newline. Codes 0Eh..1Fh/80h..FFh jump past the 14-entry table:
 * NotTranscribed. Out: {si} past the 00h.
 */
export function PrintText(w, { si = 0, bp = 0, ds = SHARED } = {}) {
  const S = segBytes(w, ds)
  const r16 = (o) => w.rd16(u16(bp + o))
  const w16 = (o, v) => w.wr16(u16(bp + o), v)
  const flags = () => w.rd8(u16(bp + 0x0a))
  const setFlags = (v) => w.wr8(u16(bp + 0x0a), v)
  const lods = () => { const v = S[si]; si = u16(si + 1); return v }
  let guard = 0
  let L = 'top'
  for (;;) {
    if (++guard > 1e6) throw new TextHang('PrintText loops forever')
    switch (L) {
      case 'top': {
        const al = lods()
        if (al < 0x20 || al >= 0x80) { L = al; break }
        if (al === 0x25) break
        w.wr8(u16(bp + 0x99), al)
        if (flags() & 2) {
          const regs = { ax: r16(0x93), bx: u16(r16(0x95) + r16(0x02)), dx: al, si: r16(0x0f), ds: r16(0x0d) }
          if (flags() & 1) DrawMChar(w, regs); else DrawChar(w, regs)
        } else {
          w16(0x95, r16(0x95) + r16(0x02))
          w.call('BOBFontDraw', { ax: r16(0x0b), cx: r16(0x08), si: u16(bp + 0x87), bx: w.at.BOB })
          w16(0x95, r16(0x95) - r16(0x02))
        }
        w16(0x93, r16(0x93) + w.rd8(u16(bp + 0x27 + ((al - 0x20) & 0xff))))
        if ((flags() & 4) && S[si] !== 0x20) break
        const m = MeasureWordWidth(w, S, si, bp)
        const cx = u16(m.cx + r16(0x93))
        if (!(s16(cx) > s16(u16(r16(0) + r16(4))))) break
        if (!(flags() & 4)) si = u16(si - 1)
        w16(0x95, r16(0x95) + 0x0c)
        si = u16(si + 1)
        L = flags() & 0x20 ? 4 : flags() & 8 ? 5 : 6
        break
      }
      case 0: return { si }
      case 1: w16(0x93, rd16(S, si)); w16(0x95, rd16(S, si + 2)); si = u16(si + 4); L = 'top'; break
      case 2: setFlags(flags() | 1); L = 'top'; break
      case 3: setFlags(flags() & 0xfe); L = 'top'; break
      case 4: setFlags((flags() & 0xc7) | 0x20); w16(0x93, r16(0)); L = 'top'; break
      case 5: case 6: {
        const centre = L === 5
        let ax = 0
        let dx = 0
        let p = si
        for (;;) {
          if (++guard > 1e6) throw new TextHang('PrintText alignment loops forever')
          setFlags((flags() & 0xc7) | (centre ? 8 : 0x10))
          // (original quirk: MeasureWordWidth leaves AX = the last width / character - 20h, so
          // the two plain exits use that instead of the run's width)
          const m = MeasureWordWidth(w, S, p, bp, ax)
          p = m.si
          ax = m.ax
          dx = u16(dx + m.cx)
          if (s16(dx) >= s16(r16(4))) break
          const c = S[p]
          if (c === 0 || c === 0x0d) { ax = dx; break }
          if (((c << 24) >> 24) < 0x20) break
          ax = dx
        }
        let v = u16(r16(4) - ax)
        if (centre) v >>>= 1
        w16(0x93, v + r16(0))
        L = 'top'
        break
      }
      case 7:
        w16(0, rd16(S, si)); w16(2, rd16(S, si + 2)); w16(4, rd16(S, si + 4)); w16(6, rd16(S, si + 6))
        si = u16(si + 8)
        w16(0x93, 0); w16(0x95, 0)
        L = 'top'; break
      case 8: L = 'top'; break
      case 9: setFlags(flags() | 4); L = 'top'; break
      case 10: setFlags(flags() & 0xfb); L = 'top'; break
      case 11: setFlags(flags() | 2); L = 'top'; break
      case 12: setFlags(flags() | 0xfd); L = 'top'; break
      case 13:
        w16(0x95, r16(0x95) + 0x0c)
        L = flags() & 0x20 ? 4 : flags() & 8 ? 5 : 6
        break
      default:
        throw new NotTranscribed(`PrintText control code ${L.toString(16)} is past PrintTextControlCodeTable`)
    }
  }
}
