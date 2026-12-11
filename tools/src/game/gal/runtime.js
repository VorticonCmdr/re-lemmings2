/**
 * GAL.RKO's runtime around the script VM (asm/GAL.asm) - Phase D, faithful first: everything
 * `gal` (0x39E) reaches outside vm.js, transcribed one function per original routine (original
 * names, GAL code offsets in the comments), plus the frame-stepped session API the browser uses.
 *
 *   InitLevelSession 0x10B8, LoadAndDrawBitmapResource 0x12B5, CopyBackgroundRect 0x1503,
 *   RenderFrame 0x152C, RequestPageFlip 0x1584, DrawBobEntry 0x159E (DrawBobSprite 0x15CD,
 *   DrawBobText 0x16D3, DrawBobNone 0x1765, DrawBobPaletteFade 0x1766, DrawBobUnusedType 0x1909),
 *   MarkSpriteRectDirty 0x184C, UploadPaletteToDac 0x18CB, ReadPaletteFromDac 0x18E9,
 *   ClipCellRectToScreen 0x190A, FillRectInByteMap 0x195A, RestoreDirtyCellsFromBackground 0x197B,
 *   ReadCRTPortInfo 0x1A4E, VBlankISR 0x1A64, FlipDisplayStartAddress 0x1AAA,
 *   AllocConfiguredBuffers 0x1ACC, FreeConfiguredBuffers 0x1B3E, LoadStyle 0x1B74 (GAL's own -
 *   L2.RKO has another LoadStyle; the kernel binds the first, L2's, by name, and GAL calls its
 *   own by offset), the IFF section handlers IffLoad_L2TM 0x1E1A / L2TI 0x1E84 / L2PD 0x1EDD /
 *   L2PI 0x1F47, LoadSpriteShapes 0x1FA0, LoadSpriteFrames 0x2015, IffLoad_L2SA 0x2077 /
 *   L2SI 0x20EA, OpenFontResource 0x214C, DrawTextString 0x2196 (+ control codes 0x227D-0x23C6),
 *   FlushTextLine 0x23D0, MeasureTextWord 0x241D, SetAttributeRegister 0x1000 / 0x216D,
 *   InstallKeyboardISR 0x1026, RestoreKeyboardISR 0x1046, KeyboardISR 0x1052.
 * From L2.RKO, as far as a gal() run reaches it: TimerISR 0x26B0 (the timer tick that calls
 * VBlankISR), SetVBInterrupt 0x266F, and the named calls FanFare 0xC76 / IntroPlayFX 0x465D.
 *
 * Model: the flat real-mode memory of tools/src/game/l2/machine.js (`m.mem`, kernel memory
 * manager `m.kmem`, files through `m.readFile`), VGA through a vga/hw.js model (`hw`), BOBS256
 * through tools/src/game/bobs256/, LOAD.RKO through tools/src/game/l2/files.js. DOS (INT 21h),
 * the mouse driver (INT 33h) and the keyboard controller are small deterministic models here
 * (see createDos / createMouse); the tests run the original against the same models.
 *
 * Timing: the original busy-waits in four places - RenderFrame's TimerTick and PageFlipPending
 * loops (0x1533/0x1540) and the two PageFlipPending loops of GalOpFFFFF_DrawOwnBobNow/WaitFlip
 * (0xF4F/0xFA1) - and the timer interrupt (TimerISR, once per display frame, ~70 Hz) moves the
 * game on. Here a tick happens exactly when the original would spin: the session generator
 * yields at RenderFrame's loops (one step() = one tick), the two VM loops run their ticks inline
 * (vm.js calls ext.VBlankISR = one whole tick). A script running with FrameDelay 0 never waits;
 * the original's timer interrupts it anyway - modelled as one tick after every `passesPerTick`
 * scheduler passes without one (the tests use the same rule on the original).
 */
import { createGalWorld, GAL_VARS, P, WP, NotTranscribed } from './world.js'
import { ProcessBobArrayEntries, StoreInputStateInContext, ResetSharedState, LoadIndexedResourceFile } from './vm.js'
import { createBobsContext } from '../bobs256/context.js'
import * as bobs from '../bobs256/index.js'
import { openFile, parseIFF } from '../l2/files.js'
import { driverCall, FanFare as L2FanFare, IntroPlayFX as L2IntroPlayFX } from '../l2/sound.js'

const u16 = (v) => v & 0xffff
const s16 = (v) => (v << 16) >> 16
const s8 = (v) => (v << 24) >> 24

export class GalRuntimeError extends Error {}

/** GAL shared-chunk variables used by the runtime (offsets relative to the chunk; asm/GAL.asm) */
export const GV = Object.freeze({
  ProcessArray: 0x000,
  BobArray: 0x641,
  PaletteColourCount: 0x647,
  IdPriorityList: 0x841,
  FrameDelay: 0x8c6,
  GalModeFlags: 0x8d3,
  DirtyRestoreFlag: 0x8d4,
  ScrollOffset: 0x8e3,
  SessionActiveFlag: 0x8e5,
  OldInt09Vector: 0x8e8, // offset, segment
  KeyBitmask: 0x8ec,
  LastKeyAscii: 0x8ee,
  KeyBitTable: 0x8ef, // 16 scan codes (0FFh = unused)
  ScanToAscii: 0x8ff, // XLAT table, index scan-1
  PageFlipPending: 0x954,
  SwapResult: 0x956,
  GalBobSystem: 0x958,
  BitmapOpenParams0: 0x1558,
  Bitmap0Handle: 0x1566, // the double-buffered display bitmap (A000:0 / A000:3E80)
  BitmapOpenParams1: 0x1568,
  Bitmap1Handle: 0x1576, // the background page (A000:7D00)
  WorldOpenParams0: 0x1578,
  World0Handle: 0x1586,
  WorldOpenParams1: 0x1588,
  World1Handle: 0x1596,
  WorldOpenParams2: 0x1598,
  World0HandleCopy: 0x159c,
  World2Handle: 0x15a6,
  FullScreenDrawParams: 0x15ba,
  SpriteDrawParams: 0x15cc, // w, h, +4, pitch, plane size, far pointer, colourAdd (+0Eh), isSprite
  BitmapCopyParams: 0x15de,
  DisplayPageOffsets: 0x15ee, // draw page, show page
  CellMapPtrs: 0x15f2, // draw page's cell map, show page's cell map
  CellMaps: 0x15f6,
  L2SITable: 0x1dc6, // segment, offset
  L2TITable: 0x1dca,
  L2PITable: 0x1dce,
  PtrScratch: 0x1dd2,
  WorkPalette: 0x1dd4,
  SavedPalette: 0x20d5,
  FontFileName: 0x23d6,
  FontBuffer: 0x23df, // offset, segment
  FontMemHandle: 0x23e3,
  FadeInProgress: 0x23e5,
  CrtcPort: 0x23e9,
  StatusPort: 0x23eb,
  SpriteBufHandle: 0x23f0,
  TextBufHandle: 0x23f2,
  PaletteBufHandle: 0x23f4,
  IffSpriteHandle: 0x23f6,
  IffSpriteOffset: 0x23f8,
  IffShapesOffset: 0x23fa,
  IffL2SFStart: 0x23fc,
  IffL2SAStart: 0x23fe,
  IffL2SIStart: 0x2400,
  IffTextOffset: 0x2402,
  IffL2TMStart: 0x2404,
  IffL2TIStart: 0x2406,
  IffPalOffset: 0x2408,
  IffL2PDStart: 0x240a,
  IffL2PIStart: 0x240c,
  IffSectionCount: 0x2414,
  FontOpenParams: 0x2516,
  FontHandle: 0x252c, // BOBFontOpen handle
  CharWidthTable: 0x252e,
  TextBox: 0x258e, // x, y, w, h
  TextAlignMode: 0x2596,
  TextWrapMode: 0x2597,
  Text2598: 0x2598,
  Text2599: 0x2599,
  TextLineWidth: 0x259a,
  TextLineBuffer: 0x259c,
  FontDrawParams: 0x25ec, // +2 pen x, +4 pen y, +6 colour, +8 far string
  TextOrigin: 0x2604, // x, y
  TextWorld: 0x2608,
})

/** GAL code offsets of the routines the runtime refers to by address */
export const GAL_RT_CODE = Object.freeze({
  KeyboardISR: 0x1052,
  VBlankISR: 0x1a64,
  BackgroundScreenFileNames: 0x1358,
  BobEntryTypeHandlerTable: 0x15ad,
  ConfiguredBufferTable: 0x1b26,
  CurrentIffFileNamePtr: 0x1bd7,
  GfxIffFileNames: 0x1bd9,
  TextControlCodeTable: 0x2261,
})

/** L2.RKO shared variables a gal() run touches (relative to L2's chunk; l2/layout.js, l2/mainloop.js) */
export const L2RT = Object.freeze({
  TimerTick: 0x4942,
  TickCounter: 0x4948,
  IsrBusy: 0x494a,
  PitPeriod: 0x494c,
  VBCallback1: 0x4b5c, // offset, segment
  VBCallback2: 0x4b60, // offset, segment (SetVBInterrupt stores CX, BX)
  IniSoundFX: 0x5bb7,
  MonoFlag: 0x5bb9,
  FxHandle: 0x5d2c,
  IntroDriver: 0x5d3e,
  IntroActive: 0x5d4c,
})
/** L2.RKO code offsets */
export const L2_RT_CODE = Object.freeze({ NullVBCallback: 0x243, FanFare: 0xc76, FanFareFXTable: 0xc85, IntroPlayFX: 0x465d })

// ===================================================================== machine-level models

/**
 * DOS as far as GAL, LOAD.RKO and the named calls use it: INT 21h AH=3Dh/3Fh/42h/3Eh on game
 * files (the lowest free handle from 5, as DOS hands them out; reads write linearly through the
 * far pointer), AH=35h/25h (a vector table, not the real IVT; unset vectors read 0:0 - "the
 * BIOS"), AH=06h DL=0FFh (direct console input: `keyQueue`, ZF = no key).
 */
export function createDos(readFile) {
  const files = new Map()
  const dos = {
    vectors: new Map(), // int -> {seg, off}
    keyQueue: [],
    files,
    opened: [],
    int21(mem, r) {
      switch (r.ah) {
        case 0x3d: {
          const data = readFile(r.name)
          dos.opened.push(r.name)
          if (!data) return { cf: 1, ax: 2 }
          let h = 5
          while (files.has(h)) h++
          files.set(h, { data, pos: 0 })
          return { cf: 0, ax: h }
        }
        case 0x3f: {
          const f = files.get(r.bx)
          if (!f) return { cf: 1, ax: 6 }
          const k = Math.max(0, Math.min(r.cx, f.data.length - f.pos))
          mem.set(f.data.subarray(f.pos, f.pos + k), ((r.ds & 0xffff) << 4) + (r.dx & 0xffff))
          f.pos += k
          return { cf: 0, ax: k }
        }
        case 0x42: {
          const f = files.get(r.bx)
          if (!f) return { cf: 1, ax: 6 }
          f.pos = [0, f.pos, f.data.length][r.al] + ((((r.cx & 0xffff) << 16) | (r.dx & 0xffff)) >>> 0)
          return { cf: 0, dx: f.pos >>> 16, ax: f.pos & 0xffff }
        }
        case 0x3e: files.delete(r.bx); return { cf: 0 }
        case 0x35: { const v = dos.vectors.get(r.al) ?? { seg: 0, off: 0 }; return { cf: 0, es: v.seg, bx: v.off } }
        case 0x25: dos.vectors.set(r.al, { seg: r.ds & 0xffff, off: r.dx & 0xffff }); return { cf: 0 }
        case 0x0c: // flush the type-ahead buffer, then function AL (ReSetKInterrupt: AL=6)
          dos.keyQueue.length = 0
          return r.al === 0x06 ? dos.int21(mem, { ...r, ah: 6 }) : {}
        case 0x06: {
          if ((r.dx & 0xff) !== 0xff) return {}
          const k = dos.keyQueue.shift()
          return k === undefined ? { zf: 1, al: 0 } : { zf: 0, al: k & 0xff }
        }
        default: throw new NotTranscribed(`INT 21h AH=${r.ah.toString(16)}`)
      }
    },
  }
  return dos
}

