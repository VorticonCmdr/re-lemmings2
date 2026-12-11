/**
 * VGA.RKO palette and mode routines: SetVGACols / GetVGACols (DAC upload/download),
 * SetLevelColours, FadePalette, CycleOutline, SetMode, GALSetMode, AnimSetMode,
 * SetCRTCLineCompare. Faithful transcriptions of asm/VGA.asm on the original memory layout;
 * ports and VRAM go through `world.vga` (hw.js: the DAC is `vga.dac`, the CRTC `vga.crtc`).
 */
import { u16 } from '../lemmings/world.js'
import { ClearVRAM } from './background.js'

/** VGA shared-chunk offsets (asm/VGA.shared.asm) */
export const VP = Object.freeze({
  CrtcPort: 0x2dcc, // BIOS+2
  fFade: 0x3216,
  LevelPalette: 0x3217,
  LevelPaletteHigh: 0x3397, // colour 128
  LevelPaletteCopy: 0x33d3, // colour 148
  OutlineLevel: 0x33ca, // colour 145
  FadeWorkPalette: 0x3517,
  OutlineWork: 0x36ca,
  pageBase0: 0x2e00, pageBase1: 0x2e02, pageBase2: 0x2e04,
  showPage: 0x2df2, drawPage: 0x2df4, backPage: 0x2df6,
})

/** DefaultHighPaletteRGB (VGA code 0x3593): 20 RGB triples copied to LevelPalette colours 128..147 */
export const DEFAULT_HIGH_PALETTE = Object.freeze([
  0x00, 0x00, 0x00, 0x38, 0x30, 0x00, 0x10, 0x08, 0x2c, 0x18, 0x0c, 0x34, 0x34, 0x04, 0x04, 0x3c,
  0x18, 0x04, 0x00, 0x20, 0x00, 0x00, 0x2c, 0x00, 0x30, 0x30, 0x34, 0x24, 0x18, 0x20, 0x20, 0x14,
  0x1c, 0x1c, 0x10, 0x18, 0x18, 0x0c, 0x14, 0x14, 0x08, 0x10, 0x10, 0x04, 0x0c, 0x0c, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x3f, 0x3f, 0x00, 0x3f, 0x00, 0x00, 0x3f, 0x00, 0x00,
])

/**
 * SetVGACols (0x3753, far). In: SI -> RGB triples (shared), CX: CH = first colour, CL = count
 * (0 = 256). Port 3C8h := CH, then 3 bytes per colour to 3C9h. Returns SI after the data.
 */
export function SetVGACols(w, { si, cx }) {
  const vga = w.vga
  vga.out(0x3c8, (cx >> 8) & 0xff, 1)
  for (let n = (cx & 0xff) || 0x100; n; n--) {
    for (let k = 0; k < 3; k++) { vga.out(0x3c9, w.rd8(si), 1); si = u16(si + 1) }
  }
  return { si }
}

/**
 * GetVGACols (0x3771, far, unreferenced): DAC Read Index 3C7h := CH, then CL colours (0 = 256)
 * x 3 bytes read from 3C9h to ES:DI (shared). Returns DI.
 */
export function GetVGACols(w, { di, cx }) {
  const vga = w.vga
  vga.out(0x3c7, (cx >> 8) & 0xff, 1)
  for (let n = (cx & 0xff) || 0x100; n; n--) {
    for (let k = 0; k < 3; k++) { w.wr8(di, vga.in(0x3c9, 1)); di = u16(di + 1) }
  }
  return { di }
}

/**
 * SetLevelColours (0x3433, far): FadeWorkPalette := 0 (300h bytes); LevelPalette colours 0..15
 * copied to colours 148..163 with the copy's colours 149 and 150 swapped (byte-exact: the six
 * bytes at 33D6h..33DBh rotate as the original's word moves do); fFade := 8; MonoFlag != 0 ->
 * every LevelPalette colour becomes (R*4Ch + G*97h + B*1Ch) >> 8 & 3Fh; SetVGACols(all 256 of
 * the black FadeWorkPalette).
 */
