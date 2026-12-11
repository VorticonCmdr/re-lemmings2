/**
 * L2.RKO's in-level frame loop (asm/L2.asm): MainLoop 0x3EA + GameTickDispatch 0x463 (one pass =
 * one frame), the timer-tick ISR work between frames (TimerISR 0x26B0 with VBCallbackSwapScroll
 * 0x642 and VBCallbackInputFX 0x650), the keyboard ISR (input.js), LevelTimerTick 0x694, the
 * exits MLOut 0x5A0 and RestartGame 0x5D9 (which re-runs StartNewGame from 0x30D), and the part
 * of StartNewGame after the setup (InitProcess 0x3A7 .. 0x3E6).
 *
 * Usage:
 *   const m = setupLevel({ readModule, readFile, level })      // setup.js: up to InitProcess
 *   const ctx = createFrameContext(m, { vga })                  // lemming world + glue
 *   enterMainLoop(ctx)                                          // InitProcess .. MainLoop
 *   for (;;) { const r = runFrame(ctx, input); if (r.exit) break }
 *
 * One runFrame = what the original does between two arrivals at MainLoop's head: the key presses
 * of the frame (KeyboardISR per scan code), then timer ticks (TimerISR) until MainLoop's two
 * waits pass (TimerTick >= 4, SwapFlag != 0FFh - `input.ticks`, default 4, is the minimum),
 * then one pass of the loop body. Interrupts are modelled as arriving only while MainLoop waits
 * (a real machine can also take them in the middle of the body); with that the model is exact.
 *
 * Input record (`input`, every field optional):
 *   mouse: {x, y, buttons}  the mouse as INT 33h fn 3 reports it, in INPUT units (x 18h..158h,
 *                           y 8..0D0h after the driver's clamp; buttons bit 0 left, bit 1
 *                           right); kept from frame to frame until changed
 *   keys: [scan, ...]       make codes delivered to INT 09h this frame (input.js SCAN)
 *   ticks: n                timer ticks before the body runs (minimum; default 4)
 *
 * Result: {exit: null | 'MLOut' | 'restart'}. 'restart' = RestartGame ran and the level is back at
 * MainLoop's head (the next runFrame plays on); 'MLOut' = the level was left (MLOut ran: map
 * restored, level memory freed) - ColdStart's results screen follows in the original.
 *
 * VGA.RKO is not called directly: every VGA routine is `ctx.vga[name](regs) -> outRegs` (regs:
 * the input registers the routine reads; DS = shared unless `regs.ds` says otherwise - only
 * DrawLemmSprites' DrawPointList/DrawExpPoints calls get DS = PROCESS's code segment). PROCESS.RKO is the lemming world
 * (lemmings/), whose VGA/L2 imports are routed to ctx.vga and to this module's transcriptions.
 * Sound: driver calls are logged in ctx.driverLog (sound.js).
 */
import { createLevelWorld } from './adapter.js'
import { getRegistry } from '../lemmings/registry.js'
import { InitProcess, InitALemming } from '../lemmings/top/level.js'
import { ProcessLemmings } from '../lemmings/process.js'
import { ProcessChains } from '../lemmings/top/chains.js'
import { CheckCursor } from '../lemmings/top/cursor.js'
import { DrawLemmSprites } from '../lemmings/top/draw.js'
import { CODE } from '../vga/segs.js'
import { CreateObjectList, ResetChains, InitLevelObjects } from './objects.js'
import { FreeMemoryTable, SetMapSize } from './loaders.js'
import * as l2vga from './vga.js'
import { vcall, GetCoords, GetInputButtons, SelectPanelIcon, ShowIconName, UpdatePanelAndIconClicks, KeyboardISR, IN } from './input.js'
import { MoveScreen, DrawStrips, SwapBuffers, SC } from './scroll.js'
import { ScanBlockRecordsAndQueueFX, ProcessFillParticles, DrawChainSegments, CheckBackCollision, AnimateObject } from './objticks.js'
import { PlayFX, PlayTune, SoundDriverTick, EnableSoundDrivers, StopMusic, NotTranscribed } from './sound.js'

const u16 = (v) => v & 0xffff