/**
 * A mouse driver (INT 33h) for injected input: position in driver units (the game's coordinate
 * x 2 horizontally, as in mode 13h; GAL halves both, StoreInputStateInContext 0x4CD), clamped to
 * the range set with fn 7/8. Fn 7/8 with min > max swap them (the Microsoft driver does; GAL's
 * ResetSharedState passes min 140h/0C8h, max 0), fn 4 sets the position (clamped), fn 3 returns
 * CX = x, DX = y, BX = buttons; fn 0Fh (mickey ratio) is accepted.
 */
export function createMouse() {
  const ms = {
    x: 0, y: 0, buttons: 0, xmin: 0, xmax: 639, ymin: 0, ymax: 199,
    clamp() {
      ms.x = Math.min(ms.xmax, Math.max(ms.xmin, ms.x))
      ms.y = Math.min(ms.ymax, Math.max(ms.ymin, ms.y))
    },
    /** injected state: x/y in driver units */
    set({ x, y, buttons } = {}) {
      if (x !== undefined) ms.x = x
      if (y !== undefined) ms.y = y
      if (buttons !== undefined) ms.buttons = buttons
      ms.clamp()
    },
    int33(r) {
      const sx = (v) => s16(v)
      switch (r.ax) {
        case 3: return { bx: ms.buttons & 0xffff, cx: ms.x & 0xffff, dx: ms.y & 0xffff }
        case 4: ms.x = sx(r.cx); ms.y = sx(r.dx); ms.clamp(); return {}
        case 7: { const a = sx(r.cx); const b = sx(r.dx); ms.xmin = Math.min(a, b); ms.xmax = Math.max(a, b); ms.clamp(); return {} }
        case 8: { const a = sx(r.cx); const b = sx(r.dx); ms.ymin = Math.min(a, b); ms.ymax = Math.max(a, b); ms.clamp(); return {} }
        default: return {}
      }
    },
  }
  return ms
}

// ===================================================================== the runtime

/**
 * @param {object} m   the flat machine (tools/src/game/l2/machine.js createSetupMachine)
 * @param {object} o
 * @param {object} o.hw              vga/hw.js model
 * @param {object} [o.publics]       named-call implementations by lower-case name
 *                                   (`fn(rt, {ds, si})`); fanfare and introplayfx are built in
 * @param {Array}  [o.driverLog]     sound-driver calls ({drv, ah, al}), as l2/sound.js logs them
 * @param {number} [o.passesPerTick] scheduler passes per timer tick when no wait comes (FrameDelay 0)
 * @param {(n: number, rt: object) => void} [o.onBeforeTick]  input injection hook, before tick n
 */
export function createGalRuntime(m, { hw, publics = {}, driverLog = [], passesPerTick = 16, onBeforeTick = null, dos = null, mouse = null } = {}) {
  const at = { GAL: m.at.GAL }
  for (const [k, v] of Object.entries(GAL_VARS)) at[k] = (m.at.GAL + v) & 0xffff
  const galSeg = m.codeSeg.GAL
  // the bound code segments (cs:[...] tables; GAL's LoadStyle writes into its own)
  const layout = { at, code: m.segment(galSeg) }
  const S = m.S
  const G = (off) => (at.GAL + off) & 0xffff
  const L = (off) => (m.at.L2 + off) & 0xffff
  const b = createBobsContext({ mem: m.mem, vga: hw, code: m.segment(m.codeSeg.BOBS256), sharedSeg: S, codeSeg: m.codeSeg.BOBS256 })
  const rt = {
    m, hw, b, at, G, L, S, galSeg,
    layout,
    dos: dos ?? createDos(m.readFile),
    mouse: mouse ?? createMouse(),
    publics: { fanfare: FanFare, introplayfx: IntroPlayFX, ...publics },
    driverLog,
    passesPerTick,
    onBeforeTick,
    /** ticks done so far (TimerISR calls) */
    tickCount: 0,
    passesSinceTick: 0,
    /** current port-60h byte (the keyboard controller) */
    scan: 0,
    /** bound GAL code bytes (relocations applied: tables with addresses) */
    gcs8: (off) => m.mem[(galSeg << 4) + (off & 0xffff)],
    gcs16: (off) => m.mem[(galSeg << 4) + (off & 0xffff)] | (m.mem[(galSeg << 4) + ((off + 1) & 0xffff)] << 8),
    cstrCode(off) { let s = ''; for (let k = off; rt.gcs8(k); k++) s += String.fromCharCode(rt.gcs8(k)); return s },
    out: (port, v, size = 1) => hw.out(port & 0xffff, v, size),
    openFile: (name) => openFile(m.readFile, name),
    /** LOAD.RKO ParseIFF; a file that does not open returns CF (0x5BF -> 0x622), no error */
    parseIFF: (name, handlers) => (m.readFile(name) ? (parseIFF(m.readFile, name, handlers), 0) : 1),
    inp(port, size = 1) {
      port &= 0xffff
      if (port === 0x60) { hw.log.push(['in', 0x60, size]); return rt.scan }
      return hw.in(port, size)
    },
  }
  rt.w = createGalWorld({ at, code: layout.code, sharedSeg: S, mem: m.mem, ext: makeExt(rt), maxIterations: 1e8 })
  rt.s8 = rt.w.rd8
  rt.s16 = rt.w.rd16
  rt.ws8 = rt.w.wr8
  rt.ws16 = rt.w.wr16
  return rt
}

/** kernel memory manager (l2/memory.js) with the kernel's CF contract */
const kAlloc = (rt, { bx, ax, dx }) => {
  const r = rt.m.kmem.alloc((((dx & 0xffff) << 16) | (ax & 0xffff)) >>> 0, bx)
  return r.ok ? { cf: 0, bx: r.handle, es: r.seg } : { cf: 1, ax: r.ax }
}
const kPointer = (rt, { bx, ax = 0, dx = 0 }) => {
  const r = rt.m.kmem.pointer(bx, (((dx & 0xffff) << 16) | (ax & 0xffff)) >>> 0)
  return r.ok ? { cf: 0, es: r.es, di: r.di } : { cf: 1, ax: r.ax }
}
const kFree = (rt, { bx }) => ({ cf: rt.m.kmem.free(bx) ? 1 : 0 })
/** JMPF ErrorHandler / MEMError: the game ends */
function fail(r, what) {
  if (r.cf) throw new GalRuntimeError(`${what} failed -> ErrorHandler`)
  return r
}

function makeExt(rt) {
  return {
    SetAttributeRegister: (w, r) => SetAttributeRegister(rt, r.bx),
    CheckPublic: (w, r) => CheckPublic(rt, r),
    CallFar: (w, r) => CallFar(rt, r),
    int33: (w, r) => rt.mouse.int33(r),
    int21: (w, r) => rt.dos.int21(rt.m.mem, r),
    BOBWorldOpen: (w, r) => ({ ...bobs.BOBWorldOpen(rt.b, r), cx: worldOpenCx(rt, r) }),
    BOBDraw: (w, r) => bobDraw(rt, r),
    CopyBackgroundRect: (w, r) => CopyBackgroundRect(rt, r),
    DrawTextString: (w, r) => DrawTextString(rt, { ...r, bp: r.bp ?? 0 }),
    ReadPaletteFromDac: (w, r) => ReadPaletteFromDac(rt, r),
    DrawBobEntry: (w, r) => DrawBobEntry(rt, r.di),
    RenderFrame: () => { throw new Error('RenderFrame runs through the session generator') },
    VBlankISR: () => timerTick(rt), // a busy-wait in the VM: the next timer tick
    AllocMem: (w, r) => kAlloc(rt, r),
    GetMemPointer: (w, r) => kPointer(rt, r),
    FreeMem: (w, r) => kFree(rt, r),
    ErrorHandler: () => { throw new GalRuntimeError('ErrorHandler') },
    ReadCRTPortInfo: () => ReadCRTPortInfo(rt),
    InstallKeyboardISR: () => InstallKeyboardISR(rt),
    RestoreKeyboardISR: () => RestoreKeyboardISR(rt),
    InitLevelSession: (w, r) => InitLevelSession(rt, r),
    FreeConfiguredBuffers: () => FreeConfiguredBuffers(rt),
  }
}

// ===================================================================== kernel publics / named calls

/** where the runtime's CheckPublic records live (unused low memory, beside the harness stubs) */
export const PUBLICS_SEG = 0x0520

/**
 * The L2.RKO code exports the shipped scripts name (GalOp_CallNamed): name -> L2 code offset.
 * The kernel's CheckPublic searches every bound module's publics; only these six are named by
 * any .GAL file (FRONTEND/SCRIPTS, INTRODAT/SCRIPTS).
 */
export const SCRIPT_PUBLICS = Object.freeze({
  fanfare: 0x0c76, // AWARD, MEDALS
  createsmallmap: 0x0ed3, // INFO
  getinput: 0x2482, // SAVE
  setsensitivity: 0x2ae1, // PREFS
  setjoyvalue: 0x2bd7, // JOYSTICK
  introplayfx: 0x465d, // the intro scripts
})

/**
 * The kernel's publics table as BindModule fills it (L2.EXE 0xDE5-0xE4A: one 8-byte record per
 * export, in each module's on-disk export order, modules in bind order AUTORUN, VGA, TEXT, LOAD,
 * PROCESS, L2, BOBS256, GAL after InitKernel's 15 kernel publics): PublicsCount [1C0Eh] = 15 +
 * 3 + 70 + 1 + 9 + 29 + 96 + 18 + 6 = 0F7h. ResolvePublicAddress (0x13BF-0x13CE) scans it with
 * `mov cx,[1C0Eh] ... loop`, so CheckPublic returns CX = PublicsCount - the record's index - the
 * CX GalOp_CallNamed hands the callee, and what the callee leaves where it does not write CX.
 * Per name (record index 15 + 3 + 70 + 1 + 9 + 29 + the L2 export index).
 */
export const PUBLICS_COUNT = 0xf7
export const SCRIPT_PUBLIC_CX = Object.freeze({
  fanfare: 0x78, // record 7Fh
  createsmallmap: 0x6f, // 88h
  getinput: 0x42, // 0B5h
  setsensitivity: 0x3d, // 0BAh
  setjoyvalue: 0x3b, // 0BCh
  introplayfx: 0x19, // 0DEh
})

