/**
 * VGA.RKO shared-chunk offsets (relative to the chunk, `world.at.VGA`) used by the terrain-edit
 * routines - labels of asm/VGA.shared.asm, where each one is documented - and the MapVars /
 * ScreenVars fields (docs/asm/structs.vga.json).
 */
export const V = Object.freeze({
  MaskSeg: 0x000,
  InternSeg: 0x002,
  BlockDrawFlags: 0x004, // DrawBackBlock map-write mode: 0 = write the tile, bit 1 = both layers, bit 0 only = display only
  wBlockAlloc: 0x006, // next free unique block (tile)
  wMaxUniqueBlock: 0x008, // tiles below this are shared style tiles (copy-on-write)
  BackBlockScratchObj: 0x00a, // BlockDrawRec (x, y, tile) passed to DrawBackBlock
  BOBBackPlaneBuffers: 0x010, // burn/dig scratch planes (0xC00 bytes before BOBBackCellList)
  BOBBackCellList: 0xc10, // 4-byte (burn) / 6-byte (dig) per-cell records
  SpriteShapeSeg: 0xefe,
  MAP: 0x2dd0,
  SCREEN: 0x2dec,
  TileColumnMap: 0x2e16, // byte per 8-px map column: 1-based screen column, 0 = off screen
  TileRowMap: 0x3016, // byte per 8-px map row: 1-based screen row
  DirtyMapPtrs: 0x381a, // 2 words: DirtyMapA / DirtyMapB (swapped by WaitBlank)
  DirtyMapA: 0x38ae,
  DirtyMapB: 0x3e1e,
  PageRowAddrTableA: 0x43c8, // entry 0 (a plain 0), entries 1..26 follow
  PageRowAddrTableB: 0x43fe,
})

/** MapVars field offsets (MAP export). */
export const MAPF = Object.freeze({
  scrollX: 0x00, scrollY: 0x02, pixWidth: 0x04, pixHeight: 0x06, rowBytes: 0x08, mapOff: 0x0a,
  mapSeg: 0x0c, tileSeg: 0x0e, rowTable: 0x10, colTable: 0x12,
  scrollMinX: 0x14, scrollMinY: 0x16, scrollMaxX: 0x18, scrollMaxY: 0x1a,
})

/** ScreenVars field offsets (SCREEN export). */
export const SCRF = Object.freeze({
  rowOffset: 0x00, xByte: 0x02, showPage: 0x06, drawPage: 0x08, backPage: 0x0a, pageRowSel: 0x0c,
  lineBytes: 0x0e, spare10: 0x10, spare12: 0x12, pageBase0: 0x14, pageBase1: 0x16, pageBase2: 0x18,
  xPhase: 0x1c, xPhaseOther: 0x1e, modeFlags: 0x20,
})

/** Map cell words are stored big-endian; the routines `xchg ah, al` around every access. */
export const swap = (v) => ((v & 0xff) << 8) | ((v >> 8) & 0xff)

/**
 * PlaneSlotStrideTable (VGA code 0xE94) and PlaneSlotDestAdjustTable (0xEB4): row x&3 says which
 * frame slot (bp + cumulative stride) receives each successive scratch-plane pointer and its byte
 * adjustment, so sprite plane p lands in pixel column phase (x+p)&3. Asserted equal to the code
 * bytes by tools/test/game/vga/back.test.js.
 */
export const PLANE_SLOT_STRIDE = Object.freeze([6, -2, -2, -2, 0, 6, -2, -2, 2, -2, 6, -2, 4, -2, -2, 6])
export const PLANE_SLOT_ADJUST = Object.freeze([0, 0, 0, 0, 1, -1, 0, 0, 1, 0, -1, 0, 1, 0, 0, -1])
