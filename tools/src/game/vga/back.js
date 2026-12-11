/**
 * VGA.RKO's terrain edits: PutPixelInBack, PutBOBInBack (burn a sprite into the terrain) and
 * TakeBOBFromBack (dig a sprite-shaped hole), with everything they call. Each writes the 16x8
 * tile graphics of every map cell it touches (copy-on-write: a shared style tile, index below
 * wMaxUniqueBlock, is first copied to a fresh "unique block" wBlockAlloc++), redraws those
 * blocks (DrawBackBlock) and updates PMASK, the collision bitmap the lemming code reads.
 *
 * Faithful transcriptions on the original memory layout (tools/src/game/lemmings/README.md):
 * the scratch planes and cell records live where the original keeps them (BOBBackPlaneBuffers /
 * BOBBackCellList in VGA's shared chunk) and are read and written in the original order, so an
 * oversized sprite overflows exactly as it does there (the scratch area holds 24 cells; a burn
 * list of more than 36 records, a dig list of more than 24, runs into BlockDataSeg and CURSOR).
 * The stack frame (BackSpriteFrame) is kept in locals - nothing else reads it.
 *
 * Registers: the routines take the caller's input registers and return nothing (PROCESS never
 * reads their outputs: AX/CX/DX/SI are preserved by PutPixelInBack, DS/SI by PutBOBInBack, DS/SI/DI
 * by TakeBOBFromBack - the tests check those).
 *
 * The out-of-unique-blocks paths do not return: PutPixelInBack and BurnGatherCell set the border
 * colour and hang (VgaHang); DigGatherCell sets it, waits, resets it and RETFs from the frame at
 * pTopStack, abandoning the whole call chain (VgaAbandon). Both leave the memory as the original
 * leaves it at that point.
 */
import { u16, s16 } from '../lemmings/world.js'
import { V, MAPF, swap, PLANE_SLOT_STRIDE, PLANE_SLOT_ADJUST } from './layout.js'
import { farMem } from './mem.js'
import { DrawBackBlock, SetAttrRegister } from './draw.js'

/** PutPixelInBack / BurnGatherCell ran out of unique blocks: border colour 1, infinite loop. */
export class VgaHang extends Error {}
/** DigGatherCell ran out of unique blocks: SP = pTopStack, RETF - the call chain is abandoned. */
export class VgaAbandon extends Error {}

/** `loop` count: CX = 0 runs 65536 times. */
const loops = (n) => (n & 0xffff) || 0x10000

/** Map cell of (x, y): rowTable[(y >> 2) & ~1] + ((x >> 2) & ~3) (0xA45, 0xC7A, 0x11D3). */
function cellOf(w, x, y) {
  const M = w.at.MAP
  return u16(w.rd16(u16(w.rd16(M + MAPF.rowTable) + ((y >>> 2) & 0xfffe))) + ((x >>> 2) & 0xfffc))
}

/** rep movsw of 40h words seg:0 -> seg:0 (the copy-on-write of a tile). */
function copyTile(fm, from, to) {
  for (let i = 0; i < 0x80; i++) fm.wr8(to, i, fm.rd8(from, i))
}

/** The anchor checks of PutBOBInBack/TakeBOBFromBack (0xB9C-0xBC5, 0x10F4-0x111D), signed. */
function anchorOutside(w, cx, dx) {
  const M = w.at.MAP
  return s16(cx) > s16(u16(w.rd16(M + MAPF.scrollMaxX) + 0x150))
    || s16(dx) > s16(u16(w.rd16(M + MAPF.scrollMaxY) + 0xb0))
    || s16(cx) < s16(w.rd16(M + MAPF.scrollMinX))
    || s16(dx) < s16(u16(w.rd16(M + MAPF.scrollMinY) + 8))
}

