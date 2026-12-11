/**
 * VGA.RKO mouse cursor: DrawCursor (0x17A2, far) with CursorRestoreUnder/Now, CursorSaveUnder,
 * CursorDrawIfShown, CursorDrawShape, SaveVGARegs/RestoreVGARegs, and the small exports
 * CursorOFF (0x1AB7), CursorON (0x1AC1), MakeCursorFan (0x1AC8), MakeCursorBox (0x1AD6),
 * MakeCursorCross (0x1AE4). Faithful transcriptions (asm/VGA.asm) on the shared segment;
 * VRAM/ports through `world.vga` (hw.js; the save/restore copies are latch copies in write mode
 * 1: a CPU read loads the latches, the write stores them).
 *
 * CURSOR (VGA 0xCC6): x, y, mapX, mapY, shape far pointer (+8/+0Ah), plane0..3 (+0Ch..+12h),
 * saveRowPtr (+14h = 0xCDA); then CursorSaveRowAddrs (16 words), CursorState (column byte, save
 * area offset, visibility counter, Map Mask word, fan shape) and SavedVGARegs.
 */
import { VS, segBytes, u16, reps } from './segs.js'

const C = { x: VS.CURSOR, y: VS.CURSOR + 2, shapeOff: VS.CURSOR + 8, shapeSeg: VS.CURSOR + 0x0a, plane0: VS.CURSOR + 0x0c, saveRowPtr: VS.CURSOR + 0x14 }

/** CursorPlaneMapMaskTable (0x195C) */
const CURSOR_MAPMASK = [0x102, 0x202, 0x402, 0x802]

/**
 * DrawCursor. SaveVGARegs, CursorRestoreUnder; a negative counter ends there. 16 rows from y-10h
 * (top clipped at 0: rows and shape offset adjusted; bottom: rows cut at C8h when y-10h > B8h)
 * and 4 bytes from x-20h (left clip only); row pointer = &ScreenYTable[row] -> saveRowPtr,
 * column byte -> CursorState+0. Plane = (x&3) + ScrollAdjust (pel/2) while y < B0h, `and 3`
 * from 3 up, 0 when the column byte is 0; Map Mask from CursorPlaneMapMaskTable. Plane pointers =
 * shape offset + clip offset + 0/40h/80h/C0h. CursorSaveUnder (always 16 rows x 5 bytes),
 * CursorDrawIfShown, then a nonzero counter steps towards 0 (clamped), RestoreVGARegs.
 */
export function DrawCursor(w) {
  const A = w.at.VGA
  SaveVGARegs(w)
  CursorRestoreUnder(w)
  if (!(w.rd16(A + VS.CursorCounter) & 0x8000)) {
    let cx = 4
    let dx = 0x10
    let bp = 0
    let bx = u16(w.rd16(A + C.y) - 0x10)
    if (bx & 0x8000) {
      dx = u16(dx + bx)
      bx = u16(-bx)
      bp = u16(bp + (bx << 2))
      bx = 0
    } else if (bx > 0xb8) {
      const ax = u16(bx + dx - 0xc8)
      dx = u16(dx - ax)
    }
    w.wr16(A + C.saveRowPtr, u16(bx * 2 + A + VS.ScreenYTable))
    let ax = u16(w.rd16(A + C.x) - 0x20)
    if (ax & 0x8000) {
      ax = u16(-ax) >>> 2
      cx = u16(cx - ax)
      bp = u16(bp + ax)
      ax = 0
    }
    ax >>>= 2
    w.wr16(A + VS.CursorColumn, ax)
    bx = w.rd16(A + C.x) & 3
    if (w.rd16(A + C.y) < 0xb0) bx = u16(bx + w.rd16(A + VS.ScrollAdjust))
    if (bx >= 3) bx &= 3
    if (ax === 0) bx = 0
    w.wr16(A + VS.CursorMapMask, CURSOR_MAPMASK[bx])
    let di = u16(w.rd16(A + C.shapeOff) + bp)
    for (let k = 0; k < 4; k++, di = u16(di + 0x40)) w.wr16(A + C.plane0 + 2 * k, di)
    CursorSaveUnder(w)
    CursorDrawIfShown(w, cx, dx)
    const n = w.rd16(A + VS.CursorCounter)
    if (n !== 0) {
      const m = u16(n - 1)
      w.wr16(A + VS.CursorCounter, m & 0x8000 ? 0 : m)
    }
  }
  RestoreVGARegs(w)
}