export function SetLevelColours(w) {
  const A = w.at.VGA
  for (let i = 0; i < 0x300; i++) w.wr8(A + VP.FadeWorkPalette + i, 0)
  for (let i = 0; i < 0x30; i++) w.wr8(A + VP.LevelPaletteCopy + i, w.rd8(A + VP.LevelPalette + i))
  const ax = w.rd16(A + 0x33d6)
  const cx = w.rd16(A + 0x33d8)
  const dx = w.rd16(A + 0x33da)
  w.wr8(A + 0x33d6, cx >> 8)
  w.wr16(A + 0x33d7, dx)
  w.wr16(A + 0x33d9, ax)
  w.wr8(A + 0x33db, cx & 0xff)
  w.wr8(A + VP.fFade, 8)
  if (w.rd16(w.at.MonoFlag)) {
    for (let n = 0, si = A + VP.LevelPalette; n < 0x100; n++, si += 3) {
      let bx = u16(w.rd8(si) * 0x4c)
      bx = u16(bx + w.rd8(si + 1) * 0x97)
      bx = u16(bx + w.rd8(si + 2) * 0x1c)
      const g = (bx >> 8) & 0x3f
      w.wr8(si, g); w.wr8(si + 1, g); w.wr8(si + 2, g)
    }
  }
  SetVGACols(w, { si: A + VP.FadeWorkPalette, cx: 0 })
}

const s8 = (v) => ((v & 0xff) << 24) >> 24

/**
 * FadePalette (0x34BB, far): one step. fFade bit 0: every FadeWorkPalette byte != 3Fh += 4,
 * capped at 3Fh (8-bit add: bytes >= FCh wrap to 0..3); bit 3 (else): each byte moves towards
 * LevelPalette by at most 4 (the difference compared as a signed byte); bit 2 (else): every
 * nonzero byte -= 4, a result with bit 7 set becomes 0. The bit is cleared when no byte changed;
 * then SetVGACols uploads all 256 colours. No bit: nothing.
 */
export function FadePalette(w) {
  const A = w.at.VGA
  const f = w.rd8(A + VP.fFade)
  const work = A + VP.FadeWorkPalette
  let changed = 0
  if (f & 1) {
    for (let i = 0; i < 0x300; i++) {
      let al = w.rd8(work + i)
      if (al === 0x3f) continue
      al = (al + 4) & 0xff
      if (al >= 0x3f) al = 0x3f
      w.wr8(work + i, al)
      changed++
    }
    if (!changed) w.wr8(A + VP.fFade, w.rd8(A + VP.fFade) & 0xfe)
  } else if (f & 8) {
    for (let i = 0; i < 0x300; i++) {
      const al = w.rd8(A + VP.LevelPalette + i)
      const d = w.rd8(work + i)
      if (al === d) continue
      const diff = s8(al - d)
      let ah
      if (al > d) ah = diff > 4 ? 4 : diff
      else ah = diff < -4 ? -4 : diff
      w.wr8(work + i, (d + ah) & 0xff)
      changed++
    }
    if (!changed) w.wr8(A + VP.fFade, w.rd8(A + VP.fFade) & 0xf7)
  } else if (f & 4) {
    for (let i = 0; i < 0x300; i++) {
      let al = w.rd8(work + i)
      if (al === 0) continue
      al = (al - 4) & 0xff
      if (al & 0x80) al = 0
      w.wr8(work + i, al)
      changed++
    }
    if (!changed) w.wr8(A + VP.fFade, w.rd8(A + VP.fFade) & 0xfb)
  } else return
  SetVGACols(w, { si: work, cx: 0 })
}

/** rotate three RGB triples at `si` by one colour, in the original's word/byte move order */
function rotate3(w, si) {
  const bx = w.rd16(si)
  const cl = w.rd8(si + 2)
  w.wr16(si, w.rd16(si + 3))
  w.wr16(si + 2, w.rd16(si + 5))
  w.wr16(si + 4, w.rd16(si + 7))
  w.wr16(si + 6, bx)
  w.wr8(si + 8, cl)
}

/**
 * CycleOutline (0x36F6, far): colours 145..147 rotated by one in LevelPalette and in
 * FadeWorkPalette, then FadeWorkPalette's three uploaded (3C8h := 91h).
 */
