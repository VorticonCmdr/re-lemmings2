# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repository is

This repository works on the raw game data (all of it under `game/` - every asset path in these docs, e.g. `STYLES/*.DAT`, `L2.RKO`, is relative to `game/`; `game/` holds only the original game files, untouched, and is in `.gitignore` - supply your own copy; tools and tests never write there. Its `L2.EXE` is the unpacked one: the release ships it PKLITE-compressed (6,716 bytes vs 17,057), which the disassembly pipeline and the tests need unpacked; every other file is as released). **The inspector and the port can also load the game in the browser** (the game-files pill in their app bars, the full-page empty state, or drop a ZIP or folder on the page): `tools/src/ui/gamesource.js` keeps the loaded set in IndexedDB (shared by both pages, used instead of `game/` until "Forget loaded files"), `tools/src/lib/zip.js` reads the ZIP (stored/deflate via `DecompressionStream`), `tools/src/lib/gamefiles.js` finds the game directory inside it (where `L2.EXE` is) and lists missing files. The released ZIP works as is (the port never reads `L2.EXE`). Without `game/` and without loaded files, both pages ask for the game for **Lemmings 2: The Tribes** (DOS, Psygnosis 1993), together with community-authored reverse-engineering documentation of every binary file format the game uses, and (under `tools/`) an in-progress browser-based HTML/JS port. The long-term goal is a full HTML/JS reimplementation of the game; the current focus is data-format tooling — parsers and a visual inspector that replicate what's documented before any game logic is written.

The `docs/` directory is the primary reference for understanding binary layouts. When parsing or generating any file, consult it first — but see "Corrections to the docs" below for a few points where the real files disagree with the prose.

**Toolchain findings and the full-decompilation plan** for `L2.EXE` and the `.RKO` modules live in `docs/lemmings_2_toolchain_and_decompilation_plan.md`: the game code is hand-written assembly (no compiler; MASM-family assembler, exact one unidentified), and the plan targets a byte-identical re-assemblable disassembly first, then JS transcriptions verified against the original machine code. Read it before any disassembly/rebuild tooling work.

**Disassembly pipeline**: `node tools/disasm/build.js [MODULE...]` regenerates `asm/<MODULE>.asm` (plus `.shared.asm`) for `L2.EXE` and all 8 `.RKO` modules from the game files + `docs/asm/<MODULE>.annotations.json` (exported from Ghidra by `tools/ghidra/ExportAnnotations.java`), assembles them with the project-local JWasm (`tools/third_party/build-jwasm.sh`), and verifies a byte-identical rebuild; `tools/test/disasm.test.js` enforces it. Decoder/formatter: `tools/src/lib/x86/`. Hand annotations live in `docs/asm/<MODULE>.manual.json` (plus `.manual.<part>.json` part files for parallel work; format in `docs/asm/README.md`); `node tools/disasm/progress.js [--list]` reports unknown bytes, unnamed/undocumented routines and struct coverage. Shared structures (the 0x42-byte `Lemming` record, `MAP`/`SCREEN`/`CURSOR`, BOB and GAL records, kernel records) live in `docs/asm/structs*.json`. **Emulator oracle** (Phase E): `tools/src/lib/x86/emu.js` + `bind.js` run the original `.RKO` routines under Vitest for differential tests (usage in `tools/test/emu.test.js`). Don't hand-edit `asm/`; improve annotations or the pipeline instead.

**The actual port plan** — scope, architecture, phased roadmap for turning the data layer and the `.RKO` reverse-engineering into a playable game — lives in `docs/lemmings_2_html_port_plan.md`. Read it before starting any `tools/game/`-style runtime/gameplay work; it lays out the rendering/audio/physics architecture and an explicit phase-by-phase build order so that work doesn't start from scratch.

## Browser tools (`tools/`)

Vite + Vitest, plain ES modules (no TypeScript, no runtime deps). The Vite root is the repo root, so the dev server serves game data by path under `/game/` (e.g. `/game/STYLES/MEDIEVAL.DAT`) alongside the app at `/tools/`. `manifest.js` globs `/game/...` and strips that prefix from displayed paths; `tools/test/testutil.js`'s `readAsset`/`listAssets` take paths relative to `game/` (`GAME_ROOT`).

```
npm install
npm run dev     # dev server, opens tools/index.html
npm test        # vitest run — structural + cross-validation suite over the whole asset tree
```

`tools/src/lib/` is a pure, DOM-free library — this is what any future port code should import. Current modules:

| Module | Purpose |
|---|---|
| `reader.js` | Endian-aware byte cursor (`u8`, `u16le`, `u16be`, `u32be`, `ascii`, ...) |
| `gscm.js` | GSCM decompression |
| `iff.js` | FORM/section container walker |
| `planar.js` | 4-pass planar → row-major pixel reorder (tiles, fonts, screens) |
| `l2ss.js` | L2SS sprite RLE codec (special-object sprites, all IFF graphics, VLEMMS, raw icon/panel data) |
| `palette.js` | Palette extraction (L2CL, L2PD/L2PI) + the external-palette source table for palette-less files |
| `style.js` | Full `STYLES/*.DAT` reader: palette, tiles, presets, objects, both animation-pointer chains, resolved |
| `level.js` | Full `LEVELS/LEVEL*.DAT` reader: header, map header, terrain grid, object placements |
| `vlemms.js` | `VLEMMS.DAT` reader: 122 lemming animations |
| `raw.js` | `POINTER.DAT`/`PANEL.DAT`/`ICONS.DAT` readers (no FORM wrapper) |
| `save.js` | Savegame reader - **unvalidated**: no save file exists anywhere in this repo (fresh install), so this is a direct doc transcription only, tested against a synthetic buffer rather than real bytes |
| `mz.js` | DOS MZ reader/writer for `L2.EXE` (header, relocation table, load image); byte-identical round trip |
| `rko.js` | `.RKO` overlay-module reader/writer (`serializeRko` round-trips all 8 files byte-identically) (`AUTORUN`/`TEXT`/`BOBS256`/`LOAD`/`GAL`/`VGA`/`PROCESS`/`L2`.RKO) - header, name table, export/import split, both relocation-record formats. See "Executable / `.RKO` module system" below |

`tools/test/` mirrors this with one spec per module, run against the *actual* game files (not fixtures) via `testutil.js`'s `readAsset`/`listAssets`. 2181 tests total (27 more long runs behind env flags) (includes `tools/test/game/`, see the port section below). Two kinds of validation recur throughout, both worth reusing for any new reader:

- **Independent-oracle cross-check**: the L2SS decoder is validated against `l2ss-oracle.js`, a from-scratch transcription of a *different* original author's reference implementation. Both must agree pixel-for-pixel on every sprite in every style/IFF file - this is what caught that the two docs' RLE models, while described differently, are actually the same algorithm.
- **Visual PNG dump**: every reader was also sanity-checked by decoding real assets to PNG and eyeballing them (Medieval castle tiles, a full assembled level, the walking-lemming animation, skill-panel icons, etc.) before trusting the structural tests alone. Structural self-consistency can pass while the semantic interpretation is still wrong (see the L2BA/L2BI pointer conventions below, none of which matched the docs' stated formula) - rendering real art is what actually catches that.

`tools/index.html` + `tools/src/ui/` is a working inspector app: tabs for Styles (tiles/special-sprites/objects/preview-strip), Sprites (VLEMMS/IFF/pointer/icons/panel - the IFF list also includes `game/VSTYLE.DAT`, confirmed structurally identical to the 8-section IFF sprite format per `docs/lemmings_2_sprite_file_format_l2ss.txt`'s "same as map.iff" note, so it needed no new parser, just recognition), Levels (assembled terrain + header/skills/objects), Screens (full-screen backgrounds with resolved palettes), Scripts (`.GAL` bytecode disassembly), and Music (playable AdLib/digitized/PC-speaker/Tandy audio - see the Audio section below). Hover shows an index in the status line; click shows a hex dump or field breakdown in the right panel. **UI (2026-12-11 redesign)**: both pages share `tools/src/ui/theme.css` (design tokens, components) and `tools/src/ui/kit.js` (element builder `h()`, icons, toasts, popovers, modals, `ListBox` = filterable keyboard list, `Viewport` = pan/zoom pixel-art canvas with hover/selection boxes and hit-testing, WAV encoder); `tools/src/ui/names.js` has the tribe names/colours and the 52 skill names (L2.RKO's 13-byte table; skill id = PROCESS state). The inspector (`app.js`) keeps its state in the location hash (`#tab/item/view`, e.g. `#levels/LEVEL010.DAT`), so reloads and links land in place; keys 1-6 switch tabs, `/` filters, arrows move through the list, `+`/`-`/`0`/`G` zoom/fit/grid, `?` lists them. Styles animate objects (pieces where L2.RKO BuildObjectInstance puts them, `ui/levelview.js` `objectFrames` on `objectPieces`; map-flag pieces, graphics word 8000h, draw nothing), Sprites play VLEMMS animations, Levels render terrain + objects with a layers menu (incl. the collision mask) and link to the port (`?level=N`), Screens play `ARK.ANM`, Scripts link jump targets, Music is a track list (tunes render once through, up to where two or more channels' pattern lists jump back: `renderDriverTune` without `seconds`, the JS simulators' `untilLoop`; AdLib tunes render in `ui/music.worker.js`) with a waveform player, seek, loop and WAV/MIDI download. `manifest.js` enumerates assets via Vite's `import.meta.glob` (writing out the pattern+options as a literal at every call site - Vite statically analyzes the call and can't follow a variable, so this can't be factored into a helper function). Verified with a scripted Playwright pass over all tabs plus interactive hover/click: zero console errors, and every rendered asset checked visually. **Real bug found and fixed while wiring in `VSTYLE.DAT`**: the Sprites tab's VLEMMS/IFF render functions each do an async fetch before conditionally rebuilding their shared `#sprite-sub` DOM - switching the source dropdown while an earlier (slower, first-load) fetch was still in flight let that stale render's continuation clobber the newer one's DOM once it resolved. Fixed by having each render function re-check the dropdown's current value after its own fetch and bail out if superseded, rather than assuming it's still the active render.

One rendering finding worth knowing: `FRONTEND/SCREENS/AWARD.DAT` renders as grayscale even though `AWARD.IFF`'s palette id 1 has plenty of color (confirmed - other sprites decoded from the same palette are vividly colored). The screen only ever uses palette indices 32-46, which are genuinely neutral gray in that palette; this is very likely deliberate (a grayscale base image meant to be tinted per-tribe by swapping that index range at runtime), not a decode bug. Worth revisiting once the port actually needs to render this screen correctly.

## Level editor (`tools/editor/`)

`tools/editor/index.html` + `tools/src/editor/` (2026-12-11): builds levels the original DOS game loads. Start screen (New level with templates, open a shipped level, My levels in IndexedDB `l2-editor-docs` with autosave and thumbnails, import `.DAT`), workspace with palettes (the style's L2BE presets as stamps, tiles, animated objects, saved stamps), tools (stamp, erase, rectangle, flood fill, select/move/copy, eyedropper, objects, pan; foreground/background/steel), undo history, a settings panel (name with a live game-font preview, tribe, map size, time, release rate, skills), problems from `lib/levelmodel.js` `validateLevel` plus a deep check that runs the game's own setup in a worker (`deepcheck.js`). Test play writes the level as a game-file override (`ui/gamesource.js` `setOverride`; every page sees overrides first, `readOriginalGameFile` bypasses them) and opens `/tools/game/index.html?level=N&test=1`. Export: `LEVELnnn.DAT` (plain FORM, proven loadable by the original in `test/game/l2/custom-level.test.js`), a ZIP level pack or a patched game ZIP (`lib/zip.js` `writeZip`). Object placement in the editor follows BuildObjectInstance (`ui/levelview.js` `objectPieces`, checked against the setup's ObjList on all 124 levels in `test/editor/objectpieces.test.js`). The inspector's Levels tab has an Edit button (`#edit/<n>`).

## HTML/JS port (`tools/game/`)

The actual game port, as opposed to the inspector (`tools/src/ui/`) - see `docs/lemmings_2_html_port_plan.md` for the full scope/architecture/roadmap. **Phase 0 (static terrain+object rendering) is done.** Deliberately a separate tree from `tools/src/ui/` (per the plan's §4): `tools/src/game/engine/framebuffer.js`, `tools/src/game/world/{terrain,objects}.js`, `tools/src/game/main.js`, entry point at `tools/game/index.html` (`npm run dev` then open `/tools/game/index.html`). Tests in `tools/test/game/` (15 tests, real level/style files, no fixtures - same convention as `tools/test/`).

- **`Framebuffer`** (`engine/framebuffer.js`): an indexed-color pixel buffer plus an independently-settable 256-entry palette, matching the original's VGA Mode 13h back-buffer/DAC split (see the port plan's §5 for why this matters for palette-fade fidelity later). `toImageData` deliberately builds a plain `{width,height,data:Uint8ClampedArray}` object rather than calling `new ImageData(...)` directly, so it's unit-testable under plain Vitest/Node (no DOM globals) - only `blit()`, the browser-only entry point, constructs a real `ImageData`. This was a real fix during this session: the first version called `new ImageData()` inside `toImageData` and every test using it failed with `ReferenceError: ImageData is not defined` under Vitest's default Node environment.
- **`buildTerrain`** (`world/terrain.js`): builds a level's terrain into the Framebuffer plus a parallel `Uint8Array` collision mask, reusing `level.js`/`style.js` entirely as-is. The tile-resolution loop is a direct port of `tools/src/ui/app.js`'s already-validated `renderLevelTerrain` (same `terrainStride`-based grid walk, same "skip padding slots, skip palette-index-0 'air' pixels" rules) - **cross-checked pixel-for-pixel against that exact function for a real level (LEVEL010.DAT/Beach) with zero differences across all 246,272 pixels**, confirming the port is a faithful transcription, not a reinterpretation.
  - **Confirmed from the code (Phase C)**: only foreground terrain pieces (`rawModifier===0x0000`) are solid; background pieces (`0x4000`) are drawn but not solid. `VGA.RKO`'s `DrawPlaneMask` (code 0x79, test at 0xFC) skips background-flagged map entries when building PMASK, the collision bitmap, and background tiles are drawn only where PMASK is clear. Related, not yet in the port: flag `0x1000` = steel (undiggable), and a second terrain layer 0x1ECC bytes after the first supplies the pixels revealed when a background-flagged cell is dug - see the Phase C section of `docs/lemmings_2_exe_rko_analysis_plan.md`.
- **`drawLevelObjects`** (`world/objects.js`): resolves each level's `L2BO` placements through `style.js`'s existing `resolveObjectGraphics` and stamps the first animation frame onto the Framebuffer at the placement's real level position - genuinely new capability, not something the inspector's Levels tab ever did (it only ever listed object positions as text). Two assumptions are flagged as open in the code's doc comment (object placement's `objectId` indexes `style.objects` directly; a subentry's own `x`/`y` plus a special-sprite frame's `xOffset`/`yOffset` are added directly to the placement position) - both are structurally sound (zero errors across all 124 real levels, see `tools/test/game/objects.test.js`) and look visually correct (a beach umbrella, bucket, and lifebuoys all sit naturally on/near real terrain in LEVEL010 - see the Playwright screenshot from this session) but have **not** been cross-validated against a real screenshot (none exist in this repo) - flag to revisit if a future comparison shows objects positioned wrong.
- **Validation performed this session**: `npx vitest run` (full suite, 1456/1456 pass); a scripted Playwright pass loading `/tools/game/index.html`, selecting two real levels (LEVEL000 "Do You Remember?"/Classic, LEVEL010 "Quad Quirks on the Quay!"/Beach), confirming zero console errors, a real object count in the info panel, and that drag-to-pan actually shifts the rendered viewport; and the pixel-diff cross-check against the inspector's own terrain renderer described above.

**Phase D lemming logic (`tools/src/game/lemmings/`, tests in `tools/test/game/lemmings/`)**: faithful JS transcriptions of all of `PROCESS.RKO`'s lemming states (139), skill activations (139) and the routines the per-tick loop reaches, each compared with the original machine code in the emulator on thousands of seeded cases, plus an all-families `ProcessLemmings` integration run that matches the original byte for byte. The rest of PROCESS (InitProcess, InitALemming, chains, CheckCursor, DrawLemmSprites: family `top`), `L2.RKO`'s level setup from the real files (`tools/src/game/l2/`, all 124 levels byte-identical to the original) and `VGA.RKO`'s terrain edits (`tools/src/game/vga/`: PutBOBInBack/TakeBOBFromBack/PutPixelInBack) are transcribed and verified too; real levels run in lockstep with the original for 1000 ticks. `VGA.RKO`'s drawing (background, scrolling, palette, sprites, cursor, panel, text; `tools/src/game/vga/`, with a VGA hardware model and `image.js` `vgaToRgba`) and `L2.RKO`'s in-level frame loop (`tools/src/game/l2/mainloop.js` `runFrame`, 30,000 frames on 31 levels identical) are transcribed and verified as well. **A real level is playable in the browser** (`npm run dev`, open `/tools/game/index.html`, pick any of the 124 levels; `?level=N`, `?mode=static` for the Phase 0 viewer): `tools/src/game/play.js` + `playcore.js` + `platform/` run the transcribed setup, `runFrame` and VGA code at the original 70.086 Hz / 4 ticks per frame, and `test/game/playcore.test.js` checks the browser glue against the emulator frame by frame. The page's chrome is `tools/src/game/shell.js` (the player: 320x200 scaled fit/integer, 4:3 or square pixels, sharp/pixel/smooth filter, scanlines; window-wide mouse incl. edge scrolling and optional pointer lock; keys go to the game whenever it runs and no field/menu has focus - no click on the screen needed; a dock with pause/restart, counters, volume, sound card, display and speed (1/2/4x) options, screenshot, fullscreen, an info drawer; port-level pause when the tab is hidden), shared by `frontend/browser.js` (title-screen game, with a start card that also unlocks audio) and `play.js` (single level, with a level card and a level-over card: retry / next / levels); `tools/src/game/picker.js` is the visual level picker (thumbnails rendered with `world/`). Settings persist in localStorage `l2-port-settings`. **Port extras (2026-12-11)**: `input/touch.js` (tap = click, long press = right button, one-finger drag = cursor, two-finger drag = edge scroll), `input/gamepad.js` (stick = cursor, A/B = buttons, LB/RB = skills, RT = fast forward), `input/keymap.js` (rebinding of game keys and page hotkeys by id, localStorage `l2-port-keys`; keyboard layout US/German/auto: character keys are sent as the US key printing the same character, since the game's text entry converts scan codes with a US table); phone/tablet layout in `tools/game/index.html`. Single level (`play.js`): `savestate.js` (session.snapshot()/restore(): memory + VRAM as shared 4 KB pages, VGA registers, kernel slots; proven deterministic in `test/game/savestate.test.js`; IndexedDB slots `l2-port-states`), `replay.js` (per-frame input log, rewind timeline with checkpoints every 17 frames, replay codes for `?level=N&replay=CODE&frame=F&paused=1`, `.l2r` files), deep-link parameters `skill=`, `x=`/`y=`, `frame=`, `speed=`, `paused=1` (header of play.js); keys F9/F10 quick save/load, hold Backspace rewind, hold Tab fast forward, `.`/`,` frame step forward/back. Title-screen game (`frontend/browser.js`): start card with the game's own tribe map (`frontend/tribemap.js` runs MAP.GAL headlessly for a save slot; tribe hit areas from MAP.GAL's own test) and medals, save slots with SAVE.DAT export/import (`frontend/saveslots.js`, `saveui.js`), Tab / `.` as above. `debug.js` + `debug/model.js`: live overlays (PMASK terrain, steel, runtime trigger cells, lemming boxes and state names, HUD; toggle with Backquote) aligned with the displayed view origin even mid-scroll. The shell's extension points (`addHotkey`, `addPainter`, `addDockItem`, `input.*`, `holdSpeed`, `setKeyFilter`) are what these modules use. **The game now runs from the title screen** (2026-12-11): `tools/src/game/frontend/` (L2's ColdStart, menus, tribe map, level progression, medals, save/load, prefs, practice, endings; differential against the original ColdStart in the emulator), `tools/src/game/gal/runtime.js` + `tools/src/game/bobs256/` (GAL.RKO's runtime around the VM and BOBS256; all 26 scripts match the original tick by tick; the gal() contract per L2 call site is in `tools/src/game/gal/README.md`). Sound (`tools/src/game/platform/audio*.js`): the original ADLIB.BIN/SBLAST.BIN driver code runs in the x86 interpreter, synthesized in an AudioWorklet by a new OPL2 core; Sound Blaster samples from SBLAST.VOC; the driver contract is in `docs/lemmings_2_audio_driver_notes.md`'s last update. The inspector's Music tab now renders AdLib tunes/effects through this same path (`platform/audioOffline.js`, tunes named by use: tribe, title, ending, fanfares), not the older `lib/adlibPlayer.js` + `lib/opl2.js` approximation. It works on the original memory layout (see its README) and is the base the remaining states build on - see "Phase D" in `docs/lemmings_2_toolchain_and_decompilation_plan.md`. States are split into families (`states/<family>.js`, each registering only what `families.js` assigns it, so several people can work in parallel); the shared differential-test harness is `tools/test/game/lemmings/harness/` ("How to add a state" in the README). **`.GAL` VM** (`tools/src/game/gal/`, tests in `tools/test/game/gal/`): the full script interpreter and scheduler, verified opcode by opcode and by running all 26 real scripts in lockstep with the original; the inspector's `.GAL` disassembler (`tools/src/lib/gal.js`) now follows it. `world/terrain.js`'s collision mask is the Phase 0 approximation; the transcribed `TestTerrainBit`/PMASK layout is the authoritative one.

**DOSBox-X console-oracle investigation (started, real finding, still blocked)**: per the port plan's §13/§16, tried to use `L2.EXE`'s built-in debug console (`bind`/`call`/`lpublics`/`lnames`/`alias`/`avail`) as a live oracle under DOSBox-X (installed at `/opt/homebrew/bin/dosbox-x`). Concrete findings, worth keeping for the next attempt:
- `L2.EXE`'s own "usage" string is `call <public>` (singular, no further operand) - the console's `call` takes only a function/data name, **not arguments**. This rules out the plan's most optimistic scenario ("poke known state, call a state handler with controlled input, read back the result") - there's no way to pass parameters through the console's own syntax, and no `peek`/`poke`/memory-write command exists in the command list either.
- `BOOT.RKB` is auto-run with a **hardcoded filename** (confirmed independently in `docs/lemmings_2_exe_rko_analysis_plan.md`'s existing boot-sequence writeup) - it can't be overridden via a command-line argument to `L2.EXE`. To run custom console commands without triggering the real game's blocking graphical menu (`call coldstart`), you need a separate working copy of `L2.EXE` + the `.RKO` files with your own `BOOT.RKB` substituted in - confirmed working this session (a scratch copy, never touching the real repo files).
- The console has a real, interactive **`-- More? --` pager** for long output (e.g. `lnames`/`lpublics` across several bound modules) that waits for a genuine keypress via the BIOS keyboard, independent of whatever fed the console its commands (a script file's own lines do **not** satisfy this wait - confirmed, it's a separate input channel). Piping/redirecting `L2.EXE`'s own stdout to a file does **not** suppress or bypass the pager either (confirmed - the run still hangs identically with `> file` redirection in place).
- Getting past the pager therefore needs real keystroke injection into the DOSBox-X window. `osascript`'s `System Events keystroke` was tried and denied (`osascript is not allowed to send keystrokes`, error 1002) even after the user attempted to grant macOS Accessibility permission - the permission that actually needs to be enabled evidently isn't attributed to plain `osascript`/this shell's process the way a normal user session would show a one-time consent prompt. **Unresolved as of this session** - next attempt should either get the specific Accessibility entry actually toggled on for whatever process is really issuing the keystroke (check System Settings → Privacy & Security → Accessibility for an `osascript` or terminal-host entry, confirm it's the one being asked, not just present), or find a keystroke-injection path that doesn't route through macOS's `System Events` (e.g. a small native CGEvent-posting helper, or a DOSBox-X-side scripted input mechanism if one exists - none was found this session; `-printconf`/`-help` show no autotype/key-injection flag).
- A real screenshot was captured of `L2.EXE` running for real (boot banner "Lemmings 2 loading ... (c)1993 Psygnosis Ltd.", Expanded Memory Manager detection, free-memory report, sitting at the pager) - proof the console itself, `AUTORUN.RKO`'s boot-time memory snapshot, and the custom-`BOOT.RKB` approach all work end to end; only the pager keystroke is blocking full use.

**Update: a genuine breakthrough, via a completely different (and far more powerful) tool - `dosbox-mcp` driving `dosbox-automation`'s `dosbox_with_debugger` build.** This supersedes the DOSBox-X console-oracle attempt above rather than extending it - the console's `bind`/`call`/pager approach is no longer the plan (a real debugger makes it mostly unnecessary), though the findings above stay useful background. `dosbox-mcp` exposes a REST API (default `http://127.0.0.1:8386`, protocol 1.0, `mode: full`) with real breakpoints (`execute`/`interrupt`/`memory`), CPU register read/write, arbitrary guest-memory read/write, x86 port I/O, memory freezes, and - critically - `debug_map_set_base`/`debug_map_to_live`/`debug_map_to_ghidra`, which correlate a Ghidra static address with a live `segment:offset` once anchored at one known correspondence point (get the anchor's live `cs:eip` from `cpu_read_registers` while paused on it). This is a genuine live x86 debugger with Ghidra-address correlation, not just a linker console - a much stronger oracle than anything the port plan originally envisioned for §13/§15's PROCESS.RKO thin-evidence-states risk. Reference: `mcp__dosbox__bridge_help` lists all tools; `mcp__dosbox__session_info` gives the REST base URL + a curl example reading the token from `~/Library/Preferences/dosbox-automation/webserver/api_token` (needed for raw endpoints the MCP tools don't wrap, e.g. `GET /api/v1/video/frame` returns a raw 320x200 JPEG, distinct from the `screen_capture` MCP tool's own inline PNG).

Concrete results from the first real session with this tool, using the **actual, unmodified** `L2.EXE`/`.RKO`/`.RKB` files (the user mounted them at `C:\L2` in their own already-running `dosbox_with_debugger` instance - not a scratch copy this time):
- **The real game boots cleanly to the real main menu with zero manual intervention** - no driver-detection error prompts, no console pager hang (unlike the DOSBox-X session above; this is a different DOSBox build/config, and this run used the *real* `BOOT.RKB` - i.e. `call coldstart` - not a diagnostic script, so the earlier pager finding wasn't re-exercised here, not contradicted). `dosbox_status` confirmed `program: "L2"`, `running: true` throughout. A real screenshot of "Lemmings 2: The Tribes"'s actual title screen (Play/Map/Prefs/Intro/Practice/Load/Save/Exit buttons, real art) was captured via `screen_capture` - **the first genuine screenshot of the real game running anywhere in this project's history**, worth keeping as a reference the next time any menu-art/layout assumption needs a ground truth to check against.
- **Keyboard input via `input_key`/`input_type` works reliably at the emulator level** and, importantly, completely bypasses the macOS Accessibility/`osascript` blocker from the DOSBox-X attempt above, since it injects at the DOSBox layer directly rather than through OS-level automation. **The host is set to a German keyboard layout** (confirmed by the user), which `dosbox-automation`'s `keyboard_layout = auto` setting picks up, so `input_type`'s character-to-scancode mapping (seemingly US-layout-assumed) comes out wrong for a few characters - empirically confirmed this session by direct testing (type a character, read `screen_text`, compare): `/` requires `Shift+KBD_7` (not typeable directly via `input_type`), `y`\u2194`z` are swapped (typing `y` yields `z` and vice versa - classic QWERTY/QWERTZ swap), `"` yields `Ä`, and plain `-` and all other tested ASCII (letters other than y/z, digits, space) come through correctly. Worth a translation table if this comes up often; for one-off use, routing problem characters through `input_key`/`input_sequence` with the discovered substitute (e.g. `KBD_leftshift`+`KBD_7` for `/`) works.
- **This instance is the user's own long-running (27h+ uptime, real terminal tty) session**, already mid-use for a separate reverse-engineering project (Pushover, mounted at `C:`) - not a fresh instance spun up for this project. Manually issuing `MOUNT` commands for arbitrary host directories from here failed (`... isn't a directory or valid image file"` for every path tried, including trivial ones like `/tmp`) - most likely this build sandboxes/restricts host-filesystem mounts rather than a typing/layout issue (all the paths tried were confirmed correctly typed via the German-layout workaround above). The user resolved this by mounting the real `Lemm2` directory as `C:\L2` themselves through whatever mechanism actually works in their setup - **ask the user to mount rather than trying to `MOUNT` new host paths from here** if this comes up again.
- **Mouse input did not register with the game, and this is still unresolved.** `input_sequence`'s `mouse_move`/`mouse_button` events produced zero detectable change across multiple attempts (verified rigorously, not just eyeballed: pixel-diffed consecutive raw-JPEG frames from `GET /api/v1/video/frame` against a confirmed-zero-change true-idle baseline - clicks squarely on visible buttons like PLAY/INTRO produced no reaction at all), even though `cpu_read_registers` read twice in a row showed the same `cs:eip` but a changing `edx`, confirming the CPU genuinely is executing a tight poll loop, not frozen. A `KBD_down` press *did* produce a real, localized 424-pixel change (confirmed genuine against the zero-change idle baseline) concentrated in the top-left tree/logo area - but repeated `KBD_down` produced no visible menu-item highlight anywhere, so this doesn't look like real menu navigation, more likely an incidental idle-animation trigger. `L2.INI`'s `Input = 0` field (documented in this file's own "Runtime configuration" section as controlling input device selection) is a plausible lead - possibly the game is configured for a non-mouse input path - but not confirmed. **Explicitly parked at the user's request** ("good enough - stop here") rather than solved; real gameplay validation (reaching a level, watching real lemmings) is a good next-session goal, starting from investigating why mouse events aren't landing.

## Corrections to the docs

**Phase C of the decompilation (2026-12-10) named and documented every routine** and corrected more
findings recorded below (no sprite mirroring in `DrawSpriteShape`; the chain "tension" is the fan
force; GAL opcodes 8/9 are NoYield/Yield; the save file's tribe record is 10 per-level entries; the
kernel API register contracts). See "Phase C findings and corrections" at the top of
`docs/lemmings_2_exe_rko_analysis_plan.md`; it takes precedence over the Phase B section and the
prose in this file. **Phase B of the decompilation (2026-12-10) corrected several `.RKO` findings recorded below** (lemming-state
dispatch table location/size, `VGA.RKO` self-modifying code, `GAL.RKO`'s 6th opcode table and trap,
`CheckBackCollision`'s table size, the skill-name table, relocation bit 13) and found new ones (the
`ARK.ANM` player in `VGA.RKO`, a dead interactive console, an anti-tamper check, Amiga 68000 leftovers).
The list is in the "Phase B findings and corrections" section at the top of
`docs/lemmings_2_exe_rko_analysis_plan.md`, which takes precedence over the `.RKO` prose in this file.

Found while building and validating the tools against the real files — worth knowing before trusting the prose blindly:

- **`VLEMMS.DAT`'s FORM type tag is `L2VL`**, not `L2VG` as `lemmings_2_sprite_file_format_l2ss.txt` states. Verified directly from the file header.
- **`FONT.DAT` is 102 independently planar-encoded 16×11 blocks**, not one 1632×11 image. Decoding it as a single wide image (naively applying the planar formula across the whole file) produces garbage; decoding each glyph's 176-byte block on its own decodes to a correctly-ordered printable ASCII strip (`!` through `z`). Verified by visual PNG dump.
- **`ICONS.DAT` and `FONT.DAT` are not GSCM-compressed** — no magic bytes at offset 0, unlike every other `.DAT`/`.IFF` file in the tree.
- The L2SS sprite RLE decoder has two independently-authored descriptions in `docs/` (a byte-level state machine in `l2ss.cpp`/`l2ss.txt` Appendix A, and a cleaner nibble-command model in `Lemmings 2 File Formats.html`). Both were implemented and cross-validated to agree on every real sprite; the nibble model is what `tools/src/lib/l2ss.js` implements.
- **L2BA's width/height fields are tile-grid dimensions, not pixels** (e.g. `2x1` means 2 tiles wide, 1 tile tall - each frame's L2BF sprite-ID list has exactly `width*height` entries, arranged row-major like an L2BE preset). Not stated anywhere in the docs; found by cross-referencing real values.
- **Most of the style file's internal pointer conventions don't match what `docs/lemmings_2_style_file_format_l2gfx.txt` states**, and were instead reverse-engineered by testing hypotheses against every real style file. The docs describe one correction formula ("twice the entryID has to be added") and imply it's used throughout; in reality there are three different conventions in the same file:
  - **L2BA → L2BF** frame offsets: the *cumulative payload byte count* of preceding L2BF entries (i.e. as if L2BF's own 2-byte size-prefixes didn't exist) - this one matches the docs' description, applied correctly.
  - **L2BI → L2BA** and **L2SI → L2SA**: a flat `+2`, not a per-entry-index correction.
  - **L2SA → L2SF**: also a flat `+2` (L2SF entries are fixed 6 bytes each, so this just lands on a `(offset-2)/6`-th entry).
  - **L2SF → L2SS**: the same cumulative-payload-sum scheme as L2BA→L2BF, but resolving to an L2SS entry *index* rather than a byte offset - mirrors `l2ssOffsets` in `lemmings_2_sprite_file_format_l2ss.cpp`'s `drawStuff`.
  All four were verified with zero mismatches across all 12 style files before being implemented in `style.js`.
- **`POINTER.DAT` is plain planar data (18 independent 16x16 blocks, like `FONT.DAT`'s glyphs), not the L2SS RLE "Raw Format"** despite living next to `ICONS.DAT`/`PANEL.DAT` in the docs' discussion. Its decompressed size (4608 bytes) is exactly `18*16*16` with nothing left over.
- **`ICONS.DAT` and the RLE tail of `PANEL.DAT` (from `0x1590`) have no documented per-frame width/height anywhere** - the "Raw Format" write-up describes the pointer table and a 4-byte frame header but the actual pixel dimensions were apparently meant to be hardcoded per-file by whoever's reading it (see the `RAW_X`/`RAW_Y` constants in `lemmings_2_sprite_file_format_l2ss.cpp`, which are literally placeholder guesses in that tool). `raw.js` instead infers each frame's bounding box from the decoded pixels themselves (`decodeSpriteAutoSize` in `l2ss.js`) - the RLE stream's own newline commands are enough to recover width/height without needing an external table.
- **The "Raw Format" doc's claimed leading "number of entries" field doesn't exist.** The pointer table starts immediately at the format's base offset with no count field; the frame count must be supplied externally (`0x36` for `ICONS.DAT`, `0x1A` for `PANEL.DAT`'s tail - from the `RAW_AMOUNT` constants in `l2ss.cpp`). Confirmed against `ICONS.DAT`: its first stored pointer is exactly `2 * 0x36`, i.e. the byte length of a headerless 0x36-entry pointer table.
- **A level's L2MP terrain array's actual row stride is `tilesPerLine + 2`, not `tilesPerLine`.** `tilesPerLine` (the documented value at L2MH `0x0068`) is the *visible* playfield width; Appendix C's "+1 unused column each left and right to the actual field" turns out to mean that padding column is baked into the stored row width, not extra space outside it. Reconstructing the grid at stride `tilesPerLine` scatters real terrain into disconnected fragments - this shipped as a bug in the inspector and was caught by a user comparing the render against a real screenshot of LEVEL000 ("Do You Remember?"): the actual level has ornate connected columns and an archway; the buggy render showed small scattered striped fragments. Confirmed as `tilesPerLine + 2` by a spatial-adjacency measure across all 124 levels (it peaks sharply and exclusively at that stride) and by visually matching the corrected render to the reference screenshot pixel-for-pixel. `level.js` exposes this as `terrainStride`; use it (not `tilesPerLine`) for any 2D reconstruction of `terrain`. `tools/test/level.test.js` has a regression test asserting the adjacency measure never regresses back below the `tilesPerLine`-only baseline.

## Compression

Many files are compressed with the **GSCM** scheme (magic bytes `GSCM` at offset 0). Files that are not compressed begin with `FORM` instead. Both forms can appear in the same context.

The compression algorithm is documented in `docs/Lemmings 2 File Formats.html` (GuyPerfect). In brief:

- Each **chunk** has a 256-symbol dictionary, initialized to identity, then patched by a `(SymbolList, SymbolValuesA, SymbolValuesB)` triple that concatenates symbols.
- Data bytes are symbol indexes; their expansions are written to output sequentially.
- Decompressing is required before interpreting any `FORM`/section structure in those files.

Community tool: **Mindless' lem2zip** — decompress a file before applying any of the format documentation below.

## Container format (FORM/IFF)

All structured data files share an IFF-style outer wrapper:

```
Offset  Size  Field
0x00    4     "FORM"
0x04    4     total file size − 8  (big-endian)
0x08    4     type tag (e.g. "L2LV", "L2VG")
```

Followed by zero or more sections:

```
0x00  4   section tag
0x04  4   section data size  (big-endian)
0x08  N   section data
```

Integer endianness inside sections varies per field — the docs are precise about each one.

## Level files (`LEVELS/LEVEL*.DAT`) — type `L2LV`

Four sections in order: `L2LH` (header), `L2MH` (map header), `L2MP` (terrain tiles), `L2BO` (objects). Full layout in `docs/lemmings_2_level_file_format.txt`.

Key details:
- Level name at `0x0014–0x002b` (L2LH)
- Terrain tiles: 1971 entries × 4 bytes, **two big-endian words** (corrected 2026-12-11 from VGA.RKO's DrawPlaneMask; the doc's little-endian "modifier" reading missed every background and steel cell): flags (`4000h` background = drawn, not solid; `1000h` steel; `0FC0h` collision index) and tile word (low 10 bits = tile id, `1800h` trigger class). Every cell without `4000h` is solid, steel included. Only the map's `cols x rows` cells are used (`lib/level.js` `MAP_SIZES`); `buildTerrain`'s mask equals the game's PMASK on all 124 levels (`test/game/terrain.test.js`)
- Objects: 64 entries × 10 bytes; fields include position, horizontal/vertical extension counts
- Style index (12 tribes, 0–11): `0x0066` in L2MH is the effective one; the value at `0x0048` in L2LH has no in-game effect
- Map width controlled by a tile-arrangement code (0–6 → 80/64/50/40/32/24/20 tiles/line) - but that's the *visible* width; the terrain array's actual row stride is 2 wider (see "Corrections to the docs")
- **Writing levels**: `serializeLevel` (byte-identical round trip of all 124 files) writes a plain FORM file, which the original loads (LOAD.RKO only decompresses files starting with `GSCM`); proven in the emulator by `tools/test/game/l2/custom-level.test.js`, including a level built from nothing (`lib/levelmodel.js`: `createEmptyLevel`, `validateLevel` with the game's limits) running in lockstep with the original.

## Style/graphics files (`STYLES/*.DAT`) — type `L2VG`

Twelve tribe-specific graphics packs (Classic, Beach, Cavelems, Circus, Egyptian, Highland, Medieval, Outdoor, Polar, Shadow, Space, Sports). Twelve sections; key ones:

| Tag   | Contents |
|-------|----------|
| L2CL  | 128-entry RGB palette (4× scaled bytes) |
| L2BL  | 16×8 px sprites (128 bytes/sprite, interleaved pixel layout) |
| L2BE  | Terrain tile arrangements (sprite-ID grids) |
| L2BI/L2BA/L2BF | Animation frame pointer hierarchy for objects |
| L2OB  | Object metadata: type, trigger areas, interaction types, sound IDs |
| L2SS/L2SF/L2SA/L2SI | Special-object sprite & animation system |
| L2BS  | 2×1 px preview sprites |

Full section layout and pixel-interleaving formula in `docs/lemmings_2_style_file_format_l2gfx.txt`.

## Sprite/lemming animation files — `L2SS` format

Used by `VLEMMS.DAT` (lemming animations), `INTERN.DAT`, `MASKS.DAT`, `ICONS.DAT`, `PANEL.DAT`, and all `GFXIFFS/*.IFF` files. Three sub-formats exist:

- **Uncompressed IFF** (`.iff` files) — 8 sections including palette (L2PD/L2PI) and text (L2TM/L2TI)
- **Stripped** (`intern.dat`, `masks.dat`) — same as IFF but without the last four sections; palette must be supplied externally
- **Raw** (`icons.dat`, `panel.dat`) — framelist at start, no FORM wrapper; `panel.dat` raw data starts at `0x1590`
- **VLEMMS** — `FORM`/`L2VL` with `LM??` sections (hex-numbered), one per lemming animation

Pixel layer encoding (L2SS): pixels at x-positions `4n+0`, `4n+1`, `4n+2`, `4n+3` are stored in separate layers. A definition-byte scheme controls run/skip/linebreak; `0xFF` ends a layer. Full definition-byte table in `docs/lemmings_2_sprite_file_format_l2ss.txt` Appendix A.

## Bitmap screens

Background screens (320×200), fonts, and UI elements use a plain bitmap layout — no FORM header. Pixel storage order: all `x≡0 (mod 4)` pixels first, then `x≡1`, `x≡2`, `x≡3`. Sizes and palette sources for every file are listed in `docs/lemmings_2_bitmap_file_format_l2bitmap.txt`.

## Save file format

`SAVE.DAT` is 0xFD8 bytes: 8 slot names of 25 bytes at 0x000, then 8 slots of 0x1E2 (482) bytes from 0xC8. Each slot is 120 records of {u16 saved, u16 medal} indexed by tribe*10+level, then a u16 current tribe (1 in an empty slot). Medal values: 0=none, 1=bronze, 2=silver, 3=gold. **Corrected 2026-12-11 against a file the original wrote** (`tools/src/lib/save.js`, now validated): `docs/lemmings_2_save_file_format.txt` has byte-sized fields and data from 0xC7; the fields are 16-bit words, data starts at 0xC8, and its "40-byte tribe record" is the 10 per-level records. Bytes after a name's terminating zero can be leftovers. `L2.RKO` never writes `L2.INI` (the port saves prefs as an extension).

## Audio (`MUSIC/*.BIN`, `SBLAST.VOC`)

Not passive song data — each `.BIN` file is a small resident **x86 real-mode driver binary** the game calls
into directly (single entry point, service number in `AH`, dispatched through a jump table). `ADLIB.BIN` is
now mapped essentially end-to-end via live Ghidra disassembly: all 16 `AH` jump-table entries (detect,
reset, load-tune, tick, stop, enable, get-status, set-master-volume, 5 mailbox accessors, **trigger SFX**,
stop-SFX), the full per-voice tracker byte-stream format (note-on, duration-prefix, and all 12 real entries
of the `>=0x80` special-command table — loop, stop, hold, transpose x2, instrument-select, volume, tempo
change, pitch-bend, stream-jump), a register-exact 11-byte music-instrument record, and a register-exact
SFX record format triggered via `AH=14` (the piece that was actually blocking a decoder — it turned out to
live outside `AH 0-8` entirely). AdLib output is genuine OPL2 register I/O at the standard port `0x388`,
including a proper key-off-before-key-on retrigger sequence. The tracker format's shape was predicted in
advance by cross-referencing `lemmings/docs/` (see below) and confirmed directly against the disassembly
— including several spots where raw disassembly caught real behavior (operand-byte counts, operator-offset
labeling) the decompiler's pseudocode had obscured or where an earlier pass of the notes had it backwards.
The SFX record format is also fully mapped register-exact (21 bytes: a 10-byte header — duration, base
pitch, signed pitch-bend delta, direction, retrigger/arpeggio rates — plus 11 bytes of direct OPL2
register data), and its per-tick service routine confirms the driver supports **two** independent SFX
voices ("channel A"/"channel B"), each with its own fully-mapped trigger routine (`0x0A7C`/`0x0B46` —
found by disassembling the previously-unexamined gap right after channel A's trigger returns; the two are
byte-for-byte mirrors of each other, differing only in which OPL2 channel's registers they write). Channel
B's trigger is provably **never called from anywhere in `ADLIB.BIN`**: an exhaustive instruction-level scan
(every near call/jump and every indirect call/jump, at every one of the file's 31826 byte offsets, via
Ghidra script execution) found zero references to it, closing the question for this file — the only
remaining place a trigger could live is the game's own code (a `.RKO` overlay module, not `L2.EXE` itself —
see "Executable / RKO module system" below), calling into a hardcoded offset directly (unconfirmed, not
investigated). This is in-progress original reverse-engineering, not a
third-party doc — see `docs/lemmings_2_audio_driver_notes.md` for the full write-up and remaining open
items (whether the SFX envelope's live-volume-glide mechanism is ever actually exercised; the real
game-side tick rate driving `AH=3`). **`tools/` now has a working decoder and player for
`MUSIC/ADLIB.BIN`**: `tools/src/lib/adlibDriver.js` decodes the song table, tracker byte-stream,
instrument table, and SFX table (register-exact, re-confirmed directly from `ADLIB.BIN`'s
disassembly this pass — closing the previously-open "instrument table base/stride" question, and
correcting an operator-context labeling error in the docs above); `tools/src/lib/opl2.js` is a
self-contained software OPL2 synth implementing `lemmings/docs/SOUND_FORMAT_ADLIB.md` §10's
approximate model; `tools/src/lib/adlibPlayer.js` renders a full song or SFX to PCM. The inspector's
"Music" tab plays real songs/SFX in the browser. Known simplifications: master volume is fixed at
the song-load default, and SFX playback fires its trigger's register writes once rather than
simulating the per-tick retrigger/glide/arpeggio service loop — see the docs file's "Update" section
for the full derivation. **`MUSIC/SBLAST.VOC` is also decoded** — despite its header appearing not to
match the standard Creative Voice File format, it's just a 512-byte index table (80 real entries,
offsets relative to the first embedded file) sitting in front of 80 completely standard, unmodified
VOC files (79 short digitized SFX/voice clips + one longer, paced multi-block clip, likely a
fanfare). `tools/src/lib/voc.js` decodes it (exact PCM, no synthesis needed); the Music tab plays
these clips too. **`MUSIC/SBLAST.BIN` and `MUSIC/BEEP.BIN` are also decoded.** `SBLAST.BIN` turned out
to have no music/tracker capability of its own (its `AH=2`/`AH=3` are stub `RET`s) — it's purely a
Sound Blaster DSP trigger that takes a caller-supplied far pointer straight into one of
`SBLAST.VOC`'s embedded VOC files (register-exact cross-confirmation of `voc.js`'s own decode logic,
from the driver-code side); no JS implementation was needed since `voc.js` already plays these exactly
via Web Audio. `BEEP.BIN` (PC speaker) is a near-exact structural mirror of `ADLIB.BIN`'s tracker
architecture driving one square-wave voice via the PIT — fully decoded and implemented
(`tools/src/lib/beepDriver.js`/`beepPlayer.js`, wired into the Music tab), with only one background
song in the shipped file. **`MUSIC/TANDY.BIN` is also fully decoded and implemented** — the Tandy/PCjr
3-voice-PSG (SN76489-compatible) driver, structurally a scaled-up `BEEP.BIN` (4 voices - 3 square-wave
tone channels + 1 noise channel - instead of 1), with the same tracker-stream shape and a directly
analogous pitch table, register format confirmed via the driver's own "silence all channels" constants
(`tools/src/lib/tandyDriver.js`/`tandyPlayer.js`, wired into the Music tab; real per-note volume
envelopes weren't traced, so playback uses fixed max volume). **`MUSIC/ROLAND.BIN` is now fully
decoded**, including its tracker byte-stream (same shape as `ADLIB.BIN`'s — `<0x80` note-on, a
14-entry special-command table, `>=0xE0` duration prefix with the identical `(byte+0x21)&0xFF`
formula). Confirmed this driver genuinely targets the **Roland MT-32** specifically (not generic GM):
`AH=2` sends a real, correctly-checksummed Roland DT1 SysEx message (`F0 41 10 16 12 10 00 16 64 76
F7` — model ID `0x16` = MT-32, address `0x100016` = Master Volume). Note-on emits an explicit Note Off
for the channel's previous note first (MIDI's answer to `ADLIB.BIN`'s OPL2 key-on retrigger safety),
and correctly skips global transpose on the percussion channel (a real, deliberate check in the
driver's own code) since transposing a GM drum-map note would silently pick the wrong drum sound.
Since real MT-32 playback needs sample-based instrument synthesis — a fundamentally different, much
larger deliverable than the register-level software chips built for the other three drivers — this one
ships as a **Standard MIDI File exporter** instead of an in-browser synth:
`tools/src/lib/rolandDriver.js` decodes to a MIDI event stream, the new general-purpose (not
Roland-specific) `tools/src/lib/midiFile.js` writes a real `.mid` file, and the Music tab's "Export
.mid" button downloads it — playable in any external MIDI player/synth. **The four `INTRO*.BIN`
files (`INTRORL`/`INTROAD`/`INTROTY`/`INTROBP`) are decoded too** — confirmed to be the exact same
compiled driver code as their main counterparts, just repacked with a single song to fit a much
smaller file, so no new synthesis code was needed, only a `songTableBase`/`songCount` override (each
driver module exports the right values as `INTRO`). One real gotcha caught along the way: two of the
four preserve their pitch table at the *same address* as the main driver, but `INTROTY.BIN`'s is
genuinely relocated (same table contents, different address) — assuming otherwise produced silent
notes rather than a helpful error, since the lookup landed on unrelated data instead of throwing. See
`docs/lemmings_2_audio_driver_notes.md`'s "Update" sections for the full derivations.

The Lemmings 1 project's `docs/` (user-provided, not in this repository: `lemmings/docs/` in https://github.com/VorticonCmdr/lemmings - `SOUND_FORMAT.md`, `SOUND_FORMAT_ADLIB.md`, `SOUND_FORMAT_PCSPEAKER.md`, `music-engine-naming.md`; references below as `lemmings/docs/...`) documents the original 1991 DOS
Lemmings' Tandy/AdLib/PC-speaker drivers in exceptional depth, including a validated from-scratch JS
renderer and byte-exact OPL2 chip tables extracted from an independent third-party reimplementation. Same
driver vendor lineage as Lemmings 2's, not the same binary — treat it as a hypothesis source and as
directly-reusable OPL2 hardware documentation (its §10-11), not as a drop-in spec for this game's files.

**Update from `L2.RKO` tracing**: the game-side callers of `ADLIB.BIN`'s `AH=14` "trigger SFX" service are
now identified — `L2.RKO` exports `PlayFX`/`PlayTune`/`IntroPlayFX`/`FanFare`. `PlayFX` calls through a
cached driver-entry pointer (set up elsewhere, not yet traced) with `AH=0xe` for the AdLib path, and — new
finding — also calls `AH=0xe` through a **second, distinct** cached pointer for a Sound Blaster/digitized
(`SBLAST.VOC`) path, meaning both drivers are triggered with the same `AH=14` service-number convention.
This doesn't resolve the channel-B question above: only one call site into the AdLib pointer exists in
`PlayFX`, so channel A/B selection most likely happens inside `ADLIB.BIN`'s own `AH=14` handler rather than
via a second external call — but since `.RKO` cross-module call targets are relocated at runtime bind time
(not fixed static offsets), `L2.RKO`'s code can't statically confirm or rule out a direct hardcoded-offset
call into channel B from anywhere else. Still open. See `docs/lemmings_2_exe_rko_analysis_plan.md`'s
`L2.RKO` section for the full trace.

**Update: a real on-disk-format-to-runtime connection confirmed.** `L2.RKO`'s `FXNumber` mailbox has a
per-level-object producer (`ScanBlockRecordsAndQueueFX`) whose queued sound-effect value is now confirmed,
byte-exact, to be a verbatim runtime copy of `STYLES/*.DAT`'s `L2OB` object header field documented at offset
`0x12-0x13` ("sound effect ID") in `docs/lemmings_2_style_file_format_l2gfx.txt` - traced through
`CreateObjectList`'s object-list builder, which copies 16 bytes of each `L2OB` header verbatim into a runtime
record whose byte offsets line up with the documented `L2OB` layout exactly once the copy's 4-byte skip is
accounted for. Confirms the mechanism is "every N ticks (N from `L2OB`'s own type-specific data), play the
sound baked into that same `L2OB` entry" - a genuine, previously-unconfirmed link between a file format this
project already fully documented and its exact executable-side consumer. See
`docs/lemmings_2_exe_rko_analysis_plan.md`'s Phase 3 audio-trigger paragraph for the full byte-offset
derivation.

## Executable / `.RKO` module system

`L2.EXE` (17KB) is **not the game** — it's a module-loading kernel with a full interactive debug console
built in (`bind`/`call`/`lpublics`/`lnames`/`alias`/`avail`, all present in the retail binary's own string
table). Actual game logic lives in eight separate `.RKO` overlay modules in `game/`
(`AUTORUN`/`TEXT`/`BOBS256`/`LOAD`/`GAL`/`VGA`/`PROCESS`/`L2`.RKO), bound by name at startup per
`BOOT.RKB`/`EDITOR.RKB` (plain-text console scripts also in `game/`). The real game entry point is
`L2.RKO`'s exported `ColdStart`, invoked via `BOOT.RKB`'s `call coldstart` after all modules are bound.
`GAL.RKO` (exports include `LoadSpriteFrames`, `gal`) is very likely the interpreter for
`FRONTEND/SCRIPTS/*.GAL` below. This is in-progress original reverse-engineering, not a third-party doc —
see `docs/lemmings_2_exe_rko_analysis_plan.md` for the full recon and a phased analysis plan (crack the
`.RKO` container format → map the kernel → import each module into Ghidra → cross-module synthesis).

The `.RKO` container format is **fully cracked and independently validated** — every field of the 16-byte
header, both relocation record formats (name-based, for cross-module import resolution; and simple
structural fixups), and the complete on-disk layout are confirmed by disassembling `L2.EXE`'s own
`BindModule` end to end (21 functions, all located and named in the shared Ghidra project). Validated by a
formula that predicts all 8 real `.RKO` files' exact byte size with zero discrepancy on any of them.
Imports unresolved at bind time don't error — they chain onto a pending-fixup list and get patched in
retroactively once a module providing them is later bound, a genuine deferred/incremental linker (this is
why `TEXT.RKO` can import `BOBFontDraw` even though `BOBS256.RKO` binds *after* it per `EDITOR.RKB`'s
order). A second, independent implementation lives in `tools/src/lib/rko.js` (parses the header, name
table, export/import split, and both relocation formats), tested against all 8 real files in
`tools/test/rko.test.js`. Module code disassembly: `TEXT.RKO` (`PrintText`), `AUTORUN.RKO` (`AutoRun`/
`AutoClose`/`ErrorHandler`), and `LOAD.RKO` (all 9 exports — a complete file-cache subsystem: 100-slot
in-memory cache, DOS-8.3-sized basename keys, and GSCM-aware open/read/seek — that cross-validates both
`tools/src/lib/gscm.js` and `tools/src/lib/iff.js` against real game code: `OpenFile` checks the `"GSCM"`
magic exactly as `gscm.js` documents, and `ParseIFF` checks the `"FORM"` tag exactly as `iff.js` documents)
are fully done. `BOBS256.RKO` (the sprite/"Blitter OBject" system) is **also fully done — all 18 exports**:
a pooled fixed-handle object lifecycle across 4 pool types (bitmap/world/routine/font — every single
`*Close` export across all four is a confirmed genuine no-op, objects are only ever bulk-reset), the core
VGA planar blitter (real Graphics Controller register programming, Mode register bit 6 = 256-color mode,
driving a 4-color-plane copy loop with `/4` planar byte addressing — the same interleaving
`tools/src/lib/planar.js` documents for on-disk tile/font data, now confirmed as the runtime VGA addressing
scheme too), a pluggable-callback rendering system (`BOBRoutineOpen`/`BOBRoutineDraw` — objects carry 3
overridable function pointers, defaulting to the standard blit), a self-contained text renderer
(`BOBFontDraw`, the very function `TEXT.RKO`'s `PrintText` calls into for BOB-buffer rendering), and a
Cohen-Sutherland-clipped Bresenham line drawer (`BOBLineDraw`) sharing the same VGA register setup as the
rectangle blitter. `VGA.RKO` (70 exports — by far the largest module) is **function-export-complete: all
56 function exports traced** (the other 14 exports are shared global-state data, also labeled) — the real
VGA Mode-X unchaining sequence is confirmed (`SetMode`/`GALSetMode` — the actual register pokes, Sequencer
register 4 "Chain-4" bit cleared etc., that make `BOBS256.RKO`'s planar blitter valid at the hardware
level), `DrawChar`/`DrawMChar` (the two functions `TEXT.RKO`'s `PrintText` imports for its direct-VGA
path), the terrain-tile rendering system — `DrawBlock` (resolves a level object's tile type through
two chained lookup tables, the runtime analog of `STYLES/*.DAT`'s L2BE→L2BL resolution
`tools/src/lib/style.js` documents), `AnimateBlockObject`/`Dn` (drives the animated terrain objects the
L2BA/L2BI/L2BF pointer chains describe on disk), and `DrawPlaneMask` (likely the destructible-terrain
dig-mask, not yet cross-checked against `PROCESS.RKO`) — the sprite/lemming immediate-mode draw queue:
`ResetBOBLst`/`AddBOB`/`DrawBOBs` (a per-frame queue-clear/append/flush cycle; `AddBOB` optionally
auto-advances a sprite's animation frame as part of queueing it — mechanically why a lemming's walk cycle
just animates by being drawn each tick) and `DrawLemmings` (iterates the `Lemmings` array directly);
`AnimateSpriteObject`/`Dn` share the exact frame-table-resolution logic `AddBOB` uses, matching
`tools/src/lib/vlemms.js`'s documented animation-frame-chain format — `DrawSpriteShape` (the real
per-pixel sprite renderer `DrawBOBs` calls, implementing a genuine 4-way orientation-remapping table
system for sprite mirroring, e.g. reusing one sprite sheet for both walk directions) — and
`SetLevelColours` (loads the level palette, with a real NTSC-luminance-weighted grayscale conversion path
for mono-monitor support — a strong candidate mechanism for the `AWARD.DAT` grayscale finding noted
above) — the complete mouse-cursor subsystem: `DrawCursor`/`CursorON`/`CursorOFF` (edge-clipped
save/restore-under-cursor rendering, gated by a shared visibility-persistence counter) and three
interchangeable cursor-shape selectors (`MakeCursorFan`/`MakeCursorBox`/`MakeCursorCross`), plus a bonus
find in the same export cluster: `DrawDebug`, a shipped developer-instrumentation HUD that prints seven raw
engine values directly to the screen — and, confirmed this pass, **the destructible/buildable-terrain
back-buffer system**: `DrawBackBlock`/`DrawABackBlock` (the back-buffer counterparts of `DrawBlock`,
triggering copy-on-write when a shared style tile is first modified), `PutPixelInBack` (the single-pixel
terrain-edit primitive, backed by a per-level "unique block" free-slot allocator set up in
`PrepareForDraw`), and `PutBOBInBack`/`TakeBOBFromBack` (burn/erase a sprite's silhouette into the terrain
— Builder staircases becoming solid ground; Digger/Basher/Miner/Bomber craters — via internal helpers
`BurnSpriteIntoBack`/`DigSpriteFromBack`, which run a nibble-command run/skip decoder four times, once per
pixel-plane, that is the same L2SS pixel-layer "definition byte" scheme `tools/src/lib/l2ss.js` already
implements for on-disk sprites — confirming the game reuses one sprite RLE codec at runtime for terrain
edits rather than a separate routine). `ViewPlaneMask` is a second shipped debug tool (alongside
`DrawDebug`) that blits this exact per-cell terrain mask to the screen for inspection, directly confirming
`DrawPlaneMask`'s earlier "likely the dig-mask" hypothesis. Also confirmed: the **palette-fade / double-
buffer / VRAM-clear utility cluster** — `FadePalette` (a fade-in/fade-out/crossfade state machine gated on
the `fFade` export's bit flags, ramping a working palette buffer by ±4/call toward black, full brightness,
or a newly-loaded `LevelPalette`, then uploading via `SetVGACols`, the shared low-level VGA DAC-programming
primitive), `CycleOutline` (a small separate palette color-cycling effect consistent with an animated
selection-outline color), `ClearVRAM` (zeroes the full 256KB planar VRAM window in one pass via the
Enable-Set/Reset Graphics Controller trick), `WaitBlank` (despite the name, just three `XCHG`-style
double-buffer pointer swaps — the page-flip housekeeping half of a vsync wait, not the wait itself),
`ReSetMode` (a confirmed genuine no-op), and `DrawFillPixels` (a batched/deferred queue of up to 320
pending single-pixel terrain writes, resolved through the same tile-type tables `DrawBlock`/
`PutPixelInBack` use — a plausible explosion/debris-scatter mechanism) — and the **panel/HUD/scroll-engine
cluster that closed out the module's function exports**: `DrawPanel` (the skill-icon panel's three-path
redraw state machine — full/text-only/incremental), `DrawSelected`/`DrawText`/`DTGetVal`/`DrawIconText`/
`DrawMapSize`/`ClearPanel` (the panel's text and icon rendering primitives), `DrawPointList` (a chain-code
line tracer that tests each plotted point against the terrain-presence bitmap `PutPixelInBack` maintains),
`DrawExpPoints` (an explosion/debris particle-scatter effect), `SetScroll` (confirms `ScreenYTable` is the
per-scanline row-address table, rebuilt on every scroll) and `ReplaceBack` (the actual back-buffer
content-shift engine `SetScroll`'s offset feeds into) — and, most surprising, `DrawBottomStrip`/
`DrawTopStrip`/`DrawLeftStrip`/`DrawRightStrip`, which turned out not to draw pixels at all but to be
**self-modifying-code patchers** that overwrite `DrawPointList`'s own instruction bytes with edge-specific
constants depending on which viewport edge just scrolled into view, reusing one routine for all four
directions. **[SUPERSEDED by Phase B: no self-modifying code exists - the strips write tile-redraw maps
in the shared chunk at 0x38AE/0x3E1E, which only coincide numerically with `DrawPointList`'s code
offset. See the Phase B section of `docs/lemmings_2_exe_rko_analysis_plan.md`.]** Plus `DO_THE_ANIM`, a one-off full-screen wipe/transition effect cycling VGA raster-op registers
over 99 frames. **All 56 of `VGA.RKO`'s function exports are now traced**; the other 14 exports (`SCREEN`,
`MAP`, `CURSOR`, `BIOS`, `DRAW`, `fFade`, `LevelPalette`, `ScreenYTable`, `Lemmings`, `SpriteShapeSeg`,
`BlockDataSeg`, `BackBlockList`, `wBlockAlloc`, `wMaxUniqueBlock`) are shared global-state variables, not
functions, and are labeled in Ghidra for readability.

**Update (Phase 3): found `TEXT.RKO`'s only caller anywhere, inside `DrawText`'s own dispatch machinery.**
`DrawText` calls `DrawTextDispatchChangedFields` (was `FUN_0000_3e99`), which walks a 12-bit changed-field
mask through a 12-entry function-pointer table: slots 0-7 go to `DrawPanelField_ViaDTGetValIconText` (this
module's own numeric-readout path via `DTGetVal`/`DrawIconText`), slots 8-11 go to a newly-created 9-byte
wrapper `DrawPanelField_ViaTextRkoPrintText` whose entire job is a relocation-confirmed far call into
`TEXT.RKO`'s `PrintText` (the decompiler wrongly shows it calling this module's own `AnimateBlockObject` -
the classic `0000:0000`-placeholder misattribution, since that function happens to occupy this program's own
address 0). This lines up with `L2.RKO`'s 12-entry debug-text cluster (`DTmain_txt`/`DTin_txt`/`DTout_txt`/
`DTtime_txt` - 4 free-form fields, plus `DT_icon1..8` - 8 icon fields): `TEXT.RKO` very likely renders the
panel's proportional free-form text (level name, timer, counts), while this module's own primitives handle
the fixed-icon numeric overlays. `GAL.RKO` (6 exports, much smaller) is started: its
entry point `gal` and about a dozen internal helpers are traced. **Methodology note**: `GAL.RKO` has an
unusually high import ratio (22 imports in a 9284-byte module), and every un-relocated `CALLF`/`JMPF` in
the raw file shows a literal `0000:0000` target - so Ghidra's decompiler renders *every one* as a call to
the same synthetic stub, and once that stub got a real name, unrelated calls inherited it in the
pseudocode. A first pass took this at face value and wrongly described several functions as calling
`ResetSharedState` repeatedly; the fix was cross-referencing each call site's file offset against the
`.RKO`'s relocation table (same technique the container-format section above documents) to find the real
resolved import per call - now corrected in Ghidra and the docs. Real findings: `ResetSharedState` (zeroes
the `ProcessArray`/`BobArray` data exports, sets the mouse cursor's range via `INT 0x33`) is called by `gal`
exactly once, not four times as first read. `InitLevelSession` (the level/session bootstrap - opens a font
resource via raw DOS I/O, sets up the session's BOB object-pool, conditionally loads a level's tribe style
via `LoadStyle`, snapshots the live VGA palette) installs **`VBlankISR`** as a genuine hardware-vsync-driven
interrupt handler (via the imported `SetVBInterrupt`), which turned out to call **`FlipDisplayStartAddress`**
- a *true hardware page flip*, not a blit: it reprograms the VGA CRTC's Start Address High/Low registers
directly (via the classic two-byte `OUT DX,AX` index/data trick) so the CRTC scans out a different part of
VRAM, changing the displayed page with zero pixel copying - the first confirmed case in this analysis of a
module driving its own timing off real hardware interrupts rather than polling the main loop, and a
distinct fourth VGA technique alongside `BOBS256.RKO`'s latch blit, `VGA.RKO`'s Sequencer Map-Mask writes,
and the DAC-programming path. `ProcessBobArray`'s real per-entry work lives in `ProcessBobArrayEntries`,
which runs a small delayed-load state machine (`AdvanceBobEntryTimer` counts an entry down before
promoting it to "ready to load"; `AttachLoadedResourceToBobEntry` wires the loaded resource's pointer back
onto the entry after `LoadIndexedResourceFile` loads it) and also implements a genuine Escape-key abort
exit - checking a cached keyboard scancode each entry and setting a global abort flag that `gal`'s tail
reports back to its caller. All 3 loader exports are understood: `LoadStyle` (resolves a tribe/style name
and zeroes an 11-field style-context record before delegating the load), and the matched pair
`LoadSpriteShapes`/`LoadSpriteFrames` (very likely what feeds `VGA.RKO`'s `SpriteShapeSeg`-based sprite
rendering). **The module's hypothesized `.GAL` script-bytecode interpreter is now confirmed**:
`ExecuteGalOpcode` (the module's largest function by a wide margin, called once per type-4 BOB entry per
tick) is a genuine fetch-decode-dispatch bytecode VM - fetches one opcode byte, remaps it through a
256-byte `XLAT` table, then dispatches via a computed jump through a ~128-slot handler table. Two opcode
handlers were decoded concretely: a WAIT/YIELD primitive (sets the flag that makes `ProcessBobArrayEntries`
re-process the same entry next tick instead of advancing) and a COMPARE primitive (tri-state
less/equal/greater against a script-stream immediate, presumably feeding a conditional branch). This is
genuinely the `FRONTEND/SCRIPTS/*.GAL` interpreter, executing one bytecode instruction per active script
per tick - the Escape-to-abort exit found alongside it now reads as exactly what you'd expect from a
script-driven cutscene/sequence player.

**Update: the opcode table is 16 slots, not ~128, and 15 of them are now decoded.** The "256-byte XLAT
table" is really just `2*(opcode>>4)` for every input byte - it collapses all 256 opcodes into 16 buckets by
their own upper nibble, and each handler independently re-extracts the *lower* nibble as a register index
into a 16-slot array - a compact `(op<<4)|register` bytecode. Decoded: indexed load/store into a per-session
context table, a slot-immediate constant load, a no-op, two comparison variants (slot-vs-slot and
slot-vs-immediate, tri-state result), the full add/sub/mul/div arithmetic tetrad over slot pairs, the
already-known wait/resume pair now pinned to exact addresses, a "call a kernel-registered routine by an
embedded NUL-terminated name" opcode (its `CALLF` is relocation-confirmed to `L2.EXE`'s own `CheckPublic`),
and - the most surprising find - an opcode that installs a custom keyboard interrupt handler via real `INT
0x21` `AH=0x35`/`AH=0x25` calls. One opcode bucket (`0xF_`) turned out to be a second-level dispatch to 16
more "extended" opcodes, only one of which (a relative jump) was decoded this pass. See
`docs/lemmings_2_exe_rko_analysis_plan.md`'s `GAL.RKO` "Fourth pass" for the full opcode-by-opcode writeup.

**Update: all 16 extended sub-opcodes are now resolved.** They add a subroutine call/return primitive (a
5-deep script call stack), the four conditional branches consuming the Compare opcodes' result (equal/
not-equal/less/greater - the previously-open loose end), pooled-record claim/configure opcodes, an id-priority
list manager, mouse cursor range/position control via direct `INT 0x33` calls, two calls into this module's
own previously-unreached internal helpers, and - the headline find - an opcode that makes a relocation-
confirmed far call straight into `BOBS256.RKO`'s exported `BOBWorldOpen`, letting a `.GAL` script spawn a new
BOB pool object directly. One handler (`0xFF`) turned out to be a THIRD level of opcode dispatch through yet
another, entirely unread jump table - the VM goes at least 3 levels deep. See
`docs/lemmings_2_exe_rko_analysis_plan.md`'s `GAL.RKO` "Fifth pass" for the full writeup.

**Update: the third-level table is now fully read, and a FOURTH nesting level was found.** Only 7 of its 16
sub-indices are real (9 alias to the shared trap target every level of this VM falls back to); 6 form a
bitwise/unary ALU family - XOR/AND/OR/SHL/SHR/NEG over three script-supplied slot operands, structurally
mirroring the primary bucket's arithmetic tetrad one level deeper. The 7th (sub-index 15) is itself not a
leaf: it dispatches through a brand-new 4th jump table (16 more entries, 13 real), of which only one example
was decoded (writes a script byte into a field of the same "current record" pointer two fifth-pass opcodes
already write other fields of). The 4th table's remaining 12 real entries are completely unstarted - a new
frontier, not a wrapped-up loose end. See `docs/lemmings_2_exe_rko_analysis_plan.md`'s `GAL.RKO` "Sixth pass"
for the full writeup. `L2.RKO` is started too - see its own paragraph below.

**Update: the 4th-level table is fully decoded, a FIFTH nesting level was found, and the long-open cursor-
advancement question is finally resolved.** All 12 previously-undecoded 4th-level handlers are now named:
notably a dynamic-offset load/store pair mirroring the primary bucket's indexed load/store (one level
deeper, same "family repeats itself" pattern as the 3rd level's ALU sextet), and a claim/activate/release
lifecycle for the pooled-record system assembled from handlers found across three separate passes. One
handler (sub-index 15) is itself not a leaf either - it dispatches through a **5th** jump table at
`CS:0xDBF` (7 of 16 slots real), completely undecoded, a new frontier. Most importantly: checked whether
even the *simplest possible* opcode handler (primary-bucket `LoadIndexed`) writes the script cursor back to
`[BP+1]` before returning - it doesn't, which settles that this was never a deep-nesting-specific quirk.
The real mechanism, found at `ExecuteGalOpcode`'s one and only call site (`ProcessBobArrayEntries`, `0x044d`):
the caller unconditionally does `ADD word ptr [BP+1], 3` after every call, regardless of which opcode ran.
**Every `.GAL` instruction is exactly 3 bytes wide by convention, enforced by the caller, not tracked by any
handler** - which is also why the relative-jump/call opcodes specifically target `[BP+1]` directly rather
than relying on `SI`: that's the only way to escape the caller's blind `+3`. See
`docs/lemmings_2_exe_rko_analysis_plan.md`'s `GAL.RKO` "Seventh pass" for the full writeup.

**Update: the 5th-level table (`CS:0xDBF`) is decoded, a 6th level found, and depth-chasing deliberately
stopped there.** All 7 real handlers: three more "configure current record" variants (one notably storing a
raw pointer to the VM's own on-stack slot-register array into the record, not just a value); a headline
find - a per-record-type table lookup at `[0x1dc8]` that's relocation-confirmed to hold `LOAD.RKO`'s
`ParseIFF` as one entry, i.e. a genuine loader-callback table, echoing `ProcessBobArrayEntries`' delayed-load
machinery; a relocation-confirmed direct far call into `BOBS256.RKO`'s `BOBDraw`; and a mode-flag setter. One
handler isn't a leaf and reaches a 6th table at `CS:0xF01` (real, mostly-distinct entries) - but since the
index reaching it is always fixed at 15 on this path, only one of its 16 slots is actually exercised here,
and that slot is a simple two-flag-reset leaf. Chasing stopped at this point deliberately: every remaining
handler was a variant of an already-understood family, not new VM structure. See `docs/lemmings_2_exe_rko_analysis_plan.md`'s `GAL.RKO` "Eighth pass" for the full writeup.

**Update (Phase 3 cross-module synthesis): `L2.RKO`'s `StartNewGame` does NOT call `InitLevelSession`
directly** - confirmed structurally impossible (`InitLevelSession` is absent from `L2.RKO`'s full 86-entry
import list). `InitLevelSession` is instead called unconditionally from inside `GAL.RKO`'s own `gal` entry
point, which `L2.RKO` calls from 13 separate relocation-confirmed sites scattered across small helper
functions, not from `StartNewGame`'s one-time setup. Session init is therefore a side effect of whichever
code path invokes `gal`, not a direct call from level-start code - and since it fires on every `gal()`
call rather than a gated first-call check, "session" may be a slight misnomer for what it resets. Also
resolved: `TEXT.RKO`'s `PrintText` (previously an untraced import) has exactly one caller anywhere - see
`VGA.RKO`'s paragraph above for the mechanism.

`PROCESS.RKO` (49208 bytes, by far the largest code blob of any module - 2.5x `VGA.RKO`'s) is "the game" in
the everyday sense, the lemming AI/physics tick. Its core exports are done: `InitProcess` (level startup -
scans the imported `ObjList` for entrance hatches, builds the spawn table, resets `TotalReleased`/
`TotalHome`/`TotalIn`/`fNuke`, computes level/screen clipping bounds from the imported `MAP` fields);
`InitALemming` (despite the name, the release-valve scheduler and lemming spawner, not a per-lemming field
initializer - decrements `CurrentLemDelay` each tick and, when it hits zero, allocates the next lemming
record at `TotalReleased*0x42`, the first literal confirmation of the **66-byte lemming record stride**
already inferred from `VGA.RKO`'s `DrawLemmings`/`AddBOB`); `ProcessLemmings` (the master per-tick scheduler
- walks every lemming slot and dispatches each active one through a jump table indexed by its own state
field, the concrete mechanism behind per-lemming skill/action behavior, tracking finished lemmings into
`TotalIn`); and `DrawLemmSprites` (the render-side counterpart, dispatching on each lemming's animation-frame
field to the imported `AddBOB` - queuing the main sprite - plus, for a few specific states, `DrawPointList`
or `DrawExpPoints`).

**A real bug caught and fixed along the way**: `PROCESS.RKO` is the first module with more than 32 total
names (59), and decoding `DrawLemmSprites` initially produced nonsense - every distinct cross-module call
appeared to resolve to the same unrelated export. Root cause: `tools/src/lib/rko.js`'s name-based
relocation reader used a 5-bit name-table index (0-31); the real field is 6 bits (0-63). Every module up
through `GAL.RKO` happens to have fewer than 32 total names, so this never surfaced before. Fixed in
`tools/src/lib/rko.js` (doc comment and mask both corrected) with a new regression test in
`tools/test/rko.test.js` asserting `PROCESS.RKO`'s relocations resolve to real names like `AddBOB`/
`DrawPointList`/`MAP` beyond the old 32-entry boundary - re-decoded cleanly afterward with zero
discrepancies.

**The per-lemming-state dispatch table is now fully mapped**: `ProcessLemmings` indexes a jump table at
shared offset `0x29a` (labeled `LemmStateDispatchTable`) **[SUPERSEDED by Phase B: the table is in the
CODE blob at 0x29A (`cs:[bx+29Ah]`) and has 139 entries, states 0-138; 64-138 are internal states]** -
**all 54 states have a named, commented Ghidra function**, not just state 0. State 0 (`LemmStateWalk`, the state every newly-spawned lemming starts in) -
probes the ground ahead via `ProbeTerrainHeight` and either continues, auto-steps over a small ledge, or
reverses direction at a wall too tall (with a "just reversed" flag preventing oscillation). `ProbeTerrainHeight`
reads the `PMASK` export - **the exact same destructible-terrain 1bpp presence bitmap `VGA.RKO`'s
`PutPixelInBack`/`BurnSpriteIntoBack`/`DigSpriteFromBack` write** - confirming the game's own physics
collision and the renderer's destructible-terrain system share one underlying data structure, not two
independent copies. Two shared infrastructure functions were also named: `TestTerrainBit` (the low-level
PMASK bit-test primitive nearly every state calls) and `TransitionLemmState` (the shared "commit a pending
state change" trampoline almost every state calls when its action finishes or aborts, via two small
CODE-resident jump tables distinct from `LemmStateDispatchTable` itself). The clearest concrete finding
among the other 49 states is a verified (via name-relocation lookup, not decompiler guesswork) terrain-
editing skill cluster - some states call the imported `PutBOBInBack` (terrain-adding), others
`TakeBOBFromBack` (terrain-removing) - alongside two genuinely novel movement mechanics with no skill name
assigned yet: an 8-direction, per-direction-function-pointer navigator (the single largest state handler in
the module) and a smooth ~360-unit angular-stepping arc mover. Matching Lemmings 2's actual tribe-specific
skill roster (Walker/Faller/Builder/Digger/Basher/Miner/Bomber/Floater plus tribe-specific skills) onto
these ~50 now-behaviorally-described states was deliberately not forced and remains open. 3 dispatch-table
entries (23/35/36) permanently resist `create_function` - "entryPoint may not be created on defined data"
persists even after explicitly clearing the byte to `undefined1`, and no tool in this session's Ghidra MCP
toolset can split/rebound a function body or force-undefine a stuck code unit - so all three are documented
via a plain label + hand-decoded disassembly comment at their true entry address instead of a real Ghidra
function. 2 more (`LemmState22CyclicPhaseDispatch`/`LemmState34FrameCycleMotion`) did get function objects
but with badly corrupted auto-computed bodies (each absorbed most of the surrounding module) because both
end in an indirect `JMP` through a local jump table Ghidra can't statically resolve - their plate comments
give the real, hand-verified extent and warn not to trust `get_function_by_address`/`decompile_function` for
either address. **`PROCESS.RKO`'s `Chain`/`CheckCursor` export cluster is now fully traced too**:
`ResetChains`/`ChainInit`/`ProcessChains`/`ChainRelease` turn out to be a genuine 5-slot rope/pendulum
physics simulator - `ProcessChains` walks each active chain's segments through angle-delta and x/y-delta
lookup tables (a sine/cosine substitute) with a 5-entry smoothing history, writing results to an external
segment-position array almost certainly consumed by `AddBOB`/`DrawPointList` to render a swinging rope;
`ChainRelease` detaches lemmings from a torn-down chain via a newly-named `ApplyChainReleaseImpulse` (clamps
a launch velocity) then `TransitionLemmState`. `CheckCursor` turned out to be the confirmed source of the
`InitProcess`-misattribution bug seen elsewhere in this module - all three of its decompiled "`InitProcess()`"
calls are actually literal-`0000:0000`-unresolved imports that reloc-table cross-referencing resolves to
VGA.RKO's `MakeCursorCross`/`CheckBackCollision`/`MakeCursorBox`; its real job (via newly-named
`FindLemmingsUnderCursor` and `TryApplySkillAtCursor`) is picking the cursor shape and applying the selected
skill to whichever lemming the mouse is over. `RuleTable` is confirmed data (a small rule-constant word
array), not the misclassified 1-byte function stub it first appeared as. See
`docs/lemmings_2_exe_rko_analysis_plan.md`'s `PROCESS.RKO` subsection for the full 54-state table, every
handler's plate comment, and what's still open (`FUN_0000_9b81`'s tension source, several internal helper
clusters).

**Update: the tribe-specific skill-name matching flagged above as deliberately not forced is now attempted.**
`L2.RKO` turns out to embed the game's own real skill-name list as plain ASCII data (52 names, `WALKER`
through `BLOCKER` - see `L2.RKO`'s paragraph below), and its index lines up with `PROCESS.RKO`'s dispatch-
table state numbers at multiple independently-verified points (exact match at state 0=`WALKER`; the
terrain-editing cluster's 7 states landing exactly on `BUILDER`/`PLANTER`/`SCOOPER`/`DIGGER`/`EXPLODER`/
`STOMPER`/`FLAME THROWER`; and, most tellingly, states 3/47/48 sharing one physical handler and landing
exactly on `FILLER`/`SAND POURER`/`GLUE POURER` - three tribe-reskins of the identical "fill a gap"
mechanic). Of the 54 states, 11 are now CONFIRMED (relocation evidence + semantic fit), 8 more are HIGH
confidence, most of the rest land at MEDIUM (index-alignment plausible, thin behavioral evidence), and a
handful are flagged as genuine DISCREPANCIES where the documented behavior doesn't fit the index-predicted
skill (states 11/12 = `KAYAK`/`SWIMMER` read as generic fall physics, not water skills; state 43 = `JET PACK`
reads as ground-hugging movement, not flight). The two previously-novel unmatched mechanics resolved nicely:
`LemmState25DirectionalNavigate` (the 8-direction navigator) = `MAGNO BOOTER` (magnetic boots, walk any
surface), and `LemmState32ArcMove` (the arc mover) = `POLE VAULTER`. 8 of the most airtight matches were
renamed in Ghidra; the rest got the matched name appended to their plate comments. See
`docs/lemmings_2_exe_rko_analysis_plan.md`'s `PROCESS.RKO` "Sixth pass" for the full 54-row table with
confidence levels and rationale.

**Update: the index-alignment hypothesis above is now directly PROVEN, not inferred, for 51 of 54 states.**
`TransitionLemmState`'s own skill-activation jump table (CS:0x7c15, indexed by the raw value
`TryApplySkillAtCursor` passes through from `IconsType`) was disassembled almost end-to-end: every one of 51
checked entries executes `MOV word ptr [SI+0x10], N` where N is that entry's own index - selecting skill N
sets the lemming's state field to literally N, with zero counterexamples, often behind a semantically
appropriate precondition gate (Kayak/Swimmer gated on water/status checks, Shimmier gated on a "must already
be hanging" sentinel state, Archer/Laser Blaster/Roper gated on ammo-style cooldown flags). This resolves
every previously-flagged DISCREPANCY and LOW-confidence case to CONFIRMED: `KAYAK`/`SWIMMER` (states 11/12 -
the water semantics live in the activation gate, not the per-tick physics), `JET PACK` (state 43 - index
mapping proven correct; whether Lemmings 2's Jet Pack is actually a ground-skimming thruster is the
remaining open question, not which handler owns it), `MINER`/`SKIER`/`SHIMMIER` (states 21/30/44). 7 functions
were renamed accordingly. See `docs/lemmings_2_exe_rko_analysis_plan.md`'s "Eighth pass" for the full
trampoline survey, plus two logged process mistakes (a mis-targeted rename that hit a thunk stub instead of
the real function, and a `set_plate_comment` overwrite that briefly lost 7 functions' original analysis
before being reconstructed) - both caught and fixed within the same pass.

`L2.RKO` (96 exports - by far the largest surface of any module - 87 imports, 18698-byte code blob) is the
top-level orchestrator, now three tracing passes in (~28 of 96 exports done): its import list is a roll
call of nearly every other module's headline exports (`InitVGA`/`ClearVRAM`/`SetMode`/`DrawTheBack`/
`FadePalette` from `VGA.RKO`; `InitProcess`/`ProcessLemmings`/`InitALemming`/`DrawLemmSprites` from
`PROCESS.RKO`; `gal` from `GAL.RKO`; `OpenFile`/`ReadBytes`/`ParseIFF` from `LOAD.RKO`), confirming
architecturally what `BOOT.RKB`'s `call coldstart` already implied. `ColdStart` (export offset 0, hit the
same `decompile_function`-can't-handle-address-0 bug as `GAL.RKO`'s `ResetSharedState` and `PROCESS.RKO`'s
`InitProcess`, worked around with `disassemble_function`) is traced as the frontend/menu dispatcher: BIOS
text-mode setup, a BIOS-Data-Area CRT-port probe deriving the CRTC index/status port pair (classic MDA/
CGA/EGA/VGA autodetection), VGA mode 0x13 setup, then a `GetString`-driven input loop switched over literal
codes to dispatch `StartNewGame` or various menu/exit screens - this loop **is** the main menu. `StartNewGame`
(offset 0x244) and `MainLoop` (offset 0x3ea) turned out to be **one physical function**, not two - `MainLoop`
is a re-entrant label mid-body (no `RET` separates them): `StartNewGame` does one-time level setup
(re-installs the VBlank ISR, calls `LevelInit`/`LoadLevel`/`CreateObjectList`/`LoadLemmings`/`LoadStyle`)
then falls straight into the frame-tick body labeled `MainLoop` (wait for vblank, `MoveScreen`/`DrawStrips`/
`GetInputButtons` every frame, end-of-level check, skill-panel and pause/quit handling). `LevelInit`/
`LoadLevel`/`CreateObjectList`/`LoadStyle`/`LoadLemmings` are traced at a first-pass level; **`LoadLemmings`
is the headline finding** - it builds each animation's resource name byte-by-byte as `"LM"` plus two
hex-digit characters, a direct executable-side confirmation of `VLEMMS.DAT`'s `LM??` IFF section-tag
convention (previously only documented from the file-format side).

The second pass traced the full input-handling and panel/icon-hit-test layer: `SetKInterrupt`/
`ReSetKInterrupt` (install/restore this module's own INT 09h keyboard ISR), two genuinely independent
text-entry editors `GetString` (main menu, blinking cursor, redraw callback) and `GetInput` (simpler
per-field editor), `SetVBInterrupt` (the setter `GAL.RKO`'s `InitLevelSession` calls to register its
`VBlankISR`), the `GetCoords`/`GetInputButtons` mouse producer/consumer pair (also driving a screen-mode-10
char-wheel picker UI), `SetSensitivity`/`SetJoyValue` (mouse/joystick setup), and `CheckIcons` (the
panel-side counterpart to `PROCESS.RKO`'s `CheckCursor` lemming-hit-test).

The third pass traced the screen/scroll-engine cluster (`SwapBuffers`/`DrawStrips`/`MoveScreen`/
`CheckBackCollision`/`AnimateObject`/`CreateSmallMap`) and the audio-trigger cluster (`PlayTune`/`PlayFX`/
`IntroPlayFX`/`FanFare`) - see the Audio section above for `PlayFX`'s confirmed `AH=0xe` SFX-trigger call
into `ADLIB.BIN` and the still-open channel-B question. It also root-caused and fixed a real bug: several
`CALLF 0000:0000` sites had been resolving via relocation to names the export table elsewhere describes as
plain data (`ObjY`, `SpriteSize`, `MaxBlockAlloc`, etc.), not functions. This was the same relocation-mask
bug class already fixed once for `PROCESS.RKO` (5-bit → 6-bit name-index field), one bit further this time:
`L2.RKO` has 183 total names (96 exports + 87 imports), needing a full 8 bits to address, not the 6 bits
that sufficed for `PROCESS.RKO`'s 59 names - under the 6-bit mask, real indices ≥64 silently aliased down to
`index mod 64`, landing on this module's own low-index data exports exactly as observed. Fixed in
`tools/src/lib/rko.js` by widening the mask from `0x3f` to `0xff` in `readNameRelocs`, with a new regression
test in `tools/test/rko.test.js` asserting resolution beyond the 64-entry boundary; a full re-scan resolves
all 211 of `L2.RKO`'s previously-unrelocated `CALLF` sites to real, contextually sound imports with zero
remaining mismatches (this also retroactively resolves the first pass's `ColdStart`/`StartNewGame`/
`LoadLevel`/`LoadStyle`/`LoadLemmings` call sites, though their plate comments haven't individually been
re-annotated yet). See `docs/lemmings_2_exe_rko_analysis_plan.md`'s `L2.RKO` section for the full write-up.

**A fourth pass then closed out L2.RKO's entire code-export surface.** Dumping the module's real export
table via `tools/src/lib/rko.js`'s `parseRko` directly against the on-disk file (rather than reading it off
Ghidra's function list) settled the actual remaining scope precisely: of L2.RKO's 96 exports, only 33 are
CODE - the other 63 are plain DATA exports (globals/tables like `Keys`/`FillTable`/`PANEL`/`DT_icon1..8`/
`ObjX`/`ObjY`), not functions. 28 of the 33 code exports were already traced across the first three passes,
leaving exactly 5: `RestartGame`, `MLOut`, `SetUpMapTable`, `GetCollision`, `GetPureCollision` - all now
traced. `RestartGame` and `MLOut` turned out to be two more re-entrant labels inside the same
`StartNewGame`/`MainLoop` control-flow blob (xref-confirmed, same dual conditional-jump/call reference
pattern as `MainLoop`) - `MLOut` tears the level down back to the frontend menu, `RestartGame` reloads the
level and jumps back into the middle of `StartNewGame`'s own setup code. `SetUpMapTable`, `GetCollision`,
and `GetPureCollision` turned out to be a matched set: `SetUpMapTable` builds a row/column collision-lookup
table once per level load, and `GetCollision`/`GetPureCollision` both read it (raw record word vs. a
decoded classification bitfield, respectively). Also named the previously-flagged internal helpers:
`MoveScreen`'s 4 scroll-step locals, `PlayFX`'s Sound-Blaster sample-copy-and-trigger helper,
`CreateSmallMap`'s ASCII-digit formatter and a confirmed no-op, and the joystick gameport wait primitive.
One structure was investigated but left open this pass: `CheckBackCollision`'s jump table is real data whose
bytes Ghidra mis-disassembled as code, which also corrupted the next function's boundary - the ~15 addresses
read this pass turned out to be wrong (see the fifth-pass correction below). With this, **L2.RKO's entire
code-export surface (33/96) is traced**; only data-export labeling and a few peripheral locals remained, now
that `PROCESS.RKO` is also considered fully resolved at the architecture/export level (see its paragraph
above).

**A fifth pass re-derived `CheckBackCollision`'s jump table correctly**, from its own disassembly operand
rather than nearby memory that turned out to be a different structure: the real table has only **5 distinct
handlers** plus a shared no-op (not ~15) - a matched DEC/INC counter pair, a "dual-counter" DEC/INC variant,
and `CheckBackCollisionHandler_ChainRelease`, which makes a relocation-confirmed cross-module call straight
into `PROCESS.RKO`'s `ChainRelease`, tying `L2.RKO`'s back-collision handling directly to the rope/chain
physics system. Data-export labeling was attempted but found genuinely blocked, not just skipped: all 63
data exports live in the shared chunk, which hasn't been imported into Ghidra as its own memory region for
any module yet - a real scope gap, not oversight. See `docs/lemmings_2_exe_rko_analysis_plan.md`'s `L2.RKO`
section ("Fourth pass" and "Fifth pass") for the full write-up.

**A sixth pass closed that gap.** `L2.RKO`'s shared chunk is now its own imported Ghidra program,
`L2_RKO_shared.bin` (same technique applied to `VGA.RKO`'s 14 shared globals too, as `VGA_RKO_shared.bin` -
this now works for any module). All 63 of `L2.RKO`'s data exports are labeled. Headline find: `IconVals` is
baked on-disk as the literal identity sequence `[0,1,2,3,4,5,6,7,...]` - the default panel-icon-slot-to-
global-skill-ID mapping, directly corroborating `PROCESS.RKO`'s `IconsType` translation layer. Right after
it, `PANEL`/`DTmain_txt`/`DTin_txt`/`DTout_txt`/`DTtime_txt`/`DT_icon1..8` form matched debug-text records
(position word + null-terminated ASCII placeholder) - very likely the actual buffers `VGA.RKO`'s
`DTGetVal`/`DrawIconText`/`DrawDebug` render, tying two modules' independently-documented mechanics
together. See `docs/lemmings_2_exe_rko_analysis_plan.md`'s `L2.RKO` "Sixth pass" for the full cluster
breakdown.

## Frontend and intro data

- `FRONTEND/GFXIFFS/` — IFF sprite/animation files for menu screens
- `FRONTEND/SCREENS/` — 320×200 bitmap backgrounds
- `FRONTEND/SCRIPTS/*.GAL` — binary engine scripts (format not documented here; see "Executable / `.RKO`
  module system" above — `GAL.RKO` is the likely interpreter)
- `INTRODAT/` — same structure for the intro/cutscene sequences
- `ARK.ANM` (`game/` root) — **solved (2026-12-10) from the game's own player**, `VGA.RKO`'s `DO_THE_ANIM`
  (only caller: `L2.RKO` 0x0BFC, right after a check over all 12 tribes' records - so most likely the
  end-of-game animation, not the intro). No header: a 768-byte 6-bit VGA palette used as-is, then 1 key
  frame + 99 delta frames, each 4 Mode-X plane streams of exactly 16,000 bytes with a small RLE opcode set
  (run / literal / keep, plus a word-length extended form); "keep" is zero-fill in the key frame and
  copy-previous-frame in deltas. Decoding consumes all 187,860 bytes exactly. The frames show a
  pre-rendered sunset: a lemming rises away in a hot-air balloon, then a small figure walks across the
  hills. `tools/src/lib/anm.js` implements it (`decodeAnmFrames` for all frames); full spec with
  instruction-offset evidence in `docs/lemmings_2_anm_format_notes.md`. **Open:** the picture only
  fills the left 160 of 320 columns (the right half is black in the data itself, and the sun is cut at
  the edge); nothing in the routine enables pixel doubling, so how it actually appears on screen needs
  a runtime check.

## Runtime configuration

`L2.INI` controls sound card selection, input device, and boot/bios timing. The game writes this file on exit.
