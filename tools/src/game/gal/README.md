# .GAL script VM (Phase D transcription of GAL.RKO)

The bytecode interpreter that runs `FRONTEND/SCRIPTS/*.GAL` and `INTRODAT/SCRIPTS/*.GAL`
(menus, award/medal screens, intro). One JS function per original routine, original names,
GAL code offsets in the comments (`asm/GAL.asm`). Faithful first: 16-bit wraparound, signed
compares as `jl`/`jg`, IMUL/IDIV semantics, quirks kept and called out.

| File | Contents |
|---|---|
| `world.js` | memory model, GAL shared-variable offsets (`GAL_VARS`), `GalProcess`/`GalBob` field offsets, code-table offsets |
| `runtime.js` | everything `gal` reaches outside the VM (InitLevelSession, the loaders, RenderFrame/DrawBob*, dirty cells, VBlankISR/page flip, keyboard ISR, text) + L2's TimerISR/SetVBInterrupt, the DOS/mouse models and the frame-stepped session API - see "Runtime" below |
| `vm.js` | ExecuteGalOpcode 0x5FE and all six tables' handlers (0x61B, 0x7F3, 0xACF, 0xC19, 0xDBF, 0xF01), ProcessBobArrayEntries 0x442, AdvanceBobEntryTimer 0x496, SyncProcessPositionToBob 0x4E1, StoreInputStateInContext 0x4B6, ProcessBobArray 0x41D (+ `ProcessBobArrayPass`), ResetSharedState 0x000, LoadIndexedResourceFile 0x03F, gal 0x39E |

## Model

- `world.mem` is one linear real-mode memory image (seg:off -> `(seg << 4) + (off & 0xFFFF)`),
  `world.shared` the 64 KB view at `sharedSeg`. The VM follows far pointers (script buffer
  [8C8h], context block [8CEh], L2SI table [1DC6h], L2TI text [1DCAh]), so they stay meaningful;
  a context block in the shared segment (what L2.RKO passes: `DS:GALData`) aliases exactly.
  A process is its record offset `bp`, as the original's BP.
- Dispatch reads the jump tables and the nibble XLAT table (0x4FE) from GAL's own code bytes and
  maps the handler offset to its JS function (`HANDLERS`).
- External routines, by original name through `ext` (`w.call(name, regs)`): `SetAttributeRegister`
  (invalid-opcode trap), `CheckPublic` (-> `{cf, es, di, cx}`) and `CallFar` (the found public,
  given CheckPublic's CX; -> `{cx}` when it writes CX),
  `int33` (mouse), `int21` (open/read/close), `BOBWorldOpen`, `BOBDraw`, `CopyBackgroundRect`,
  `DrawTextString`, `ReadPaletteFromDac`, `DrawBobEntry`, `RenderFrame`, `VBlankISR` (clears
  PageFlipPending inside the two busy-waits), `AllocMem`/`GetMemPointer`/`FreeMem`/`ErrorHandler`,
  and gal's setup calls `ReadCRTPortInfo`, `InstallKeyboardISR`, `InitLevelSession`,
  `RestoreKeyboardISR`, `FreeConfiguredBuffers`. Rendering (RenderFrame, DrawBob*) lives in `runtime.js`, which supplies all of `ext`.
- CX: `world.cx` is the CPU's CX as GAL's code leaves it (see "CX" below).
- JS-only: `world.maxIterations` bounds the scheduler's walk (throws `GalHang`, the original
  spins); `GalOp_Div` throws `GalDivideError` where the original raises INT 0;
  `world.onHandler(offset)` is an optional trace hook.

## Verification (`tools/test/game/gal/`)

