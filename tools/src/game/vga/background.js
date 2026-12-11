/**
 * VGA.RKO background drawing: DrawTheBack (the whole background page from the map), DrawBlock,
 * DrawABackBlock + NextBlockFrame (level block objects), AnimateBlockObject/Dn (their frame
 * counters), DrawFillPixels (the fill emitters' pixels) and ClearVRAM. Faithful transcriptions of
 * asm/VGA.asm on the original memory layout (see tools/src/game/lemmings/README.md); VRAM and
 * ports go through `world.vga` (hw.js), far data through mem.js.
 *
 * VRAM layout these routines use (VGA mode X, 0x60 bytes = 384 pixels per row): the background
 * page is a ring of 26 tile rows (0x300 bytes each) whose row addresses come from
 * PageRowAddrTableA/B[(SCREEN.pageRowSel >> 3)] (shared 0x43C8 / 0x43FE -> PageRowAddrs); the draw
 * page is SCREEN.drawPage + BlockRowOffsets[row] (row * 0x300).
 */
import { u16, BIND } from '../lemmings/world.js'
import { V, MAPF, SCRF, swap } from './layout.js'
import { farMem } from './mem.js'
import { DrawBackBlock } from './draw.js'

/** extra VGA shared-chunk offsets used here (asm/VGA.shared.asm) */
export const VB = Object.freeze({
  BlockDataSeg: 0xca0,
  DirtyMapRowOffsets: 0x438e,
  BlockRowOffsets: 0x44d4,
})

const loopCount = (cx) => (cx & 0xffff) || 0x10000
const sar = (v, n) => u16(((v << 16) >> 16) >> n)

/** a far reader that also resolves the shared segment (BlockDataSeg = SS) */
export function farOf(w) {
  const fm = farMem(w)
  const S = BIND.SHARED_SEG
  return {
    rd8: (seg, off) => ((seg & 0xffff) === S ? w.rd8(off) : fm.rd8(seg, off)),
    rd16: (seg, off) => ((seg & 0xffff) === S ? w.rd16(off) : fm.rd16(seg, off)),
    wr8: (seg, off, v) => ((seg & 0xffff) === S ? w.wr8(off, v) : fm.wr8(seg, off, v)),
    wr16: (seg, off, v) => ((seg & 0xffff) === S ? w.wr16(off, v) : fm.wr16(seg, off, v)),
  }
}

/** the four GC writes every opaque blit starts with: write mode 0, no set/reset, mask FFh */
export function gcWriteMode0(vga) {
  for (const v of [0x0001, 0x0003, 0x4005, 0xff08]) vga.out(0x3ce, v, 2)
}

/**
 * BlitTile16x8 (0x4719, near) / BlitTile16x8Column (0x4935): opaque 4-plane 16x8 copy from
 * tileSeg:0 to A000:di, Map Mask 102h..802h (port 3C4h), 8 rows x 4 bytes (two movsw), stride
 * 60h, `sub di,300h` between planes. Returns DI: BlitTile16x8 ends with `sub di,2FCh` (DI + 4),
 * the column variant does not rewind (DI + 300h).
 */
export function blitTile16x8(w, fm, tseg, di, column = false) {
  const vga = w.vga
  let s = 0
  for (let p = 0; p < 4; p++) {
    if (p) di = u16(di - 0x300)
    vga.out(0x3c4, (0x100 << p) | 2, 2)
    for (let r = 0; r < 8; r++) {
      for (let k = 0; k < 4; k++) { vga.write(di, fm.rd8(tseg, s)); s = u16(s + 1); di = u16(di + 1) }
      di = u16(di + 0x5c)
    }
  }
  return column ? di : u16(di - 0x2fc)
}

/**
 * DrawTheBack (0x1F5, far): 26 tile rows from map row scrollY>>3 (row pointers MAP.rowTable) x
 * 24 columns from sar(scrollX+10h, 4) (column offsets MAP.colTable), each map cell's tile
 * (low 10 bits, big-endian word at +2) copied opaquely (background flag ignored) into the
 * background row PageRowAddrTableA[pageRowSel>>3][row] + (xByte & ~3). SCREEN.modeFlags |= 300h
 * (the next ReplaceBack copies the whole page).
 */