/**
 * CheckPublic (kernel, L2.EXE 0x13FE): DS:SI = name -> CF clear and ES:DI = a record whose first
 * dword is the public's far address, CX = SCRIPT_PUBLIC_CX[name]. Not found: CF set, CX = 0 (both
 * failure exits leave CX at the end of a LOOP: CheckNameAlreadyRegistered 0x12D2 / its JCXZ on an
 * empty pool, ResolvePublicAddress 0x13CE). AX/BX (name id), DX (0), DI, ES are not reported: no
 * GAL code reads them after GalOp_CallNamed and no callee reads them on entry (README "CX"). The
 * record is written at PUBLICS_SEG:8*n (the tests' emulator side uses the same records).
 */
export function CheckPublic(rt, { ds, si }) {
  const { m } = rt
  let name = ''
  for (let k = 0; k < 64; k++) { const c = m.mem[((ds & 0xffff) << 4) + ((si + k) & 0xffff)]; if (!c) break; name += String.fromCharCode(c) }
  const names = Object.keys(SCRIPT_PUBLICS)
  const i = names.indexOf(name.toLowerCase())
  if (i < 0) return { cf: 1, cx: 0 }
  const di = 8 * i
  m.w16(PUBLICS_SEG, di, SCRIPT_PUBLICS[names[i]])
  m.w16(PUBLICS_SEG, di + 2, m.codeSeg.L2)
  return { cf: 0, es: PUBLICS_SEG, di, cx: SCRIPT_PUBLIC_CX[names[i]] }
}

/**
 * CALL FAR [ES:DI] of GalOp_CallNamed (DS:SI = the context block, CX = CheckPublic's): dispatch by
 * address. Returns what the implementation returns - `{ cx }` if the routine writes CX, nothing
 * (or `{}`) where it leaves CX alone (then GalOp_CallNamed keeps CheckPublic's): FanFare /
 * IntroPlayFX except after a digitized trigger, GetInput except in state 0.
 */
export function CallFar(rt, { cs, ip, ds, si, cx }) {
  const name = Object.keys(SCRIPT_PUBLICS).find((n) => SCRIPT_PUBLICS[n] === ip)
  if (cs !== rt.m.codeSeg.L2 || !name) throw new NotTranscribed(`named call to ${cs.toString(16)}:${ip.toString(16)}`)
  const f = rt.publics[name]
  if (!f) throw new NotTranscribed(`named call '${name}' (L2.RKO) has no implementation (createGalRuntime publics)`)
  return f(rt, { ds, si, cx })
}

/** sound ctx in the shape l2/sound.js takes */
const soundCtx = (rt) => ({ m: rt.m, driverLog: rt.driverLog })

/** FanFare (L2 0xC76, l2/sound.js): index = word DS:SI; `{ cx }` after a digitized trigger, else `{}` */
export function FanFare(rt, { ds, si }) { return L2FanFare(soundCtx(rt), rt.m.r16(ds, si)) }
/** IntroPlayFX (L2 0x465D, l2/sound.js): id = word DS:SI (DS = shared, as L2 passes it); CX as FanFare */
export function IntroPlayFX(rt, { ds, si }) { return L2IntroPlayFX(soundCtx(rt), rt.m.r16(ds, si)) }

// ===================================================================== keyboard

/** InstallKeyboardISR 0x1026: INT 21h AX=3509h -> OldInt09Vector, AX=2509h DS:DX = CS:1052h. */
export function InstallKeyboardISR(rt) {
  const v = rt.dos.int21(rt.m.mem, { ah: 0x35, al: 0x09 })
  rt.ws16(rt.G(GV.OldInt09Vector + 2), v.es)
  rt.ws16(rt.G(GV.OldInt09Vector), v.bx)
  rt.dos.int21(rt.m.mem, { ah: 0x25, al: 0x09, ds: rt.galSeg, dx: GAL_RT_CODE.KeyboardISR })
}

/** RestoreKeyboardISR 0x1046: INT 21h AX=2509h with DS:DX = OldInt09Vector. */
export function RestoreKeyboardISR(rt) {
  rt.dos.int21(rt.m.mem, { ah: 0x25, al: 0x09, ds: rt.s16(rt.G(GV.OldInt09Vector + 2)), dx: rt.s16(rt.G(GV.OldInt09Vector)) })
}

/**
 * KeyboardISR 0x1052 (INT 09h): scan code from port 60h, keyboard acknowledge through port 61h
 * (bit 7 pulsed), make code -> LastKeyAscii = ScanToAscii[scan-1] (8-bit index), break code ->
 * LastKeyAscii = 0; KeyBitmask bit i set/cleared for the first i with KeyBitTable[i] = scan & 7Fh
 * (0FFh entries skipped, 16 bits), EOI.
 */
export function KeyboardISR(rt) {
  const al = rt.inp(0x60) & 0xff
  const p61 = rt.inp(0x61) & 0xff
  rt.out(0x61, p61 | 0x80)
  rt.out(0x61, (p61 | 0x80) & 0x7f)
  const ah = al & 0x7f
  if (!(al & 0x80)) rt.ws8(rt.G(GV.LastKeyAscii), rt.s8(u16(rt.G(GV.ScanToAscii) + ((ah - 1) & 0xff))))
  else rt.ws8(rt.G(GV.LastKeyAscii), 0)
  let bx = rt.G(GV.KeyBitTable)
  for (let cx = 1; cx & 0xffff; cx <<= 1, bx = u16(bx + 1)) {
    const t = rt.s8(bx)
    if (t === 0xff || t !== ah) continue
    const km = rt.G(GV.KeyBitmask)
    rt.ws16(km, al & 0x80 ? rt.s16(km) & ~cx : rt.s16(km) | cx)
    break
  }
  rt.out(0x20, 0x20)
}

/**
 * A key event (scan code, bit 7 = release) as INT 09h: GAL's KeyboardISR when it is installed;
 * otherwise the BIOS (vector 0:0 in the DOS model, e.g. while SAVE.GAL's 'getinput' has switched
 * back to the original handler): a make code queues its ASCII (GAL's ScanToAscii table, a US
 * layout) for INT 21h AH=06h.
 */
export function keyboardIrq(rt, scan) {
  rt.scan = scan & 0xff
  const v = rt.dos.vectors.get(9)
  if (v && v.seg === rt.galSeg && v.off === GAL_RT_CODE.KeyboardISR) { KeyboardISR(rt); return }
  if (!v || (v.seg | v.off) === 0) { biosKey(rt.dos, rt.m.mem, (rt.S << 4) + rt.G(GV.ScanToAscii), scan); return }
  if (rt.onForeignKey) rt.onForeignKey(scan, v)
  else throw new NotTranscribed(`INT 09h handler ${v.seg.toString(16)}:${v.off.toString(16)}`)
}

/** the BIOS keyboard handler as the DOS model sees it (also used by the tests' emulator side) */
export function biosKey(dos, mem, tableLin, scan) {
  if (scan & 0x80) return
  const a = mem[tableLin + ((scan - 1) & 0xff)]
  if (a) dos.keyQueue.push(a)
}

// ===================================================================== VGA helpers

/** SetAttributeRegister 0x1000 (and its copy 0x216D): Attribute Controller register BL = BH. */
export function SetAttributeRegister(rt, bx) {
  let dx = rt.m.r16(0x40, 0x63)
  dx = (dx & 0xff00) | ((dx + 6) & 0xff)
  rt.inp(dx)
  const p = (dx & 0xff00) | 0xc0
  rt.out(p, bx & 0xff)
  rt.out(p, bx >> 8)
  rt.inp(dx)
  rt.out(p, 0x20)
}

/** ReadCRTPortInfo 0x1A4E: CrtcPort = BIOS 0040:0063, StatusPort = it with DL + 6. */
export function ReadCRTPortInfo(rt) {
  const dx = rt.m.r16(0x40, 0x63)
  rt.ws16(rt.G(GV.CrtcPort), dx)
  rt.ws16(rt.G(GV.StatusPort), (dx & 0xff00) | ((dx + 6) & 0xff))
}

/** UploadPaletteToDac 0x18CB: DS:SI -> CL colours (0 = 256) from colour CH to the DAC. */
export function UploadPaletteToDac(rt, si, cx) {
  rt.out(0x3c8, cx >> 8)
  let n = cx & 0xff || 0x100
  for (; n; n--) for (let k = 0; k < 3; k++) { rt.out(0x3c9, rt.s8(si)); si = u16(si + 1) }
  return si
}

/** ReadPaletteFromDac 0x18E9: CL colours (0 = 256) from colour CH to ES:DI. */
export function ReadPaletteFromDac(rt, { es, di, cx = 0 }) { // leaves CX = 0 (LOOP 0x1905)
  rt.out(0x3c7, (cx >> 8) & 0xff)
  let n = cx & 0xff || 0x100
  for (; n; n--) for (let k = 0; k < 3; k++) { rt.m.w8(es, di, rt.inp(0x3c9)); di = u16(di + 1) }
  return { di, cx: 0 }
}

// ===================================================================== session setup

/**
 * InitLevelSession 0x10B8 (BX = background index, CL = mode flags, DX = GfxIff index): font.dat
 * loaded twice into one AllocMem'd buffer, the BOB system (2 bitmaps, 3 worlds, 1 routine,
 * 1 font) with its bitmaps/worlds, page offsets, both cell maps dirty, the font, the background
 * screen, the IFF buffers and file (CL bit 0), the table pointers, WorkPalette = DAC, and
 * VBlankISR installed with SetVBInterrupt.
 */