/**
 * Sprite bank selection and frame lookup (0xBC7-0xC0C / 0x111F-0x1164). AX bit 15+14: INTERN
 * (InternIndex, InternSeg), bit 15: MASKS (MaskIndex, MaskSeg), else the style's sprites
 * (SpriteIndex, SpriteShapeSeg); low 14 bits = id. Checks (both unsigned, both quirky): id <=
 * word at the index table's start - which is entry 0's pointer, not a count, so almost any id
 * passes - and frame <= the group's frame count (frame == count reads the word after the last
 * frame pointer). Returns {seg, x, y, shape} or null.
 */
function resolveSprite(w, fm, ax, bx, cx, dx) {
  const A = w.at.VGA
  let si
  let seg
  if (ax & 0x8000) {
    if (ax & 0x4000) { si = w.rd16(w.at.InternIndex); seg = w.rd16(A + V.InternSeg) } else { si = w.rd16(w.at.MaskIndex); seg = w.rd16(A + V.MaskSeg) }
  } else { si = w.rd16(w.at.SpriteIndex); seg = w.rd16(A + V.SpriteShapeSeg) }
  const id = ax & 0x3fff
  if (id > fm.rd16(seg, si)) return null
  si = fm.rd16(seg, u16(si + id * 2))
  if (bx > fm.rd16(seg, si)) return null
  si = fm.rd16(seg, u16(u16(bx * 2) + si + 2))
  return { seg, x: u16(cx + fm.rd16(seg, si)), y: u16(dx + fm.rd16(seg, si + 2)), shape: fm.rd16(seg, si + 4) }
}

/**
 * PutPixelInBack (VGA 0xA04-0xB4A, far). In: AL = colour, CX = x, DX = y.
 * Ignored unless x in [scrollMinX+10h, scrollMaxX+150h] and y in [scrollMinY+8, scrollMaxY+B0h]
 * (signed). Tile t of the cell: t < wMaxUniqueBlock -> a private copy (wBlockAlloc, written into
 * the map; MaxBlockAlloc reached -> VgaHang); then the pixel byte (y&7)*4 + (x&3)*20h +
 * (x>>2&3) of the planar tile := colour, DrawBackBlock (flags 0) at (x&~0Fh, y&~7) and PMASK bit
 * 80h>>(x&7) of y*stride + x>>3 set (without PMASK+4, and even for colour 0).
 */
export function PutPixelInBack(w, regs) {
  const A = w.at.VGA
  const M = w.at.MAP
  const colour = (regs.al ?? regs.ax ?? 0) & 0xff
  const x = regs.cx & 0xffff
  const y = regs.dx & 0xffff
  if (s16(x) > s16(u16(w.rd16(M + MAPF.scrollMaxX) + 0x150))) return
  if (s16(y) > s16(u16(w.rd16(M + MAPF.scrollMaxY) + 0xb0))) return
  if (s16(x) < s16(u16(w.rd16(M + MAPF.scrollMinX) + 0x10))) return
  if (s16(y) < s16(u16(w.rd16(M + MAPF.scrollMinY) + 8))) return
  const fm = farMem(w)
  const di = cellOf(w, x, y)
  const mapSeg = w.rd16(M + MAPF.mapSeg)
  const tileSeg = w.rd16(M + MAPF.tileSeg)
  const t = swap(fm.rd16(mapSeg, di + 2)) & 0x3ff
  let tile
  if (t < w.rd16(A + V.wMaxUniqueBlock)) {
    const n = w.rd16(A + V.wBlockAlloc)
    if (n >= w.rd16(w.at.MaxBlockAlloc)) {
      SetAttrRegister(w, 0x111)
      throw new VgaHang('PutPixelInBack: out of unique blocks (border 1, HangForever)')
    }
    w.wr16(A + V.wBlockAlloc, u16(n + 1))
    fm.wr16(mapSeg, di + 2, swap((swap(fm.rd16(mapSeg, di + 2)) & 0xfc00) | n))
    tile = n
    copyTile(fm, u16((t << 3) + tileSeg), u16((n << 3) + tileSeg))
  } else tile = t
  fm.wr8(u16((tile << 3) + tileSeg), ((y & 7) << 2) + ((x & 3) << 5) + ((x & 0x0c) >> 2), colour)
  const si = A + V.BackBlockScratchObj
  w.wr16(si, x & 0xfff0)
  w.wr16(si + 2, y & 0xfff8)
  w.wr16(si + 4, tile)
  w.wr16(A + V.BlockDrawFlags, 0)
  DrawBackBlock(w, si)
  const p = u16(u16(w.rd16(w.at.PMASK) * y) + (x >>> 3))
  fm.wr8(w.rd16(w.at.PMASK + 6), p, fm.rd8(w.rd16(w.at.PMASK + 6), p) | (0x80 >> (x & 7)))
}

