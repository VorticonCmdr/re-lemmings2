/**
 * VGA.RKO sprite drawing: the BOB queue (ResetBOBLst 0x1EDB, AddBOB 0x1E57, DrawBOBs 0x1D69),
 * frame stepping (AnimateSpriteObject 0x1DB5, AnimateSpriteObjectDn 0x1E06), the lemming draw
 * pass (DrawLemmings 0x1D48 with its two draw handlers 0x1EF3 / 0x1F5C and the compiled figures)
 * and the sprite blitter DrawSpriteShape (0x2A4F) / DrawSpriteShapeSilhouette (0x2A58) with
 * ClipSpriteToView, SkipL2SSRows and the two per-plane callbacks.
 *
 * Faithful transcriptions on the original memory layout (asm/VGA.asm; segs.js for the segment
 * model); VRAM and ports go through `world.vga` (hw.js). All routines run with DS = SS = shared
 * unless noted; their stack locals (DrawSpriteShapeBody's 32h-byte frame) are kept in JS.
 *
 * DrawSpriteShape has no mirroring or orientation logic: the "orientation tables" are the
 * left-clip plane rotation (SpriteClipSlotStrideTable etc., below), asserted equal to the code
 * bytes by tools/test/game/vga/bobs.test.js.
 */
import { NotTranscribed } from '../lemmings/world.js'
import { SHARED, VS, segBytes, rd8, rd16, wr16, u16, s16, reps } from './segs.js'
import { COMPILED_FIGURES } from './figures.js'

/** DrawSpriteShapeBody's code tables (4 rows x 4 words each), VGA code 0x2D36..0x2DD5 */
export const SPRITE_CLIP_SLOT_STRIDE = Object.freeze([0x26, -2, -2, -2, 0x20, 6, -2, -2, 0x22, -2, 6, -2, 0x24, -2, -2, 6])
export const SPRITE_CLIP_WIDTH_ADJUST = Object.freeze([0, 0, 0, 0, 1, 0, 0, -1, 1, 0, -1, 0, 1, -1, 0, 0])
export const SPRITE_XPHASE_WIDTH_ADJUST = Object.freeze([0, 0, 0, 0, 1, -1, 0, 0, 1, 0, -1, 0, 1, 0, 0, -1])
export const SPRITE_CLIP_SKIP_ADJUST = Object.freeze([0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0])
/** SpritePlaneMapMaskRotation (0x2DB6): (Map Mask word, DI delta) pairs, read from word 2*(x&3) */
export const SPRITE_PLANE_MAPMASK = Object.freeze([0x102, 0, 0x202, 0, 0x402, 0, 0x802, 0, 0x102, 1, 0x202, 0, 0x402, 0, 0x802, 0])

/** the two values SpriteShapePlaneDrawFn takes (code offsets of the callbacks) */
const PLANE_DRAW_NORMAL = 0x2e36
const PLANE_DRAW_ALT = 0x3012
/** DRAW slot values = Lemming.drawHandler */
export const DRAW_HANDLER_SPRITE = 0x1ef3
export const DRAW_HANDLER_FIGURE = 0x1f5c

const GC_WRITE_MODE0 = [0x0001, 0x0003, 0x4005, 0xff08]

/** the bank a sprite id selects (AddBOB/AnimateSpriteObject): {es, index} */
function spriteBank(w, ax) {
  const A = w.at.VGA
  if (ax & 0x8000) {
    if (ax & 0x4000) return { es: w.rd16(A + VS.InternSeg), index: w.rd16(w.at.InternIndex) }
    return { es: w.rd16(A + VS.MaskSeg), index: w.rd16(w.at.MaskIndex) }
  }
  return { es: w.rd16(A + VS.SpriteShapeSeg), index: w.rd16(w.at.SpriteIndex) }
}

/** ResetBOBLst (0x1EDB, far): BOBListPtr = BOBList, 0x280 words from BOBList zeroed. */
export function ResetBOBLst(w) {
  const A = w.at.VGA
  w.wr16(A + VS.BOBListPtr, A + VS.BOBList)
  for (let i = 0; i < 0x500; i++) w.wr8(A + VS.BOBList + i, 0)
}

