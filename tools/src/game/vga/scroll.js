/**
 * VGA.RKO scroll path: ReplaceBack (+ the four edge copies), the strip routines that draw the
 * map row/column scrolling into view (DrawTopStrip/BottomStrip/LeftStrip/RightStrip +
 * DrawTileRowToBack/DrawTileColumnToBack), SetScroll / SetScrollNoPan / SetCRTCStartAndPan
 * (CRTC start address, pel panning, ScreenYTable), WaitBlank, and L2.RKO's DrawStrips (the
 * small driver that copies L2's scroll snapshot into SCREEN/MAP and calls the strips).
 * Faithful transcriptions of asm/VGA.asm / asm/L2.asm on the original memory layout; VRAM and
 * ports go through `world.vga` (hw.js; the latch copies use its read + write mode 1).
 *
 * The tile-redraw ("dirty") maps DirtyMapA/B (shared 38AEh / 3E1Eh, 26 rows x 30h bytes, one
 * byte per 8x8 cell of the 384-pixel draw page; DirtyMapPtrs[0] is the current one, WaitBlank
 * swaps them) are what DrawBackBlock/DrawFillPixels/DrawPointList mark and ReplaceBack consumes;
 * the strips shift them with the view.
 */
import { u16 } from '../lemmings/world.js'
import { V, MAPF, SCRF } from './layout.js'
import { farOf, gcWriteMode0, blitTile16x8 } from './background.js'

const T = 0x43c8 // PageRowAddrTableA
const S = (w, f) => w.rd16(w.at.VGA + V.SCREEN + f)
const xb4 = (w) => S(w, SCRF.xByte) & 0xfffc
/** PageRowAddrTableA[pageRowSel >> 3]: pointer to the background page's 26 row addresses */
const bgRows = (w) => w.rd16(u16(w.at.VGA + T + ((S(w, SCRF.pageRowSel) >>> 3) * 2)))

/** latch copy A000:si -> A000:di (read loads the latches, write mode 1 stores them) */
const movsb = (vga, si, di) => { vga.read(si); vga.write(di, 0) }
const latchMode = (vga) => { vga.out(0x3ce, 0x4105, 2); vga.out(0x3c4, 0x0f02, 2) }

/**
 * CopyRightEdgeToDrawPage (0x439C, near) / CopyLeftEdgeToDrawPage (0x4423): latch-copy the
 * background's byte column 5Ch (left: 0) of all 26 x 8 lines, 4 bytes wide, to the same column
 * of SCREEN.drawPage.
 */
export function CopyEdgeToDrawPage(w, right) {
  const vga = w.vga
  latchMode(vga)
  let di = u16(S(w, SCRF.drawPage) + (right ? 0x5c : 0))
  let bx = bgRows(w)
  const dx = u16(xb4(w) + (right ? 0x5c : 0))
  for (let r = 0; r < 26; r++) {
    let si = u16(w.rd16(bx) + dx)
    for (let l = 0; l < 8; l++) {
      for (let k = 0; k < 4; k++) { movsb(vga, si, di); si = u16(si + 1); di = u16(di + 1) }
      di = u16(di + 0x5c)
      si = u16(si + 0x5c)
    }
    bx = u16(bx + 2)
  }
}
export const CopyRightEdgeToDrawPage = (w) => CopyEdgeToDrawPage(w, true)
export const CopyLeftEdgeToDrawPage = (w) => CopyEdgeToDrawPage(w, false)

/**
 * CopyTopRowToDrawPage (0x44A4, near) / CopyBottomRowToDrawPage (0x44DD): latch-copy 300h bytes
 * (one tile row) from background row 0 (bottom: row 24, table entry +30h) to SCREEN.drawPage
 * (bottom: + 4800h).
 */