/**
 * PutBOBInBack (VGA 0xB94-0xC14, far). In: AX = sprite id, BX = frame, CX = x, DX = y.
 * BlockDrawFlags = 0; anchor check (x in [scrollMinX, scrollMaxX+150h] - no +10h, unlike
 * PutPixelInBack - y in [scrollMinY+8, scrollMaxY+B0h], signed; the sprite rectangle is not
 * checked), sprite lookup (resolveSprite), frame offsets added, BurnSpriteIntoBack.
 */
export function PutBOBInBack(w, regs) {
  w.wr16(w.at.VGA + V.BlockDrawFlags, 0)
  const cx = regs.cx & 0xffff
  const dx = regs.dx & 0xffff
  if (anchorOutside(w, cx, dx)) return
  const fm = farMem(w)
  const s = resolveSprite(w, fm, regs.ax & 0xffff, regs.bx & 0xffff, cx, dx)
  if (s) BurnSpriteIntoBack(w, fm, s.x, s.y, s.seg, s.shape)
}

/** TakeBOBFromBack (VGA 0x10EB-0x116D, far): as PutBOBInBack, then DigSpriteFromBack. */
export function TakeBOBFromBack(w, regs) {
  w.wr16(w.at.VGA + V.BlockDrawFlags, 0)
  const cx = regs.cx & 0xffff
  const dx = regs.dx & 0xffff
  if (anchorOutside(w, cx, dx)) return
  const fm = farMem(w)
  const s = resolveSprite(w, fm, regs.ax & 0xffff, regs.bx & 0xffff, cx, dx)
  if (s) DigSpriteFromBack(w, fm, s.x, s.y, s.seg, s.shape)
}

/**
 * The BackSpriteFrame both burn and dig build (0xC15-0xCB1 / 0x116E-0x120A): the covered block
 * rectangle (cols x rows of 16x8 cells), scratch row bytes (= covered width / 4), plane size,
 * scratch row step (8 rows), map row bytes ((MAP.pixWidth >> 2) & ~3 - not MAP.rowBytes) and
 * the top-left map cell.
 */
function backFrame(w, fm, x, y, seg, hdr) {
  let ax = u16(x + fm.rd16(seg, hdr))
  let bx = u16(y + fm.rd16(seg, hdr + 2))
  const cx = x & 0xfff0
  const ex = ax
  ax &= 0xfff0
  if (ex & 0x0f) ax = u16(ax + 0x10)
  const pixW = u16(ax - cx)
  const dy = y & 0xfff8
  const ey = bx
  bx &= 0xfff8
  if (ey & 7) bx = u16(bx + 8)
  const pixH = u16(bx - dy)
  const rowBytes = pixW >>> 2
  return {
    x, y, seg, hdr,
    cols: pixW >>> 4,
    rows: pixH >>> 3,
    rowBytes,
    planeSize: (rowBytes * pixH) & 0xffff,
    scratchRowStep: u16(rowBytes << 3),
    mapRowBytes: (w.rd16(w.at.MAP + MAPF.pixWidth) >>> 2) & 0xfffc,
    cell: cellOf(w, x, y),
  }
}

