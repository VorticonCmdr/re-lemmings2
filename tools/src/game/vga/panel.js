/**
 * VGA.RKO skill panel: DrawPanel (0x3BF0, far), DrawSelected (0x3D1A, far), DrawPanelSlot
 * (0x3D64), DrawText (0x3E5F, far), DrawTextDispatchChangedFields (0x3E99) with its two field
 * handlers (0x3EFB, 0x3F21 -> TEXT.RKO PrintText), DTGetVal (0x3F2A, far), DrawIconText (0x3F70,
 * far), DrawMapSize (0x4019, far), ClearPanel (0x4042, far) and the L2SS blitter they all use,
 * BlitL2SSToVRAM (0x29BB) / BlitL2SSPlaneToVRAM (0x2A09). Faithful transcriptions (asm/VGA.asm);
 * VRAM/ports through `world.vga`.
 *
 * Data: the panel graphics block (PANEL+0 = its segment, from GetMemPointer(MEM+10h)) holds the
 * slot backgrounds (planar, PanelIconRectTable), the digit-box background at 1500h and, from
 * 1590h, PANEL.DAT's raw-format frames (pointer table relative to 1590h, each frame +4 -> its L2SS
 * shape). The skill icons are GAL sprites in the shared segment: frame pointers at GALData +
 * 1100h (+ 2*index), each frame +4 -> shape. Text fields: DT_icon1..8 (two-digit counters,
 * DrawIconText) and DTmain_txt/DTin_txt/DTout_txt/DTtime_txt (PrintText with BP = PT).
 */
import { NotTranscribed } from '../lemmings/world.js'
import { SHARED, VS, segBytes, rd16, u16 } from './segs.js'
import { CursorOFF, CursorON } from './cursor.js'
import { PrintText } from './text.js'

/** PanelFieldBitTable (0x3C7E): slot -> changed-field bit */
export const PANEL_FIELD_BITS = Object.freeze([1, 2, 4, 8, 0x10, 0x20, 0x40, 0x80, 0, 0, 0, 0])
/** PanelExtraIconTable (0x3D0E): (VRAM dest, GAL sprite index) */
export const PANEL_EXTRA_ICONS = Object.freeze([[0x7e, 8], [0x88, 9], [0x94, 0x0a]])
/** PanelIconRectTable (0x3DFF): per slot {dest, src, size (rows << 8 | bytes), adjust} */
export const PANEL_ICON_RECTS = Object.freeze([
  [0x360, 0, 0x1e08, 0x240], [0x368, 0, 0x1e08, 0x240], [0x370, 0, 0x1e08, 0x240], [0x378, 0, 0x1e08, 0x240],
  [0x380, 0, 0x1e08, 0x240], [0x388, 0, 0x1e08, 0x240], [0x390, 0, 0x1e08, 0x240], [0x398, 0, 0x1e08, 0x240],
  [0x040, 0x3c0, 0x1408, 0], [0x048, 0x3c0, 0x1408, 0], [0x7c0, 0x3c0, 0x1408, 0], [0x7c8, 0x3c0, 0x1408, 0],
].map(([dest, src, size, adjust]) => Object.freeze({ dest, src, size, adjust })))

const GC_WRITE_MODE0 = [0x0001, 0x0003, 0x4005, 0xff08]
const RAW = 0x1590

/** the kernel's MEMError exit (GetMemPointer failed): the game ends */
export class PanelMemError extends Error {}

const rect = (slot) => {
  const r = PANEL_ICON_RECTS[slot]
  if (!r) throw new NotTranscribed(`panel slot ${slot} is past PanelIconRectTable`)
  return r
}
const panelSeg = (w) => w.rd16(w.at.PANEL)
const galSprites = (w) => u16(w.at.GALData + 0x1100)
/** a PANEL raw frame's shape offset: [1590h + idx*2] + 1590h -> +4 -> + 1590h */
const rawShape = (P, idx2) => u16(rd16(P, u16(rd16(P, u16(idx2 + RAW)) + RAW) + 4) + RAW)

/**
 * BlitL2SSToVRAM (near). In: DS:SI -> four L2SS plane streams back to back (no header: the
 * callers pass a frame's +4 target), ES:DI -> VRAM. GC write mode 0; plane k drawn with Map Mask
 * 1 << k from the same DI, the streams consumed in order. Out: SI past the last stream.
 */
