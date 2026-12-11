/**
 * The VGA.RKO routines the level setup calls, as far as they change memory other than video
 * RAM (asm/VGA.asm): InitVGA (shared state + the memory blocks' segments), SetMode's palette
 * part (SetLevelColours), DrawPlaneMask (PMASK, the collision bitmap), and the small state
 * resets (DrawTheBack's redraw flag, CursorOFF/ON, ResetBOBLst, WaitBlank). Port I/O and VRAM
 * writes are left out; ReplaceBack, in the state the setup calls it (SCREEN+20h bits 300h set
 * by DrawTheBack), only copies VRAM and has no other effect.
 */
import { VGAV } from './layout.js'
import { getMemPointer } from './machine.js'

const u16 = (v) => v & 0xffff
const sar = (v, n) => u16(((v << 16) >> 16) >> n)
const loopCount = (cx) => (cx & 0xffff) || 0x10000

/** InitVGA 0x3286 */
export function InitVGA(m) {
  const V = m.V
  m.fill(m.S, V(VGAV.SCREEN), 0x42a, 0)
  m.ws16(V(VGAV.CrtcPort), 0x3d4)
  m.ws16(V(VGAV.StatusPort), 0x3da)
  m.ws16(V(0x2e00), 0x5d60)
  m.ws16(V(0x2e02), 0x0f60)
  m.ws16(V(0x2e04), 0xab60)
  let si = 0x5d60
  let di = 0x0f60
  let bp = 0xab60
  let cx = m.s16(V(0x2dd2))
  let bx = m.s16(V(0x2dd0)) & 0xfff0
  m.ws16(V(0x2dd0), bx)
  bx = sar(bx, 2)
  m.ws16(V(0x2dee), bx)
  cx &= 7
  m.ws16(V(0x2dec), 0x60 * cx)
  si = u16(si + bx); di = u16(di + bx); bp = u16(bp + bx)
  m.ws16(V(0x2df2), si)
  m.ws16(V(0x2df4), di)
  m.ws16(V(0x2df6), bp)
  m.ws16(V(0x2dfa), 0x60)
  m.ws16(V(0x2dfc), 0xd0)
  m.ws16(V(0x2df8), 0xd0)
  m.ws16(V(0x2dfe), 0xf960)
  m.ws16(V(VGAV.DirtyMapPtrs), V(VGAV.DirtyMapA))
  m.ws16(V(VGAV.DirtyMapPtrs + 2), V(VGAV.DirtyMapB))
  m.ws16(V(0x2e10), 0x1ef3)
  m.ws16(V(0x2e0e), 0x1ef3)
  m.ws16(V(0x2e12), 0x1f5c)
  m.ws16(V(VGAV.CursorFlag), 0)
  m.ws16(V(VGAV.CursorSaveArea), 0x54)
  m.ws16(V(VGAV.CursorX), 0xb0)
  m.ws16(V(VGAV.CursorY), 0x60)
  m.ws16(V(VGAV.CursorCounter), 2)
  const MEM = m.at.MEM
  let p = getMemPointer(m, m.s16(MEM + 0x0e), 0)
  m.ws16(V(VGAV.CursorShapes), p.di)
  m.ws16(V(VGAV.CursorShapes + 2), p.es)
  let ax = 0
  let o = V(VGAV.PanelRowTable)
  for (let n = 0; n < 0x28; n++, o += 2) { m.ws16(o, ax); ax = u16(ax + 0x60) }
  for (let n = 0; n < 8; n++, o += 2) m.ws16(o, ax)
  p = getMemPointer(m, m.s16(MEM), m.s16(m.at.SpriteAlloc))
  m.ws16(V(0x2dde), p.es)
  p = getMemPointer(m, m.s16(MEM + 8), 0)
  m.ws16(V(0x2dda), p.di)
  m.ws16(V(0x2ddc), p.es)
  m.ws16(V(VGAV.BlockDataSegVar), m.S)
  p = getMemPointer(m, m.s16(MEM), 0)
  m.ws16(V(VGAV.SpriteShapeSegVar), p.es)
  p = getMemPointer(m, m.s16(MEM + 0x14), 0)
  m.ws16(V(0), p.es) // MaskSeg
  p = getMemPointer(m, m.s16(MEM + 0x16), 0)
  m.ws16(V(2), p.es) // InternSeg
  p = getMemPointer(m, m.s16(MEM + 4), 0)
  for (let n = 0, s = m.at.Lemmings; n < 0x64; n++, s += 0x42) {
    m.ws16(s + 0x18, p.es) // Lemming.anim+2
    m.ws16(s + 0x16, p.di) // Lemming.anim
  }
}

