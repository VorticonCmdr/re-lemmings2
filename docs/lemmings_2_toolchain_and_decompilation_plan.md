# `L2.EXE` and the `.RKO` modules - original toolchain findings and full-decompilation plan

Scope: `game/L2.EXE` (the module-loading kernel) and the eight `game/*.RKO` overlay modules
(`AUTORUN`/`TEXT`/`BOBS256`/`LOAD`/`GAL`/`VGA`/`PROCESS`/`L2`). The installer, `UNP.EXE` and
`L2-FIX.COM` are deliberately out of scope.

This document has two parts: what the binaries tell us about how the game was built (Part 1), and a
plan for turning all of its code into complete, verified source (Part 2). It builds on, and does not
replace, `docs/lemmings_2_exe_rko_analysis_plan.md`, which holds the per-module analysis done so far.

---

## Part 1 - How the game was built

### Conclusion

**The game code was not produced by a compiler. `L2.EXE` and all eight `.RKO` modules are hand-written
x86 real-mode assembly**, assembled with a MASM-family assembler and then packaged by an in-house DMA
Design toolchain into the custom `.RKO` module format. There is no C, Pascal or other high-level
language runtime anywhere in these nine files.

Which assembler exactly (Microsoft MASM or Borland TASM) cannot be proven from the shipped bytes. One
clue leans towards TASM or MASM 6; see "What is not known" below.

### Evidence

All figures below were measured directly from the shipped files (`.RKO` code blobs extracted with
`tools/src/lib/rko.js`).

**1. `L2.EXE` has no compiler startup code.** Its entry point (`CS:IP = 0000:0000`, first byte after
the 512-byte MZ header) is a dozen hand-written instructions: load `DS` with the data segment, zero two
flags, shrink the program's memory block (`INT 21h AH=4Ah`), call six init routines, run the console
loop, exit (`INT 21h AX=4C00h`). Both Borland's and Microsoft's C startup routines begin by asking DOS
for its version (`INT 21h AH=30h`) and set up a heap, stack checks, `argv` and the environment. None of
that exists here. Full listing: `docs/lemmings_2_exe_rko_analysis_plan.md`, "`L2.EXE`'s own entry point".

**2. No runtime library.** No compiler banner, no library error strings (`Null pointer assignment`,
`R6xxx` runtime errors, `Abnormal program termination`) in any of the nine files. The printf-style
formatter is home-made: it accepts `%fs` (far string), which standard C does not have, and the kernel
exports it under the name `PrintF`. The DOS error-message table in `L2.EXE` is the game's own.