export function BlitL2SSToVRAM(w, D, si, di) {
  const vga = w.vga
  for (const v of GC_WRITE_MODE0) vga.out(0x3ce, v, 2)
  for (let k = 0; k < 4; k++) {
    vga.out(0x3c4, (0x100 << k) | 2, 2)
    si = BlitL2SSPlaneToVRAM(vga, D, si, di)
  }
  return si
}

/** BlitL2SSPlaneToVRAM (near): nibble grammar (bit 3 skip, else literal; 0 = end of row, row + 60h; FFh at a row start ends). */
function BlitL2SSPlaneToVRAM(vga, D, si, di) {
  for (;;) {
    const bx = di
    let al = D[si]; si = u16(si + 1)
    if (al === 0xff) return si
    let dl = al
    for (;;) {
      if (!(al & 0xf0)) break
      al >>= 4
      if (al & 8) di = u16(di + (al & 7))
      else for (let i = 0; i < al; i++) { vga.write(di, D[si]); si = u16(si + 1); di = u16(di + 1) }
      al = dl
      if (!(al & 0x0f)) break
      if (al & 8) di = u16(di + (al & 7))
      else for (let i = 0; i < (al & 7); i++) { vga.write(di, D[si]); si = u16(si + 1); di = u16(di + 1) }
      al = D[si]; si = u16(si + 1)
      dl = al
    }
    di = u16(bx + 0x60)
  }
}

/** plane-by-plane rectangle copy from the panel graphics (DrawPanelSlot, DrawIconText) */
function copyRect(w, P, si, di, size) {
  const vga = w.vga
  for (const v of GC_WRITE_MODE0) vga.out(0x3ce, v, 2)
  for (let ah = 1; !(ah & 0xf0); ah <<= 1) {
    vga.out(0x3c4, (ah << 8) | 2, 2)
    let d = di
    let rows = size >> 8
    do {
      for (let i = 0; i < (size & 0xff); i++) { vga.write(u16(d + i), P[si]); si = u16(si + 1) }
      d = u16(d + 0x60)
      rows = (rows - 1) & 0xff
    } while (rows !== 0)
  }
  return si
}

/**
 * DrawPanel. PANEL+0Eh bit 3 clear: full build - Keys |= 8000h, bit 3 set, ClearPanel, PANEL+0 =
 * PT+0Dh = GetMemPointer(MEM+10h) segment (MEMError on CF), PT+0Fh = 640h (the font), DrawPanelSlot
 * 0..11, the three PanelExtraIconTable GAL sprites, DrawTextDispatchChangedFields, DrawSelected,
 * Keys &= 7FFFh. Bit 3 set: bit 2 clear and bit 0 set -> DrawText; else bit 2 cleared and, if the
 * selection changed (PANEL+6 != PANEL+4): Keys |= 8000h, CursorOFF when the cursor is in the panel
 * (y >= A0h; PanelBusyFlag), both slots redrawn, bit 0 set, their PanelFieldBitTable bits into
 * PANEL+0Ch, DrawTextDispatchChangedFields, DrawSelected, CursorON when it was hidden. Keys &=
 * 7FFFh on every exit but the DrawText jump.
 */
export function DrawPanel(w) {
  const { PANEL, Keys } = w.at
  const A = w.at.VGA
  const al = w.rd8(PANEL + 0x0e)
  if (!(al & 8)) return fullBuild(w)
  if (!(al & 4) && (al & 1)) return DrawText(w)
  w.wr8(PANEL + 0x0e, w.rd8(PANEL + 0x0e) & 0xfb)
  if (w.rd16(PANEL + 6) !== w.rd16(PANEL + 4)) {
    w.wr16(Keys, w.rd16(Keys) | 0x8000)
    w.wr16(A + VS.PanelBusyFlag, 0)
    if (w.rd16(A + VS.CURSOR + 2) >= 0xa0) {
      w.wr16(A + VS.PanelBusyFlag, 0xff)
      CursorOFF(w)
    }
    DrawPanelSlot(w, w.rd16(PANEL + 6))
    DrawPanelSlot(w, w.rd16(PANEL + 4))
    w.wr8(PANEL + 0x0e, w.rd8(PANEL + 0x0e) | 1)
    for (const o of [6, 4]) {
      const b = PANEL_FIELD_BITS[w.rd16(PANEL + o)]
      if (b === undefined) throw new NotTranscribed('panel slot past PanelFieldBitTable')
      w.wr16(PANEL + 0x0c, w.rd16(PANEL + 0x0c) | b)
    }
    DrawTextDispatchChangedFields(w)
    DrawSelected(w)
    if (w.rd16(A + VS.PanelBusyFlag) === 0xff) CursorON(w)
  }
  w.wr16(Keys, w.rd16(Keys) & 0x7fff)
}