/** SetLevelColours 0x3433 (the DAC upload via SetVGACols left out) */
export function SetLevelColours(m) {
  const V = m.V
  m.fill(m.S, V(0x3517), 0x300, 0)
  m.copy(m.S, V(0x33d3), m.S, V(0x3217), 0x30)
  const ax = m.s16(V(0x33d6))
  const cx = m.s16(V(0x33d8))
  const dx = m.s16(V(0x33da))
  m.ws8(V(0x33d6), cx >> 8)
  m.ws16(V(0x33d7), dx)
  m.ws16(V(0x33d9), ax)
  m.ws8(V(0x33db), cx & 0xff)
  m.ws8(V(0x3216), 8) // fFade
  if (m.s16(m.at.MonoFlag)) {
    for (let n = 0, si = V(0x3217); n < 0x100; n++, si += 3) {
      let bx = u16(m.s8(si) * 0x4c)
      bx = u16(bx + m.s8(si + 1) * 0x97)
      bx = u16(bx + m.s8(si + 2) * 0x1c)
      const g = (bx >> 8) & 0x3f
      m.ws8(si, g); m.ws8(si + 1, g); m.ws8(si + 2, g)
    }
  }
}

/** SetMode 0x3569: DefaultHighPaletteRGB -> LevelPalette colours 128..147, SetLevelColours (CRTC writes left out) */
export function SetMode(m) {
  m.copy(m.S, m.V(0x3397), m.codeSeg.VGA, 0x3593, 0x3c)
  SetLevelColours(m)
}

/** DrawTheBack 0x1F5: the tiles go to VRAM (left out); SCREEN+20h |= 300h */
export function DrawTheBack(m) {
  m.ws16(m.V(0x2e0c), m.s16(m.V(0x2e0c)) | 0x300)
}

/** CursorOFF 0x1AB7 (the restore-under-cursor VRAM copy left out) / CursorON 0x1AC1 */
export function CursorOFF(m) { m.ws16(m.V(VGAV.CursorCounter), 0xfffe) }
export function CursorON(m) { m.ws16(m.V(VGAV.CursorCounter), 1) }

/** ResetBOBLst 0x1EDB */
export function ResetBOBLst(m) {
  m.ws16(m.V(VGAV.BOBListPtr), m.V(VGAV.BOBList))
  m.fill(m.S, m.V(VGAV.BOBList), 0x500, 0)
}

/** WaitBlank 0x36AC: three swaps, no waiting */
export function WaitBlank(m) {
  const sw = (a, b) => { const t = m.s16(a); m.ws16(a, m.s16(b)); m.ws16(b, t) }
  sw(m.V(VGAV.DirtyMapPtrs), m.V(VGAV.DirtyMapPtrs + 2))
  sw(m.V(0x2e08), m.V(0x2e0a))
  sw(m.at.SCREEN1 + 0x1c, m.at.SCREEN1 + 0x1e)
}

/** TileRowToMaskBits 0x160: one 16-pixel planar tile row -> mask word */
function TileRowToMaskBits(m, ds, si, es, di) {
  let bl = 0
  let bh = 0
  let dh = 0x80
  let dl = 0x08
  for (let p = 0; p < 4; p++, si = u16(si + 0x20)) {
    if (m.r8(ds, si)) bl |= dh
    if (m.r8(ds, si + 1)) bl |= dl
    if (m.r8(ds, si + 2)) bh |= dh
    if (m.r8(ds, si + 3)) bh |= dl
    dh >>= 1
    dl >>= 1
  }
  m.w8(es, di, bl)
  m.w8(es, di + 1, bh)
}

/** DrawPlaneMask 0x79: build PMASK from the map (background-flagged cells stay clear) */
export function DrawPlaneMask(m) {
  const MAP = m.at.MAP
  const PMASK = m.at.PMASK
  let { es, di } = getMemPointer(m, m.s16(m.at.MEM + 0x0c), 0)
  m.ws16(PMASK + 4, di)
  m.ws16(PMASK + 6, es)
  m.fill(es, di, 0x3d80 * 2, 0)
  const stride = m.s16(MAP + 4) >>> 3
  m.ws16(PMASK, stride)
  const bx = stride
  const bp = u16(stride * 8)
  const cells = stride >>> 1
  di = u16(di + u16(u16(m.s16(MAP + 0x16) + 0x10) * bx))
  m.ws16(PMASK + 2, m.s16(MAP + 6))
  const rows = u16(m.s16(MAP + 0x1a) + 0xa0 - m.s16(MAP + 0x16)) >>> 3
  let si = m.s16(u16(m.s16(MAP + 0x10) + (((u16(m.s16(MAP + 0x16) + 0x10)) >>> 2) & 0xfffe)))
  const ds = m.s16(MAP + 0x0c)
  const tileBase = m.s16(MAP + 0x0e)
  for (let r = loopCount(rows); r; r--) {
    const rowDi = di
    for (let c = loopCount(cells); c; c--) {
      if (m.r16(ds, si) & 0x40) {
        for (let k = 0, d = di; k < 8; k++, d = u16(d + bx)) m.w16(es, d, 0)
      } else {
        const tile = ((m.r8(ds, si + 2) << 8) | m.r8(ds, si + 3)) & 0x3ff
        const tseg = u16((tile << 3) + tileBase)
        for (let k = 0, d = di; k < 8; k++, d = u16(d + bx)) TileRowToMaskBits(m, tseg, k * 4, es, d)
      }
      si = u16(si + 4)
      di = u16(di + 2)
    }
    di = u16(rowDi + bp)
  }
}
