/**
 * Segment addressing for the VGA.RKO drawing routines (bobs.js, points.js, cursor.js, panel.js,
 * text.js). They read through DS/ES set to several segments: the shared segment (SS, and DS
 * almost everywhere), PROCESS's code segment (DrawLemmSprites calls DrawPointList and
 * DrawExpPoints with DS = CS of PROCESS: their tables are PROCESS code bytes), and far data
 * segments (sprite banks, VLEMMS animations, the panel graphics, the cursor shapes, the font).
 *
 * `seg` values: SHARED (1000h, BIND.SHARED_SEG - the value both the emulator binder and the
 * JS layout use), CODE (PROCESS's code segment, `world.code`), or any other segment value,
 * resolved like mem.js: `world.far[seg]`, then PMASK's segment. VRAM (A000h) goes through
 * `world.vga` (hw.js), never through these.
 */
import { BIND, NotTranscribed } from '../lemmings/world.js'

export const SHARED = BIND.SHARED_SEG
export const CODE = 'code'

/** the 64 KB array behind a segment (offsets wrap at 16 bits) */
export function segBytes(w, seg) {
  if (seg === SHARED) return w.shared
  if (seg === CODE) return w.code
  seg &= 0xffff
  const f = w.far[seg]
  if (f) return f
  if (seg === w.rd16(w.at.PMASK + 6)) return w.pmask
  throw new NotTranscribed(`segment ${seg.toString(16)} is not supplied to the world`)
}

/** byte/word readers over one segment's array */
export const rd8 = (a, off) => a[off & 0xffff]
export const rd16 = (a, off) => a[off & 0xffff] | (a[(off + 1) & 0xffff] << 8)
export const wr8 = (a, off, v) => { a[off & 0xffff] = v & 0xff }
export const wr16 = (a, off, v) => { a[off & 0xffff] = v & 0xff; a[(off + 1) & 0xffff] = (v >> 8) & 0xff }

/** VGA.RKO shared-chunk offsets these routines use (relative to `world.at.VGA`; asm/VGA.shared.asm) */
export const VS = Object.freeze({
  MaskSeg: 0x000,
  InternSeg: 0x002,
  CURSOR: 0xcc6, // CursorVars: x, y, mapX, mapY, shape (far), plane0..3, saveRowPtr (0xCDA)
  CursorSaveRowAddrs: 0xcdc, // 16 words
  CursorColumn: 0xcfc, // CursorState+0: column byte
  CursorSaveArea: 0xcfe, // CursorState+2: VRAM offset of the save buffer
  CursorCounter: 0xd00, // CursorState+4: visibility counter
  CursorMapMask: 0xd02, // CursorState+6
  CursorFanShape: 0xd04, // CursorState+8
  SavedVGARegs: 0xd06, // 9 GC registers + Map Mask
  ScreenYTable: 0xd10,
  SpriteShapeColour: 0xefa,
  SpriteShapePlaneDrawFn: 0xefc,
  SpriteShapeSeg: 0xefe,
  BOBListPtr: 0xf00,
  BOBList: 0xf02, // 128 x BOBEntry (10 bytes)
  BOBListEnd: 0x1402, // = Lemmings
  MAP: 0x2dd0,
  SCREEN: 0x2dec,
  drawPage: 0x2df4, // SCREEN+8
  xPhase: 0x2e08, // SCREEN+1Ch
  modeFlags: 0x2e0c, // SCREEN+20h
  TileColumnMap: 0x2e16,
  TileRowMap: 0x3016,
  PanelBusyFlag: 0x3818,
  DirtyMapPtrs: 0x381a,
  DirtyMapRowOffsets: 0x438e,
  ScrollAdjust: 0x43c2,
  BlockRowOffsets: 0x44d4,
})

/** 16-bit helpers */
export const u16 = (v) => v & 0xffff
export const s16 = (v) => (v << 16) >> 16
export const u8 = (v) => v & 0xff
/** `loop`/`rep` iteration count of CX (0 = 65536) */
export const reps = (cx) => (cx & 0xffff) || 0x10000