export function InitLevelSession(rt, { bx, cl, dx, cx }) {
  const { G, m } = rt
  const regsCX = cx ?? cl
  rt.ws16(G(GV.PageFlipPending), 0)
  const name = cstrShared(rt, G(GV.FontFileName))
  const dos = (r) => rt.dos.int21(m.mem, r)
  let h = fail(dos({ ah: 0x3d, al: 0, name }), 'open font.dat').ax
  const mh = fail(kAlloc(rt, { bx: 2, ax: 0x4650, dx: 0 }), 'AllocMem').bx
  rt.ws16(G(GV.FontMemHandle), mh)
  const p = fail(kPointer(rt, { bx: mh, ax: 0, dx: 0 }), 'GetMemPointer')
  rt.ws16(G(GV.FontBuffer), p.di)
  rt.ws16(G(GV.FontBuffer + 2), p.es)
  fail(dos({ ah: 0x3f, bx: h, cx: 0x4650, ds: p.es, dx: p.di }), 'read font.dat')
  fail(dos({ ah: 0x3e, bx: h }), 'close')
  h = fail(dos({ ah: 0x3d, al: 0, name }), 'open font.dat').ax // 0x1123: the same file again
  fail(dos({ ah: 0x3f, bx: h, cx: 0x4650, ds: rt.s16(G(GV.FontBuffer + 2)), dx: rt.s16(G(GV.FontBuffer)) }), 'read font.dat')
  fail(dos({ ah: 0x3e, bx: h }), 'close')
  const sys = G(GV.GalBobSystem)
  bobs.BOBInit(rt.b, { si: sys, ax: 2, bx: 3, cx: 1, dx: 1 })
  let r = fail(bobs.BOBBitmapOpen(rt.b, { bx: sys, ax: 0, si: G(GV.BitmapOpenParams0) }), 'BOBBitmapOpen')
  rt.ws16(G(GV.Bitmap0Handle), r.ax); rt.ws16(G(GV.WorldOpenParams0 + 4), r.ax)
  r = fail(bobs.BOBWorldOpen(rt.b, { bx: sys, ax: 0, si: G(GV.WorldOpenParams0) }), 'BOBWorldOpen')
  rt.ws16(G(GV.World0HandleCopy), r.ax); rt.ws16(G(GV.World0Handle), r.ax)
  r = fail(bobs.BOBBitmapOpen(rt.b, { bx: sys, ax: 0, si: G(GV.BitmapOpenParams1) }), 'BOBBitmapOpen')
  rt.ws16(G(GV.Bitmap1Handle), r.ax); rt.ws16(G(GV.WorldOpenParams1 + 4), r.ax)
  r = fail(bobs.BOBWorldOpen(rt.b, { bx: sys, ax: 0, si: G(GV.WorldOpenParams1) }), 'BOBWorldOpen')
  rt.ws16(G(GV.World1Handle), r.ax)
  r = fail(bobs.BOBWorldOpen(rt.b, { bx: sys, ax: 0, si: G(GV.WorldOpenParams2) }), 'BOBWorldOpen')
  rt.ws16(G(GV.World2Handle), r.ax)
  rt.ws16(G(GV.DisplayPageOffsets), 0x3e80)
  rt.ws16(G(GV.DisplayPageOffsets + 2), 0)
  for (let i = 0; i < 0x7d0; i++) rt.ws8(G(GV.CellMaps) + i, 1)
  OpenFontResource(rt, { es: rt.s16(G(GV.FontBuffer + 2)), di: rt.s16(G(GV.FontBuffer)) })
  LoadAndDrawBitmapResource(rt, bx)
  if (rt.s8(G(GV.GalModeFlags)) & 1) {
    AllocConfiguredBuffers(rt, regsCX)
    LoadStyle(rt, dx)
  }
  let q = fail(kPointer(rt, { bx: rt.s16(G(GV.SpriteBufHandle)) }), 'GetMemPointer')
  rt.ws16(G(GV.PtrScratch), q.di)
  rt.ws16(G(GV.L2SITable), q.es); rt.ws16(G(GV.L2SITable + 2), rt.s16(G(GV.IffL2SIStart)))
  q = fail(kPointer(rt, { bx: rt.s16(G(GV.TextBufHandle)) }), 'GetMemPointer')
  rt.ws16(G(GV.PtrScratch), q.di)
  rt.ws16(G(GV.L2TITable), q.es); rt.ws16(G(GV.L2TITable + 2), rt.s16(G(GV.IffL2TIStart)))
  q = fail(kPointer(rt, { bx: rt.s16(G(GV.PaletteBufHandle)) }), 'GetMemPointer')
  rt.ws16(G(GV.PtrScratch), q.di)
  rt.ws16(G(GV.L2PITable), q.es); rt.ws16(G(GV.L2PITable + 2), rt.s16(G(GV.IffL2PIStart)))
  ReadPaletteFromDac(rt, { es: rt.S, di: G(GV.WorkPalette), cx: 0 })
  SetVBInterrupt(rt, { ax: GAL_RT_CODE.VBlankISR, dx: rt.galSeg, bx: 0, cx: 0 })
}

/** SetVBInterrupt (L2 0x266F): callback 1 = DX:AX, callback 2 = BX:CX. */
export function SetVBInterrupt(rt, { ax, dx, bx, cx }) {
  const L = rt.L
  rt.ws16(L(L2RT.VBCallback1), ax); rt.ws16(L(L2RT.VBCallback1 + 2), dx)
  rt.ws16(L(L2RT.VBCallback2), cx); rt.ws16(L(L2RT.VBCallback2 + 2), bx)
}

function cstrShared(rt, off) { let s = ''; for (let k = off; rt.s8(k); k = u16(k + 1)) s += String.fromCharCode(rt.s8(k)); return s }

/** name #n of a NUL-separated code table walked from `base - 1` (the `dec di / inc di` loops) */
function walkNames(rt, base, n, oneBased) {
  let di = base - 1
  for (let k = n; k !== (oneBased ? 1 : 0); k = u16(k - 1)) {
    do di = u16(di + 1); while (rt.gcs8(di) !== 0)
  }
  return u16(di + 1)
}

/**
 * LoadAndDrawBitmapResource 0x12B5 (BX = 1-based BackgroundScreenFileNames index, 0 = none):
 * OpenFile, AllocMem 0FA00h -> FullScreenDrawParams pixels, ReadBytes, CloseFile, BOBDraw with
 * the bitmap-1 handle as world (no clipping), FreeMem.
 */
export function LoadAndDrawBitmapResource(rt, bx) {
  const { G, m } = rt
  if (bx === 0) return
  const nameOff = walkNames(rt, GAL_RT_CODE.BackgroundScreenFileNames, bx, true)
  const file = rt.openFile(rt.cstrCode(nameOff))
  const mh = fail(kAlloc(rt, { bx: 2, ax: 0xfa00, dx: 0 }), 'AllocMem').bx
  const p = fail(kPointer(rt, { bx: mh, ax: 0, dx: 0 }), 'GetMemPointer')
  rt.ws16(G(GV.FullScreenDrawParams + 0x0a), p.di)
  rt.ws16(G(GV.FullScreenDrawParams + 0x0c), p.es)
  file.read(m.mem, 0xfa00, p.es, p.di)
  bobs.BOBDraw(rt.b, { bx: G(GV.GalBobSystem), ax: rt.s16(G(GV.Bitmap1Handle)), cx: 0, dx: 0, bp: 0, si: G(GV.FullScreenDrawParams) })
  fail(kFree(rt, { bx: mh }), 'FreeMem')
}

/** AllocConfiguredBuffers 0x1ACC (CX bit 7 = big sprite buffer) */
export function AllocConfiguredBuffers(rt, cx) {
  const { m } = rt
  for (let si = GAL_RT_CODE.ConfiguredBufferTable; (rt.gcs16(si) | rt.gcs16(si + 2)) !== 0; si += 8) {
    const r = fail(kAlloc(rt, { ax: rt.gcs16(si + 4), dx: rt.gcs16(si + 6), bx: 2 }), 'AllocMem')
    m.w16(rt.gcs16(si + 2), rt.gcs16(si), r.bx)
  }
  const big = cx & 0x80
  const r = fail(kAlloc(rt, { ax: big ? 0xe800 : 0x5800, dx: big ? 3 : 2, bx: 2 }), 'AllocMem')
  rt.ws16(rt.G(GV.SpriteBufHandle), r.bx)
}

/** FreeConfiguredBuffers 0x1B3E */
export function FreeConfiguredBuffers(rt) {
  const { m } = rt
  for (let si = GAL_RT_CODE.ConfiguredBufferTable; (rt.gcs16(si) | rt.gcs16(si + 2)) !== 0; si += 8) {
    fail(kFree(rt, { bx: m.r16(rt.gcs16(si + 2), rt.gcs16(si)) }), 'FreeMem')
  }
  fail(kFree(rt, { bx: rt.s16(rt.G(GV.SpriteBufHandle)) }), 'FreeMem')
}

/**
 * LoadStyle 0x1B74 (DX = GfxIffFileNames index, 0 = vstyle.dat): the name pointer is stored in
 * the code segment (CurrentIffFileNamePtr, cs:1BD7h - a write into GAL's own code), the IFF
 * load state is reset, then ParseIFF with IffSectionHandlerTable.
 */
export function LoadStyle(rt, dx) {
  const { G, m } = rt
  const di = walkNames(rt, GAL_RT_CODE.GfxIffFileNames, dx, false)
  m.w16(rt.galSeg, GAL_RT_CODE.CurrentIffFileNamePtr, di)
  for (const o of [0x23f8, 0x23fa, 0x23fc, 0x23fe, 0x2400, 0x2406, 0x2404, 0x2402, 0x240a, 0x240c, 0x2408]) rt.ws16(G(o), 0)
  rt.ws16(G(GV.IffSpriteHandle), rt.s16(G(GV.SpriteBufHandle)))
  const name = rt.cstrCode(rt.gcs16(GAL_RT_CODE.CurrentIffFileNamePtr))
  const H = (fn) => (f, len) => fn(rt, f, len)
  rt.parseIFF(name, {
    L2SS: H(LoadSpriteShapes), L2SF: H(LoadSpriteFrames), L2SA: H(IffLoad_L2SA), L2SI: H(IffLoad_L2SI),
    L2PD: H(IffLoad_L2PD), L2PI: H(IffLoad_L2PI), L2TM: H(IffLoad_L2TM), L2TI: H(IffLoad_L2TI),
  })
}

/**
 * The common head of the IFF section handlers: entry count -> IffSectionCount (ReadBytes 2 to
 * SS:2414h), size -= 2; `startVar` = running offset `offVar`, ES:DI = GetMemPointer(handle,
 * running offset) (MEMError on CF), running offset += low word of the size. Returns {es, di, count}.
 */
function iffHead(rt, f, len, handleVar, offVar, startVar) {
  const { G, m } = rt
  f.read(m.mem, 2, rt.S, G(GV.IffSectionCount))
  const size = (len - 2) >>> 0
  const ax = rt.s16(G(offVar))
  rt.ws16(G(startVar), ax)
  const p = fail(kPointer(rt, { bx: rt.s16(G(handleVar)), ax, dx: 0 }), 'GetMemPointer (MEMError)')
  rt.ws16(G(offVar), ax + (size & 0xffff))
  return { es: p.es, di: p.di, count: rt.s16(G(GV.IffSectionCount)) }
}

/** `loop` count: CX = 0 runs 65536 times */
const loops = (cx) => (cx & 0xffff) || 0x10000

/** packed entries (length word, then data over it): L2TM / L2PD */
function iffPacked(rt, f, len, handleVar, offVar, startVar) {
  const { m } = rt
  let { es, di, count } = iffHead(rt, f, len, handleVar, offVar, startVar)
  for (let n = loops(count); n; n--) {
    ;({ es, di } = f.read(m.mem, 2, es, di))
    di = u16(di - 2)
    const cx = m.r16(es, di)
    ;({ es, di } = f.read(m.mem, cx, es, di))
  }
}
/** plain word tables: L2TI / L2PI */
function iffWords(rt, f, len, handleVar, offVar, startVar, add) {
  const { m } = rt
  let { es, di, count } = iffHead(rt, f, len, handleVar, offVar, startVar)
  for (let n = loops(count); n; n--) {
    ;({ es, di } = f.read(m.mem, 2, es, di))
    if (add) m.w16(es, di - 2, m.r16(es, di - 2) + add())
  }
}