/**
 * AddBOB (0x1E57, far). In: AX = sprite id (bits 15/14 bank, 1000h auto-advance, 800h
 * one-shot, low byte shape), BX = frame, CX/DX = x/y. Out: CF set = queue full (BOBListPtr >=
 * Lemmings); else the 10-byte entry (x, y, frame word, far pointer to the shape's frame table)
 * is appended, BX = next frame when auto-advancing (wraps to 0 at the frame count unless PANEL+4
 * == 8, frozen; a wrap with 800h clears 1800h in AX), DI = the new BOBListPtr, ES = bank.
 */
export function AddBOB(w, { ax = 0, bx = 0, cx = 0, dx = 0 } = {}) {
  const A = w.at.VGA
  let di = w.rd16(A + VS.BOBListPtr)
  if (di >= u16(A + VS.BOBListEnd)) return { cf: 1 }
  let bp = ax
  const { es, index } = spriteBank(w, ax)
  const E = segBytes(w, es)
  const si = rd16(E, u16(index + (ax & 0xff) * 2))
  for (const v of [cx, dx, bx, si, es]) { w.wr16(di, v); di = u16(di + 2) }
  if ((bp & 0x1000) && w.rd16(w.at.PANEL + 4) !== 8) {
    bx = u16(bx + 1)
    if (bx === rd16(E, si)) {
      if (bp & 0x800) bp &= 0xe7ff
      bx = 0
    }
  }
  w.wr16(A + VS.BOBListPtr, di)
  return { cf: 0, ax: bp, bx, di, es }
}

/**
 * AnimateSpriteObject (0x1DB5, far). In: AX = sprite id, DI -> object (+6 frame). Out: CF clear
 * = wrapped to 0 (the frame count reached), CF set = still running, or at once when PANEL+4 ==
 * 8. Does not touch +4 (unlike AnimateBlockObject).
 */
export function AnimateSpriteObject(w, { ax = 0, di = 0 } = {}) {
  if (w.rd16(w.at.PANEL + 4) === 8) return { cf: 1 }
  const { es, index } = spriteBank(w, ax)
  const E = segBytes(w, es)
  const si = rd16(E, u16(index + (ax & 0xff) * 2))
  const f = u16(w.rd16(di + 6) + 1)
  w.wr16(di + 6, f)
  if (f < rd16(E, si)) return { cf: 1, si, es }
  w.wr16(di + 6, 0)
  return { cf: 0, si, es }
}

/**
 * AnimateSpriteObjectDn (0x1E06, far): +6 decremented; reaching 0 reloads it with the frame
 * count itself (CF clear), any other result (negative included) CF set; PANEL+4 == 8: CF set.
 */
export function AnimateSpriteObjectDn(w, { ax = 0, di = 0 } = {}) {
  if (w.rd16(w.at.PANEL + 4) === 8) return { cf: 1 }
  const { es, index } = spriteBank(w, ax)
  const E = segBytes(w, es)
  const si = rd16(E, u16(index + (ax & 0xff) * 2))
  const f = u16(w.rd16(di + 6) - 1)
  w.wr16(di + 6, f)
  if (f !== 0) return { cf: 1, si, es }
  w.wr16(di + 6, rd16(E, si))
  return { cf: 0, si, es }
}

/**
 * DrawBOBs (0x1D69, far): all 128 BOBList entries (regardless of BOBListPtr): skipped when the
 * far pointer is null or its segment is 0, or the frame byte > the table's count (`ja`: frame ==
 * count passes and reads the word after the table). Frame record = table word [2 + frame*2];
 * DrawSpriteShape at (x + xOff, y + yOff).
 */
export function DrawBOBs(w) {
  let si = u16(w.at.VGA + VS.BOBList)
  for (let n = 0; n < 0x80; n++, si = u16(si + 10)) {
    const di = w.rd16(si + 6)
    const es = w.rd16(si + 8)
    if ((es | di) === 0 || es === 0) continue
    const E = segBytes(w, es)
    const frame = w.rd8(si + 4)
    if (frame > rd16(E, di)) continue
    const fr = rd16(E, u16(frame * 2 + 2 + di))
    const cx = u16(w.rd16(si) + rd16(E, fr))
    const dx = u16(w.rd16(si + 2) + rd16(E, fr + 2))
    DrawSpriteShape(w, { cx, dx, ds: es, si: rd16(E, fr + 4) })
  }
}

