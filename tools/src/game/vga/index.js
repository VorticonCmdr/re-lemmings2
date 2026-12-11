/**
 * VGA.RKO routines the lemming code calls (CALLF from PROCESS), transcribed in this directory
 * (see back.js / draw.js), registered by name for `w.call(name, regs)`.
 *
 * The world they run on needs, besides the lemming world's shared segment, PMASK and map
 * segment: `world.vga` (hw.js createVgaHw: VRAM planes + port log), the sprite banks as
 * `world.far[MaskSeg / InternSeg / SpriteShapeSeg]` (sprites.js buildSpriteBank) and the tile
 * graphics as a `world.linear` region at MAP.tileSeg (mem.js).
 */
import { PutPixelInBack, PutBOBInBack, TakeBOBFromBack } from './back.js'
import { AddBOB } from './bobs.js'
import { DrawPointList, DrawExpPoints } from './points.js'
import { MakeCursorFan, MakeCursorBox, MakeCursorCross } from './cursor.js'
import { SHARED, CODE } from './segs.js'

export { PutPixelInBack, PutBOBInBack, TakeBOBFromBack, BurnSpriteIntoBack, DigSpriteFromBack, VgaHang, VgaAbandon } from './back.js'
export { DrawBackBlock, PrepareForDraw, SetAttrRegister } from './draw.js'
export { createVgaHw } from './hw.js'
export { buildSpriteBank, listSpriteFrames } from './sprites.js'
export { V, MAPF, SCRF } from './layout.js'
// sprite / cursor / panel / text drawing (bobs.js, points.js, cursor.js, panel.js, text.js)
export { ResetBOBLst, AddBOB, DrawBOBs, AnimateSpriteObject, AnimateSpriteObjectDn, DrawLemmings, DrawSpriteShape, DrawSpriteShapeSilhouette } from './bobs.js'
export { DrawPointList, DrawExpPoints } from './points.js'
export { DrawCursor, CursorON, CursorOFF, MakeCursorFan, MakeCursorBox, MakeCursorCross } from './cursor.js'
export { DrawPanel, DrawSelected, DrawText, DTGetVal, DrawIconText, DrawMapSize, ClearPanel } from './panel.js'
export { PrintText, DrawChar, DrawMChar } from './text.js'
export { SHARED, CODE } from './segs.js'

/** Registers the VGA imports of the lemming code (called from states/core.js). */
export function registerVgaImports(reg) {
  reg.ext('PutBOBInBack', PutBOBInBack)
  reg.ext('TakeBOBFromBack', TakeBOBFromBack)
  reg.ext('PutPixelInBack', PutPixelInBack)
}

/**
 * Registers the VGA drawing imports of the lemming code (called from states/core.js): AddBOB,
 * DrawPointList, DrawExpPoints, MakeCursorFan/Box/Cross.
 *
 * DS, which the callers' register objects do not carry: DrawLemmSprites calls DrawPointList and
 * DrawExpPoints with DS = PROCESS's code segment, DrawRopes calls DrawPointList with DS = shared
 * and SI = &PointListBufferPtr - the only shared-segment SI any caller passes, so that SI selects
 * the shared segment.
 */
export function registerVgaDrawImports(reg) {
  reg.ext('AddBOB', AddBOB)
  reg.ext('DrawPointList', (w, r = {}) => DrawPointList(w, { ...r, ds: r.ds ?? (r.si === w.at.PointListBufferPtr ? SHARED : CODE) }))
  reg.ext('DrawExpPoints', (w, r = {}) => DrawExpPoints(w, { ...r, ds: r.ds ?? CODE }))
  reg.ext('MakeCursorFan', MakeCursorFan)
  reg.ext('MakeCursorBox', MakeCursorBox)
  reg.ext('MakeCursorCross', MakeCursorCross)
}