export function DrawTheBack(w) {
  const A = w.at.VGA
  const M = w.at.MAP
  const fm = farOf(w)
  let si = u16(w.rd16(M + MAPF.rowTable) + ((w.rd16(M + MAPF.scrollY) >>> 3) * 2))
  let bx = u16(u16(sar(u16(w.rd16(M + MAPF.scrollX) + 0x10), 4) * 2) + w.rd16(M + MAPF.colTable))
  let di = w.rd16(u16(A + 0x43c8 + ((w.rd16(A + V.SCREEN + SCRF.pageRowSel) >>> 3) * 2)))
  const mapSeg = w.rd16(M + MAPF.mapSeg)
  gcWriteMode0(w.vga)
  for (let r = 0; r < 26; r++) {
    let d = u16(w.rd16(di) + (w.rd16(A + V.SCREEN + SCRF.xByte) & 0xfffc))
    const row = w.rd16(si)
    let b = bx
    for (let c = 0; c < 24; c++) {
      const tile = swap(fm.rd16(mapSeg, u16(w.rd16(b) + row + 2))) & 0x3ff
      d = blitTile16x8(w, fm, u16((tile << 3) + w.rd16(M + MAPF.tileSeg)), d)
      b = u16(b + 2)
    }
    si = u16(si + 2)
    di = u16(di + 2)
  }
  w.wr16(A + V.SCREEN + SCRF.modeFlags, w.rd16(A + V.SCREEN + SCRF.modeFlags) | 0x300)
}

/**
 * DrawBackBlock's blitter from 0x621, shared by DrawBlock (which jumps there): `cell` = map cell
 * offset ([BP-2]), rec = SI (x, y, tile). A cell whose first byte has 40h (background) copies only
 * the pixels whose PMASK bit is clear (0x744); else an opaque 16x8 copy (0x62D). Same code as
 * draw.js DrawBackBlock's blit, kept separate so that file stays untouched.
 */
