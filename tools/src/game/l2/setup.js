/**
 * The level setup, end to end: ColdStart's session part, then StartNewGame (L2.RKO 0x244) up to
 * the point just before it calls InitProcess (0x3A7). Transcribed from asm/L2.asm; the result is
 * the original's memory - shared segment, heap blocks - byte for byte, apart from what is listed
 * below (verified against the original in the emulator, tools/test/game/l2/).
 *
 * Not reproduced (no effect on anything but the screen, the sound card, or I/O state):
 *  - video RAM and port I/O (SetMode's CRTC writes and DAC upload, DrawTheBack's tiles,
 *    ReplaceBack's page copies, CursorOFF's restore-under-cursor), INT 10h/33h/21h vector calls
 *    (InitMouseRange's mouse driver calls, SetKInterrupt), StopMusic's driver call;
 *  - DrawPanel (called by InitPanelDisplay): the skill-panel build. It renders the panel and
 *    keeps panel/text bookkeeping (PANEL, PT, Keys bit 15) - not transcribed here; the
 *    differential test stubs it on the emulator side too;
 *  - LOAD.RKO's own scratch state (file cache table, GSCM buffers; see files.js).
 * The session part (ColdStart @0x46-0xA1) is reduced to what the level setup reads:
 * AllocMemoryTable(0), LoadGlobalSpriteFiles, AllocMemoryTable(1), InitVGA, FreeMemoryTable(1).
 * LoadIniFile is not run: the INI-derived globals keep their on-disk defaults (IniCheat = 0,
 * MonoFlag = 0).
 */
import { L2V } from './layout.js'
import { createSetupMachine } from './machine.js'
import {
  AllocMemoryTable, FreeMemoryTable, LoadGlobalSpriteFiles, LoadLevel, LoadLemmings,
} from './loaders.js'
import { CreateObjectList, ResetChains, InitLevelObjects } from './objects.js'
import { InitVGA, SetMode, DrawTheBack, CursorOFF, ResetBOBLst, WaitBlank, DrawPlaneMask } from './vga.js'

/** ColdStart's session part */
export function runSession(m) {
  AllocMemoryTable(m, 0)
  LoadGlobalSpriteFiles(m)
  AllocMemoryTable(m, 1)
  InitVGA(m)
  FreeMemoryTable(m, 1)
}

/** SetVBInterrupt 0x266F (callbacks in L2's own code segment) */
function SetVBInterrupt(m, ax, cx) {
  const cs = m.codeSeg.L2
  m.ws16(m.L(L2V.VBCallback1), ax)
  m.ws16(m.L(L2V.VBCallback1 + 2), cs)
  m.ws16(m.L(L2V.VBCallback2), cx)
  m.ws16(m.L(L2V.VBCallback2 + 2), cs)
}

/** SwapBuffers 0x375C */
function SwapBuffers(m, V) {
  if (m.s16(m.L(L2V.SwapFlag)) !== 0xff) return
  m.ws16(m.L(L2V.SwapFlag), 0)
  const SCREEN = m.at.SCREEN
  const flags = m.s16(SCREEN + 0x20)
  const S1 = m.L(L2V.SCREEN1)
  if (flags & 0xc0) {
    if (flags & 0x40) m.ws16(S1 + 0x20, m.s16(S1 + 0x20) | 1)
    const ax = m.s16(SCREEN + 8)
    const cx = m.s16(SCREEN + 0x0a)
    const dx = m.s16(SCREEN + 6)
    m.ws16(SCREEN + 6, ax); m.ws16(SCREEN + 8, cx); m.ws16(SCREEN + 0x0a, dx)
    m.ws16(S1 + 6, ax); m.ws16(S1 + 8, cx); m.ws16(S1 + 0x0a, dx)
  } else {
    // 0x37C9: two pages - SCREEN+6/+8 swapped, and SCREEN1+6/+8 swapped among themselves (not
    // overwritten with SCREEN's new values, unlike the three-page paths)
    const ax = m.s16(SCREEN + 6)
    m.ws16(SCREEN + 6, m.s16(SCREEN + 8)); m.ws16(SCREEN + 8, ax)
    const bx = m.s16(S1 + 6)
    m.ws16(S1 + 6, m.s16(S1 + 8)); m.ws16(S1 + 8, bx)
  }
  V('WaitBlank', WaitBlank)
}