/**
 * DrawLemmings (0x1D48, far): the TotalReleased records from Lemmings; skipped when flags bit 15
 * is set or x == -1, else CallLemmingDrawHandler: `jmp [si+0Ah]` - the record's DRAW slot value
 * (InitVGA: DrawHandler_SpriteShape 1EF3h in slots 0/2, DrawHandler_CompiledFigure 1F5Ch in slot
 * 4). Any other value jumps into the middle of VGA.RKO: NotTranscribed.
 */
export function DrawLemmings(w) {
  let si = w.at.Lemmings
  let cx = w.rd16(w.at.TotalReleased)
  if (cx === 0) return
  do {
    if (!(w.rd16(si + 0x12) & 0x8000) && w.rd16(si) !== 0xffff) CallLemmingDrawHandler(w, si)
    si = u16(si + 0x42)
    cx = u16(cx - 1)
  } while (cx !== 0)
}

/** CallLemmingDrawHandler (0x1EEE, near) */
export function CallLemmingDrawHandler(w, si) {
  const h = w.rd16(si + 0x0a)
  if (h === DRAW_HANDLER_SPRITE) return DrawHandler_SpriteShape(w, si)
  if (h === DRAW_HANDLER_FIGURE) return DrawHandler_CompiledFigure(w, si)
  throw new NotTranscribed(`lemming ${si.toString(16)} draw handler ${h.toString(16)} is not one of the DRAW slot routines`)
}

/**
 * DrawHandler_SpriteShape (0x1EF3, near). Frame table far pointer +16h (null -> nothing); frame =
 * byte +14h, plus byte +15h (8-bit add) when the direction +4 is negative; must be <= count.
 * Position (x + hotX, y + hotY) + the frame's offsets. Flags +12h & 77C0h: the silhouette
 * variant with colour 94h (added to every pixel), else DrawSpriteShape.
 */
export function DrawHandler_SpriteShape(w, si) {
  const di = w.rd16(si + 0x16)
  const es = w.rd16(si + 0x18)
  if ((es | di) === 0) return
  const E = segBytes(w, es)
  let bx = w.rd8(si + 0x14)
  if (w.rd16(si + 4) & 0x8000) bx = (bx + w.rd8(si + 0x15)) & 0xff
  if (bx > rd16(E, di)) return
  bx = u16(bx * 2 + 2 + di)
  let cx = u16(w.rd16(si) + w.rd16(si + 0x1a))
  let dx = u16(w.rd16(si + 2) + w.rd16(si + 0x1c))
  const fr = rd16(E, bx)
  cx = u16(cx + rd16(E, fr))
  dx = u16(dx + rd16(E, fr + 2))
  const shape = rd16(E, fr + 4)
  if (w.rd16(si + 0x12) & 0x77c0) DrawSpriteShapeSilhouette(w, { cx, dx, ds: es, si: shape, al: 0x94 })
  else DrawSpriteShape(w, { cx, dx, ds: es, si: shape })
}

/**
 * DrawHandler_CompiledFigure (0x1F5C, near): an 8x10 figure baked into code (figures.js).
 *  - Visible column = TileColumnMap[(x+hotX)>>3] - 1 (< 2Dh), row = TileRowMap[(y+hotY)>>3] - 1
 *    (< 18h), else nothing.
 *  - Dirty map (DirtyMapPtrs[0]) rectangle at row/column: width boxW>>3 (+1 when boxW&7, an
 *    8-bit inc) (+1 when (boxW + x)&7), height the same from boxH and y (the height counter is
 *    8-bit: 0 means 256 rows).
 *  - Destination = drawPage + BlockRowOffsets[row] + column*2 + SCREEN+1Ch + ((y+hotY)&7)*60h
 *    (the low bytes added); GC write mode 0, Map Mask plane 0; colours BL=2, BH=3, CL=1, or
 *    BL=1, BH=3, CL=2 with flags & 77C0h; figure = CompiledFigureFrameTable[frame byte] (`cbw`,
 *    no bound check: frames >= 16 run whatever code the table's neighbours point at -
 *    NotTranscribed).
 */