/** L2 shared-chunk variables of the loop (relative to L2's chunk) */
export const ML = Object.freeze({
  pTopStack: 0x000e,
  FrameTicks: 0x0016, // TimerTick at the end of the frame
  LoopFlags: 0x0018, // bit 0 restart requested, bit 1 level over
  LevelTime: 0x2835, // 3 ASCII digits M S S
  TimerDivider: 0x2838,
  QSFlag: 0x2aff,
  LemmingsAvailable: 0x2b01,
  VlemmsLoadOffset: 0x2b92,
  CurrentMapSize: 0x2cb2,
  LevelTimeSaved: 0x283f,
  MapScrollSaved: 0x2842,
  IconValsLive: 0x4c36,
  IconValsSaved: 0x4c3e,
  TimerTick: 0x4942,
  TickCounter: 0x4948,
  IsrBusy: 0x494a,
  VBCallback1: 0x4b5c,
  VBCallback2: 0x4b60,
  FillTable: 0x4cba,
  IniCheat: 0x5baf,
})

/** the VGA routines whose JS transcriptions already exist in l2/vga.js (memory effects only, no VRAM) */
export function memoryOnlyVga(m) {
  return {
    InitVGA: () => l2vga.InitVGA(m),
    CursorOFF: () => l2vga.CursorOFF(m),
    CursorON: () => l2vga.CursorON(m),
    ResetBOBLst: () => l2vga.ResetBOBLst(m),
    WaitBlank: () => l2vga.WaitBlank(m),
    DrawTheBack: () => l2vga.DrawTheBack(m),
    DrawPlaneMask: () => l2vga.DrawPlaneMask(m),
    SetLevelColours: () => l2vga.SetLevelColours(m),
  }
}

/** PROCESS's imports from VGA that the lemming code calls by name */
export const PROCESS_VGA_IMPORTS = ['AddBOB', 'DrawPointList', 'DrawExpPoints', 'MakeCursorBox', 'MakeCursorCross', 'PutBOBInBack', 'TakeBOBFromBack', 'PutPixelInBack']

/**
 * Builds the frame-loop context on a set-up machine (setup.js setupLevel).
 * @param {object} m  the setup machine
 * @param {object} o
 * @param {object} o.vga  VGA routines by name: (regs) => outRegs (see the header); missing ones
 *   throw NotTranscribed when reached. memoryOnlyVga(m) supplies the ones l2/vga.js has.
 * @param {object} [o.registry]  lemming registry (default: the full one)
 * @param {object} [o.ext]  extra lemming-world overrides by name (tests)
 */
export function createFrameContext(m, { vga = memoryOnlyVga(m), registry = getRegistry(), ext = {} } = {}) {
  const ctx = { m, vga, driverLog: [], events: [], mouse: { x: 0xb8, y: 0x60, buttons: 0 }, w: null, pushedReturns: 0 }
  const wext = {}
  for (const n of PROCESS_VGA_IMPORTS) if (vga[n]) wext[n] = (w, regs) => vcall(ctx, n, regs)
  // DrawLemmSprites calls DrawPointList (0xB5A, 0xC44) and DrawExpPoints (0xBB2) with DS = PROCESS's
  // code segment (their tables live there, `mov bp,cs / mov ds,bp`), and DrawExpPoints' first colour
  // AL is that segment's low byte (AX = CS @0xBAA); DrawRopes' DrawPointList (0xB557) keeps DS =
  // shared. The lemming transcription (top/draw.js) passes DS as the symbolic CODE segment; it is
  // mapped to the segment value here, and DrawExpPoints gets AX = that value too.
  const pcs = m.codeSeg.PROCESS
  const realDs = (regs) => (regs.ds === CODE ? { ...regs, ds: pcs } : regs)
  if (vga.DrawPointList) wext.DrawPointList = (w, regs) => vcall(ctx, 'DrawPointList', realDs(regs))
  if (vga.DrawExpPoints) wext.DrawExpPoints = (w, regs) => vcall(ctx, 'DrawExpPoints', { ...realDs(regs), ax: pcs })
  wext.CheckBackCollision = () => { CheckBackCollision(ctx) }
  wext.AnimateObject = (w, { di, ax = 0 }) => AnimateObject(ctx, di, ax)
  wext.PlayTune = (w, { ax = 0 }) => { PlayTune(ctx, ax) }
  ctx.w = createLevelWorld(m, { registry, ext: { ...wext, ...ext } })
  return ctx
}