export function CopyRowToDrawPage(w, bottom) {
  const vga = w.vga
  latchMode(vga)
  let di = u16(S(w, SCRF.drawPage) + (bottom ? 0x4800 : 0))
  let si = u16(w.rd16(u16(bgRows(w) + (bottom ? 0x30 : 0))) + xb4(w))
  for (let i = 0; i < 0x300; i++) { movsb(vga, si, di); si = u16(si + 1); di = u16(di + 1) }
}
export const CopyTopRowToDrawPage = (w) => CopyRowToDrawPage(w, false)
export const CopyBottomRowToDrawPage = (w) => CopyRowToDrawPage(w, true)

/** `rep movsb` latch copy of cx bytes; returns [si, di] */
function repMovsb(vga, si, di, cx) {
  for (; cx; cx--) { movsb(vga, si, di); si = u16(si + 1); di = u16(di + 1) }
  return [si, di]
}

/**
 * ReplaceBack (0x419A, far): restore the draw page from the background page.
 *  - SCREEN.modeFlags 200h or 100h: whole-page latch copy (0x42EA): bit 40h: 600h bytes from
 *    F360h + (xByte & ~3) to backPage, then 4800h from backPage + 600h to F60h + (xByte & ~3);
 *    else bit 80h: 4800h from backPage to drawPage, then 600h from F360h + (xByte & ~3);
 *    else pageRowSel*60h bytes backPage -> drawPage, then, when 4E00h minus that is positive,
 *    the rest from F60h + (xByte & ~3). The dirty map is left alone.
 *  - else: bit 8 -> right edge copy, else bit 10h -> left edge (one of the two); bit 4 -> top
 *    row, else bit 2 -> bottom row; then for each of 26 rows every run of 1-bytes in the current
 *    dirty map is latch-copied as 8x8 cells from the background row (PageRowAddrTableA +
 *    (xByte & ~3)) to drawPage + row*300h (bits C0h: the other way round). Quirk: a run that
 *    ends on a 0 byte copies that cell too (the length is taken from `repe scasb`'s count before
 *    its final decrement). Then the whole current dirty map (270h words) is zeroed.
 */
export function ReplaceBack(w) {
  const A = w.at.VGA
  const vga = w.vga
  const flags = () => S(w, SCRF.modeFlags)
  if (flags() & 0x300) {
    latchMode(vga)
    const f = flags()
    if (f & 0x40) {
      const bx = xb4(w)
      repMovsb(vga, u16(0xf360 + bx), S(w, SCRF.backPage), 0x600)
      repMovsb(vga, u16(S(w, SCRF.backPage) + 0x600), u16(0xf60 + bx), 0x4800)
    } else if (f & 0x80) {
      const [, di] = repMovsb(vga, S(w, SCRF.backPage), S(w, SCRF.drawPage), 0x4800)
      repMovsb(vga, u16(0xf360 + xb4(w)), di, 0x600)
    } else {
      const ax = u16(Math.imul(S(w, SCRF.pageRowSel), 0x60))
      const [, di] = repMovsb(vga, S(w, SCRF.backPage), S(w, SCRF.drawPage), ax)
      const cx = u16(0x4e00 - ax)
      if (cx !== 0 && !(cx & 0x8000)) repMovsb(vga, u16(0xf60 + xb4(w)), di, cx)
    }
    return
  }
  if (flags() & 8) CopyRightEdgeToDrawPage(w)
  else if (flags() & 0x10) CopyLeftEdgeToDrawPage(w)
  if (flags() & 4) CopyTopRowToDrawPage(w)
  else if (flags() & 2) CopyBottomRowToDrawPage(w)
  latchMode(vga)
  let tbl = bgRows(w)
  let draw = S(w, SCRF.drawPage)
  let di = w.rd16(A + V.DirtyMapPtrs)
  for (let r = 0; r < 26; r++) {
    let si = u16(w.rd16(tbl) + xb4(w))
    let bx = draw
    if (flags() & 0xc0) [bx, si] = [si, bx]
    let cx = 0x30
    for (;;) {
      // repne scasb (AL = 1)
      let zf = false
      while (cx) { zf = w.rd8(di) === 1; di = u16(di + 1); cx--; if (zf) break }
      if (!zf) break
      // repe scasb
      const before = cx
      while (cx) { zf = w.rd8(di) === 1; di = u16(di + 1); cx--; if (!zf) break }
      const dx0 = u16(before + 1)
      const off = u16((0x30 - dx0) * 2)
      let d = u16(bx + off)
      let s = u16(si + off)
      const n = u16(dx0 - cx)
      const bp = u16(0x60 - 2 * n)
      for (let l = 0; l < 8; l++) {
        for (let k = 0; k < n; k++) {
          movsb(vga, s, d); s = u16(s + 1); d = u16(d + 1)
          movsb(vga, s, d); s = u16(s + 1); d = u16(d + 1)
        }
        d = u16(d + bp)
        s = u16(s + bp)
      }
      if (!cx) break
    }
    tbl = u16(tbl + 2)
    draw = u16(draw + 0x300)
  }
  di = w.rd16(A + V.DirtyMapPtrs)
  for (let i = 0; i < 0x4e0; i++) w.wr8(u16(di + i), 0)
}