/**
 * Copies one cell's 4 planes x 8 rows x 4 bytes between a tile (seg:0..7Fh) and the scratch
 * planes (row stride rowBytes, plane step planeSize) - the movsw loops of BurnGatherCell
 * (0x10A2), DigGatherCell (0x1527), CopyScratchCellToTile (0x13EB) and pass 3 (0xD12).
 * toScratch: tile -> shared[di]; else shared[si] -> tile.
 */
function cellCopy(w, fm, f, seg, sc, toScratch) {
  let o = 0
  for (let p = 0; p < 4; p++) {
    for (let r = 0; r < 8; r++) {
      for (let k = 0; k < 4; k++) {
        if (toScratch) w.wr8(sc, fm.rd8(seg, o)); else fm.wr8(seg, o, w.rd8(sc))
        sc = u16(sc + 1)
        o++
      }
      sc = u16(sc + f.rowBytes - 4)
    }
    sc = u16(sc + f.planeSize - u16(f.rowBytes << 3))
  }
}

/** The out-of-unique-blocks check of the gather routines; true when a block is free. */
function blockFree(w) {
  return w.rd16(w.at.VGA + V.wBlockAlloc) < w.rd16(w.at.MaxBlockAlloc)
}

/**
 * Allocates a unique block for the cell at `si` whose tile is `t` (wBlockAlloc++, map entry,
 * 128-byte copy; 0x1045-0x1081 / 0x1478-0x14B6). Returns the new tile number.
 */
function allocBlock(w, fm, mapSeg, si, t) {
  const A = w.at.VGA
  const n = w.rd16(A + V.wBlockAlloc)
  w.wr16(A + V.wBlockAlloc, u16(n + 1))
  fm.wr16(mapSeg, si + 2, swap((swap(fm.rd16(mapSeg, si + 2)) & 0xfc00) | n))
  return n
}

/**
 * BurnGatherCell (VGA 0xFFE-0x10EA, near): one covered cell for BurnSpriteIntoBack. Steel
 * (flag 1000h) -> record segment 0, nothing copied (the record's tile word is left stale).
 * Else tile t (t < wMaxUniqueBlock, tile 0 included -> unique copy; MaxBlockAlloc reached ->
 * border 1 and a hang), record = (tile segment, tile), tile copied to the scratch planes.
 */
function BurnGatherCell(w, fm, f, mapSeg, si, di, bx) {
  const tileSeg = w.rd16(w.at.MAP + MAPF.tileSeg)
  if (swap(fm.rd16(mapSeg, si)) & 0x1000) { w.wr16(bx, 0); return }
  const t = swap(fm.rd16(mapSeg, si + 2)) & 0x3ff
  let seg
  if (t < w.rd16(w.at.VGA + V.wMaxUniqueBlock)) {
    if (!blockFree(w)) {
      SetAttrRegister(w, 0x111)
      throw new VgaHang('BurnGatherCell: out of unique blocks (border 1, hang at 0x1035)')
    }
    const n = allocBlock(w, fm, mapSeg, si, t)
    w.wr16(bx + 2, n)
    seg = u16((n << 3) + tileSeg)
    copyTile(fm, u16((t << 3) + tileSeg), seg)
  } else {
    w.wr16(bx + 2, t)
    seg = u16((t << 3) + tileSeg)
  }
  w.wr16(bx, seg)
  cellCopy(w, fm, f, seg, di, true)
}