export function DrawHandler_CompiledFigure(w, si) {
  const A = w.at.VGA
  const vga = w.vga
  const dx0 = u16(w.rd16(si) + w.rd16(si + 0x1a))
  const di0 = u16(w.rd16(si + 2) + w.rd16(si + 0x1c))
  let al = w.rd8(u16(A + VS.TileColumnMap + (dx0 >>> 3)))
  if (al === 0) return
  al = (al - 1) & 0xff
  if (al >= 0x2d) return
  const col = al
  al = w.rd8(u16(A + VS.TileRowMap + (di0 >>> 3)))
  if (al === 0) return
  al = (al - 1) & 0xff
  if (al >= 0x18) return
  const row = al
  // dirty rectangle (0x1FA2)
  let ax = w.rd16(si + 6)
  let cx = ax
  ax >>>= 3
  if (cx & 7) ax = (ax & 0xff00) | ((ax + 1) & 0xff)
  cx = u16(cx + dx0)
  if (cx & 7) ax = u16(ax + 1)
  const cols = ax & 0xff
  ax = w.rd16(si + 8)
  cx = ax
  ax >>>= 3
  if (cx & 7) ax = (ax & 0xff00) | ((ax + 1) & 0xff)
  cx = u16(cx + di0)
  if (cx & 7) ax = u16(ax + 1)
  let rows = ax & 0xff
  let di = u16(w.rd16(u16(A + VS.DirtyMapRowOffsets + row * 2)) + col + w.rd16(A + VS.DirtyMapPtrs))
  do {
    for (let i = 0; i < cols; i++) w.wr8(di + i, 1)
    di = u16(di + 0x30)
    rows = (rows - 1) & 0xff
  } while (rows !== 0)
  // destination (0x2009)
  const bp = u16(col * 2 + w.rd16(A + VS.xPhase))
  const bx = w.rd16(u16(A + VS.BlockRowOffsets + row * 2))
  di = u16(w.rd16(A + VS.drawPage) + bx + bp)
  const bh = (w.rd8(si + 2) + w.rd8(si + 0x1c)) & 7
  di = u16(di + bh * 0x60)
  for (const v of GC_WRITE_MODE0) vga.out(0x3ce, v, 2)
  vga.out(0x3c4, 0x102, 2)
  const frame = w.rd8(si + 0x14)
  if (frame >= 16) throw new NotTranscribed(`compiled figure frame ${frame.toString(16)} is past CompiledFigureFrameTable`)
  const flagged = (w.rd16(si + 0x12) & 0x77c0) !== 0
  const regs = { bl: flagged ? 1 : 2, bh: 3, cl: flagged ? 2 : 1 }
  runCompiledFigure(vga, COMPILED_FIGURES[frame], di, regs)
}

/** one CompiledFigureFrameNN: ES:DI -> VRAM, DX = 3C4h, colours in BL/BH/CL */
function runCompiledFigure(vga, code, di, { bl, bh, cl }) {
  let ax = 0
  for (const t of code.split(' ')) {
    switch (t[0]) {
      case '+': di = u16(di + parseInt(t.slice(1), 16)); break
      case '-': di = u16(di - parseInt(t.slice(1), 16)); break
      case 'b': ax = (ax & 0xff00) | bl; break
      case 'h': ax = (ax & 0xff00) | bh; break
      case 'c': ax = (ax & 0xff00) | cl; break
      case 's': vga.write(di, ax & 0xff); di = u16(di + 1); break
      case 'a': ax = parseInt(t.slice(1), 16); break
      case 'o': vga.out(0x3c4, ax, 2); break
      case 'r': return
      default: throw new Error(`bad figure token ${t}`)
    }
  }
}

/**
 * ClipSpriteToView (0x2DD6, near). In: CX/DX = x/y, DI/BP = width/height (map). View: x from
 * MAP+0 + 10h, 170h wide; y from MAP+2, B0h high (signed compares). Each axis clips one side
 * only: a sprite starting before the left/top edge skips the right/bottom clamp. BH/BL = the
 * left/top clip (8 bits, truncated). Out: cf, or CX/DX view-relative, DI/BP visible size.
 */
