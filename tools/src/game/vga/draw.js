/**
 * VGA.RKO block drawing reached by the terrain edits: DrawBackBlock (store a tile into the map
 * and redraw that 16x8 block into the VRAM page), PrepareForDraw (the visible-column/row maps
 * DrawBackBlock clips with) and SetAttrRegister (border colour, used by the out-of-blocks hangs).
 * Faithful transcriptions on the original memory layout (see tools/src/game/lemmings/README.md);
 * VRAM and ports go through `world.vga` (hw.js).
 */
import { u16 } from '../lemmings/world.js'
import { V, MAPF, SCRF, swap } from './layout.js'
import { farMem } from './mem.js'

/**
 * DrawBackBlock (VGA 0x534-0x743, far). In: SI -> BlockDrawRec (x, y, tile) in the shared
 * segment, BlockDrawFlags. Out: -.
 *  - Map cell = rowTable[(y>>3)] + x>>2 (x is NOT rounded down to a cell: callers pass x&~0Fh).
 *  - BlockDrawFlags 0: cell tile field (low 10 bits) := tile (the OR is 16-bit: a tile >= 400h
 *    spills into the class bits); bit 1: also the cell 1ECCh bytes on (second layer); bit 0
 *    alone: no map write.
 *  - Visible only when TileColumnMap[x>>3] - 1 < 2Fh and TileRowMap[y>>3] != 0; then 4 dirty
 *    bytes (two words) are set at DirtyMapA/B around the screen cell and the block is drawn to
 *    PageRowAddrTableA/B[(SCREEN.pageRowSel>>3)][row] + (SCREEN.xByte & ~3) + col*2.
 *  - Blit: a cell with the background flag (first byte & 40h) copies only the pixels whose PMASK
 *    bit is clear (PMASK offset = y*stride + x>>3, without PMASK+4); else an opaque 16x8 copy.
 *    Both program GC 1/3/5/8 = 0/0/40h/FFh and the Map Mask per plane, 4 bytes per row, 60h-byte
 *    VRAM rows.
 */
export function DrawBackBlock(w, si) {
  const A = w.at.VGA
  const M = w.at.MAP
  const fm = farMem(w)
  const vga = w.vga
  const x = w.rd16(si)
  const y = w.rd16(si + 2)
  const tile = w.rd16(si + 4)
  let bx = w.rd16(u16(w.rd16(M + MAPF.rowTable) + u16((y >>> 3) * 2)))
  const cell = u16(bx + (x >>> 2))
  const mapSeg = w.rd16(M + MAPF.mapSeg)
  const writeTile = (o) => {
    const v = (swap(fm.rd16(mapSeg, o + 2)) & 0xfc00) | tile
    fm.wr16(mapSeg, o + 2, swap(v))
  }
  const flags = w.rd16(A + V.BlockDrawFlags)
  if (flags === 0) writeTile(cell)
  else if (flags & 2) { writeTile(cell); writeTile(u16(cell + 0x1ecc)) }
  // visibility (0x58F)
  let al = w.rd8(u16(A + V.TileColumnMap + (x >>> 3)))
  if (al === 0) return
  al = (al - 1) & 0xff
  if (al >= 0x2f) return
  const odd = w.rd16(M + MAPF.scrollX) & 8
  const col = odd ? al + 1 : al
  al = w.rd8(u16(A + V.TileRowMap + (y >>> 3)))
  if (al === 0) return
  const row = (al - 1) & 0xff
  bx = u16(row * 0x30 + col)
  if (!odd) bx = u16(bx - 1)
  for (const p of [V.DirtyMapPtrs, V.DirtyMapPtrs + 2]) {
    const d = w.rd16(A + p)
    w.wr16(u16(bx + d - 1), 0x101)
    w.wr16(u16(bx + d + 1), 0x101)
  }
  let di = u16((w.rd16(A + V.SCREEN + SCRF.pageRowSel) >>> 3) * 2)
  di = w.rd16(u16(di + A + ((w.rd16(A + V.SCREEN + SCRF.modeFlags) & 0xc0) ? V.PageRowAddrTableB : V.PageRowAddrTableA)))
  di = w.rd16(u16(row * 2 + di))
  di = u16(di + (w.rd16(A + V.SCREEN + SCRF.xByte) & 0xfffc) + col * 2)
  // blit (0x621)
  const src = u16((tile << 3) + w.rd16(M + MAPF.tileSeg))
  let s = 0
  const copy = () => { vga.write(di, fm.rd8(src, s)); s = u16(s + 1); di = u16(di + 1) }
  const skip = () => { s = u16(s + 1); di = u16(di + 1) }
  for (const v of [0x0001, 0x0003, 0x4005, 0xff08]) vga.out(0x3ce, v, 2)
  if (!(fm.rd8(mapSeg, cell) & 0x40)) {
    for (let p = 0; p < 4; p++) {
      if (p) di = u16(di - 0x300)
      vga.out(0x3c4, (0x100 << p) | 2, 2)
      for (let r = 0; r < 8; r++) { copy(); copy(); copy(); copy(); di = u16(di + 0x5c) }
    }
    return
  }
  // background cell (0x744): skip pixels that are solid in PMASK
  const stride = w.rd16(w.at.PMASK)
  const pmSeg = w.rd16(w.at.PMASK + 6)
  const start = u16(u16(y * stride) + (x >>> 3))
  for (let p = 0; p < 4; p++) {
    if (p) di = u16(di - 0x300)
    vga.out(0x3c4, (0x100 << p) | 2, 2)
    const hi = 0x80 >> p
    const lo = 0x08 >> p
    let b = start
    for (let r = 0; r < 8; r++) {
      const d = fm.rd16(pmSeg, b) & ((hi | lo) * 0x101)
      if (d === 0) { copy(); copy(); copy(); copy() } else {
        const dl = d & 0xff
        const dh = d >> 8
        for (const bit of [dl & hi, dl & lo, dh & hi, dh & lo]) { if (bit) skip(); else copy() }
      }
      di = u16(di + 0x5c)
      b = u16(b + stride)
    }
  }
}