Emulated original (`bind.js`/`emu.js`, other modules' exports and GAL's non-VM routines
trapped, INT 21h/33h hooked) vs JS on identical memory; compared: the whole memory image
(kernel stack excluded), the external-call sequence (incl. the CX SetTextColour passes) and
the CX left in the register (`world.cx` vs the CPU's). One shared oracle answers both sides.

- `opcodes.test.js`: every slot of all six tables (91 families incl. trap slots), 120 random
  states each (any of 32 records, cursor incl. segment-wrap edges, slots, compare result, call
  stack depth 0-5 incl. full/empty, draw list, context in/out of the shared segment, CallNamed
  names known/unknown/empty/one-char, callees that leave CX or not), plus the Div faults. AX, BX,
  DX, SI, DI, ES and the flags start random on the original only (see "CX": dead registers).
- `scheduler.test.js`: one ProcessBobArrayEntries pass over 32 random processes running random
  instruction streams (NoYield runs, sleep, suspend/resume/kill, spawn, call/return, Escape
  abort), the timer/sync/input/reset routines, LoadIndexedResourceFile for all 26 names, and
  SetTextColour after scripted CX-setting paths (same record under NoYield, previous record of
  the pass, first record of a pass after StoreInputStateInContext): 300 cases, >40 distinct CH.
- `e2e.test.js`: all 26 loadable scripts through the real `gal` export, deterministic input
  (mouse sweep, clicks, Enter/Space, Escape at pass 700), state compared after every pass.
  58 of 67 leaf handlers are exercised by the shipped scripts; the trap is never hit.
- `runtime.test.js` / `runtime-harness.js`: see "Runtime"; also the CX after every
  GalOp_CallNamed (0x7D2), with AX/BX/DX/DI/flags scrambled there on the original.
- `named-calls.test.js`: CheckPublic of the real L2.EXE (booted in the emulator through
  BOOT.RKB/EDITOR.RKB's binds) vs the model, and the six publics called directly (original vs
  frontend/publics.js, frontend/sound.js -> l2/sound.js) with a random CX: CX, memory, DAC,
  driver calls on every CX-writing path.

## Quirks (kept)

- `GalOp_CallNamed` (0x7C7): `mov ds,[8CEh]` comes before `mov si,[8D0h]`, so the callee's SI is
  read from the context segment; `GalOpFFF_SetTextMessage` (0xDA4) copies from DS, not the
  context segment. Both are right only because the context block is in the shared segment.
- `GalOp_CallNamed` scans for the NUL from cursor+2: an empty name runs on to the next NUL.
  The instruction is opcode + name + NUL + 2 filler bytes.
- `GalOpF_SetDrawPriority`: an id not in the first 32 bytes sets list byte 20h to 0FFh; an
  insert overwrites the byte after the 0FFh terminator (unbounded scan).
- `GalOpF_Call` at script offset 0 pushes 0, which reads as a free stack slot.
- `GalOpF_Spawn` tests the 1Fh limit after the state check, with a 16-bit counter.
- `GalOpFFF_Kill/ResumeProcess` take n up to 255 (records past the array).
- With NoYield set, a non-running process is re-run in the same pass: a sleep counts down to 0
  within one pass, a suspended process hangs the scheduler.
- `ResetSharedState` sets the mouse range with min > max (INT 33h AX=7 CX=140h DX=0).
- `GalOpFFF_SetTextColour` passes BX = 0C1Fh (left over from the dispatch) and CX as earlier
  code left it (see "CX").

## CX

`GalOpFFF_SetTextColour` (0xC86) calls DrawTextString without loading CX, so the world handle
DrawTextString stores (TextWorld [2608h]) and hands to BOBFontDraw is whatever CX holds. The
draw is an empty string (control 8 + colour, then ScrollOffset's low byte, normally 0): nothing
is visible, only TextWorld and the BOB system's font-world field see it. To pass the exact
value the VM keeps the register (`world.cx`), updated wherever the original writes CX:

- the scheduler: ProcessBobArrayEntries 0x457 `mov cl,[LastKeyAscii]` after every record, so
  inside a pass CL = LastKeyAscii and only CH comes from earlier code; the first record of a
  pass sees CX from StoreInputStateInContext (0x4CD: mouse x from INT 33h AX=3, halved) or,
  with FrameDelay != 0, RenderFrame (0: the DrawBobEntry LOOP 0x157B, UploadPaletteToDac's);
  gal's setup leaves 0FA0h (LoadIndexedResourceFile 0xA0; ResetSharedState 0C8h before).
- the handlers: LoadCtx/StoreCtx/LoadImm/Add/Sub/Xor/And/Or/Neg/Store-/LoadCtxIndirect = the
  value moved or computed; Mul/Div = destination register number; CmpReg CL = 4 (CH kept);
  Shl/Shr = the count; Call/Return = the stack-scan counter (0 when full/empty); Spawn = the new
  cursor; SetDrawPriority = 20h - index of the removed id (0 if absent or after a shift);
  SetMouseBox = the x centre; SetScrollWorld/CopyBackgroundRect/DrawChar/StampCtxImage = the
  value loaded before the call, then the callee's leftover; SetTextMessage 0; SavePalette 0.
  Nop, compares, jumps, yields and the BOB-field handlers leave CX alone.
- externals report their leftover as `{ cx }` (none = untouched; that holds for the interrupts,
  the trap, the kernel/mouse models and the test stubs). runtime.js: DrawTextString 0
  (FlushTextLine's LOOP), ReadPaletteFromDac 0, DrawBobEntry per kind (palette fade 0, text:
  the world handle when off screen else 0, sprite: x when off screen else BOBDraw's), and the
  BOBS256 calls, whose JS transcription does not report registers, derived from the original
  register flow: BOBWorldOpen AL=2 the params' width (0x1C4), BOBBitmapCopy 0 after the copy or
  the clip's last source coordinate (`bitmapCopyCx`), BOBDraw (`bobDraw`): the clipped x when
  nothing is visible, (x - bmpX) >> 2 for an empty rectangle, 0 after a planar or sprite blit.
  The sprite blit's CL can differ (rows left when a plane's stream ends early) - never read,
  since 0x457 reloads CL first; its CH is exact for top clips under 256 rows.
- BP: DrawChar and SetTextColour also leave BP = the process record for DrawTextString, which
  hands it to BOBFontDraw as the '%' argument pointer (a '%' char / ScrollOffset low byte);
  passed and compared too.

### Named calls (GalOp_CallNamed 0x7B6)

What the call leaves: ES, SI, BP, DS are popped back (0x7D2-0x7D5); CX is CheckPublic's, then the
callee's where it writes CX (CallFar gets CheckPublic's CX and returns `{cx}` only if it changes
it). AX, BX, DX, DI and the flags are dead: the cursor scan's CMP (0x7D7) sets the flags,
SyncProcessPositionToBob loads DI (0x4E1), the scheduler sets CL (0x457) and ExecuteGalOpcode
BX/AL/SI/ES (0x5FE-0x60E) before anything reads them, no handler reads AH or DX before writing
them (opcodes.test.js starts every handler with them random on the original only), and at the end
of a pass StoreInputStateInContext writes AX-DX, DI, ES. So only CH survives to later records of
the same pass (CL is reloaded): what SetTextColour sees.

- CheckPublic (L2.EXE 0x13FE; `SCRIPT_PUBLIC_CX`): not found CX = 0 (LOOP end in
  CheckNameAlreadyRegistered 0x12D2 / ResolvePublicAddress 0x13CE, or the JCXZ); found CX =
  PublicsCount (0F7h: 15 kernel + 232 module exports, BOOT.RKB/EDITOR.RKB order) - record index
  (0x13BF-0x13CE): fanfare 78h, createsmallmap 6Fh, getinput 42h, setsensitivity 3Dh,
  setjoyvalue 3Bh, introplayfx 19h. Also AX = BX = name id, DX = 0 - dead, and not read by any
  callee (each loads what it uses; their only register inputs are DS:SI, CX passes through).
- the callees' CX: FanFare/IntroPlayFX (l2/sound.js PlayFX/TriggerSample) = the sample's segment
  after a digitized trigger (0x46A5 `mov cx,es`: the staging buffer's, or the bank's - the EMS
  page frame), otherwise untouched (IniSoundFX 0, id 4Fh, GetMemPointer failing - it preserves
  CX -, the music/intro-driver and tune paths: every driver BIN pushes BX-ES around its
  dispatch, the dummy is an iret, so only AX comes back changed); CreateSmallMap 0 (DrawSmallLevel's
  LOOPs), on a ParseIFF failure (ParseIFF preserves CX) NumberToTwoDigitAscii's tens digit;
  GetInput 0 after state 0 (`rep stosb`), else untouched; SetSensitivity the horizontal mickey
  ratio (cs:2AFDh + 4*level); SetJoyValue 3 after Esc, else the y count of ReadJoystickA/B.

## Runtime (`runtime.js`) - running a script for real

Uses the flat machine of `tools/src/game/l2/machine.js` (`createSetupMachine`: `m.mem`,
`m.kmem`, `m.readFile`), a `vga/hw.js` model, `tools/src/game/bobs256/` (BOBS256.RKO) and
`l2/files.js` (LOAD.RKO). Transcribed (GAL code offsets): InitLevelSession 0x10B8,
LoadAndDrawBitmapResource 0x12B5, CopyBackgroundRect 0x1503, RenderFrame 0x152C,
RequestPageFlip 0x1584, DrawBobEntry 0x159E + DrawBobSprite 0x15CD / DrawBobText 0x16D3 /
DrawBobPaletteFade 0x1766, MarkSpriteRectDirty 0x184C, Upload/ReadPalette 0x18CB/0x18E9,
ClipCellRectToScreen 0x190A, FillRectInByteMap 0x195A, RestoreDirtyCellsFromBackground 0x197B,
ReadCRTPortInfo 0x1A4E, VBlankISR 0x1A64, FlipDisplayStartAddress 0x1AAA,
Alloc/FreeConfiguredBuffers 0x1ACC/0x1B3E, LoadStyle 0x1B74 (GAL's own; L2's LoadStyle is a
different routine that shadows the name in the kernel's public table - GAL calls its own by
offset) with the IFF handlers 0x1E1A-0x20EA (LoadSpriteShapes 0x1FA0, LoadSpriteFrames 0x2015),
OpenFontResource 0x214C, DrawTextString 0x2196 (+ its 14 control codes), MeasureTextWord 0x241D,
FlushTextLine 0x23D0, SetAttributeRegister 0x1000, Install/RestoreKeyboardISR 0x1026/0x1046,
KeyboardISR 0x1052. From L2.RKO: TimerISR 0x26B0 (`timerTick`), SetVBInterrupt 0x266F, and the
named calls `fanfare`/`introplayfx` (via `l2/sound.js`). Dead code not transcribed:
FadePaletteToBlack 0x14BF, the text routine at 0x2163-0x2191.

### API

```js
import { createGalRuntime, startGal, runGal } from './runtime.js'
const rt = createGalRuntime(m, { hw, publics, driverLog })   // once per machine
const s = startGal(rt, { ax, bx, cx, dx, es, di })           // gal(): runs to the first wait
s.step({ mouse: { x, y, buttons }, keys: [scan, ...] })      // one vertical blank
  // -> { done, cf, ticks }   (cf 1 = left with Escape)
```

- One `step` = the injected input (mouse state; key make/break scan codes, bit 7 = release,
  delivered as INT 09h - to GAL's KeyboardISR while it is installed, else to the BIOS model which
  queues ASCII for INT 21h AH=06h), one timer tick (L2's TimerISR: VBlankISR flips the page),
  then the script runs until it waits again. `ticks` > 1 when the VM's own wait loops (WaitFlip,
  DrawOwnBobNow) consumed extra ticks. A script running with FrameDelay 0 never waits; the timer
  interrupts it anyway: modelled as one tick per `passesPerTick` (16) scheduler passes.
- A step also ends once the passes since it resumed took 2+ ticks inside the VM's own waits
  ('inline'); the next step then runs on without a tick of its own. Before, PRACTICE.GAL's skill
  grid (0x54C-0x5C7: frame delay 0, two DrawOwnBobNow per pass, nothing else waits) kept one step
  running forever - no new input, the VGA log growing until the heap ran out (the browser's
  "out of memory" on the practice screen). `practice.test.js` runs it to the level with
  scripted input.
- `step`'s mouse x/y are screen pixels (0-319, 0-199): the scripts set a 640 x 400 driver range
  (e.g. MENU.GAL: x 10-638, y 0-384) and GAL stores fn 3's CX/DX halved in the context block
  (+27FAh/+27FCh), so the runtime gives the driver 2x, 2y (clamped to the script's range).
  `rt.mouse.set({x, y, buttons})` takes driver units directly.
- Escape aborts (ProcessBobArrayEntries 0x457) when GAL saw LastKeyAscii = 1Bh and then 0, with
  SessionActiveFlag set: deliver the make and the break code in different steps.
- `publics`: named calls by lower-case name, `fn(rt, { ds, si })` with DS:SI = the context block.
  Built in: `fanfare`, `introplayfx`. L2.RKO's `createsmallmap` (INFO), `getinput` (SAVE),
  `setsensitivity` (PREFS) and `setjoyvalue` (JOYSTICK) must be supplied by the L2 frontend
  (CheckPublic records are written at PUBLICS_SEG = 0520h); missing -> `NotTranscribed`.
- `driverLog` receives the sound-driver calls (`{drv, ah, al}`) like `l2/sound.js`: TimerISR's
  AH=3 tick every frame, FanFare/IntroPlayFX AH=0Eh.
- Video state before `gal`: what L2 leaves - INT 10h mode 13h + VGA.RKO `GALSetMode`
  (`vga/palette.js`); VGA.RKO's `BIOS` record +2 = CRTC port (InitVGA), BIOS 0040:0063 = 3D4h.
  Display: `vga/image.js` `vgaToRgba(hw)` after a step.
- Errors: the kernel's ErrorHandler (alloc/read failures) throws `GalRuntimeError`; unknown
  externals throw `NotTranscribed`.

### How L2.RKO calls `gal` (13 call sites)

All pass ES:DI = DS:GALData (shared L2+35h, the parameter/context block; the L2 frontend fills
it before and reads it after). AX = script (GalScriptFileNames index), BX = background screen
(1-based, BackgroundScreenFileNames: 1 vilscene .. 8 award, 9-13 end1-5), CL = flags (bit 0 load
the GfxIff file, bit 1 free the buffers after, bit 7 big sprite buffer), DX = GfxIff index
(0 vstyle .. 16 tough). Returns CF = Escape.

| L2 site | routine | AX script | BX | CX | DX | result |
|---|---|---|---|---|---|---|
| 0x755 | RunMainMenuScript | 0Dh menu | 7 | 3 | 0Ah | ctx word 0: 5 play, 6 map, 7 prefs, 8 load, 9 save, 0Ah exit, 0Bh practice, 0Dh intro |
| 0x77A | joystick setup | 11h joystick | 5 | 3 | 0Bh | (calls setjoyvalue) |
| 0x7B0 | PlayIntroSequence (8 calls, table cs:7D3h, stops on CF) | 2,3,4,5,6,7,9,8 | 3,2,1,0,0,2,4,2 | 83h | 2,3,4,4,4,5,4,6 | CF = skip the rest |
| 0x841 | save screen | 13h save | 5 | 3 | 0Eh | names at ctx+3E8h, slot ctx+64h/+6Eh |
| 0x963 | load screen | 12h load | 5 | 3 | 0Eh | slot |
| 0xAAF | practice | 10h practice | 5 | 3 | 0Dh | ctx word 0, level ctx+10h |
| 0xB18 | preferences | 0Eh prefs | 5 | 3 | 0Bh | ctx +0 input, +2 sensitivity, +4 music, +6 sfx, +8/+0Ah cheat, +0Ch mono |
| 0xBBB | award | 0Fh award | 8 | 3 | 0Ch | |
| 0xC29 | ending (table cs:0C58h, one per medal tier) | 14h-18h end1-5 | 9-0Dh | 3 | 0Fh | |
| 0xC45 | "tough" | 1Ah tough | 5 | 3 | 10h | |
| 0xCF2 | results / medals | 0Ch medals | 5 | 3 | 9 | in: ctx +0 home, +2, +4, +6; out: +0Ah result, +8 medal |
| 0xD6E | tribe map | 0Bh map | 6 | 3 | 8 | 0Ch = trophy |
| 0xE20 | level select / info | 0Ah info | 5 | 3 | 7 | in: ctx +0 tribe, +2 level, +4 max (calls createsmallmap) |

### Runtime verification (`runtime.test.js`, `runtime-harness.js`)

The real `gal` (GAL + BOBS256 + LOAD + VGA.RKO code, L2's TimerISR through a thunk, its named
calls) in the emulator vs the JS session, the same models on both sides (kernel memory, DOS,
mouse, VGA hw), scripted mouse/keys; memory (conventional memory minus the kernel stack, LOAD's
file-layer chunk and TimerISR's private stack), VRAM planes, VGA registers and the port log are
compared at every tick, plus the sound-driver log. The emulator's four busy-wait loops are
trapped so that each spin is one tick, exactly where the JS session yields. Named calls without
a JS transcription run as original L2 code on the JS memory (a second emulator CPU); so does
ColdStart's session part (AllocMemoryTable/LoadGlobalSpriteFiles/InitVGA - the buffers
CreateSmallMap draws through) before each case; INFO gets the parameter block LevelSelectScreen
fills; JOYSTICK gets a held joystick button (port 201h), since SetJoyValue spins until one. The
CX of every GalOpFFF_SetTextColour DrawTextString call is recorded on both sides and compared
(the JS tracks it, nothing is replayed - see "CX"), and so is the CX after every
GalOp_CallNamed (with the registers it does not model scrambled on the original). The kernel's
CheckPublic is the same model on both sides (checked against the real one in
named-calls.test.js). Default: the 24 scripts L2 calls, 70 ticks each, plus the 14 scripts that
call publics by name, run past their calls with the frontend's transcriptions
(frontend/publics.js; SetJoyValue stays the oracle - no game port) and Sound Blaster effects
(SBLAST.VOC's bank in EMS, staging buffer, an FX driver: FanFare/IntroPlayFX trigger digitized
samples); MEDALS gets LevelResultsScreen's block (TotalHome...) so it plays its fanfare.
`GAL_RT_LONG=1`: all 26, up to 1500 ticks, three input seeds (one with MonoFlag set) - 78 cases -
and the 14 named-call cases at 1500 ticks, all equal; most scripts run to their end (menu
choices, intro scenes, save/load/medals/award/end screens).
`GAL_RT_PNG=<dir>` dumps the screen every 50 ticks. `runtime-api.test.js`: the step API alone
(each main-menu button returns its code in context word 0; Escape ends the intro with CF).
Instructions of 0x39E-0x441/0x1000-0x2443 never executed (1574/1789 hit): error exits to
ErrorHandler, SetAttributeRegister 0x1000 (font-open failure only), the dead routines, the
trapped wait loops, DrawBobNone/DrawBobUnusedType, the BOB-text mode-3 path, and the text
control codes 1/2/3/6/9-0Ch that no shipped text uses.

### Runtime quirks (kept)

- GalOpFFF_SetTextColour calls DrawTextString with CX (the world handle) left over from the
  scheduler and earlier code - tracked exactly (`world.cx`, see "CX"), compared per call.
- DrawTextString's control-code dispatch compares signed: bytes >= 80h jump through the table
  with a negative index (not reached by the shipped texts; NotTranscribed).
- RestoreDirtyCellsFromBackground copies one clean cell after a dirty run that ends inside a row
  (the REPE SCASB count includes the first clean cell).
- LoadStyle writes the file-name pointer into GAL's own code segment (cs:1BD7h); a missing GfxIff
  file (LOGO.GAL's logo.iff is not shipped) is silently skipped (ParseIFF CF ignored).
- InitLevelSession reads font.dat twice into the same buffer.
- DrawBobSprite: BOB draw mode 2 marks the dirty rectangle of world 2's window, not the sprite's.