export function ClipSpriteToView(w, cx, dx, di, bp) {
  const M = w.at.VGA + VS.MAP
  let bh = 0
  let bl = 0
  di = u16(di + cx)
  bp = u16(bp + dx)
  let ax = u16(w.rd16(M) + 0x10)
  if (s16(ax) < s16(cx)) {
    ax = u16(ax + 0x170)
    if (s16(ax) < s16(di)) di = ax
  } else {
    if (s16(ax) >= s16(di)) return { cf: 1 }
    bh = (ax - cx) & 0xff
    cx = ax
  }
  ax = w.rd16(M + 2)
  if (s16(ax) < s16(dx)) {
    ax = u16(ax + 0xb0)
    if (s16(ax) < s16(bp)) bp = ax
  } else {
    if (s16(ax) >= s16(bp)) return { cf: 1 }
    bl = (ax - dx) & 0xff
    dx = ax
  }
  di = u16(di - cx)
  if (s16(di) <= 0) return { cf: 1 }
  bp = u16(bp - dx)
  if (s16(bp) <= 0) return { cf: 1 }
  cx = u16(cx - w.rd16(M) - 0x10)
  dx = u16(dx - w.rd16(M + 2))
  return { cf: 0, cx, dx, di, bp, bh, bl }
}

/** SkipL2SSRows (0x2D07, near): SI past CX rows of an L2SS plane stream (stops at FFh). */
export function SkipL2SSRows(D, si, cx) {
  for (;;) {
    let al = D[si]
    si = u16(si + 1)
    if (al === 0xff) return si
    let dl = al
    for (;;) {
      if (!(al & 0xf0)) break
      al >>= 4
      if (!(al & 8)) si = u16(si + al)
      al = dl
      if (!(al & 0x0f)) break
      if (!(al & 8)) si = u16(si + (al & 7))
      al = D[si]
      si = u16(si + 1)
      dl = al
    }
    cx = u16(cx - 1)
    if (cx === 0) return si
  }
}

/**
 * DrawSpriteShape (0x2A4F, far). In: CX/DX = x/y (map), DS:SI -> L2SS sprite header (width,
 * height, 4 plane-stream offsets). SpriteShapePlaneDrawFn := SpriteShapePlaneDraw_Normal, then
 * DrawSpriteShapeBody.
 */
export function DrawSpriteShape(w, { cx = 0, dx = 0, ds, si = 0 } = {}) {
  w.wr16(w.at.VGA + VS.SpriteShapePlaneDrawFn, PLANE_DRAW_NORMAL)
  drawSpriteShapeBody(w, cx, dx, ds, si)
}

/**
 * DrawSpriteShapeSilhouette (0x2A58, near; ends in the shared body's retf): SpriteShapeColour :=
 * AL, SpriteShapePlaneDrawFn := SpriteShapePlaneDraw_Alt (colour ADDED to each pixel byte).
 */
export function DrawSpriteShapeSilhouette(w, { cx = 0, dx = 0, ds, si = 0, al = 0 } = {}) {
  w.wr8(w.at.VGA + VS.SpriteShapeColour, al)
  w.wr16(w.at.VGA + VS.SpriteShapePlaneDrawFn, PLANE_DRAW_ALT)
  drawSpriteShapeBody(w, cx, dx, ds, si)
}

/**
 * DrawSpriteShapeBody (0x2A65). The 32h-byte stack frame (SpriteDrawFrame) is `F`, by byte
 * offset: dest3/2/1/0 0/2/4/6, mapMask3..0 8..0Eh, skip3..0 10h..16h, bytes3..0 18h..1Eh,
 * stream3..0 20h..26h, clipTop 28h, clipLeft 29h, rows 2Ah, cols 2Ch, y 2Eh, x 30h.
 */