// ------------------------------------------------------------------------- StartNewGame parts

/** InitPanelDisplay 0x2D8E: PANEL+0Eh = 0, ShowIconName, VGA DrawPanel, SetHotkeyTable(CS:2DABh) */
function InitPanelDisplay(ctx) {
  const { m } = ctx
  m.ws8(m.L(IN.PanelFlags), 0)
  ShowIconName(ctx, m.s16(m.L(IN.SelectedIcon)))
  vcall(ctx, 'DrawPanel')
  m.ws16(m.L(IN.HotkeyTable + 2), m.codeSeg.L2)
  m.ws16(m.L(IN.HotkeyTable), 0x2dab)
}

/**
 * StartNewGame 0x3A7-0x3E6, from InitProcess to MainLoop's head: InitProcess; SCREEN -> SCREEN1
 * (22h), MAP -> MAP1 (1Ch), SCROLLflags1 = SCROLLflags; Keys = 0; 0F78h bytes of Lemmings
 * zeroed; VGA CursorON. Then CS:05B6h is pushed (counted in ctx.pushedReturns, see MLOut) and SP
 * saved in pTopStack (stack state, not reproduced).
 */
export function enterMainLoop(ctx) {
  const { m } = ctx
  InitProcess(ctx.w)
  m.copy(m.S, m.L(SC.SCREEN1), m.S, m.at.SCREEN, 0x22)
  m.copy(m.S, m.L(SC.MAP1), m.S, m.at.MAP, 0x1c)
  m.ws8(m.L(SC.SCROLLflags1), m.s8(m.L(SC.SCROLLflags)))
  m.ws16(m.L(IN.Keys), 0)
  m.fill(m.S, m.at.Lemmings, 0xf78, 0)
  vcall(ctx, 'CursorON')
  ctx.pushedReturns++ // push cs / push 05B6h (0x3E1-0x3E5), see MLOut
}

/** StartNewGame 0x30D-0x3A4 (RestartGame's re-entry), then enterMainLoop */
function startNewGameFrom30D(ctx) {
  const { m } = ctx
  const L = m.L
  m.ws16(L(ML.TimerTick), 4)
  m.ws16(L(IN.Keys), 0)
  m.ws16(m.at.TotalReleased, 0)
  m.ws16(L(IN.SelectedIcon), 0)
  m.ws16(L(SC.EdgeScrollOff), 0)
  m.ws16(m.at.TotalLemmings, m.s16(L(ML.LemmingsAvailable)))
  const cheat = m.s16(L(ML.IniCheat))
  if (cheat !== 0xffff && cheat !== 0) {
    m.ws16(m.at.TotalLemmings, 0x3c)
    m.ws16(L(ML.LemmingsAvailable), 0x3c)
  }
  m.ws8(L(ML.TimerDivider), 0x0f)
  m.ws16(m.at.CurrentLemDelay, m.s16(m.at.LemmingDelay))
  m.ws16(m.at.wBlockAlloc, m.s16(m.at.wMaxUniqueBlock))
  m.ws16(m.at.FXNumber, 0xffff)
  m.ws8(L(ML.LoopFlags), 0)
  vcall(ctx, 'CursorOFF')
  for (let i = 0; i < 2; i++) {
    m.ws16(L(SC.SwapFlag), 0xff)
    vcall(ctx, 'ReplaceBack')
    SwapBuffers(ctx)
  }
  vcall(ctx, 'ResetBOBLst')
  vcall(ctx, 'DrawPlaneMask')
  ResetChains(m, 1)
  m.fill(m.S, L(ML.FillTable), 0x3d0 * 2, 0) // ClearFillTable 0x339A
  InitLevelObjects(m)
  InitPanelDisplay(ctx)
  enterMainLoop(ctx)
}

// ------------------------------------------------------------------------- interrupts

/** SetVBInterrupt 0x266F: the timer tick's two far callbacks (in L2's code segment) */
function SetVBInterrupt(m, ax, cx) {
  m.ws16(m.L(ML.VBCallback1), ax); m.ws16(m.L(ML.VBCallback1 + 2), m.codeSeg.L2)
  m.ws16(m.L(ML.VBCallback2), cx); m.ws16(m.L(ML.VBCallback2 + 2), m.codeSeg.L2)
}