export function CycleOutline(w) {
  const A = w.at.VGA
  rotate3(w, A + VP.OutlineLevel)
  rotate3(w, A + VP.OutlineWork)
  SetVGACols(w, { si: A + VP.OutlineWork, cx: 0x9103 })
}

/**
 * SetCRTCLineCompare (0x3671, near). In: AX = line. CRTC (port BIOS+2) 18h := AL; Overflow (7)
 * bit 4 := AX bit 8; Maximum Scan Line (9) bit 6 := AX bit 9 (read-modify-write through 3D5h).
 */
export function SetCRTCLineCompare(w, ax) {
  const vga = w.vga
  const dx = w.rd16(w.at.VGA + VP.CrtcPort)
  const bl = (ax >> 8) & 1 ? 0x10 : 0
  const bh = (ax >> 8) & 2 ? 0x40 : 0
  vga.out(dx, ((ax & 0xff) << 8) | 0x18, 2)
  vga.out(dx, 7, 1)
  let al = vga.in(u16(dx + 1), 1) & 0xff
  vga.out(dx, (((al & 0xef) | bl) << 8) | 7, 2)
  vga.out(dx, 9, 1)
  al = vga.in(u16(dx + 1), 1) & 0xff
  vga.out(dx, (((al & 0xbf) | bh) << 8) | 9, 2)
}

/**
 * SetMode (0x3569, far): DefaultHighPaletteRGB -> LevelPalette colours 128..147,
 * SetLevelColours, CRTC Offset (13h) := 30h (60h bytes per row), SetCRTCLineCompare(13Fh).
 * Returns AX = 0.
 */
export function SetMode(w) {
  const A = w.at.VGA
  DEFAULT_HIGH_PALETTE.forEach((b, i) => w.wr8(A + VP.LevelPaletteHigh + i, b))
  SetLevelColours(w)
  w.vga.out(0x3d4, 0x3013, 2)
  SetCRTCLineCompare(w, 0x13f)
  return { ax: 0 }
}

/** the unchaining sequence shared by GALSetMode and AnimSetMode (read-modify-write) */
function unchain(w) {
  const vga = w.vga
  vga.out(0x3c4, 4, 1)
  vga.out(0x3c5, vga.in(0x3c5, 1) & 0xf7, 1)
  vga.out(0x3d4, 0x14, 1)
  vga.out(0x3d5, vga.in(0x3d5, 1) & 0xbf, 1)
  vga.out(0x3d4, 0x17, 1)
  vga.out(0x3d5, vga.in(0x3d5, 1) | 0x40, 1)
  vga.out(0x3d4, 0x2813, 2)
}

/**
 * GALSetMode (0x35CF, far): SetLevelColours; Sequencer Memory Mode bit 3 cleared, CRTC 14h bit 6
 * cleared, CRTC 17h bit 6 set, Offset := 28h; SetCRTCLineCompare(190h); MAP1+0/+2 := 0; page
 * bases 0, 0, AB60h and show/draw/back pages 0, 0, AB60h.
 */
export function GALSetMode(w) {
  const A = w.at.VGA
  SetLevelColours(w)
  unchain(w)
  SetCRTCLineCompare(w, 0x190)
  w.wr16(w.at.MAP1, 0)
  w.wr16(w.at.MAP1 + 2, 0)
  w.wr16(A + VP.pageBase0, 0); w.wr16(A + VP.pageBase1, 0); w.wr16(A + VP.pageBase2, 0xab60)
  w.wr16(A + VP.showPage, 0); w.wr16(A + VP.drawPage, 0); w.wr16(A + VP.backPage, 0xab60)
}

/**
 * AnimSetMode (0x3630, near; DO_THE_ANIM's video setup): ClearVRAM, the GALSetMode unchaining
 * with Offset 28h (no line compare), SetLevelColours, MAP1+0/+2 := 0, SetScroll(0) (passed in
 * as `setScroll`, scroll.js).
 */
export function AnimSetMode(w, setScroll) {
  ClearVRAM(w)
  unchain(w)
  SetLevelColours(w)
  w.wr16(w.at.MAP1, 0)
  w.wr16(w.at.MAP1 + 2, 0)
  setScroll(w, 0)
}