function drawSpriteShapeBody(w, cx, dx, ds, si) {
  const A = w.at.VGA
  const D = segBytes(w, ds)
  const vga = w.vga
  const c = ClipSpriteToView(w, cx, dx, rd16(D, si), rd16(D, si + 2))
  if (c.cf) return
  const F = new Uint16Array(0x19)
  const set = (off, v) => { F[off >> 1] = v & 0xffff }
  const get = (off) => F[off >> 1]
  set(0x30, c.cx); set(0x2e, c.dx); set(0x2c, c.di); set(0x2a, c.bp); set(0x28, c.bl | (c.bh << 8))
  const planes = [rd16(D, si + 4), rd16(D, si + 6), rd16(D, si + 8), rd16(D, si + 10)]
  let bx = (c.bh & 3) * 8
  if (bx === 0) {
    set(0x26, planes[0]); set(0x24, planes[1]); set(0x22, planes[2]); set(0x20, planes[3])
  } else {
    let p = 0
    for (let k = 0; k < 4; k++) { p = u16(p + SPRITE_CLIP_SLOT_STRIDE[bx / 2 + k]); set(p, planes[k]) }
  }
  let cnt = get(0x2c) >>> 2
  const clipLeft = get(0x28) >> 8
  const BYTES = [0x1e, 0x1c, 0x1a, 0x18]
  const SKIP = [0x16, 0x14, 0x12, 0x10]
  if (clipLeft !== 0) {
    for (let k = 0; k < 4; k++) { cnt = u16(cnt + SPRITE_CLIP_WIDTH_ADJUST[bx / 2 + k]); set(BYTES[k], cnt) }
    let ax = clipLeft >> 2
    for (let k = 0; k < 4; k++) { ax = u16(ax + SPRITE_CLIP_SKIP_ADJUST[bx / 2 + k]); set(SKIP[k], ax) }
  } else {
    bx = (get(0x2c) & 3) * 8
    for (let k = 0; k < 4; k++) { cnt = u16(cnt + SPRITE_XPHASE_WIDTH_ADJUST[bx / 2 + k]); set(BYTES[k], cnt); set(SKIP[k], 0) }
  }
  const STREAM = [0x26, 0x24, 0x22, 0x20]
  const clipTop = get(0x28) & 0xff
  if (clipTop) for (const o of STREAM) set(o, SkipL2SSRows(D, get(o), clipTop))
  let di = u16(Math.imul(get(0x2e), 0x60))
  di = u16(di + (get(0x30) >>> 2) + w.rd16(A + VS.xPhase))
  di = u16(di + w.rd16(A + VS.drawPage)) // both branches of `test SCREEN+20h, 0C0h` load SCREEN+8
  const r = (get(0x30) & 3) * 2
  const MASK = [0x0e, 0x0c, 0x0a, 0x08]
  const DEST = [0x06, 0x04, 0x02, 0x00]
  for (let k = 0; k < 4; k++) {
    set(MASK[k], SPRITE_PLANE_MAPMASK[r + k * 2])
    di = u16(di + SPRITE_PLANE_MAPMASK[r + k * 2 + 1])
    set(DEST[k], di)
  }
  for (const v of GC_WRITE_MODE0) vga.out(0x3ce, v, 2)
  const colour = w.rd8(A + VS.SpriteShapeColour)
  const fn = w.rd16(A + VS.SpriteShapePlaneDrawFn)
  if (fn !== PLANE_DRAW_NORMAL && fn !== PLANE_DRAW_ALT) throw new NotTranscribed(`SpriteShapePlaneDrawFn ${fn.toString(16)}`)
  const put = fn === PLANE_DRAW_ALT ? (v) => (v + colour) & 0xff : (v) => v
  for (let k = 0; k < 4; k++) {
    vga.out(0x3c4, get(MASK[k]), 2)
    if (get(BYTES[k]) === 0) continue
    spritePlaneDraw(vga, D, put, get(STREAM[k]), get(DEST[k]), get(0x2a), get(BYTES[k]), get(SKIP[k]))
  }
  // dirty map (0x2C96)
  let cy = get(0x2e)
  let dr = cy >>> 3
  let ex = get(0x30)
  const bc = ex >>> 3
  cy = u16(cy + get(0x2a))
  if (cy & 7) cy = u16((cy & 0xfff8) + 8)
  cy = u16((cy >>> 3) - dr)
  ex = u16(ex + get(0x2c))
  if (ex & 7) ex = u16((ex & 0xfff8) + 8)
  ex = u16((ex >>> 3) - bc)
  dr = u16(w.rd16(u16(A + VS.DirtyMapRowOffsets + dr * 2)) + bc + w.rd16(A + VS.DirtyMapPtrs))
  for (let n = reps(cy); n > 0; n--) {
    for (let i = 0; i < ex; i++) w.wr8(dr + i, 1)
    dr = u16(dr + 0x30)
  }
}