/**
 * PrepareForDraw (VGA 0x8EA-0x937, far): SCREEN.xPhase = (MAP.scrollX >> 2) & 2; zeroes 200h
 * words over TileColumnMap/TileRowMap, then TileColumnMap[((scrollX+20h)>>3) - 2 ..] = 1..30h
 * and TileRowMap[scrollY>>3 ..] = 1..1Ah (byte offsets wrap at 64 KB).
 */
export function PrepareForDraw(w) {
  const A = w.at.VGA
  const M = w.at.MAP
  w.wr16(A + V.SCREEN + SCRF.xPhase, (w.rd16(M + MAPF.scrollX) >>> 2) & 2)
  for (let i = 0; i < 0x400; i++) w.wr8(A + V.TileColumnMap + i, 0)
  let di = u16(u16(u16(w.rd16(M + MAPF.scrollX) + 0x20) >>> 3) + A + V.TileColumnMap - 2)
  for (let n = 1; n <= 0x30; n++) { w.wr8(di, n); di = u16(di + 1) }
  di = u16((w.rd16(M + MAPF.scrollY) >>> 3) + A + V.TileRowMap)
  for (let n = 1; n <= 0x1a; n++) { w.wr8(di, n); di = u16(di + 1) }
}

/**
 * SetAttrRegister (VGA 0xB5D-0xB83, near): reads Input Status 1 (BIOS CRTC base + 6, only DL
 * adjusted) to reset the Attribute Controller flip-flop, writes BL (index) and BH (value) to
 * 3C0h (DH kept), reads the status again and writes 20h (palette source on). BX = 111h: border
 * colour 1; 11h with BH 0: border 0.
 */
export function SetAttrRegister(w, bx) {
  const vga = w.vga
  const base = vga.biosCrtc & 0xffff
  const status = (base & 0xff00) | ((base + 6) & 0xff)
  const attr = (status & 0xff00) | 0xc0
  vga.in(status, 1)
  vga.out(attr, bx & 0xff, 1)
  vga.out(attr, (bx >> 8) & 0xff, 1)
  vga.in(status, 1)
  vga.out(attr, 0x20, 1)
}