/** VBCallbackSwapScroll 0x642: SwapBuffers, VGA SetScroll(AX = TimerTick) */
function VBCallbackSwapScroll(ctx) {
  SwapBuffers(ctx)
  vcall(ctx, 'SetScroll', { ax: ctx.m.s16(ctx.m.L(ML.TimerTick)) })
}

/**
 * VBCallbackInputFX 0x650: (attribute-controller register 30h |= 20h - port I/O, left out);
 * every 4th TimerTick VGA CycleOutline and INPUT+4 = 0; GetCoords -> CURSOR x/y; VGA DrawCursor;
 * the FXNumber mailbox -> PlayFX, reset to 0FFFFh.
 */
function VBCallbackInputFX(ctx) {
  const { m } = ctx
  if ((m.s16(m.L(ML.TimerTick)) & 3) === 0) {
    vcall(ctx, 'CycleOutline')
    m.ws16(m.L(IN.INPUT + 4), 0)
  }
  const { cx, dx } = GetCoords(ctx)
  m.ws16(m.at.CURSOR, cx)
  m.ws16(m.at.CURSOR + 2, dx)
  vcall(ctx, 'DrawCursor')
  const ax = m.s16(m.at.FXNumber)
  if (!(ax & 0x8000)) {
    PlayFX(ctx, ax)
    m.ws16(m.at.FXNumber, 0xffff)
  }
}

function callVBCallback(ctx, ptr) {
  const { m } = ctx
  const off = m.s16(m.L(ptr))
  const seg = m.s16(m.L(ptr + 2))
  if ((off | seg) === 0) return
  if (seg !== m.codeSeg.L2) throw new NotTranscribed(`timer callback ${seg.toString(16)}:${off.toString(16)}`)
  if (off === 0x243) return // NullVBCallback (retf)
  if (off === 0x642) return VBCallbackSwapScroll(ctx)
  if (off === 0x650) return VBCallbackInputFX(ctx)
  throw new NotTranscribed(`timer callback L2:${off.toString(16)}`)
}

/**
 * TimerISR 0x26B0 (INT 08h, once per display frame): callback 1, TimerTick++, (PIT re-sync to
 * the retrace - port I/O), callback 2, SoundDriverTick, tick counter++; every 4th tick the old
 * INT 08h handler is chained (BIOS - nothing here). The re-entry flag [494Ah] is back to 0 at
 * the end; the saved SS:SP [4958h] and the private stack (below 4B5Ah) are not reproduced.
 */
export function TimerISR(ctx) {
  const { m } = ctx
  const L = m.L
  if (m.s16(L(ML.IsrBusy)) !== 0) return
  m.ws16(L(ML.IsrBusy), 1)
  callVBCallback(ctx, ML.VBCallback1)
  m.ws16(L(ML.TimerTick), u16(m.s16(L(ML.TimerTick)) + 1))
  callVBCallback(ctx, ML.VBCallback2)
  SoundDriverTick(ctx)
  m.ws16(L(ML.TickCounter), u16(m.s16(L(ML.TickCounter)) + 1))
  m.ws16(L(ML.IsrBusy), 0)
}

// ------------------------------------------------------------------------- the loop body

/** LevelTimerTick 0x694: one second off LevelTime every 15 ticks ('M:SS', clamped at 0:00) */
export function LevelTimerTick(ctx) {
  const { m } = ctx
  const L = m.L
  const dec = (o) => { const v = (m.s8(L(o)) - 1) & 0xff; m.ws8(L(o), v); return v }
  if (dec(ML.TimerDivider) !== 0) return
  m.ws8(L(ML.TimerDivider), 0x0f)
  if (dec(ML.LevelTime + 2) !== 0x2f) return
  m.ws8(L(ML.LevelTime + 2), 0x39)
  if (dec(ML.LevelTime + 1) !== 0x2f) return
  m.ws8(L(ML.LevelTime + 1), 0x35)
  if (dec(ML.LevelTime) !== 0x2f) return
  m.ws8(L(ML.LevelTime), 0x30); m.ws8(L(ML.LevelTime + 1), 0x30); m.ws8(L(ML.LevelTime + 2), 0x30)
}