/**
 * DigGatherCell (VGA 0x1429-0x15C1, near): one covered cell for DigSpriteFromBack, 6-byte
 * records (segment, tile, background tile).
 *  - Steel with a nonzero tile: record segment 0, the scratch cell zeroed. Steel with tile 0 is
 *    handled like a normal cell.
 *  - Tile 1..wMaxUniqueBlock-1: unique copy (MaxBlockAlloc reached -> border 1, delay, border 0,
 *    RETF from pTopStack: VgaAbandon). Tile 0 and tiles >= wMaxUniqueBlock are used in place -
 *    so digging a tile-0 cell edits tile 0's shared graphics (every tile-0 cell of the level).
 *  - Background flag (4000h): record (FFFFh, tile, low 10 bits of the cell 1ECCh bytes on);
 *    else (segment, tile, 0) - but the freshly-allocated path writes that 0 to [rec+6], the next
 *    record's segment, and leaves [rec+4] stale.
 *  - The tile is copied to the scratch planes.
 */
function DigGatherCell(w, fm, f, mapSeg, si, di, bx) {
  const tileSeg = w.rd16(w.at.MAP + MAPF.tileSeg)
  let t
  if (swap(fm.rd16(mapSeg, si)) & 0x1000) {
    t = swap(fm.rd16(mapSeg, si + 2)) & 0x3ff
    if (t !== 0) {
      w.wr16(bx, 0)
      let sc = di
      for (let p = 0; p < 4; p++) {
        for (let r = 0; r < 8; r++) { for (let k = 0; k < 4; k++) { w.wr8(sc, 0); sc = u16(sc + 1) } sc = u16(sc + f.rowBytes - 4) }
        sc = u16(sc + f.planeSize - u16(f.rowBytes << 3))
      }
      return
    }
  } else t = swap(fm.rd16(mapSeg, si + 2)) & 0x3ff
  let seg
  const bg = () => swap(fm.rd16(mapSeg, si)) & 0x4000
  const bgTile = () => swap(fm.rd16(mapSeg, u16(si + 0x1ece))) & 0x3ff
  if (t < w.rd16(w.at.VGA + V.wMaxUniqueBlock) && t !== 0) {
    if (!blockFree(w)) {
      SetAttrRegister(w, 0x111)
      SetAttrRegister(w, 0x011)
      throw new VgaAbandon('DigGatherCell: out of unique blocks (RETF from pTopStack)')
    }
    const n = allocBlock(w, fm, mapSeg, si, t)
    w.wr16(bx + 2, n)
    seg = u16((n << 3) + tileSeg)
    copyTile(fm, u16((t << 3) + tileSeg), seg)
    if (bg()) { const b = bgTile(); w.wr16(bx, 0xffff); w.wr16(bx + 4, b) } else { w.wr16(bx, seg); w.wr16(bx + 6, 0) }
  } else {
    w.wr16(bx + 2, t)
    seg = u16((t << 3) + tileSeg)
    if (bg()) { const b = bgTile(); w.wr16(bx, 0xffff); w.wr16(bx + 4, b) } else { w.wr16(bx, seg); w.wr16(bx + 4, 0) }
  }
  cellCopy(w, fm, f, seg, di, true)
}

/**
 * Pass 1 of burn/dig: the gather routine over the covered cells, records from BOBBackCellList,
 * scratch from BOBBackPlaneBuffers (0xCC1-0xCEA / 0x121A-0x1243).
 */
function gatherCells(w, fm, f, gather, recSize) {
  const A = w.at.VGA
  const mapSeg = w.rd16(w.at.MAP + MAPF.mapSeg)
  let di = A + V.BOBBackPlaneBuffers
  let si = f.cell
  let bx = A + V.BOBBackCellList
  for (let r = loops(f.rows); r > 0; r--) {
    const di0 = di
    const si0 = si
    for (let c = loops(f.cols); c > 0; c--) {
      gather(w, fm, f, mapSeg, si, di, bx)
      bx = u16(bx + recSize)
      di = u16(di + 4)
      si = u16(si + 4)
    }
    di = u16(di0 + f.scratchRowStep)
    si = u16(si0 + f.mapRowBytes)
  }
}