/**
 * DrawTileRowToBack (0x46CD, near): 24 map tiles along the row SS:[si] (column offsets from
 * bx) into the background at di (BlitTile16x8 steps right).
 */
function DrawTileRowToBack(w, fm, si, bx, di) {
  const M = w.at.MAP
  const mapSeg = w.rd16(M + MAPF.mapSeg)
  gcWriteMode0(w.vga)
  const row = w.rd16(si)
  for (let c = 0; c < 24; c++) {
    const v = fm.rd16(mapSeg, u16(w.rd16(bx) + row + 2))
    const tile = (((v & 0xff) << 8) | (v >> 8)) & 0x3ff
    di = blitTile16x8(w, fm, u16((tile << 3) + w.rd16(M + MAPF.tileSeg)), di)
    bx = u16(bx + 2)
  }
}

/**
 * DrawTileColumnToBack (0x48DB, near): 26 map tiles down the column at offset bx (row pointers
 * SS:si) into background rows SS:di + (xByte & ~3) + cx.
 */
function DrawTileColumnToBack(w, fm, si, bx, di, cx) {
  const M = w.at.MAP
  const mapSeg = w.rd16(M + MAPF.mapSeg)
  gcWriteMode0(w.vga)
  const dx = u16(xb4(w) + cx)
  for (let r = 0; r < 26; r++) {
    const v = fm.rd16(mapSeg, u16(bx + w.rd16(si) + 2))
    const tile = (((v & 0xff) << 8) | (v >> 8)) & 0x3ff
    blitTile16x8(w, fm, u16((tile << 3) + w.rd16(M + MAPF.tileSeg)), u16(w.rd16(di) + dx), true)
    di = u16(di + 2)
    si = u16(si + 2)
  }
}

/** the strips' first map column: (scrollX + 10h, + pixWidth when negative) >> 4 */
function stripColumn(w) {
  const M = w.at.MAP
  let bx = u16(w.rd16(M + MAPF.scrollX) + 0x10)
  if (bx & 0x8000) bx = u16(bx + w.rd16(M + MAPF.pixWidth))
  return (bx >>> 4) * 2
}

/** shared-chunk byte moves (rep movsb/movsw, forward or with std backward) */
function moveBytes(w, dst, src, n, backward) {
  if (!backward) for (let i = 0; i < n; i++) w.wr8(u16(dst + i), w.rd8(u16(src + i)))
  else for (let i = 0; i < n; i++) w.wr8(u16(dst - i), w.rd8(u16(src - i)))
}
/** `std; rep movsw` from si to di (words, both decreasing) */
function moveWordsBackward(w, di, si, n) {
  for (; n; n--) { w.wr16(di, w.rd16(si)); di = u16(di - 2); si = u16(si - 2) }
}