/** ShowIconName 0x2FBA */
function ShowIconName(m, ax) {
  let si
  if (ax < 8) {
    m.ws16(m.L(0x4c2d), 0)
    const skill = m.s16(m.at.IconsType + ax * 2)
    if (!skill) return
    si = (skill * 13 + 0x30ab) & 0xffff
  } else si = ((ax - 8) * 13 + 0x3077) & 0xffff
  m.copy(m.S, m.L(0x4c57), m.codeSeg.L2, si, 13)
}

/** InitPanelDisplay 0x2D8E (DrawPanel left out, see the header) */
function InitPanelDisplay(m, drawPanel) {
  m.ws8(m.L(L2V.PanelFlag), 0)
  ShowIconName(m, m.s16(m.L(L2V.SelectedIcon)))
  drawPanel?.(m)
  // SetHotkeyTable 0x2348: ES:DI = CS:PanelHotkeyTable
  m.ws16(m.L(0x4880), m.codeSeg.L2)
  m.ws16(m.L(0x487e), 0x2dab)
}

/**
 * StartNewGame 0x244 up to the InitProcess call. Inputs as the front end leaves them:
 * `level` 0..999, `lemmings` (2B01h, lemmings available), `practice` (2AFDh = 0FFh).
 * `vga` (optional): VGA routines by name, `(regs) => outRegs` as mainloop.js's ctx.vga - with
 * it the setup's VGA calls (SetMode, InitVGA, DrawTheBack, CursorOFF, ReplaceBack, WaitBlank,
 * ResetBOBLst, DrawPlaneMask, DrawPanel) go there instead of the memory-only transcriptions of
 * vga.js, so a full VGA model also gets the screen (a routine it lacks falls back to vga.js;
 * ReplaceBack is only called when supplied).
 */