function fullBuild(w) {
  const { PANEL, Keys, PT, MEM } = w.at
  w.wr16(Keys, w.rd16(Keys) | 0x8000)
  w.wr8(PANEL + 0x0e, w.rd8(PANEL + 0x0e) | 8)
  ClearPanel(w)
  const r = w.call('GetMemPointer', { ax: 0, dx: 0, bx: w.rd16(MEM + 0x10) })
  if (r.cf) throw new PanelMemError('DrawPanel: GetMemPointer(MEM+10h) failed -> MEMError')
  w.wr16(PANEL, r.es)
  w.wr16(PT + 0x0d, r.es)
  w.wr16(PT + 0x0f, 0x640)
  for (let slot = 0; slot < 12; slot++) DrawPanelSlot(w, slot)
  const S = w.shared
  for (const [di, idx] of PANEL_EXTRA_ICONS) {
    const fr = w.rd16(u16(galSprites(w) + idx * 2))
    BlitL2SSToVRAM(w, S, w.rd16(fr + 4), di)
  }
  DrawTextDispatchChangedFields(w)
  DrawSelected(w)
  w.wr16(Keys, w.rd16(Keys) & 0x7fff)
}

/**
 * DrawSelected. PANEL+6 = PANEL+4; PANEL raw frame 5 for skill slots 0..7, frame 4 for 8..11,
 * drawn at the slot's dest. Keys bit 15 set during the call and restored.
 */
export function DrawSelected(w) {
  const { PANEL, Keys } = w.at
  const keys = w.rd16(Keys)
  w.wr16(Keys, keys | 0x8000)
  const bx = w.rd16(PANEL + 4)
  w.wr16(PANEL + 6, bx)
  const si = bx < 8 ? 0x0a : 0x08
  const di = rect(bx).dest
  const P = segBytes(w, panelSeg(w))
  BlitL2SSToVRAM(w, P, rawShape(P, si), di)
  w.wr16(Keys, keys)
}

/**
 * DrawPanelSlot (near). Slot rectangle copied plane by plane from the panel graphics, then slots
 * 0..7: the GAL sprite [slot] if its frame pointer is nonzero, slots 8..11: PANEL raw frame
 * slot-8, at dest + adjust.
 */
export function DrawPanelSlot(w, slot) {
  const r = rect(slot)
  const P = segBytes(w, panelSeg(w))
  copyRect(w, P, r.src, r.dest, r.size)
  const di = u16(r.dest + r.adjust)
  if (slot < 8) {
    const fr = w.rd16(u16(slot * 2 + galSprites(w)))
    if (fr === 0) return
    BlitL2SSToVRAM(w, w.shared, w.rd16(fr + 4), di)
    return
  }
  BlitL2SSToVRAM(w, P, rawShape(P, u16((slot - 8) * 2)), di)
}

/**
 * DrawText. PANEL+0Eh bit 1 set with bit 0 clear: nothing pending. Else Keys |= 8000h,
 * DrawTextDispatchChangedFields, DrawSelected when the low byte of PANEL+0Ch was nonzero before,
 * Keys &= 7FFFh.
 */
export function DrawText(w) {
  const { PANEL, Keys } = w.at
  const f = w.rd8(PANEL + 0x0e)
  if ((f & 2) && !(f & 1)) return
  const sel = (w.rd16(PANEL + 0x0c) & 0xff) !== 0
  w.wr16(Keys, w.rd16(Keys) | 0x8000)
  DrawTextDispatchChangedFields(w)
  if (sel) DrawSelected(w)
  w.wr16(Keys, w.rd16(Keys) & 0x7fff)
}

/** DrawTextFieldTable (0x3F40): the 12 text records */
const FIELD_RECORDS = ['DT_icon1', 'DT_icon2', 'DT_icon3', 'DT_icon4', 'DT_icon5', 'DT_icon6', 'DT_icon7', 'DT_icon8', 'DTmain_txt', 'DTin_txt', 'DTout_txt', 'DTtime_txt']