/**
 * The plane-slot rotation of DecodeSpritePlanesIntoScratch (0xE03-0xE63) and
 * EraseSpritePlanesInScratch (0x15C2-0x1622): scratch start (y&7)*rowBytes + (x>>2&3) +
 * BOBBackPlaneBuffers, then 4 pointers start + k*planeSize (+ adjust) stored into the frame
 * slots PlaneSlotStrideTable row x&3 names. Returns the destinations of sprite planes 0..3
 * (slots dest0..dest3 = bp+6, +4, +2, +0).
 */
function planeDests(w, f) {
  let di = u16(u16((f.y & 7) * f.rowBytes) + ((f.x >>> 2) & 3) + w.at.VGA + V.BOBBackPlaneBuffers)
  const row = (f.x & 3) * 4
  const slot = new Map()
  let bp = 0
  for (let k = 0; k < 4; k++) {
    bp += PLANE_SLOT_STRIDE[row + k]
    di = u16(di + PLANE_SLOT_ADJUST[row + k])
    slot.set(bp, di)
    di = u16(di + f.planeSize)
  }
  return [6, 4, 2, 0].map((o) => slot.get(o))
}

/**
 * DecodeL2SSPlaneCopy (VGA 0xED4-0xF19, near) / DecodeL2SSPlaneErase (0x1653-0x16A4): one L2SS
 * plane stream into the scratch (shared segment), row stride rowBytes. Definition byte: high
 * nibble then low nibble; high nibble 0 ends the row at once (the low nibble is not looked at),
 * low nibble 0 ends it after the high one; bit 3 = skip n&7 bytes, else n literal bytes copied
 * (erase: zeros stored, the literals skipped in the stream). FFh at a row start ends the plane.
 * Quirk (copy only): the skip is `add di, ax` with AH as the caller left it - the plane size's
 * high byte (DecodeSpritePlanesIntoScratch's last `add di, ax`) - so for a plane size >= 100h
 * every skip jumps AH*256 bytes too far. The erase variant clears AH first.
 */
function decodePlane(w, fm, seg, si, di, f, ah, erase) {
  for (;;) {
    const bx = di
    let al = fm.rd8(seg, si); si = u16(si + 1)
    if (al === 0xff) return
    let dl = al
    for (;;) {
      if ((al & 0xf0) === 0) break
      al >>= 4
      if (al & 8) di = u16(di + ((ah << 8) | (al & 7)))
      else {
        for (let n = al; n > 0; n--) {
          w.wr8(di, erase ? 0 : fm.rd8(seg, si))
          si = u16(si + 1); di = u16(di + 1)
        }
      }
      al = dl
      if ((al & 0x0f) === 0) break
      if (al & 8) di = u16(di + ((ah << 8) | (al & 7)))
      else {
        for (let n = al & 7; n > 0; n--) {
          w.wr8(di, erase ? 0 : fm.rd8(seg, si))
          si = u16(si + 1); di = u16(di + 1)
        }
      }
      al = fm.rd8(seg, si); si = u16(si + 1)
      dl = al
    }
    di = u16(bx + f.rowBytes)
  }
}

/**
 * DecodeL2SSPlaneIntoBack (VGA 0xF1A-0xFFD, near) / ClearL2SSPlaneInPMask (0x16A5-0x17A0): set
 * / clear the PMASK bits of one plane's opaque pixels. Pixels of a plane are 4 screen pixels
 * apart: each pixel rotates DH right 4 times, moving to the next byte on every wrap; a literal
 * pixel ORs DH (ANDs NOT DH) into the current byte first. Row end: DI = row start + PMASK+0
 * stride, DH restored.
 */
