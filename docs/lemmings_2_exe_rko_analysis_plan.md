# `L2.EXE` and the `.RKO` module system - reverse-engineering plan

**Not a third-party doc.** This is in-progress original reverse-engineering of the game's executable
side, done the same way as `docs/lemmings_2_audio_driver_notes.md` (Ghidra, `x86:LE:16:Real Mode`, working
from raw bytes and cross-checking every hypothesis against real files). Treat it as a working log plus a
plan of attack, not a finished spec.

## Summary of what `L2.EXE` actually is

Before opening anything in Ghidra: `L2.EXE` is only 17057 bytes - too small to be "the game." `strings`
and the `.RKB`/`.RKO` files in the repo root explain why. The game is not one executable; it's a small
**kernel/loader with a built-in interactive debug console**, plus the real game logic split across **eight
separately-loadable overlay modules** (`.RKO` files) that the kernel binds by name at startup.

Confirmed boot sequence, reconstructed from `L2.EXE`'s own hardcoded filename strings (`autorun.rko`,
`boot.rkb`) and the plain-text console scripts on disk:

1. `L2.EXE` starts, sets up its data segment, shrinks its own memory allocation (`INT 21h/AH=4Ah`), runs a
   few init routines, then drops into an interactive command interpreter (`1000:1473` in the imported
   program) that reads and executes console commands - either typed interactively or from a script file.
2. It auto-binds `AUTORUN.RKO` (hardcoded filename), which owns startup driver detection and the top-level
   error handler - confirmed via its strings: `"Unable to find Microsoft compatible Mouse driver"`,
   `"Unable to find sound driver"`, `"Lemmings 2 (c)1992 DMA Design\nError Handler : Error Number %0x"`.
3. It then runs `BOOT.RKB` (hardcoded filename), a plain-text script:
   ```
   editor
   call coldstart

   exit
   ```
   `EDITOR.RKB` (found alongside it, not auto-run but clearly the same kind of script and probably what
   `editor` is a built-in alias for) spells out what "editor" does:
   ```
   bind vga.rko
   bind text.rko
   bind load.rko
   bind process.rko
   bind l2.rko
   bind bobs256.rko
   bind gal.rko
   quit
   ```
   i.e. it loads all six remaining modules, in that order, then leaves console mode. `call coldstart`
   then invokes `L2.RKO`'s exported `ColdStart` symbol directly - **`ColdStart` is the real entry point of
   the game itself.**

The console commands visible in `L2.EXE`'s own string table (`bind <filename>`, `call <public>`,
`lpublics`, `lnames`, `alias <command> <asciicode>`, `avail`, `exit`, `quit`, `-- More? --`,
`"%ld bytes free in Main Memory\n%ld bytes free in Expanded Memory\n%d bytes free in Data area\n"`) are a
**full interactive REPL shipped in the retail binary**, not stripped debug scaffolding - useful for two
reasons: (1) it explains exactly how modules get resolved and called by name (`BindModule`/`CallPublic`/
`CheckPublic`, also in the string table, are almost certainly this kernel's public C-callable API), and
(2) if this console can be reached interactively under DOSBox (e.g. a hotkey, or by supplying a different
script on the command line), `lpublics`/`lnames` could dump every module's full symbol table *at runtime*
without any static analysis at all - worth trying before doing anything else (see Phase 0).

## Phase C findings and corrections (2026-12-10) - READ FIRST

Phase C named every routine in all nine units (1,013, opcode handlers included) and gave each a
header with its register contract, in `docs/asm/<MODULE>.manual*.json` (rendered into `asm/`).
**This section supersedes both the Phase B section above and older prose below where they differ.**
Items marked (verified) were re-checked against `asm/` when merged; the rest are as reported by the
per-module passes, with evidence offsets in the routine headers.

### Kernel public API (`L2.EXE`)

| Public | In | Out | Destroys |
|---|---|---|---|
| AllocMem | DX:AX size (rounded to 16); BX type 1=EMS-else-DOS, 2=DOS, 8=EMS | BX handle (BL index, BH 2/8); CF: AX=8001/8002/8003h | AX, BX, ES |
| GetMemPointer | BX handle, DX:AX offset | ES:DI; EMS: AX=bytes left in mapped window (up to 4 pages); CF: AX=8004h | AX, DI, ES |
| FreeMem | BX handle | CF on bad type | - |
| GetFreeMem | - | DX:AX DOS largest, CX:BX EMS free, SI shared-area free | AX-DX, SI |
| MemError / DOSError | AL code / AX DOS code | never return (KernelError) | all |
| KernelError | - | resets SS:SP, waits for a key, exits via AutoClose | all |
| PrintF | DS:SI format; args pushed last-first | pops the args it consumed | AX-DX, SI, DI, BP, ES; DS=SS |
| PrintZ | DS:SI | SI past NUL | AX, DL, SI |
| CallPublic | DS:SI name | CF = not found; all registers restored (callee results discarded) | - |
| CheckPublic | DS:SI name | ES:DI -> record (dword far address), AX id; CF = not found | AX-DX, DI, ES |
| RedirectCharOutput/Input | DX:AX far callback | - | - |
| AddCmndTable | ES:DI 16-byte table record | - | - |
| BindModule | DS=ES=kernel data, DX -> name | errors never return | all but DS |

PrintF codes: `%d` unsigned; `%x` 4 digits, leading zeros as spaces; `%0` zero-pad; `%2` width 2 (the
only width digit); `%l` high word first (`%ld` decimal, else 8-digit hex); `%c` one byte (two `%c`
share a pushed word); `%s` DS:offset; `%fs` segment then offset; `\n` CR LF, `\t` TAB.

The 64 KB kernel stack block is also the shared segment (stack below 1000h, module chunks from
1000h), so SS = shared segment, which `LOAD.RKO` relies on. Pending-fixup slots: +6 is the original
word, +8 the name id (the older layout below has them swapped); slots start at pool offset 1 so 0 is
a null link; name indices are masked to 13 bits. `RedirectCharInput` and `AddCmndTable` have no
effect in the retail game.

### Lemming record (0x42 bytes; `VGA.RKO` `Lemmings`, 100 records)

| Offset | Field |
|---|---|
| +0 / +2 | x (-1 = empty slot) / y |
| +4 | direction (negative = facing left) |
| +6 / +8 | dirty-rectangle width / height |
| +0Ah | near draw handler (a `DRAW` slot value) |
| +10h | state (index into the 139-entry dispatch table at PROCESS code 0x29A) |
| +12h | flags: bit 15 = not drawn; permanent-ability bits 40h SLIDER, 80h SKATER, 100h PARACHUTER, 200h ROCK CLIMBER, 400h FLOATER, 1000h RUNNER, 2000h CLIMBER, 4000h SWIMMER (mask 77C0h, also tested by `FindLemmingsUnderCursor`) |
| +14h / +15h | frame / frame offset when facing left |
| +16h | far pointer to the frame table |
| +1Ah / +1Ch | draw offsets |

Full PROCESS-side layout: comments at PROCESS code 0x258 and 0x8027.

### Terrain and collision (relevant to the port)
- **Background tiles are never solid (verified).** `DrawPlaneMask` (VGA 0x79) builds PMASK, the
  collision bitmap, and skips map entries with the background flag (`test al,40h` at 0xFC on the
  stored big-endian word, i.e. modifier 0x4000). Background tiles are drawn only where PMASK is clear
  (0x744). This confirms the port's foreground-only collision assumption.
- Map flag 0x1000 = undiggable/unbuildable (steel); a dig forces those cells fully solid in PMASK
  (VGA 0xFFE, 0x1429). Hitting steel plays FX 6 (`CheckLevelCollisionAlongDeltaTable`).
- The map has a second terrain layer 0x1ECC bytes (1971 x 4) after the first; digging a
  background-flagged cell fills the dug pixels from it (VGA 0x12A1).
- Collision-grid cells (`CheckLemmingTerrainTriggers`, PROCESS 0x3EF): word-1 bits 1800h give the
  class - 0800h object trigger (13 classes incl. teleporter, switch, trap), 1000h terrain (sub-type
  0 exit, 1 water, 2 ice). The Attractor ORs 2000h into word 0 of cells within ~128 px (0x8BA).
- The 0xF66-word buffer at [MAP+0Ch] is the level's L2MP map (not a menu backdrop).
- `L2.RKO`'s L2BF and L2SS section handlers drop each entry's 2-byte size prefix on load (0x2053,
  0x215A) - the reason the style file's "cumulative payload" pointer convention works.

### Lemming states and skills (`PROCESS.RKO`)
- Clicking a skill on the panel only grants the ability bit; the same activation called during a
  tick (`ProcessBusy`, shared 0) switches the state (`ActivateRunner` 0x7EFF, SWIMMER 0x807F).
- Internal states: 64 fall, 65 ballistic, 66 hard landing, 79 on chain, 80-91 exit home (one per
  tribe, increments TotalHome), 92/110 launchers, 93 drown, 94/95/127/138 death animations (94 =
  splat after a fall > 63h), 107 rise out of terrain, 108 pause, 109/111 ice turn/slide, 123-125
  end-of-skill pauses, 129 teleport, 130 operate switch, 131 hop out of water, 132 hang from
  ceiling, 133 ceiling bump, 134-136 hopper/skier/roller in flight, 137 trap kill. State 54
  dispatches to the no-op and is never ticked.
- LASER BLASTER (0x5F67), FLAME THROWER (0x6DED) and TWISTER (via 0x6FAE) remove terrain; Bomber's
  `BlastNearbyLemmings` (0xC93) flings lemmings within +-30h px. FILLER/SAND POURER/GLUE POURER claim
  one of 4 FillTable slots with type 0/1/2; `L2.RKO`'s `StepFillParticle` (0x33FC) moves the grains
  with a 5-bit PMASK neighbour mask and settles them into terrain via `PutPixelInBack`.
- **The "chain tension" source is the fan.** 0x9B81 (`FanForceAtPoint`) is `FanPower` divided by
  (distance from the world cursor)^2 + 1, split by angle; eight `FanDrift*` routines (0x9FA1-0xA5D2)
  move BALLOONER, MAGIC CARPET, JET PACK, ICARUS WINGS, HANG GLIDER, TWISTER, PARACHUTER and SURFER
  lemmings through the fan field. 0x9C36 is a 32-bit integer square root (verified), not a no-op;
  `AtanTable` is an arcsine table.
- `ChainRelease` sends lemmings to state 65 (not 28), one per segment per call;
  `ApplyChainReleaseImpulse` is a general velocity setter (17 callers).
- Projectiles stick: arrows/spears/thrown objects are burnt into terrain (`PutBOBInBack`), shells
  dig craters, ROPER ropes are plotted into terrain once the head sticks (0xB501); projectiles can
  splash in water and hit a BALLOONER's balloon (0xB6EB).
- The Classic tribe's Blocker field map lives in `SpareBlockSeg` (328 x 48 cells of 4 x 4 px).

### Rendering (`VGA.RKO`)
- **`DrawSpriteShape` does no mirroring.** The 0x2D36 tables rotate planes for left-edge clipping;
  left-facing lemmings use separate frames (record +15h).
- `DrawHandler_CompiledFigure` plus 16 routines at 0x2094-0x2921 draw an 8 x 10 figure compiled
  into code (8 x-phases x 2 directions; set up by PROCESS 0x7E06).
- `SetLevelColours` greys the palette when `MonoFlag` is nonzero, uploads black and arms a fade-in.
  `FadePalette` bit 0 fades to white. `SetMode` does no BIOS mode set and no unchaining.
  `DrawMChar` draws a transparent glyph. `PrepareForDraw` builds the visible column/row maps, not a
  block allocator. `DrawDebug`'s "Sx" shows `wBlockAlloc`. `DrawSmallLevel` builds a 1/8-scale
  planar minimap from `pSmallBlocks`.

### Frontend, input, saves (`L2.RKO`)
- **Save format correction:** each 40-byte tribe record is 10 per-level `{word saved, word medal}`
  entries indexed `(tribe*10+level)*4` (0xCB4, 0xD03-0xD26); a tribe's medal is the lowest of its 10
  levels (0xEAD). `SAVE.DAT` is 0xFD8 bytes: 8 x 25-byte slot names, then 8 x 0x1E2.
- **Machine-binding check:** 0x6DA checksums drive C's boot sector and 0x722 checksums the 11-byte
  BIOS date at F000:FFF5 (verified); a mismatch with `L2.INI`'s Boot/Bios keys puts the game in a
  restricted mode (0x2B0B) with Load, Save, Practice and Intro disabled.
- Main-menu codes: 5 Play, 6 Map, 7 Prefs, 8 Load, 9 Save, A Exit, B Practice, D Intro; practice
  levels are `level9nn`. Hotkeys: F1-F8 skill slots, Z/X previous/next skill, Space fan, P pause,
  Enter fast-forward, Esc restart, S edge scrolling; NUKE needs a double click within 30 ticks.
- `PlayFX` jumps to `PlayTune` only when there is no separate FX driver.

### `.GAL` VM (`GAL.RKO`)
- Instruction = `(op<<4)|r` plus 2 operand bytes; the caller adds 3 after every opcode, a jump lands
  at instruction + 3 + w. `CallNamed` (0xC_) is variable-length: the name follows and the cursor is
  set to its NUL (0x7D6). The full opcode map with an `AWARD.GAL` excerpt is the comment at GAL code
  0x5FE.
- **Opcodes 8/9 are NoYield/Yield, not Wait/Resume** (verified: op 8 sets [8C7h]=1, so the
  scheduler re-runs the same process at once). FF 5x/6x shift by the literal nibble. The 6th-level
  table (0xF01) is fully reachable via FF FF Fx.
- **[1DC8h] is not a loader-callback table:** 1DC6h/1DC8h is the far pointer to the L2SI table;
  1DCAh/1DCEh point at L2TI/L2PI.
- Process record: ids, cursor, 16 slots (14/15 = the BOB's x/y), compare result, state (0 free,
  1 sleeping, 2 suspended, 4 running), sleep counter, 5-deep call stack; process i drives BOB i.
  Each pass writes key and mouse state to ctx+27F8h (0x4B6); `%` codes in GAL messages print VM
  slots.
- `BOBLineDraw` writes Enable Set/Reset = 0 (not 1); raster op = BP & 1800h (replace/AND/OR/XOR);
  BP bit 2 filled polygon, bit 1 polyline. `BOBFontDraw` skips 0Dh, 0Ah = newline, `%` d/x/s/c/ld/lx,
  `\n`/`\t` (64-px tab stops).

### `LOAD.RKO`
- `OpenFile` always tries to cache (the CX `CacheOneFile` tests is left over from the lookup, not a
  caller flag); caching uses EMS only.

### Original bugs found
Kernel: the module-name id at record +6 is wiped right after being written; the unused byte-add
relocation mode patches the public's own address; `ShutdownMemory`'s free loop test is inverted;
`FreeMem` never moves the EMS cursor back; `Cmd_LPublics` always prints Num 0; `RunScript` off-by-one
at end of file; `GscmLoadChunk`'s error path pops a near return address as DS. `L2.RKO`: the
"all gold" check at 0xBD8 never advances BX; `LoadLemmings`' `sbb dx,5000h` makes its size check a
no-op; `CentreScreenOnCursor` 0x3870 clamps the top into AX instead of BX. `PROCESS.RKO`:
`InitRopeSlot` (0xA8BB) clears 256 bytes at the wrong address; `ExtendRopeTarget` y extent |BX-CX|
(0xA76D); `ChainInit` increments `ChainCount` before its null check; 0x3877 reads inside
`HatchPtrList`. `VGA.RKO`: `DigGatherCell` writes [rec+6] for [rec+4] (0x14DF). `GAL.RKO`:
`GalOpF_SetMouseBox` doubles only CX; `GalOpF_DrawChar` passes the character slot as the world
handle; `InitLevelSession` reads `font.dat` twice.

### Still open
- `L2.RKO` shared chunk: 924 bytes no module references (each range has a hypothesis comment).
- `TEXT.RKO`'s `PrintText` never updates the `BOBFontDraw` block's own x/y (+89h/+8Bh).
- `BackBlockList`'s layout (its one reference is dead code).

### Second pass: shared structures and independent header review (2026-12-10)

Structures are now defined once in `docs/asm/structs*.json` and included by every generated module
as `asm/structs.inc`; 3,955 of 4,551 single-register memory operands are written as struct fields
(e.g. `[si+Lemming.state]`). A second, independent set of passes re-read every routine and
corrected about 230 headers. Where this subsection differs from the first pass above, it wins.

**Kernel API corrections** (the table above is updated by these two rows):

| Public | Out | Destroys |
|---|---|---|
| CallPublic | CF = not found; the callee's results are discarded; returns AX = BX = id, CX = leftover count, DX = 0, ES:DI = record | AX, BX, CX, DX, DI, ES |
| GetMemPointer | ES:DI; EMS: AX = low word of (block size - offset), not limited to the mapped window (up to 4 pages mapped); CF: AX = 8004h | AX, DI, ES |

**Lemming record additions:** +20h `fuse` (Bomber countdown, 4Bh); +28h..+38h per-state scratch
(`scratch28`..`scratch38`: chain segment/record in state 79, balloon/parachute sprite data,
Roller/Skier height history, Magno Booter, skier trail); +0Ch..+0Fh and +3Ah..+41h unused.
`ProcessLemmings` requires state handlers to preserve SI.

**Shared globals (`VGA.RKO`):**
- `MAP` (1Ch): scrollX/Y, pixWidth/Height, rowBytes ((width>>4)*4), far pointer to the map cells
  (+0Ah/+0Ch), tileSeg (tile t at tileSeg + t*8), row/column tables, scroll min/max (view 140h x 0A0h).
- `SCREEN` (22h): rowOffset, xByte, show/draw/back pages (rotated by `SwapBuffers`), page bases,
  x phases swapped by `WaitBlank`, modeFlags; +4, +0Eh, +10h, +12h, +1Ah are never read.
- `CURSOR` (16h): screen x/y (y >= 0B0h = over the panel), world mapX/mapY (used by PROCESS and L2),
  far shape pointer, four plane pointers, save-row pointer.
- Map cells are two big-endian words; 1000h = steel, 4000h = background. Dirty-tile maps are
  double-buffered through `DirtyMapPtrs` (swapped by `WaitBlank`).

**Runtime level objects (`L2.RKO` `CreateObjectList`):** a `LevelObj` record (16h header) copies
`L2OB` header bytes 04h-13h verbatim to +6..+15h (so the sound id lands at +14h), followed by
8-byte pieces. Subentry word 0 flags as the code reads them: 1000h vertical repeat, 2000h
horizontal repeat, **8000h x-relative and 4000h y-relative (the format doc has x and y the other
way round)**, 800h registers a collision-index entry, 400h reuses the last one. Subentry bytes 6-9
become the two map-cell words; word 0Ah becomes the piece flags (8000h flags only, 2000h sprite,
not stamped; 0x500 = redraw pending + display only). Init handlers are indexed by object type,
tick handlers by the piece's interaction type. `GetCollision` returns both cell words (16 x 8 px
cells); `GetPureCollision` returns class plus sub-type.

**Loading:** the game strips the 2-byte length prefixes of L2BF, L2SS, L2TM and L2PD entries while
loading. Every L2SS shape is a multiple of 16 bytes and the L2SF segment word is the stripped
offset / 16 (checked against all 17 GFXIFFS files) - this is why the style format's "cumulative
payload" pointer convention works.

**Corrected readings:**
- `GetCoords` ramps the fan power and cursor (not a letter picker); `MoveScreen` is edge scrolling
  at cursor 8/0D0h/18h/158h; `DrawStrips` copies SCREEN1 -> SCREEN; `GetInput`'s Enter and Esc both
  commit; `GetString` is a dead export. 0x2CB1/0x2CD1/0x2CF9 read the joystick (renamed).
- `ProbeTerrainHeight` (PROCESS 0x4E7F, emulator-verified): CX gets `Lemming.dir` added, so it is
  an absolute x one pixel ahead; the up/down choice tests row DX-1; down checks DX..DX+3 (all empty:
  AX = 0, ZF, DX+3); up checks DX-2..DX-5 (all solid: CF, DX unchanged).
- `CheckLevelCollisionAlongDeltaTable` plays FX 6 and sets CF on a steel hit, not when the table
  runs out. `TransitionLemmState`'s table at 0x7C15 is indexed by the requested state.
- State 53 (and 67-77, same handler) is attractor-zone dancing. State 51 (BLOCKER) tests the
  ground every tick. Skier (30) is a modified copy of Roller (13), not an exact one (Phase D found the differences: Skier goes to state 42h at speed >= 3 instead of 4, tests facing with `dir == 1`, drifts +-1 toward +-20h, and lands at TraceHitY+2 without clamping). Builder,
  Stacker and Platformer play FX 10h with 3 or fewer bricks left. Runner becomes a Jumper at edges.
- `BlitPlanarRect` (BOBS256 0x54E) writes the Sequencer Map Mask and copies with REP MOVSB (no
  latch copy, not shared with the font/line drawers). `PutBOBInBack`/`TakeBOBFromBack` check only
  the anchor position. GAL `GalProcess` = 32h bytes, `GalBob` = 10h.

**Unresolved imports (emulator binding):** `PROCESS` imports `fLeavingIce` (0x7A6, 0x7AD, 0x761F)
and `TEXT` imports `BOB` (0x67), but no module exports either; the kernel points them at
`UnresolvedExternalTrap`'s offset 1158h, so in the real game the "leaving ice" flag is shared byte
1158h, inside `VGA.RKO`'s `BOBBackPlaneBuffers`.

**More original bugs:** `RestampAllAttractors` (0x95C) and `RebuildBlockerMap` (0xA0A) restore AX
and CX swapped; `ArcherAimFrame`'s first aim uses leftover CX/DX (0x4D5A); `ReadBytes` past the end
of a cached file leaves two words on the stack and crashes; `Cmd_Avail` prints DX:(data space);
`GetMemPointer` with offset = block size at a 16 KB boundary loops 65536 times; the four BOBS256
pool allocators exit a full pool with `pop ax; stc; ret` inside a far export; `PlotLinePixel`
always writes colour 0Fh; GAL's text-control dispatch has no bound check (0x21DF); `FadeToPaletteReg`
for process 0 overwrites `PaletteColourCount`; `FanForceAtPoint` divides by only the low word of
|d|^2+1; JetPack's overflow exit zeroes vx (0xA169).

### Phase D: original behaviour proven by the JS transcriptions (2026-12-11)

Every item below was found while transcribing `PROCESS.RKO` and is confirmed by a differential
test against the original machine code (`tools/src/game/lemmings/`). These are the game's real
behaviour, quirks included; a faithful port must keep them. The routine headers in
`asm/PROCESS.asm` were corrected to match (33 headers).

- **Walk/fall:** the walker stores the probed position before checking the result, so it steps
  into a wall first; with no ground, y drops by 3 before the fall starts. The parachute switch is
  a jump (y doesn't advance that tick), the floater switch a call (y advances). Fall distance
  counts the landing row.
- **ProcessLemmings:** `TotalIn` counts free slots among the first `TotalReleased`; when
  `TotalReleased` = 0 it is not written and `ProcessObjSlots`/`CheckProjectilesVsBalloons` are
  skipped.
- **Roller/Skier:** Skier is a modified copy of Roller: it goes to state 42h at speed >= 3
  (Roller: 4), its facing test is `dir == 1`, it drifts +-1 toward +-20h and lands at
  TraceHitY+2 without clamping. `ActivateSkier` always sets category 1. Their slope-test and
  fixed-point helpers are exact copies. Init routines fall through into a nested tick.
  `fLeavingIce` (shared byte 1158h, an unresolved import) is toggled, not set.
- **Terrain skills:** the builder's second obstacle test is at y-1 and a full brick moves 2 px;
  the club basher's y-1 test sits inside push/pop; the bomber's `BlastNearbyLemmings` flings the
  bomber itself straight up (state 41h) and has no 100-record cap; the scooper's `mov bl,0` on
  steel leaves BH = the cell flag byte.
- **Jumpers:** the pole vaulter walks into walls during its run-up (only a missing floor stops
  it); the shimmier (state 44) discards its grip test (`xor bh,bh`); the hopper (92) writes FX 17h
  and then FX 1 in the same tick and is never stunned; state 2 overwrites the impulse; state 133
  turns every tick from frame 5 on.
- **Flyers:** `FanDrift`'s signed guard can still overflow the divide (a crash in the original;
  `IcarusWings` skips the guard); magic carpet and hang glider move 2*dir; the parachuter always
  traces to y+1. State 22's step k drops up to k px, step 0 doesn't move, step -1 rises 1 px.
- **Projectiles:** the archer shoots once and phase 4 never returns to phase 2; the roper's shot
  counter can wrap to FFFFh; `LaunchRope` leaks its slot; the super lemming re-aims every flight
  tick; `ActivateThrower` doesn't set TransitionCategory on refusal; a negative step count in
  `LineProjectileStep` still steps once.
- **Hubs:** `DrawRopes` doesn't preserve DI, so `ProcessRopes` clears a phantom rope record at
  RopeSlots+21Ch (the real rope is freed a tick later); `BallisticStep` doesn't free a slot below
  the map; zero-length traces return tipX 0; `BuildRopeChainCode` with count 0 runs 65536 times;
  `CheckLemmingTerrainTriggers` runs a free slot through the Classic blocker test, sets FXNumber
  even when a switch/teleporter refuses, and its three jump tables (CollisionClass, Class7Sub,
  Type10) are unbounded (entry 13 jumps to 0x6C7).
- **Maps:** `RebuildBlockerMap`: `StampBlockerField` overwrites the loop counter CX, so after a
  stamp the scan runs ~65535 records round the segment (into the kernel stack) - reachable in a
  real game (Classic tribe, one blocker leaving while another stands). `StampAttractorZone`
  misbehaves for x in 8080h..FF70h. The rock climber's `add al,[vx]` doesn't carry into AH.

### Level setup, spawning, cursor, chains and terrain edits (2026-12-11)

Found while transcribing the rest of `PROCESS.RKO`, `L2.RKO`'s level setup and `VGA.RKO`'s
terrain-edit routines, each verified against the original (all 124 levels' setup byte-identical):

- **Spawning:** `InitALemming` (0x159/0x169) reuses BX, so the hatch timer is written to shared
  [2*CurrentStyle+6]. `InitProcess` holds only 10 hatches.
- **Chains:** `ChainInit` increments ChainCount before its SI=0 check and L2's `ObjInitChain`
  stores the advanced DI back, so chain offsets accumulate: a third chain lands in slot 3 and
  never swings, a fourth overruns the 5 records. `FanForceAtPoint`'s overflow guard (0x9BB5) is
  signed, so FanPower 8000h:0000 divide-faults. `ApplyFanToChains` writes to FFEEh/FFECh for a
  record with no owner.
- **Cursor:** `FindLemmingsUnderCursor` (0xBB1F) overwrites BX with the slot index, so in effect
  only the first lemming under the cursor is found, and free records are not skipped.
  `TryApplySkillAtCursor` doesn't bound its RuleTable index.
- **Drawing:** `DrawLemmSprites` still draws a detonated lemming's state extras; a fuse of 0
  wraps to FFFFh. `DrawObjSlots` doesn't bound its type table (objType > 6).
- **Level setup (`L2.RKO`):** the ObjectInitHandlers slots are 0Bh = bare ret
  (`ObjInitNopType11`), 0Ch = `ObjInitRegisterValve` (headers fixed). `LevelInit` 0x1271
  writes wCollNum twice via a leftover DI; `BuildLemmingAnimList` hangs (`jmp $`, 0x1DDC) once
  20h animations are listed; `SwapBuffers`' two-page path (0x37C9) swaps SCREEN1+6/+8 among
  themselves; the L2CL handler writes the palette through the ES `ReadBytes` returns.
- **Terrain edits (`VGA.RKO`):** `DigGatherCell`'s copy-on-write excludes tile 0, so digging a
  tile-0 cell edits the shared tile-0 graphics in place (burning does copy it). The sprite id
  bound check compares the id with the pointer to entry 0, not a count, so for INTERN and style
  sprites no id is rejected. Burn and dig take the map row stride from (MAP.pixWidth>>2)&~3. In
  `DecodeL2SSPlaneCopy` AH still holds the plane size's high byte, so a sprite plane of 100h
  bytes or more skips 256 bytes too far (latent: no sprite PROCESS burns is that large). The
  scratch area holds 24 cells. Out of blocks: `PutPixelInBack` and burn set the border colour
  and hang; dig returns through pTopStack. In dig's fresh-allocation path the background tile 0
  goes to [rec+6] instead of [rec+4].

### Rendering and the in-level frame loop (2026-12-11)

Found while transcribing `VGA.RKO`'s drawing and `L2.RKO`'s `MainLoop` (verified byte for byte,
including VRAM, VGA registers and the port log; main loop over 30,000 frames on 31 levels):

- **Frame order (`MainLoop` 0x3EA / `GameTickDispatch` 0x463):** CheckCursor, InitALemming,
  ProcessChains, fill particles, ProcessLemmings, LevelTimerTick (3 times in fast forward), then
  DrawLemmSprites. `ScanBlockRecordsAndQueueFX` runs even while paused. The third fast-forward
  pass hands ProcessLemmings' leftover AX to the object tick handlers.
- **Panel:** 12 icons: 8 skills, pause (8), nuke (9), fan (0Ah), fast forward (0Bh). There is no
  release-rate control.
- **Restart:** `StartNewGame` pushes CS:05B6 (0x3E1) on every entry, including after
  `RestartGame`, and `MLOut` pops only one, so MLOut's tail runs once more per restart.
- **Object ticks:** `TickFillEmitter` writes a point without counting it (0x409F-0x40D1); no
  shipped level uses its object type. The slider loop runs 65536 times when partCount-3 = 0.
- **Scrolling:** `ReplaceBack`'s edge copies are either/or (bit 8 skips the bit-10h test, bit 4
  the bit-2 test); a dirty run ending on a 0 byte copies one extra cell; the whole-page path
  doesn't clear the dirty map. `DrawTopStrip`'s dirty-map shift (0x482B) moves only bytes
  2-481h, leaving stale values. Top/Bottom/Left strips wrap a negative scrollX+10h by
  MAP.pixWidth, `DrawRightStrip` doesn't. `DrawTheBack` (0x20E) reads colTable[-1] at the
  level-start scrollX of -20h (an off-screen column). Block objects are drawn on the first
  frame by `DrawABackBlock`, which loops 65536 times for a width or height of 0.
- **Palette:** `FadePalette`'s fade-up wraps bytes >= FCh to 0-3 (0x34CF); fade-to-level compares
  signed bytes. `CycleOutline`'s `inc ch` is dead (CL is always 3).
- **Sprites/text:** `DrawSpriteShape` cuts clip amounts to 8 bits, clips only one side per axis,
  and the silhouette adds the colour instead of replacing it. `DrawExpPoints` always starts at
  colour 0 (AX = A000h at 0x3B56). `DrawChar`/`DrawMChar` rely on PrintText's ES = A000h.
  `MeasureWordWidth` leaves AX = the last width, so centre/right alignment is wrong on two exits.
  PrintText code 0Ch ORs in 0FDh instead of clearing bit 1, so the BOBFontDraw path is
  unreachable. `DrawPointList` treats count 0 as 65536; `DTGetVal` prints characters past '9'
  for values >= 100. The cursor's `loop` runs 65536 times at x <= 10h or y = 0.
- **DrawFillPixels** adds (y&7)*60h to the destination (0x382B) and clears keep = 0 records even
  when not visible.

## Phase B findings and corrections (2026-12-10) - READ FIRST

Phase B of `docs/lemmings_2_toolchain_and_decompilation_plan.md` classified nearly every byte of all
nine units, using the generated, byte-identical sources in `asm/` and the evidence recorded in
`docs/asm/<MODULE>.manual.json`. **Where this section contradicts older passes further down, this
section wins.** Items marked (verified) were re-checked against the generated source when merged;
the rest are as reported by the classification passes, each with evidence in the manual.json comment
at the offset given.

### Corrections to earlier passes
- **`LemmStateDispatchTable` is in `PROCESS.RKO`'s code blob at 0x29A, not the shared chunk, and has
  139 entries (states 0-138), not 54** (verified: `mov bx, cs:[bx+29Ah]` at 0x270; the table runs to
  0x3AF where `sub_3B0` begins). States 64-138 are internal states. The shared export `IconsType`
  at 0x29B is a coincidental neighbour. `SkillActivationTable` (code 0x7C15) also has 139 entries;
  `RuleTable` is 139 x 4-word bitmasks (one bit per skill, one mask per state) that
  `TryApplySkillAtCursor` tests; code 0x7726 is a 139 x 8-byte per-state init table.
- **`VGA.RKO` has no self-modifying code.** `DrawTopStrip`/`DrawBottomStrip`/`DrawLeftStrip`/
  `DrawRightStrip` write through DS to shared-chunk 0x38AE (two 26 x 48 tile-redraw maps at 0x38AE and
  0x3E1E), which only coincides numerically with `DrawPointList`'s code offset (verified: the writes use
  `ds:` operands with shared-relative fixups; nothing stores through CS).