/** IffLoad_L2TM 0x1E1A */
export function IffLoad_L2TM(rt, f, len) { iffPacked(rt, f, len, GV.TextBufHandle, GV.IffTextOffset, GV.IffL2TMStart) }
/** IffLoad_L2TI 0x1E84 */
export function IffLoad_L2TI(rt, f, len) { iffWords(rt, f, len, GV.TextBufHandle, GV.IffTextOffset, GV.IffL2TIStart, null) }
/** IffLoad_L2PD 0x1EDD */
export function IffLoad_L2PD(rt, f, len) { iffPacked(rt, f, len, GV.PaletteBufHandle, GV.IffPalOffset, GV.IffL2PDStart) }
/** IffLoad_L2PI 0x1F47 */
export function IffLoad_L2PI(rt, f, len) { iffWords(rt, f, len, GV.PaletteBufHandle, GV.IffPalOffset, GV.IffL2PIStart, null) }
/** IffLoad_L2SI 0x20EA: entries += L2SA start */
export function IffLoad_L2SI(rt, f, len) { iffWords(rt, f, len, GV.IffSpriteHandle, GV.IffSpriteOffset, GV.IffL2SIStart, () => rt.s16(rt.G(GV.IffL2SAStart))) }

/** LoadSpriteShapes 0x1FA0: shapes from sprite-buffer offset 4000h, length prefixes dropped, ES:DI renormalised after each */
export function LoadSpriteShapes(rt, f, len) {
  const { G, m } = rt
  f.read(m.mem, 2, rt.S, G(GV.IffSectionCount))
  rt.ws16(G(GV.IffShapesOffset), 0x4000)
  const p = fail(kPointer(rt, { bx: rt.s16(G(GV.IffSpriteHandle)), ax: 0x4000, dx: 0 }), 'GetMemPointer (MEMError)')
  let { es, di } = p
  void len
  for (let n = loops(rt.s16(G(GV.IffSectionCount))); n; n--) {
    ;({ es, di } = f.read(m.mem, 2, es, di))
    di = u16(di - 2)
    const cx = m.r16(es, di)
    ;({ es, di } = f.read(m.mem, cx, es, di))
    es = u16(es + (di >> 4))
    di &= 0x0f
  }
}

/** LoadSpriteFrames 0x2015: 6-byte records, third word += ES + 400h */
export function LoadSpriteFrames(rt, f, len) {
  const { m } = rt
  let { es, di, count } = iffHead(rt, f, len, GV.IffSpriteHandle, GV.IffSpriteOffset, GV.IffL2SFStart)
  for (let n = loops(count); n; n--) {
    ;({ es, di } = f.read(m.mem, 6, es, di))
    m.w16(es, di - 2, m.r16(es, di - 2) + es + 0x400)
  }
}

/** IffLoad_L2SA 0x2077: per animation a count word, then that many frame words += L2SF start */
export function IffLoad_L2SA(rt, f, len) {
  const { m } = rt
  let { es, di, count } = iffHead(rt, f, len, GV.IffSpriteHandle, GV.IffSpriteOffset, GV.IffL2SAStart)
  for (let n = loops(count); n; n--) {
    ;({ es, di } = f.read(m.mem, 2, es, di))
    for (let k = loops(m.r16(es, di - 2)); k; k--) {
      ;({ es, di } = f.read(m.mem, 2, es, di))
      m.w16(es, di - 2, m.r16(es, di - 2) + rt.s16(rt.G(GV.IffL2SFStart)))
    }
  }
}

/** OpenFontResource 0x214C (ES:DI = font data): BOBFontOpen; CF -> overscan colour 1 */
export function OpenFontResource(rt, { es, di }) {
  const { G } = rt
  rt.ws16(G(GV.FontOpenParams + 0x0a), di)
  rt.ws16(G(GV.FontOpenParams + 0x0c), es)
  const r = bobs.BOBFontOpen(rt.b, { bx: G(GV.GalBobSystem), ax: 0, si: G(GV.FontOpenParams) })
  if (r.cf) SetAttributeRegister(rt, 0x0111)
  rt.ws16(G(GV.FontHandle), r.ax)
}

// ===================================================================== drawing

/**
 * CopyBackgroundRect 0x1503: BOBBitmapCopy bitmap 1 -> bitmap 0, same rectangle. Returns the CX
 * BOBBitmapCopy leaves (see bitmapCopyCx).
 */
export function CopyBackgroundRect(rt, { ax, bx, cx, dx }) {
  const { G } = rt
  const p = G(GV.BitmapCopyParams)
  rt.ws16(p, ax); rt.ws16(p + 2, bx); rt.ws16(p + 4, ax); rt.ws16(p + 6, bx); rt.ws16(p + 8, cx); rt.ws16(p + 0x0a, dx)
  const r = { bx: G(GV.GalBobSystem), ax: rt.s16(G(GV.Bitmap1Handle)), cx: rt.s16(G(GV.Bitmap0Handle)), si: p }
  const left = bitmapCopyCx(rt, r)
  bobs.BOBBitmapCopy(rt.b, r)
  return { cx: left }
}

// ------------------------------------------------- CX left by BOBS256 routines GAL calls
// bobs256/ transcribes what the routines do, not the registers they leave; GAL's SetTextColour
// passes CX on unset, so the leftovers of the BOBS256 calls the VM makes are derived here from
// the original's register flow (pure reads, evaluated before the call).

/**
 * CX left by BOBBitmapCopy (BOBS256 0x21B1): 0 once the copy ran (the row LOOP at 0x24E6);
 * when the clip leaves nothing (jmp 0x24E8), the axis's source coordinate as it was when that
 * axis began (sign clip, x 0x21E4-0x225A / y 0x22EA-0x2363), after the sign clip (the two
 * start-against-size tests, 0x2275/0x227C, 0x237D/0x2384), or that plus the size (the end
 * tests after `add cx,ax`, 0x2283/0x238B).
 */
export function bitmapCopyCx(rt, { bx, ax, cx, si }) {
  const b = rt.b
  const ds = rt.S // CopyBackgroundRect calls with DS = shared
  const p = (o) => b.r16(ds, u16(si + o))
  const f = { 0: p(4), 2: p(6), 4: p(0), 6: p(2), 8: p(8), 0x0a: p(0x0a) } // the frame, as BOBBitmapCopy pushes it
  const src = bobs.SlotAddressFromIndex(b, ds, bx, ax)
  const dst = bobs.SlotAddressFromIndex(b, ds, bx, cx)
  const g = (slot, o) => b.r16(ds, slot + o)
  for (const [oDst, oSrc, oSize, lim] of [[0, 4, 8, bobs.BM.w], [2, 6, 0x0a, bobs.BM.h]]) {
    const left = clipAxisCx(f, oDst, oSrc, oSize, g(src, lim), g(dst, lim))
    if (left !== null) return left
  }
  return 0
}

/** one axis of BOBBitmapCopy's clip (bobs256 clipAxis, with CX): null if something is left, else CX */
function clipAxisCx(f, oDst, oSrc, oSize, srcLim, dstLim) {
  const neg = (v) => (v & 0x8000) !== 0
  const gone = (v) => v === 0 || neg(v)
  let ax = f[oSize]
  let cx = f[oSrc]
  let dx = f[oDst]
  const cx0 = cx
  if (neg(cx)) {
    if (neg(dx)) {
      const si = u16(cx + ax)
      if (gone(si)) return cx0
      const di = u16(dx + ax)
      if (gone(di)) return cx0
      if (s16(si) > s16(di)) { f[oDst] = 0; f[oSrc] = u16(cx - dx); f[oSize] = di } else { f[oSrc] = 0; f[oDst] = u16(dx - cx); f[oSize] = si }
    } else {
      const si = u16(cx + ax)
      if (gone(si)) return cx0
      f[oSize] = si; f[oSrc] = 0; f[oDst] = u16(dx - cx)
    }
  } else if (neg(dx)) {
    const si = u16(dx + ax)
    if (gone(si)) return cx0
    f[oSize] = si; f[oSrc] = u16(cx - dx); f[oDst] = 0
  }
  ax = f[oSize]; cx = f[oSrc]; dx = f[oDst]
  let si = srcLim
  let di = dstLim
  if (!(s16(cx) < s16(si))) return cx
  if (!(s16(dx) < s16(di))) return cx
  cx = u16(cx + ax); dx = u16(dx + ax)
  if (s16(cx) > s16(si)) {
    if (s16(dx) > s16(di)) {
      si = u16(si - f[oSrc]); if (gone(si)) return cx
      di = u16(di - f[oDst]); if (gone(di)) return cx
      f[oSize] = s16(di) > s16(si) ? si : di
    } else {
      si = u16(si - f[oSrc]); if (gone(si)) return cx
      f[oSize] = si
    }
  } else if (s16(dx) > s16(di)) {
    di = u16(di - f[oDst]); if (gone(di)) return cx
    f[oSize] = di
  }
  return null
}

/**
 * CX left by BOBWorldOpen (BOBS256 0x136): AL = 2 (the only mode GAL's VM uses) ends in
 * CopyWorldOpenParamsIntoSlot, whose `pop cx` (0x1C4) leaves the params' width; AL > 2 returns
 * at once (CX as it was).
 */
export function worldOpenCx(rt, { ax, cx, si }) {
  const mode = ax & 0xff
  if (mode === 2) return rt.s16(u16(si + WP.w))
  if (mode > 2) return cx
  throw new NotTranscribed(`BOBWorldOpen AL=${mode}: leftover CX not modelled (GAL's VM only uses AL=2)`)
}

/**
 * RenderFrame 0x152C as a generator: yields where the original spins (TimerTick < FrameDelay,
 * PageFlipPending != 0) - the caller performs a timer tick per yield. Then dirty cells restored
 * (DirtyRestoreFlag), the visible BOBs drawn in IdPriorityList order, RequestPageFlip.
 */
export function* RenderFrame(rt) {
  const { G, L } = rt
  const cx = rt.s8(G(GV.FrameDelay))
  while (rt.s16(L(L2RT.TimerTick)) < cx) yield 'TimerTick' // 0x1533
  rt.ws16(L(L2RT.TimerTick), 0)
  while (rt.s16(G(GV.PageFlipPending)) !== 0) yield 'PageFlipPending' // 0x1540
  if (rt.s8(G(GV.DirtyRestoreFlag)) !== 0) RestoreDirtyCellsFromBackground(rt)
  let bx = G(GV.IdPriorityList)
  for (let n = 0x20; n; n--, bx = u16(bx + 1)) {
    const id = rt.s8(bx)
    if (id === 0xff) continue
    const di = u16(G(GV.BobArray) + (id << 4))
    if (rt.s8(di + 1) === 0) continue
    DrawBobEntry(rt, di)
  }
  RequestPageFlip(rt)
}

/** RequestPageFlip 0x1584: PageFlipPending = 1; while fading, WorkPalette -> DAC (PaletteColourCount colours) */
export function RequestPageFlip(rt) {
  const { G } = rt
  rt.ws16(G(GV.PageFlipPending), 1)
  if (rt.s8(G(GV.FadeInProgress)) !== 0) UploadPaletteToDac(rt, G(GV.WorkPalette), rt.s8(G(GV.PaletteColourCount)))
}

/**
 * DrawBobEntry 0x159E: CALL CS:[15ADh + (2*kind & 0FFh)]. Returns { cx } = the CX the handler
 * leaves (undefined: CX untouched - DrawBobNone / DrawBobUnusedType).
 */