function blitBlock(w, fm, cell, si, di) {
  const M = w.at.MAP
  const vga = w.vga
  const tile = w.rd16(si + 4)
  const mapSeg = w.rd16(M + MAPF.mapSeg)
  const src = u16((tile << 3) + w.rd16(M + MAPF.tileSeg))
  let s = 0
  const copy = () => { vga.write(di, fm.rd8(src, s)); s = u16(s + 1); di = u16(di + 1) }
  const skip = () => { s = u16(s + 1); di = u16(di + 1) }
  gcWriteMode0(vga)
  if (!(fm.rd8(mapSeg, cell) & 0x40)) {
    for (let p = 0; p < 4; p++) {
      if (p) di = u16(di - 0x300)
      vga.out(0x3c4, (0x100 << p) | 2, 2)
      for (let r = 0; r < 8; r++) { copy(); copy(); copy(); copy(); di = u16(di + 0x5c) }
    }
    return
  }
  const stride = w.rd16(w.at.PMASK)
  const pmSeg = w.rd16(w.at.PMASK + 6)
  const start = u16(u16(Math.imul(w.rd16(si + 2), stride)) + (w.rd16(si) >>> 3))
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
 * DrawBlock (0x398, far): draw the 16x8 map block under SI -> (x, y, tile) onto the draw page.
 * Column TileColumnMap[x>>3]-1 < 2Dh, row TileRowMap[y>>3]-1 < 18h, else nothing; marks the
 * current dirty map (DirtyMapPtrs[0]) word at row*30h+col with 0101h; destination
 * SCREEN.drawPage + BlockRowOffsets[row] + col*2 + SCREEN.xPhase; then DrawBackBlock's blitter.
 * The map cell is NOT written (the map entry only selects background vs opaque).
 */
export function DrawBlock(w, si) {
  const A = w.at.VGA
  const M = w.at.MAP
  const fm = farOf(w)
  const y = w.rd16(si + 2)
  const x = w.rd16(si)
  const cell = u16(w.rd16(u16(((y >>> 3) * 2) + w.rd16(M + MAPF.rowTable))) + (x >>> 2))
  let al = w.rd8(u16((x >>> 3) + A + V.TileColumnMap))
  if (al === 0) return
  const col = (al - 1) & 0xff
  if (col >= 0x2d) return
  al = w.rd8(u16((y >>> 3) + A + V.TileRowMap))
  if (al === 0) return
  const row = (al - 1) & 0xff
  if (row >= 0x18) return
  w.wr16(u16(row * 0x30 + col + w.rd16(A + V.DirtyMapPtrs)), 0x101)
  const di = u16(w.rd16(A + V.SCREEN + SCRF.drawPage) + w.rd16(u16(row * 2 + A + VB.BlockRowOffsets)) + u16(col * 2 + w.rd16(A + V.SCREEN + SCRF.xPhase)))
  blitBlock(w, fm, cell, si, di)
}

/** the block definition pointer of a level object's flags word (low byte = block index) */
function blockDef(w, fm, flags) {
  const es = w.rd16(w.at.VGA + VB.BlockDataSeg)
  return { es, def: fm.rd16(es, u16((flags & 0xff) * 2 + w.rd16(w.at.BlockIndex))) }
}

/**
 * NextBlockFrame (0x9F8, near): AX+1, wrapped to 0 at the definition's frame count;
 * [SI+6] := AX. Returns AX.
 */
export function NextBlockFrame(w, fm, es, def, si, ax) {
  ax = u16(ax + 1)
  if (ax === fm.rd16(es, def)) ax = 0
  w.wr16(si + 6, ax)
  return ax
}

/**
 * DrawABackBlock (0x938, far). In: SI -> level object piece (x, y, flags, frame).
 * BlockDrawFlags := 0, then flag 200h -> |= 2 (both map layers) and cleared; 100h -> |= 1
 * (display only) and cleared; 1000h (animated) -> |= 1, flags |= 400h and NextBlockFrame once
 * (none when PANEL+4 == 8, three times when PANEL+4 == 0Bh). With 400h set: cleared and every
 * tile of the current frame (definition +6[frame] -> width*height tile words, row-major) drawn
 * with DrawBackBlock through BackBlockScratchObj, x += 16 per column, y += 8 per row.
 * Width/height 0 run the `loop` 65536 times (no real definition has one).
 */
export function DrawABackBlock(w, si) {
  const A = w.at.VGA
  const fm = farOf(w)
  const { es, def } = blockDef(w, fm, w.rd16(si + 4))
  const F = A + V.BlockDrawFlags
  w.wr16(F, 0)
  const flags = () => w.rd16(si + 4)
  if (flags() & 0x200) { w.wr16(si + 4, flags() & 0xfdff); w.wr16(F, w.rd16(F) | 2) }
  if (flags() & 0x100) { w.wr16(si + 4, flags() & 0xfeff); w.wr16(F, w.rd16(F) | 1) }
  let ax = w.rd16(si + 6)
  if (flags() & 0x1000) {
    w.wr16(F, w.rd16(F) | 1)
    w.wr16(si + 4, flags() | 0x400)
    const panel = w.rd16(w.at.PANEL + 4)
    if (panel !== 8) {
      ax = NextBlockFrame(w, fm, es, def, si, ax)
      if (panel === 0x0b) { ax = NextBlockFrame(w, fm, es, def, si, ax); ax = NextBlockFrame(w, fm, es, def, si, ax) }
    }
  }
  let bp = fm.rd16(es, u16(u16(def + u16(ax * 2)) + 6))
  if (!(flags() & 0x400)) return
  w.wr16(si + 4, flags() & 0xfbff)
  const rec = A + V.BackBlockScratchObj
  w.wr16(rec, w.rd16(si))
  w.wr16(rec + 2, w.rd16(si + 2))
  for (let r = loopCount(fm.rd16(es, u16(def + 4))); r; r--) {
    const x0 = w.rd16(rec)
    for (let c = loopCount(fm.rd16(es, u16(def + 2))); c; c--) {
      w.wr16(rec + 4, fm.rd16(es, bp))
      DrawBackBlock(w, rec)
      w.wr16(rec, u16(w.rd16(rec) + 0x10))
      bp = u16(bp + 2)
    }
    w.wr16(rec, x0)
    w.wr16(rec + 2, u16(w.rd16(rec + 2) + 8))
  }
}

/**
 * AnimateBlockObject (0x0, far). In: DI -> object piece, AL = block index. Out: {cf}.
 * PANEL+4 == 8: flags |= 500h, CF set. A 1-frame definition: CF clear at once (flags untouched).
 * Else frame+1; below the count: flags |= 500h, CF set; at the count: flags |= 500h, frame 0,
 * CF clear.
 */
export function AnimateBlockObject(w, { di, ax }) {
  const fm = farOf(w)
  if (w.rd16(w.at.PANEL + 4) !== 8) {
    const { es, def } = blockDef(w, fm, ax)
    if (fm.rd16(es, def) === 1) return { cf: 0 }
    w.wr16(di + 6, u16(w.rd16(di + 6) + 1))
    if (w.rd16(di + 6) >= fm.rd16(es, def)) {
      w.wr16(di + 4, w.rd16(di + 4) | 0x500)
      w.wr16(di + 6, 0)
      return { cf: 0 }
    }
  }
  w.wr16(di + 4, w.rd16(di + 4) | 0x500)
  return { cf: 1 }
}

/**
 * AnimateBlockObjectDn (0x3D, far): flags |= 500h first; PANEL+4 == 8 -> CF set. frame-1; a
 * positive result -> CF set; at 0 or below: frame := count-1, and when that is 0 flags &= ~500h;
 * CF clear.
 */
export function AnimateBlockObjectDn(w, { di, ax }) {
  const fm = farOf(w)
  w.wr16(di + 4, w.rd16(di + 4) | 0x500)
  if (w.rd16(w.at.PANEL + 4) === 8) return { cf: 1 }
  const { es, def } = blockDef(w, fm, ax)
  const f = u16(w.rd16(di + 6) - 1)
  w.wr16(di + 6, f)
  if (!(f & 0x8000) && f !== 0) return { cf: 1 }
  const bx = u16(fm.rd16(es, def) - 1)
  if (bx === 0) w.wr16(di + 4, w.rd16(di + 4) & 0xfaff)
  w.wr16(di + 6, bx)
  return { cf: 0 }
}

/** FillPixelPlaneTable (VGA code 0x388A): [Map Mask word, byte adjust] for x & 7 */
export const FILL_PIXEL_PLANES = Object.freeze([
  0x0102, 0, 0x0202, 0, 0x0402, 0, 0x0802, 0, 0x0102, 1, 0x0202, 1, 0x0402, 1, 0x0802, 1,
])

/**
 * DrawFillPixels (0x3791, far): FillTable = 4 groups of 1E8h bytes (state, 3 words, 80 records
 * x/y/keep). Groups with state 0 are skipped. Each record with x|y != 0 whose cell is visible
 * (TileColumnMap-1 < 2Dh, TileRowMap-1 < 18h) marks its byte in the current dirty map
 * (DirtyMapRowOffsets[row] + col) and stores colour 3 at SCREEN.drawPage + BlockRowOffsets[row]
 * + col*2 + xPhase + (y&7)*60h + FillPixelPlaneTable[x&7] (Map Mask, +0/+1). Records with
 * keep == 0 then get x = y = 0 (visible or not). A group in state 4 is reset to 0 afterwards.
 */
export function DrawFillPixels(w) {
  const A = w.at.VGA
  const vga = w.vga
  gcWriteMode0(vga)
  let g = w.at.FillTable
  for (let n = 0; n < 4; n++, g = u16(g + 0x1e8)) {
    const state = w.rd16(g)
    if (state !== 0) {
      let si = u16(g + 8)
      for (let k = 0; k < 0x50; k++) {
        const x = w.rd16(si)
        const y = w.rd16(si + 2)
        const keep = w.rd16(si + 4)
        si = u16(si + 6)
        if (x | y) plot(x, y)
        if (keep === 0) { w.wr16(u16(si - 6), 0); w.wr16(u16(si - 4), 0) }
      }
    }
    if (state === 4) w.wr16(g, 0)
  }
  function plot(x, y) {
    let al = w.rd8(u16((x >>> 3) + A + V.TileColumnMap))
    if (al === 0) return
    const col = (al - 1) & 0xff
    if (col >= 0x2d) return
    al = w.rd8(u16((y >>> 3) + A + V.TileRowMap))
    if (al === 0) return
    const row = (al - 1) & 0xff
    if (row >= 0x18) return
    w.wr8(u16(w.rd16(u16(row * 2 + A + VB.DirtyMapRowOffsets)) + col + w.rd16(A + V.DirtyMapPtrs)), 1)
    let di = u16(w.rd16(A + V.SCREEN + SCRF.drawPage) + w.rd16(u16(row * 2 + A + VB.BlockRowOffsets)) + u16(col * 2 + w.rd16(A + V.SCREEN + SCRF.xPhase)))
    di = u16(di + (y & 7) * 0x60)
    const t = (x & 7) * 2
    di = u16(di + FILL_PIXEL_PLANES[t + 1])
    vga.out(0x3c4, FILL_PIXEL_PLANES[t], 2)
    vga.write(di, 3)
  }
}

/**
 * ClearVRAM (0x36CB, far): GC 0 = 0 (Set/Reset), 1 = 0Fh (Enable Set/Reset), 3 = 0, 5 = 40h,
 * 8 = FFh, Map Mask 0Fh, then 65536 stosb at A000:0 (AL = 02h, ignored: set/reset supplies 0).
 */
export function ClearVRAM(w) {
  const vga = w.vga
  for (const v of [0x0000, 0x0f01, 0x0003, 0x4005, 0xff08]) vga.out(0x3ce, v, 2)
  vga.out(0x3c4, 0x0f02, 2)
  for (let i = 0; i < 0x10000; i++) vga.write(i, 0x02)
}