export function StartNewGame(m, { level, lemmings = 60, practice = false, drawPanel, vga } = {}) {
  const V = (name, fn) => (vga?.[name] ? vga[name]({}) : fn?.(m))
  if (!drawPanel && vga?.DrawPanel) drawPanel = () => vga.DrawPanel({})
  const d = [Math.floor(level / 100) % 10, Math.floor(level / 10) % 10, level % 10]
  m.ws8(m.L(L2V.LevelNum), d[0]); m.ws8(m.L(L2V.LevelNum + 1), d[1]); m.ws8(m.L(L2V.LevelNum + 2), d[2])
  m.ws16(m.L(L2V.LemmingsAvailable), lemmings)
  m.ws16(m.L(L2V.PracticeFlag), practice ? 0xff : 0)

  SetVBInterrupt(m, 0x243, 0x243) // NullVBCallback
  m.fill(m.S, m.at.CURSOR + 0x14, 0x22, 0)
  AllocMemoryTable(m, 1)
  if (m.s16(m.L(L2V.PracticeFlag)) === 0xff) {
    // 0x26F: the level's skills (read into GALData by the L2LH handler) as IconsType, 20 uses each
    m.copy(m.S, m.at.IconsType, m.S, m.L(L2V.IconsTypeShadow), 0x10)
    m.copy(m.S, m.at.IconsType + 0x10, m.S, m.L(L2V.IconsTypeShadow), 0x10)
    for (let i = 0; i < 8; i++) m.ws8(m.L(L2V.IconValsLive) + i, m.s16(m.L(L2V.IconsTypeShadow) + 2 * i) ? 0x14 : 0)
    m.copy(m.S, m.L(L2V.IconValsSaved), m.S, m.L(L2V.IconValsLive), 8)
  }
  m.ws16(m.L(L2V.QSFlag), 0)
  ResetChains(m, 0)
  LoadLevel(m, m.s8(m.L(L2V.LevelNum)), m.s8(m.L(L2V.LevelNum + 1)), m.s8(m.L(L2V.LevelNum + 2)))
  CreateObjectList(m)
  LoadLemmings(m)
  // InitMouseRange 0x2872 (INT 33h calls left out)
  m.ws16(m.L(L2V.INPUT), 0xb8); m.ws16(m.L(L2V.INPUT + 2), 0x60); m.ws16(m.L(L2V.INPUT + 4), 0)
  // SetKInterrupt: INT 21h only
  m.ws16(m.L(L2V.LevelTimeSaved), m.s16(m.L(L2V.LevelTime)))
  m.ws8(m.L(L2V.LevelTimeSaved2), m.s8(m.L(L2V.LevelTime + 2)))
  m.ws16(m.L(L2V.MapScrollSaved), m.s16(m.at.MAP))
  m.ws16(m.L(L2V.MapScrollSaved + 2), m.s16(m.at.MAP + 2))
  // StopMusic: driver call only
  V('SetMode', SetMode)
  V('InitVGA', InitVGA)
  V('DrawTheBack', DrawTheBack)
  SetVBInterrupt(m, 0x642, 0x650) // VBCallbackSwapScroll / VBCallbackInputFX

  // 0x30D (RestartGame re-enters here)
  m.ws16(m.L(L2V.TimerTick), 4)
  m.ws16(m.L(L2V.Keys), 0)
  m.ws16(m.at.TotalReleased, 0)
  m.ws16(m.L(L2V.SelectedIcon), 0)
  m.ws16(m.L(0x283b), 0)
  m.ws16(m.at.TotalLemmings, m.s16(m.L(L2V.LemmingsAvailable)))
  const cheat = m.s16(m.L(L2V.IniCheat))
  if (cheat !== 0xffff && cheat !== 0) {
    m.ws16(m.at.TotalLemmings, 0x3c)
    m.ws16(m.L(L2V.LemmingsAvailable), 0x3c)
  }
  m.ws8(m.L(0x2838), 0x0f)
  m.ws16(m.at.CurrentLemDelay, m.s16(m.at.LemmingDelay))
  m.ws16(m.at.wBlockAlloc, m.s16(m.at.wMaxUniqueBlock))
  m.ws16(m.at.FXNumber, 0xffff)
  m.ws8(m.L(0x18), 0)
  V('CursorOFF', CursorOFF)
  for (let i = 0; i < 2; i++) {
    m.ws16(m.L(L2V.SwapFlag), 0xff)
    V('ReplaceBack') // VRAM only in this state
    SwapBuffers(m, V)
  }
  V('ResetBOBLst', ResetBOBLst)
  V('DrawPlaneMask', DrawPlaneMask)
  ResetChains(m, 1)
  m.fill(m.S, m.L(L2V.FillTable), 0x3d0 * 2, 0) // ClearFillTable 0x339A
  InitLevelObjects(m)
  InitPanelDisplay(m, drawPanel)
  return m
}

/**
 * Builds a level's runtime state from the game files: a new machine, the session, then
 * StartNewGame up to InitProcess.
 * @param {object} o  readModule / readFile (machine.js), level, lemmings, practice; `vga`
 *   (optional, see StartNewGame): an object or a factory `(m) => object` called once the
 *   machine exists
 */
export function setupLevel({ readModule, readFile, level, lemmings, practice, vga }) {
  const m = createSetupMachine({ readModule, readFile })
  runSession(m)
  StartNewGame(m, { level, lemmings, practice, vga: typeof vga === 'function' ? vga(m) : vga })
  return m
}