/** 16 rows x 5 bytes latch copy from the save area to the recorded row addresses */
function restoreRows(w) {
  const A = w.at.VGA
  const vga = w.vga
  let si = w.rd16(A + VS.CursorSaveArea)
  for (let r = 0; r < 16; r++) {
    let di = w.rd16(A + VS.CursorSaveRowAddrs + r * 2)
    for (let i = 0; i < 5; i++) { vga.write(di, vga.read(si)); si = u16(si + 1); di = u16(di + 1) }
    si = u16(si + 0x5b)
  }
}

/**
 * CursorRestoreUnder (0x1893): counter > 0 nothing; 0: CursorRestoreUnderNow; negative and not
 * -2: the same copy without programming the VGA (whatever write mode is current); -2: nothing.
 */
export function CursorRestoreUnder(w) {
  const n = w.rd16(w.at.VGA + VS.CursorCounter)
  if (n === 0) return CursorRestoreUnderNow(w)
  if (!(n & 0x8000) || n === 0xfffe) return
  restoreRows(w)
}

/** CursorRestoreUnderNow (0x189C): GC mode 41h (latch copy), Map Mask 0Fh, then the copy. */
export function CursorRestoreUnderNow(w) {
  w.vga.out(0x3ce, 0x4105, 2)
  w.vga.out(0x3c4, 0x0f02, 2)
  restoreRows(w)
}

/**
 * CursorSaveUnder (0x18F8): GC mode 41h, Map Mask 0Fh; 16 rows: source = ScreenYTable entry
 * (from saveRowPtr) + column byte, recorded in CursorSaveRowAddrs; 5 bytes latch-copied to the
 * save area (stride 60h).
 */
export function CursorSaveUnder(w) {
  const A = w.at.VGA
  const vga = w.vga
  vga.out(0x3ce, 0x4105, 2)
  vga.out(0x3c4, 0x0f02, 2)
  let bp = w.rd16(A + C.saveRowPtr)
  const bx = w.rd16(A + VS.CursorColumn)
  let di = w.rd16(A + VS.CursorSaveArea)
  let rec = u16(A + VS.CursorSaveRowAddrs)
  for (let r = 0; r < 16; r++) {
    let si = u16(w.rd16(bp) + bx)
    w.wr16(rec, si)
    for (let i = 0; i < 5; i++) { vga.write(di, vga.read(si)); si = u16(si + 1); di = u16(di + 1) }
    bp = u16(bp + 2)
    rec = u16(rec + 2)
    di = u16(di + 0x5b)
  }
}

/** CursorDrawIfShown (0x193E): counter 0 -> CursorDrawShape with the shape segment. */
export function CursorDrawIfShown(w, cx, dx) {
  const A = w.at.VGA
  if (w.rd16(A + VS.CursorCounter) !== 0) return
  CursorDrawShape(w, cx, dx, w.rd16(A + C.saveRowPtr), w.rd16(A + VS.CursorColumn), w.rd16(A + C.shapeSeg))
}

/**
 * CursorDrawShape (0x1964): GC write mode 0; per plane k: Map Mask = CursorState+6 (shifted left
 * after each plane, wrapping to plane 0 with the column + 1 and stored back), source = plane
 * pointer k, 4 bytes per source row, CX bytes drawn per row (`loop`: 0 = 65536), zero bytes
 * transparent, DX rows from the ScreenYTable entries at BP.
 */