/**
 * DrawTextDispatchChangedFields (near). PANEL+0Eh bit 1 clear: set it and run all 12 field
 * handlers. Bits 1 and 0 set: clear bit 0, take and clear PANEL+0Ch, run the handler of each set
 * bit 0..11. Bit 1 set, bit 0 clear: nothing. Handler i gets SI = its record, DI = IconVals + i.
 */
export function DrawTextDispatchChangedFields(w) {
  const { PANEL } = w.at
  const al = w.rd8(PANEL + 0x0e)
  let mask
  if (!(al & 2)) {
    w.wr8(PANEL + 0x0e, al | 2)
    mask = 0xfff
  } else {
    if (!(al & 1)) return
    w.wr8(PANEL + 0x0e, al & 0xfe)
    mask = w.rd16(PANEL + 0x0c)
    w.wr16(PANEL + 0x0c, 0)
  }
  for (let i = 0; i < 12; i++) {
    if (!(mask & (1 << i))) continue
    const si = w.at[FIELD_RECORDS[i]]
    if (i < 8) drawIconField(w, si, u16(w.at.IconVals + i))
    else PrintText(w, { si, bp: w.at.PT, ds: SHARED })
  }
}

/**
 * DrawPanelField_ViaDTGetValIconText (0x3EFB): skipped when the word IconsType[slot] is 0; value =
 * byte [DI]; [SI+4] = DTGetVal's two ASCII digits; DrawIconText at the record's (x, y).
 */
function drawIconField(w, si, di) {
  const bx = u16(u16((di - w.at.IconVals) * 2) + w.at.IconsType)
  if (w.rd16(bx) === 0) return
  const { ax } = DTGetVal(w, { ax: w.rd8(di) })
  w.wr16(si + 4, ax)
  DrawIconText(w, { ax, cx: w.rd16(si), dx: w.rd16(si + 2) })
}

/** DTGetVal: AL -> AL = tens digit, AH = ones digit (ASCII, '0' + n; tens >= 10 run past '9'); BX = tens. */
export function DTGetVal(w, { ax = 0 } = {}) {
  let a = ax & 0xff
  let bx = 0
  do { bx = u16(bx + 1); a = u16(a - 10) } while (!(a & 0x8000))
  a = u16(a + 10)
  bx = u16(bx - 1)
  return { ax: u16((((a & 0xff) << 8) | (bx & 0xff)) + 0x3030), bx }
}

/**
 * DrawIconText. In: CX/DX = x/y, AL/AH = tens/ones digit (ASCII). The 4-byte x 9-row background
 * at 1500h of the panel graphics copied to y*60h + x>>2, then PANEL raw frame 6 + tens and frame
 * 16 + ones (separate left/right digit sets) at the same address.
 */
export function DrawIconText(w, { ax = 0, cx = 0, dx = 0 } = {}) {
  const di = u16(u16(Math.imul(dx, 0x60)) + (cx >>> 2))
  const P = segBytes(w, panelSeg(w))
  copyRect(w, P, 0x1500, di, 0x904)
  BlitL2SSToVRAM(w, P, rawShape(P, u16((((ax & 0xff) - 0x30) & 0xff) * 2 + 0x0c)), di)
  BlitL2SSToVRAM(w, P, rawShape(P, u16(((((ax >> 8) & 0xff) - 0x30) & 0xff) * 2 + 0x20)), di)
}

/** DrawMapSize. In: AX = indicator. PANEL raw frame AX + 12 at VRAM 2Ch. */
export function DrawMapSize(w, { ax = 0 } = {}) {
  const P = segBytes(w, panelSeg(w))
  BlitL2SSToVRAM(w, P, rawShape(P, u16(u16(ax + 0x0c) * 2)), 0x2c)
}

/** ClearPanel: GC 0/1 = 0, write mode 0, Map Mask 0Fh; 41 rows x 80 bytes of 8Fh from VRAM 0, row stride 60h. */
export function ClearPanel(w) {
  const vga = w.vga
  for (const v of [0x0000, 0x0001, 0x0003, 0x4005, 0xff08]) vga.out(0x3ce, v, 2)
  vga.out(0x3c4, 0x0f02, 2)
  let di = 0
  for (let r = 0; r < 0x29; r++) {
    for (let i = 0; i < 0x50; i++) { vga.write(di, 0x8f); di = u16(di + 1) }
    di = u16(di + 0x10)
  }
}