/** one simulated game tick of GameTickDispatch after ScanBlockRecordsAndQueueFX (0x46E-0x480 and its fast-forward copies) */
function gameTick(ctx) {
  InitALemming(ctx.w)
  ProcessChains(ctx.w)
  ProcessFillParticles(ctx)
  ProcessLemmings(ctx.w)
  LevelTimerTick(ctx)
}

/**
 * MainLoop 0x3EA (after the waits) + GameTickDispatch 0x463: returns null (back to MainLoop),
 * 'MLOut' or 'restart'.
 */
export function MainLoopBody(ctx) {
  const { m } = ctx
  const L = m.L
  const at = m.at
  m.ws16(L(ML.TimerTick), 0)
  MoveScreen(ctx)
  vcall(ctx, 'ReplaceBack')
  DrawStrips(ctx)
  vcall(ctx, 'FadePalette')
  vcall(ctx, 'PrepareForDraw')
  GetInputButtons(ctx)
  CheckCursor(ctx.w)
  // debug: VLEMMS buffer over budget (>= 15000h bytes) -> overscan colour 1 (SetBorderColour, port I/O)
  const lo = m.s16(L(ML.VlemmsLoadOffset))
  const hi = m.s16(L(ML.VlemmsLoadOffset + 2))
  const ax0 = u16(lo - 0x5000)
  if (!((((hi << 16) | lo) - 0x15000) & 0x80000000)) ctx.events.push('SetBorderColour(0111h)')

  // GameTickDispatch (ScanBlockRecordsAndQueueFX runs even while paused)
  ScanBlockRecordsAndQueueFX(ctx, ax0)
  if (m.s16(L(IN.SelectedIcon)) !== 8) {
    gameTick(ctx)
    if (m.s16(L(IN.SelectedIcon)) === 0x0b) {
      ScanBlockRecordsAndQueueFX(ctx, 0x0b)
      gameTick(ctx)
      // AX here is whatever ProcessLemmings/LevelTimerTick left (not tracked, see objticks.js)
      ScanBlockRecordsAndQueueFX(ctx, 0)
      gameTick(ctx)
    }
  }
  const keys = m.s16(L(IN.Keys))
  if (keys & 0x10) {
    m.ws16(L(IN.Keys), keys & 0xffef) // `and [Keys], -11h` = ~10h
    SelectPanelIcon(ctx, 0x0b)
  } else if (keys & 8) {
    m.ws16(L(IN.Keys), keys & 0xfff7) // -9h = ~8
    SelectPanelIcon(ctx, 8)
  }
  UpdatePanelAndIconClicks(ctx)
  DrawChainSegments(ctx)
  vcall(ctx, 'DrawFillPixels')
  DrawLemmSprites(ctx.w)
  vcall(ctx, 'DrawBOBs')
  vcall(ctx, 'ResetBOBLst')
  vcall(ctx, 'DrawLemmings')
  vcall(ctx, 'DrawPanel')
  m.ws16(L(ML.FrameTicks), m.s16(L(ML.TimerTick)))
  m.ws16(L(SC.SwapFlag), 0xff)
  const flags = () => m.s8(L(ML.LoopFlags))
  const fFade = () => m.s8(at.fFade)
  if (flags() & 2) {
    if (fFade() & 4) return null
    return MLOut(ctx)
  }
  if (flags() & 1) {
    if (fFade() & 1) return null
    return RestartGame(ctx)
  }
  // level end: time out, or everybody released is in/dead and (nuke or all released)
  const t = m.s16(L(ML.LevelTime))
  const tl = u16(t - 0x3030)
  const bl = (m.s8(L(ML.LevelTime + 2)) - 0x30) & 0xff
  let over = (((tl >> 8) | tl | bl) & 0xff) === 0
  if (!over) {
    const rel = m.s16(at.TotalReleased)
    const allOut = m.s8(at.fNuke) === 0xff || (rel !== 0 && rel === m.s16(L(ML.LemmingsAvailable)))
    if (allOut && rel === m.s16(at.TotalIn)) over = true
  }
  if (!over) {
    if (m.s16(L(IN.Keys)) & 1) {
      m.ws8(L(ML.LoopFlags), flags() | 1)
      m.ws8(at.fFade, fFade() | 1)
      m.ws16(L(ML.QSFlag), 0xff)
    }
    return null
  }
  m.ws8(L(ML.LoopFlags), flags() | 2)
  m.ws8(at.fFade, fFade() | 4)
  EnableSoundDrivers(ctx)
  return null
}