**3. Symbol names have no compiler decoration.** The `.RKO` name tables preserve the original public
names: 431 name-table entries across the eight modules (232 exports plus 199 imports, the imports
being other modules' exports). None begins with an underscore, which every
DOS C compiler of the period prepended to C-linkage names (`_main`). The names are mixed-case
(`ColdStart`, `DrawLemmings`, `pNextToNuke`, `fLeavingIce`), which also rules out the Pascal
convention, since that uppercases everything. Mixed-case undecorated names are what an assembler emits
when run case-sensitive (MASM `/Mx`, TASM `/mx`).

**4. Almost no stack-frame prologues.** Compiled C opens nearly every function with
`PUSH BP / MOV BP,SP` (bytes `55 8B EC`). Occurrences per code blob:

| Module | Code bytes | `55 8B EC` | Near `RET` (`C3`) | Far `RET` (`CB`) |
|---|---:|---:|---:|---:|
| `L2.EXE` | 16,545 | 0 | 53 | 49 |
| `AUTORUN.RKO` | 664 | 0 | 4 | 3 |
| `TEXT.RKO` | 551 | 0 | 0 | 2 |
| `BOBS256.RKO` | 9,454 | 0 | 78 | 34 |
| `LOAD.RKO` | 2,235 | 7 | 16 | 22 |
| `GAL.RKO` | 9,284 | 0 | 106 | 31 |
| `VGA.RKO` | 19,752 | 4 | 199 | 92 |
| `PROCESS.RKO` | 49,208 | 5 | 617 | 103 |
| `L2.RKO` | 18,698 | 20 | 224 | 96 |

(The return counts are raw byte counts, so they include some data bytes; they are there for scale
only.) Thirty-six frame prologues against many hundreds of routines is the signature of code that
passes arguments in registers and returns results in flags, as an assembly programmer does and a
compiler of 1992 did not. The few frames that do exist are concentrated in `LOAD.RKO` and `L2.RKO`,
which may reflect a different programmer's habits rather than a different tool.

**5. Constructs no compiler emitted.** Already documented in the analysis plan:
- Self-modifying code: `VGA.RKO`'s `DrawTopStrip`/`DrawBottomStrip`/`DrawLeftStrip`/`DrawRightStrip`
  overwrite instruction bytes inside `DrawPointList`.
- Re-entrant labels in the middle of a routine: `StartNewGame`, `MainLoop`, `RestartGame` and `MLOut`
  in `L2.RKO` are four exported entry points into one physical block of code with no `RET` between them.
- Shared tails and trampolines: `PROCESS.RKO`'s `TransitionLemmState` and its two CODE-resident jump
  tables.
- Multi-level computed-jump dispatch: `GAL.RKO`'s six nested opcode tables.

**6. Instruction encodings are MASM-family.** For register-to-register moves an assembler must choose
between two equivalent encodings (`8B /r` or `89 /r`). Byte-pattern counts across all code blobs: about
1,100 candidates for the `8B` form against 5 for the `89` form (and those 5 are most likely data).
MASM and TASM both pick the `8B` form. This matters mainly for Part 2: a rebuild must use an assembler
that makes the same choice.

**7. A custom module format and run-time linker.** The `.RKO` container is DMA Design's own: a name
table, export descriptors, a "shared chunk" appended to a session-wide data segment, a private
code+data blob, and two kinds of relocation record. `L2.EXE` contains the linker (`BindModule`), which
resolves imports by name at load time and patches forward references retroactively. Standard object
files (`.OBJ`) from the assembler were presumably converted to `.RKO` by an in-house tool that did not
ship. The same kernel carries a full developer console (`bind`, `call`, `lpublics`, `lnames`, `alias`,
`avail`) and `EDITOR.RKB` binds a different module set, so this was the studio's working development
environment, shipped more or less as it stood.

**8. Dates and names in the binaries.** `AUTORUN.RKO`'s error handler prints
`Lemmings 2 (c)1992 DMA Design`; `L2.EXE`'s boot banner prints `(c)1993 Psygnosis Ltd.` Some variable
names use Hungarian-style prefixes (`pTeleporter`, `nTeleporter`, `fNuke`, `wBlockAlloc`).

### `L2.EXE` header facts

| Field | Value |
|---|---|
| File size | 17,057 bytes (512-byte header + 16,545-byte image) |
| Segment relocations | 121, table at file offset `0x1C` |
| Entry `CS:IP` | `0000:0000` |
| Initial `SS:SP` | `040B:0200` (a 512-byte stack) |
| Minimum extra memory | `0x09F6` paragraphs (about 40.8 KB, the kernel's data area) |
| Header checksum | 0 (not filled in) |
| Borland TLINK stamp (`FB` + version at `0x1E`) | absent |

### What is not known

- **MASM or TASM.** Both produce identical machine code for almost everything, and the `.RKO` format
  discards the object-file records (`THEADR`/`COMENT`) that would name the assembler. One clue: where
  code makes a far call to a routine in its own segment, the bytes are `PUSH CS / CALL near`
  (`0E E8`), with no `NOP` beside it: 28 times in `L2.EXE`, 17 in `LOAD.RKO`, 19 in `VGA.RKO`.
  Microsoft's linker performs this same optimisation (`/FARCALLTRANSLATION`) but leaves a `NOP`; the
  absence of any `NOP` means the assembler did it. TASM does this by default and so does MASM 6.x,
  whereas MASM 5.x does not. That leans towards TASM or MASM 6, and is not proof of either.
- **The linker used for `L2.EXE`.** Not TLINK by its stamp; otherwise unidentified.
- **The `.OBJ`-to-`.RKO` converter.** No trace of it ships with the game.

---

## Part 2 - Plan for a full decompilation

### What "fully decompiled" means here

Because the original source was assembly, there is no lost C code to recover. The honest target is
two artefacts, in this order:

1. **A complete, re-assemblable disassembly.** One annotated assembly source file per module, with
   every byte classified as code or data, every label named, and every routine commented. The proof
   of completeness is mechanical: assembling the sources and re-packing them must reproduce `L2.EXE`
   and all eight `.RKO` files **byte for byte**.
2. **A verified high-level transcription.** Each routine rewritten as readable structured code (plain
   JavaScript under `tools/src/game/`, so it feeds the HTML port directly), and checked against the
   original machine code by running both on the same inputs.

Ghidra's decompiler output is only a first draft for step 2. It models C calling conventions, and
this code passes arguments in registers, returns results in the carry and zero flags, shares tails
between routines and patches itself. Every routine needs a human-quality rewrite.

### Size of the job

| Unit | Code bytes | Shared-chunk bytes | Name relocs | Simple relocs (code + shared) | Exports (code) | State today |
|---|---:|---:|---:|---:|---|---|
| `L2.EXE` kernel | ~16,500 (code + initialised data) | - | - | 121 (MZ) | 15 publics | `BindModule` call graph done (22 functions); console, memory managers, error chain open |
| `AUTORUN.RKO` | 664 | 22 | 18 | 25 | 3 (3) | done |
| `TEXT.RKO` | 551 | 0 | 7 | 0 | 1 (1) | done |
| `BOBS256.RKO` | 9,454 | 0 | 0 | 2 | 18 (18) | all exports + 13 helpers |
| `LOAD.RKO` | 2,235 | 6,842 | 20 | 152 | 9 (9) | all exports; 3 helpers open |
| `GAL.RKO` | 9,284 | 9,738 | 225 | 449 | 6 (4) | VM structure decoded; many leaf opcode handlers only summarised |
| `VGA.RKO` | 19,752 | 17,688 | 223 | 602 | 70 (56) | all 56 function exports; internals partial |
| `PROCESS.RKO` | 49,208 | 1,320 | 287 | 459 | 29 (10) | all exports, 54/54 states named; 5 states not cleanly disassembled in Ghidra |
| `L2.RKO` | 18,698 | 24,398 | 646 | 1,012 | 96 (33) | all 33 code exports, all 63 data exports labelled |
| **Total** | **~126,000** | **~60,000** | | | | |

Roughly 126 KB of code is on the order of 40,000 to 45,000 instructions. Today's coverage is
"every exported routine understood at the behaviour level"; what is missing is exhaustive, byte-level
coverage of the internals. `PROCESS.RKO` alone is 39% of all code and is the bulk of the remaining work.

Three things make this more tractable than a typical binary:
- **Original names survive.** The 232 exported names are the programmers' own names for every
  cross-module routine and global.
- **Relocation records are ground truth.** They mark every cross-module reference and every
  segment fixup, so the disassembler never has to guess whether those words are addresses.
- **No optimiser.** Hand-written assembly is laid out the way the programmer thought, routine by
  routine, without inlining or reordering.

### Phase A - Tooling and ground truth

**Status (2026-12-10): items 1-3 DONE.**
- Item 1: `tools/test/originals.js` records the SHA-256 of `L2.EXE` and all eight `.RKO` files;
  `tools/test/originals.test.js` checks the game files against it.
- Item 2: `serializeRko` in `tools/src/lib/rko.js`. `serializeRko(parseRko(f))` is byte-identical for
  all eight modules (`tools/test/rko.test.js`). Header counts are recomputed from content, not copied.
  Making the parse lossless meant keeping two raw values the parser used to discard: each name
  relocation's full type word, and each export descriptor's flag byte. That surfaced a new fact: bit 13
  (`0x2000`) is set in all 1,426 name relocations in the shipped files, meaning unknown (bits 8-12 are
  always clear). The "add-byte" name-relocation mode never occurs in shipped data.
- Item 3: `tools/src/lib/mz.js` (`parseMz`/`serializeMz`). `L2.EXE` round-trips byte-identically
  (`tools/test/mz.test.js`); the header is exactly filled by the 121-entry relocation table, with no
  padding and no overlay.

- Item 4: **JWasm 2.22 chosen provisionally** and built locally (neither JWasm nor UASM is in
  Homebrew). Source at `tools/third_party/jwasm` (pinned commit in the script), built by
  `tools/third_party/build-jwasm.sh` with a one-line `malloc.h` shim and no changes to JWasm itself.
  Binary: `tools/third_party/jwasm/build/GccUnixR/jwasm`. Smoke-tested on 16-bit code: register moves
  use the `8B /r` form, and a plain `CALL` to a `FAR` procedure in the same segment becomes
  `PUSH CS / CALL near` (`0E E8`) with no `NOP`, forward references included. That is exactly the
  pattern in `L2.EXE` and the modules (Part 1, "What is not known"); JWasm implements it as MASM 6
  does. Still to do: the decisive test, reassembling `TEXT.RKO` byte for byte, needs item 5's
  disassembler first.
- Item 6: **DONE.** `tools/ghidra/ExportAnnotations.java` (headless, read-only) wrote
  `docs/asm/<MODULE>.annotations.json` for `L2.EXE` and all eight modules: functions (with body
  ranges and a `suspicious` flag), labels, comments and data, at module-relative offsets.
  `tools/test/annotations.test.js` checks every offset against the real file bytes (MZ fixups
  applied for `L2.EXE`) and every export name against the `.RKO` export table. Command, run once per
  program (the Ghidra programs live in the Pushover project):
  `_JAVA_OPTIONS=-Duser.name=valentin.pletzer analyzeHeadless ~/projects/dosgames/Pushover Pushover
  -process <PROGRAM> -readOnly -noanalysis -scriptPath tools/ghidra -postScript ExportAnnotations.java
  docs/asm/<MODULE>.annotations.json <code|shared|image> <fileBase> <MODULE> <FILE>`.
  The user-name override is needed because the project was created under a different account name.
  Findings that the disassembler must handle:
  - Two Ghidra function entries are one byte past the real export offset (`BOBS256` `BOBBitmapSwap`,
    `VGA` `DrawText`).
  - `VGA_RKO_code.bin` carries the 14 shared-chunk globals as labels at shared-chunk offsets; they are
    not code addresses.
  - 401 (`GAL`) and 27 (`PROCESS`) automatic switch-case labels point past the end of their blob
    (misread jump tables); they are kept apart under `outsideBlocks`.
  - Scattered bodies are flagged: `LemmState22CyclicPhaseDispatch`, `LemmState34FrameCycleMotion`,
    `PROCESS` `FUN_0000_03ef`, `GAL` `ExecuteGalOpcode`.
  - `L2.EXE.0` has names but no labels or comments; 27 of its 59 functions still have default names.

- Item 5: **DONE.** Three parts:
  - `tools/src/lib/x86/decode.js` + `format.js`: a 16-bit x86 decoder (8086 through 486 integer, x87)
    and MASM formatter. Lengths and mnemonics agree 100% with `llvm-objdump` (from Apple's Command
    Line Tools) at every instruction start of a linear sweep over all nine blobs (about 55,000
    instructions), and over all 65,536 two-byte openings behind six prefix leads; the few justified
    divergences are listed in `tools/test/x86decode.test.js`. The formatter reports what JWasm can't
    express (`exact:false`, or `prefixBytes` to emit as `db`).
  - `tools/disasm/` (node-only): `analyze.js` (recursive traversal from exports, Ghidra functions
    and user labels), `emit.js` (source with original names, Ghidra comments and per-instruction
    relocation notes), `jwasm.js` (assembler driver), `build.js` (assemble, compare each instruction,
    demote mismatches to `db`, repeat; then re-pack and compare the whole file).
  - Generated sources in `asm/`: `<MODULE>.asm` plus `<MODULE>.shared.asm` for shared chunks.
    Regenerate with `node tools/disasm/build.js [MODULE...]`.

**Phase A exit criterion met (2026-12-10):** `tools/test/disasm.test.js` rebuilds `L2.EXE` and all
eight `.RKO` files byte-identically from the generated sources, in under a second. JWasm is confirmed
as the assembler: every instruction the traversal finds assembles as real source except 15 (out of
25,934), which JWasm encodes differently and which stay as `db`. Stage-1 conventions: relocated
fields keep their stored placeholder values (named in comments), far calls use a `CALLF` macro, and
output is a flat binary re-packed by `serializeRko`/`serializeMz`. Symbolic imports via OMF output
are a later stage.

Starting point for Phase B: share of each blob's bytes that the traversal decodes as instructions,
with the rest still `db`:

| `L2.EXE` | `AUTORUN` | `TEXT` | `LOAD` | `BOBS256` | `GAL` | `VGA` | `PROCESS` | `L2` |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 26.7% | 45.0% | 72.6% | 98.5% | 73.9% | 48.6% | 72.5% | 34.4% | 61.1% |

Much of the remainder is genuine data (strings, tables; `L2.EXE`'s image includes its ~8.6 KB data
segment). The main missing code is reached only through jump tables (`PROCESS.RKO`'s state dispatch,
`GAL.RKO`'s opcode tables), which the traversal doesn't follow yet.

Goal: a pipeline that can take the original files apart and put them back together, before any new
analysis is done.

1. **Freeze the originals.** Record SHA-256 hashes of `L2.EXE` and the eight `.RKO` files in a test
   fixture. Every later phase is judged against them.
2. **`.RKO` writer.** Add `serializeRko` to `tools/src/lib/rko.js`, the inverse of `parseRko`.
   First milestone, needing no assembler: `serializeRko(parseRko(file))` is byte-identical for all
   eight files. This proves the container is understood in both directions.
3. **MZ reader/writer.** The same for `L2.EXE` (header, 121 relocations, image).
4. **Choose the assembler.** It must reproduce MASM-family encodings and run natively on macOS so the
   rebuild can run in `npm test`. Candidates: JWasm or UASM (open-source, MASM-syntax, MASM
   encodings). NASM is the fallback and would need explicit encoding overrides. Decide by assembling
   a disassembly of `TEXT.RKO` (551 bytes) with each and counting mismatched bytes. None of these is
   installed yet.
5. **Annotation-driven disassembler.** A small tool (`tools/src/lib/disasm/`) that takes a module
   plus a per-module annotations file (`docs/asm/<module>.annotations.json`: entry points, data
   ranges, jump tables with their entry counts, label names, comments) and emits assembler source.
   It starts from exports and follows control flow; relocation records supply symbolic operands.
   Any instruction the assembler would encode differently is emitted as raw `db` bytes with the
   mnemonic in a comment, and counted, so the build is byte-exact from day one and the `db` count
   becomes a metric to drive to zero.
6. **Export Ghidra's knowledge.** A Ghidra script that dumps every function name, label, plate
   comment and data type from the existing project into the annotations files. All the work recorded
   in `docs/lemmings_2_exe_rko_analysis_plan.md` then seeds the new pipeline instead of being redone.

Exit criterion: `npm test` rebuilds all nine files byte-identically from "sources" that may still be
mostly `db` lines.

### Phase B - Complete code/data separation

**Status (2026-12-10): STARTED.** Infrastructure in place:
- Hand-written annotations in `docs/asm/<MODULE>.manual.json` (format and rules in
  `docs/asm/README.md`): extra code entries, typed data (`bytes`, `string`, `words`, `jumptable`,
  `calltable`, `pointers`, `padding`), names, comments, non-returning routines. They take precedence
  over the Ghidra export. Jump and call tables can live in a shared chunk and point into the code blob.
- Typed data goes through the same verify-or-`db` loop as instructions; code tables are written as
  label lists (`dw loc_710, loc_4F1, ...`).
- `node tools/disasm/build.js` reports per section the share of code, declared data, unconfirmed Ghidra
  data and unknown bytes; `node tools/disasm/coverage.js MODULE` lists unknown ranges with previews,
  indirect jumps/calls through tables, and traversal conflicts.
- Work is split by module so annotation files never collide.

**Result of the first pass (2026-12-10).** Five parallel passes (PROCESS, GAL, L2, VGA, and kernel + small
modules) wrote `docs/asm/<MODULE>.manual.json`, then the pipeline gained what they all needed: merging
Ghidra's fragmented data items into runs, following same-module far calls via relocations, data exports,
`suppress`/`endsFlow`, and labels inside data. All nine units still rebuild byte-identically.

| Unit | Code | Data | Unconfirmed Ghidra data | Unknown |
|---|---:|---:|---:|---:|
| `L2.EXE` | 32.8% | 67.1% | 0 | 0.1% (23 bytes) |
| `AUTORUN` code / shared | 50.6% / - | 49.4% / 100% | 0 | 0 |
| `TEXT` | 94.9% | 5.1% | 0 | 0 |
| `LOAD` code / shared | 98.7% / - | 1.3% / 100% | 0 | 0 / 2 bytes |
| `BOBS256` | 96.4% | 3.6% | 0 | 0 |
| `GAL` code / shared | 76.8% / - | 23.0% / 96.7% | 0 | 0.2% / 3.3% |
| `VGA` code / shared | 96.5% / - | 3.4% / 100% | 0 | 0.2% / 0 |
| `PROCESS` code / shared | 58.3% / - | 40.7% / 100% | 0.3% | 0.6% / 0 |
| `L2` code / shared | 83.2% / - | 16.6% / 96.2% | 0 | 0.1% / 3.8% |

Findings and corrections to earlier analysis are collected at the top of
`docs/lemmings_2_exe_rko_analysis_plan.md`. Remaining for Phase B's exit criterion: the leftover unknown
bytes (each listed with a hypothesis in the pass reports; most are unreferenced padding, dead code or
unused variables), `PROCESS.RKO`'s 7 traversal conflicts and its last Ghidra data, and dynamic
confirmation with the debugger where static evidence runs out. Pipeline gaps still open: no struct or
far-pointer data type (far-pointer tables are typed as `words`), cross-section pointers are numeric,
and an instruction with a relocated zero 16-bit displacement falls back to `db`.

Goal: every byte of every code blob and shared chunk is classified (instruction, data, jump table,
string, padding), with zero unknowns.

- Metric: a coverage report per module (% bytes classified, list of unclassified ranges).
- Known hard spots, each of which needs a manual annotation:
  - `PROCESS.RKO`: `LemmStateDispatchTable` and `TransitionLemmState`'s two jump tables; the three
    states Ghidra could not turn into functions (23, 35, 36); the two with corrupted bodies (22, 34).
    The new disassembler is not bound by Ghidra's function model, so these stop being special.
  - `GAL.RKO`: the six nested opcode jump tables (`CS:0xDBF`, `CS:0xF01` and the earlier ones).
  - `L2.RKO`: `CheckBackCollision`'s jump table, which Ghidra disassembled as code.
  - `VGA.RKO`: the instruction bytes patched by the four `Draw*Strip` routines. Document each patch
    site and the set of values written to it.
- **Dynamic confirmation.** Where static analysis cannot decide whether bytes are code, use the
  `dosbox-mcp` debugger: break on the range and see whether it executes. Module load addresses come
  from the kernel's own public table in memory, so live `segment:offset` maps back to a module offset.

Exit criterion: 100% of bytes classified in all nine files; rebuild still byte-identical.

### Phase C - Real assembly source, module by module

Goal: replace `db` fallbacks with real instructions, name every label, comment every routine.

Order, smallest and best-understood first, so the pipeline is proven before the big modules:

1. `TEXT.RKO`, `AUTORUN.RKO` (already fully analysed; pipeline shake-down)
2. `LOAD.RKO`, `BOBS256.RKO` (complete subsystems with few imports)
3. `L2.EXE` kernel (finish the console, `.RKB` parser, memory managers, error chain)
4. `GAL.RKO` (every opcode handler, giving a complete `.GAL` bytecode specification)
5. `VGA.RKO`
6. `L2.RKO`
7. `PROCESS.RKO` (largest; all 54 state handlers and their helper clusters)

Per module, done means: no anonymous labels, no `db` fallback inside code, a header comment per
routine stating inputs, outputs, registers destroyed and flags returned, and the byte-identical
rebuild test green.

In parallel, **data-structure recovery** into a shared include file used by every module: the 66-byte
lemming record, the runtime object record copied from `L2OB`, BOB pool objects, the chain/rope
records, the `MAP`/`SCREEN`/`CURSOR`/`PANEL` globals, and the layout of the shared segment as each
module appends its chunk. Field offsets used by more than one module must be defined once.

**Status (2026-12-10): naming and headers done for all nine units.** `node tools/disasm/progress.js`
reports 1,013 routines (dispatch-table handlers included), 0 unnamed, 0 without a header, 0 Ghidra
data, 0 conflicts; the only unknown bytes left are 924 unreferenced bytes in `L2.RKO`'s shared chunk,
each with a hypothesis comment. Structures recovered as typed `records`/`farpointers` include the
lemming record, the kernel's module/memory/command tables, LOAD's file cache, GAL's process and BOB
arrays and IFF handler tables, L2's ParseIFF tables and save buffers, and PROCESS's per-state init
and step tables. Findings and corrections: "Phase C findings and corrections" at the top of
`docs/lemmings_2_exe_rko_analysis_plan.md`. Second pass (same day): no `db` fallback remains anywhere (long-form encodings are written with a
zero-based `ZERO16` symbol or `word ptr` immediates); structures are defined once in
`docs/asm/structs*.json` and included by every module as `asm/structs.inc`, with 3,955 of 4,551
single-register memory operands written as struct fields; and an independent pass re-read every
routine and corrected about 230 headers. **Phase C's definition of done is met.** Remaining polish:
924 unreferenced bytes in `L2.RKO`'s shared chunk, struct arrays (`[bx+6]` = second element) and
relocated global accesses (`ds:[MAP+0Ch]`) are not yet written symbolically.

**Phase E check 1 exists** (`tools/src/lib/x86/emu.js`, `bind.js`, `tools/test/emu.test.js`): an
8086/386 real-mode interpreter that binds all 8 modules the way `BindModule` does (shared offsets
identical to the real game) and runs original routines under Vitest. Verified so far:
`TestTerrainBit`, `ProbeTerrainHeight`, `ISqrt32`, and `LOAD.RKO`'s GSCM file loading against
`gscm.js`. The shipped code uses only 8086/186 instructions.

### Phase D - High-level transcription

Goal: every routine exists as readable JavaScript that the port can use.

- One JS function per original routine at first, keeping original names, with the assembly source
  location in a comment. Restructuring into idiomatic code comes only after verification.
- Hardware access (VGA registers, `INT 21h`, `INT 33h`, the sound driver entry) goes through a thin
  interface, so game logic is separated from the PC it ran on. The port plan
  (`docs/lemmings_2_html_port_plan.md`) already defines the rendering and audio side of that boundary.
- Order follows the port roadmap rather than module order: terrain collision and the walker/faller
  states first, then the remaining skills, then panel/input, then the `.GAL` VM and front end.

**Status (2026-12-10): pilot done.** `tools/src/game/lemmings/` holds faithful JS transcriptions of
the walker, fall, hard-landing and death path of `PROCESS.RKO` with everything they call:
`TestTerrainBit`, `ProbeTerrainHeight`, `ScanColumnUpForTerrain`, `LookupLemmingAnim`,
`RemoveLemming`, `TransitionLemmState` with its four category handlers and every activation these
states reach, states 0/64/66/94/95/127/138, the landing tails, and the per-lemming loop of
`ProcessLemmings`. Each routine is compared with the original in the emulator on thousands of seeded
random cases (full shared segment, terrain bitmap, registers, flags and the order of calls into
untranscribed code); 7 deliberately planted bugs were all caught. Model: the JS works on the
original memory layout (64 KB shared segment, a lemming = its offset, terrain bitmap indexed the
same way, constant tables read from the module's own bytes), so a test is "copy, run both,
compare"; untranscribed routines are reached by original name through an injected object. See
`tools/src/game/lemmings/README.md`.

Behaviour found while transcribing (kept as-is): the walker stores the probed position before
checking it, so at a wall x first moves into it, and walls on two ticks in a row push x one more
step and switch to state 107 (rise out of terrain); with no ground ahead y drops 3 before the fall
starts. In the fall, the parachute switch is a `jmp` (y doesn't advance that tick) but the floater
switch is a `call` (y still advances and the chain check runs); with the parachute bit and a fall
under 10h the floater check is skipped; the fall distance counts the landing row. For state 6 on the
Classic tribe, `LoadLemmStateInit` mixes record 6's animation and box with record 0's hot spot and
frames. `TotalIn` is cumulative (free slots among the first `TotalReleased`).

Scaling to the other ~130 states (the pilot's recommendation): first move the test harness into a
shared helper with generators for chains, objects and the collision grid, and transcribe the hubs
most states call (`CheckLemmingTerrainTriggers`, ballistic movement, `ApplyChainReleaseImpulse`,
the collision scans) and the rest of the activation table with one owner each; then give each agent
one family of states with its handlers, tables and activations, registering into the dispatch
tables from per-state files so agents don't edit the same file.

**Status (2026-12-11): all of `PROCESS.RKO`'s lemming logic is transcribed.** About 9,300 lines
of JS in `tools/src/game/lemmings/` cover all 139 states, all 139 skill activations and every
routine the per-tick loop reaches (collision triggers, ballistic and projectile flight, ropes,
fan drift, blocker and attractor maps, chains). Seven families were transcribed in parallel; each
routine has its own differential test (thousands of seeded cases, full instruction coverage), and
an integrated `ProcessLemmings` run with all families (10 seeds x 500 ticks, about 200,000
lemming-ticks) matches the original byte for byte; all 82 states the game can reach and all 139
activations are entered. The JS world applies PROCESS's relocations itself (`bindImage`), so table
over-reads match the running game. No transcription bug survived to the integrated run; the
divergences it found came from test generators producing states the game never does. The one real
game path that can't be reproduced exactly is `RebuildBlockerMap`'s wrapped scan, which reads the
kernel stack (Classic tribe, a blocker leaving while another stands). Details, conventions and the
per-family status: `tools/src/game/lemmings/README.md`. The `.GAL` VM (`tools/src/game/gal/`) is
also transcribed and verified, including all 26 real scripts run in lockstep.

**Update (2026-12-11): the rest is transcribed too.** `PROCESS.RKO`'s level setup and rendering side
(family `top`), `L2.RKO`'s level setup, frame loop, frontend (menus, tribe map, saves, prefs,
practice, endings) and sound calls, `VGA.RKO`'s terrain edits and drawing, `GAL.RKO`'s runtime and
`BOBS256.RKO` are transcribed and verified against the original in the emulator; the game runs in
the browser from the title screen. What is left untranscribed is code nothing reaches (listed in
each tree's README).

### Phase E - Verification against the original machine code

Byte-identical rebuild proves the assembly source is complete. It says nothing about whether the
JavaScript is right. Two complementary checks:

1. **Emulated-original oracle (recommended, new).** Load the real `.RKO` code into a small 8086
   interpreter running under Vitest, using our own `rko.js` to bind modules exactly as `BindModule`
   does. A test then sets up registers and memory, calls one original routine, and compares the
   resulting registers, flags and memory against the JS transcription of the same routine. This
   gives per-function differential tests with no DOSBox in the loop, and it sidesteps the finding
   that the game's own console `call` command cannot pass arguments. Pure-logic routines
   (`ProbeTerrainHeight`, `TestTerrainBit`, every `LemmState*` handler, the `.GAL` opcode handlers,
   `LOAD.RKO`'s GSCM reader) are ideal first targets. Routines that touch hardware need stubbed
   ports and interrupts.
2. **Live-game traces.** With `dosbox-mcp`, break at a routine's entry and exit in the running game,
   capture registers plus the relevant memory, and replay the captured inputs through the JS. This
   covers whole-frame behaviour (a full `ProcessLemmings` tick) and anything the emulator stubs out.
   It depends on getting into a level, which is currently blocked by the unresolved mouse-input
   problem recorded in `CLAUDE.md`; solving that is a prerequisite for this check, not for check 1.

### Definition of done

- All nine files rebuild byte-identically from assembly source in `npm test`.
- 100% byte classification; zero anonymous labels; zero `db` fallbacks inside code.
- Every routine has a JS transcription with at least one passing differential test against the
  original machine code.
- A complete `.GAL` bytecode reference and a complete lemming-state reference generated from the
  commented source rather than written separately.

### Risks

| Risk | Mitigation |
|---|---|
| No available assembler reproduces every encoding | `db` fallback keeps the build exact; mismatches are counted and can be fixed with per-instruction overrides |
| Self-modifying code makes static source misleading | Document every patch site and its possible values; the emulated oracle executes the real patched bytes |
| Code reached only through computed jumps is missed | Phase B's coverage report plus live execution checks |
| Hardware-dependent routines are hard to test in isolation | Stub ports/interrupts in the emulator; fall back to live traces |
| Live traces blocked by the mouse-input problem | Phase E check 1 does not need the running game; fix input separately |
| Scale of `PROCESS.RKO` | It comes last, after the pipeline and structures are proven on seven smaller units |

### Suggested first step

Phase A items 1 to 3: hash the originals, write `serializeRko`, and get the parse-then-serialise
round trip byte-identical for all eight modules. It is a small, self-contained change, needs no new
tools installed, and everything else in the plan stands on it.