/**
 * DrawBottomStrip (0x464A, far): map row (scrollY + C0h) >> 3 into background row 24,
 * CopyBottomRowToDrawPage, both dirty maps moved up one 30h-byte row (258h words) and their last
 * row cleared.
 */
export function DrawBottomStrip(w) {
  const A = w.at.VGA
  const M = w.at.MAP
  const fm = farOf(w)
  const si = u16(w.rd16(M + MAPF.rowTable) + ((u16(w.rd16(M + MAPF.scrollY) + 0xc0) >>> 3) * 2))
  const bx = u16(stripColumn(w) + w.rd16(M + MAPF.colTable))
  const di = u16(w.rd16(u16(bgRows(w) + 0x30)) + xb4(w))
  DrawTileRowToBack(w, fm, si, bx, di)
  CopyBottomRowToDrawPage(w)
  moveBytes(w, A + 0x38ae, A + 0x38de, 0x4b0, false)
  moveBytes(w, A + 0x3e1e, A + 0x3e4e, 0x4b0, false)
  for (let i = 0; i < 0x30; i++) { w.wr8(A + 0x3d5e + i, 0); w.wr8(A + 0x42ce + i, 0) }
}

/**
 * DrawTopStrip (0x47DA, far): map row scrollY >> 3 into background row 0, CopyTopRowToDrawPage,
 * the dirty maps moved down with `std; rep movsw` of 240h words from row 24's first word
 * backwards - quirk: that moves map bytes 2..481h to 32h..4B1h only (24 rows' worth, starting
 * at column 2), so row 1 columns 0-1 and row 25 columns 2..2Fh keep their old values - then
 * row 0 cleared.
 */
export function DrawTopStrip(w) {
  const A = w.at.VGA
  const M = w.at.MAP
  const fm = farOf(w)
  const si = u16(w.rd16(M + MAPF.rowTable) + ((w.rd16(M + MAPF.scrollY) >>> 3) * 2))
  const bx = u16(stripColumn(w) + w.rd16(M + MAPF.colTable))
  const di = u16(w.rd16(bgRows(w)) + xb4(w))
  DrawTileRowToBack(w, fm, si, bx, di)
  CopyTopRowToDrawPage(w)
  moveWordsBackward(w, A + 0x3d5e, A + 0x3d2e, 0x240)
  moveWordsBackward(w, A + 0x42ce, A + 0x429e, 0x240)
  for (let i = 0; i < 0x30; i++) { w.wr8(A + 0x38ae + i, 0); w.wr8(A + 0x3e1e + i, 0) }
}

/**
 * DrawLeftStrip (0x485A, far): map column of stripColumn into background byte column 0
 * (DrawTileColumnToBack CX = 0), CopyLeftEdgeToDrawPage, both dirty maps shifted right one byte
 * (std, 4DFh bytes) and column 0 of the 26 rows cleared.
 */
export function DrawLeftStrip(w) {
  const A = w.at.VGA
  const M = w.at.MAP
  const fm = farOf(w)
  const si = u16(w.rd16(M + MAPF.rowTable) + ((w.rd16(M + MAPF.scrollY) >>> 3) * 2))
  const bx = w.rd16(u16(stripColumn(w) + w.rd16(M + MAPF.colTable)))
  DrawTileColumnToBack(w, fm, si, bx, bgRows(w), 0)
  CopyLeftEdgeToDrawPage(w)
  moveBytes(w, A + 0x3d8d, A + 0x3d8c, 0x4df, true)
  moveBytes(w, A + 0x42fd, A + 0x42fc, 0x4df, true)
  for (let r = 0; r < 26; r++) { w.wr8(A + 0x38ae + r * 0x30, 0); w.wr8(A + 0x3e1e + r * 0x30, 0) }
}

/**
 * DrawRightStrip (0x49F5, far): map column (scrollX + 10h + 170h) >> 4 (no negative wrap,
 * unlike the other strips) into background byte column 5Ch, CopyRightEdgeToDrawPage, both dirty
 * maps shifted left one byte (4DFh bytes) and column 2Fh of the 26 rows cleared.
 */