function maskPlane(w, fm, seg, si, di, dh, set) {
  const pm = w.rd16(w.at.PMASK + 6)
  const ror = (v) => ((v >> 1) | ((v & 1) << 7)) & 0xff
  const step = () => { const c = dh & 1; dh = ror(dh); if (c) di = u16(di + 1) }
  const run = (n, literal) => {
    if (!literal) { for (let i = 0; i < n; i++) { step(); step(); step(); step() } return }
    si = u16(si + n)
    if (n === 0) return
    let a = fm.rd8(pm, di)
    let m = (~dh) & 0xff // ClearL2SSPlaneInPMask's AH, rotated along with DH
    for (let i = 0; i < n; i++) {
      a = set ? a | dh : a & m
      for (let k = 0; k < 4; k++) {
        m = ror(m)
        const c = dh & 1
        dh = ror(dh)
        if (c) { fm.wr8(pm, di, a); di = u16(di + 1); a = fm.rd8(pm, di) }
      }
    }
    fm.wr8(pm, di, a)
  }
  for (;;) {
    const bx = di
    const savedDh = dh
    let al = fm.rd8(seg, si); si = u16(si + 1)
    if (al === 0xff) return
    let dl = al
    for (;;) {
      if ((al & 0xf0) === 0) break
      al >>= 4
      if (al & 8) run(al & 7, false); else run(al, true)
      al = dl
      if ((al & 0x0f) === 0) break
      if (al & 8) run(al & 7, false); else run(al & 7, true)
      al = fm.rd8(seg, si); si = u16(si + 1)
      dl = al
    }
    dh = savedDh
    di = u16(bx + w.rd16(w.at.PMASK))
  }
}

/** PMASK pass of burn/dig (0xDA5-0xDFC / 0x12C3-0x131A): the 4 planes, starting bit 80h>>(x&7). */
function pmaskPass(w, fm, f, set) {
  let di = u16(u16(w.rd16(w.at.PMASK) * f.y) + (f.x >>> 3))
  di = u16(di + w.rd16(w.at.PMASK + 4))
  let dh = 0x80 >> (f.x & 7)
  for (let p = 0; p < 4; p++) {
    if (p) { const c = dh & 1; dh = ((dh >> 1) | (c << 7)) & 0xff; if (c) di = u16(di + 1) }
    maskPlane(w, fm, f.seg, fm.rd16(f.seg, f.hdr + 4 + 2 * p), di, dh, set)
  }
}

/** DrawBackBlock for every record with a nonzero segment (0xD61-0xDA3 / 0x1395-0x13E2). */
function drawCells(w, f, recSize) {
  const A = w.at.VGA
  const si = A + V.BackBlockScratchObj
  w.wr16(si + 2, f.y & 0xfff8)
  const x0 = f.x & 0xfff0
  let bx = A + V.BOBBackCellList
  for (let r = loops(f.rows); r > 0; r--) {
    w.wr16(si, x0)
    for (let c = loops(f.cols); c > 0; c--) {
      if (w.rd16(bx) !== 0) {
        w.wr16(si + 4, w.rd16(bx + 2))
        DrawBackBlock(w, si)
      }
      bx = u16(bx + recSize)
      w.wr16(si, u16(w.rd16(si) + 0x10))
    }
    w.wr16(si + 2, u16(w.rd16(si + 2) + 8))
  }
}

/**
 * BurnSpriteIntoBack (VGA 0xC15-0xE02, near). In: x, y, sprite header at seg:hdr.
 * Pass 1 BurnGatherCell per covered cell; pass 2 the sprite's planes decoded into the scratch
 * (DecodeSpritePlanesIntoScratch + DecodeL2SSPlaneCopy, AH quirk there); pass 3 the scratch
 * copied back into every recorded tile (segment 0 = steel, skipped); pass 4 DrawBackBlock per
 * recorded cell; pass 5 the sprite's pixels set in PMASK (steel cells included).
 */