export function CursorDrawShape(w, cx, dx, bp, bx, seg) {
  const A = w.at.VGA
  const vga = w.vga
  const S = segBytes(w, seg)
  for (const v of [0x0001, 0x4005, 0x0003, 0xff08]) vga.out(0x3ce, v, 2)
  for (let k = 0; k < 4; k++) {
    let si = w.rd16(A + C.plane0 + 2 * k)
    let ax = w.rd16(A + VS.CursorMapMask)
    if (k > 0) {
      let ah = (ax >> 8) << 1 & 0xff
      if (ah & 0x10) { bx = u16(bx + 1); ah = 1 }
      ax = (ax & 0xff) | (ah << 8)
      w.wr16(A + VS.CursorMapMask, ax)
    }
    vga.out(0x3c4, ax, 2)
    let rp = bp
    let rows = dx
    do {
      let di = u16(w.rd16(rp) + bx)
      let s = si
      for (let n = reps(cx); n > 0; n--) {
        const v = S[s]
        s = u16(s + 1)
        if (v !== 0) vga.write(di, v)
        di = u16(di + 1)
      }
      rp = u16(rp + 2)
      si = u16(si + 4)
      rows = u16(rows - 1)
    } while (rows !== 0)
  }
}

/** SaveVGARegs (0x1A75): GC 0..8 (index out, data in) and the Map Mask into SavedVGARegs. */
export function SaveVGARegs(w) {
  const vga = w.vga
  let di = u16(w.at.VGA + VS.SavedVGARegs)
  for (let i = 0; i < 9; i++) {
    vga.out(0x3ce, i, 1)
    w.wr8(di, vga.in(0x3cf, 1))
    di = u16(di + 1)
  }
  vga.out(0x3c4, 2, 1)
  w.wr8(di, vga.in(0x3c5, 1))
}

/** RestoreVGARegs (0x1A97): writes them back. */
export function RestoreVGARegs(w) {
  const vga = w.vga
  let si = u16(w.at.VGA + VS.SavedVGARegs)
  for (let i = 0; i < 9; i++) {
    vga.out(0x3ce, i, 1)
    vga.out(0x3cf, w.rd8(si), 1)
    si = u16(si + 1)
  }
  vga.out(0x3c4, 2, 1)
  vga.out(0x3c5, w.rd8(si), 1)
}

/** CursorOFF (0x1AB7, far): counter = -2, CursorRestoreUnderNow. */
export function CursorOFF(w) {
  w.wr16(w.at.VGA + VS.CursorCounter, 0xfffe)
  CursorRestoreUnderNow(w)
}

/** CursorON (0x1AC1, far): counter = 1 (the next DrawCursor only saves, the one after draws). */
export function CursorON(w) {
  w.wr16(w.at.VGA + VS.CursorCounter, 1)
}

/** MakeCursorFan (0x1AC8, far): AL -> shape offset (AL << 8) + 200h, also into CursorState+8. */
export function MakeCursorFan(w, { ax = 0 } = {}) {
  const v = u16(((ax & 0xff) << 8) + 0x200)
  w.wr16(w.at.VGA + C.shapeOff, v)
  w.wr16(w.at.VGA + VS.CursorFanShape, v)
  return { ax: v }
}

/** MakeCursorBox (0x1AD6, far): shape offset 100h unless PANEL+4 == 0Ah. */
export function MakeCursorBox(w) {
  if (w.rd16(w.at.PANEL + 4) !== 0x0a) w.wr16(w.at.VGA + C.shapeOff, 0x100)
}

/** MakeCursorCross (0x1AE4, far): shape offset 0 unless PANEL+4 == 0Ah. */
export function MakeCursorCross(w) {
  if (w.rd16(w.at.PANEL + 4) !== 0x0a) w.wr16(w.at.VGA + C.shapeOff, 0)
}