/**
 * MLOut 0x5A0: the pristine L2MP map (MAP segment +1ECCh, 0F66h words) back to +0;
 * SetVBInterrupt(null, null); FreeMemoryTable(1); StopMusic; VGA SetLevelColours, ClearVRAM.
 */
export function MLOut(ctx) {
  const { m } = ctx
  const seg = m.s16(m.at.MAP + 0x0c)
  m.copy(seg, 0, seg, 0x1ecc, 0xf66 * 2)
  // Quirk: StartNewGame pushes CS:05B6h at 0x3E1 every time it reaches MainLoop, also after a
  // RestartGame (which jumps back to 0x30D without popping it), and MLOut pops only one. So the
  // tail's retf returns into 0x5B6 once more per restart: the tail runs 1 + restarts times
  // (FreeMemoryTable frees the already-freed level handles again, StopMusic again ...), and the
  // stack keeps 4 bytes per restart until the level is left.
  for (let i = 0; i < ctx.pushedReturns; i++) {
    SetVBInterrupt(m, 0x243, 0x243)
    FreeMemoryTable(m, 1)
    StopMusic(ctx)
    vcall(ctx, 'SetLevelColours')
    vcall(ctx, 'ClearVRAM')
  }
  ctx.pushedReturns = 0
  return 'MLOut'
}

/**
 * RestartGame 0x5D9: map restored, IconVals/LevelTime/scroll position restored, VGA CursorOFF/
 * InitVGA/DrawTheBack, CreateObjectList, SCROLLflags1 bit 2 and loop flag bit 0 cleared, fFade
 * |= 8, SetMapSize(CurrentMapSize), then StartNewGame from 0x30D up to MainLoop.
 */
export function RestartGame(ctx) {
  const { m } = ctx
  const L = m.L
  const seg = m.s16(m.at.MAP + 0x0c)
  m.copy(seg, 0, seg, 0x1ecc, 0xf66 * 2)
  m.copy(m.S, L(ML.IconValsLive), m.S, L(ML.IconValsSaved), 8)
  m.ws16(L(ML.LevelTime), m.s16(L(ML.LevelTimeSaved)))
  m.ws8(L(ML.LevelTime + 2), m.s8(L(ML.LevelTimeSaved + 2)))
  m.ws16(m.at.MAP, m.s16(L(ML.MapScrollSaved)))
  m.ws16(m.at.MAP + 2, m.s16(L(ML.MapScrollSaved + 2)))
  vcall(ctx, 'CursorOFF')
  vcall(ctx, 'InitVGA')
  vcall(ctx, 'DrawTheBack')
  CreateObjectList(m)
  m.ws8(L(SC.SCROLLflags1), m.s8(L(SC.SCROLLflags1)) & 0xfb)
  m.ws8(L(ML.LoopFlags), m.s8(L(ML.LoopFlags)) & 0xfe)
  m.ws8(m.at.fFade, m.s8(m.at.fFade) | 8)
  SetMapSize(m, m.s16(L(ML.CurrentMapSize)))
  startNewGameFrom30D(ctx)
  return 'restart'
}

/**
 * One frame (see the header): KeyboardISR for input.keys, TimerISR until MainLoop's waits pass
 * (at least input.ticks, default 4), then MainLoopBody.
 * @returns {{exit: null|'MLOut'|'restart', ticks: number}}
 */
export function runFrame(ctx, input = {}) {
  const { m } = ctx
  if (input.mouse) ctx.mouse = { ...ctx.mouse, ...input.mouse }
  for (const k of input.keys ?? []) KeyboardISR(ctx, k)
  let ticks = 0
  const want = input.ticks ?? 4
  while (ticks < want || m.s16(m.L(ML.TimerTick)) < 4 || m.s16(m.L(SC.SwapFlag)) === 0xff) {
    TimerISR(ctx)
    if (++ticks > 1000) throw new Error('MainLoop waits never pass (no timer callbacks installed?)')
  }
  return { exit: MainLoopBody(ctx), ticks }
}