/**
 * SpriteShapePlaneDraw_Normal (0x2E36) / SpriteShapePlaneDraw_Alt (0x3012), near: one plane of
 * an L2SS stream to VRAM. In: DS:SI stream, ES:DI VRAM, CX rows (CH cleared), DX visible bytes
 * per row, BX pixels to skip per row (left clip). Nibble grammar of DecodeL2SSPlaneCopy (bit 3
 * set: skip n&7, clear: n literal bytes; nibble 0 ends the row; FFh at a row start ends the
 * plane), row stride 60h. `put` is the store: the byte (Normal) or byte + SpriteShapeColour
 * (Alt); both routines share every branch (Alt's extra `jcxz`/`and cx,cx` guards only cover
 * counts that are never 0 on the paths that lack them).
 * Quirks: the pixels a skip/literal overshoots past the left clip are drawn (literal) or
 * skipped (skip) without being counted against DX, so a left-clipped row may run past the right
 * clip by up to 7 bytes; a row that ends on the right clip consumes the rest of its stream.
 * Written with the original's labels as states.
 */
function spritePlaneDraw(vga, D, put, si, di, cx, dx, bx) {
  let al = 0
  let dl = 0
  let bp = 0
  cx &= 0xff
  let save = null
  const lods = () => { const v = D[si]; si = u16(si + 1); return v }
  const movs = (n) => { for (let i = 0; i < n; i++) { vga.write(di, put(D[si])); si = u16(si + 1); di = u16(di + 1) } }
  let L
  if (bx === 0) { bp = dx; L = 0x2f6e } else { bp = dx; L = 0x2e44 }
  for (;;) {
    switch (L) {
      // ---- left-clipped rows
      case 0x2e44:
        al = lods()
        if (al === 0xff) return
        save = { di, bp, cx, bx }
        dl = al
        L = 0x2e52; break
      case 0x2e52: // high nibble while skipping BX
        if (!(al & 0xf0)) { L = 0x2ecc; break }
        al >>= 4
        if (al & 8) {
          al &= 7
          bx = u16(bx - al)
          if (bx === 0) { L = 0x2f0f; break }
          if (!(bx & 0x8000)) { L = 0x2e8f; break }
          bx = u16(-bx); di = u16(di + bx); L = 0x2f0f; break
        }
        cx = (cx & 0xff00) | al
        bx = u16(bx - al)
        if (bx !== 0 && !(bx & 0x8000)) { si = u16(si + al); L = 0x2e8f; break }
        bx = u16(bx + al); si = u16(si + bx); bx = u16(-(bx - al)); cx = bx; movs(cx); cx = 0
        L = 0x2f0f; break
      case 0x2e8f: // low nibble while skipping
        al = dl
        if (!(al & 0x0f)) { L = 0x2ecc; break }
        if (al & 8) {
          al &= 7
          bx = u16(bx - al)
          if (bx === 0) { L = 0x2f3f; break }
          if (!(bx & 0x8000)) { L = 0x2ec7; break }
          bx = u16(-bx); di = u16(di + bx); L = 0x2f3f; break
        }
        al &= 7
        cx = (cx & 0xff00) | al
        bx = u16(bx - al)
        if (bx !== 0 && !(bx & 0x8000)) { si = u16(si + al); L = 0x2ec7; break }
        bx = u16(bx + al); si = u16(si + bx); bx = u16(-(bx - al)); cx = bx; movs(cx); cx = 0
        L = 0x2f3f; break
      case 0x2ec7:
        al = lods(); dl = al; L = 0x2e52; break
      case 0x2ecc: // end of a clipped row
        ({ bx, cx, bp, di } = save)
        di = u16(di + 0x60)
        cx = u16(cx - 1)
        if (cx === 0) return
        L = 0x2e44; break
      case 0x2edb: // high nibble, drawing (BP bytes left)
        if (!(al & 0xf0)) { L = 0x2ecc; break }
        al >>= 4
        if (al & 8) {
          al &= 7
          bp = u16(bp - al)
          if (bp === 0 || (bp & 0x8000)) { L = 0x2f56; break }
          di = u16(di + al); L = 0x2f0f; break
        }
        cx = (cx & 0xff00) | al
        bp = u16(bp - al)
        if (bp !== 0 && !(bp & 0x8000)) { movs(cx); cx = 0; L = 0x2f0f; break }
        { const t = bp; bp = u16(bp + al); cx = bp; movs(cx); cx = 0; si = u16(si - t) }
        L = 0x2f56; break
      case 0x2f0f: // low nibble, drawing
        al = dl
        if (!(al & 0x0f)) { L = 0x2ecc; break }
        if (al & 8) {
          al &= 7
          bp = u16(bp - al)
          if (bp === 0 || (bp & 0x8000)) { L = 0x2f67; break }
          di = u16(di + al); L = 0x2f3f; break
        }
        al &= 7
        cx = (cx & 0xff00) | al
        bp = u16(bp - al)
        if (bp !== 0 && !(bp & 0x8000)) { movs(cx); cx = 0; L = 0x2f3f; break }
        { const t = bp; bp = u16(bp + al); cx = bp; movs(cx); cx = 0; si = u16(si - t) }
        L = 0x2f67; break
      case 0x2f3f:
        al = lods(); dl = al; L = 0x2edb; break
      case 0x2f44: // right-clipped: consume the rest of the row
        if (!(al & 0xf0)) { L = 0x2ecc; break }
        al >>= 4
        if (!(al & 8)) si = u16(si + al)
        L = 0x2f56; break
      case 0x2f56:
        al = dl
        if (!(al & 0x0f)) { L = 0x2ecc; break }
        if (!(al & 8)) si = u16(si + (al & 7))
        L = 0x2f67; break
      case 0x2f67:
        al = lods(); dl = al; L = 0x2f44; break
      // ---- unclipped-left rows (fast path)
      case 0x2f6e:
        bx = di
        al = lods()
        if (al === 0xff) return
        save = { bp, cx }
        dl = al
        L = 0x2f79; break
      case 0x2f79:
        if (!(al & 0xf0)) { L = 0x2fe2; break }
        al >>= 4
        if (al & 8) {
          al &= 7
          bp = u16(bp - al)
          if (bp === 0 || (bp & 0x8000)) { L = 0x2fff; break }
          di = u16(di + al); L = 0x2fad; break
        }
        cx = (cx & 0xff00) | al
        bp = u16(bp - al)
        if (bp !== 0 && !(bp & 0x8000)) { movs(cx); cx = 0; L = 0x2fad; break }
        { const t = bp; bp = u16(bp + al); cx = bp; movs(cx); cx = 0; si = u16(si - t) }
        L = 0x2fff; break
      case 0x2fad:
        al = dl
        if (!(al & 0x0f)) { L = 0x2fe2; break }
        if (al & 8) {
          al &= 7
          bp = u16(bp - al)
          if (bp === 0 || (bp & 0x8000)) { L = 0x300d; break }
          di = u16(di + al); L = 0x2fdd; break
        }
        al &= 7
        cx = (cx & 0xff00) | al
        bp = u16(bp - al)
        if (bp !== 0 && !(bp & 0x8000)) { movs(cx); cx = 0; L = 0x2fdd; break }
        { const t = bp; bp = u16(bp + al); cx = bp; movs(cx); cx = 0; si = u16(si - t) }
        L = 0x300d; break
      case 0x2fdd:
        al = lods(); dl = al; L = 0x2f79; break
      case 0x2fe2:
        ({ cx, bp } = save)
        di = u16(bx + 0x60)
        cx = u16(cx - 1)
        if (cx === 0) return
        L = 0x2f6e; break
      case 0x2fed:
        if (!(al & 0xf0)) { L = 0x2fe2; break }
        al >>= 4
        if (!(al & 8)) si = u16(si + al)
        L = 0x2fff; break
      case 0x2fff:
        al = dl
        if (!(al & 0x0f)) { L = 0x2fe2; break }
        if (!(al & 8)) si = u16(si + (al & 7))
        L = 0x300d; break
      case 0x300d:
        al = lods(); dl = al; L = 0x2fed; break
      default:
        throw new Error(`spritePlaneDraw: bad state ${L.toString(16)}`)
    }
  }
}

export { SHARED }
