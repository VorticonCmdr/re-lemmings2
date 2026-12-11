/**
 * The full VGA.RKO for the in-level loop, from the JS transcriptions in tools/src/game/vga/
 * (VRAM / ports / DAC in a hw.js model): an object of `name: (regs) => outRegs` in the shape
 * l2/mainloop.js's ctx.vga and l2/setup.js's `vga` option take.
 *
 * The vga/ routines run on a lemming world (`fn(w, regs)`, VRAM through `w.vga`); the world is
 * set with `setWorld` - during the setup a level world built before StartNewGame (its PMASK view
 * is not used by any routine the setup calls), afterwards the frame context's world (ctx.w),
 * whose PMASK view DrawPointList reads. The hw model is shared by both.
 *
 * InitVGA and DrawPlaneMask have no VRAM side: the memory-only l2/vga.js transcriptions are used.
 * Routines not listed here are absent, so mainloop.js's vcall reports them (NotTranscribed).
 */
import * as l2vga from '../l2/vga.js'
import { createVgaHw } from '../vga/hw.js'
import { ReplaceBack, DrawTopStrip, DrawBottomStrip, DrawLeftStrip, DrawRightStrip, SetScroll, WaitBlank } from '../vga/scroll.js'
import { DrawTheBack, DrawABackBlock, AnimateBlockObject, AnimateBlockObjectDn, DrawFillPixels, ClearVRAM } from '../vga/background.js'
import { SetMode, SetLevelColours, FadePalette, CycleOutline } from '../vga/palette.js'
import { PrepareForDraw } from '../vga/draw.js'
import { ResetBOBLst, AddBOB, DrawBOBs, AnimateSpriteObject, AnimateSpriteObjectDn, DrawLemmings } from '../vga/bobs.js'
import { DrawPointList, DrawExpPoints } from '../vga/points.js'
import { DrawCursor, CursorON, CursorOFF, MakeCursorFan, MakeCursorBox, MakeCursorCross } from '../vga/cursor.js'
import { DrawPanel, DTGetVal } from '../vga/panel.js'
import { PutPixelInBack, PutBOBInBack, TakeBOBFromBack } from '../vga/back.js'
import { CODE, SHARED } from '../vga/segs.js'

/** GetMemPointer as the kernel answers it (DrawPanel's full build asks for the panel graphics) */
export function getMemPointerExt(m) {
  return (w, { bx = 0, ax = 0, dx = 0 } = {}) => {
    const r = m.kmem.pointer(bx, ((dx << 16) | ax) >>> 0)
    return r.ok ? { cf: 0, es: r.es, di: r.di } : { cf: 1, ax: r.ax }
  }
}

/**
 * @param {object} m  the setup machine (l2/machine.js)
 * @param {object} [o]  `hw`: a hw.js model (default: a new one)
 * @returns {{vga: object, hw: object, setWorld: (w) => void}}
 */
export function createJsVga(m, { hw = createVgaHw() } = {}) {
  let w = null
  const pcs = m.codeSeg.PROCESS
  const setWorld = (world) => { w = world; w.vga = hw }
  // DS as the vga/ routines take it: absent = the shared segment (the callers' default), the
  // PROCESS code segment value -> CODE (the same bytes: w.code is the bound PROCESS segment)
  const ds = (r) => ({ ...r, ds: r.ds === undefined ? SHARED : r.ds === pcs ? CODE : r.ds })
  const W = (fn) => (regs = {}) => fn(w, regs)
  const vga = {
    InitVGA: () => l2vga.InitVGA(m),
    DrawPlaneMask: () => l2vga.DrawPlaneMask(m),
    SetMode: W(SetMode),
    SetLevelColours: W(SetLevelColours),
    FadePalette: W(FadePalette),
    CycleOutline: W(CycleOutline),
    DrawTheBack: W(DrawTheBack),
    ReplaceBack: W(ReplaceBack),
    WaitBlank: W(WaitBlank),
    ClearVRAM: W(ClearVRAM),
    PrepareForDraw: W(PrepareForDraw),
    DrawTopStrip: W(DrawTopStrip),
    DrawBottomStrip: W(DrawBottomStrip),
    DrawLeftStrip: W(DrawLeftStrip),
    DrawRightStrip: W(DrawRightStrip),
    SetScroll: (r = {}) => SetScroll(w, r.ax ?? 0),
    DrawABackBlock: (r = {}) => DrawABackBlock(w, r.si ?? 0),
    AnimateBlockObject: W(AnimateBlockObject),
    AnimateBlockObjectDn: W(AnimateBlockObjectDn),
    AnimateSpriteObject: W(AnimateSpriteObject),
    AnimateSpriteObjectDn: W(AnimateSpriteObjectDn),
    DrawFillPixels: W(DrawFillPixels),
    ResetBOBLst: W(ResetBOBLst),
    AddBOB: W(AddBOB),
    DrawBOBs: W(DrawBOBs),
    DrawLemmings: W(DrawLemmings),
    DrawPanel: W(DrawPanel),
    DTGetVal: W(DTGetVal),
    DrawCursor: W(DrawCursor),
    CursorON: W(CursorON),
    CursorOFF: W(CursorOFF),
    MakeCursorFan: W(MakeCursorFan),
    MakeCursorBox: W(MakeCursorBox),
    MakeCursorCross: W(MakeCursorCross),
    DrawPointList: (r = {}) => DrawPointList(w, ds(r)),
    DrawExpPoints: (r = {}) => DrawExpPoints(w, ds(r)),
    PutPixelInBack: W(PutPixelInBack),
    PutBOBInBack: W(PutBOBInBack),
    TakeBOBFromBack: W(TakeBOBFromBack),
  }
  return { vga, hw, setWorld }
}