export function DrawBobEntry(rt, di) {
  const kind = rt.s8(di + 2)
  const target = rt.gcs16(GAL_RT_CODE.BobEntryTypeHandlerTable + ((kind << 1) & 0xff))
  switch (target) {
    case 0x15cd: return { cx: DrawBobSprite(rt, di) }
    case 0x16d3: return { cx: DrawBobText(rt, di) }
    case 0x1765: return {} // DrawBobNone
    case 0x1766: DrawBobPaletteFade(rt, di); return { cx: 0 } // its last LOOP (0x183B)
    case 0x1909: return {} // DrawBobUnusedType
    default: throw new NotTranscribed(`DrawBobEntry: BOB kind ${kind} jumps to ${target.toString(16)}`)
  }
}

/** BOBDraw of SpriteDrawParams with BP = 1 (clip), colourAdd = the BOB's +0Dh byte; returns the CX BOBDraw leaves */
function drawSpriteParams(rt, di, ax, cx, dx) {
  const { G } = rt
  rt.ws16(G(GV.SpriteDrawParams + 0x0e), rt.s8(di + 0x0d))
  return bobDraw(rt, { bx: G(GV.GalBobSystem), ax, cx, dx, si: G(GV.SpriteDrawParams), bp: 1 }).cx
}

/**
 * BOBS256's BOBDraw, plus the CX it leaves (bobs256/ does not report it; derived from the
 * original's register flow, evaluated before the draw):
 *   - nothing visible (SnapshotDrawRect CF, 0x400): the clipped x SnapshotDrawRect returns;
 *   - width or height <= 0 after the clip (0x408-0x415): ComputeDestPlanarAddress's
 *     (x - world bmpX) >> 2 (0x50C, 0x526-0x528);
 *   - planar blit: 0 (the plane LOOP at 0x5F9);
 *   - L2SS sprite blit (isSprite != 0): 0. CH is exact: the row routines clear CH on entry
 *     (0x8F4 / 0xABB) and keep it 0, and when no plane is drawn CX is the top-clip row count
 *     SkipSpriteStreamRows leaves (0x713-0x741), whose high byte is 0 for any clip under 256
 *     rows. CL may differ (rows left when a plane's stream ends early) - it is never read:
 *     the scheduler reloads CL (0x457) before the next instruction can use CX.
 * SnapshotDrawRect is pure in its inputs (it only writes BobSystem fields from the parameters
 * and the world slot), so running it ahead of BOBDraw's own call changes nothing.
 */
export function bobDraw(rt, r) {
  const b = rt.b
  const ds = (r.ds ?? rt.S) & 0xffff // BOBDraw's DS (StampCtxImage: the context segment)
  const bx = r.bx & 0xffff
  const di = bobs.WorldSlotAddressFromIndex(b, ds, bx, r.ax)
  const snap = bobs.SnapshotDrawRect(b, { ds, bx, di, si: r.si & 0xffff, cx: r.cx & 0xffff, dx: r.dx & 0xffff, bp: r.bp & 0xffff })
  let cx = snap.cx
  if (!snap.cf) {
    const g = (o) => b.r16(ds, bx + o)
    const neg = (v) => v === 0 || (v & 0x8000) !== 0
    cx = u16(snap.cx - b.r16(ds, di + bobs.WS.bmpX)) >>> 2
    if (!neg(g(bobs.BS.drawW)) && !neg(g(bobs.BS.drawH))) cx = 0
  }
  return { ...bobs.BOBDraw(b, r), cx }
}

/** DrawBobSprite 0x15CD: type 0 - animation step, frame -> SpriteDrawParams, draw by draw mode. Returns the CX it leaves. */
export function DrawBobSprite(rt, di) {
  const { G, m } = rt
  let es = rt.s16(G(GV.L2SITable))
  const frame = () => rt.s16(di + 8)
  let restart = frame() === 0
  if (!restart) {
    if (rt.s8(di + 1) !== 2) { rt.ws16(di + 0x0a, rt.s16(di + 0x0a) - 1); rt.ws16(di + 8, frame() + 2) }
    if (rt.s16(di + 0x0a) === 0) { rt.ws16(di + 8, 0); restart = true }
  }
  if (restart) { // 0x15F1
    let bx = u16(2 * rt.s8(di + 0x0c) + rt.s16(G(GV.L2SITable + 2)))
    bx = m.r16(es, bx)
    if (rt.s16(di + 0x0a) === 0) rt.ws16(di + 0x0a, m.r16(es, bx))
    rt.ws16(di + 8, u16(bx + 2))
  }
  let si = m.r16(es, frame()) // 0x1610
  let cx = m.r16(es, si)
  let dx = m.r16(es, si + 2)
  es = m.r16(es, si + 4)
  const sp = G(GV.SpriteDrawParams)
  const wpx = m.r16(es, 0)
  rt.ws16(sp, wpx)
  const q = wpx >> 2
  rt.ws16(sp + 6, q)
  const h = m.r16(es, 2)
  rt.ws16(sp + 2, h)
  rt.ws16(sp + 8, Math.imul(q, h) & 0xffff)
  rt.ws16(sp + 0x0a, 0)
  rt.ws16(sp + 0x0c, es)
  cx = u16(cx + rt.s16(di + 3))
  dx = u16(dx + rt.s16(di + 5))
  const px = cx
  const py = dx
  si = rt.s16(sp)
  let bp = rt.s16(sp + 2)
  const mode = rt.s8(di + 7)
  if (mode === 3) return drawSpriteParams(rt, di, rt.s16(G(GV.World0Handle)), px, py)
  if (mode === 2) {
    cx = u16(-rt.s16(G(GV.WorldOpenParams2 + 6)))
    dx = u16(-rt.s16(G(GV.WorldOpenParams2 + 8)))
    si = rt.s16(G(GV.WorldOpenParams2))
    bp = rt.s16(G(GV.WorldOpenParams2 + 2))
  }
  if (MarkSpriteRectDirty(rt, cx, dx, si, bp)) return px // 0x16D0: pop cx
  if (mode === 2) return drawSpriteParams(rt, di, rt.s16(G(GV.World2Handle)), px, py)
  if (mode !== 0) drawSpriteParams(rt, di, rt.s16(G(GV.World1Handle)), px, py)
  return drawSpriteParams(rt, di, rt.s16(G(GV.World0Handle)), px, py)
}

/** DrawBobText 0x16D3: type 1 - L2TM message [DI+8] at the BOB position, dirty box 9*chars x (10*lines+2). Returns the CX it leaves. */
export function DrawBobText(rt, di) {
  const { G, m } = rt
  const si = u16(u16(rt.s16(di + 8) << 1) + rt.s16(G(GV.L2TITable + 2)))
  const mode = rt.s8(di + 7)
  const world = mode === 1 ? rt.s16(G(GV.World1Handle)) : mode === 2 ? rt.s16(G(GV.World2Handle)) : rt.s16(G(GV.World0Handle))
  const ax = rt.s16(di + 3)
  const bx = rt.s16(di + 5)
  const arg = rt.s16(di + 0x0a)
  const es = rt.s16(G(GV.L2TITable))
  let p = m.r16(es, si)
  let chars = 0
  let lines = 1
  while (m.r8(es, p) !== 0) {
    chars = u16(chars + 1)
    p = u16(p + 1)
    if (m.r8(es, p) === 0x0d) lines = u16(lines + 1)
  }
  const bp = u16(Math.imul(lines, 10) + 2)
  const w = Math.imul(chars, 9) & 0xffff
  if (mode !== 3 && MarkSpriteRectDirty(rt, ax, bx, w, bp)) return world // 0x1750: pop cx
  return DrawTextString(rt, { es, si: m.r16(es, si), ax, bx, cx: world, bp: arg }).cx
}

/** DrawBobPaletteFade 0x1766: type 3 - WorkPalette 2 steps per frame towards L2PD palette [DI+3] */
export function DrawBobPaletteFade(rt, di) {
  const { G, m } = rt
  const count3 = () => { const c = rt.s8(G(GV.PaletteColourCount)) || 0x100; return c * 3 }
  if (rt.s16(di + 3) !== 0xffff) {
    ReadPaletteFromDac(rt, { es: rt.S, di: G(GV.SavedPalette), cx: 0 })
    rt.ws8(G(GV.FadeInProgress), 1)
    rt.ws8(di + 5, 0x20)
    const bx = u16(rt.s16(di + 3) << 1)
    const seg = rt.s16(G(GV.L2PITable))
    let src = m.r16(seg, u16(bx + rt.s16(G(GV.L2PITable + 2))))
    let dst = G(GV.SavedPalette)
    for (let n = count3(); n; n--) { rt.ws8(dst, m.r8(seg, src)); dst = u16(dst + 1); src = u16(src + 1) }
    if (rt.s16(rt.L(L2RT.MonoFlag)) !== 0) {
      let s = G(GV.SavedPalette)
      for (let n = 0x100; n; n--, s = u16(s + 3)) {
        const v = (((rt.s8(s) * 0x4c + rt.s8(s + 1) * 0x97 + rt.s8(s + 2) * 0x1c) & 0xffff) >> 8) & 0x3f
        rt.ws8(s, v); rt.ws8(s + 1, v); rt.ws8(s + 2, v)
      }
    }
    rt.ws16(di + 3, 0xffff)
  }
  let bx = G(GV.WorkPalette)
  let si = G(GV.SavedPalette)
  let dx = 0
  for (let n = count3(); n; n--, bx = u16(bx + 1), si = u16(si + 1)) {
    const al = (rt.s8(si) - rt.s8(bx)) & 0xff
    if (al === 0) continue
    const cur = rt.s8(bx)
    if (al & 0x80) { rt.ws8(bx, cur - (al === 0xff ? 1 : 2)); dx++ } else { rt.ws8(bx, cur + (al === 1 ? 1 : 2)); dx++ }
  }
  if (dx === 0) { rt.ws8(G(GV.FadeInProgress), 0); rt.ws8(di + 1, 0) }
}

/**
 * MarkSpriteRectDirty 0x184C (CX/DX = x/y, SI/BP = w/h pixels): returns CF (true = entirely off
 * screen). Ends rounded up to the next multiple of 8 (+8 even when aligned), cells = >> 3 (x/y
 * arithmetic, w/h logical), width clamped to 40 (signed), ClipCellRectToScreen, FillRectInByteMap.
 */
export function MarkSpriteRectDirty(rt, cx, dx, si, bp) {
  const end = (a) => (u16(a) & 0xfff8) + 8
  let ax = u16(dx + bp)
  bp = u16(end(ax) - (dx & 0xfff8))
  ax = u16(cx + si)
  si = u16(end(ax) - (cx & 0xfff8))
  cx = u16(s16(cx) >> 3)
  dx = u16(s16(dx) >> 3)
  si >>= 3
  if (s16(si) > 0x28) si = 0x28
  bp >>= 3
  const c = ClipCellRectToScreen(cx, dx, si, bp)
  if (c.cf) return true
  FillRectInByteMap(rt, c)
  return false
}