- **`DO_THE_ANIM` writes Graphics Controller index 4 (Read Map Select)**, not the raster-op register.
- **`GAL.RKO`'s 6th opcode table (0xF01) is indexed by a fetched byte's low nibble, so all 16 slots are
  reachable**, not just slot 15. The shared trap at 0xFF6 sets the VGA border to red (attribute
  register 0x11 = 4); it is not a keyboard-ISR installer (Ghidra's name was wrong). The INT 09h install
  is `sub_1026`, called from `gal`. The "[0x1dc8] loader-callback table holding ParseIFF" was a misread:
  shared 0x1DC6/0x1DC8 is a sprite-frame far pointer; the `ParseIFF` relocation is in the code blob at 0x1DCA.
- **`CheckBackCollision`'s table has 15 entries**; the supposed 16th is the first instruction of the
  ChainRelease handler at 0x3BB5.
- **`L2.RKO`'s skill-name table starts at 0x30AB**: 52 fixed 13-byte records, and it is used
  (`lea si,[bx+30ABh]` at 0x2FDF copies the selected skill's name into the panel text).
- **`RestartGame`** (0x63F) is `jmp 0x30D` back into `StartNewGame`; Ghidra's `ProcessPendingFX` label at
  0x641 sits inside that jump.
- **`PROCESS.RKO`'s `CollisionClassJumpTable` (0x482) has 13 entries**; 0x49C is code.

### New findings
- **`ARK.ANM` player:** `DO_THE_ANIM` (VGA.RKO) opens "ark.anm" (shared 0x450A). The first 0x300 bytes are
  read straight into `LevelPalette` (6-bit VGA DAC values), then one key frame and 99 delta frames, each
  4 planes x 16,000 bytes. Opcodes: `00 n v` run; `01..7F` literal; `80` + word = extended
  skip/literal/run; `81..FF` skip ("keep": zero-fill in the key frame, copy previous frame in deltas).
  **Confirmed and implemented** (`tools/src/lib/anm.js`; spec with evidence in
  `docs/lemmings_2_anm_format_notes.md`); the decode consumes the file exactly. The only caller is
  `L2.RKO` 0x0BFC, after a check over all 12 tribes' records - likely the end-of-game animation.
- **Complete `GAL.RKO` opcode -> handler map** across all six tables: see `docs/asm/GAL.manual.json`
  (tables at 0x61B, 0x7F3, 0xACF, 0xC19, 0xDBF, 0xF01). `GAL.RKO`'s IFF section-handler table (0x1DD2)
  maps L2SS -> `LoadSpriteShapes`, L2SF -> `LoadSpriteFrames`, L2SA/L2SI/L2PD/L2PI/L2TM/L2TI -> internal
  handlers (tags stored byte-reversed), so those two exports are ParseIFF section callbacks. Script
  slot 0 is `snasm\script.obj`, a leftover SN Systems build artifact.
- **The interactive console is dead code in the retail kernel:** `ConsoleLoop` (L2.EXE 0x138) is never
  referenced; commands only run from `.RKB` scripts. `RunScript` (0x447): script = argv[0] + ".rkb",
  read byte by byte, LF executes, CR ignored, `#` lines are comments, tokens lowercased, unknown
  commands retried as `<name>.rkb`. Unresolved imports point at a Soft-ICE back-door trap (INT 3 with
  SI='FG', DI='JM') that then hangs. Limits: 0x200 publics, 0x200 pending fixups, 4 KB name pool.
- **Simple relocation modes** (kernel): bit 0 adds the module's shared-chunk offset; otherwise bit 1
  clear stores the shared segment, bit 1 set the module's own code segment. A mode-2 `CALLF` is a far
  call into the same module (e.g. LOAD's call to its own `MoveFPtr`).
- **Anti-tamper check in `L2.RKO`:** 0x36FE sums the code bytes below 0x36FE, `ColdStart` stores the sum
  at shared 0x545A, and 0x371F turns the border red on mismatch (0x371F has no caller in this module).
- **Joystick-as-mouse:** `L2.RKO` installs a full fake INT 33h handler (0x2B67) when the joystick is the
  input device. `LoadLemmings` builds a ParseIFF table at run time (shared 0x2B9A) of `{LMxy, 0x1F00, CS}`.
- **Physics/graphics tables in `PROCESS.RKO`:** explosion particle frames for `DrawExpPoints` (53 x 0xA0
  bytes at 0x15C4); `DrawPointList` chain-code tables (Pole Vaulter, 53 records at 0xD4D; 18 records at
  0x1504); chain physics sine/angle/arctangent/squares tables.
- **Amiga leftovers:** `PROCESS.RKO` 0x8EE2-0x90E2 is 512 unread bytes of byte-swapped 68000 code.
- **Original bugs:** `EmsError` indexes its message table with BL instead of AL; TEXT control code 0Ch ORs
  flags with FDh instead of ANDing; the kernel's command lookup stops on a name starting with 80h but the
  list ends with 0Ah; `PROCESS.RKO` steps `di` by one byte while scanning a word list at 0x7E2.
- **`VGA.RKO` shared chunk:** `Lemmings` = 100 records x 0x42 bytes; `ScreenYTable` = 160 words; a second
  768-byte working palette at 0x3517 for fades; a 128 x 10-byte draw queue at 0xF02.

## The eight `.RKO` modules

All in the repo root, sizes as shipped. Export/import counts below are now **fully confirmed** by parsing
every name table byte-for-byte (see "Confirmed container format" below) - not estimated from `strings`.

| File | Size | Names (exports / imports) | Subsystem |
|---|---|---|---|
| `AUTORUN.RKO` | 968 | 9 (3 / 6) | Startup driver detection, top-level error handler. Exports: `AutoClose`, `AutoRun`, `ErrorHandler` |
| `TEXT.RKO` | 649 | 5 (1 / 4) | Font/text rendering. Exports only `PrintText` - `DrawChar`/`DrawMChar`/`BOB`/`BOBFontDraw` are imports (resolved against `VGA.RKO`, which exports `DrawChar`/`DrawMChar` itself, and `BOBS256.RKO` for `BOBFontDraw`) |
| `BOBS256.RKO` | 9803 | 18 (18 / 0) | 256-color sprite ("BOB" = Blitter OBject) system - **zero imports**, a fully self-contained leaf module. Very likely the runtime consumer of the L2SS-decoded pixel data `tools/src/lib/l2ss.js` already reproduces |
| `LOAD.RKO` | 9816 | 14 (9 / 5) | File I/O layer - the real reference implementation for every `.DAT` format already documented in `docs/` and `tools/src/lib/`. Exports: `FreeFile`, `OpenFile`, `MoveFPtr`, `FreeCache`, `ReadBytes`, `CacheFiles`, `LoadFile`, `CloseFile`, `ParseIFF` |
| `GAL.RKO` | 21648 | 28 (6 / 22) | Very likely the interpreter for `FRONTEND/SCRIPTS/*.GAL`, currently undocumented anywhere else in this repo. Exports: `ProcessArray`, `BobArray`, `gal`, `LoadSpriteFrames`, `LoadSpriteShapes`, `LoadStyle` |
| `VGA.RKO` | 41842 | 115 (70 / 45) | Core VGA blitting / backbuffer management - the largest export surface after `L2.RKO`. All 56 function exports traced; the other 14 are shared-state data |
| `PROCESS.RKO` | 53909 | 59 (29 / 30) | The lemming AI/physics simulation tick - "the game" in the everyday sense. Exports: `PMASK`, `ProcessLemmings`, `CurrentLemDelay`, `ChainCount`, `TotalHome`, `TotalLemmings`, `InitALemming`, `pNextToNuke`, `IconsType`, `DrawLemmSprites`, `FanPower`, `InitProcess`, `LemmingDelay`, `TeleporterBase`, `TotalReleased`, `ValveBase`, `pValve`, `nValve`, `fNuke`, `LemmingLoadList`, `pTeleporter`, `nTeleporter`, `TotalIn`, `ResetChains`, `ProcessChains`, `ChainInit`, `ChainRelease`, `RuleTable`, `CheckCursor` |
| `L2.RKO` | 51303 | 183 (96 / 87) | Game-flow/state glue and the real entry point (**by far** the biggest export surface - 96 names, mostly shared game-state globals: level data, input, panel/icon UI state, screen buffers). `FXNumber`/`PlayFX`/`PlayTune`/`FanFare` are directly suggestive of audio triggering - the natural place to resume the audio driver's unresolved channel-B-trigger question (see `docs/lemmings_2_audio_driver_notes.md`). Also exports **`ColdStart`**, the real game entry point |

Total: `L2.EXE` (17057) + all eight modules ≈ **207 KB of hand-written x86**, roughly 6-7x the size of
`ADLIB.BIN` (which by itself took a full multi-session effort to map to its current state). "Full analysis"
at that level of rigor across all of this is realistically a multi-session effort; the phasing below is
designed so each phase produces a real, useful, stopping-point result on its own.

## Confirmed container format - COMPLETE AND VALIDATED

Every field, every section, and the full on-disk layout are now confirmed by disassembling `L2.EXE`'s
`BindModule` and everything it calls (21 functions total, all located and named in the shared Ghidra
project). Independently validated by writing the format as an arithmetic formula and checking it predicts
the **exact** byte size of all 8 real `.RKO` files with **zero discrepancy on any of them**:

```
AUTORUN.RKO   actual=968    predicted=968    MATCH
BOBS256.RKO   actual=9803   predicted=9803   MATCH
GAL.RKO       actual=21648  predicted=21648  MATCH
L2.RKO        actual=51303  predicted=51303  MATCH
LOAD.RKO      actual=9816   predicted=9816   MATCH
PROCESS.RKO   actual=53909  predicted=53909  MATCH
TEXT.RKO      actual=649    predicted=649    MATCH
VGA.RKO       actual=41842  predicted=41842  MATCH
```

Further validated by `tools/src/lib/rko.js` (a from-scratch second implementation of this whole spec) and
`tools/test/rko.test.js` (27 passing tests across all 8 files, including the same exact-byte-accounting
check as a permanent regression test), and by real disassembled code: `TEXT.RKO`'s `PrintText` export
starts at exactly the offset its export descriptor claims, and every one of its relocation-identified
import call sites lands precisely on a real `CALLF 0000:0000` placeholder in the disassembly (see "Phase 2:
`TEXT.RKO`" below).

### The 16-byte header - all 8 fields confirmed

```
offset 0x00 (word0): total name count
offset 0x02 (word1): own-export count - first `word1` names in the name table are this module's own
                      exports; the remaining `word0-word1` are imports
offset 0x04 (word2): byte size of a "shared chunk" appended to a session-wide, cross-module shared data
                      segment (see "The shared chunk" below) - 0 when a module contributes nothing to it
offset 0x06 (word3): count of name-based (4-byte record) relocations applied to the shared chunk - always
                      0x0000 in every shipped file; the machinery for this exists (same code path as word6)
                      but is never actually exercised on disk
offset 0x08 (word4): count of simple (3-byte record) relocations applied to the shared chunk
offset 0x0A (word5): byte size of this module's own private code+data blob - passed directly to the
                      kernel's `AllocMem(size, type=2)` and used as the exact `INT 21h` read length when
                      loading it into the freshly allocated segment
offset 0x0C (word6): count of name-based (4-byte record) relocations applied to the private code+data blob
                      - this is where cross-module IMPORT RESOLUTION actually happens
offset 0x0E (word7): count of simple (3-byte record) relocations applied to the private code+data blob
```

### Full on-disk layout

```
[0x00-0x0F]  16-byte header (above)
[0x10 ..]    name table: word0 entries, each [1-byte len=strlen+1][ASCII name][0x00] (no addresses inline -
              see "The name table" below for how addresses actually get assigned)
[..]         word1 x 4-byte "export descriptor" records (read by BindModule_RegisterExports)
[..]         word2 bytes: the "shared chunk" (read by BindModule_ReadSharedChunk into a session-wide
              shared segment, only present/nonzero for modules that contribute to it)
[..]         word3 x 4-byte name-based relocation records for the shared chunk (always 0 entries in
              practice - word3 is always 0)
[..]         word4 x 3-byte simple relocation records for the shared chunk
[..]         word5 bytes: this module's own private code+data blob (read by
              BindModule_ReadPrivateCodeAndFixup directly into its freshly AllocMem'd segment, offset 0)
[..]         word6 x 4-byte name-based relocation records for the private code+data blob - IMPORT
              RESOLUTION happens here
[..]         word7 x 3-byte simple relocation records for the private code+data blob
[EOF]
```

### The name table and how export addresses are actually assigned

Read by `BindModule_ReadNameTable` (`1000:0d95`, previously the "unnamed function between the header read
and `RegisterExports`" - this was the missing piece that made the layout click into place): one entry at a
time, `word0` iterations, each a 1-byte length read followed by that many bytes (name+null) read directly
into a **fixed kernel buffer at `0xc0e`**, stripping the length byte - leaving a clean run of `word0`
back-to-back null-terminated strings. `SeekNameSlot`/`SeekNameSlot_Walk` (`1000:139e`/`1000:137e`) walk
forward through this buffer by counting null terminators, i.e. `SeekNameSlot(N)` seeks to the start of the
N-th string (0-based) - this is how every other piece of `BindModule` refers to "which name" by a small
integer index instead of a string compare.

Confirmed structurally identical to `L2.EXE`'s own 15-entry kernel public-symbol table (raw file offset
`0x3d13`) - except the kernel's table is simpler: a flat array of 4-byte addresses follows all the names
directly (one per name, all 15, high word always 0 - pure offsets into kernel segment `0x1000`), which is
exactly how all 15 kernel functions used throughout this document were originally located and named.

`.RKO` modules don't store addresses this simply because their exports need real linking. Each of the
`word1` **export descriptor** records (4 bytes, read one at a time by `BindModule_RegisterExports`) is:
`[byte 0: name-table index, fed through SeekNameSlot][byte 1: 0=shared-chunk-relative/nonzero=
module-relative segment flag][word bytes 2-3: the offset itself]` - **CONFIRMED**, closing what was the
last open question in the container format: the offset is simply stored verbatim in the descriptor, not
computed from an external counter as first suspected (an earlier pass misread `[0x1c12]` - the register
`BindModule_RegisterExports` loads the offset from - as a persistent cross-iteration counter; it's actually
just an alias for bytes 2-3 of the *current* iteration's own 4-byte read buffer, `0x1c10+2`). Verified
directly against `TEXT.RKO`'s own `PrintText` export descriptor (`00 01 01 00`: name-index 0,
module-relative, offset 1) - and offset 1 is exactly where `PrintText`'s real code starts in the extracted
code blob (see "Phase 2: `TEXT.RKO`" below). If the flag byte is 0 (shared-chunk-relative), `[0xb04]` (the
shared chunk's current write offset) is added on top - i.e. the stored offset is relative to the *start of
this module's own contribution* to the shared chunk, not the shared chunk's absolute start.

The resolved (name-index, segment, offset) triple becomes a new 8-byte entry in the **global
exported-symbol table** (a growing array tracked by a 32-bit byte counter at `[0xb00]`/`[0xb02]`): `+0x0`
offset, `+0x2` segment, `+0x4` a unique numeric ID from `InternNameGetId` (`1000:1308` - normalizes the
name to lowercase in the `0xc0e` pool and returns a session-wide sequential ID), `+0x6` the binding
module's index, `+0x7` padding. This table is what `CallPublic`/`CheckPublic` search at runtime - matches
the error strings `"Too Many Publics max is %d"` / `"Public not found"` found in `L2.EXE`'s string table.

### The shared chunk

`BindModule_ReadSharedChunk` (`1000:0e8b`) reads `word2` bytes into a **fixed, session-wide kernel data
segment** (`[0x1c14]`) at a monotonically-growing offset (`[0xb04]`, permanently advanced by `word2` after
each module that contributes) - i.e. this is a single shared memory region that successive bound modules
each append their own chunk to, rather than each module's own private allocation. Not yet determined what
semantic purpose this shared region serves (candidate: shared game-state globals declared by multiple
modules, resolving to the same physical storage rather than each module keeping its own copy) - a good
target for a future pass once module code itself is being read.

### Relocations: two record formats, three patch modes, applied via a deferred/incremental linker

**Name-based records** (4 bytes, applied by `ApplyNameRelocations`/`1000:0f7e`): `[word: bits 0-5 = a
name-table index (6 bits, 0-63; fed through `SeekNameSlot`), bits 14/15 = patch-mode flags][word: target
offset within the chunk being fixed up]`. **Correction**: this was originally read as a 5-bit index (bits
0-4, 0-31) in both this doc and `tools/src/lib/rko.js` - every module up through `GAL.RKO` happens to have
fewer than 32 total names, so that silently worked. Cross-referencing `PROCESS.RKO`'s disassembly against
its own relocation table (59 total names) caught the bug directly: relocations for names at index 32+
(`AddBOB`=42, `DrawPointList`=43, etc.) were aliasing onto unrelated low-index names (`FanPower`=10,
`InitProcess`=11, ...) whenever the 6th bit of the real index was set - every `DrawLemmSprites` call site
had been silently misattributed before the fix. Widening the mask to 6 bits resolved every relocation in
`PROCESS.RKO` to a real, contextually sensible name with zero discrepancies; `tools/src/lib/rko.js` and its
test suite (`tools/test/rko.test.js`) are fixed and have a regression test for this specific class of bug.
The named symbol is looked up in the global exported-symbol table
(`CheckNameAlreadyRegistered`/`1000:12a8` -> `ResolvePublicAddress`/`1000:13a9`, both walking the same
8-byte-entry table `RegisterExports` builds). **If found**, the resolved offset/segment gets patched into
the target location - 1-byte add (neither bit 14/15 set), 2-byte add (bit 15), or 2-byte set (bit 14) -
this is where cross-module IMPORT RESOLUTION happens. **Addendum (2026-12-10)**: bit 13 (`0x2000`) is set in every one of the 1,426 name records across all 8 shipped files and bits 8-12 are always clear; bit 13 clear means self-relative (the kernel subtracts patch offset + 2 before patching, at image 0xFCE/0xFEB), set means absolute - so every shipped record is absolute. No shipped record uses the 1-byte-add mode. **If not found** (the exporting module isn't bound
yet), `AddPendingFixup` (`1000:11f0`) records a 12-byte entry in a global pending-fixups pool and chains it
onto the *requesting* module's own bound-module-record linked list (see below) instead of failing -
`BindModule_ResolveImportChains` (`1000:1032`), called at the very end of every `BindModule`, walks every
currently-bound module's chain looking for entries that can now be satisfied. **This is a genuine
deferred/incremental linker**: an import unresolved at bind time doesn't error, it waits and gets patched
in retroactively once a module providing it is later bound - exactly why `TEXT.RKO` can import
`BOBFontDraw` even though `BOBS256.RKO` binds *after* it per `EDITOR.RKB`'s order. Matches `L2.EXE`'s
string table verbatim: `"ERROR : A call/jump to an unresolved external was made"` / `"unable to locate
reference"` / `"No Free Unresolved slots are available"` (the last one is `AddPendingFixup`'s own
512-slot-pool-exhausted error path).

**Simple records** (3 bytes, applied by `ApplySimpleRelocations`/`1000:0f3b`): `[byte: mode][word: target
offset]`, no name lookup - a pure structural fixup. Three modes by the low 2 bits of the mode byte: add the
current chunk's base offset (self-relative fixup), set to the shared kernel segment value, or set to
whatever segment is live in the caller's context (the module's own private segment, or the shared segment,
depending which relocation pass is running).

### Kernel-side data structures

- **Bound-module table**: fixed array at kernel address `0xb0b`, 8 bytes/module, current count at `0xb08`.
  `+0x0` pending-fixup count, `+0x2`/`+0x4` pending-fixup chain head/tail pointers (into the global pool
  `AddPendingFixup` manages), `+0x6` a numeric ID (from `InternNameGetId`) for the module's own filename.
- **Global exported-symbol table**: see "The name table" above.
- **Global pending-fixups pool**: up to 512 12-byte slots (`AddPendingFixup`'s `MOV CX,0x200` scan limit),
  each `+0x0` next-pointer (chain), `+0x2` target offset, `+0x4` target segment, `+0x6` the requested
  name's numeric ID, `+0x8`/`+0x9` a backed-up original value from the target location (probably an addend
  combined with the resolved address once found), `+0xa` occupied sentinel (`0xff`), `+0xb` the original
  relocation record's type/mode byte (preserved so the deferred patch applies the right patch mode later).

## `BindModule`, fully traced (`L2.EXE`, entry `1000:0cc9`)

Found via `L2.EXE`'s own 15-entry kernel public-symbol table (raw file offset `0x3d13`). All 15 kernel
functions plus `BindModule`'s full call graph - 21 functions total - are now created and named in the
shared Ghidra project (`L2.EXE.0`):

```
BindModule (1000:0cc9)
  copy filename argument into a fixed 63-char buffer at 0xab2
  -> BindModule_OpenFile               (0d38)  INT 21h/AH=3Dh open, handle -> [0xab0]
  -> BindModule_AllocModuleRecord      (0d12)  zero a new 8-byte slot in the bound-module table at 0xb0b
  -> BindModule_ReadHeaderAndAllocMem  (0d58)  read 16-byte header -> 0x1c1d; AllocMem(word5, type=2);
                                                 GetMemPointer -> segment [0x1c18]
  -> BindModule_ReadNameTable          (0d95)  read word0 name-table entries -> packed string pool at 0xc0e
  -> BindModule_RegisterExports        (0dcd)  loop word1 times: read a 4-byte export descriptor, register
                                                 an entry in the global exported-symbol table
       -> SeekNameSlot (139e) -> SeekNameSlot_Walk (137e)   [seek to name-table index N]
       -> InternNameGetId (1308)                             [assign/reuse a numeric ID for the name]
  -> BindModule_ReadSharedChunk        (0e8b)  read word2 bytes -> shared kernel segment [0x1c14] at
                                                 growing offset [0xb04]; apply word3 name-based + word4
                                                 simple relocations to it; advance [0xb04] by word2
  -> BindModule_ReadPrivateCodeAndFixup (0f05) read word5 bytes -> this module's own segment [0x1c18]
                                                 offset 0; apply word6 name-based + word7 simple relocations
       -> ApplyNameRelocations (0f7e)     -> CheckNameAlreadyRegistered (12a8) -> ResolvePublicAddress (13a9)
                                           -> AddPendingFixup (11f0)  [if unresolved]
       -> ApplySimpleRelocations (0f3b)
  -> BindModule_CloseFile               (0d48)  INT 21h/AH=3Eh close
  -> BindModule_ResolveImportChains     (1032)  for each of the [0xb08] bound modules, walk its pending-
                                                  fixup chain and patch anything now resolvable
  increment [0xb08] (bound-module count)
```

## `L2.EXE`'s own entry point

Imported into Ghidra as `L2.EXE.0` (`x86:LE:16:Real Mode`, MZ loader auto-detected 3 real segments:
`CODE_0` at `1000:0000-1000:1edf` ~7.9KB, `CODE_1`+`DATA` sharing segment `11ee` ~8.6KB+40.8KB). Ghidra's
auto-analysis found 0 functions initially (same weak 16-bit real-mode auto-analysis behavior seen with
`ADLIB.BIN` - functions need to be created manually from disassembly, not discovered; 23 have been created
so far this pass). Entry point `1000:0000`, disassembled:

```
1000:0000  MOV AX,0x11ee              ; point DS at the data segment
1000:0003  MOV DS,AX
1000:0005  MOV word ptr [0x653],0x0   ; zero two state flags
1000:000b  MOV byte ptr [0x610],0x0
1000:0010  MOV AH,0x4a                ; DOS SETBLOCK - shrink own memory allocation
1000:0012  MOV BX,0x640
1000:0015  INT 0x21
1000:0017  PUSH CS  \ CALL 0x008c     ; four init subroutines
1000:001b  CALL 0x141c
1000:001e  CALL 0x0bd8
1000:0021  PUSH CS  \ CALL 0x0044
1000:0025  PUSH CS  \ CALL 0x0067
1000:0029  PUSH CS  \ CALL 0x0083
1000:002d  CALL 0x1473                ; <- the console/interpreter loop; runs until "exit"/"quit"
1000:0030  MOV AX,0x4c00 \ INT 0x21   ; DOS terminate
```
`0x1473` is almost certainly the command-line interpreter that implements `bind`/`call`/`lpublics`/etc. and
processes `.RKB` script files - not yet disassembled.

## Plan of attack

### Phase 0 - crack the `.RKO` container format (prerequisite; blocks everything else) - DONE

Every header field, the full on-disk layout, both relocation record formats, the export-offset formula, and
the deferred-linker mechanism are confirmed by disassembly and independently validated three ways: (1) a
formula that predicts all 8 real files' exact byte size with zero discrepancy, (2) `tools/src/lib/rko.js` -
a from-scratch second implementation, cross-checked against real files in `tools/test/rko.test.js` (27
tests, all passing), and (3) real extracted code (`TEXT.RKO`'s `PrintText`) matching the export descriptor's
claimed offset exactly and its relocation-patched call sites landing precisely on real `CALLF 0000:0000`
placeholder instructions (see "Phase 2: `TEXT.RKO`" below). Nothing about the container format remains
open except the semantic purpose of the "shared chunk" (mechanically fully understood, meaning not yet
inferred - not blocking).

**This unblocks Phase 2 directly**: for any `.RKO` file, the exact file offset where its private code+data
blob starts (and its length, `word5`) is now computable directly from the header + measured name-table
size + `word1`/`word2`/`word3`/`word4` - no more guessing needed for Ghidra imports.

Deliverable: this document, plus `tools/src/lib/rko.js` and `tools/test/rko.test.js` (both done).

Not done, optional: launching the game under DOSBox to check whether the interactive console
(`bind`/`call`/`lpublics`/`lnames`) is reachable at runtime - would no longer add much for the container
format (fully cracked by static analysis instead) but could still be useful later for confirming resolved
runtime addresses against Phase 2's static analysis.

### Phase 1 - `L2.EXE`'s kernel, fully mapped in Ghidra - IN PROGRESS

`BindModule` itself is now fully traced (see above) - all 15 kernel public functions are located and named
in Ghidra, along with `BindModule`'s full internal call graph (21 functions total: the file-loading steps,
the relocation engine, the name-interning pool, the pending-fixup deferred linker). Remaining: the console
command dispatcher at
`0x1473` and its `.RKB` script-line parser (`bind`/`call`/`lpublics`/`lnames`/`alias`/`avail`/`exit`/
`quit`), `CallPublic`/`CheckPublic`'s actual symbol-table search algorithm (found and named, not yet
disassembled), the DOS/EMS memory managers (`AllocMem`/`GetMemPointer`/`FreeMem`/`GetFreeMem`, found and
named, not yet disassembled), the error-handler chain (`DOSError`/`MemError`/`KernelError`, found and
named), and the four still-unlabeled init calls from the entry routine (`0x008c`, `0x141c`, `0x0bd8`,
`0x0044`, `0x0067`, `0x0083`). Small and self-contained - comparable in scope to the already-completed
`ADLIB.BIN` work, and now substantially underway rather than merely planned.

Deliverable: fold into this document, or split into `docs/lemmings_2_exe_kernel_notes.md` once it grows
past what fits comfortably alongside the RKO format material.

### Phase 2 - import and map each `.RKO` module - STARTED

Technique confirmed working end to end on the first module. Suggested order, smallest and most
independently-verifiable first:

1. **`TEXT.RKO`** (1 export, 649 bytes) - DONE, see below.
2. **`AUTORUN.RKO`** (3 exports, 968 bytes) - DONE, see below.
3. **`LOAD.RKO`** (9 exports, 9816 bytes) - file I/O - DONE, see below. Confirmed as an excellent
   correctness oracle exactly as hoped: cross-validates both `tools/src/lib/gscm.js` (`OpenFile`'s magic-byte
   check) and `tools/src/lib/iff.js` (`ParseIFF`'s `"FORM"` tag check) against real game code.
4. **`BOBS256.RKO`** (18 exports, 9803 bytes) - sprite blitting - DONE, see below. All 18 exports mapped:
   object-pool lifecycle across 4 pool types, the core VGA planar blitter (real Graphics Controller
   register programming, confirming genuine 256-color planar/Mode-X rendering matching
   `tools/src/lib/planar.js`'s pixel layout at the runtime addressing level), a pluggable-callback drawing
   system (`BOBRoutineOpen`/`Draw`), a self-contained text renderer (`BOBFontDraw`, the function `TEXT.RKO`'s
   `PrintText` calls into), and a Cohen-Sutherland-clipped Bresenham line drawer (`BOBLineDraw`).
5. **`VGA.RKO`** (70 exports, 41842 bytes) - core blitting/backbuffer - IN PROGRESS, see below. The Mode-X
   video mode setup (`SetMode`/`GALSetMode`), `DrawChar`/`DrawMChar` (imported by `TEXT.RKO`'s
   `PrintText`), the terrain-tile rendering system (`DrawBlock`, `AnimateBlockObject`/`Dn`,
   `DrawPlaneMask`), the sprite/lemming draw-queue pipeline (`ResetBOBLst`/`AddBOB`/`DrawBOBs`,
   `DrawLemmings`, `AnimateSpriteObject`/`Dn`), the per-pixel sprite renderer (`DrawSpriteShape` - a
   4-way orientation remapping system for sprite mirroring), the palette system (`SetLevelColours`,
   including a real NTSC-luminance grayscale conversion path), and the complete cursor subsystem
   (`DrawCursor`/`CursorON`/`CursorOFF`/`MakeCursorFan`/`MakeCursorBox`/`MakeCursorCross`, plus a shipped
   debug HUD, `DrawDebug`, found alongside it) are mapped; 46 exports remain - by far the largest module
   in this repo, deliberately paced rather than rushed.
6. **`GAL.RKO`** (21648 bytes) - the payoff module: cracking this documents the currently-unspecified
   `FRONTEND/SCRIPTS/*.GAL` format.
7. **`PROCESS.RKO`** (53909 bytes) - the big one: actual lemming skills/physics/pathfinding logic.
8. **`L2.RKO`** (51303 bytes) - game-flow glue, and the place to finally chase the audio driver's
   unresolved SFX-channel-B trigger call (see `docs/lemmings_2_audio_driver_notes.md`).

#### `TEXT.RKO` - DONE

Workflow (repeatable for every remaining module): extract the private code+data blob (`tools/src/lib/rko.js`'s
`code` field, or the file-offset formula by hand) to a standalone `.bin`, import it into Ghidra as raw
`x86:LE:16:Real Mode` at segment 0 offset 0 (the runtime segment is dynamically allocated by DOS and
irrelevant to understanding the code itself - only cross-module absolute references need it, and those are
exactly what the relocation table identifies), then use the decoded relocation table to identify every
call/reference site to an imported symbol before disassembling (their `CALLF`/immediate operands are
literal placeholder zeros - `9A 00 00 00 00` - until patched at bind time, so Ghidra has nothing to name
them from on its own).

`TEXT.RKO`'s code blob is 551 bytes. Byte 0 is an unused stray `RETF`; real code starts at offset 1,
exactly matching the `PrintText` export descriptor's claimed offset (`00 01 01 00`) - the first live
validation of the export-offset formula against real disassembled code. `PrintText(SI=string, BP+0xa=flags,
...)` is a complete, readable text-rendering routine: word-wrap-aware character loop (calls a
`MeasureWordWidth` sub-routine via save/restore-`SI` lookahead to decide where to break), a per-glyph pixel
width lookup from a caller-supplied table, a control-code jump table for embedded escape sequences (one
handler decoded: absolute cursor repositioning via two literal words read from the string stream), and a
choice between two rendering backends selected by a flag bit - direct VGA framebuffer writes via the
imported `DrawChar`/`DrawMChar` (segment `0xA000`), or off-screen `BOBFontDraw`. All three `CALLF` import
call sites and the one `BOB`-handle immediate-load site were found by decoding the module's relocation
table and cross-checked byte-for-byte against the actual `9A 00 00 00 00` placeholders in the disassembly -
every single one landed exactly on the predicted offset. Both `PrintText` and its `MeasureWordWidth` helper
are created and named in the Ghidra project (`TEXT_RKO_code.bin`), with a full plate comment on `PrintText`
documenting the algorithm and what remains unexplored (the rest of the control-code table, two
centering-flag branches).

This is a strong end-to-end validation of the whole pipeline - container format, relocation decoding, and
the Ghidra-import technique - all confirmed against real, readable game code, not just header arithmetic.

#### `AUTORUN.RKO` - DONE

Same workflow, second module. Code blob is 664 bytes, 3 exports (`AutoRun`@0, `AutoClose`@0x22=34,
`ErrorHandler`@0xa5=165 - all module-relative, all confirmed by the export descriptors matching real
disassembled function starts again) plus 5 internal helpers, all now created and named in Ghidra
(`AUTORUN_RKO_code.bin`).

`AutoRun`/`AutoClose` are a clean environment snapshot/restore pair, run once at game boot and once at
exit: `SaveVideoModeAndPage`/`RestoreVideoModeAndPage` (`INT 10h AH=0Fh` get-mode, then `AH=0`/`AH=5` to
restore) and `SaveInterruptVectors`/`RestoreInterruptVectors` (`INT 21h AH=35h`/`AH=25h` for `INT 08h`
timer, `09h` keyboard, `33h` mouse - saved so the game's own custom handlers, see `L2.RKO`'s
`SetKInterrupt`/`ReSetKInterrupt`, can be unhooked cleanly). `AutoRun` also calls the imported `GetFreeMem`
once as a memory-usage baseline.

`ErrorHandler` (the kernel's top-level error handler, matching the "(c)1992 DMA Design\nError Handler"
string found via `strings` at the very start of this investigation) is now fully understood: restores the
environment via the same two restore routines `AutoClose` uses, redirects character output (imported
`RedirectCharOutput`), prints `"Error Handler : Error Number %0x"` (an embedded string at code offset
`0x1a6`) with the caller's error code via the imported `PrintF`, calls `GetFreeMem` again and diffs both
value pairs against `AutoRun`'s startup snapshot to compute exactly how much memory the session consumed,
then prints that as a second formatted report (`"%ld bytes Main memory used\n..."`, embedded string at code
offset `0x1e9`) via a second `PrintF` call - both embedded strings are exact matches for what `strings`
found in this file at the very start of this whole investigation. The function continues a little further
(imports `MEMError`/`DOSError`/`KernelError` are still referenced later per the relocation table) but the
core algorithm and every major beat is confirmed.

One additional structural finding from this module: `AUTORUN.RKO`'s header shows a nonzero shared-chunk
size (`word2`=22 bytes) but zero shared-chunk relocations - the 22 bytes are appended to the shared segment
verbatim, uninspected this pass. Its private code's simple relocations use mode `1` ("add `BP`") extensively
where `BP` is `[0x1c16]`, the *same* variable `BindModule_ReadSharedChunk` sets to this module's own
write-offset into the shared segment - i.e. the private code contains small hardcoded offsets (computed
at compile time assuming the shared chunk starts at 0) that get corrected at bind time to point into
wherever this module's actual contribution landed. This is likely how a module's code reaches its own
static data placed in the shared segment rather than in its own private blob - worth confirming when a
module with more shared-chunk activity gets mapped.

#### `LOAD.RKO` - DONE (all 9 exports; 3 internal helpers left as flagged future work)

Third module, and the first genuinely large one: 2235-byte code blob, 9 exports, and a **6842-byte shared
chunk** (by far the biggest seen yet - `AUTORUN.RKO`'s was 22 bytes, still uninspected). 152 simple
relocations (almost all mode `1`, "add `BP`") and 20 name-based relocations (10 import call sites). All 9
exports (`OpenFile`, `MoveFPtr`, `CloseFile`, `ReadBytes`, `CacheFiles`, `FreeCache`, `FreeFile`,
`LoadFile`, `ParseIFF`) plus 6 internal helpers are created and named in Ghidra (`LOAD_RKO_code.bin`) -
`CacheOneFile`, `FindCachedFileByBasename`, and `DosReadBytesChunked` are fully traced; `CopyFromCacheBuffer`,
`BulkReadIntoCacheBuffer`, and `ParseIFFSections` are named and plate-commented but not disassembled in
detail this pass (flagged as such, not asserted).

**Two headline results**, both real-code cross-validations of this repo's own format documentation:

- `OpenFile` explicitly checks for the `"GSCM"` magic bytes (as two 16-bit word compares, `0x5347`="GS"
  then `0x4d43`="CM") and, on a match, reads the next 4 bytes as the decompressed size - exactly
  `tools/src/lib/gscm.js`'s format (`magic(4)+decompressedSize(4)`).
- `ParseIFF` opens a file, reads its first 8 bytes, and checks the first 4 for the literal ASCII `"FORM"`
  tag (as `0x4f46`="FO" then `0x4d52`="RM") - an exact match for the FORM/IFF container format
  `tools/src/lib/iff.js` documents - then delegates to `ParseIFFSections` (not traced this pass - the
  natural next target for validating the section-header parsing itself) on success, or prints an error via
  the imported `PrintF` with an embedded message string on a mismatch.

**The full picture, a genuinely well-engineered file-cache subsystem**:

- **Cache slot layout, fully confirmed**: fixed table of 100 slots x 19 (`0x13`) bytes = 1900 (`0x76c`)
  bytes total (confirmed three independent ways - `FindCachedFileByBasename`'s search bound,
  `FreeCache`'s zero-fill size, and `CacheOneFile`'s field writes lining up exactly). Per slot: a
  null-terminated basename string at offset 0 (13 bytes - a DOS 8.3 filename, `FILENAME.EXT`+null, exactly
  fits), an `AllocMem` handle at `+0xd` (0 = empty slot, the emptiness convention every cache-searching
  function shares), and a 32-bit file size at `+0xf`/`+0x11`. This whole table, plus the "current open
  file" state fields that immediately follow it (`SS:[0x772]` onward), live in the **stack segment**
  (`SS`-prefixed addressing throughout) rather than a conventional data segment - a different convention
  than `AUTORUN.RKO`'s straightforward own-`DS` usage.
- **`OpenFile`**: extracts the path's basename, searches the cache (`FindCachedFileByBasename`); on a hit,
  adopts the cached entry's size and GSCM-checks the buffered data; on a miss, falls through to a real
  `INT 21h/AH=3Dh` DOS open + `AH=42h` seek-to-measure-size, then the same GSCM check.
- **`CacheOneFile`** (the routine that actually populates a cache slot, found via `CacheFiles` - not the
  "second lookup tier" it looked like from `OpenFile` alone): DOS-opens the file, measures its size,
  `AllocMem`s a buffer sized to the whole file, writes the slot's handle/size/name fields, then bulk-reads
  the entire file in via `BulkReadIntoCacheBuffer`.
- **`ReadBytes`**: three-way dispatch - GSCM decompression-read (not traced), bounds-checked in-memory copy
  for cached files (`CopyFromCacheBuffer`, no DOS I/O at all), or `DosReadBytesChunked` for real handles
  (correctly chunks `INT 21h/AH=3Fh` into 32KB blocks to work around DOS's 64KB read/segment limits).
- **`MoveFPtr`**: GSCM-aware seek - a not-traced logical-stream path for compressed files, a real
  `INT 21h/AH=42h` for real handles, or pure pointer arithmetic (bounds-checked against the cached size,
  no I/O) for cached files.
- **`CloseFile`**: a no-op (just clears a flag) for cached files, a real `INT 21h/AH=3Eh` for real handles.
- **`CacheFiles`**: takes a list of null-terminated filenames (`0xFF`-sentinel-terminated), calls
  `CacheOneFile` on each not already cached - batch preloading, plausibly used at level-load time.
- **`FreeCache`**: evicts everything (`FreeMem` on every occupied slot, then one `REP STOSB` zero-fill of
  the whole 1900-byte region). **`FreeFile`**: evicts one entry by basename match.
- **`LoadFile`**: trivially `OpenFile` + `ReadBytes` + `CloseFile` chained - confirms `OpenFile` is callable
  as an ordinary internal near-call, not just externally via the export mechanism.

**One genuine loose end, still flagged rather than resolved** (unaffected by this pass's cache-layout
findings): `OpenFile` internally calls `MoveFPtr` via a `CALLF` whose segment relocation is mode `2` ("set
to the shared kernel segment"), but `MoveFPtr`'s own export descriptor is module-relative (the *private*
segment) - both can't be simultaneously true of the same physical routine. Either the huge shared chunk
contains a second, parallel copy of some routines at matching numeric offsets, or there's a relocation-mode
subtlety not yet accounted for. Worth revisiting once a module's shared chunk contents get examined (still
completely unexamined for every module mapped so far - `LOAD.RKO`'s own 6842-byte one included).

#### `BOBS256.RKO` - DONE (all 18 exports)

Fourth module, and the first with genuinely complex low-level graphics logic: 9454-byte code blob, 18
exports, **zero imports** (fully self-contained, confirmed by header/relocation data alone before any
disassembly - no shared chunk, no name-based relocations, just 2 simple self-relative ones). **All 18
exports** plus 13 internal helpers are now mapped, covering the full object-pool lifecycle, the core VGA
planar blitter, a pluggable-callback rendering system, and self-contained text and line renderers.

**Confirmed architecture**: a pooled fixed-size-handle object system, not a flat one-struct-per-thing
scheme, with **four separate pools** sharing the same design (bitmaps, worlds, "routines", and fonts).
`BOBInit` sets up a "world" struct with 4 sub-arrays (18/18/12/46 bytes/element) laid out contiguously
after a fixed 0x120-byte header, with 4 running-count fields. `BOBBitmapOpen`/`BOBWorldOpen`/
`BOBRoutineOpen`/`BOBFontOpen` all share the same 3-mode dispatch shape (single open / list-of-opens / a
simpler CX-direct variant), each built from a per-pool trio of primitives with the same shape but distinct
counters/strides: `AllocHandleFromPool`/`AllocRoutineHandle` (bump a bounded counter, return a tagged
handle - bitmaps/worlds tag with `0x8000`, routines with `0x2000`, suggesting the tag bit itself encodes
pool/object type), `CopyOpenParamsIntoSlot`/`CopyRoutineParamsWithDefaults` (stamp parameters into the slot),
and `SlotAddressFromIndex`/`RoutineSlotAddressFromIndex` (`index*stride + array_base` - 18 bytes for
bitmaps/worlds, 12 for routines).

**Six exports are confirmed genuine 1-byte `RETF` no-ops** - not a disassembly artifact, checked
independently each time: `BOBBitmapClose`, `BOBWorldClose`, `BOBBitmapMove`, `BOBBitmapClear`,
`BOBRoutineClose`, `BOBFontClose`. This is now a complete, exhaustively-confirmed pattern: **every single
`*Close` export in this module is a no-op**, across all four object types. Pooled handles are never
individually freed or "moved"/"cleared" as such operations, only bulk-reset (presumably by re-running
`BOBInit` on the owning world). `BOBBitmapSwap` (offset `0x2192`) and `BOBBitmapCopy` (offset `0x21b1`) are
real, substantial functions by contrast: `BOBBitmapSwap` swaps two field pairs via `XCHG` (a classic
front/back-buffer flip), and `BOBBitmapCopy` resolves two handles then determines copy direction by
comparing source/destination extents - textbook overlap-safe (`memmove`-style) rectangular-region-copy
setup.

`BOBWorldClip` is a clean rectangle-intersection routine (clamp negative dimensions, take the min of each
extent pair, carry-flag-signal an empty result) - straightforward and fully understood.

**The headline result: the core VGA planar blitter is fully traced.** `BOBDraw` is a *dispatcher*, not the
blitter itself - it clip-checks, calls `SnapshotDrawRect` (stamps the draw rectangle into the target's
state, computing a mod-4 alignment value used later to select a blit variant), then hands off to two real
workhorse routines:

- **`ComputeSourcePlanarAddress`**: converts target-relative (X,Y) into a source byte offset within a
  bitmap's planar VGA data - `(X-originX)/4 + (Y-originY)*rowPitch`. The `/4` is the real, confirmed proof
  this is genuine VGA planar/Mode-X addressing (each byte holds 4 horizontally-adjacent pixels split
  across 4 color planes) - the exact model `tools/src/lib/planar.js` independently documents for tile/font
  data, now confirmed as the *runtime* addressing scheme too, not just the on-disk format. Handles a
  vertical-flip mode by adding the height to Y and negating the cached row pitch (so the blit steps
  upward instead of downward).
- **`BlitPlanarRect`**: real, standard low-level VGA Graphics Controller register programming (port
  `0x3CE`/`0x3CF`) - programs Set/Reset, Enable Set/Reset, Data Rotate, the Mode register (`0x40` = bit 6
  set = 256-color/shift mode, confirming the "256" in this module's name at the hardware-register level),
  and the Bit Mask register. Then for each of the 4 color planes: looks up a 2-word entry from a small
  per-alignment table (4 entries, indexed by the sub-doubleword X-alignment `SnapshotDrawRect` computed -
  one word refines the Bit Mask register, the other adjusts the destination pointer), then does a correct
  2D rectangle copy (`REP MOVSB` per scanline, advancing both pointers by `pitch - width` between rows),
  with **correct `>64KB` segment-boundary wraparound handling** on the destination segment (carry-checked,
  renormalized via a 4-bit shift). This is a complete, professionally-written, textbook VGA planar blitter
  - the single core rendering primitive nearly everything else in this module ultimately funnels through.

**A second headline result: `BOBRoutineOpen`/`BOBRoutineDraw` implement a pluggable-callback rendering
system.** `CopyRoutineParamsWithDefaults` stamps three function-pointer fields (`+0x4c`/`+0x50`/`+0x54`)
into every new Routine object, substituting built-in default stubs (code offsets `0x3d8`/`0x3dc` - trivial
trampolines wrapping `SnapshotDrawRect`/`ComputeSourcePlanarAddress`) for any the caller didn't supply.
`BOBRoutineDraw` itself is not a blitter at all - it clip-checks, then calls the object's three function
pointers in sequence via `CALLF [target+0x50]` / `[target+0x54]` / `[target+0x4c]`. With defaults, a
Routine draws exactly like a plain bitmap; game code can override any of the three callbacks for custom
rendering behavior (particle effects, special animations - the natural use case for a callback hook
sitting right where the standard blit would go).

**`BOBFontDraw`** (offset `0xcea`=3306) is a complete, self-contained text renderer targeting a BOB buffer
- the very function `TEXT.RKO`'s `PrintText` imports and calls for its BOB-buffer rendering path (see
`TEXT.RKO`'s own writeup above). Its character loop is strikingly similar to `PrintText`'s direct-draw path:
`0`=end (resets to a default color matching `BOBInit`'s own init constant, `0x102`), `0xd`(CR)=line-start
reset, `0xa`(LF)=next-line (not traced), `0x25`('%')=format-specifier handling (not traced), `0x5c`('\\')=
escape handling (not traced), any other character = draw one glyph (`DrawOneGlyph`, code offset `0x107b`,
not traced - presumably a thin `ComputeSourcePlanarAddress`/`BlitPlanarRect` wrapper for a single glyph).

**`BOBLineDraw`** (offset `0x159c`=5532) is a genuine clipped line-drawing routine, not a rectangle blit in
disguise: Cohen-Sutherland-style outcode clipping (a helper computes 2-bit region codes for an endpoint
against the target's bounds, bailing via carry if the line is fully outside), then the *identical* VGA
Graphics Controller register sequence `BlitPlanarRect` uses (port `0x3CE`, Mode register `0x4005` = 256-color
mode) before handing off to the real Bresenham pixel-stepping loop (code offset `0x17c7`, not traced).
Confirms line drawing and rectangle blitting share the same VGA hardware setup, differing only in pixel
stepping.

Not traced this pass, left as flagged future work rather than guessed at: the per-glyph draw internals
(`0x107b`), the Bresenham line-stepping loop (`0x17c7`), several escape-code handlers in `BOBFontDraw`
(`0xda6`/`0x1034`/`0x10c2`), two alternate line-draw sub-modes in `BOBLineDraw` (`0x1e5a`/`0x1db9`), the
`BOBFontOpen`-specific pool helpers (`0x3b3`/`0x3c7`), the second blit source path `BOBDraw`'s underlying
routines branch to (`0x619`), and the per-alignment lookup table's exact semantics (`0x5fd`, 4 entries).
None of these block understanding the module's architecture - they're implementation depth within
already-understood shapes.

#### `VGA.RKO` - FUNCTION EXPORTS DONE (56/56); 14 data exports labeled

Fifth module, and by far the largest: 19752-byte code blob, **70 exports** (more than double any module
so far), 45 imports, and a huge 17688-byte shared chunk. Given the scale, this was paced across multiple
sessions. **All 56 function exports are now traced and named**; the remaining 14 exports (`BlockDataSeg`,
`wBlockAlloc`, `BackBlockList`, `wMaxUniqueBlock`, `ScreenYTable`, `CURSOR`, `SpriteShapeSeg`, `Lemmings`,
`MAP`, `LevelPalette`, `BIOS`, `fFade`, `SCREEN`, `DRAW`) are shared global-state variables, not code -
each was already understood from context accumulated while tracing the functions that read/write them,
and all 14 are now labeled in Ghidra for readability in any future pass.

**Important structural realization**: many of VGA.RKO's 70 "exports" are not functions at all - they're
**shared global variables** (`SCREEN`, `MAP`, `CURSOR`, `BIOS`, `DRAW`, `fFade`, `LevelPalette`, and more),
living in the module's 17688-byte shared chunk and exported so other modules (`L2.RKO`, `PROCESS.RKO`) can
read/write the core rendering state directly by name rather than through function calls. `InitVGA` is the
master setup routine for this shared state: zero-fills a 1066-byte block, reads (but doesn't end up using)
the BIOS Data Area's stored CRT adapter port, computes screen-buffer pointers with the same `/4` planar
alignment seen throughout this codebase, and stamps default draw-callback addresses and panel/icon layout
constants into the shared fields.

**Headline result: the actual VGA Mode-X unchaining sequence, real and complete.** `SetMode` establishes
BIOS mode `0x13` (320x200 256-color) as a starting point (copies a mode-parameter table, reloads the
palette via `SetLevelColours`, sets CRTC register `0x13`/Offset). `GALSetMode` then does the textbook
"unchain VGA memory" technique: Sequencer register 4 (Memory Mode) - clear bit 3 "Chain-4"; CRTC register
`0x14` (Underline Location) - clear bit 6 "Doubleword mode"; CRTC register `0x17` (Mode Control) - set bit
6 "Byte Mode"; CRTC register `0x13` (Offset) reprogrammed again. This is exactly what makes the 4-plane
linear VGA addressing `BOBS256.RKO`'s `BlitPlanarRect` (and this module's own `DrawChar`/`DrawMChar`)
assume actually valid at the hardware level - the missing piece connecting "the blitter code assumes
Mode-X" to "and here's where Mode-X actually gets turned on."

**`DrawChar`/`DrawMChar`** (offsets `0x4078`/`0x4119`) are the two functions `TEXT.RKO`'s `PrintText`
imports for its direct-VGA rendering path (closing that cross-module loop, same as `BOBFontDraw` did for
the BOB-buffer path). Both program the identical VGA Graphics Controller register sequence
`BlitPlanarRect` uses (port `0x3CE`: Enable Set/Reset, Data Rotate, Mode=`0x4005`/256-color, Bit Mask=
`0xFF`), but use a *different* technique than the rectangle blitter for plane selection: the Sequencer Map
Mask register (port `0x3C4`), looping over 4 planes and either copying real glyph pixel data (`DrawChar`,
`MOVSB`) or stamping a solid color (`DrawMChar`, `STOSB` - matching its "mask" naming, plausibly for
cursor/highlight/drop-shadow effects). A third VGA-drawing technique now confirmed in this codebase,
alongside `BOBS256.RKO`'s latch-copy rectangle blit and line-draw.

**Second pass: the terrain-tile rendering system.** `DrawBlock` is the core tile-draw routine - resolves a
level object's tile-type through two chained, bounds-checked lookup tables (object field `[SI]>>3` against
a byte-flag table capped at 45, then `[SI+2]>>3` against a second one capped at 24; a 0 result at either
stage means "skip, transparent tile"), the runtime analog of `STYLES/*.DAT`'s L2BE-preset-to-L2BL-sprite
resolution `tools/src/lib/style.js` documents for the file format. Converts the resolved type through a
further table to a real tile-graphic offset, computes the destination address using `InitVGA`'s cached
screen-buffer pointer, then jumps into a shared blit routine (not traced, but an unexported internal
routine immediately following `DrawBlock`'s own body programs the identical VGA Graphics Controller
sequence confirmed everywhere else in this codebase - strong circumstantial evidence it's the same
technique). `AnimateBlockObject`/`AnimateBlockObjectDn` advance/reverse an animated terrain tile's frame
counter against a shared block-definition record's declared frame count, wrapping and setting redraw flags
on completion - the runtime driver for the animated terrain objects (water, lava, etc.) the L2BA/L2BI/L2BF
animation-pointer chains in `STYLES/*.DAT` describe on disk. `DrawPlaneMask` zero-fills a 31488-byte
buffer via a resolved `GetMemPointer` handle - very likely the destructible-terrain dig-mask, though not
yet cross-checked against the actual terrain-modification code (which lives in the still-untouched
`PROCESS.RKO`).

**Third pass: the sprite/lemming rendering pipeline - a complete, well-understood immediate-mode draw
queue.** `ResetBOBLst` resets a free-slot cursor to the start of a fixed-size sprite-draw-request arena
(bounded above by the "Lemmings" export's own address - a shared-memory-layout constraint, not an
arbitrary limit). `AddBOB` appends one 10-byte entry (X, Y, frame index, far pointer to a per-frame
shape-data table) to that arena - resolving the sprite's shape-table segment via a three-way flag-bit
selector (choosing between the `SpriteShapeSeg` export and two other fields), and optionally
**auto-advancing the sprite's own animation frame counter as part of adding it** (wrapping at the shape
table's declared frame count) - this is mechanically *why* a lemming's walk cycle just naturally animates
by virtue of being queued for drawing each tick, no separate "tick animation" call needed for the common
case. `DrawBOBs` flushes the whole queue: for each valid entry, resolves the requested frame's baked-in
per-frame X/Y adjustment and sprite-data pointer, then calls `DrawSpriteShape` (not traced this pass) to
do the actual pixel work. `DrawLemmings` is a separate, simpler direct iteration over the "Lemmings" array
(66-byte stride per lemming, matching `TotalLemmings`) that calls a per-lemming draw helper (not traced)
for each visible one - presumably *that* helper is what calls `AddBOB` under the hood.
`AnimateSpriteObject`/`AnimateSpriteObjectDn` are `AnimateBlockObject`'s counterpart for sprites rather
than terrain tiles - identical shape, same three-way shape-table-segment resolution `AddBOB` uses,
confirming this is a shared, consistent animation-frame-advance mechanism across both terrain and sprite
objects, and matching the frame-chain format `tools/src/lib/vlemms.js` already documents for
`VLEMMS.DAT`'s 122 lemming animations.

**Fourth pass: closing the sprite pipeline and the palette system.** `DrawSpriteShape` is the real
per-pixel sprite renderer `DrawBOBs` calls for every queued entry - and it turned out to implement a
genuine **4-way orientation remapping system**: a 2-bit selector picks one of several 4-entry/8-byte
lookup tables that determine which local-stack slot each of a sprite's 4 positional/dimension parameters
gets written to, effectively swapping "left" for "right" per orientation (normal/h-flip/v-flip/both) -
this is the mechanism behind sprite mirroring, e.g. a lemming's walk-right animation reusing the
walk-left sprite sheet. The actual per-plane VGA blit this sets up for is not traced this pass.
`SetLevelColours` (called constantly by `SetMode`/`GALSetMode`/`FadePalette`) loads the `LevelPalette`
export into a working 768-byte buffer and, when a mode flag calls for it, **converts the entire palette to
grayscale using real NTSC-style luminance weights** (`gray = (R*0x4c + G*0x97 + B*0x1c) >> 8`) before
uploading it via `SetVGACols` - a genuine monochrome-monitor compatibility path, and a strong candidate
mechanism behind the `AWARD.DAT` grayscale-palette finding already documented in `CLAUDE.md`.

**Fifth pass: the complete cursor subsystem, plus a bonus find.** `DrawCursor` does proper edge-clipped
mouse-cursor rendering with save/restore of the background underneath it (avoiding a full-screen redraw
just to move the pointer) - clips against screen boundaries, resolves cursor shape through two lookup
tables (one for vertical clipping, one a 4-entry orientation table matching the exact pattern
`DrawSpriteShape` uses for sprite mirroring), and gates on a visibility-persistence counter.
`CursorON`/`CursorOFF` set that counter to 1 (draw once, settle at steady-visible) or a negative sentinel
(hidden, calls an immediate erase). `MakeCursorFan`/`MakeCursorBox`/`MakeCursorCross` are three
interchangeable shape selectors writing the same shared field `DrawCursor` reads - a variable-radius fan,
a fixed box, and a minimal cross (the latter two gated off in a specific mode, value `0xa` - possibly the
level editor). **Bonus find**: `DrawDebug`, despite sitting in this same export cluster, turned out to be
unrelated - a **shipped debug HUD** that prints seven pieces of raw internal engine state (cached
screen-buffer pointers, level-data pointers, other shared fields) directly to the screen via a shared
"print value" helper - real developer instrumentation left in the retail binary, not confirmed which flag
enables it.

**Sixth pass: the destructible/buildable-terrain back-buffer system, fully confirmed.** This cluster sits
right after `DrawPlaneMask` (offsets `0x196`-`0x10eb`) and Ghidra's auto-analysis had merged several of
these into oversized functions; splitting them at their real export-table offsets revealed a complete,
coherent subsystem. `PrepareForDraw` is the per-level setup: zeroes a 512-byte "unique block" usage table
and fills two small sequential free-slot-ID pools (48 and 26 entries) - the allocator `PutPixelInBack`,
`BurnSpriteIntoBack`, and `DigSpriteFromBack` all draw from when a shared style tile needs to become a
private, per-level-modifiable copy. `DrawBackBlock` is `DrawBlock`'s back-buffer counterpart - identical
tile-type resolution and VGA Sequencer Map-Mask blit technique, but targets the persistent back-buffer
surface instead of the visible screen, and is itself what triggers the shared→unique copy-on-write when a
tile is touched for the first time. `DrawABackBlock` is likewise `DrawBlock`'s counterpart for whole
objects (same h-mirror/v-mirror/animated modifier handling as `DrawBlock`, looping tiles into
`DrawBackBlock` instead of the screen). `PutPixelInBack` is the single-terrain-pixel primitive: bounds-check
→ resolve tile → uniqueify if still shared → write the byte → `DrawBackBlock()` → set a bit in a separate
1bpp "terrain present" mask. `ViewPlaneMask` is a second shipped debug tool (alongside `DrawDebug`): it
mode-X-blits this exact per-cell mask buffer straight to the screen, waits for a keypress via `INT 0x21`,
then restores the display via `SetMode()` - direct confirmation that the `0x196`-`0x10eb` cluster and the
earlier-flagged `DrawPlaneMask` are the same destructible-terrain mechanism, not a guess. Most significant:
**`PutBOBInBack`/`TakeBOBFromBack`** (validated the same way - viewport bounds check, then a three-way
sprite-table selection identical to `AddBOB`'s) delegate to two newly-named internal helpers,
`BurnSpriteIntoBack` and `DigSpriteFromBack`, which are structural mirror images of each other: for every
tile cell a sprite's bounding box touches, uniqueify the tile, then run a nibble-command run/skip decoder
(named `DecodeL2SSPlaneIntoBack`) **four times, once per pixel-plane** - this decoder's shape (a
bit-rotating accumulator driven by run/skip nibble commands ending on `0xFF`) is the same L2SS
pixel-layer "definition byte" scheme `docs/lemmings_2_sprite_file_format_l2ss.txt` Appendix A and
`tools/src/lib/l2ss.js` already document for on-disk sprite decoding - confirming the game reuses its one
sprite RLE codec at runtime to stamp/erase terrain-building sprites into the destructible-terrain
back-buffer, rather than a separate special-cased routine. `PutBOBInBack` burns the sprite in as solid
ground (Builder-placed staircases becoming real terrain); `TakeBOBFromBack` erases terrain shaped like
the sprite silhouette (Digger/Basher/Miner/Bomber craters). Also mapped in this pass: `DrawTheBack`
(flushes the composited back-buffer to the visible screen, a 26x24 tile-grid loop) and `DrawSmallLevel`
(renders a coarse 8px-per-cell minimap/preview thumbnail into a caller-supplied bitmap-descriptor buffer -
the level-select/pause-screen overview render).

**Seventh pass: the palette-fade / double-buffer / VRAM-clear utility cluster.** `FadePalette` is the
screen fade-in/fade-out/crossfade state machine: gated on the `fFade` export's bit flags, it steps a
working palette buffer by ±4 per call (clamped) toward black (fade out), toward full brightness (fade in),
or toward `LevelPalette`'s current values (crossfade on a level transition), clearing its own flag bit once
converged, then uploads via the newly-named `SetVGACols` - the shared low-level DAC-programming primitive
(`out 0x3c8,startIndex` then N x RGB triples to `0x3c9`) both `FadePalette` and `CycleOutline` share, and
very likely what `SetLevelColours` (traced previously) also calls internally. `CycleOutline` is a small,
separate palette color-cycling effect - rotates two fixed 3-entry RGB blocks and reprograms DAC indices
starting at 0x91 directly, consistent with an animated selection/highlight-outline color. `ClearVRAM` zeroes
the entire 256KB planar VRAM window in one pass, using the Enable-Set/Reset Graphics Controller trick (one
write replicated into all 4 planes at once) rather than a 4x-larger per-plane loop. `WaitBlank`, despite its
name, contains no polling of its own - it's exactly three `XCHG`-style double-buffer pointer/state swaps
(including the back-buffer segment:offset pair `DrawTheBack`/`DrawBackBlock` read), reading as the
page-flip housekeeping half of a vsync wait rather than the wait itself. `ReSetMode` is a confirmed genuine
no-op (a single `RET`), matching the shipped-but-unused pattern already seen in several `BOBS256.RKO` Close
exports. `DrawFillPixels` processes a batched/deferred queue of up to 320 pending single-pixel terrain
writes (4 plane-slots x 80 entries), resolving each through the exact same two-stage tile-type tables
`DrawBlock`/`PutPixelInBack` use - structurally a deferred sibling of `PutPixelInBack`, plausibly for
scattering many pixels at once (explosion/debris) without re-deriving the lookup per pixel. Also named this
pass: the internal helper `SetCRTCLineCompareHighBits` (called by both `SetMode`/`GALSetMode`) - programs
CRTC registers 7/9's high Line-Compare bits, the standard VGA raster-split technique, and a strong candidate
for how the skill panel stays fixed while the level view scrolls above it.

**Eighth pass: the panel/HUD/scroll-engine cluster, closing out every function export.** `DrawPanel` is the
skill-icon panel's redraw state machine (three paths off flag byte `0xe`: full redraw via `ClearPanel` +
12x per-icon block-fill + border decorations + text; text-only refresh; or an incremental "just the
old-and-new selected icon" update that hides/restores the cursor around the redraw) - tying together
`DrawSelected` (forces a highlighted redraw of the current selection), `DrawText` (the panel's numeric/text
readout dispatcher, which also triggers `DrawSelected` when a selection-count field is nonzero), `DTGetVal`
(a tiny binary-to-two-ASCII-digits converter for rendering panel numbers), `DrawIconText` (blits a fixed
icon/badge glyph), `DrawMapSize` (a one-line wrapper around the same shared icon-blit helper), and
`ClearPanel` (fills the panel background with a fixed color). `DrawPointList` turned out to be a
chain-code-driven line/vector tracer (each byte's two nibbles select an 8-direction step via a jump table,
classic Freeman chain code) that tests each plotted position against the same terrain-presence bitmap
`PutPixelInBack` maintains, bailing out on a hit - read as a terrain-aware trajectory/line tool.
`DrawExpPoints` is a stipple/point-scatter renderer over an 80-entry delta-point list with a cycling
4-bit color index - consistent with an explosion/debris particle-burst effect. **Genuinely surprising
find**: `DrawBottomStrip`/`DrawTopStrip`/`DrawLeftStrip`/`DrawRightStrip` are not pixel-drawing routines at
all - they're **self-modifying-code patchers** that overwrite `DrawPointList`'s own instruction bytes (plus
a companion marker table) with edge-specific direction constants depending on which viewport edge just
scrolled into view, letting one shared routine redraw any of the four newly-exposed strips instead of four
separate specialized walkers - genuine 1993-era code-size/perf engineering. `SetScroll` computes the new
scroll origin from a direction and edge-scroll/keyboard flag bits, then rebuilds the entire `ScreenYTable`
export (160 entries) with each row's new back-buffer base address - directly confirming `ScreenYTable`'s
role as the per-scanline row-address table every tile/block draw routine reads. `ReplaceBack` is the actual
content-shift engine `SetScroll`'s new offset feeds into: large-jump paths do a wholesale back-buffer
segment copy, small scrolls get a row-shifted copy, and `DrawPointList`-drawn line overlays are preserved
across the shift via a per-cell marker check. `DO_THE_ANIM` (an outlier, all-caps name suggesting a
preserved source label) is a distinct one-off full-screen wipe/transition animation - a fade-in wait loop
followed by 99 frames cycling the Graphics Controller's Data Rotate/Function Select register through
XOR/AND/OR raster-op values once per VGA plane, consistent with a raster-op-driven dissolve effect between
levels or on specific game events.

**All 56 function exports in `VGA.RKO` are now named and commented.** The remaining 14 exports are shared
global-state variables (`BlockDataSeg`, `wBlockAlloc`, `BackBlockList`, `wMaxUniqueBlock`, `ScreenYTable`,
`CURSOR`, `SpriteShapeSeg`, `Lemmings`, `MAP`, `LevelPalette`, `BIOS`, `fFade`, `SCREEN`, `DRAW`) - all
already understood from the context of the functions that read/write them, and all labeled in Ghidra this
pass for future readability. Not traced this pass or any prior one: a number of internal (non-exported)
helper offsets that don't block understanding the module's architecture - `DrawBlock`'s own shared blit
target (`0x621`), the per-lemming draw helper `DrawLemmings` calls into (`0x1eee`), `DrawSpriteShape`'s own
blit tail (past `0x2b55`), several helpers `DrawCursor` calls (`0x1a75`, `0x1893`, `0x18f8`, `0x193e`,
`0x1a97`, `0x189c`), `DrawTheBack`'s per-cell helper (`0x4719`), the animated-tile back-buffer counterpart
`DrawABackBlock` calls (`0x9f8`), several `BurnSpriteIntoBack`/`DigSpriteFromBack` sub-helpers (`0xffe`,
`0xe03`, `0x13eb`, `0x1429`, `0x15c2`, `0x16a5`), the VGA setup helper `DO_THE_ANIM` calls (`0x3630`), and
the four strip-redraw companion helpers (`0x439c`, `0x4423`, `0x44a4`, `0x44dd`, `0x46cd`, `0x48db`). None
of these are exports, so `VGA.RKO`'s export surface - the module's actual public API - is complete.

#### `GAL.RKO` - STARTED

Sixth module, and much smaller than `VGA.RKO`: 9284-byte code blob, 6 exports (`gal`, `LoadStyle`,
`LoadSpriteShapes`, `LoadSpriteFrames`, plus two shared-state data exports `ProcessArray`/`BobArray`), 22
imports (mostly from `BOBS256.RKO` and the file-cache layer). Extracted and imported into Ghidra as
`GAL_RKO_code.bin`.

**Methodology note - a real mistake caught and fixed.** `GAL.RKO` has far more cross-module imports (22)
relative to its size than any module traced so far, and the decompiler's pseudocode was actively
misleading as a result: every un-relocated `CALLF`/`JMPF` in the raw file has a literal `0000:0000`
operand (a placeholder later patched by `BindModule`'s relocation records), so Ghidra's decompiler renders
*every one of them* as a call to the same synthetic stub - and once that stub gets a real name (it was
briefly called `ResetSharedState` after the address-0 function actually was confirmed to do shared-state
resets), every *other*, unrelated placeholder call inherits that name in the pseudocode too. A first pass
took several of these at face value and wrongly described `gal` as calling "`ResetSharedState` four times"
and `InitLevelSession`/`LoadAndDrawBitmapResource`/`AllocConfiguredBuffers` as full of further
`ResetSharedState` calls. The fix: cross-reference each call site's own file offset against the `.RKO`'s
codeNameRelocs table (same technique documented under "Relocations" above) to find the *real* resolved
import name per call, rather than trusting the decompiled call target. Redone this way, the true picture is
much richer - and corrected in Ghidra and below. Lesson for any future module with a high import ratio:
verify decompiled call targets against the reloc table before writing conclusions, don't trust pseudocode
call names for anything that isn't a genuine same-segment `CALL` (only `NEAR CALL`s to non-zero offsets are
trustworthy without cross-checking; every `CALLF`/`JMPF` to literal `0000:0000` needs a reloc lookup).

**First pass, corrected: the module's entry point and its real call graph.** `gal` (the export) calls
`ResetSharedState` exactly **once** (a genuine near `CALL` at file offset `0x3d3`) - not four times.
`ResetSharedState` (the function truly at offset 0) zeroes both of `GAL.RKO`'s data exports (the 800-word
`ProcessArray` and the 256-word `BobArray`), fills a small 64-word table with the `0xFFFF` "empty slot"
sentinel, and calls `INT 0x33` (mouse driver, AX=7/AX=8) to set the mouse cursor's position range to the
320x200 screen bounds. The other three apparent "`ResetSharedState` calls" in `gal`'s tail are actually two
calls to the imported `FreeMem` (freeing buffers at `[0x8cc]` and `[0x23e3]`) each followed by a
conditional tail-jump to the imported `ErrorHandler` on failure - ordinary cleanup, not repeated resets.
`ProcessBobArray` iterates the `BobArray` export per-entry via two sub-helpers plus a conditionally-called
third one - a per-tick "process every active BOB" loop, `GAL.RKO`'s counterpart to `VGA.RKO`'s
`AddBOB`/`DrawBOBs` sprite queue. `ReadCRTPortInfo` (renamed - not the "two fixed constants" a first pass
wrongly read it as) actually reads the BIOS Data Area's stored CRT I/O port base from `0040:0063` (the same
field `VGA.RKO`'s `InitVGA` reads) and its `+6` vertical-retrace-status offset, storing both for later use.

**Headline result: `InitLevelSession` installs its own vertical-blank interrupt handler.** Fully resolved
via the reloc-table cross-reference: it opens a fixed-path file via raw DOS I/O and reads up to 18000 bytes
into a fresh `AllocMem`+`GetMemPointer` buffer - twice in a row with the same filename (not explained this
pass) - then hands that buffer to `OpenFontResource`, which calls the imported `BOBFontOpen` on it,
strongly suggesting this 18000-byte load is a bitmap font resource. It sets up the session's BOB
object-pool (`BOBInit` + 5x `BOBBitmapOpen`/`BOBWorldOpen`), calls `LoadAndDrawBitmapResource` (loads a
resource via the real cache-aware `OpenFile`/`ReadBytes`/`CloseFile`, draws it once via `BOBDraw`, frees the
scratch buffer - a "load and flash a bitmap once" pattern, plausibly a loading/splash screen), then -
gated on a flag bit - calls `AllocConfiguredBuffers` followed by `LoadStyle`, confirming a level's tribe
style genuinely loads here during session bootstrap. `AllocConfiguredBuffers` walks an 8-byte-record table
(`[far pointer to a destination][size]` per record) calling `AllocMem` per entry and writing each handle to
its record's own named destination - then allocates one more, larger (~155KB or ~255KB, flag-selected)
buffer whose handle lands in the same field `InitLevelSession` later pairs with `LoadStyle`'s own zeroed
field to build a final destination struct, closing the loop from "provision a style buffer" to "load it" to
"make it available to the session" (three parallel instances of this pairing exist). Finally,
`InitLevelSession` snapshots the live 256-color VGA palette (for later restoration) and calls the imported
`SetVBInterrupt(offset=0x1a64, segment=CS)` to install **`VBlankISR`**, a real interrupt-driven page-flip
handler: on each vertical retrace it calls the imported `BOBBitmapSwap` (from `BOBS256.RKO`) to flip the
active bitmap, then swaps two double-buffer index pairs (the same XCHG-pair shape as `VGA.RKO`'s
`WaitBlank`). This is the first confirmed case in this whole `.RKO` analysis of a module driving its own
timing directly off real hardware interrupts rather than polling from the main per-frame loop.

`LoadStyle` (export) advances a name-table string cursor by a caller-given count (a skip-to-the-Nth-name
lookup, matching a tribe/style name resolution) then zeroes an 11-field style-context record before
delegating the actual load. `LoadSpriteShapes`/`LoadSpriteFrames` (exports) are a matched pair loading a
level object's shape-table and frame-table data respectively - `LoadSpriteShapes` sets a `0x4000` "shapes
loaded" flag matching the high-bit-flag convention `VGA.RKO`'s `AddBOB`/`PutBOBInBack` sprite-table
selection already uses, and `LoadSpriteFrames` advances a running pointer by a fixed `0x400` stride per
frame - together these are very likely the loader feeding `VGA.RKO`'s `SpriteShapeSeg` export and the
per-frame shape data `AddBOB`/`DrawSpriteShape` read at render time.

**Second pass: the display page-flip is real hardware CRTC reprogramming, not a blit - plus a delayed-load
state machine and an Escape-to-abort exit.** `VBlankISR`'s near call into `FlipDisplayStartAddress` (renamed
from `0x1aaa`) turned out to be the *actual* page flip: it writes a computed display-start value straight
into the VGA CRTC's Start Address High/Low register pair (index `0xC`/`0xD` via the two-byte `OUT DX,AX`
index/data trick, at the CRT port `ReadCRTPortInfo` cached) - changing which part of VRAM the CRTC scans
out for display, an instant tear-free flip with no pixel copy at all, distinct from every blit-based
technique documented in `VGA.RKO`/`BOBS256.RKO` so far. `ProcessBobArray`'s outer loop turned out to be a
"keep running full passes over the BOB array" loop, not a per-entry dispatcher itself - the real per-entry
walk lives in the newly-traced `ProcessBobArrayEntries` (renamed from `0x0442`), which dispatches each
entry by a type tag: type 4 ("resource freshly loaded", the same tag `LoadIndexedResourceFile` writes)
triggers `AttachLoadedResourceToBobEntry` (copies the loaded resource's pointer fields onto the live
entry); any other type goes through `AdvanceBobEntryTimer` (a small delayed-load state machine - type 1 is
a pending countdown that gets promoted to type 4 once it reaches zero, i.e. "load this resource N ticks
from now"). Most notable: `ProcessBobArrayEntries` also checks a cached keyboard-scancode pair each entry,
and if the *previous* frame's key was Escape (`0x1B`) and it has now been released, sets a global abort
flag (`[0x8d2]=0xFF`) - the exact flag `gal`'s tail reports back to its caller via the carry flag. This is
a real, working "press Escape to abort whatever this BOB-array-driven sequence is" exit path, which reads
more like a cutscene/intro/slideshow player than a general script interpreter. `FreeConfiguredBuffers`
(renamed from `0x1b3e`, resolved via the same reloc-table cross-reference as `AllocConfiguredBuffers`) is
confirmed as that function's exact teardown counterpart - `gal`'s tail implements a clean "load session
resources if flag bit 1 is set, free them if bit 2 is set" pattern, i.e. one entry point covering both
session-start and session-end.

**Third pass: `ExecuteGalOpcode` - the question this whole module posed from the start, answered.**
`FUN_0000_05fe` (renamed `ExecuteGalOpcode`), the largest function in the module by a wide margin, turned
out to be exactly what the module's name always suggested: the `.GAL` bytecode interpreter's real
fetch-decode-dispatch core. Its structure is unambiguous - `ES` is loaded from `[0x8ca]` (the far segment
`LoadIndexedResourceFile` stores for a loaded resource) and `SI` from `[BP+1]` (the same script-cursor
field that loader advances); it fetches one opcode byte (`AL = ES:[SI]; SI++`), remaps it through a
256-byte `XLAT` lookup table at `CS:0x4FE` (translating raw opcode bytes into pre-doubled handler-table
indices, the classic trick that folds the `SHL 1` into the table itself), then dispatches via
`JMP word ptr CS:[BX]` into a ~256-byte jump table at `CS:0x61B` (up to ~128 handler slots) holding each
opcode handler's address. The function contains 6 separate dispatch points and 58 `RET`s - most opcode
handlers do their work and return immediately (one script instruction executed per call, matching a
cooperative "one instruction per BOB-array entry per tick" scheduling model), while a few re-enter the
fetch-decode sequence internally before returning (threaded-code chaining for multi-instruction opcodes).
Two handlers were decoded concretely: one sets byte `[0x8c7]` to 1 - a **WAIT/YIELD** primitive, the exact
flag `ProcessBobArrayEntries` checks to decide whether to re-process the same entry next pass instead of
advancing - and its neighbor clears the same flag (resume); another reads a 4-bit operand indexing a small
per-entry array, compares it against a 16-bit immediate fetched from the script stream, and stores a
tri-state less/equal/greater result - a **COMPARE** primitive, presumably feeding a subsequent
conditional-branch opcode. This resolves the open question from the previous two passes: `GAL.RKO` is
genuinely a script/bytecode engine, very likely the `FRONTEND/SCRIPTS/*.GAL` interpreter `CLAUDE.md`
originally hypothesized - not just level/session bootstrap glue, though `InitLevelSession`'s bootstrap work
is real too and coexists with this. The Escape-to-abort exit found last pass now reads as exactly what
you'd expect from a script-driven cutscene/sequence player: press Escape to skip it.

Not traced this pass: the full opcode table itself (up to ~128 slots, only 2 handlers decoded concretely
as examples) and most individual handler bodies - a rich, well-scoped target for a dedicated future pass,
now that the interpreter's overall shape is confirmed. Also untraced: the stray `JMP 0x1a64` trampoline
immediately after `FlipDisplayStartAddress` (an alternate ISR entry point or chaining stub, not confirmed
which), `LoadIndexedResourceFile`'s and `LoadAndDrawBitmapResource`'s own name-table contents, and roughly a
dozen further internal helpers visible in the function list but not yet reached from the traced call graph
(`0x1000`, `0x1503`, `0x1584`, `0x159e`, `0x18cb`, `0x197b`, `0x216d`, `0x2192`, `0x2196`, `0x23d0`,
`0x241d`).

**Fourth pass: the opcode table is far smaller than "up to ~128 slots" implied, and 15 of its 16 primary
opcodes are now decoded.** Reading `ExecuteGalOpcode`'s two tables directly by hand (`read_memory`, not
decompiler prose) settled the real dispatch shape: the 256-byte table at `CS:0x4FE` isn't an arbitrary
per-opcode remap - it's `2*(opcode>>4)` for every one of the 256 possible byte values (verified across the
whole table), i.e. it collapses all 256 opcode bytes down to **16 buckets keyed by the opcode's own upper
nibble**. The table at `CS:0x61B` that follows is correspondingly just **16 words**, not ~128 - confirmed by
reading it directly (`3b06 5906 8106 8206 9206 c706 f406 2107 4907 4f07 5507 8507 b607 f60f f60f e107`).
Every individual handler independently re-fetches the *same* opcode byte (`ES:[SI-1]`, since `SI` was
already advanced past it during fetch) and extracts its **low** nibble via `AND ...,0xF` - so the encoding
is a compact `(operation<<4)|register` scheme: one opcode byte selects both which of 16 operations to run
*and* which of up to 16 "slot" registers (a small array at `[BP+3]`, word-per-slot) it operates on. All 16
primary buckets, hand-disassembled and labeled in Ghidra (`GalOp_*`):

- **`0x0_` `GalOp_LoadIndexed`** (`0x063b`) - reads a 16-bit word from the script stream, adds it to a base
  pointer at `[0x8D0]` (in a segment reloaded from `[0x8CE]` - the same "process/BOB context" segment pair
  `InitLevelSession`'s bootstrap work already established elsewhere in this module), reads a word from
  there, and stores it into `slot[opcode&0xF]`. An indexed/indirect load.
- **`0x1_` `GalOp_StoreIndexed`** (`0x0659`) - the exact inverse: `slot[opcode&0xF]` is written out to
  `[0x8D0]+streamWord` in that same context segment. A clean load/store pair for indexed script "variables."
- **`0x2_` `GalOp_NoOp`** (`0x0681`) - a bare `RET`. Consumes nothing, does nothing.
- **`0x3_` `GalOp_LoadImmediate`** (`0x0682`, immediately after the no-op's `RET`) - `slot[opcode&0xF] =`
  the literal next stream word. A constant-load, structurally simpler than `LoadIndexed` (no table lookup).
- **`0x4_` `GalOp_CompareSlots`** (`0x0692`) - reads one more stream *byte* (not word) and splits IT into
  two nibbles: `slot[opcode&0xF]` is compared against `slot[streamByte>>4]`, tri-state result (0=equal,
  1=less, 2=greater) stored at fixed field `[BP+0x23]`. This refines the third pass's "COMPARE... against a
  16-bit immediate" description - that phrasing actually belongs to the *next* opcode below; this variant
  compares two *slots* packed into one operand byte, not a slot against a literal.
- **`0x5_` `GalOp_Add`** / **`0x6_` `GalOp_Sub`** (`0x06c7`/`0x06f4`) - byte-for-byte identical operand-fetch
  shape to Compare-Slots (one stream byte's two nibbles select two source slots), differing only in the
  final op (`03`=ADD vs `2B`=SUB): `slot[opcode&0xF] = slot[byte>>4] +/- slot[byte&0xF]`.
- **`0x7_` `GalOp_CompareImmediate`** (`0x0721`) - the *true* match for the third pass's original
  description: reads a full 16-bit stream word (not a byte) and compares `slot[opcode&0xF]` directly against
  it, same tri-state result convention as `CompareSlots`.
- **`0x8_` `GalOp_Wait`** / **`0x9_` `GalOp_Resume`** (`0x0749`/`0x074f`) - confirms and precisely locates the
  third pass's WAIT/YIELD pair: `MOV byte[0x8C7],1` / `,0`, six bytes each, back-to-back in memory. The
  operand nibble is read but unused by either - any opcode `0x8X`/`0x9X` triggers the same effect.
- **`0xA_` `GalOp_Mul`** / **`0xB_` `GalOp_Div`** (`0x0755`/`0x0785`) - completing the arithmetic tetrad with
  the same two-nibble-operand shape as Add/Sub: signed `IMUL`/`IDIV` (`CWD` before the divide), low word of
  the result stored to `slot[opcode&0xF]`.
- **`0xC_` `GalOp_CallNamedRoutine`** (`0x07b6`) - the most structurally interesting handler found this pass.
  Makes a `CALLF` whose operand is relocation-CONFIRMED (`tools/src/lib/rko.js`'s `parseRko` on the real
  `GAL.RKO` file: `codeNameRelocs` targeting file offsets `0x7C0`/`0x7C2`) to resolve to **`L2.EXE`'s own
  kernel export `CheckPublic`** - i.e. a `.GAL` script opcode calls back into the `.RKO` kernel's own
  name-lookup primitive. It then reloads `DS`/`SI` from the same `[0x8CE]`/`[0x8D0]` context pair `LoadIndexed`
  uses, makes a *second*, indirect far call through `ES:[DI]` (a resolved function pointer, presumably what
  `CheckPublic` just validated), then scans forward through the script stream for a NUL byte and advances the
  script cursor `[BP+1]` past it. Read together this is very likely "resolve and invoke a kernel-registered
  routine by an embedded, NUL-terminated name string" - a script-level FFI into the kernel's `CallPublic`/
  `CheckPublic` system documented under `L2.EXE`'s own section above.
- **`0xD_`/`0xE_` `GalOp_InstallKeyboardISR`** (shared handler at `0x0ff6`, both opcode nibbles land on the
  identical address) - after some raw CRT-port I/O whose exact purpose wasn't pinned down this pass (reads
  the BIOS Data Area's CRT port base the same way `ReadCRTPortInfo` does, then does a handful of `IN`/`OUT`
  byte writes that look like either a hardware timing wait or a visible debug flash), it makes a real `INT
  0x21` `AH=0x35` (DOS "Get Interrupt Vector", `AL=9` = IRQ1/keyboard) to save the current vector, then
  `AH=0x25` ("Set Interrupt Vector", same `AL=9`) to install a new one. **A `.GAL` script opcode hooks the
  keyboard interrupt directly** - a genuinely surprising capability for a "cutscene script" format to expose,
  though it fits the module's already-confirmed Escape-to-abort exit path (this may be exactly how that
  abort key gets wired up for a specific sequence, rather than always being live).
- **`0xF_` `GalOp_ExtendedDispatch`** (`0x07e1`) - not a leaf handler at all: re-extracts the opcode's own
  low nibble *again* and dispatches a *second* time through a 16-entry sub-table at `CS:0x7F3` (addresses
  `0x0813` through `0x0abb`, read and confirmed directly) - i.e. opcodes `0xF0`-`0xFF` are 16 further
  "extended" instructions. Cross-check: sub-slot 14 of this table is `0x0ff6` - the *exact* address of
  `GalOp_InstallKeyboardISR` above, confirming both tables were read correctly (the same handler is
  legitimately reachable two ways: as primary opcode `0xD_`/`0xE_`, or as extended opcode `0xFE`). Only
  sub-slot 0 (`0xF0`, at `0x0813`, labeled `GalOp_Ext0_RelativeJump`) was decoded this pass: it reads a
  stream word and adds it directly to the script cursor `[BP+1]` - a relative jump, the mechanism a `COMPARE`
  result presumably feeds into for conditional branching. Sub-slots 1-15 (`0x0820`-`0x0abb`) are located and
  addressed but not individually decoded.

**Tally**: of the 16 primary opcode buckets, 15 are now structurally understood (12 to exact semantics -
load/store/immediate/no-op/compare×2/add/sub/mul/div/wait/resume - plus the `CallNamedRoutine` and
`InstallKeyboardISR` mechanisms, both evidence-backed but with one sub-detail each still open); only the
`0xF_` extended-dispatch bucket is partial (1 of its own 16 sub-opcodes decoded). All handler entry points
are labeled in Ghidra (`GalOp_*`, `program: "GAL_RKO_code.bin"`) with disassembly comments on the two most
structurally novel ones. **This resolves the module's central open question**: `.GAL` scripts are a compact
register-machine bytecode with 16 "slot" variables, arithmetic and comparison over them, indexed
load/store into a per-session context table, a wait/yield primitive tied to the per-tick BOB scheduler
(`ProcessBobArrayEntries`), the ability to call back into the kernel's name-registration system, and (via
`0xD_`/`0xE_`) the ability to install its own keyboard interrupt handler - considerably more capable than a
simple "play sprite frame N, wait, play frame N+1" cutscene format.

Not traced this pass: extended sub-opcodes `0xF1`-`0xFF` (15 of 16, addresses located at `0x0820`-`0x0abb`,
not individually read), exactly what triggers a *conditional* branch off `GalOp_CompareSlots`/
`CompareImmediate`'s tri-state result at `[BP+0x23]` (no handler decoded this pass reads that field - it's
presumably one of the unread extended sub-opcodes), the CRT-port I/O prologue's precise purpose inside
`InstallKeyboardISR`, and everything already flagged as untraced by the third pass above (the internal
helper cluster, `LoadIndexedResourceFile`'s name-table contents, the stray `JMP 0x1a64` trampoline).

**Fifth pass: all 16 extended sub-opcodes (`0xF0`-`0xFF`) resolved.** Reading the extended dispatch table at
`CS:0x7F3` directly (`read_memory`) confirmed all 16 entries (`0813 081a 083e 0858 0865 0872 08a7 084b 08f3
090a 0937 09a7 0a0f 0a5f 0ff6 0abb`) - 15 distinct addresses plus slot 14 aliasing to the already-known
`GalOp_InstallKeyboardISR`. Each was disassembled by hand (`disassemble_bytes`, `dry_run: true` - every one
lives inside `ExecuteGalOpcode`'s single absorbed function body, so `decompile_function` on these addresses
just re-decompiles the entire ~2KB function and blows the output budget; raw disassembly windows bounded by
each handler's neighbor avoided that). All 14 newly-found handlers are labeled in Ghidra (`GalOp_Ext*`,
`program: "GAL_RKO_code.bin"`) with disassembly comments:

- **`0xF1` `GalOp_Ext1_CallSub`** - the CALL to Ext0's JMP: scans a 5-word array at `[BP+0x27]` (index 4
  down to 0) for a free (zero) slot, stores the current script position into it as a return address, then
  does the same relative-jump-by-stream-word Ext0 does. Falls through to the `0x0ff6` trap/panic target if
  all 5 call-stack slots are full.
- **`0xF2`/`0xF3`/`0xF4`/`0xF7` `GalOp_Ext2_BranchIfEqual`/`Ext3_BranchIfLess`/`Ext4_BranchIfGreater`/
  `Ext7_BranchIfNotEqual`** - **this closes the real loose end flagged last pass**: all four test the
  tri-state compare-result byte at `[BP+0x23]` (written by the primary `0x4_`/`0x7_` Compare opcodes)
  against 0/1/2/nonzero respectively, and on a match perform the same relative-jump-by-stream-word shape.
  Four independent, cleanly-decoded conditional-branch opcodes, not one.
- **`0xF5` `GalOp_Ext5_ClaimPoolRecord`** - scans a pool of `0x32`-byte-stride records (up to 31 tries) for
  one with a zero flag byte at `[+0x24]`, claims it (writes an incrementing id + busy-marker 4), then
  resolves and stores a target address computed from a stream word, the script cursor, and a base at global
  `[0x8c8]`. Falls through to the `0x0ff6` trap if the pool is full.
- **`0xF6` `GalOp_Ext6_RegisterOrderedID`** - reads an id byte and a position byte from the stream; removes
  any existing occurrence of that id from a 32-byte ordered table at fixed address `0x841` (`0xFF` = empty
  sentinel), then inserts it at the requested position (shifting entries right if occupied) - an
  insertion-ordered id-priority list, plausibly z-order or an active-script roster.
- **`0xF8`/`0xF9` `GalOp_Ext8_ConfigureRecordTypeA`/`Ext9_ConfigureRecordTypeB`** - both write fixed field
  values into a record reached through global `[0x8c4]`: Ext8 sets type/subtype/flag `1/3/0x40` plus one
  stream-word parameter; Ext9 sets `1/1`, zeroes 4 words, writes one stream-word parameter, and - notably -
  stores the address of the *calling script's own 16-slot register array* into the record, suggesting a
  live back-link to the creating script's state (a callback or linked child object). Exact record lifecycle
  and what actually sets `[0x8c4]` weren't traced this pass.
- **`0xFA` `GalOp_ExtA_SpawnBOBWorld`** - the single most interesting find this pass. Unpacks a stream word's
  4 nibbles into 4 slot-register lookups, negates each, and packs them into a fixed record at `0x1598`
  (offsets 0/2/6/8). Then makes a far call - **relocation-CONFIRMED** (`tools/src/lib/rko.js`'s `parseRko`
  on the real `GAL.RKO` file: name-relocs at file offsets `0x9a0`/`0x9a2` target `BOBWorldOpen`) - straight
  into **`BOBS256.RKO`'s exported `BOBWorldOpen`**. A `.GAL` script instruction can directly spawn a new BOB
  "world" pool object. `BX` at call time points at an address inside this very handler's own code (`0x958`)
  - confirmed via the 3 simple relocations at file offsets `0x993`/`0x999`/`0x99d` that `0x958`/`0x1598`/
  `0x15a6` are all real in-module addresses, not literals - but what that callback/pointer argument is
  actually for wasn't resolved this pass.
- **`0xFB` `GalOp_ExtB_SetMouseRangeAndCenter`** - unpacks 4 slot values into two min/max pairs and issues 3
  `INT 0x33` mouse-driver calls: `AX=7`/`AX=8` (set horizontal/vertical position range) then `AX=4` (set
  cursor position) at the computed midpoint - a direct script-level equivalent of the mouse-range setup
  `ResetSharedState` performs at session start.
- **`0xFC`/`0xFD` `GalOp_ExtC_CallInternal1503`/`ExtD_CallInternal2196`** - both unpack 4 slot values and
  make an **intra-module** far call into two of this module's own previously-flagged-as-unreached internal
  helpers (`0x1503`, `0x2196` - both were on the third pass's "not yet reached from the traced call graph"
  list). `ExtC` passes the 4 values in registers; `ExtD` builds a small parameter record at fixed address
  `0x8d5` and passes it by `ES:SI`. Neither callee's own body was decompiled this pass - concrete, scoped
  future work now that real call sites into them are known.
- **`0xFF` `GalOp_ExtF_NestedDispatch`** - not a leaf at all: fetches yet another script byte, remaps it
  through the *same* primary `XLAT` table `ExecuteGalOpcode`'s own top-level fetch uses, and dispatches
  through a **third** jump table at `CS:0xACF` - distinct from both the primary table (`0x061B`) and this
  extended table (`0x07F3`). The VM has at least 3 levels of opcode-table nesting; the `0xACF` table's own
  contents are entirely unread, a genuinely new frontier rather than a loose end of what's already mapped.

**Tally**: all 16 primary buckets and all 16 extended sub-opcodes are now structurally accounted for (32 of
32 opcode slots resolved to a real handler address, most to concrete semantics; a handful - `Ext5`/`Ext6`/
`Ext8`/`Ext9`'s exact record-pool relationship, `ExtC`/`ExtD`'s two callees, `ExtF`'s third-level table -
have their mechanism understood but their downstream target/lifecycle not yet chased). `.GAL` scripts can
now be read as: arithmetic/compare/branch over 16 slot registers, indexed load/store, subroutine call/return
via a 5-deep script call stack, kernel FFI (`CheckPublic`), keyboard ISR installation, direct spawning of
`BOBS256.RKO` pool objects, and direct mouse-range control - a genuinely general-purpose, if compact,
scripting VM, not a specialized cutscene format with a few sprite/wait primitives.

**Sixth pass: the third-level jump table (`0xFF`'s `GalOp_ExtF_NestedDispatch`) fully read - and a 4th
nesting level discovered.** Confirmed the base address the fifth pass estimated (`CS:0xACF`) is exact via
direct disassembly of `GalOp_ExtF_NestedDispatch` (`0x0abb`): it fetches a *second* script byte fresh
(`ES:[SI]`, not the `[SI-1]` re-read convention every other handler uses), remaps it through the same
primary `XLAT@0x4FE` table (`2*(opcode>>4)`, the identical upper-nibble collapse used at every level so
far), and `JMP`s through 16 words at `0xACF`. Read directly: `f60f f60f ef0a 200b 510b 820b b00b de0b f60f
f60f f60f f60f f60f f60f f60f 070c` - **only 7 of 16 sub-indices are real** (0/1/8-14 alias to the same
shared `0x0ff6` trap target every other table in this VM falls back to); sub-indices 2-7 form a genuine
**bitwise/unary ALU family** (labeled `GalOp_ExtF_Sub2_Xor` through `Sub7_Neg`), hand-decoded from raw bytes
(`decompile_function`/`disassemble_bytes`'s auto-mode returned zero instructions for 4 of the 7 - same
disassembly-boundary-conflict class as everywhere else in this project; raw `read_memory` + manual x86
decode worked cleanly). All 6 share one operand-fetch template - rewind `SI` by 2, re-read the extended-
opcode byte (low nibble = destination slot `A`) and a fresh third script byte (its nibbles = source slots
`B`/`C`) - differing only in their final ALU op: `Sub2_Xor`/`Sub3_And`/`Sub4_Or` (`slot[A] = slot[C] OP
slot[B]`, three instructions that are byte-identical except one opcode byte: `0x33`/`0x23`/`0x0B`),
`Sub5_Shl`/`Sub6_Shr` (`slot[A] = slot[C] << / >> slot[B]`, i.e. slot `B`'s *value* is the shift count, not
a literal), and `Sub7_Neg` (`slot[A] = -slot[C]`, unary - reuses the same 3-operand-fetch template but only
consumes `C`, leaving `B`'s fetch unused, evidently cheaper to leave the shared prologue in than special-case
it out). This is structurally the bitwise/unary mirror of the primary bucket's `Add`/`Sub`/`Mul`/`Div`
arithmetic tetrad, found one dispatch level deeper. **Sub-index 15 is not a leaf**: `GalOp_ExtF_Sub15_Dispatch4`
re-reads the extended-opcode byte (back to the `[SI-1]` convention), takes its low nibble *directly* (no
`XLAT` collapse this time - a different indexing scheme than every table above it), and `JMP`s through a
**4th** jump table at `CS:0xC19` - 16 more entries (`390c 4a0c 760c 860c 9d0c ae0c f60f f60f f60f de0c fa0c
0f0d 2b0d 570d 630d ab0d`), 13 of them distinct real targets, only 3 aliasing to the trap. This VM nests at
least 4 levels deep. Only one 4th-level entry was decoded as a concrete example, `GalOp_ExtF_Sub15_0_StoreByteToRecordD`
(sub-index 0, `0x0c39`): reads one script byte and stores it at offset `+0xD` of the record pointed to by
global `[0x8c4]` - the same "current record" pointer `Ext8_ConfigureRecordTypeA`/`Ext9_ConfigureRecordTypeB`
(fifth pass) write other fields of, now confirmed touched from a third distinct nesting level. The remaining
12 real 4th-level entries are untouched - a genuinely new, unstarted frontier, not a loose end of what's
already mapped. One general VM mechanic flagged but not resolved this pass either: none of the 3rd-level
handlers write the local `SI` working register back to the persistent script-cursor field `[BP+1]` before
their `RET` (which, since every dispatch level uses `JMP` not `CALL`, returns all the way out of
`ExecuteGalOpcode` itself) - how the cursor actually advances across calls for these deeper-nested opcodes
isn't traced. All 8 new addresses labeled and disassembly-commented in Ghidra (`program: "GAL_RKO_code.bin"`,
saved); `GalOp_ExtF_NestedDispatch`'s own comment was also updated with the confirmed table contents.

**Seventh pass: the 4th-level table fully decoded, a 5th nesting level found, and the cursor-advancement
mystery resolved.** Confirmed the 4th-level table's exact contents directly (`read_memory` at `CS:0xC19`):
`390c 4a0c 760c 860c 9d0c ae0c f60f f60f f60f de0c fa0c 0f0d 2b0d 570d 630d ab0d` - 13 of 16 slots are real
(slots 6-8 alias to the shared `0x0ff6` trap), matching the sixth pass's estimate exactly. All 12
previously-undecoded entries (slots 1-5, 9-15; slot 0 was `Sub15_0_StoreByteToRecordD` from the sixth pass)
are now hand-disassembled and labeled (`GalOp_ExtF_Sub15_N_*`, `program: "GAL_RKO_code.bin"`):

- **`Sub15_1_StoreIndexedBySlotOffset`** / **`Sub15_12_LoadIndexedBySlotOffset`** - a matched pair: store
  `slot[high nibble]` to (or load into it from) `context_base + slot[low nibble]`, where `context_base` is
  the same `[0x8ce]:[0x8d0]` session-context pointer the primary bucket's `LoadIndexed`/`StoreIndexed`
  (`0x0_`/`0x1_`) already use - but with a *register-computed* offset (another slot's value) instead of a
  literal stream word. The dynamic-addressing mirror of the primary indexed load/store pair, one nesting
  level deeper - the same "family repeats itself one level down" shape already seen for the arithmetic
  tetrad (primary) → bitwise/unary sextet (3rd level).
- **`Sub15_5_ResetAndConfigureCurrentRecord`** - zeroes 4 fields and a flag byte of the "current record"
  pointed to by global `[0x8c4]` (the same record `GalOp_Ext8`/`Ext9_ConfigureRecordTypeA`/`TypeB` and
  `Sub15_0_StoreByteToRecordD` already touch), writes the stream-byte operand into one field, and sets a
  "ready" flag - a record init/retype primitive.
- **`Sub15_9_ActivatePoolRecordState`** / **`Sub15_10_ReleasePoolRecordSlot`** - both index a `0x32`-byte-
  stride pool record (the exact stride `GalOp_Ext5_ClaimPoolRecord` uses) by the stream-byte operand and
  touch its flag byte at `+0x24`: `Sub15_9` promotes it from 2 to 4 (`Ext5`'s own "claimed" busy-marker
  value) if currently 2; `Sub15_10` unconditionally clears it to 0 (the "empty" sentinel `Ext5` scans for).
  Together with `Ext5_ClaimPoolRecord`, this is now a complete claim/activate/release lifecycle for that
  pool, assembled from handlers found across three separate passes.
- **`Sub15_3_ConfigureAndCallInternal2196`** - writes the stream-byte operand to global `[0x8e1]` then makes
  an intra-module `CALLF` into this module's own internal helper at `0x2196` with a parameter block at
  `[0x8e0]` - a second, independent call site into the same helper `Ext D_CallInternal2196` (fifth pass)
  already reaches with a different calling convention.
- **`Sub15_14_CopyContextRecordToResolvedTarget`** - the richest of the twelve. Resolves a source address
  from the session-context table (via one slot register) and a destination through a second indirection - a
  table lookup plus a far-pointer dereference through `[0x1dca]` - writes a type-tag byte, then `REP MOVSB`
  copies 24 bytes from source to destination and appends a NUL terminator. Reads as "instantiate a 24-byte
  template record into a resolved slot," plausibly spawning a new script/object instance from a template,
  though the exact target table and template contents weren't traced further.
- **`Sub15_2_StoreByteToFixedGlobal647`**, **`Sub15_4_SetLocalPendingValue`** (writes to `ExecuteGalOpcode`'s
  own stack-frame locals `[BP+0x24]`/`[BP+0x25]`, not a global - likely consumed later in the same
  invocation, not persisted cross-tick), **`Sub15_11_SetModeFlagAndDeriveBool`**, and
  **`Sub15_13_StoreWordToFixedGlobal8e3`** are simple stream-byte-to-fixed-global (or local) stores whose
  target fields' broader purpose wasn't identified this pass.
- **`Sub15_15_NestedDispatch5`** - not a leaf. Fetches a *fresh* script byte, `XLAT`s it through the same
  primary table (`CS:0x4FE`), and dispatches through a **5th** jump table at `CS:0xDBF` (confirmed via
  `read_memory`: `f60f 180e df0d 4b0e 860e b90e e00e f60f f60f f60f f60f f60f f60f f60f f60f ef0e` - 7 of 16
  slots real). This VM now nests at least 5 levels deep. None of the 5th table's 7 real handlers were
  decoded this pass - a genuinely new, unstarted frontier, flagged the same way levels 3 and 4 were.

**The cursor-advancement question is resolved, definitively, not just narrowed.** Checked whether even a
*primary-bucket* handler (`GalOp_LoadIndexed`, the simplest possible case) writes `SI` back to `[BP+0x1]`
before its `RET` - it does not (confirmed via raw byte inspection: no `89 76 01`/`MOV [BP+1],SI` sequence
anywhere in its body). This means the "no write-back" pattern isn't specific to deep-nested opcodes at all -
**no handler at any level ever writes the cursor back**, which only makes sense if something *outside*
`ExecuteGalOpcode` altogether owns cursor advancement. Checked `ExecuteGalOpcode`'s one and only caller,
`ProcessBobArrayEntries` (`get_function_xrefs` confirms the single call site at `0x044d`), and found the
answer immediately after the call: `ADD word ptr [BP+0x1], 0x3` at `0x0453`, unconditional, executed once
per `CALL ExecuteGalOpcode` regardless of which opcode ran or how many bytes it consumed internally. **Every
`.GAL` script instruction is therefore exactly 3 bytes wide from the format's own perspective (1 opcode byte
+ up to 2 operand bytes), enforced by the caller, not the callee.** This retroactively explains why every
handler at every nesting level was found freely repurposing `SI` for its own addressing needs without any
care for preserving cursor state - `SI`'s value is simply never read back by the caller, so it doesn't
matter. It also explains why the relative-jump/call opcodes (`Ext0`/`Ext1`, fifth pass) specifically target
`[BP+0x1]` directly rather than `SI` - that's the *only* way for a script instruction to achieve non-
sequential control flow, since the caller's blind `+3` would otherwise always win. Comment documenting this
finding added at `0x0453` in Ghidra.

**Eighth pass: the 5th-level table (`Sub15_15_NestedDispatch5`, `CS:0xDBF`) fully decoded, and a 6th level
found - genuinely diminishing returns this time, so depth-chasing stopped here.** Confirmed the table's exact
contents via `read_memory`: `f60f 180e df0d 4b0e 860e b90e e00e f60f f60f f60f f60f f60f f60f f60f f60f ef0e`
- 7 of 16 slots real (slots 0, 7-14 alias to the shared `0x0ff6` trap), matching the Seventh pass's estimate
exactly. All 7 real handlers hand-disassembled via `disassemble_bytes` (which, unlike every prior pass's
experience with `decompile_function`, worked cleanly here - worth noting for any future pass at this depth)
and labeled (`GalOp_ExtF_Sub15_15_N_*`, `program: "GAL_RKO_code.bin"`, saved):

- **Slots 1/2/5** are three more variants of the "configure current record" family first seen in the Seventh
  pass (`Sub15_5_ResetAndConfigureCurrentRecord`) - slot 1 is a slot-register-indexed twin of that exact
  reset shape; slot 5 stamps a third, distinct type tag (`byte[SI+2]=3`, vs whatever values the Ext8/Ext9/
  Sub15_5 variants use) with its own constant field layout; **slot 2 is the interesting one** - it stores not
  just a value but a raw pointer to the VM's *own on-stack slot-register array* (`LEA AX,[BP+3]`) into the
  record, meaning the record can be handed a live back-reference into the interpreter's live register file,
  not a snapshot - notable because that's a stack address being persisted past the instruction that created
  it, implying whatever reads it later must run before the enclosing call frame unwinds.
- **Slot 3 is the headline find of this pass**: it resolves the current record's own type byte through a
  table at `[0x1dc8]`, double-dereferenced through a far pointer. Checked via `parseRko` on the real
  `GAL.RKO` file whether that table holds plain data or something more - **it's genuinely a function-pointer
  table**: the word at `[0x1dca]` (the table's own index-1 entry) is relocation-confirmed patched to
  `LOAD.RKO`'s exported `ParseIFF`. A `.GAL` script opcode can resolve a per-record-type *loader callback*
  and build what looks like a deferred resource-load descriptor from it - a striking structural echo of
  `ProcessBobArrayEntries`' already-documented delayed-load state machine (`AdvanceBobEntryTimer`/
  `AttachLoadedResourceToBobEntry`/`LoadIndexedResourceFile`), though not confirmed as literally the same
  code path.
- **Slot 4** makes a far call - relocation-confirmed via `parseRko` (name-relocs at file offsets `0xeb1`/
  `0xeb3`) - straight into `BOBS256.RKO`'s exported `BOBDraw`, with `BX=0x958` (the same in-module constant
  `GalOp_ExtA_SpawnBOBWorld`, fourth pass, used for its `BOBWorldOpen` call) also passed as an argument,
  `CX`/`DX` forwarded from the caller's own stack frame, and a context-relative `DS:SI` pointer built from
  the session-context table. A `.GAL` instruction can trigger an immediate direct BOB draw, not just spawn
  one (`ExtA`) or queue one into the per-tick pipeline (`AddBOB`, on the `PROCESS.RKO` side).
- **Slot 6** breaks the shared slot-fetch template every other handler at this level uses - it takes the
  opcode's own low nibble as a literal immediate rather than a slot-register index, storing it directly into
  two fixed globals (`[0x8e5]`/`[0x8d4]`). A plain immediate-to-two-globals mode-flag setter; what either
  flag actually gates wasn't identified.
- **Slot 15 is not a leaf**: it re-reads the *same* already-consumed opcode byte a second time (no fresh
  script byte fetched - consistent with the cursor-advancement finding above, since nothing here needs to
  track position), which by construction always yields the same nibble (15) that selected this handler in
  the first place, and `JMP`s through a **6th** table at `CS:0xF01`. That table's contents were read directly
  and turned out to be a real table with mostly-distinct entries (`0f21`/trap/`0f2e`/`0f38`/`0f37`/`0f62`/
  `0f6d`/`0f8e`/`0f97`/`0fa9`/`0fb2`/`0fbb`/`0fc5`/`0fd4`/`0fe3`/`0fec`) - not degenerate padding - but
  because the index reaching it here is always fixed at 15, only its own slot 15 (`0x0fec`) is actually
  exercised from this call path. That one entry was checked: a simple two-flag reset (`byte[BP+0x24]=0`,
  `byte[0x8c7]=0`, `RET`) - a genuine leaf, terminating the whole `Sub15_15` chain. Whether the other 15
  entries of the `0xF01` table are reachable from some other, entirely separate call site elsewhere in the
  module is unresolved and flagged, not chased.

**Depth-chasing deliberately stopped here.** Every one of these 7 handlers turned out to be either a variant
of an already-understood family (the record-configuration cluster, now at 5 known variants across two
nesting levels) or a single concrete new capability (the `ParseIFF`-keyed loader table, the direct `BOBDraw`
call) - genuinely new information, but no longer revealing new VM *structure* the way levels 2 through 5 each
did. The one open dispatch-shaped thread (the `0xF01` table's other 15 slots) is real but its *reachability*
from this chain is already resolved (it isn't, from here); chasing it further would mean searching the rest
of the module for an unrelated call site, a different kind of work than opcode decoding. **`GAL.RKO`'s
opcode-table nesting is now considered adequately explored for the purposes of this project** - the VM's
general shape (arithmetic/bitwise/compare/branch over slot registers, indexed load/store at two different
addressing granularities, a record-configuration subsystem, kernel FFI, keyboard ISR install, direct
`BOBS256.RKO` object spawn/draw, a loader-callback resolution mechanism, and the fixed-3-byte instruction
convention) is well understood even though a handful of individual leaf semantics remain open.

#### `PROCESS.RKO` - fully resolved: 54/54 dispatch states + all exports named

Seventh module, and by far the largest code blob found in any `.RKO` file: 49208 bytes (2.5x `VGA.RKO`'s
19752), 29 exports (10 functions, 19 shared-state data fields), 30 imports drawn from nearly every other
module (`VGA.RKO`'s back-buffer/cursor/BOB primitives, `BOBS256.RKO`'s `AddBOB`, `MAP`/`CURSOR`/`DRAW`/
`INPUT`/`PANEL` shared state). This is "the game" in the everyday sense - the lemming AI/physics tick.
Extracted and imported into Ghidra as `PROCESS_RKO_code.bin`. The 10 function exports cluster tightly at
the very start of the file (`InitProcess` through `DrawLemmSprites`, offsets `0`-`0xc0b`) and again far
into it (`ResetChains` through `RuleTable`, offsets `0x90f6`-`0xbbe0`) - the roughly 34KB gap between them
is presumably packed with per-skill/per-state lemming behavior handlers, an enormous, well-scoped target
for future passes.

**First pass: level startup, the release-valve spawner, and the master per-tick scheduler.** `InitProcess`
is a full level-startup routine (not per-lemming, despite sitting right where a naive reading might expect
one): scans the imported `ObjList` for type-2 objects (entrance hatches), builds a hatch pointer table at
shared offset `0x2a`, resets `TotalReleased`/`TotalHome`/`TotalIn`/`fNuke`, zeroes several large state
blocks, and computes derived level/screen clipping bounds from the imported `MAP` fields. `InitALemming` -
also surprisingly not "initialize one lemming's fields" as the name alone suggests - is the release-valve
scheduler: it walks `InitProcess`'s hatch table configuring each hatch's timer, then (once configured)
counts down `CurrentLemDelay` each tick and, when it expires, allocates the next lemming record at
`TotalReleased*0x42` - **the first literal, non-decompiler-guessed confirmation of the 66-byte lemming
record stride**, matching what `VGA.RKO`'s `DrawLemmings`/`AddBOB` were already inferred to use - spawns it
at the next hatch in the circular list with a per-hatch-type position offset, sets its state field to 0,
and increments `TotalReleased`. Surprisingly, `InitALemming`'s hatch-configuration phase calls the exported
`InitProcess` a second time, guarded so it only fires once (right as the first hatch's own timer expires) -
a two-phase init pattern, not fully explained this pass. `ProcessLemmings` is the master per-tick
scheduler: sets a reentrancy guard, then walks every lemming slot and - for each non-empty one - dispatches
through a jump table at shared offset `0x29a` (immediately adjacent to the `IconsType` export at `0x29b`,
very likely the same table the `RuleTable` export names or closely related to it) indexed by the lemming's
own state field, i.e. **each lemming's current skill/action state selects its own per-tick behavior
handler** - the concrete mechanism behind Lemmings' hallmark per-lemming skill assignment. Tracks how many
lemmings went from active to the empty sentinel during the pass into `TotalIn` (not yet confirmed whether
this means "saved", "died", or both), then calls two further unexamined helpers before clearing the guard.

**Second pass: `DrawLemmSprites`, and a real bug caught and fixed along the way.** `DrawLemmSprites` turned
out to be the exact render-side counterpart the architecture predicted: it dispatches on each lemming's
own "current frame/animation type" field the same way `ProcessLemmings` dispatches behavior on the state
field, mostly calling the imported `AddBOB` to queue the lemming's main sprite each tick, with a handful of
specific states also calling `DrawPointList` (a line/vector overlay - plausibly a climber's rope or a
falling trajectory) or `DrawExpPoints` (an explosion-point scatter, plausibly the Bomber's detonation).
Decoding this required first catching and fixing a real bug: `PROCESS.RKO` is the first module encountered
with more than 32 total names (59), and every call site in `DrawLemmSprites` initially decoded to nonsense
- multiple distinct imports all "resolving" to the same unrelated low-index export (`FanPower`). The root
cause was in `tools/src/lib/rko.js` itself: the name-based relocation record's name-index field was read as
5 bits (0-31) in both the parser and its accompanying doc description, when the real field is 6 bits
(0-63) - every earlier module happened to have fewer than 32 total names, so the bug never surfaced until
now. Fixed in `tools/src/lib/rko.js` (with a regression test in `tools/test/rko.test.js` asserting
`PROCESS.RKO`'s relocations resolve to real names like `AddBOB`/`DrawPointList`/`MAP` beyond the old
32-entry boundary) and in this doc's "Relocations" section above. Worth restating the lesson from `GAL.RKO`'s
methodology note even more strongly now: never trust a decompiled or hand-read call target without
cross-checking the reloc table by exact file offset, especially in any module with a large name table.

**Third pass: the per-lemming-state dispatch table, cracked open - the Walker state and the terrain-probe
primitive underlying it.** The jump table `ProcessLemmings` indexes (shared offset `0x29a`, right before the
`IconsType` export) is real, directly readable data, not a mystery: it holds **54 distinct code offsets**
(state 0 through 53) all landing inside the module's own 49208-byte code blob, followed by a repeating
sentinel value (`0x3EE`, the shared default/no-op handler) padding out the rest of the table's capacity -
labeled `LemmStateDispatchTable` in Ghidra. The full offset list (little-endian words read directly from
memory, one per state 0-53): `4e0a, 4f11, 5059, 50f9, 51ca, 4d3a, 3b0d, 52bf, 5305, 53dc, 54c4, 4c58, 4b95,
5534, 5913, 5992, 4297, 5b97, 403e, 5c15, 5cb1, 5dbc, 5e69, 5ef6, 5fcc, 6034, 4250, 4093, 6496, 6579, 65d7,
6b41, 488a, 41fe, 6c06, 6d2c, 6db8, 43ce, 6df3, 4c25, 6e59, 7167, 7056, 6eaf, 71e3, 473e, 6f6f, 50f9, 50f9,
6fd3, 7016, 381a, 3ee, 3b33` - 54 states worth of individual lemming behavior handlers, an enormous,
well-scoped map for future passes to work through (note states 47/48 both reuse `50f9`, and state 52 is
the `3ee` sentinel itself, appearing mid-table rather than only at the tail - not yet explained).

State 0 (`0x4e0a`, renamed `LemmStateWalk`) - the state `InitALemming` assigns every newly-spawned lemming
- is the classic **Walker**: calls the newly-traced `ProbeTerrainHeight` (`0x4e7f`) to check the ground
ahead in the lemming's facing direction, continues walking on a clear step-down, and on hitting a wall
either suppresses the turn (climber-type ability flag bits `0x200`/`0x2000`, or a "just reversed" flag that
prevents oscillation) or reverses its direction field and steps back the other way. It finishes by computing
a sprite-orientation byte from position and direction bits - almost certainly the frame/mirroring selector
`VGA.RKO`'s `DrawSpriteShape` 4-way orientation table consumes, closing the loop from lemming AI state back
to rendering. **`ProbeTerrainHeight` is the shared terrain-collision primitive** nearly every state handler
almost certainly calls: it reads the `PMASK` export (shared offset 2) - **the exact same destructible-terrain
1bpp presence bitmap `VGA.RKO`'s `PutPixelInBack`/`BurnSpriteIntoBack`/`DigSpriteFromBack` write** - probing
downward up to 3 rows for a small step-down tolerance, or upward up to 5 rows for a small step-up tolerance
when already standing on solid ground, returning enough information for the caller to decide "keep walking",
"auto-step over this ledge", or "turn around, wall's too tall". This is a genuinely satisfying, concrete
confirmation that the game's own physics collision reads the identical terrain bitmap the renderer
maintains - the destructible-terrain system `VGA.RKO` implements and PROCESS.RKO's lemming AI queries are
the same shared data structure, not two independent copies.

**Fourth pass: all 50 remaining state handlers traced, named, and commented.** Every dispatch-table slot
from state 1 through state 53 (state 0 was already `LemmStateWalk`) now has a real Ghidra function - named
`LemmStateNN<Hint>` - with a plate comment recording what was actually observed, plus an explicit confidence
level, rather than a guessed skill name. Two shared infrastructure functions were also identified and
renamed: **`TestTerrainBit`** (`0xd2b`) - the low-level PMASK bit-test primitive (`row=DX, col=CX`) that
`ProbeTerrainHeight` and nearly every state handler call directly - and **`TransitionLemmState`** (`0x7bd8`)
- the shared "commit the pending state change" trampoline almost every handler calls when its action
finishes or aborts, dispatching through two small CODE-resident jump tables (`0x7c15` by category,
`0x7c0d` by a 2-bit global flag at `0x1e1`) distinct from `LemmStateDispatchTable` itself; two one-instruction
thunks (`TransitionLemmState_thunkA`/`_thunkB`, at `0x372a`/`0x3724`) just alias straight through to it.

Full state table (index: name @ address - one-line read; `*` = confirmed via imported `PutBOBInBack`/
`TakeBOBFromBack` name-relocation, not decompiler guesswork):

```
 0 LemmStateWalk                @4e0a  classic Walker (done previously)
 1 LemmState01AnimDispatch      @4f11  per-object anim-table walk + big branch; shares head w/ state 44
 2 LemmState02ProbeTransition   @5059  short turn/probe transitional step
 3 LemmState03QueueFrameDraw    @50f9  shared by states 3/47/48; commits terrain-edit sprite frames to a queue
 4 LemmState04EnterAngleMove    @51ca  writes -0x4000/-0x3fff angle sentinels, sets up a follow-on move
 5 LemmState05SubDispatch       @4d3a  pure indirect jump via per-object table @4e04 (sibling: 37/42/45)
 6 LemmState06IdleCycle         @3b0d  cycles idle frame vs. externally-supplied count while grounded
 7 LemmState07TimedExit         @52bf  10-tick timer then two calls needing reloc verification
 8*LemmState08TerrainRemoveStep @5305  mid-animation TakeBOBFromBack, per-frame delta table
 9 LemmState09ShortWait         @53dc  wait up to 3 ticks while grounded
10 LemmState10TableDrivenAnim   @54c4  next phase read from a table instead of ++, unexplored helper @75ec
11 LemmState11FallA             @4c58  two-phase ballistic fall + landing detection
12 LemmState12FallB             @4b95  single-phase twin of state 11
13 LemmState13TrajectoryMoveA   @5551  angle/velocity pendulum-or-arc mechanic, richest unexplored cluster
14 LemmState14AimAndLaunch      @5913  16-tick windup, writes angle/power to global 0x1df
15 LemmState15MultiPhaseAnim    @5992  two-range switch, writes movement-target sentinel like state 4
16 LemmState16ObjectDock        @4297  tows/carries a secondary object via a piVar[0xd] "docked" flag
17*LemmState17TerrainRemoveAdvance @5b97  advance-and-scan terrain-removal step
18 LemmState18BounceOrWait      @403e  advance toward target X, reverse/bounce if not reached
19*LemmState19TerrainAddStep    @5c15  PutBOBInBack; "out of material" signal write at phase 10
20 LemmState20MultiPhaseMove    @5cb1  two mirrored phase-range groups (low nibble vs +0x10)
21 LemmState21ShortMoveDispatch @5dbc  low-confidence switch (Ghidra flagged the switch recovery itself)
22 LemmState22CyclicPhaseDispatch @5e69  8-phase (16-30 step 2) anim cycle + secondary per-phase jump table
23 LemmState23_entry(label only) @5ef6  2-frame toggle anim + shared TestTerrainBit-style probe (0x0D2B)
24*LemmState24TerrainRemoveGiveUp @5fcc  3-row snap-to-ground, "give up" flag past phase 0x44
25 LemmState25DirectionalNavigate @6034  LARGEST handler (652B): genuine 8-direction table+fn-ptr movement
26 LemmState26ProbeThenExit     @4250  probe then phase-capped bounce (sibling of 18/33)
27 LemmState27ObjectDockVariant @4093  near-twin of state 16
28 LemmState28ScanAheadMove     @6496  forward probe-and-commit, turn around after 3 failed tries
29*LemmState29TerrainRemoveShort @6579  shortest terrain-removal animation (8 phases)
30 LemmState30SkierTrajectoryMove   @65f4  near-byte-identical twin of state 13 (different thresholds)
31 LemmState31MultiPhaseTimer   @6b41  multi-branch timer; "out of uses"-style signal write like 7/19
32 LemmState32ArcMove           @488a  NOVEL: ~8-unit angular stepping over a ~432-unit range (circular path)
33 LemmState33BounceOrWaitVariant @41fe  sibling of 18/26
34 LemmState34FrameCycleMotion  @6c06  16-frame (22-37) anim-driven motion cycle, table @6ce0-6d2b per frame
35 LemmState35_entry(label only) @6d2c  frame-sequence player, two 0xFF-terminated tables @6D9B/6DAB
36*LemmState36_entry(label only) @6db8  TestTerrainBit probe -> transition, else mod-16 tick counter
37 LemmState37SubDispatch       @43ce  indirect jump via per-object table @4692 (sibling: 5/42/45)
38 LemmState38HoldAndRetry      @6df3  retry a stalled move up to N times, give up via TransitionLemmState
39*LemmState39TerrainAddWait    @4c25  PutBOBInBack; simplest terrain-add tail state
40 LemmState40TargetSeekOrRespawn @6e59  resolve target or fall back to a remembered spawn point
41 LemmState41TableDrivenTransition @7167  look-down-through-6-rows-for-ground, table-driven phase
42 LemmState42SubDispatch       @7056  indirect jump via one of two per-phase tables @7147/7157
43 LemmState43JetPackGroundFollow  @6eaf  12-row ground scan, leans animation into direction of travel
44 LemmState44ObjectInteractDispatch @71e3  superset of state 1; cases 0x19/0x1a touch global counters
                                        (0x1a increments the same global @0xa InitProcess uses for
                                        TotalReleased-style bookkeeping - candidate "object consumed/lemming
                                        landed" counter, not confirmed); cases 0x1b/0x1c decompile as
                                        corrupted garbage, not trustworthy
45 LemmState45SubDispatch       @473e  indirect jump via per-object table @483c (sibling: 5/37/42)
46 LemmState46ScanAheadShort    @6f6f  short forward-probe-and-commit, simpler cousin of state 28
47 (= state 3, LemmState03QueueFrameDraw)                @50f9
48 (= state 3, LemmState03QueueFrameDraw)                @50f9
49 LemmState49ProbeMove         @6fd3  resolve-then-commit move via helper family @a1xx/a2xx
50 LemmState50ProbeMoveVariant  @7016  sibling of 49
51 LemmState51IdleCycleVariant  @381a  fixed mod-16 idle cycle (sibling of 6/53)
52 (sentinel, no-op)            @3ee   shared default/no-op handler (identified previously)
53 LemmState53ConditionalIdleCycle @3b33  gated idle cycle, low confidence on the entry gate itself
```

**The terrain-editing cluster** (states 8, 17, 19, 24, 29, 36, 39, and probably 3/47/48's queue-commit step)
forms the clearest multi-state skill grouping found this pass: every member confirmed via name-relocation
lookup (not decompiler guesswork) to call the imported `PutBOBInBack` (terrain-*adding* states: 19, 39) or
`TakeBOBFromBack` (terrain-*removing* states: 8, 17, 24, 29, 36) at some point in their per-frame animation.
This is strong, verifiable evidence of at least one constructive skill (candidate: Builder) and at least one
destructive/tunneling skill (candidate: Digger/Basher/Miner-family), sharing the same underlying
`PutBOBInBack`/`TakeBOBFromBack`/`PMASK` terrain machinery `VGA.RKO` implements - but *which* specific
Lemmings 2 skill name attaches to which handful of states was not determined this pass and should not be
assumed from the `TerrainAdd`/`TerrainRemove` naming alone.

**Two genuinely novel movement mechanics** stood out from the otherwise-repetitive "advance a phase counter,
probe terrain, transition" shape most handlers share: `LemmState25DirectionalNavigate` (`0x6034`, the
largest handler in the whole module) drives real 8-direction movement through a table of **per-direction
function pointers** rather than inline collision checks - genuinely distinct code per compass direction, not
just a delta-table lookup like everything else. `LemmState32ArcMove` (`0x488a`) steps an angle-like field by
8 units across a ~432-unit range with dedicated per-angle-step delta tables - smooth circular/arc motion no
other state implements. Neither was matched to a specific skill name; both are flagged as the best remaining
targets for a focused follow-up pass, alongside the `LemmState13TrajectoryMoveA`/`LemmState30SkierTrajectoryMove`
angle/velocity pendulum pair and their large unexplored helper cluster in the `0x5800`-`0x6a00` range.

**Fifth pass: the five low-confidence states resolved by hand, and the `Chain`/`CheckCursor` cluster fully
traced.** States 23 (`0x5ef6`), 35 (`0x6d2c`), and 36 (`0x6db8`) still cannot get a clean Ghidra function
object - `create_function` fails with "entryPoint may not be created on defined data" even after explicitly
clearing the byte to `undefined1` via `apply_data_type`, and no tool in this session's Ghidra MCP toolset can
split/rebound an already-created function's body or force-undefine a stuck code unit (`clear_instruction_flow_override`
only clears flow *overrides*, not the underlying data classification). Each is instead documented via a plain
`create_label` + `set_disassembly_comment` at its true entry address, with the full instruction sequence
hand-decoded from `read_memory` bytes rather than trusted to Ghidra's listing:
- **State 23** is a 2-frame animation toggle (`AND [SI+0x14],1`) that calls the shared `TestTerrainBit`
  (`0x0D2B` - the same probe every other state uses) with the lemming's position, and on a miss sets a
  fixed-address global flag byte at `0x1DA`.
- **State 35** is a frame-sequence player: it reads `[SI+0x2C]` as a per-lemming cursor into one of two
  `0xFF`-terminated byte tables (`0x6D9B`/`0x6DAB`, selected by a bit in the `[SI+0x12]` flags word) and
  writes each successive byte into the animation-frame field until the terminator. The `0x6DAB` table's tail
  (`02 03 04 04 04 04 04 04 05 06 07 08 FF`) sits immediately before state 36's entry, confirming its extent.
- **State 36** calls `TestTerrainBit` with the lemming's position and transitions away on a hit; otherwise it
  advances a mod-16 tick counter at `[SI+0x22]` and transitions away every 16th tick too - a "probe, else act
  periodically" pattern. Independently confirmed (via the relocation table) to belong to the
  `TakeBOBFromBack` terrain-removal cluster.

States 22 (`0x5e69`) and 34 (`0x6c06`) *did* get function objects created, but their auto-computed bodies are
badly corrupted (previously observed spanning `0x2a0`-`0x5ecb` and `0x214`-`0xc036` respectively - each
absorbed most of the surrounding module as "part of" itself). Root cause confirmed: both handlers end in an
indirect `JMP` through a local jump table (`CS:[BX+0x5ece]` for state 22, `CS:[BX+0x6ce0]` for state 34) that
Ghidra can't statically resolve, so its function-body flow-walk treats the unresolvable jump as fallthrough
and keeps consuming downstream bytes - table data first, then whatever real code happens to follow. Both are
renamed (`LemmState22CyclicPhaseDispatch`, `LemmState34FrameCycleMotion`) with a plate comment giving the
real, hand-verified logical extent and warning future readers not to trust `get_function_by_address`'s body
range or `decompile_function`'s output for either address - `disassemble_bytes` with an explicit length is
the reliable tool here. State 22 is an 8-phase cyclic animation dispatcher (phase counter cycling 16-30 step
2, reading a frame+selector byte pair per phase from a local table, then a secondary per-phase jump). State
34 is a 16-frame (22-37) animation-driven motion cycle whose per-frame jump table (`0x6ce0`-`0x6d2b`) sits
directly adjacent to - and explains the boundary conflict at - state 35's entry point. Both join
`LemmState25DirectionalNavigate`/`LemmState32ArcMove` as table-driven movement/animation dispatchers not
matched to a specific skill name.

The `InitProcess`-misattribution suspected in the fourth pass is **confirmed and fixed for `CheckCursor`**
(see below) via the standard reloc-table cross-reference; the remaining suspect call sites flagged in other
handlers' plate comments are still open for a future pass using the same technique.

**The `Chain`/`CheckCursor` export cluster is now fully traced - a genuine rope/pendulum physics simulator.**
`ResetChains`/`ChainInit`/`ProcessChains`/`ChainRelease` manage 5 concurrent "chain" slots (stride `0xA3`
words/`0x146` bytes each): `ChainInit` spawns a two-endpoint rope/chain of a given type between two points
(type clamped 4-9, per-type length/constant bytes from `DAT_0000_8cd8`/`DAT_0000_90ec`); `ProcessChains` is
the real per-tick physics core - for each active chain it walks its segments, looks up a signed angle-delta
byte from `DAT_0000_8bd8` and a matching x/y-delta pair from `DAT_0000_8ce2`/`DAT_0000_8ce4` (a lookup-table
sine/cosine substitute), accumulates per-segment `(x,y)` positions with a 5-entry smoothing history, and
writes the results out to an external segment-position array - almost certainly the on-screen rope/vine
sprite positions consumed by `AddBOB`/`DrawPointList`. `ChainRelease` walks every released lemming, and for
any attached to the torn-down chain (matched via a stored chain-reference field) calls the newly-traced
**`ApplyChainReleaseImpulse`** (clamps a velocity to +/-8 and stores it into the lemming record - "launch it
off the rope") then `TransitionLemmState` to hand it off (observed target: dispatch state 28). `RuleTable`
is confirmed data, not code (was a 1-byte misclassified function stub) - a small word-array of rule constants,
not decoded further.

`CheckCursor` is the per-frame mouse-cursor-shape/skill-click dispatcher, and is the confirmed source of the
fourth pass's `InitProcess`-misattribution suspicion: all three of its "`InitProcess()`" decompiled calls are
the literal-`0000:0000`-unresolved-import bug again - cross-referenced via the reloc table to the *real*
targets, VGA.RKO's `MakeCursorCross`, `CheckBackCollision`, and `MakeCursorBox`. Real flow: calls the
newly-traced **`FindLemmingsUnderCursor`** (rebuilds a 5-slot cursor-hit-test array from the mouse position
against every released lemming's bounding box, one slot per priority bucket), then for each populated slot
calls **`TryApplySkillAtCursor`** (checks the selected skill against a per-lemming-state applicability
bitmask, and on a match calls `TransitionLemmState` to actually apply it) - success shows a box cursor; no
candidates found shows a crosshair cursor and runs a terrain hit-test; candidates found but no skill applied
falls back to the box cursor. This directly wires PROCESS.RKO's lemming hit-testing to VGA.RKO's
already-documented cursor-shape subsystem.

Not traced this pass: `FUN_0000_9b81` (the raw tension source `UpdateChainTension` calls), the exact
semantics of `TryApplySkillAtCursor`'s `0xc`/`0xe` flag globals, and the dozen-plus internal helper functions
flagged in the fourth pass that remain untouched (`TestTerrainBit`/`TransitionLemmState`'s own jump-table
targets, the `0x37xx`-`0x38xx` movement/collision cluster, the `LemmState13TrajectoryMoveA`/
`LemmState30SkierTrajectoryMove` helper cluster, the four per-direction handlers `LemmState25DirectionalNavigate`
calls through). With this pass, **`PROCESS.RKO` is functionally fully resolved**: all 54 dispatch states and
all 10 function exports (plus the `RuleTable` data export) have real names and plate comments, even where
Ghidra's own function-body/decompile tooling couldn't be trusted.

**Sixth pass: matching the 54 dispatch states to Lemmings 2's real skill names.** `L2.RKO` (see its own
subsection below) turns out to contain a literal embedded table of 52 skill-name strings at Ghidra address
`0000:30aa` in `L2_RKO_code.bin` - `WALKER`, `JUMPER`, `RUNNER`, ... `BLOCKER`, in a fixed order (full list
in the `L2.RKO` write-up). The working hypothesis tested this pass: **that table's index IS this module's
lemming-state index** - i.e. dispatch-table slot N corresponds to the game's own internal skill ID N, not
just a same-sized coincidence. Evidence for this, in ascending order of how independently it was found:

1. State 0 (`LemmStateWalk`, every lemming's default state) = skill index 0 = `WALKER`. Exact, already known
   before this pass even started.
2. The already-documented terrain-editing cluster (states calling `PutBOBInBack`/`TakeBOBFromBack`, confirmed
   via name-relocation, not decompiler guesswork) lands exactly on skill indices 19=`BUILDER`/39=`PLANTER`
   (terrain-*adding*, matches `PutBOBInBack`) and 8=`SCOOPER`/17=`DIGGER`/24=`EXPLODER`/29=`STOMPER`/
   36=`FLAME THROWER` (terrain-*removing*, matches `TakeBOBFromBack`) - 7 independent semantic confirmations
   at the exact indices the terrain-editing evidence already (independently, in the fifth pass) pointed to.
3. **The single strongest piece of evidence**: dispatch-table states 3, 47, and 48 all point at the exact
   same handler (`LemmState03QueueFrameDraw`, one function serving three state IDs - noted as unexplained in
   the fourth pass). Skill indices 3/47/48 are `FILLER`/`SAND POURER`/`GLUE POURER` - three skills that are
   textbook tribe-reskins of the identical "fill a gap" mechanic (same user-facing category, different tribe,
   presumably just a different sprite/material for the poured substance). Three mechanically-identical skills
   sharing one generic handler is exactly what the index-alignment hypothesis predicts, and there's no
   plausible coincidental explanation for why *these three specific* IDs would be the ones sharing code.
4. `TryApplySkillAtCursor` (`0xba2b`, the click-to-apply-skill handler under the fifth pass's `CheckCursor`
   cluster) was decompiled again this pass looking for a direct skill-ID-to-state lookup. It reads a
   "selected skill index" global (address `0x4`, range-gated `<8`) and looks up a bit position from a table
   at shared offset `0x29b` (`IconsType`, a confirmed export) tested against a per-lemming-state applicability
   bitmask table at a fixed base (`-0x441a`), indexed by the lemming's own state field. This confirms there's
   a level of indirection between "which of the 8 on-screen panel icons was clicked" (0-7, tribe-specific) and
   "which global skill ID/state" - `IconsType` is presumably what performs that translation for the current
   level's tribe. This does NOT contradict the index-alignment hypothesis (the global skill ID space and the
   dispatch-table index space can still be identical even though the *panel slot* index is a separate, smaller
   space) but it also wasn't traced far enough this pass to independently prove index identity beyond the 8
   points already covered by items 1-3. Treat the mapping below as a well-evidenced working hypothesis, strong
   at the indices item 1-3 cover directly, weaker (index-alignment-only) elsewhere.

Full 54-state mapping (state#, address, proposed real skill name, confidence, one-line rationale). `C` =
CONFIRMED (relocation evidence + semantic fit both check out), `H` = HIGH (strong structural/semantic fit,
no relocation evidence), `M` = MEDIUM (index-alignment plausible, documented behavior too thin to strongly
confirm or deny), `L` = LOW (thin evidence, honest guess), `D` = DISCREPANCY (documented behavior conflicts
with what the index predicts - flagged, not forced):

```
 0 @4e0a WALKER          C  every lemming's default spawn state; exact, established before this pass
 1 @4f11 JUMPER          M  thin evidence ("big branch", shares code head with state 44)
 2 @5059 RUNNER          M  "short turn/probe transitional step" - plausibly a start-running transition
 3 @50f9 FILLER          C  shared handler w/ states 47/48 - see evidence #3 above
 4 @51ca BALLOONER       M  angle-sentinel setup plausible for an airborne skill's launch
 5 @4d3a ARCHER          M  generic per-object indirect-dispatch sibling group (5/37/42/45)
 6 @3b0d ATTRACTOR       H  idle-loop-while-grounded = "stops lemmings, makes them dance" exactly
 7 @52bf BOMBER          H  plain 10-tick countdown = stun-bomb fuse (L2's Bomber is non-lethal stun)
 8 @5305 SCOOPER         C  TakeBOBFromBack (reloc-confirmed) + "removes ground downward" exact fit
 9 @53dc HOPPER          M  short wait-while-grounded plausible as a hop's windup
10 @54c4 SKATER          M  table-driven (non-linear) phase advance plausible for irregular skating steps
11 @4c58 KAYAK           D  "two-phase ballistic fall + landing detection" - generic fall physics, doesn't
                            semantically fit a water skill; likely shared fall infrastructure, not Kayak itself
12 @4b95 SWIMMER         D  twin of state 11, same issue - doesn't fit a water-navigation skill
13 @5551 ROLLER          MH angle/velocity pendulum-or-arc mechanic fits continuous rolling motion well
14 @5913 MAGIC CARPET    M  "aim and launch, writes angle/power" - ambiguous: could be the lemming's own
                            flight-arc setup (fits) or could suggest a weapon-aim mechanic (wouldn't fit);
                            genuinely uncertain, not confidently resolved either way
15 @5992 CLUB BASHER     M  two-phase switch + movement-target write plausible as windup-then-swing
16 @4297 THROWER         M  "tows/carries a secondary object" plausible as holding an item before throwing
17 @5b97 DIGGER          C  TakeBOBFromBack (reloc-confirmed) + exact name match to the classic dig skill
18 @403e CLIMBER         MH "advance toward target X, bounce back if not reached" fits a climb-then-fail-back
19 @5c15 BUILDER         C  PutBOBInBack (reloc-confirmed) + "out of material" signal = running out of bricks
20 @5cb1 BASHER          MH mirrored phase-range groups plausible as direction-dependent bash animation
21 @5dbc MINER           L  thin; the underlying switch structure itself was already flagged low-confidence
                            by the fourth pass (Ghidra's own switch recovery was uncertain)
22 @5e69 FLOATER         H  8-phase looping animation cycle = Floater's iconic bobbing parachute-sway loop
23 @5ef6 LASER BLASTER   H  2-frame toggle anim + terrain-hit probe fits a laser-fire/impact handler
24 @5fcc EXPLODER        C  TakeBOBFromBack (reloc-confirmed, crater) + "give up"/end-animation = self-destruct
25 @6034 MAGNO BOOTER    H  genuine 8-direction obstacle-responsive nav fits magnetic boots (walk any surface)
26 @4250 BAZOOKA         M  probe-then-bounce sibling group (18/26/33), plausible aim/retry mechanic
27 @4093 SPEARER         M  object-dock near-twin of state 16/Thrower - holding a spear before a thrust
28 @6496 FENCER          M  forward-probe-and-commit fits a lunge; the NOTE in earlier versions of this row
                            claiming `ChainRelease` hands a released lemming off to state 28 was a
                            misattribution (see the Phase 3 audio-trigger writeup's FXNumber correction) -
                            the "0x1c" value in question is a second FXNumber write (a sound cue), not a
                            state number; `ChainRelease`'s real post-release state target is unconfirmed,
                            not this one
29 @6579 STOMPER         C  TakeBOBFromBack (reloc-confirmed) + literally the shortest anim in the cluster
                            (8 phases vs 14-16 elsewhere) = a quick stomp vs. slower digging
30 @65f4 SKIER           MH near-byte-identical twin of state 13/Roller - shared momentum physics, reskinned
31 @6b41 STACKER         MH "out of uses" signal write, same pattern as Builder's "out of material" (state 19)
32 @488a POLE VAULTER    H  smooth ~8-unit angular stepping over a ~432-unit range = a vaulting arc exactly
33 @41fe MORTAR          M  sibling of 18/26, plausible lobbed-arc aim/retry mechanic
34 @6c06 PLATFORMER      M  16-frame anim-driven motion cycle plausible for laying platform segments
35 @6d2c DIVER           M  scripted frame-sequence player plausible as a choreographed dive animation
36 @6db8 FLAME THROWER   C  TakeBOBFromBack (reloc-confirmed) + periodic tick action = burning/scorching terrain
37 @43ce SUPER LEMMING   M  generic per-object indirect-dispatch sibling group (5/37/42/45)
38 @6df3 SURFER          M  "retry a stalled move up to N times" plausible as waiting for the right wave
39 @4c25 PLANTER         C  PutBOBInBack (reloc-confirmed) + simplest terrain-add tail = simpler fill skill
40 @6e59 PARACHUTER      M  "resolve target or fall back to remembered spawn" plausible as drifting to a
                            landing zone with a default fallback trajectory
41 @7167 SLIDER          MH look-down-through-6-rows-for-ground, table-driven phase = controlled slide-to-stop
42 @7056 ROCK CLIMBER    M  generic per-object indirect-dispatch sibling group (5/37/42/45) - plausible
                            per-surface-type climbing logic
43 @6eaf JET PACK        D  "12-row ground scan, leans into direction of travel" - explicitly ground-hugging
                            behavior, contradicts an airborne flight skill; one of the harder-to-explain-away
                            mismatches since the behavior description here is unusually concrete, not thin
44 @71e3 SHIMMIER        L  thin evidence, and the fourth pass already flagged parts of this function's own
                            decompile as "corrupted garbage, not trustworthy"
45 @473e ROPER           H  per-object dispatch sibling group, AND ties thematically to the independently-
                            documented `ChainInit`/`ProcessChains`/`ChainRelease` rope-physics cluster
46 @6f6f TWISTER         L  thin evidence ("simpler cousin of state 28")
47 @50f9 SAND POURER     C  shared handler w/ states 3/48 - see evidence #3 above
48 @50f9 GLUE POURER     C  shared handler w/ states 3/47 - see evidence #3 above
49 @6fd3 ICARUS WINGS    M  "resolve-then-commit move" plausible but generic for a flight skill
50 @7016 HANG GLIDER     MH near-identical sibling of state 49/Icarus Wings - shared flight physics, reskinned
51 @381a BLOCKER         H  fixed idle-cycle-until-terrain-clear = the classic stand-still-and-block behavior;
                            also the LAST entry in the 52-skill table, a fitting bookend
52 @3ee   -              -  confirmed no-op sentinel; correctly falls outside the 52-name table (0-51)
53 @3b33  -              -  no skill name; also outside the 52-name table - likely generic idle-family
                            housekeeping (sibling of 6/51's "cycle idle frames" shape per the fourth pass)
```

Tally: 11 CONFIRMED, 8 HIGH, 7 MEDIUM-HIGH, 19 MEDIUM, 3 LOW, 4 DISCREPANCY (11/12/14-soft/43), 2 outside the
table (52/53). In Ghidra, the 8 most airtight matches were renamed outright (`LemmState08ScooperTerrainRemoveStep`,
`LemmState17DiggerTerrainRemoveAdvance`, `LemmState19BuilderTerrainAddStep`, `LemmState24ExploderTerrainRemoveGiveUp`,
`LemmState29StomperTerrainRemoveShort`, `LemmState39PlanterTerrainAddWait`, `LemmState51BlockerIdleCycleVariant`,
`LemmState06AttractorIdleCycle`); a further 8 (`ATTRACTOR`/`BOMBER`/`MAGNO BOOTER`/`POLE VAULTER`/`FILLER`+`SAND POURER`+`GLUE POURER`/`FLOATER`/`LASER BLASTER`/`FLAME THROWER` -
i.e. the CONFIRMED/HIGH tier not already covered by a rename) got the matched name appended to their existing
plate comment (or a disassembly comment, for the two label-only states 23/36) instead of a rename, to avoid
mass low-confidence churn across the module. The remaining MEDIUM/LOW/DISCREPANCY entries are documented only
in this table, not yet written into Ghidra, pending either stronger evidence or a decision that index-only
alignment is enough to commit to in-tool.

**Seventh pass: `ComputeChainTension`'s tension source traced; the two collision-probe helper clusters
named.** `FUN_0000_9b81` (flagged since the fifth pass as "the raw tension source `UpdateChainTension`
calls") is now `ComputeChainTension`, and its answer is concrete, not a mystery: `UpdateChainTension`
(0x9356) loads `AX=chainSlot[0]`, `BX=chainSlot[2]-0x26` right before calling it - i.e. the tension value
is derived entirely from the chain's own accumulated segment position-delta fields (the same fields
`ProcessChains` writes every tick), not fetched from an external table. `ChainSegmentDistanceSquared`
(was `FUN_0000_9c12`) computes `dx^2+(dy-38)^2` - a genuine squared-Euclidean-distance primitive, 38 being
a plausible rest-length/anchor-offset constant. `ChainTensionMagnitudeLookup` (was `FUN_0000_9e6b`)
table-refines that distance via `DAT_0000_9880`, and `ChainTensionScale` (was `FUN_0000_9bc8`) does a final
fixed-point multiply-and-shift against `DAT_0000_95b0`. `ChainTension_NoOpStub` (was `FUN_0000_9c36`,
called from `ChainSegmentDistanceSquared`) is a confirmed genuine no-op, same pattern as `VGA.RKO`'s
`ReSetMode`/`L2.RKO`'s no-op at 0x1a34.

Also named the module's two busiest still-unnamed internal-helper clusters, found by cross-referencing
`get_function_xrefs` for callers rather than guessing:
- **`CheckLevelCollisionAlongDeltaTable`** (was `FUN_0000_3835`) - the single most shared helper found
  this pass, called from **8** state handlers (8/15/17/20/21/28/29/46). Steps through a CS-resident
  `(dx,dy)` delta table, and at each step makes a genuine **cross-module far call to `L2.RKO`'s exported
  `GetCollision`** - relocation-CONFIRMED (`codeNameRelocs` targetOffset 14417/14419), not decompiler
  guesswork; the raw disassembly is `CALLF 0x0000:0000`, which decompiles misleadingly as `InitProcess()`
  since that's this module's own address-0 export - the same unresolved-relocation-at-address-0
  misattribution artifact documented repeatedly elsewhere in this project. `CheckPureLevelCollision` (was
  `FUN_0000_3795`, called by the `LemmState13TrajectoryMoveA`/`LemmState30SkierTrajectoryMove` pair) and
  `ScanCollisionAndTransition` (was `FUN_0000_75ec`, the "unexplored helper @75ec" flagged in the third
  pass under `LemmState10TableDrivenAnim`, ending in a tail-`JMP` straight into `TransitionLemmState`) are
  siblings of the same cluster, both relocation-confirmed to call `L2.RKO`'s exported `GetPureCollision`.
  Together these three prove `PROCESS.RKO`'s lemming AI queries **two parallel terrain-collision systems**:
  the already-documented PMASK/`TestTerrainBit`/`ProbeTerrainHeight` destructible-terrain bitmap, *and*
  `L2.RKO`'s `SetUpMapTable`-built authored-level collision grid via `GetCollision`/`GetPureCollision` -
  a genuinely new, concrete cross-module architecture finding.
- **`BounceOffPMaskEdge`** (was `FUN_0000_3949`, called from `LemmState14AimAndLaunch`/
  `LemmState43JetPackGroundFollow`) and **`TraceLineToPMaskHit`** (was `FUN_0000_3a25`, reached via a tail
  jump from the former and also called directly by `LemmState40TargetSeekOrRespawn`) are a second,
  unrelated cluster - both PMASK-based (not `L2.RKO`-calling): the former steps a stored velocity/target
  coordinate one unit at a time and negates it on a PMASK hit (a bounce/reflect off destructible terrain),
  the latter is a genuine Bresenham-style line tracer toward a target point, stopping at the target or the
  first solid PMASK hit along the way, writing live position into shared globals `[0x1e]`/`[0x20]` each
  step - plausibly how a thrown/launched or target-seeking lemming resolves where it lands.

**One new open item surfaced while chasing these**: `FUN_0000_3835`'s caller-list investigation led to
`FUN_0000_03ef` (called directly from `ProcessLemmings` itself and from `LemmState02ProbeTransition` - not
a per-state handler, shared infrastructure), whose Ghidra-reported body is `0x3ef`-`0x4691` (~17KB) - almost
certainly another disassembly-boundary-conflict absorption (same bug class as states 22/34, `VGA.RKO`'s
`DrawTopStrip`-style regions, and `L2.RKO`'s `CheckBackCollision` jump table below): state siblings
5/37/42/45's own per-object jump tables sit at `0x4e04`/`0x4692`/`0x7147`-`0x7157`/`0x483c`, and `0x4692`
is exactly one byte past this function's claimed end, suggesting the real conflict is with state 37's table
immediately following. Not hand-decoded this pass (its decompile alone was 70K+ characters, clearly
reflecting absorbed garbage rather than real size) - flagged for a dedicated future pass rather than forced,
consistent with this project's standing practice for this bug class.

Not attempted this pass, still open: the remaining ~80 unnamed internal `FUN_0000_XXXX` helpers with only
1-2 callers each (most look like small leaf utilities whose purpose is reasonably inferable from their
caller's own plate comment; not individually named to keep this pass's scope to load-bearing/multi-caller
helpers), and the exact semantics of `TryApplySkillAtCursor`'s `0xc`/`0xe` flag globals (still unexplained,
per the fifth pass).

**Eighth pass: the skill-to-state index-alignment hypothesis is upgraded from "well-evidenced" to directly
proven for 51 of 54 states, by disassembling `TransitionLemmState`'s own activation jump table.**
`TransitionLemmState` (0x7bd8) dispatches through two CS-resident jump tables: one at 0x7c0d (a small,
4-entry category table, indexed by a 2-bit global flag at 0x1e1 - unrelated to skill IDs), and a second,
much larger one at **0x7c15**, indexed by the register `BX` the *caller* passes in. Tracing
`TryApplySkillAtCursor` (0xba2b, the click-to-apply-skill handler) at the disassembly level (not trusting
the decompiler, which mis-renders several of its register-juggling steps) shows it passes exactly
`IconsType[iconIndex]` - the raw per-panel-slot skill descriptor word - as that `BX` category value. That
means CS:0x7c15's jump table **is** the skill-activation table, one entry per skill ID, and it was read
directly: `read_memory` on `CS:0x7c15` for 120 bytes yields 60 little-endian word pointers; disassembling
the target of every one of them (0-54, plus the shared filler at 52/55-59) shows a near-universal pattern -
each target does gate checks (ammo/cooldown flags at 0x1d8-0x1da, "already in this status" bit tests on
`[SI+0x12]`, terrain/water probes via a call to 0x37ae, "must currently be in reserved state 0x84/0x86/0x88"
preconditions) and then executes `MOV word ptr [SI+0x10], N` where **N is that same trampoline's own index**
- i.e. selecting skill N via the panel unconditionally (after any precondition gate) sets the lemming's
state field to literally N. This was directly disassembled and confirmed for indices
0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,38,39,
40,43,44,45,46,47,48,49,50,51,53,54 (51 of 54) with **zero counterexamples** - every single state checked
sets its own index, no exceptions. Indices 37/41/42 show the identical structural framing (same gate-check
shapes, same `MOV [SI+0x10], ...` tail pattern visible one instruction before the read window ended) but the
terminal `MOV` instruction itself wasn't individually captured this pass - not a discrepancy, just not fully
read. Index 52 (and the out-of-range padding indices 55-59) share one dummy target at 0x87a9 that sets state
to a fixed `0x42` (=66, well outside the 0-53 range) - confirms 52 is a genuine non-skill sentinel, consistent
with its earlier "confirmed no-op" tag. Index 53's trampoline (0x87bf) DOES self-assign state 53 like every
other real entry, despite state 53 having no name in the 52-entry skill table and no panel icon - confirms
it's real but reachable only via some other, non-panel caller (internal-only transition), matching its
earlier "generic idle-family housekeeping" characterization.

One genuinely new, unresolved thread this pass surfaced rather than closed: index 54's trampoline (0x8950)
is ALSO a real, distinct, non-filler entry that self-assigns state 54 - meaning this activation table has at
least 55 meaningful slots (0-54), one more than the "54-entry `LemmStateDispatchTable`" (0-53) documented
everywhere else in this module. Whether the main per-tick dispatch table (shared 0x29a) itself has a real
55th slot, or state 54 is only ever reached through this activation path and never ticked, was not checked
this pass - flagged as open.

This resolves every previously-flagged uncertain case in the Sixth-pass table with **direct evidence**, not
inference:
- **States 11 (KAYAK) and 12 (SWIMMER)**, previously tagged DISCREPANCY because their per-tick handlers read
  as generic fall physics: their *activation* trampolines are unambiguously water/status-gated (11 calls a
  terrain-probe helper at 0x37ae that only passes near water; 12 checks an "already swimming" status bit),
  resolving the tag to CONFIRMED - the mismatch was about which half of the mechanism (entry gate vs. per-tick
  physics) carries the water semantics, not about the ID mapping being wrong.
- **State 43 (JET PACK)**, previously tagged DISCREPANCY over its "ground-hugging, 12-row scan" per-tick
  behavior: the activation trampoline unconditionally self-assigns 43, so the INDEX mapping is now proven
  correct - the honest open question becomes whether Lemmings 2's actual Jet Pack is a low-altitude/
  ground-skimming thruster (which would reconcile the behavior) rather than whether this is even the right
  handler.
- **States 21 (MINER), 30 (SKIER), and 44 (SHIMMIER)**, previously LOW confidence on thin/unreliable
  decompiles: all three self-assign their own index unconditionally (44's gate - requiring the lemming's OLD
  state to equal a reserved sentinel 0x84 - is a strong semantic fit for "must currently be hanging/climbing
  to become Shimmier"), resolving all three to CONFIRMED.
- **State 28 (FENCER)**, previously MEDIUM with a flagged ambiguity against `ChainRelease`'s generic landing
  hand-off: self-assigns 28 unconditionally, confirming the ID mapping; the `ChainRelease` dual-use question
  (real Fencer skill vs. generic "resume ground movement" pose reused for rope-releases) is left as an open
  nuance, not contradicted.

In Ghidra, the 7 functions whose confidence tier changed this pass were renamed to reflect the confirmed
skill (`LemmState11KayakWaterMove`, `LemmState12SwimmerWaterMove`, `LemmState21MinerShortMoveDispatch`,
`LemmState28FencerScanAheadMove`, `LemmState30SkierTrajectoryMove`, `LemmState43JetPackGroundFollow`,
`LemmState44ShimmierObjectInteract`), each with an updated plate comment citing the trampoline evidence.
**Process note, logged for transparency**: the first `rename_function` call for state 30 (by old name
`LemmState30TrajectoryMoveB`) unexpectedly renamed a 2-byte `JMP`-only dispatch-thunk stub at 0x65d7 instead
of the real ~380-byte handler body at 0x65f4 that name actually pointed to (Ghidra apparently resolves a
by-name rename to a thunk sharing that display name over the thunk's target) - caught immediately via
`get_function_by_address`, fixed by renaming the thunk to `LemmState30_DispatchThunk` and then correctly
renaming the real body. Separately, the first pass of `set_plate_comment` calls for all 7 renamed functions
**replaced** their existing hand-written per-tick behavioral plate comments rather than appending to them
(the tool overwrites, it doesn't append) - this was also caught immediately via `get_plate_comment`, and the
lost prose was reconstructed best-effort from this document's own Sixth-pass table (which was unaffected)
and re-appended below the new evidence in each comment; flagged here in case any nuance beyond the table's
one-line summaries was lost in the process.

The remaining 40+ entries whose confidence tag doesn't change (they were already CONFIRMED/HIGH, or are
still genuinely MEDIUM because their trampoline shows the same self-index pattern but no independent semantic
corroboration exists beyond the index match itself) were not individually re-annotated in Ghidra this pass,
to keep the diff reviewable - the full trampoline survey above is the authoritative record for all of them.

#### `L2.RKO` - STARTED

The last of the 8 modules, and by far the biggest export surface (96 exports, 87 imports, 18698-byte code
blob, 24398-byte shared chunk). Extracted/imported the same way as every other module (`extract_l2.mjs` ->
`L2_RKO_code.bin`, `x86:LE:16:Real Mode`, base 0000:0000, auto-analysis found 105 functions immediately).
Its import list is a roll call of nearly every other module's headline exports - `InitVGA`/`ClearVRAM`/
`SetMode`/`DrawTheBack`/`FadePalette`/`SetLevelColours`/`DrawCursor`/`DrawFillPixels` (VGA.RKO), `InitProcess`/
`ProcessLemmings`/`ProcessChains`/`InitALemming`/`DrawLemmSprites` (PROCESS.RKO), `DrawPanel`/`DrawBOBs`/
`DrawLemmings`/`ResetBOBLst`/`AnimateSpriteObject`/`AnimateBlockObject` (VGA.RKO's BOB/panel layer), `gal`
(GAL.RKO), `OpenFile`/`ReadBytes`/`CloseFile`/`MoveFPtr`/`LoadFile`/`ParseIFF` (LOAD.RKO), `ErrorHandler`
(AUTORUN.RKO) - confirming architecturally that `L2.RKO` really is the top-level orchestrator tying every
other module together, exactly as `ColdStart`'s role in `BOOT.RKB` implied.

**`ColdStart` (export offset 0, the real game entry point) is traced.** Hit the known `decompile_function`
address-0 bug again (same as `GAL.RKO`'s `ResetSharedState`, `PROCESS.RKO`'s `InitProcess`) - worked around
with `disassemble_function` and hand-reading. It's the frontend/menu dispatcher, not gameplay: BIOS text-mode
cursor setup, a BIOS-Data-Area CRT-port probe that derives the CRTC index/status port pair (0x3d4/0x3da -
classic MDA/CGA/EGA/VGA text-mode autodetection), a two-value hardware-probe-vs-saved-config comparison that
flags "options changed", a chain of subsystem inits, VGA mode 0x13 (320x200x256) setup, then a `GetString`-
driven input loop whose result is switched over literal codes to dispatch `StartNewGame` or various options/
exit screens - i.e. this loop **is** the game's main menu, looping until a choice launches a game or exits
back to the `.RKO` kernel via `RETF`.

**`StartNewGame` (export offset 0x244) and `MainLoop` (export offset 0x3ea) turned out to be the *same
physical function* - `MainLoop` is a label mid-body, not a separate routine, since there's no `RET` between
them.** `StartNewGame` re-installs the VBlank ISR (a genuine direct module-relative call to this module's own
`SetVBInterrupt`, confirmed by exact offset match, not relocation-resolved), resets per-level state, calls
this module's own `LevelInit`/`LoadLevel`/`CreateObjectList`/`LoadLemmings`/`LoadStyle`, then falls straight
through into the frame-tick body labeled `MainLoop`: wait for the tick counter and vblank-ready flag, call
`MoveScreen`/`DrawStrips`/`GetInputButtons` every frame, check an end-of-level scroll-position counter,
handle the skill-panel icon state machine and pause/quit key flags, and on quit restore a saved ~0xf66-word
buffer (almost certainly the frontend backdrop bitmap) before looping or returning. The re-entrant labeling
makes sense as a resume point: gameplay can jump back into the tick loop after a pause/options detour without
re-running `StartNewGame`'s one-time level setup.

**`LevelInit`/`LoadLevel`/`CreateObjectList`/`LoadStyle`/`LoadLemmings` are all traced** at a first-pass level
via `batch_decompile`: `LevelInit` zeroes the per-level object list (0x800 words), collision index (0x100
bytes), and a 64-slot/9-word collision table with `0xffff` empty sentinels, plus the shared menu-backdrop
save buffer; `LoadLevel` formats the level number into ASCII (matching the `LEVELS/LEVEL###.DAT` naming
convention) and drives the LevelInit -> file-load -> LoadStyle -> backdrop-restore sequence; `CreateObjectList`
walks that 64-slot table built by `LevelInit`, following a chained sub-structure per active slot to build the
renderable per-level object list (`L2BO` placements, per `docs/lemmings_2_level_file_format.txt`); `LoadStyle`
resets the sprite/block memory-allocator counters (`SpriteAlloc`/`SpriteIndex`/`MaskIndex`/`InternIndex`,
matching the exports of the same names) before delegating the actual `STYLES/*.DAT` parse to an internal
helper. **`LoadLemmings` is the headline finding of this pass**: it builds an array of per-animation resource
descriptors whose name field is assembled byte-by-byte as `"LM"` plus two hex-nibble-to-ASCII-digit
characters - a direct, executable-side confirmation of the `LM??` hex-numbered IFF section-tag convention
`VLEMMS.DAT` uses (documented from the file-format side in `CLAUDE.md`/`docs/lemmings_2_sprite_file_format_l2ss.txt`,
now confirmed from the loader side) - almost certainly feeding `LOAD.RKO`'s GSCM-aware cached-open-by-name
subsystem to lazy-load each of the 122 lemming animations by its own `LM??` tag.

**RESOLVED (root cause found and fixed)**: the "several `CALLF 0000:0000` sites resolve to data exports"
anomaly above was a real, fixable bug in `tools/src/lib/rko.js`, not a puzzle in the game's own binding
convention. It's the exact same bug class already fixed once for `PROCESS.RKO` (5-bit -> 6-bit name-index
field), one bit width further: `L2.RKO` has 183 total names (96 exports + 87 imports), which needs a full 8
bits (0-255) to address, not the 6 bits (0-63) that sufficed for `PROCESS.RKO`'s 59 names. Under the 6-bit
mask, a real index >= 64 silently aliases down to `index mod 64` - landing on this module's own low-index
*data* exports (`ObjY`=33, `SpriteSize`=34, `MaxBlockAlloc`=35, `EditBlock`=38, `CurrentMapSize`=40,
`CollIndex`=41, `Keys`=51, `TimerTick`=57, `ObjX`=30, etc.), which is exactly what was observed. Caught this
pass while tracing `DrawStrips`/`SwapBuffers`/`AnimateObject` (screen/scroll group): their own unrelocated
`CALLF` sites aliased to `pObjList`/`ObjList`/`EditBlock`/`wCollNum`/`CurrentMapSize`/`ScanKey`/`Keys` under
the 6-bit mask, but adding 128 (0x80, an 8th index bit the old mask discarded) resolved every one of them to
real, contextually perfect imports instead: `WaitBlank`, `DrawTopStrip`/`DrawBottomStrip`/`DrawLeftStrip`/
`DrawRightStrip`, and `AnimateBlockObject`/`AnimateSpriteObject` - exactly the functions those call sites'
surrounding logic already implied. **Fixed in `tools/src/lib/rko.js`**: widened the name-index mask from
`0x3f` to `0xff` in `readNameRelocs`. A full re-scan of every one of `L2.RKO`'s 211 unrelocated `CALLF
0000:0000` sites with the fixed mask resolves **all 211** to plausible, real imports with zero remaining
"resolves to data" mismatches (verified by diffing old-vs-new resolution for every site) - the fix is
complete for this module, not just the screen/scroll/audio call sites. Regression test added:
`tools/test/rko.test.js` (`L2.RKO: name relocations resolve to real names beyond the 6-bit (64-entry)
boundary`). Full suite: 1092/1092 after the fix (all 7 other modules unaffected, since none of them has more
than 64 names). This also retroactively resolves `ColdStart`/`StartNewGame`/`LoadLevel`/`LoadStyle`/
`LoadLemmings`'s call sites from the first pass, though those functions' plate comments haven't been
individually re-annotated with the corrected target names yet (future work) - the fix is in place and the
resolutions are known, just not yet written back into Ghidra's comments for those five functions specifically.

**Second pass: the input-handling and panel/icon-hit-test exports are now traced.** All ten real code
exports in this territory (the rest of the "input" group turned out to be plain data - `Keys`/`ScanKey`/
`AsciiKey`/`TimerTick`, and the panel group is mostly data tables - `PANEL`/`PT`/`IconVals`/`DT_icon1..8`/
`DTin_txt`/`DTout_txt`/`DTmain_txt`/`DTtime_txt`/`FillTable`, not functions):

- **`SetKInterrupt`/`ReSetKInterrupt`** - install/restore this module's own INT 09h (keyboard IRQ) handler
  via AH=0x25 DOS "Set Interrupt Vector". `SetKInterrupt` points INT 09h at this module's own hotkey ISR at
  CS:0x2351; `ReSetKInterrupt` restores whatever was saved at the global "original vector" slot
  (0x4876/0x4878) and flushes the keyboard buffer. Used throughout the input layer to temporarily swap out
  the custom hotkey hook whenever code needs plain BIOS keyboard behaviour (text entry, device probing).
- **`GetString`** - the main menu's blinking-cursor, range-validated text-entry line editor (register ABI:
  SI=buffer, CX=length, BX=allowed ASCII range, ES:BP=caller redraw callback). Throttled to one edit step
  per game tick via the `TimerTick` export, blinks the cursor glyph by toggling it against `_` every 20
  ticks, and reinstalls the hotkey ISR (`SetKInterrupt`) on Enter.
- **`GetInput`** - a second, independent inline text-field editor (no blink, no redraw callback, one edit
  action per call) driven by a small per-field state record passed in SI, including its own INT 09h/arrow-
  key/Backspace/Delete handling. Genuinely a different implementation from `GetString`, not a wrapper.
- **`SetVBInterrupt`** - a trivial register-args-to-globals setter (AX/DX/CX/BX -> 0x4b5c/0x4b5e/0x4b60/
  0x4b62); this is the function `GAL.RKO`'s `InitLevelSession` imports and calls to register its
  `VBlankISR` (see `GAL.RKO`'s paragraph above) - the real INT-vector installation and CRTC page-flip logic
  live on the `GAL.RKO`/`VGA.RKO` side, not here.
- **`GetCoords`** - the per-frame mouse sampler: AX=3 INT 33h "get position and buttons", halves the
  driver's doubled coordinates for this game's 320x200 mode, and sets a producer/consumer handshake flag
  (byte 0x4b70=0xFF) that `GetInputButtons` waits on and clears. Also drives a small on-screen char-wheel
  picker UI (three parallel 128-entry XLAT tables) when the current screen mode equals 10 - very likely the
  level name/password letter-picker seen from `ColdStart`'s menu, here driven by mouse rather than keyboard.
- **`GetInputButtons`** - the once-per-`MainLoop`-iteration click-edge detector: waits for `GetCoords`'
  fresh-sample flag, diffs the new vs. previous button mask into a rising-edge word, and re-confirms the
  panel screen mode (calling the internal `SetScreenMode` helper) on a left-click low in the frame (Y > 176,
  i.e. inside the panel strip) while in screen mode 8 or 0xB.
- **`SetSensitivity`** - looks up a (mickeys-X, mickeys-Y) pair by sensitivity-level index and issues AX=0x0F
  INT 33h "Set Mickey/Pixel Ratio". A plain mouse-sensitivity setter.
- **`SetJoyValue`** (+ internal helpers `DetectJoystick`, `ConfigureJoystickA`, `ConfigureJoystickB`) - the
  joystick setup path: `DetectJoystick` temporarily swaps INT 09h back to plain BIOS, polls port 0x201 (the
  PC gameport status register) waiting for a response or Escape, and returns which device slot to use;
  `SetJoyValue`'s CX parameter then selects "disabled" (3), "none" (2), or dispatches to
  `ConfigureJoystickA`/`B`, each of which sets a button-test mask, calls an axis-calibration helper (0x2cf9,
  not traced this pass), and reads port 0x201 directly to extract that joystick's two buttons.
- **`CheckIcons`** - the skill-panel icon hit-test: given a click-just-happened edge flag and a table of
  (x,y,w,h) icon hitboxes terminated by x=-1, returns which box the last click landed in (or -1). The
  panel-side counterpart to `PROCESS.RKO`'s lemming-under-cursor hit-test (`CheckCursor`/
  `FindLemmingsUnderCursor` - see that module's paragraph above).
- **`SetScreenMode`** (internal helper, called from `GetInputButtons`) - validates a target UI screen id is
  enabled, remembers the previous mode, triggers a UI click sound (sets the `FXNumber` export to 5), resets
  the char-wheel sub-index `GetCoords` drives, and loads that screen's 13-byte descriptor record from one of
  two per-id tables into a live "current screen" buffer. This is the mode switcher `GetCoords`' screen-10
  char-wheel and `GetInputButtons`' panel-click re-confirm both feed into.

**RESOLVED**: both `CALLF` sites in `GetCoords` (0x2990 and 0x29f8) are covered by the name-index mask fix
described above. Under the old 6-bit mask both aliased to `ObjX` (data); with the fix both resolve cleanly to
`MakeCursorFan` (VGA.RKO's cursor-shape selector - see its paragraph under `VGA.RKO` above) - sensible given
`GetCoords`' own documented role driving the screen-mode-10 char-wheel picker UI, most likely switching the
mouse cursor to a distinct shape while that picker is active and restoring it afterward. The earlier claim
that 0x29f8 had "no relocation record of any kind" was itself a symptom of the same bug's blast radius (the
original ad-hoc lookup script used for that check apparently missed it too) rather than a second, genuinely
distinct phenomenon - there is no dead/unpatched code at 0x29f8, both sites are real, live, resolvable calls.

**Third pass: the screen/scroll-engine and audio-trigger groups are now traced**, along with the name-index
mask fix above (found while working this group):

- **`SwapBuffers`** - guarded by a "swap pending" flag at [0x54a2]. Branches on scroll-mode flags at [0x20]
  between a triple-buffer rotate, a `LOCK`/`UNLOCK`-wrapped (interrupt-safe) two-way exchange, and a
  dirty-flagged rotate, all operating on a screen-pointer word-pair and its mirror. Every path ends by calling
  VGA.RKO's `WaitBlank` - confirms `WaitBlank`'s own documented "page-flip housekeeping half of a vsync wait"
  role is invoked from here, right after the buffer-pointer swap it's paired with.
- **`DrawStrips`** - snapshots two small scroll/screen-state blocks, then checks 4 independent bits of the
  scroll-direction flags word at [0x20] and, per set bit, calls one of VGA.RKO's four documented
  self-modifying edge-strip redraw routines: `DrawTopStrip`/`DrawBottomStrip`/`DrawLeftStrip`/`DrawRightStrip`.
  Confirms that cluster (described under `VGA.RKO` above as instruction-byte patchers reusing one routine per
  edge) is driven from here, once per edge that scrolled into view this frame.
- **`MoveScreen`** - clears the back-buffer-dirty flag, then dispatches to one of two local helpers based on
  an input-device/mode selector, and unconditionally to one of two more local helpers based on a
  screen-width-derived threshold (0x18 vs 0x158, plausibly tied to the 24/40-tile map-width codes). All 4
  callees are genuine in-module functions, no relocation anomaly here. The per-frame scroll-position updater
  `MainLoop` calls.
- **`CheckBackCollision`** - guarded by a small counter/limit and a mode flag; calls local `GetCollision` and,
  on a specific collision-code match, performs a genuine **local** indirect call through an in-module jump
  table (not a cross-module relocation) - tests terrain-collision state near a moving object and dispatches to
  a locally-tabulated response handler.
- **`AnimateObject`** - iterates the level-object-record list (8-byte stride, shape matches
  `ObjList`/`CreateObjectList`'s records); per entry, dispatches to VGA.RKO's `AnimateSpriteObject` when the
  record's type-flag bit 0x2000 is set, `AnimateBlockObject` when clear (skipping a `0x8000` sentinel value
  entirely), and counts how many were actually animated. Confirms which object-record flag bit selects
  block-vs-sprite animation for a placed level object.
- **`PlayTune`** - if [0x5bb5]==1 ("AdLib selected"), sets AH=0x2 (plausibly ADLIB.BIN's "load-tune" service)
  and calls through a cached driver-entry pointer at [0x5d24] (very likely ADLIB.BIN's resident entry,
  installed elsewhere - install routine not traced this pass).
- **`PlayFX`** - looks up a per-FX-index word from a table at 0x4877. If its high byte is nonzero, falls
  straight through into `PlayTune`'s body - some "FX" IDs are really tune-select requests. Otherwise branches
  on a device flag [0x5d2c]: AdLib path sets **AH=0xe** (matches CLAUDE.md's documented ADLIB.BIN "trigger
  SFX" service, AH=14=0xE) and calls through the same [0x5d24] AdLib pointer - the concrete, confirmed
  SFX-trigger call site into ADLIB.BIN from game code; Sound Blaster / digitized path resolves a VOC-sample
  table entry via LOAD.RKO's `GetMemPointer`, then (unless a secondary/queued path is taken) also sets AH=0xe
  but calls through a **second, distinct** cached driver pointer at [0x5d2e] (very likely the Sound
  Blaster/SBLAST.VOC driver's own entry). **On the open "channel B" SFX-trigger question** (CLAUDE.md's
  Audio section: ADLIB.BIN's channel-B trigger at 0x0B46 is confirmed never called from within ADLIB.BIN
  itself): this function's single AH=0xe call through [0x5d24] doesn't resolve that question either way -
  most likely channel A/B selection happens inside ADLIB.BIN's own AH=0xe handler (only one external call
  site exists here), but since a `.RKO` module's cross-module call targets are only resolved at runtime bind
  time (not statically known offsets), no static evidence in `L2.RKO` can confirm or rule out a direct
  hardcoded-offset call into channel B from elsewhere. Still open.
- **`IntroPlayFX`** - the INTRODAT cutscene-FX parallel to `PlayFX`. Its AdLib branch computes a trigger value
  (AX-0x36, AH=0xe) but then does `PUSHF; POP BP` and falls straight to `RETF` - **the computed trigger is
  discarded and the AdLib driver is never actually called**. The Sound Blaster branch is fully wired up
  (identical VOC-table + `GetMemPointer` + AH=0xe-through-[0x5d2e] pattern as `PlayFX`). The intro sequence's
  sound effects are therefore only wired up for digitized (Sound Blaster) playback, not AdLib synthesis - a
  genuinely dead code path, not a tracing gap.
- **`FanFare`** - a one-line trampoline, unconditional tail-call into `PlayFX`. No own logic.
- **`CreateSmallMap`** - takes a (width-code, height-code) pair, combines them into an index into a
  size-code table at 0x291b (plausibly the small-map-icon-geometry analog of LEVELS' L2MH tile-arrangement
  code), builds a resource filename, calls LOAD.RKO's `ParseIFF` (once or twice, only reloading the second
  resource if the map-size code changed since last call) to load the small-map graphic(s), then calls
  `DrawSmallLevel` to render it - the minimap-icon loader+renderer behind the level-size preview UI.

**Fourth pass: all 5 remaining function exports plus most flagged internal helpers are now traced.**
Dumping L2.RKO's real export table via `tools/src/lib/rko.js`'s `parseRko` against the on-disk file
(rather than guessing from Ghidra's function list) settled the actual remaining scope precisely: of
L2.RKO's 96 exports, only 33 are CODE: 28 were already named from the first three passes, leaving
exactly 5 - `RestartGame`, `MLOut`, `SetUpMapTable`, `GetCollision`, `GetPureCollision`. (The other 63
are plain DATA exports - globals/tables like `Keys`/`FillTable`/`PANEL`/`DT_icon1..8`/`ObjX`/`ObjY` -
same pattern as every other module; not code, nothing to trace there beyond labeling.)

- **`RestartGame` and `MLOut` turned out to be two more re-entrant labels inside the same StartNewGame/
  MainLoop control-flow blob** (the merged-function pattern documented in the first pass) - not separate
  functions at all. Both live inside a Ghidra-bounded function at 0x463 (renamed `GameTickDispatch`,
  xref-confirmed reached from `StartNewGame` via both a `CONDITIONAL_JUMP` and an `UNCONDITIONAL_CALL` -
  the same dual-reference signature `MainLoop` already showed). `GameTickDispatch`'s own body is a real,
  previously-undocumented piece of the frame-tick puzzle: up to 3 repeated `InitALemming`/`ProcessChains`/
  `ProcessLemmings` calls gated by a mode flag (likely normal vs. fast-forward tick count), then the
  actual render pipeline (`DrawFillPixels`/`DrawLemmSprites`/`DrawBOBs`/`ResetBOBLst`/`DrawLemmings`/
  `DrawPanel`) - every one of these calls had been decompiling as spurious repeated `ColdStart()` calls
  under the pre-fix 6-bit relocation mask (same bug class documented in the "RESOLVED" note above,
  caught again here because this function wasn't touched by the third pass's audio/screen fix pass).
  Within that body: `MLOut` (label at 0x5a0, reached via `JMPF` from a menu-toggle branch) tears the
  level down and returns to the frontend menu - restores the saved ~0xf66-word backdrop buffer,
  reinstalls the VBlank handler, calls `FUN_0000_11f2`/`FUN_0000_4901`/`ColdStart`/`ColdStart` ("ML-Out" =
  leave MainLoop). `RestartGame` (label at 0x5d9, reached via a sibling `JMPF`) restores the same backdrop
  buffer, copies a cached level-select record back into the live level-state globals, calls
  `CreateObjectList`, resets level-progress flags, calls `SetLevelColours`/`ClearVRAM`/`CursorOFF`/
  `InitVGA`/`DrawTheBack` (now correctly resolved via the fixed mask), then jumps back into the middle of
  `StartNewGame`'s own setup body (0x30d) - replaying level load without re-running the one-time VBlank
  install. Both are documented via labels (not separate Ghidra function objects, matching how `MainLoop`
  itself was already handled) with the full mechanism recorded in `GameTickDispatch`'s plate comment.
- **`SetUpMapTable`** (0x1661) builds the row/column lookup table `GetCollision`/`GetPureCollision` read -
  a row-pointer array (stride derived from map width) plus two column-offset tables, all stashed at
  [0x10], run once per level/map load. Confirms the collision grid is rebuilt fresh per level, not static.
- **`GetCollision`** (0x3688) and **`GetPureCollision`** (0x36b0, not auto-created by Ghidra - built
  manually this pass right after `GetCollision`'s body) both index that same table via CX/DX coordinates.
  `GetCollision` returns a record's second word raw; `GetPureCollision` decodes a classification bitfield
  out of the first word, with a special case that redirects to a secondary sub-field when the primary
  code equals 2. Renaming `GetCollision` hit the project's naming-linter (`token_subset_duplicate` against
  `GetPureCollision`) - both names are the game's own real export names, not renaming artifacts, so the
  rename was pushed through with `strict_mode: false`.
- **Named internal helpers**: the `MoveScreen` locals turned out to be a matched 4-way scroll-step set -
  `ScrollRightStep`/`ScrollLeftStep` (horizontal, step [0x5482]) and `ScrollUpStep`/`ScrollDownStep`
  (vertical, step [0x5480]) - each clamps against a bound global and, on crossing an 8-unit boundary,
  recomputes the triple screen-pointer set and sets the flag bits `DrawStrips`' edge-redraw logic reads.
  `PlayFX`'s secondary-path helper (`CopySampleAndTriggerSB`, 0x46b1) validates a sample-size bounds check
  (0x2400-0x63ff bytes) before copying from a cached far pointer at [0x5d38] and unconditionally calling
  through [0x5d2e] - the same Sound Blaster driver pointer `PlayFX` itself calls, confirming this helper
  stages a sample copy before triggering playback rather than being an independent trigger path.
  `CreateSmallMap`'s locals: `NumberToTwoDigitAscii` (0x1141, a 2-digit repeated-subtraction ASCII
  formatter, same idiom as `LoadLevel`'s level-number formatter) and a confirmed genuine no-op at 0x1a34
  (same pattern as `VGA.RKO`'s `ReSetMode`). The joystick axis helper at 0x2cf9
  (`WaitGameportAxisRelease`) turned out to be a synchronization primitive (strobes port 0x201, then
  busy-polls it until a masked bit clears) rather than a position-reading routine - it always returns 0.
- **`CheckBackCollision`'s jump table - investigated, not fully resolved.** The table at 0x3b97 is real
  data (a `CALL word ptr CS:[BX+0x3b97]` computed dispatch), but Ghidra's linear disassembly mis-decoded
  those table bytes as garbage instructions, and consequently mis-bounded the *next* function
  (`FUN_0000_3c77`'s stated 0x3c77 entry is wrong - its real code doesn't start until ~0x3d02). Read the
  raw bytes directly: the table holds ~15 real handler addresses (0x3d29, 0x3d55-0x3d5a, 0x3d56 again,
  0x3d89, 0x3d8f, 0x3d9a-0x3d9b, 0x3dba, 0x3dc5, 0x3ddd), selected by `BX`'s upper nibble - almost
  certainly per-collision-type destructible-terrain response handlers, given where they cluster. This is
  the same disassembly-boundary-conflict bug class as `VGA.RKO`'s `DrawTopStrip`-style regions and
  `PROCESS.RKO`'s 3 unsplittable dispatch states - flagged accurately (via `CheckBackCollision`'s plate
  comment) rather than forced, since no available Ghidra tool can cleanly re-split `FUN_0000_3c77`'s body.
  Individually naming the ~15 handlers is left as future work.

**With this pass, L2.RKO's entire CODE-export surface (33 of 96 exports) is now traced and named** - the
remaining 63 exports are plain data, already visible by name in Ghidra without further work. What's left
as genuinely open: `FUN_0000_3c77`'s corrupted boundary and its ~15 jump-table handlers (above), a
handful of other still-unnamed `FUN_0000_XXXX` locals not directly referenced by the functions this pass
touched, and re-annotating `ColdStart`/`StartNewGame`/`LoadLevel`/`LoadStyle`/`LoadLemmings`'s plate
comments with the mask-fix-corrected call targets (the resolutions are known - see the "RESOLVED" note
above - just not yet individually written back into those five functions' comments).

**Found while hunting for `PROCESS.RKO`'s real skill names: L2.RKO embeds the game's own skill-name table
as plain ASCII, at Ghidra address `0000:30aa` in `L2_RKO_code.bin`** (raw-file offset `0x9a40`, inside the
private code+data blob, confirmed via `parseRko`/`read_memory` cross-check - byte-identical between the two).
It's 52 fixed-width 13-byte records (676 bytes total, `0000:30aa`-`0000:3326`): each record is normally
`" NAME"` left-aligned and space-padded to fill the 13 bytes, but names of exactly 13 characters overflow
their record by one byte (eating the next record's leading space) - resolved unambiguously by splitting on
2+-space runs and cross-referencing the merged multi-word chunks against real Lemmings 2 skill vocabulary
(e.g. `LASER BLASTEREXPLODER` is genuinely two adjacent entries, `LASER BLASTER` then `EXPLODER`, not a
single 21-character name). No code in `L2.RKO` was found to reference/read this table (`get_xrefs_to`
returned nothing) - it's either read via a not-yet-relocated call site, computed-address access invisible to
static xref analysis, or genuinely dead/leftover data; not resolved this pass. Confirmed, ordered list
(index = record number):

```
 0 WALKER          14 MAGIC CARPET    28 FENCER          42 ROCK CLIMBER
 1 JUMPER          15 CLUB BASHER     29 STOMPER         43 JET PACK
 2 RUNNER          16 THROWER         30 SKIER           44 SHIMMIER
 3 FILLER          17 DIGGER          31 STACKER         45 ROPER
 4 BALLOONER       18 CLIMBER         32 POLE VAULTER     46 TWISTER
 5 ARCHER          19 BUILDER         33 MORTAR           47 SAND POURER
 6 ATTRACTOR       20 BASHER          34 PLATFORMER       48 GLUE POURER
 7 BOMBER          21 MINER           35 DIVER            49 ICARUS WINGS
 8 SCOOPER         22 FLOATER         36 FLAME THROWER    50 HANG GLIDER
 9 HOPPER          23 LASER BLASTER   37 SUPER LEMMING    51 BLOCKER
10 SKATER          24 EXPLODER        38 SURFER
11 KAYAK           25 MAGNO BOOTER    39 PLANTER
12 SWIMMER         26 BAZOOKA         40 PARACHUTER
13 ROLLER          27 SPEARER         41 SLIDER
```

This index turns out to line up with `PROCESS.RKO`'s `LemmStateDispatchTable` state numbers at multiple
independently-verified points - see `PROCESS.RKO`'s "Sixth pass" write-up above for the full 54-state
mapping and the evidence for why these two index spaces are the same one.

**Fifth pass: `CheckBackCollision`'s jump table re-derived - corrects the earlier (fourth pass) addresses.**
The earlier note above (fourth pass) reported ~15 handler addresses starting `0x3d29`, read from memory
near `0x3cd9`. Re-deriving this from `CheckBackCollision`'s own disassembly (`CALL word ptr CS:[BX+0x3b97]`
at `0x3b91` - an unambiguous, directly-read operand) shows **the real jump table is the 16-word array at
`0x3b97` itself**, immediately after `CheckBackCollision`'s own `RETF` at `0x3b96` (the same
disassembly-boundary-conflict pattern documented throughout this project - Ghidra's linear sweep
misdecoded these words as garbage instructions and consequently mis-bounded the next function too).
`BX` for that `CALL` is `2 * word-at-[SI+2]` of a record in a 4-byte-stride array based at `0x3cd1`
(record selected by `(DX>>4)&0xfc`, `DX` = `GetCollision`'s returned classification word), and `SI` is
then reloaded from that same record's first word - very likely a per-collision-subtype parameter/context
pointer fed into whichever handler runs, which reconciles the earlier note's `0x3d29`-family address list:
those values sit ~8 bytes into this same `0x3cd1`-based record array (not the actual jump table), so
they're far more likely per-subtype parameter/pointer fields *consumed by* the real handlers than
additional handler entry points themselves - though the record array's exact boundaries and what its
first-word "pointer" values point to were not fully pinned down this pass (record slot 0, at `0x3cd1`
itself, contains code-looking bytes rather than data, suggesting either the array isn't validly indexed
at its low end in practice, or the base/stride computation needs a further look - flagged, not forced).

Reading the 16 words at `0x3b97` directly gives only **5 distinct real code paths** plus a shared 1-byte
`RET` no-op covering 10 of the 16 slots (labeled `CheckBackCollisionHandler_NoOp` at `0x3bcc`) and one
slot (index 15, raw value `0x04a1`) that doesn't decode to a plausible instruction at that address and is
presumably unreachable/dead. The 5 real handlers, all confirmed via hand-disassembly (`read_memory` +
manual x86 decode, since Ghidra had already committed conflicting instruction definitions over parts of
this range and `disassemble_bytes` refused to redefine them) and labeled in Ghidra:
- **`CheckBackCollisionHandler_Dec1`** (`0x3bcd`) / **`CheckBackCollisionHandler_Inc1`** (`0x3bf6`) - a
  matched DEC/INC pair: walk a linked list via `[SI+8]`/`[BX]`, adjust one counter by ±1, cycle a
  per-record phase field mod 8 via `[SI+6]` (DEC for the former, INC for the latter), OR a `0x400` flag
  into `[SI+4]`, looped `[SI]-3` times.
- **`CheckBackCollisionHandler_Dec2`** (`0x3c1f`) / **`CheckBackCollisionHandler_Inc2`** (`0x3c4b`) - the
  same shape again, but touching *two* counters (`[BX]` and `[BX+8]`) and looping `[SI]-4` times - a
  "dual-counter" variant of the Dec1/Inc1 pair.
- **`CheckBackCollisionHandler_ChainRelease`** (`0x3bb5`) - tests shared global `[0x4]`'s odd bit (the
  same address `PROCESS.RKO`'s `TryApplySkillAtCursor` reads for its "selected skill index"); if set,
  writes literal `0x2f` to `[0x2839]`, loads `BX=[SI+6]`, and makes a genuine cross-module far call to
  `PROCESS.RKO`'s exported **`ChainRelease`** - relocation-CONFIRMED (`codeNameRelocs` targetOffset
  15303/15305), directly tying `L2.RKO`'s back-collision handling to the rope/chain physics system
  documented under `PROCESS.RKO`'s fifth pass above.

`CheckBackCollision`'s plate comment has been rewritten in Ghidra with the corrected table location and
this full breakdown, explicitly reconciling it against the earlier pass's now-superseded address list
rather than silently overwriting it.

**Sixth pass: the shared-chunk gap closed, and all 63 data exports labeled.** The previous pass's "not
straightforwardly actionable" note is resolved: `L2.RKO`'s 63 data exports all have `moduleRelative=false`
in `parseRko`'s `exportDescriptors`, meaning they live in the **shared chunk** (`r.sharedChunk`, 24398
bytes) rather than the private code+data blob already imported as `L2_RKO_code.bin`. Extracted the shared
chunk to a standalone file via a small node script using `parseRko`, and imported it into Ghidra as a new
program, **`L2_RKO_shared.bin`** (`x86:LE:16:Real Mode`, base `0000:0000`) - confirmed byte-identical to
`parseRko`'s output via `read_memory` spot-checks at several export offsets. This is a general-purpose
infrastructure fix, not L2.RKO-specific: the same technique was also applied to `VGA.RKO`'s 14 data exports
(`wBlockAlloc`/`wMaxUniqueBlock`/`BlockDataSeg`/`BackBlockList`/`CURSOR`/`ScreenYTable`/`SpriteShapeSeg`/
`Lemmings`/`BIOS`/`MAP`/`SCREEN`/`DRAW`/`fFade`/`LevelPalette`), imported as **`VGA_RKO_shared.bin`** - any
other module's shared-chunk data exports can now be closed the same way if needed.

All 63 of `L2.RKO`'s data exports got a label at their `parseRko`-derived offset in `L2_RKO_shared.bin`
(all 63 succeeded; Ghidra's naming-linter flagged every one as non-snake_case, which is expected and
correct - these are the game's own real export names, not renaming artifacts, same precedent as prior
passes). Almost the entire shared chunk is zero-initialized on disk (genuine runtime-populated state, not
baked constants) with one notable exception: **`IconVals`** (`0x4c36`) is baked as the literal identity
sequence `[0,1,2,3,4,5,6,7,...]` - the default "panel icon slot N shows global skill N" mapping, directly
corroborating `PROCESS.RKO`'s `TryApplySkillAtCursor`/`IconsType` translation layer documented in the
Eighth pass above. Immediately following it, `PT`/`PANEL`/`DTmain_txt`/`DTin_txt`/`DTout_txt`/`DTtime_txt`/
`DT_icon1`..`8` form a contiguous run of matched-format records (mode byte, a little-endian screen-X-position
word, then a null-terminated ASCII placeholder string like `"0123456789012"` or `"0:00"`) - very likely the
actual text buffers `VGA.RKO`'s `DTGetVal`/`DrawIconText`/`DrawDebug` (already documented as a "shipped
developer-instrumentation HUD that prints raw engine values") read from and render, closing a loop between
two independently-documented mechanics in different modules. Grouped plate/disassembly comments were added
for 6 more logical clusters by cross-referencing already-documented behavior from other passes: the object-
placement/editor scratch cluster (`ObjX`/`ObjY`/`ObjRepX`/`ObjRepY`/`ObjBuff`/`EditBlock`/`pCurrentObject`/
`pSmallBlocks`), the collision-grid/object-list pointer cluster (`ObjList`/`CollIndex`/`wCollNum`/
`pObjList`/`pCollIndex` - `SetUpMapTable`/`GetCollision`/`GetPureCollision`'s backing storage), the style/
sprite memory-allocator counters (`BlockIndex`/`SpriteAlloc`/`SpriteIndex`/`MaskIndex`/`InternIndex`/
`MaxBlockAlloc`/`SpriteSize` - exactly what `LoadStyle`'s own plate comment already named), the level-session
state block (`ActualLevelName`/`CurrentMapSize`/`CurrentStyle`/`Edited`/`LevelNum`/`LevelName`/`LevelAscii`/
`MinsNum`/`LevelTime`/`FXNumber`/`LemmsToLose`/`QSFlag`), the scroll/screen snapshot pair `DrawStrips`
already described in prose (`SCROLLflags`/`SCROLLflags1`/`SCREEN1`/`MAP1`), and `GALData` (immediately
preceded by an un-exported `"levels\level000.dat"` ASCII filename buffer, very likely `LoadLevel`'s own
filename scratch space rather than part of `GALData` itself). Cross-program xrefs from `L2_RKO_code.bin`
into this new shared-chunk program don't resolve automatically in Ghidra (real-mode segmented addressing -
the code's displacement literals aren't the same numbers as this chunk's flat offsets), so exact
code-to-global correlation for the remaining ~10 ungrouped singletons (`Keys`/`ScanKey`/`AsciiKey`/
`TimerTick`/`INPUT`/`pTopStack`/`MEM`/`SwapFlag`/`ChainBase`/`MonoFlag`) rests on name/prior-context
inference rather than a proven xref - flagged, not overclaimed. Both new programs saved.

### Phase 3 - cross-module synthesis

Every individual module is now mapped well enough to assemble the real end-to-end control flow this phase
was scoped to produce. This is a synthesis of what Phases 1-2 already established, not new Ghidra work -
every claim below cites the pass/module where it was actually confirmed (relocation-verified where noted);
where two modules' documented behavior are connected here for the first time without an individually-traced
call site proving the link, that's flagged explicitly as inferred rather than confirmed.

**Boot.** `L2.EXE` runs first as a bare module-loading kernel (Phase 1). `BOOT.RKB` drives its debug console
to `bind` all 8 `.RKO` modules by name, in order (`TEXT`/`AUTORUN`/`LOAD`/`BOBS256`/`VGA`/`GAL`/`PROCESS`/
`L2`), each going through `BindModule`'s full pipeline (open file, read header/name table/shared chunk,
apply relocations, register exports) with unresolved imports chaining onto a pending-fixup list that gets
patched retroactively as later modules bind - confirmed necessary and sufficient by `TEXT.RKO` importing
`BOBFontDraw` from a module (`BOBS256.RKO`) that binds after it. Once all 8 are bound, `BOOT.RKB` issues
`call coldstart`, jumping into `L2.RKO`'s exported `ColdStart` - the real game entry point, not `L2.EXE`.

**Frontend.** `ColdStart` sets up BIOS text mode, autodetects the CRTC port pair, switches to VGA mode 0x13,
then runs a `GetString`-driven input loop switched over literal codes - this loop **is** the main menu,
looping until a choice dispatches `StartNewGame` or an options/exit screen. `FRONTEND/SCREENS/*.DAT` bitmaps
and `FRONTEND/GFXIFFS/*.IFF` sprites are the assets this menu renders (file-format side only - no traced
call site yet ties a specific menu screen's file name to a specific `ColdStart` branch).

**Level start.** `StartNewGame` and the exported `MainLoop` are one physical function (no `RET` between
them - `MainLoop` is a re-entrant label mid-body, letting gameplay resume the tick loop after a pause/options
detour without re-running one-time setup). The one-time part re-installs the VBlank ISR and calls `L2.RKO`'s
own `LevelInit` (zeroes the per-level object list/collision index/64-slot collision table), `LoadLevel`
(formats the level number into `LEVELS/LEVEL###.DAT`, drives file-load → `LoadStyle` → backdrop-restore),
`CreateObjectList` (walks the 64-slot table into a renderable per-level object list matching `L2BO`
placements), `LoadLemmings` (builds each animation's `LM??`-tag resource name byte-by-byte, confirming
`VLEMMS.DAT`'s section-tag convention from the executable side), and `LoadStyle` (resets the sprite/block
allocator counters before parsing `STYLES/*.DAT`). **RESOLVED**: `StartNewGame` does NOT call `GAL.RKO`'s
`InitLevelSession` directly - `L2.RKO`'s full import list (86 entries, checked exhaustively via `parseRko`)
contains no `InitLevelSession` at all, so the call is structurally impossible from this module. Instead,
`InitLevelSession` is called unconditionally from inside `GAL.RKO`'s own exported `gal` entry point (near
its top, before `ResetSharedState`/`LoadIndexedResourceFile`/`ProcessBobArray`/cleanup) - confirmed via
`get_function_xrefs`, its only caller anywhere. `L2.RKO` does import and call `gal` itself, from 13 distinct
relocation-confirmed call sites scattered across several small helper functions (not from `StartNewGame`'s
one-time setup range, nor from one single loop body) - i.e. session init is a side effect of whichever code
path invokes `gal`, not a direct `StartNewGame` call. Since `InitLevelSession` runs unconditionally on every
`gal()` invocation rather than being gated behind a first-call/session flag, its name may overstate how
"once-per-level" it really is - it reads more like "reset per-invocation script-processing state" than a
true one-time bootstrap. The 13 scattered call sites are consistent with `.GAL` scripts being triggered
contextually from many small distinct game moments rather than polled every tick from the core loop.

**The per-frame loop**, `MainLoop`'s body: wait for the tick counter and vblank-ready flag; call `L2.RKO`'s
`GetInputButtons` (reads `GetCoords`' mouse sample, diffs button state into a click-edge, re-confirms panel
screen mode on a click in the panel strip) and `MoveScreen`/`DrawStrips` (scroll engine - `MoveScreen`
updates scroll position, `DrawStrips` calls `VGA.RKO`'s `DrawTopStrip`/`DrawBottomStrip`/`DrawLeftStrip`/
`DrawRightStrip` self-modifying-code edge patchers per edge that scrolled into view); then falls into
`GameTickDispatch` (the function `RestartGame`/`MLOut` also live inside, found via the skill-name-matching
pass) which runs up to 3 repeated `InitALemming`/`ProcessChains`/`ProcessLemmings` calls (`PROCESS.RKO` -
spawn scheduling, rope/pendulum physics, and the master per-lemming-state dispatch, gated by what's very
likely a normal-vs-fast-forward tick-count flag) followed by the render pipeline: `DrawFillPixels`/
`DrawLemmSprites`/`DrawBOBs`/`ResetBOBLst`/`DrawLemmings`/`DrawPanel`.

**Skill application**, confirmed with direct proof this session: clicking a lemming runs `PROCESS.RKO`'s
`CheckCursor` → `FindLemmingsUnderCursor` → `TryApplySkillAtCursor`, which reads the selected-skill index,
looks it up in `IconsType` (confirmed on-disk as the literal identity array `[0,1,2,...]` - the default
panel-slot-to-global-skill-ID mapping), tests it against a per-state applicability bitmask, and on a match
calls `TransitionLemmState`. `TransitionLemmState`'s own 54-entry jump table was disassembled almost
end-to-end this session: every entry independently sets the lemming's state field to its own index (`MOV
[SI+0x10], N`), often behind a semantically-gated precondition - this is the literal mechanism by which
"select Builder, click a lemming" becomes "that lemming's state becomes 19." Terrain-editing skills
(`Builder`/`Planter`/`Scooper`/`Digger`/`Exploder`/`Stomper`/`Flame Thrower`, verified via relocation, not
guesswork) call `VGA.RKO`'s `PutBOBInBack`/`TakeBOBFromBack`, which burn or erase a sprite's silhouette into
the terrain by running the same nibble-command run/skip decoder `tools/src/lib/l2ss.js` implements for
on-disk sprites - the game reuses one RLE codec for both static art and live terrain edits. Every lemming's
per-tick collision check queries **two parallel systems**: the destructible-terrain `PMASK` bitmap (shared
between `PROCESS.RKO`'s physics and `VGA.RKO`'s renderer - confirmed one underlying structure, not two
copies) and, via `PROCESS.RKO`'s `CheckLevelCollisionAlongDeltaTable`/`GetCollision`/`GetPureCollision`, a
relocation-confirmed cross-module query into `L2.RKO`'s own authored-level collision grid (`SetUpMapTable`,
rebuilt once per level load).

**Render**, per tick: `DrawLemmSprites` (`PROCESS.RKO`) dispatches each active lemming's animation-frame
field to `VGA.RKO`'s `AddBOB` (which optionally auto-advances the animation frame as a side effect of
queueing - mechanically why a walk cycle just animates by being drawn) or, for specific states, `DrawPointList`
(chain-code line tracer) or `DrawExpPoints` (explosion/debris scatter). **RESOLVED**: the rope-physics render
link is `AddBOB`, not `DrawPointList` - `DrawPointList` turned out to expect a byte-oriented chain-code
stream (start position + signed step/direction bytes), structurally incompatible with `ProcessChains`'
word-per-field segment output. The real consumer is `L2.RKO`'s own `DrawChainSegments` (renamed from
`FUN_0000_3e0d`, called unconditionally once per tick from `GameTickDispatch` right after the `ProcessChains`
×3 block): it walks `L2.RKO`'s own small `ChainBase` render-descriptor array (0x2cd1 - distinct from
`PROCESS.RKO`'s internal chain-slot records, which live in `PROCESS.RKO`'s own data segment) and, per active
chain, per segment, calls `AddBOB(X, Y, frame, flags)`. This also resolves `ChainInit`'s "anchor pointer"
argument: its caller passes a pointer into this same `ChainBase` array, so `ProcessChains`' per-tick physics
writes land directly where `DrawChainSegments` reads them back out - zero copying between modules.
`DrawBOBs` then flushes the whole per-frame queue through `DrawSpriteShape`, the real per-pixel renderer with
its 4-way orientation-remapping table (one sprite sheet serving both walk directions). `DrawPanel`/
`DrawSelected`/`DrawText`/`DTGetVal`/`DrawIconText`/`DrawMapSize` (`VGA.RKO`) redraw the skill-icon panel and
its HUD text, reading the debug-text record buffers (`PANEL`/`DTmain_txt`/`DT_icon1..8`/etc.) confirmed this
session in `L2.RKO`'s newly-imported shared chunk. **RESOLVED**: `TEXT.RKO`'s `PrintText` is called from
exactly one place in the entire traced codebase (confirmed by checking every module's import list for it -
only `VGA.RKO` imports it at all), and it's inside `DrawText`'s own dispatch machinery, not from `MainLoop`
directly. `DrawText` calls a newly-named `DrawTextDispatchChangedFields` (was `FUN_0000_3e99`), which walks
a 12-bit "which panel field changed" mask and indirect-calls through a 12-entry function-pointer table -
slots 0-7 route to `DrawPanelField_ViaDTGetValIconText` (VGA.RKO's own simpler numeric-readout path), slots
8-11 route to a newly-created 9-byte wrapper, `DrawPanelField_ViaTextRkoPrintText`, whose sole job is
calling `TEXT.RKO`'s `PrintText` (relocation-confirmed target; the decompiler wrongly shows it calling
`AnimateBlockObject` - the classic `0000:0000`-placeholder misattribution, since that function happens to
sit at `VGA_RKO_code.bin`'s own address 0). This lines up exactly with the 12-entry debug-text cluster found
in `L2.RKO`'s shared chunk this session: `DTmain_txt`/`DTin_txt`/`DTout_txt`/`DTtime_txt` (4 free-form text
fields - level name, timer, in/out counts) plausibly the `PrintText`-routed slots 8-11, and `DT_icon1..8` (8
icon-driven fields) the `DTGetVal`/`DrawIconText`-routed slots 0-7 - i.e. `TEXT.RKO` handles the panel's
proportional free-form text, `VGA.RKO`'s own primitives handle the fixed-icon numeric overlays. All three
functions renamed and commented in Ghidra (`program: VGA_RKO_code.bin`). The frame
ends with `L2.RKO`'s `SwapBuffers` calling `VGA.RKO`'s `WaitBlank` - real double-buffer pointer swaps, backed
by `GAL.RKO`'s independently-confirmed hardware page flip (`VBlankISR` → `FlipDisplayStartAddress`,
reprogramming the VGA CRTC's Start Address registers directly - a true zero-copy flip, not a blit).

**Audio triggers** fire from gameplay events into the two driver binaries via `L2.RKO`'s `PlayFX`/`PlayTune`/
`IntroPlayFX`/`FanFare`, all funneling through the same `AH=0xe` "trigger SFX" service number for both
`ADLIB.BIN` (confirmed) and a second, distinct cached pointer for the Sound Blaster/`SBLAST.VOC` path
(confirmed) - e.g. `L2.RKO`'s `SetScreenMode` sets `FXNumber=5` on a panel-mode switch, a confirmed concrete
trigger point. **RESOLVED, with a genuine correction along the way**: checking every module's import list
found `PlayFX`/`FanFare` have no importers anywhere (dead at the module-boundary level, or reached only via
non-statically-resolvable paths like `.GAL` scripts) - but `PROCESS.RKO` directly imports `PlayTune`, and its
one call site is inside `InitALemming` (the release-valve scheduler), firing once per level the moment the
last entrance hatch's release valve finishes configuring, passing a per-level tune index read from a table
at `CS:[level*2+0x171]` - a real, concrete "play the level-start music cue" trigger. Tracing this caught and
fixed a real misattribution in `InitALemming`'s own plate comment: the call had been read as a redundant
`InitProcess()` re-call (the classic `0000:0000`-unpatched-operand artifact, since `InitProcess` happens to
sit at this program's own address 0) - relocation-confirmed via `parseRko` to actually be `PlayTune`, not
`InitProcess`. **Per-lemming-event triggers are now resolved too, and turn out NOT to call `PlayFX` by name at all**:
`PlayFX`/`FanFare` genuinely have zero real callers anywhere at the module-boundary/name-relocation level -
that finding was correct, but it was incomplete, because the real trigger mechanism doesn't go through
`PlayFX` by name in the first place. `L2.RKO`'s `FXNumber` export (`0x2839`) is a single-slot "pending FX
mailbox": event code writes directly into it rather than calling `PlayFX` - `SetScreenMode` (`FXNumber=5`,
UI click), the previously-documented `CheckBackCollisionHandler_ChainRelease` (`FXNumber=0x2f`=47, confirmed
via raw disassembly - `MOV word [0x2839], 0x2f` immediately before the rope-release call, a rope-snap sound),
and a newly-found third producer, `ScanBlockRecordsAndQueueFX` (renamed from `FUN_0000_3e4e`) - it walks a
64-entry per-block record array (the same one `CheckBackCollision`'s handlers read), and for any record whose
`[+0x1c]` field has caught up to its `[+0x12]` target, writes that record's own `[+0x14]` field into
`FXNumber` - i.e. a per-object *configurable* sound effect, not a hardcoded constant. The consumer side is a
short, unnamed-in-Ghidra routine right after `GameTickDispatch` (hand-labeled `ProcessPendingFX` at `0x641` -
`create_function` fails there, same disassembly-boundary class as elsewhere in this project), called once per
tick: it calls `GetCoords`, then reads `FXNumber` and, if it isn't the `0xFFFF` "nothing pending" sentinel,
`CALLF`s `PlayFX` **directly by raw address** (`0x47e3`, no relocation needed - same module) before resetting
`FXNumber` back to `0xFFFF`. This direct-address call is exactly why name-based `get_function_xrefs` search
missed it: the call site was never wrapped in a proper Ghidra function object, so Ghidra never recorded it as
a tracked xref to `PlayFX` even though the raw bytes are an unambiguous `CALLF 0x47e3`. Net picture: this is
a genuine event-queue pattern (write-a-mailbox-slot, poll-once-per-tick), not direct function calls - which
also means there's no reason to expect more `PlayFX` "callers" to exist; the pattern is now understood, not
just the two producers found this pass, and any future producer would look the same (a direct write to
`FXNumber`).

**A follow-up pass built out the numeric `FXNumber`-value-to-event mapping directly from `PROCESS.RKO`'s own
relocation table**: `PROCESS.RKO` imports `FXNumber` itself (34 relocation-confirmed reference sites), which
turned out to be a much bigger source of concrete producers than the mailbox-mechanism pass alone found.
Every `*(undefined2 *)0x0 = N` write the decompiler shows at one of those 34 sites is - after correctly
applying the relocation, which the decompiler doesn't do - actually `FXNumber = N`, the exact same
`0000:0000`-misattribution pattern documented throughout this project, just manifesting on a data write
instead of a call target. Cross-referencing each site's containing function against the Sixth-pass skill
table pins 8 concrete values (up from the prior pass's 2): `5` = UI panel click (known); `47` (`0x2f`) = rope
release, now CONFIRMED from **two independent code paths** - `L2.RKO`'s `CheckBackCollisionHandler_ChainRelease`
and, newly found, `PROCESS.RKO`'s own `ChainRelease` export writes the identical value unconditionally at
entry; `8` = a hatch/valve first-tick cue (`InitALemming`); `12` (`0xc`) = a startup-countdown tick, candidate
"get ready" chime (`InitALemming`, at count 15 of its 20-tick delay); `9` = a shared "boom" cue written by
**both** `LemmState07TimedExit`'s newly-named detonation tail `LemmState07BomberDetonateTail` (BOMBER) and
`LemmState24ExploderTerrainRemoveGiveUp` (EXPLODER) - the two non-lethal-stun-vs-real-self-destruct variants
of the same explosion concept sharing one sound, a clean thematic confirmation; `16` (`0x10`) = a shared
"running low"/resource-exhaustion warning written identically by `LemmState19BuilderTerrainAddStep`
(BUILDER) and `LemmState31MultiPhaseTimer` (STACKER) under the matching "repeat counter below 4" condition -
this CORRECTS an earlier pass's guess that this was an internal "signal/mode" flag rather than audio; `3` =
`LemmState04EnterAngleMove` (BALLOONER), candidate launch/inflate sound; and `13` (`0xd`) = `TryApplySkillAtCursor`'s
own fallback click, written only if the skill's target state didn't already set its own `FXNumber` as a side
effect of `TransitionLemmState` - a genuinely elegant explanation for why so many individual state handlers
write `FXNumber` directly: they're per-state overrides of this one generic "skill applied" click. Also
caught and fixed a second, independent instance of the same misattribution bug one level removed:
`CheckLevelCollisionAlongDeltaTable`'s plate comment previously described its address-0 write as "sets
error flag [0]=6" - it's actually `FXNumber = 6` (relocation-confirmed), a real "can't move that way"/bump
sound played when the collision-probe delta table is exhausted without a hit, not a silent internal flag.
A follow-up attribution pass over the same 34 sites (via `parseRko`-derived offsets read directly against
`PROCESS.RKO`'s raw code blob rather than one-by-one Ghidra queries) independently reconfirmed all of the
above and found one genuinely new value: `ChainRelease` writes a **second**, distinct `FXNumber` value (`28`
/ `0x1c`) at a separate site from its already-known `47` (rope-release) write - two different sound cues from
the same function, exact distinguishing condition (successful vs. aborted release? a different limb of the
chain-detach logic?) not traced. The remaining ~25 of the 34 `FXNumber` reference sites fall either inside
functions already flagged elsewhere
in this project as having Ghidra-corrupted, disassembly-boundary-conflict function bodies (states 22/34, and
the previously-flagged `FUN_0000_03ef`) - unreliable to attribute without the same manual-boundary work those
functions already got - or inside gaps with no function object at all yet; not chased further this pass.

**A follow-up pass confirmed the `L2OB`-sound-ID connection flagged above, byte-exact.** `ScanBlockRecordsAndQueueFX`'s
per-record `FXNumber` producer (a "per-object-configurable" sound tied to an animation-cycle counter) traces
back through `L2.RKO`'s own `CreateObjectList` (`0x16a7`) -> `FUN_0000_172d` -> `FUN_0000_1808`/`FUN_0000_183e`,
the per-level-object-placement builder. `FUN_0000_172d` copies 16 bytes verbatim from each object's `L2OB`
header, starting 4 bytes in (skipping the 2-byte subentry-count and 2-byte type fields at `L2OB` offset
`0x00-0x03`), into a runtime record starting at record-relative byte 6. Doing the arithmetic:
`STYLES/*.DAT`'s `L2OB` format (`docs/lemmings_2_style_file_format_l2gfx.txt`) documents header offset
`0x12-0x13` as **"sound effect ID (little endian)"** - under the copy's `record_offset = 6 + (l2ob_offset - 4)`
mapping, that lands at record offset `6 + (0x12-4) = 0x14` **exactly**, the precise field
`ScanBlockRecordsAndQueueFX` writes into `FXNumber`. The companion field it reads as the counter's target
(record `+0x12`) maps by the same arithmetic to `L2OB` offset `0x10-0x11`, inside the documented
"`0x04-0x11`: object type specific data" range - almost certainly a per-object-type animation-cycle-length
parameter. Net mechanism, now fully confirmed rather than guessed: *every N ticks (N baked into the level
object's own `L2OB` type-specific data), play the sound effect whose ID is baked into that same `L2OB`
entry* - a genuine, previously-undocumented connection between an on-disk style-file field this project had
already fully reverse-engineered from the file-format side, and its exact runtime consumer in the
executable. Documented in `ScanBlockRecordsAndQueueFX`'s Ghidra plate comment; `FUN_0000_172d`/`1808`/`183e`
were left unrenamed this pass (good candidates for a future one) but are now understood as the per-object
`L2OB` builder pipeline. Secondary stretch goal (correlating `PlayFX`'s `0x4877` lookup table's actual byte
values for the 8 pinned `FXNumber` values against `ADLIB.BIN`'s own SFX table to name literal sounds) was
attempted lightly - the table's raw entries were read directly (`5`→`49`, `3`→`3`, `8`→`10`, `9`→`11`,
`12`→`18`, `13`→`21`, `16`→`33`, `47`→`23`, all with the "AdLib parameter vs. tune-select" high byte clear,
confirming none of these route through the tune-select branch) but correlating those indices against
`ADLIB.BIN`'s own SFX record table to name real sounds (footstep, splat, etc.) wasn't attempted - genuinely
out of scope for one pass, flagged as the next concrete step if this thread is picked up again.

The `ADLIB.BIN` "channel B" question remains
genuinely open even after this synthesis: cross-module call targets are resolved at runtime bind time, not
fixed static offsets, so no amount of static analysis of the calling module can rule out a hardcoded-offset
call into channel B from somewhere not yet examined - this is the one open thread Phase 3 cannot close by
itself, only narrow (see the Audio section of `CLAUDE.md`). One more specific angle was checked and came up
empty, narrowing rather than resolving: does `PlayFX`'s AdLib call site (`AH=0xe` through the cached driver
pointer `[0x5d24]`) pass anything that could plausibly select a channel on `ADLIB.BIN`'s side? The decompiled
call shows only a `PUSHF`-derived flags word as an implicit far-call artifact, no explicit channel-selector
argument. On the `ADLIB.BIN` side, channel A's trigger (`FUN_0000_0a7c`) has **zero static cross-references**
of any kind (same "reachable only via jump-table data, invisible to xref search" pattern seen everywhere in
this project) - consistent with the AH=0xe jump-table slot being a single fixed target, not a
register-gated branch between channel A and B. This doesn't prove channel B is unreachable, but it does rule
out the one concrete mechanism ("maybe `PlayFX` silently discriminates by channel") that could have resolved
the mystery from the calling side.

**Cutscenes**, a mostly-separate track: `FRONTEND/SCRIPTS/*.GAL` files are very likely interpreted by
`GAL.RKO`'s `ExecuteGalOpcode`, confirmed this session as a genuine register-machine bytecode VM (16 primary
opcode buckets, most decoded, including a kernel-FFI "call by name" opcode relocation-confirmed straight
into `L2.EXE`'s own `CheckPublic`, and an opcode that installs a custom keyboard ISR via real `INT 21h`
calls) driven once per active script per tick from `ProcessBobArrayEntries`' delayed-load state machine -
independent of, and running alongside, the main gameplay `MainLoop` rather than a sub-step of it.

**What Phase 3 leaves open**, i.e. what would need direct tracing (not just synthesis) to close: which
literal sound (footstep, splat, etc.) each of the 8 pinned `FXNumber` values actually plays wasn't
cross-correlated against `ADLIB.BIN`'s own SFX table (the lookup indices themselves were read directly from
`PlayFX`'s `0x4877` table, just not matched to named sounds), and ~25 of the 34 `FXNumber` reference sites in
`PROCESS.RKO` fall inside functions with Ghidra-corrupted disassembly boundaries or unnamed gaps, not yet
individually attributed; the ADLIB channel-B mystery; and `PROCESS.RKO`'s ~80 low-caller leaf helpers. (The
`StartNewGame`↔`InitLevelSession` relationship, `TEXT.RKO`'s call site, the rope-physics-to-render link, the
level-start music trigger, the per-event audio-trigger mechanism, and the `L2OB`-sound-ID connection for
`ScanBlockRecordsAndQueueFX`'s per-object FX values were all resolved above.)
`GAL.RKO`'s opcode table turned out to nest five levels deep, and how the interpreter actually advances
through all of it is now settled: `ExecuteGalOpcode`'s only caller, `ProcessBobArrayEntries`, unconditionally
advances the script cursor (`[BP+1]`) by exactly 3 bytes after every single call, regardless of nesting depth
or which handler ran - **every `.GAL` instruction is a fixed 3 bytes wide, enforced entirely by the caller,
not tracked by any individual opcode handler** (which is also why the jump/call opcodes target `[BP+1]`
directly rather than relying on a handler-local cursor). The third-level table at `CS:0xACF` (7 handlers - a
bitwise/unary ALU sextet) and the fourth-level table it leads to at `CS:0xC19` (13 real of 16 slots - a
pooled-record lifecycle, indexed load/store, template-copy) are fully decoded, and **the fifth-level table
at `CS:0xDBF` is now fully decoded too** (7 handlers, all variants of already-known families rather than new
VM structure - except one genuine standout: a relocation-confirmed loader-callback table where slot 1 is
patched to `LOAD.RKO`'s `ParseIFF`, and a direct relocation-confirmed call into `BOBS256.RKO`'s `BOBDraw`).
One of the fifth table's handlers dispatches into a **sixth** table at `CS:0xF01`, but only one of its 16
slots is actually reachable from this call path (a simple two-flag reset) - the other 15 slots' reachability
from elsewhere is unresolved but deliberately not chased, since this pass's handlers stopped revealing new
dispatch *structure* (every one was a variant of an already-mapped family). None of this blocks calling the
overall architecture understood - these are refinements within an already-coherent picture, not open
structural questions.

## Scope note

This is explicitly scaled to stop usefully after any phase: Phase 0 alone yields a confirmed container
format and module boundaries; Phase 1 alone fully explains the boot process and kernel API; each module
in Phase 2 is independently useful once done. **Current state: Phase 0 is complete** - the `.RKO` container
format is fully confirmed and independently validated (exact byte-size prediction on all 8 real files, zero
discrepancy). Phase 1 is well underway: `BindModule` is fully traced end to end, and its entire call graph
is named in Ghidra. `L2.EXE` is imported into the shared Ghidra project as `L2.EXE.0` with **22 functions**
created and named (`entry`; the 15 kernel publics `AllocMem`/`GetMemPointer`/`FreeMem`/`GetFreeMem`/
`MemError`/`DOSError`/`PrintF`/`PrintZ`/`CallPublic`/`CheckPublic`/`RedirectCharOutput`/
`RedirectCharInput`/`AddCmndTable`/`KernelError`/`BindModule`; and `BindModule`'s 6 direct helpers plus 5
deeper ones - `BindModule_OpenFile`, `BindModule_AllocModuleRecord`, `BindModule_ReadHeaderAndAllocMem`,
`BindModule_ReadNameTable`, `BindModule_RegisterExports`, `BindModule_ReadSharedChunk`,
`BindModule_ReadPrivateCodeAndFixup`, `BindModule_CloseFile`, `BindModule_ResolveImportChains`,
`ApplyNameRelocations`, `ApplySimpleRelocations`, `SeekNameSlot`, `SeekNameSlot_Walk`, `InternNameGetId`,
`CheckNameAlreadyRegistered`, `ResolvePublicAddress`, `AddPendingFixup`). **Phase 2: 4 of 8 modules fully
done**: `TEXT.RKO` (`PrintText` + `MeasureWordWidth`), `AUTORUN.RKO` (all 3 exports - `AutoRun`, `AutoClose`,
`ErrorHandler` - plus 4 internal helpers), `LOAD.RKO` (all 9 exports plus 6 internal helpers - a complete,
well-engineered file-cache subsystem, cross-validating both `tools/src/lib/gscm.js` and
`tools/src/lib/iff.js` against real game code), and `BOBS256.RKO` (all 18 exports plus 13 internal helpers -
object-pool lifecycle across 4 pool types, the core VGA planar blitter with real Graphics Controller
register programming confirming genuine 256-color planar/Mode-X addressing, a pluggable-callback drawing
system, a self-contained text renderer, and a clipped Bresenham line drawer) are all complete. `VGA.RKO`
(70 exports, by far the largest module) is **function-export-complete: all 56 of its function exports are
named and understood** - the real Mode-X video-unchaining sequence (`SetMode`/`GALSetMode`), `DrawChar`/
`DrawMChar` (the functions `TEXT.RKO`'s `PrintText` imports), the terrain-tile rendering system
(`DrawBlock`, `AnimateBlockObject`/`Dn`, `DrawPlaneMask`), the sprite draw-queue pipeline (`ResetBOBLst`/
`AddBOB`/`DrawBOBs`, `DrawLemmings`, `AnimateSpriteObject`/`Dn`), the per-pixel sprite renderer
(`DrawSpriteShape`, a 4-way orientation table system for sprite mirroring), the palette system
(`SetLevelColours`, including a real NTSC-luminance grayscale path), the complete cursor subsystem
(`DrawCursor`/`CursorON`/`CursorOFF`/`MakeCursorFan`/`Box`/`Cross`, plus a shipped debug HUD `DrawDebug`),
the destructible/buildable-terrain back-buffer system (`DrawBackBlock`, `DrawABackBlock`, `PutPixelInBack`,
`PutBOBInBack`/`TakeBOBFromBack` and their internal `BurnSpriteIntoBack`/`DigSpriteFromBack` helpers -
confirmed to reuse the on-disk L2SS sprite RLE codec verbatim at runtime - plus `PrepareForDraw`,
`ViewPlaneMask`, `DrawTheBack`, `DrawSmallLevel`), the palette-fade/double-buffer/VRAM-clear utility
cluster (`FadePalette`, `CycleOutline`, `SetVGACols`, `ClearVRAM`, `WaitBlank`, `ReSetMode` - a confirmed
no-op, and `DrawFillPixels`), and the panel/HUD/scroll-engine cluster (`DrawPanel`, `DrawSelected`,
`DrawText`, `DTGetVal`, `DrawIconText`, `DrawMapSize`, `ClearPanel`, `DrawPointList`, `DrawExpPoints`,
`ReplaceBack`, `SetScroll` - which confirmed `ScreenYTable`'s role - and the four `Draw*Strip` functions,
which turned out to be self-modifying-code patchers reconfiguring `DrawPointList` per scroll edge rather
than separate drawers, plus the one-off `DO_THE_ANIM` transition effect). The remaining 14 exports are
shared global-state variables, not code, and are now labeled in Ghidra too. `GAL.RKO` (6 exports, much
smaller) is started: its entry point `gal` and about 18 internal helpers are traced, all cross-checked
against the `.RKO` relocation table after a first pass's decompiler-trusting reading turned out to
misattribute several calls (documented and corrected in place - see the module's "methodology note"
below). Confirmed findings: `ResetSharedState`, and - the headline results - `InitLevelSession` installing
a genuine hardware-vsync-driven page-flip handler (`VBlankISR`, via the imported `SetVBInterrupt`) that
reprograms the VGA CRTC's Start Address registers directly (`FlipDisplayStartAddress` - a true hardware
flip, not a blit) as part of level/session bootstrap, which also confirmed `LoadStyle` is called from that
same bootstrap; and `ProcessBobArrayEntries`, which walks the BOB array via a small delayed-load state
machine (`AdvanceBobEntryTimer`/`AttachLoadedResourceToBobEntry`) and implements a real Escape-key abort
exit. All 3 loader exports (`LoadStyle`, `LoadSpriteShapes`, `LoadSpriteFrames`) are named and understood.
**The module's hypothesized `.GAL` script-bytecode interpreter loop is now confirmed**: `ExecuteGalOpcode`
(renamed from `FUN_0000_05fe`, by far the largest function in the module) is a genuine fetch-decode-dispatch
bytecode VM. **A fourth pass corrected the table sizing and decoded 15 of 16 primary opcode buckets**: the
"XLAT" table turned out to just collapse all 256 opcode bytes into 16 buckets by upper nibble (not a ~128-slot
table as first read), each handler independently re-extracting the opcode's low nibble as a register index
into a compact `(op<<4)|register` instruction format. Decoded: indexed load/store, a no-op, load-immediate,
two compare variants, a full add/sub/mul/div arithmetic tetrad, the already-known wait/resume pair (now
pinned to exact addresses), a "call named routine" opcode that makes a relocation-confirmed `CALLF` straight
into `L2.EXE`'s own kernel export `CheckPublic` (script-level FFI into the kernel's name-registration
system), and a keyboard-ISR-install opcode pair making genuine `INT 21h` vector-hook calls directly from
script bytecode. Bucket `0xF` is itself a second-level dispatch into 16 more sub-opcodes, only 1 of which
(a relative jump) is decoded so far. This means `.GAL` isn't a simple "play sprite, wait" cutscene format -
it's a real register-machine VM with kernel FFI and interrupt-level control. `PROCESS.RKO` (49208 bytes, by far the largest
code blob of any module) has its core exports done - `InitProcess` (level startup - hatch discovery, counter
reset, bounds computation), `InitALemming` (the release-valve scheduler and lemming spawner, which produced
the first literal confirmation of the 66-byte lemming record stride), `ProcessLemmings` (the master per-tick
scheduler, dispatching each active lemming through a state-indexed jump table - the mechanism behind
per-lemming skill behavior), and `DrawLemmSprites` (the render-side counterpart, dispatching to `AddBOB`/
`DrawPointList`/`DrawExpPoints` by animation state) - and **the full 54-entry per-lemming-state dispatch
table (`LemmStateDispatchTable`, shared offset `0x29a`) is now completely mapped**: every state has a named
Ghidra function and a plate comment recording its observed behavior and confidence level (state 0
`LemmStateWalk` plus 49 more real handlers, 2 states that alias to a shared handler, 1 no-op sentinel, and 3
states blocked by a `DrawText`-style disassembly boundary conflict, all itemized in the module's "Fourth
pass" writeup). Two shared infrastructure functions were named along the way - `TestTerrainBit` (the PMASK
bit-test primitive) and `TransitionLemmState` (the per-tick "commit state change" trampoline almost every
handler calls). The clearest concrete finding is a verified (via name-relocation, not decompiler guesswork)
terrain-editing skill cluster - states 19/39 call the imported `PutBOBInBack`, states 8/17/24/29/36 call
`TakeBOBFromBack` - alongside two genuinely novel movement mechanics with no skill name yet assigned: an
8-direction, per-direction-function-pointer navigator (`LemmState25DirectionalNavigate`, the single largest
handler in the module) and a smooth ~360-unit angular-stepping arc mover (`LemmState32ArcMove`). Tracing
`DrawLemmSprites` earlier also caught and fixed a real bug in `tools/src/lib/rko.js` - the relocation
name-index field is 6 bits, not 5 - which had been silently misattributing every cross-module call in this
module until corrected. **A fifth pass then closed out the module's remaining exports**: the `Chain`/
`CheckCursor` cluster turned out to be a genuine 5-slot rope/pendulum physics simulator (`ProcessChains`
walks each chain's segments through angle- and position-delta tables; `ChainRelease` detaches a lemming via
the newly-named `ApplyChainReleaseImpulse` launch-velocity helper then `TransitionLemmState`; `CheckCursor`
is the per-frame cursor-shape/click-to-apply-skill dispatcher, and was also confirmed as the source of the
`InitProcess`-misattribution artifact flagged in the fourth pass - three of its decompiled "calls" are
unresolved-import artifacts that actually resolve to `VGA.RKO`'s `MakeCursorCross`/`CheckBackCollision`/
`MakeCursorBox`), and `RuleTable` was confirmed as genuine data, not a misclassified function stub. The 5
previously low-confidence states (22/23/34/35/36) are now hand-documented via labels and instruction-level
plate comments at their true entry points, since no available Ghidra MCP tool could split their corrupted
function bodies or force-undefine the conflicting disassembly - states 23/35/36 are simple animation/probe/
tick-counter handlers, and 22/34 are frame-cycle/phase-dispatch handlers whose bodies end in an indirect
jump through an unresolvable local table (Ghidra's own function boundary/decompile for these two should not
be trusted; the plate comments carry the real hand-verified extent). `PROCESS.RKO` is now considered fully
resolved at the architecture/export level. **The "matching states to real skill names" work flagged above
as deliberately not forced has since been done, and done with direct proof rather than inference**: `L2.RKO`
turns out to embed the game's own 52-entry skill-name table as plain ASCII data (`WALKER` through `BLOCKER`
- see `L2.RKO`'s own paragraph below), and a later pass (sixth) built a full 54-state confidence-graded
mapping against it, which a subsequent pass (eighth) then upgraded from "well-evidenced hypothesis" to
directly proven: `TransitionLemmState`'s own 54-entry activation jump table was disassembled entry-by-entry,
and every slot self-assigns its own index as the lemming's new state (`MOV word ptr [SI+0x10], N`) - the
skill-ID space and the dispatch-table index space are the *same* lookup, not a coincidence. This resolved
every previously-flagged discrepancy (Kayak/Swimmer/Jet Pack/Fencer/Miner/Shimmier/Skier) to CONFIRMED, and
also explained why states 3/47/48 (Filler/Sand Pourer/Glue Pourer) share one handler: each gets its own
distinct activation trampoline that self-assigns the correct state number before jumping into shared
per-tick code that reads a separate material-type field - three real, distinct skills, not a mapping quirk.
A seventh pass separately traced `ComputeChainTension`'s "mystery" input to a real internal fixed-point
math pipeline (not an external source) and named the two busiest previously-anonymous internal-helper
clusters, including proof that PROCESS.RKO's collision checks call across into `L2.RKO`'s `GetCollision`/
`GetPureCollision` - a second, parallel terrain-collision system alongside the known PMASK bitmap. What
remains open in `PROCESS.RKO`: ~80 low-caller leaf helpers left unnamed by design (diminishing returns), one
flagged function (`FUN_0000_03ef`) whose reported ~17KB body is almost certainly another disassembly-
boundary-conflict absorption rather than real size, and - now a much smaller ask - firming up the MEDIUM/LOW
confidence tier of the skill-name table where index-alignment alone isn't yet backed by direct proof. All 7
non-`L2.RKO` modules are extracted, imported into
Ghidra (`TEXT_RKO_code.bin`, `AUTORUN_RKO_code.bin`, `LOAD_RKO_code.bin`, `BOBS256_RKO_code.bin`,
`VGA_RKO_code.bin`, `GAL_RKO_code.bin`, `PROCESS_RKO_code.bin`), disassembled, and named. **All 8 modules
have now been opened.** `L2.RKO` (96 exports, the biggest surface of all) is now three passes in, roughly
28 of its 96 exports traced. First pass: `ColdStart` (the real game entry point) as the frontend/menu
dispatcher, `StartNewGame`/`MainLoop` (one physical function - a re-entrant frame-tick loop, not two
separate routines), and `LevelInit`/`LoadLevel`/`CreateObjectList`/`LoadStyle`/`LoadLemmings` - the
headline finding being `LoadLemmings`' `"LM"` + hex-digit resource-name-building loop, a direct
executable-side confirmation of `VLEMMS.DAT`'s `LM??` IFF section-tag convention. Second pass: the full
input-handling and panel/icon-hit-test layer (`SetKInterrupt`/`ReSetKInterrupt`, two independent text-entry
editors `GetString`/`GetInput`, `SetVBInterrupt`, the `GetCoords`/`GetInputButtons` mouse producer/consumer
pair, `SetSensitivity`/`SetJoyValue` mouse/joystick setup, and `CheckIcons` - the panel-side counterpart to
`PROCESS.RKO`'s `CheckCursor` lemming-hit-test). Third pass: the screen/scroll-engine cluster
(`SwapBuffers`/`DrawStrips`/`MoveScreen`/`CheckBackCollision`/`AnimateObject`/`CreateSmallMap`) and the
audio-trigger cluster (`PlayTune`/`PlayFX`/`IntroPlayFX`/`FanFare` - confirming `PlayFX`'s AH=0xe call as
the concrete, live SFX-trigger site into ADLIB.BIN from game code, alongside a second, distinct driver
pointer for the Sound Blaster/VOC path; the ADLIB.BIN "channel B" question from the Audio section remains
genuinely open, since `.RKO` cross-module call targets are runtime-bound and no static evidence in `L2.RKO`
settles it either way; also found that `IntroPlayFX`'s AdLib branch computes a trigger value it then
discards and never calls, a genuine dead-code path - the intro's SFX only ever plays via Sound Blaster).

**The previously-flagged open anomaly (several `CALLF 0000:0000` sites resolving via relocation to
apparently-data exports) is now RESOLVED, and turned out to be a real second-order bug of the same class
already fixed once for `PROCESS.RKO`**: `L2.RKO` has 183 total names (96 exports + 87 imports), which needs
a full 8 bits to address, not the 6 bits that sufficed for `PROCESS.RKO`'s 59 names - under the 6-bit mask,
real indices ≥64 silently aliased down to low-index *data* exports, exactly matching what was observed.
Fixed in `tools/src/lib/rko.js` (name-index mask widened from `0x3f` to `0xff` in `readNameRelocs`), with a
new regression test in `tools/test/rko.test.js` asserting resolution beyond the 64-entry boundary. A full
re-scan resolves all 211 of `L2.RKO`'s previously-unrelocated `CALLF` sites to real, contextually sound
imports with zero remaining mismatches - this also retroactively resolves the first pass's `ColdStart`/
`StartNewGame`/`LoadLevel`/`LoadStyle`/`LoadLemmings` call sites, though their plate comments haven't
individually been re-annotated with the corrected target names yet (future work).

**A fourth pass then closed out `L2.RKO`'s entire code-export surface.** Dumping the module's real export
table directly via `tools/src/lib/rko.js`'s `parseRko` (rather than guessing from Ghidra's function list)
settled the actual scope precisely: of `L2.RKO`'s 96 exports, only 33 are CODE - the other 63 are plain
DATA exports (globals/tables like `Keys`/`FillTable`/`PANEL`/`DT_icon1..8`/`ObjX`/`ObjY`), not functions,
so the "~68 remain untraced" framing from the third pass overstated the real remaining work by counting raw
exports rather than code exports. All 33 code exports are now traced. The headline find: `RestartGame` and
`MLOut` turned out to be two more re-entrant labels inside the same `StartNewGame`/`MainLoop` control-flow
blob (the merged-function pattern from the first pass), living inside a previously-unnamed function now
called `GameTickDispatch` - the actual per-tick simulate+render dispatch (`InitALemming`/`ProcessChains`/
`ProcessLemmings` up to 3×, then the render pipeline `DrawFillPixels`/`DrawLemmSprites`/`DrawBOBs`/
`DrawLemmings`/`DrawPanel`), whose calls had been decompiling as spurious repeated `ColdStart()` calls under
the pre-fix relocation mask (this function wasn't touched by the third pass's fix-up sweep). `SetUpMapTable`/
`GetCollision`/`GetPureCollision` are a matched set building and reading a per-level row/column collision
grid. 8 internal helpers were also named, including a matched 4-way scroll-step set behind `MoveScreen`.
A fifth pass then re-derived `CheckBackCollision`'s jump table from its own disassembly operand, correcting
the fourth pass's guessed address list (those turned out to be an adjacent per-subtype parameter array, not
handler entries) - the real table has only **5 distinct handlers** plus a shared no-op, all now labeled,
including one (`CheckBackCollisionHandler_ChainRelease`) that makes a relocation-confirmed cross-module call
straight into `PROCESS.RKO`'s `ChainRelease`, tying `L2.RKO`'s back-collision system directly to the
rope/chain physics. It also embeds the game's own 52-entry skill-name table as plain ASCII (`WALKER` through
`BLOCKER`, at `0000:30aa`) - see above and `PROCESS.RKO`'s "Sixth"/"Eighth" pass write-ups for the full
54-state mapping this enabled. **A sixth pass then closed the shared-chunk gap** that had blocked data-export
labeling: the module's shared chunk (24398 bytes, separate from the private code+data blob) was extracted
via `parseRko` and imported into Ghidra as its own program, `L2_RKO_shared.bin` - a technique that now works
for any module needing it (also applied to `VGA.RKO`'s 14 shared globals as `VGA_RKO_shared.bin`). All 63 of
`L2.RKO`'s data exports are now labeled - most notably `IconVals`, baked on disk as the literal identity
array `[0,1,2,3,4,5,6,7,...]`, directly corroborating `PROCESS.RKO`'s `IconsType` panel-slot-to-skill-ID
translation layer from the prior pass, and a matched cluster of debug-text record buffers (`PANEL`/
`DTmain_txt`/`DT_icon1..8`/etc.) that are almost certainly what `VGA.RKO`'s `DTGetVal`/`DrawIconText`/
`DrawDebug` render - tying two independently-documented mechanics from different modules together. What
remains in `L2.RKO`: a handful of peripheral locals. `tools/src/lib/rko.js` (a full
second, independent parser implementation) and `tools/test/rko.test.js` (28 tests, all passing, including
an exact-byte-accounting check against all 8 real files and the 8-bit-mask regression test) are done and
part of the regular test suite (`npm test`, 1092 tests total).