export function BurnSpriteIntoBack(w, fm, x, y, seg, hdr) {
  const f = backFrame(w, fm, x, y, seg, hdr)
  gatherCells(w, fm, f, BurnGatherCell, 4)
  // pass 2: AH = planeSize >> 8 for all four planes
  const dests = planeDests(w, f)
  for (let p = 0; p < 4; p++) decodePlane(w, fm, seg, fm.rd16(seg, hdr + 4 + 2 * p), dests[p], f, f.planeSize >> 8, false)
  // pass 3
  const A = w.at.VGA
  let bx = A + V.BOBBackCellList
  let si = A + V.BOBBackPlaneBuffers
  for (let r = loops(f.rows); r > 0; r--) {
    const si0 = si
    for (let c = loops(f.cols); c > 0; c--) {
      const s = w.rd16(bx)
      if (s !== 0) cellCopy(w, fm, f, s, si, false)
      bx = u16(bx + 4)
      si = u16(si + 4)
    }
    si = u16(si0 + f.scratchRowStep)
  }
  drawCells(w, f, 4)
  pmaskPass(w, fm, f, true)
}

/**
 * DigSpriteFromBack (VGA 0x116E-0x13EA, near). Pass 1 DigGatherCell; pass 2 the sprite's
 * pixels zeroed in the scratch (EraseSpritePlanesInScratch); pass 3 per record: segment 0 skip,
 * FFFFh (background cell) -> scratch written into tile [rec+2], then every pixel now 0 filled
 * from the background-layer tile [rec+4] (digging reveals the second map layer), else plain
 * write-back; pass 4 the sprite's PMASK bits cleared; pass 5 steel cells (segment 0) get their
 * whole 16x8 PMASK area set to FFFFh (with PMASK+4); pass 6 DrawBackBlock per nonzero record
 * (the `cmp ax,-1 / jne` at 0x13C1 jumps to the next instruction either way).
 */
export function DigSpriteFromBack(w, fm, x, y, seg, hdr) {
  const f = backFrame(w, fm, x, y, seg, hdr)
  const A = w.at.VGA
  const tileSeg = w.rd16(w.at.MAP + MAPF.tileSeg)
  gatherCells(w, fm, f, DigGatherCell, 6)
  const dests = planeDests(w, f)
  for (let p = 0; p < 4; p++) decodePlane(w, fm, seg, fm.rd16(seg, hdr + 4 + 2 * p), dests[p], f, 0, true)
  // pass 3
  let bx = A + V.BOBBackCellList
  let si = A + V.BOBBackPlaneBuffers
  for (let r = loops(f.rows); r > 0; r--) {
    const si0 = si
    for (let c = loops(f.cols); c > 0; c--) {
      const s = w.rd16(bx)
      if (s === 0xffff) {
        const ts = u16((w.rd16(bx + 2) << 3) + tileSeg)
        cellCopy(w, fm, f, ts, si, false)
        const bs = u16((w.rd16(bx + 4) << 3) + tileSeg)
        for (let i = 0; i < 0x80; i++) if (fm.rd8(ts, i) === 0) fm.wr8(ts, i, fm.rd8(bs, i))
      } else if (s !== 0) cellCopy(w, fm, f, s, si, false)
      bx = u16(bx + 6)
      si = u16(si + 4)
    }
    si = u16(si0 + f.scratchRowStep)
  }
  pmaskPass(w, fm, f, false)
  // pass 5: steel cells solid
  const stride = w.rd16(w.at.PMASK)
  const pm = w.rd16(w.at.PMASK + 6)
  let di = u16(u16(stride * (f.y & 0xfff8)) + ((f.x & 0xfff0) >>> 3))
  di = u16(di + w.rd16(w.at.PMASK + 4))
  const rowStep = u16(stride * 8)
  bx = A + V.BOBBackCellList
  for (let r = loops(f.rows); r > 0; r--) {
    const di0 = di
    for (let c = loops(f.cols); c > 0; c--) {
      if (w.rd16(bx) === 0) {
        let d = di
        for (let k = 0; k < 8; k++) {
          fm.wr16(pm, d, 0xffff)
          d = u16(d + 2)
          if (k < 7) d = u16(d + stride - 2)
        }
      }
      bx = u16(bx + 6)
      di = u16(di + 2)
    }
    di = u16(di0 + rowStep)
  }
  drawCells(w, f, 6)
}