/** ClipCellRectToScreen 0x190A: clip to 40 x 25 cells; a start <= 0 is clamped and the far edge left alone */
export function ClipCellRectToScreen(cx, dx, si, bp) {
  si = u16(si + cx)
  bp = u16(bp + dx)
  if (0 < s16(cx)) { if (!(0x28 >= s16(si))) si = 0x28 } else { if (0 >= s16(si)) return { cf: true }; cx = 0 }
  if (0 < s16(dx)) { if (!(0x19 >= s16(bp))) bp = 0x19 } else { if (0 >= s16(bp)) return { cf: true }; dx = 0 }
  si = u16(si - cx)
  if (si === 0 || (si & 0x8000)) return { cf: true }
  bp = u16(bp - dx)
  if (bp === 0 || (bp & 0x8000)) return { cf: true }
  return { cf: false, cx, dx, si, bp }
}

/** FillRectInByteMap 0x195A: BP rows of SI bytes = 1 at CellMapPtrs[0] + 40*y + x */
export function FillRectInByteMap(rt, { cx, dx, si, bp }) {
  let di = u16(rt.s16(rt.G(GV.CellMapPtrs)) + Math.imul(0x28, dx) + cx)
  for (let r = bp; r; r--, di = u16(di + 0x28)) for (let k = 0; k < si; k++) rt.ws8(di + k, 1)
}

/**
 * RestoreDirtyCellsFromBackground 0x197B: latch copy (Map Mask 0Fh, write mode 1) of every run
 * of dirty cells from the background page (A000:7D00) to the draw page. The REPNE/REPE SCASB
 * scan copies one cell past a run that ends before the row end (the REPE stops after the first
 * clean cell and the count includes it). Then the map is cleared.
 */
export function RestoreDirtyCellsFromBackground(rt) {
  const { G, b } = rt
  rt.out(0x3c4, 0x0f02, 2)
  rt.out(0x3ce, 0x4105, 2)
  let si = 0x7d00
  let bx = rt.s16(G(GV.DisplayPageOffsets))
  let di = rt.s16(G(GV.CellMapPtrs))
  for (let row = 0x19; row; row--, si = u16(si + 0x280), bx = u16(bx + 0x280)) {
    let cx = 0x28
    for (;;) {
      // REPNE SCASB for 1
      let found = false
      while (cx) { cx--; const v = rt.s8(di); di = u16(di + 1); if (v === 1) { found = true; break } }
      if (!found) break
      const before = cx
      // REPE SCASB while 1
      while (cx) { cx--; const v = rt.s8(di); di = u16(di + 1); if (v !== 1) break }
      const dxN = u16(before + 1)
      const ax = u16(2 * u16(0x28 - dxN))
      let d = u16(bx + ax)
      let s = u16(si + ax)
      const n = u16(dxN - cx)
      const step = u16(0x50 - 2 * n)
      for (let line = 0; line < 8; line++) {
        for (let k = n; k; k--) for (let t = 0; t < 2; t++) { b.w8(0xa000, d, b.r8(0xa000, s)); d = u16(d + 1); s = u16(s + 1) }
        d = u16(d + step); s = u16(s + step)
      }
      if (cx === 0) break
    }
  }
  di = rt.s16(G(GV.CellMapPtrs))
  for (let i = 0; i < 0x3e8; i++) rt.ws8(di + i, 0)
}

// ===================================================================== page flip / timer

/**
 * VBlankISR 0x1A64 (timer callback): with PageFlipPending set and SessionActiveFlag set, swap the
 * display bitmap's pages (BOBBitmapSwap -> [956h]), DisplayPageOffsets and CellMapPtrs, program
 * the new show page; PageFlipPending = 0.
 */
export function VBlankISR(rt) {
  const { G } = rt
  if (rt.s16(G(GV.PageFlipPending)) === 0) return
  if (rt.s8(G(GV.SessionActiveFlag)) !== 0) {
    const r = bobs.BOBBitmapSwap(rt.b, { bx: G(GV.GalBobSystem), ax: rt.s16(G(GV.Bitmap0Handle)) })
    rt.ws16(G(GV.SwapResult), r.ax)
    const a = rt.s16(G(GV.DisplayPageOffsets))
    rt.ws16(G(GV.DisplayPageOffsets), rt.s16(G(GV.DisplayPageOffsets + 2)))
    rt.ws16(G(GV.DisplayPageOffsets + 2), a)
    const c = rt.s16(G(GV.CellMapPtrs + 2))
    rt.ws16(G(GV.CellMapPtrs + 2), rt.s16(G(GV.CellMapPtrs)))
    rt.ws16(G(GV.CellMapPtrs), c)
    FlipDisplayStartAddress(rt, rt.s16(G(GV.DisplayPageOffsets + 2)))
  }
  rt.ws16(G(GV.PageFlipPending), 0)
}

/** FlipDisplayStartAddress 0x1AAA: CRTC 0Ch/0Dh = AX + ScrollOffset, Attribute 13h (panning) = 0 */
export function FlipDisplayStartAddress(rt, ax) {
  const { G } = rt
  ax = u16(ax + rt.s16(G(GV.ScrollOffset)))
  const dx = rt.s16(G(GV.CrtcPort))
  rt.out(dx, (ax & 0xff00) | 0x0c, 2)
  rt.out(dx, ((ax & 0xff) << 8) | 0x0d, 2)
  rt.out(0x3c0, 0x33)
  rt.out(0x3c0, 0)
}

/** a timer callback (SetVBInterrupt far pointer) */
function callVB(rt, ptr) {
  const off = rt.s16(rt.L(ptr))
  const seg = rt.s16(rt.L(ptr + 2))
  if ((off | seg) === 0) return
  if (seg === rt.galSeg && off === GAL_RT_CODE.VBlankISR) return VBlankISR(rt)
  if (seg === rt.m.codeSeg.L2 && off === L2_RT_CODE.NullVBCallback) return undefined
  if (rt.onForeignVB) return rt.onForeignVB(seg, off)
  throw new NotTranscribed(`timer callback ${seg.toString(16)}:${off.toString(16)}`)
}

/**
 * TimerISR (L2 0x26B0, INT 08h, once per display frame): callback 1, TimerTick++, the PIT
 * re-sync to the vertical retrace (port I/O: 43h/40h, a 3DAh poll for bit 3), callback 2,
 * SoundDriverTick (AH=3 to the music or intro driver), tick counter++, EOI. The old INT 08h
 * handler (chained every 4th tick) is the BIOS's; the saved SS:SP (L2+4958h) and the private
 * stack are not reproduced. `onBeforeTick` (input injection) runs first.
 */
export function timerTick(rt) {
  const { L } = rt
  rt.onBeforeTick?.(rt.tickCount, rt)
  rt.tickCount++
  rt.passesSinceTick = 0
  if (rt.s16(L(L2RT.IsrBusy)) !== 0) { rt.out(0x20, 0x20); return }
  rt.ws16(L(L2RT.IsrBusy), 1)
  callVB(rt, L2RT.VBCallback1)
  rt.ws16(L(L2RT.TimerTick), rt.s16(L(L2RT.TimerTick)) + 1)
  rt.out(0x43, 0x34); rt.out(0x40, 0); rt.out(0x40, 0)
  const crt = rt.s16(u16(rt.m.at.BIOS + 2)) // VGA.RKO's BIOS record +2: the CRTC port InitVGA found
  const st = (crt & 0xff00) | ((crt + 6) & 0xff)
  while (!(rt.inp(st) & 8));
  const cx = rt.s16(L(L2RT.PitPeriod))
  rt.out(0x43, 0x34); rt.out(0x40, cx & 0xff); rt.out(0x40, cx >> 8)
  callVB(rt, L2RT.VBCallback2)
  driverCall(soundCtx(rt), rt.s16(L(L2RT.IntroActive)) === 0xff ? 'intro' : 'music', 0x0300)
  rt.ws16(L(L2RT.TickCounter), rt.s16(L(L2RT.TickCounter)) + 1)
  rt.ws16(L(L2RT.IsrBusy), 0)
  rt.out(0x20, 0x20)
}

// ===================================================================== text

/**
 * DrawTextString 0x2196 (ES:SI string, AX/BX origin, CX world handle, BP BOBFontDraw argument
 * pointer): word-wrapped, aligned text through FlushTextLine/BOBFontDraw. Control codes < 20h
 * (signed compare: bytes >= 80h too) jump through TextControlCodeTable without a bound check;
 * targets outside the 14 handlers are not transcribed (the shipped texts do not reach them).
 * Returns { cx: 0 }: every string ends in control 0 -> FlushTextLine, whose LOOP clears CX.
 */
export function DrawTextString(rt, { es, si, ax, bx, cx, bp = 0 }) {
  const { G, m } = rt
  const v16 = (o) => rt.s16(G(o))
  const set16 = (o, x) => rt.ws16(G(o), x)
  set16(GV.TextOrigin, ax); set16(GV.TextOrigin + 2, bx); set16(GV.TextWorld, cx)
  set16(GV.TextLineWidth, 0)
  set16(GV.FontDrawParams + 2, 0); set16(GV.FontDrawParams + 4, 0)
  rt.ws8(G(GV.TextWrapMode), 9); rt.ws8(G(GV.Text2598), 0x0c); rt.ws8(G(GV.Text2599), 3)
  const st = { es, si, di: G(GV.TextLineBuffer), bp }
  const mode = rt.s8(G(GV.TextAlignMode))
  let label = mode === 5 ? 'ctl5' : mode === 6 ? 'ctl6' : 'main'
  const word = () => { const v = m.r16(st.es, st.si); st.si = u16(st.si + 2); return v }
  const afterNewline = () => { const a = rt.s8(G(GV.TextAlignMode)); return a === 4 ? 'ctl4' : a === 5 ? 'ctl5' : 'ctl6' }
  for (let guard = 0; ; guard++) {
    if (guard > 1e6) throw new Error('DrawTextString: runaway string')
    switch (label) {
      case 'main': { // 0x21D9
        const al = m.r8(st.es, st.si)
        st.si = u16(st.si + 1)
        if (s8(al) < 0x20) { label = controlTarget(rt, al); break }
        rt.ws8(st.di, al)
        st.di = u16(st.di + 1)
        const wdt = rt.s8(u16(G(GV.CharWidthTable) + ((al - 0x20) & 0xff)))
        set16(GV.TextLineWidth, v16(GV.TextLineWidth) + wdt)
        if (rt.s8(G(GV.TextWrapMode)) !== 0x0a && m.r8(st.es, st.si) !== 0x20) break
        // 0x2200
        const save = st.si
        let w = MeasureTextWord(rt, st)
        st.si = save
        w = u16(w + v16(GV.TextLineWidth))
        if (s16(w) <= s16(v16(GV.TextBox) + v16(GV.TextBox + 4))) break
        if (rt.s8(G(GV.TextWrapMode)) === 9) st.si = u16(st.si + 1)
        FlushTextLine(rt, st)
        set16(GV.FontDrawParams + 4, v16(GV.FontDrawParams + 4) + 0x0c)
        label = afterNewline()
        break
      }
      case 'end': FlushTextLine(rt, st); return { cx: 0 } // 0x227D (FlushTextLine's LOOP leaves CX = 0)
      case 'ctl1': { const x = word(); set16(GV.FontDrawParams + 2, x); set16(GV.TextLineWidth, x); set16(GV.FontDrawParams + 4, word()); label = 'main'; break }
      case 'ctl2': rt.ws8(G(GV.Text2599), 2); label = 'main'; break
      case 'ctl3': rt.ws8(G(GV.Text2599), 3); label = 'main'; break
      case 'ctl4': // 0x22A7
        rt.ws8(G(GV.TextAlignMode), 4)
        set16(GV.FontDrawParams + 2, v16(GV.TextBox)); set16(GV.TextLineWidth, v16(GV.TextBox))
        label = 'main'
        break
      case 'ctl5': case 'ctl6': { // 0x22B8 / 0x2305
        const save = st.si
        let ax2 = 0
        let dx = 0
        for (;;) {
          rt.ws8(G(GV.TextAlignMode), label === 'ctl5' ? 5 : 6)
          dx = u16(dx + MeasureTextWord(rt, st))
          if (s16(dx) >= s16(v16(GV.TextBox + 4))) break
          const c = m.r8(st.es, st.si)
          if (c === 0 || c === 0x0d) { ax2 = dx; break }
          if (s8(c) < 0x20) break
          ax2 = dx
        }
        st.si = save
        let x = u16(v16(GV.TextBox + 4) - ax2)
        if (label === 'ctl5') x >>= 1
        x = u16(x + v16(GV.TextBox))
        set16(GV.FontDrawParams + 2, x); set16(GV.TextLineWidth, x)
        label = 'main'
        break
      }
      case 'ctl7': // 0x2350
        set16(GV.TextBox, word()); set16(GV.TextBox + 2, word()); set16(GV.TextBox + 4, word()); set16(GV.TextBox + 6, word())
        set16(GV.FontDrawParams + 2, 0); set16(GV.FontDrawParams + 4, 0)
        label = 'main'
        break
      case 'ctl8': set16(GV.FontDrawParams + 6, word()); label = 'main'; break
      case 'ctl9': rt.ws8(G(GV.TextWrapMode), 9); label = 'main'; break
      case 'ctlA': rt.ws8(G(GV.TextWrapMode), 0x0a); label = 'main'; break
      case 'ctlB': rt.ws8(G(GV.Text2598), 0x0b); label = 'main'; break
      case 'ctlC': rt.ws8(G(GV.Text2598), 0x0c); label = 'main'; break
      case 'ctlD': // 0x23AA
        FlushTextLine(rt, st)
        set16(GV.FontDrawParams + 4, v16(GV.FontDrawParams + 4) + 0x0c)
        label = afterNewline()
        break
      default: throw new Error(label)
    }
  }
}