export function DrawRightStrip(w) {
  const A = w.at.VGA
  const M = w.at.MAP
  const fm = farOf(w)
  const si = u16(w.rd16(M + MAPF.rowTable) + ((w.rd16(M + MAPF.scrollY) >>> 3) * 2))
  const bx = w.rd16(u16(((u16(w.rd16(M + MAPF.scrollX) + 0x180) >>> 4) * 2) + w.rd16(M + MAPF.colTable)))
  DrawTileColumnToBack(w, fm, si, bx, bgRows(w), 0x5c)
  CopyRightEdgeToDrawPage(w)
  moveBytes(w, A + 0x38ae, A + 0x38af, 0x4df, false)
  moveBytes(w, A + 0x3e1e, A + 0x3e1f, 0x4df, false)
  for (let r = 0; r < 26; r++) { w.wr8(A + 0x38dd + r * 0x30, 0); w.wr8(A + 0x3e4d + r * 0x30, 0) }
}

/** ScrollPelPanTableA/StartAdjustTableA, B (VGA code 0x45E2..0x45F1), RowAdjustUp/Down (0x45F2) */
export const SCROLL_TABLES = Object.freeze({
  panA: [4, 0, 4, 0], adjA: [1, 1, 0, 0], panB: [0, 4, 0, 4], adjB: [-2, -2, -1, -1],
  rowUp: [0xfd00, 0xfdc0, 0xfe80, 0xff40], rowDown: [0x300, 0x240, 0x180, 0xc0],
})

/**
 * SetCRTCStartAndPan (0x4622, near). In: BX = start, CL = pel pan. CRTC 0Ch/0Dh := BH/BL (two
 * word outs to the BIOS CRTC port), poll Input Status 1 (port + 6, DL only) until bit 0, then
 * Attribute 33h (13h with palette source on) := CL.
 */
export function SetCRTCStartAndPan(w, bx, cl) {
  const vga = w.vga
  const dx = w.rd16(w.at.VGA + 0x2dcc)
  vga.out(dx, (bx & 0xff00) | 0x0c, 2)
  vga.out(dx, ((bx & 0xff) << 8) | 0x0d, 2)
  const st = (dx & 0xff00) | ((dx + 6) & 0xff)
  for (let n = 0; !(vga.in(st, 1) & 1); n++) if (n > 1e6) throw new Error('SetCRTCStartAndPan: retrace never came')
  vga.out(0x3c0, 0x33, 1)
  vga.out(0x3c0, cl & 0xff, 1)
}

/**
 * SetScroll (0x451C, far). In: AX = speed index (>= 4 -> 3). ScrollAdjust (43C2h..43C6h) := 0.
 * Start = (SCREEN1.xByte & 3) + SCREEN1.rowOffset + (SCREEN1.modeFlags bit 0: A860h +
 * (SCREEN1.xByte & ~3); bit 6: C60h + (xByte & ~3); else SCREEN1.showPage) + 608h; pel pan =
 * (MAP1.scrollX * 2) & 7. SCROLLflags1 & 32h: + RowAdjustDown (20h) / Up [speed], stored at
 * 43C6h; & C8h: pel pan := PelPanTableA (80h) / B [speed] (43C2h := pan >> 1) and start +=
 * StartAdjustTable[speed] (signed, 43C4h). SetCRTCStartAndPan, then ScreenYTable (0D10h) = 160
 * row addresses start + n*60h.
 */
export function SetScroll(w, ax) {
  const A = w.at.VGA
  const S1 = w.at.SCREEN1
  if (ax >= 4) ax = 3
  const speed = ax
  w.wr16(A + 0x43c6, 0); w.wr16(A + 0x43c2, 0); w.wr16(A + 0x43c4, 0)
  let bx = u16((w.rd16(S1 + 2) & 3) + w.rd16(S1))
  const mf = w.rd16(S1 + 0x20)
  if (mf & 1) bx = u16(bx + 0xa860 + (w.rd16(S1 + 2) & 0xfffc))
  else if (mf & 0x40) bx = u16(bx + 0xc60 + (w.rd16(S1 + 2) & 0xfffc))
  else bx = u16(bx + w.rd16(S1 + 6))
  bx = u16(bx + 0x608)
  let cl = (w.rd16(w.at.MAP1) * 2) & 7
  const fl = w.rd8(w.at.SCROLLflags1)
  if (fl & 0x32) {
    const bp = (fl & 0x20 ? SCROLL_TABLES.rowDown : SCROLL_TABLES.rowUp)[speed]
    bx = u16(bx + bp)
    w.wr16(A + 0x43c6, bp)
  }
  if (fl & 0xc8) {
    const a = fl & 0x80
    cl = (a ? SCROLL_TABLES.panA : SCROLL_TABLES.panB)[speed]
    w.wr16(A + 0x43c2, cl >> 1)
    const adj = u16((a ? SCROLL_TABLES.adjA : SCROLL_TABLES.adjB)[speed])
    w.wr16(A + 0x43c4, adj)
    bx = u16(bx + adj)
  }
  SetCRTCStartAndPan(w, bx, cl)
  let v = bx
  for (let i = 0; i < 0xa0; i++) { w.wr16(A + 0xd10 + i * 2, v); v = u16(v + 0x60) }
}

/**
 * SetScrollNoPan (0x4602, far): start = (SCREEN1.xByte & 3) + SCREEN1.rowOffset +
 * SCREEN1.showPage + 608h, pel pan (MAP1.scrollX * 2) & 7, SetCRTCStartAndPan; no tables, no
 * ScreenYTable.
 */
export function SetScrollNoPan(w) {
  const S1 = w.at.SCREEN1
  const bx = u16((w.rd16(S1 + 2) & 3) + w.rd16(S1) + w.rd16(S1 + 6) + 0x608)
  SetCRTCStartAndPan(w, bx, (w.rd16(w.at.MAP1) * 2) & 7)
}

/**
 * WaitBlank (0x36AC, far): swaps DirtyMapPtrs[0]/[1], SCREEN.xPhase/xPhaseOther and
 * SCREEN1+1Ch/+1Eh. No retrace wait.
 */
export function WaitBlank(w) {
  const A = w.at.VGA
  const sw = (a, b) => { const t = w.rd16(a); w.wr16(a, w.rd16(b)); w.wr16(b, t) }
  sw(A + V.DirtyMapPtrs, A + V.DirtyMapPtrs + 2)
  sw(A + V.SCREEN + SCRF.xPhase, A + V.SCREEN + SCRF.xPhaseOther)
  sw(w.at.SCREEN1 + 0x1c, w.at.SCREEN1 + 0x1e)
}

/**
 * L2.RKO DrawStrips (0x37DF, far): SCREEN := SCREEN1 (22h bytes), MAP := MAP1 (1Ch bytes),
 * SCROLLflags := SCROLLflags1, then by SCREEN.modeFlags: 4 DrawTopStrip, 2 DrawBottomStrip,
 * 10h DrawLeftStrip, 8 DrawRightStrip (each independently).
 */
export function DrawStrips(w) {
  const A = w.at.VGA
  for (let i = 0; i < 0x22; i++) w.wr8(A + V.SCREEN + i, w.rd8(w.at.SCREEN1 + i))
  for (let i = 0; i < 0x1c; i++) w.wr8(w.at.MAP + i, w.rd8(w.at.MAP1 + i))
  w.wr8(u16(w.at.SCROLLflags1 - 1), w.rd8(w.at.SCROLLflags1))
  const f = () => S(w, SCRF.modeFlags)
  if (f() & 4) DrawTopStrip(w)
  if (f() & 2) DrawBottomStrip(w)
  if (f() & 0x10) DrawLeftStrip(w)
  if (f() & 8) DrawRightStrip(w)
}