const CONTROL_TARGETS = new Map([[0x227d, 'end'], [0x2281, 'ctl1'], [0x2297, 'ctl2'], [0x229f, 'ctl3'], [0x22a7, 'ctl4'], [0x22b8, 'ctl5'], [0x2305, 'ctl6'], [0x2350, 'ctl7'], [0x237f, 'ctl8'], [0x238a, 'ctl9'], [0x2392, 'ctlA'], [0x239a, 'ctlB'], [0x23a2, 'ctlC'], [0x23aa, 'ctlD']])
function controlTarget(rt, al) {
  const t = rt.gcs16(GAL_RT_CODE.TextControlCodeTable + ((al * 2) & 0xffff))
  const l = CONTROL_TARGETS.get(t)
  if (!l) throw new NotTranscribed(`DrawTextString: control byte ${al.toString(16)} jumps to ${t.toString(16)} (past TextControlCodeTable)`)
  return l
}

/**
 * MeasureTextWord 0x241D: CharWidthTable widths of the character at ES:SI ((c - 20h) & 0FFh) and,
 * in wrap mode 9, of the following ones while 20h < c (signed); SI is left after them.
 */
export function MeasureTextWord(rt, st) {
  const { G, m } = rt
  let cx = 0
  let al = m.r8(st.es, st.si)
  for (;;) {
    cx = u16(cx + rt.s8(u16(G(GV.CharWidthTable) + ((al - 0x20) & 0xff))))
    st.si = u16(st.si + 1)
    al = m.r8(st.es, st.si)
    if (s8(al) <= 0x20) return cx
    if (rt.s8(G(GV.TextWrapMode)) !== 9) return cx
  }
}

/**
 * FlushTextLine 0x23D0: pen += TextOrigin (+ TextBox y for y), BOBFontDraw(BX = GalBobSystem,
 * AX = FontHandle, CX = TextWorld, SI = FontDrawParams, BP = argument pointer), y adjustment
 * undone (the x one stays), line buffer zeroed (28h words), DI = line buffer.
 */
export function FlushTextLine(rt, st) {
  const { G } = rt
  const add = (o, v) => rt.ws16(G(o), rt.s16(G(o)) + v)
  add(GV.FontDrawParams + 2, rt.s16(G(GV.TextOrigin)))
  add(GV.FontDrawParams + 4, rt.s16(G(GV.TextOrigin + 2)))
  add(GV.FontDrawParams + 4, rt.s16(G(GV.TextBox + 2)))
  bobs.BOBFontDraw(rt.b, { bx: G(GV.GalBobSystem), ax: rt.s16(G(GV.FontHandle)), cx: rt.s16(G(GV.TextWorld)), si: G(GV.FontDrawParams), bp: st.bp, es: st.es })
  add(GV.FontDrawParams + 4, -rt.s16(G(GV.TextOrigin + 2)))
  add(GV.FontDrawParams + 4, -rt.s16(G(GV.TextBox + 2)))
  for (let i = 0; i < 0x50; i++) rt.ws8(G(GV.TextLineBuffer) + i, 0)
  st.di = G(GV.TextLineBuffer)
}

// ===================================================================== the session

/**
 * gal 0x39E as a resumable session (generator): yields 'tick' whenever the original would spin
 * waiting for the timer. Returns {cf} (1 = aborted with Escape). See vm.js gal() for the
 * straight transcription; this one differs only in the yields.
 *
 * Yield values: RenderFrame's 'TimerTick' / 'PageFlipPending' and 'budget' wait for the next
 * timer tick (the caller does one, then resumes). 'inline': the passes since the last resume
 * already took INLINE_TICKS (2) or more ticks inside the VM (GalOpFFFFF_DrawOwnBobNow / WaitFlip
 * spin on PageFlipPending, each spin one tick through ext.VBlankISR) - the caller resumes
 * WITHOUT a tick, so timing is the original's, but control (and the next input) returns between
 * passes. A single inline tick does not end the step: the input then lands where it did before
 * (MENU.GAL's hover after its SetMousePos at tick 141 depends on that with a pointer that never
 * moves, runtime-api.test.js). Without it a script whose every pass waits
 * in the VM (PRACTICE.GAL's skill-select loop, 0x54C-0x5C7: two DrawOwnBobNow per pass, frame
 * delay 0) would never give the caller back control - no new input, an endless step.
 */
const INLINE_TICKS = 2

export function* galSession(rt, { ax, bx, cx, dx, es, di }) {
  const { w, G } = rt
  const at = w.at
  const cl = cx & 0xff
  w.wr8(at.GalModeFlags, cl)
  w.wr8(at.GalAbortFlag, 0)
  w.wr16(at.GalContextSeg, es)
  w.wr16(at.GalContextOff, di)
  ReadCRTPortInfo(rt)
  w.wr8(at.LastKeyAscii, 0)
  InstallKeyboardISR(rt)
  InitLevelSession(rt, { bx, cl: w.rd8(at.GalModeFlags), cx: (cx & 0xff00) | w.rd8(at.GalModeFlags), dx })
  ResetSharedState(w)
  LoadIndexedResourceFile(w, ax)
  // ProcessBobArray 0x41D
  let resumedAt = rt.tickCount
  for (;;) {
    w.wr16(at.CurrentBobEntryPtr, at.BobArray)
    if (w.rd8(at.ProcessArray + P.state) === 0) break
    ProcessBobArrayEntries(w, at.ProcessArray)
    StoreInputStateInContext(w)
    if (w.rd8(at.FrameDelay) !== 0) {
      const g = RenderFrame(rt)
      for (let s = g.next(); !s.done; s = g.next()) { yield s.value; resumedAt = rt.tickCount }
      w.cx = 0 // the DrawBobEntry loop's LOOP (0x157B) / UploadPaletteToDac's
    }
    rt.passesSinceTick++
    if (rt.tickCount - resumedAt >= INLINE_TICKS) { yield 'inline'; resumedAt = rt.tickCount; continue } // ticks taken inside the VM
    if (rt.passesSinceTick >= rt.passesPerTick) { yield 'budget'; resumedAt = rt.tickCount } // 0x43F: the timer interrupts a busy loop
  }
  RestoreKeyboardISR(rt)
  if (w.rd8(at.GalModeFlags) & 2) FreeConfiguredBuffers(rt)
  fail(kFree(rt, { bx: w.rd16(at.ScriptHandle) }), 'FreeMem')
  fail(kFree(rt, { bx: rt.s16(G(GV.FontMemHandle)) }), 'FreeMem')
  return { cf: w.rd8(at.GalAbortFlag) === 0xff ? 1 : 0 }
}

/**
 * The frame-stepped API.
 *   const s = startGal(rt, {ax, bx, cx, dx, es, di})   // runs to the first wait
 *   s.step({ mouse: {x, y, buttons}, keys: [scan, ...] }) -> {done, cf, ticks}
 * One step = the injected input (mouse state, key events through the installed INT 09h
 * handler), one timer tick (TimerISR: VBlankISR flips the page) - unless the previous step
 * ended on a pass whose VM waits already took its ticks ('inline', see galSession) - then the
 * script runs until it waits for the next tick or such a pass ends. `ticks` counts the ticks of
 * the step, including ticks the VM's own wait loops consumed (WaitFlip / DrawOwnBobNow). Mouse x/y are screen pixels (0-319, 0-199):
 * the scripts set a 640 x 400 driver range and GAL halves what INT 33h returns; the driver
 * gets 2x, 2y (rt.mouse.set takes driver units directly).
 */
export function startGal(rt, regs) {
  const gen = galSession(rt, regs)
  let res = gen.next()
  const s = {
    done: res.done,
    cf: res.done ? res.value.cf : null,
    step(input = {}) {
      if (s.done) return { done: true, cf: s.cf, ticks: 0 }
      const mi = input.mouse
      if (mi) rt.mouse.set({ x: mi.x === undefined ? undefined : mi.x * 2, y: mi.y === undefined ? undefined : mi.y * 2, buttons: mi.buttons })
      for (const k of input.keys ?? []) keyboardIrq(rt, k)
      const t0 = rt.tickCount
      if (res.value !== 'inline') timerTick(rt)
      res = gen.next()
      if (res.done) { s.done = true; s.cf = res.value.cf }
      return { done: s.done, cf: s.cf, ticks: rt.tickCount - t0 }
    },
  }
  return s
}

/** run a whole script synchronously (tests / tools): step() until done or `maxTicks` */
export function runGal(rt, regs, { maxTicks = 100000, input } = {}) {
  const s = startGal(rt, regs)
  let n = 0
  while (!s.done && n < maxTicks) n += s.step(input ? input(n) : {}).ticks
  return { done: s.done, cf: s.cf, ticks: n }
}
