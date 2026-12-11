# Lemmings 2 HTML/JS port — plan

**Goal, as stated by the user:** port the game to HTML/JS, using the *original* game data files,
with gameplay that's as truthful as possible to the DOS original. Intro/end cutscene sequences are
explicitly out of scope. The main menu must be present and usable.

This document is the detailed plan requested — scope, architecture, phased roadmap, and an honest
accounting of what's already solved vs. what remains genuinely open. It's written to be read once
up front and then used as a working reference during implementation, the same way
`docs/lemmings_2_exe_rko_analysis_plan.md` has served the reverse-engineering work so far.

## 1. Scope

**In scope:**
- Main menu (level/tribe selection, options as far as they affect gameplay), using real menu
  assets (`FRONTEND/SCREENS`, `FRONTEND/GFXIFFS`, `PANEL.DAT`, `ICONS.DAT`, `FONT.DAT`).
- All 124 levels, all 12 tribes, real terrain/object/sprite data straight from `STYLES/*.DAT` and
  `LEVELS/LEVEL*.DAT` — no placeholder art, no reimplemented level geometry.
- Faithful lemming physics/AI: walking, falling, all skills, destructible terrain, object
  interactions (traps, exits, teleporters, switches, etc.), win/lose conditions, timer, release
  rate.
- Music and sound effects, using the real `MUSIC/*` driver data, played through the already-built
  in-browser synths.
- A save/progress system (medals, tribes unlocked) modeled on the documented save format.

**Explicitly out of scope (per the user):**
- `INTRODAT/` cutscene playback and the `.GAL` scripts that drive it.
- `ARK.ANM` (the likely intro-background asset) — its remaining open question (palette semantics)
  is now moot for this project; it doesn't block the port.
- Anything under `docs/lemmings_2_exe_rko_analysis_plan.md` that's `L2.EXE`'s debug console,
  `AUTORUN.RKO`, or other non-gameplay scaffolding.

**Deliberately deferred, not abandoned:**
- Perfect audio timbre fidelity for Roland/MT-32 (no real MT-32 exists in-browser; see §6).
- The last ~3 permanently-unresolved `PROCESS.RKO` dispatch-table entries and a handful of
  MEDIUM-confidence skill/state mappings — implement from best current evidence, flag clearly in
  code, and refine only if real gameplay comparison (§13) turns up a mismatch.

## 2. Guiding principles

1. **The existing `tools/src/lib/*.js` readers are the data layer, unchanged.** Every format the
   port needs (styles, levels, sprites, palettes, terrain, objects, lemming animations, panel/icon
   raw graphics, audio driver data) is already parsed, tested against the real files, and visually
   validated. The port consumes these modules; it does not reparse anything from scratch.
2. **Reuse before reinvent.** The OPL2 synth (`opl2.js`/`adlibPlayer.js`), PSG synth
   (`tandyDriver.js`/`tandyPlayer.js`), PC-speaker synth (`beepDriver.js`/`beepPlayer.js`), the L2SS
   RLE codec (`l2ss.js`, already confirmed to be the same codec the game reuses at runtime for
   terrain burns), and the GAL disassembler (`gal.js`) all transfer directly into the port.
3. **Ground every physics/AI decision in the `.RKO` reverse-engineering, not in guesswork or in
   "how Lemmings 1 did it."** `docs/lemmings_2_exe_rko_analysis_plan.md`'s `PROCESS.RKO` section is
   the spec. Where it's silent, say so in the code and pick the most conservative interpretation
   consistent with confirmed neighboring behavior — don't invent gameplay.
4. **Validate the way this project always has**: visual comparison against real rendered output,
   structural/byte-level tests against real files, and — new for this phase — behavioral comparison
   against the real DOS game running in an emulator, since gameplay correctness can't be checked by
   staring at a single decoded asset the way a sprite or tile can.
5. **No shortcuts that break truthfulness.** No simplified physics, no invented skills, no
   "close enough" terrain collision. If something can't be made faithful yet, it should be visibly
   marked as approximate (a debug flag, a code comment, a TODO with the confidence level from the
   RKO notes) rather than silently simplified.

## 3. Inventory — what already exists and what it gives the port for free

| Area | Existing module(s) | Port-readiness |
|---|---|---|
| Byte reading | `reader.js` | Done, reusable as-is |
| GSCM decompression | `gscm.js` | Done |
| FORM/IFF container walking | `iff.js` | Done |
| Planar pixel reorder | `planar.js` | Done |
| L2SS sprite RLE codec | `l2ss.js` | Done — **also the runtime terrain-burn codec**, see §9 |
| Palettes | `palette.js` | Done |
| Style files (tiles, objects, animation chains) | `style.js` | Done, including raw `L2OB` trigger/interaction bytes |
| Levels (header, terrain, objects) | `level.js` | Done, including skill allotments/release rate/timer/rescue target |
| Lemming animations | `vlemms.js` | Done — 122 animations |
| Raw pointer/panel/icon graphics | `raw.js` | Done |
| Save file layout | `save.js` | Documented, **unvalidated** (no real save exists in this repo) |
| `.RKO` module format | `rko.js` | Done, not directly needed at runtime but validates all the RE notes below |
| AdLib/OPL2 music+SFX | `adlibDriver.js`, `adlibPlayer.js`, `opl2.js` | Full software synth, already plays in-browser |
| Tandy PSG music | `tandyDriver.js`, `tandyPlayer.js` | Full software synth |
| PC-speaker music/SFX | `beepDriver.js`, `beepPlayer.js` | Full software synth |
| Sound Blaster digitized audio | `voc.js` | `.VOC` decode, done |
| Roland/MT-32 | `rolandDriver.js`, `midiFile.js` | Decodes to MIDI events / exports `.mid`; **no in-browser MT-32 timbre synth** — see §6 |
| `.GAL` script disassembly | `gal.js` | Structural disassembly done; opcode *semantics* only partially resolved (see §7) |
| Executable/AI/physics spec | `docs/lemmings_2_exe_rko_analysis_plan.md` | Extensive but prose-form; the port's job is to translate this into code (see §10) |

This means **zero new binary-format reverse-engineering is required to start building the port.**
The gap is entirely on the "runtime behavior" side: game loop, physics, rendering pipeline, input,
and UI flow — none of which live in a `.DAT` file, all of which live in the analysis doc as
disassembly notes.

## 4. Target code layout

Keep `tools/src/lib/` exactly as-is (pure data layer). Add a new, separate runtime layer so the
existing inspector app and its tests are never put at risk:

```
tools/src/
  lib/            # unchanged — pure data-format readers/decoders
  ui/             # unchanged — the existing inspector app
  game/           # NEW — the port itself
    engine/
      loop.js          # fixed-timestep game loop
      framebuffer.js   # indexed-color canvas backbuffer + palette LUT (see §5)
      input.js         # mouse/keyboard → game actions
    world/
      terrain.js        # per-level terrain color buffer + PMASK collision bitmap (see §9)
      objects.js         # L2OB trigger-area/interaction runtime (see §10)
      level.js           # session state: loaded level, camera, RR, timer, rescue count
    lemmings/
      lemming.js         # per-lemming record (fields per §11)
      states/            # one file per confirmed dispatch-table state, named from the RKO notes
        walk.js, fall.js, float.js, builder.js, ...
      dispatch.js        # state-id -> handler table, mirrors LemmStateDispatchTable
    audio/
      musicPlayer.js     # picks a driver (OPL2/PSG/PC speaker) and drives it live in the loop
      sfx.js              # trigger table keyed by L2OB soundEffectId, per-object cadence
    menu/
      menu.js             # main menu screen/state machine (native reimplementation, see §7)
      levelSelect.js
      panel.js            # skill panel using PANEL.DAT/ICONS.DAT, mirrors DrawPanel/DrawIconText
    save/
      saveState.js        # localStorage-backed save, shaped like save.js's documented layout
    index.html / main.js  # entry point, separate from tools/index.html (the inspector)
  test/game/               # NEW — mirrors tools/test/'s per-module convention
```

Rationale for the split: `tools/index.html` (the inspector) stays a stable, working reference tool
throughout the port — every game module can sanity-check its inputs against the inspector's own
rendering of the same asset. Nothing about the port should require modifying `lib/` or `ui/`; if it
does, that's a signal the data layer was misunderstood, not that the data layer needs a game-shaped
special case.

## 5. Rendering

**Approach: indexed-color software framebuffer, exactly matching the original's VGA Mode 13h
model, upscaled onto a `<canvas>`.**

- Maintain one `Uint8Array` of palette *indices* at native resolution (320×200, per the bitmap doc
  and the `AWARD.DAT`/font/panel conventions already confirmed elsewhere in this repo) as the
  "back buffer" — directly analogous to `VGA.RKO`'s planar VRAM back buffer.
- Maintain the current 128-entry-scaled palette as a separate small array (`Uint8Array(256*3)` or
  similar) — analogous to the VGA DAC. Rendering a frame means resolving indices → RGB through this
  table and blitting to an `ImageData`, then `putImageData` on an upscaled canvas (`image-rendering:
  pixelated` CSS, integer scale factor, matching how every other emulator-style HTML5 port handles
  low-res pixel art).
- **Why indexed color, not just drawing RGBA sprites directly:** it's what makes `FadePalette`,
  `CycleOutline`, and `SetVGACols`-style effects trivial and *faithful* — you reprogram the palette
  table, not the pixel buffer, exactly like the original. It also keeps every existing decoder
  (`style.js`, `vlemms.js`, `raw.js`) directly reusable: they already emit palette-index pixel
  arrays, not RGBA, because that's how the game stores them.
- Sprite blitting mirrors `BOBS256.RKO`'s model conceptually (not byte-for-byte — no need to
  reimplement VGA Graphics-Controller register tricks in JS): a "draw list" is built once per tick
  (`ResetBOBLst`/`AddBOB`/`DrawBOBs`'s JS analog), each entry a sprite index + position + frame,
  flushed to the back buffer once per frame. Keep this separation (build list → flush) rather than
  drawing immediately, since it's what makes swapping draw order / transparency handling easy later
  if it turns out to matter for a specific effect.
- Terrain is not re-blitted from tile data every frame; it's rendered into its own persistent
  indexed-color buffer once per level load and then mutated in place by terrain edits (§9) — this
  mirrors the original's actual back-buffer-mutation model (`PutBOBInBack`/`TakeBOBFromBack`), not
  just an implementation convenience.
- Screen scrolling: track a camera x/y within the level's terrain buffer and blit the visible
  320×160-ish viewport (exact visible height depends on panel height — read from `PANEL.DAT`
  dimensions) each frame; no need to reimplement the self-modifying-code `DrawLeftStrip`/
  `DrawRightStrip` edge patchers — that was a memory/CPU optimization specific to 1993 hardware,
  not an observable behavior.

## 6. Audio

- **Music + SFX during actual gameplay: use the existing OPL2 software synth
  (`adlibDriver.js`/`opl2.js`/`adlibPlayer.js`) as the default**, since it's the most complete,
  already produces real-time audio in-browser, and AdLib was this game's primary/most common sound
  card target. Wire `PlayFX`'s confirmed mechanism (`L2OB`'s `soundEffectId` field, already parsed
  by `style.js`, triggers a sound "every N ticks" per the object's type-specific data — see the
  audio-driver-notes' Phase 3 write-up) directly into the object-interaction system (§10).
- Offer Tandy PSG and PC-speaker as alternate playback modes (already fully synthesized, cheap to
  wire in as a settings toggle) — a nice-to-have for authenticity, not required for the plan's
  critical path.
- **Roland/MT-32 is not a good target for real-time in-game playback**: there is no in-browser
  MT-32 sound-module emulator in this codebase (building one is a large, separate reverse-engineering
  project — real MT-32 emulation needs the actual ROM sample set, which this repo doesn't have and
  isn't in scope). Keep `rolandDriver.js`/`midiFile.js` as the `.mid`-export feature they already
  are; do not block the port on Roland playback.
- Music scheduling: `PlayTune`/`FanFare`'s confirmed roles (level music start, win fanfare) map
  directly to level-load and win-condition events in the new game loop.

## 7. Menu and input

The user's constraint is explicit: **menu required, intro/end cutscenes not needed.** This raises
one real design decision, since both are technically driven by the same mechanism
(`FRONTEND/SCRIPTS/*.GAL` vs `INTRODAT/SCRIPTS/*.GAL`, interpreted at runtime by `GAL.RKO`'s VM).

**Recommendation: reimplement the menu natively in JS/HTML, do not build a `.GAL` bytecode VM.**

Reasoning:
- `L2.RKO`'s `ColdStart` (the real main-menu dispatcher) is already traced in detail — it's a
  BIOS-mode-setup + `GetString`-driven input loop switched over literal codes to dispatch
  `StartNewGame` or menu/exit screens. That's a small, well-understood state machine; reimplementing
  it directly in JS against the same screen assets (`FRONTEND/SCREENS/*.DAT`, `FRONTEND/GFXIFFS/*`)
  is straightforward and fully faithful to *what the menu does*.
  `FRONTEND/SCRIPTS/*.GAL` scripts drive small in-menu presentation details (animated elements,
  transitions) whose exact opcode semantics are still only structurally decoded (`gal.js`'s own doc
  comment is explicit that deep-nested opcodes are understood as "which bytes/slots they touch," not
  full field-level semantics) — building a correct VM for those is real, currently-unfinished
  reverse-engineering work, and the payoff is cosmetic menu polish, not gameplay truthfulness.
- This keeps the hard reverse-engineering budget spent on `PROCESS.RKO` (physics/AI — directly
  observable gameplay truthfulness) rather than `GAL.RKO`'s opcode tail (menu chrome).
- `gal.js` isn't wasted either way: keep it in the inspector as-is, and treat "interpret real `.GAL`
  scripts for menu animation" as a clearly-labeled stretch goal for later, once the menu's native
  version is functionally complete and if the remaining opcode semantics get fully resolved.

Concretely, native menu implementation needs:
- A screen-state machine: title → tribe select → level select → skill-panel gameplay, mirroring
  `ColdStart`'s literal-code dispatch.
- Reuse `FRONTEND/SCREENS/*.DAT` bitmaps, `FRONTEND/GFXIFFS/*.IFF` sprites (already decoded), and
  `FONT.DAT`/`PANEL.DAT`/`ICONS.DAT` (already decoded) for all menu chrome.
- Input: mouse position/click → `GetCoords`/`GetInputButtons`'s confirmed role (cursor position +
  button state), reimplemented with real DOM mouse events instead of `INT 0x33`.

## 8. Session bootstrap / game loop structure

Mirror the confirmed real control flow (`StartNewGame`/`MainLoop`/`RestartGame`/`MLOut` — one
physical routine with re-entrant labels, per the RKO notes) as a small explicit state machine
rather than literally as one function with labels:

```
loadLevel(levelPath, stylePath)  // parseLevel + parseStyle, build terrain buffer, spawn table
  -> initSession()               // reset TotalReleased/TotalHome/TotalIn/fNuke equivalents,
                                   //   camera bounds from level header's screen-cutoff fields
  -> tick loop (fixed timestep):
       - releaseValve: decrement per-tick spawn delay (from release rate), spawn next lemming
         when it hits zero (mirrors InitALemming's real role, confirmed in the notes to be the
         spawner despite its name)
       - for each active lemming: dispatch through the state table (§11)
       - resolve object triggers (§10)
       - update camera/scroll
       - build this frame's sprite draw list, flush to back buffer, blit to canvas (§5)
       - check win condition (enough lemmings home) / lose condition (timer out, or none left)
  -> end-of-level: fanfare/music per §6, return to menu or advance level
```

Tick rate: the original's timing is vblank-driven (confirmed for at least the palette-fade/scroll
system). Target a fixed 60 Hz logic tick via a `requestAnimationFrame` accumulator, decoupling
render framerate from logic — standard, safe choice; revisit only if behavioral comparison (§13)
against the DOS original shows a speed mismatch (in which case the real fix is confirming the
original's actual tick rate from further RKO tracing, not fudging a JS-side multiplier).

## 9. Terrain system

This is one of the best-understood parts of the whole RE effort and should port almost mechanically:

- **Two parallel per-level buffers**, matching the confirmed real design (`PMASK` is described as a
  distinct presence bitmap shared between rendering and physics — not derived from the color buffer):
  - `terrainPixels`: `Uint8Array(width*height)` of palette indices, initialized by resolving each
    level tile through `style.js`'s already-confirmed `L2BE`→`L2BL` tile-arrangement chain (the JS
    analog of `VGA.RKO`'s `DrawBlock`).
  - `terrainMask`: 1-bit-per-pixel (or, simpler in JS, one byte per pixel treated as boolean —
    optimize later only if profiling demands it) presence bitmap, initialized alongside
    `terrainPixels` from the same tile data.
- **Terrain edits reuse `l2ss.js` directly.** The RE notes confirm `BurnSpriteIntoBack`/
  `DigSpriteFromBack` run the *same* nibble-command run/skip decoder already implemented for on-disk
  sprites, once per pixel-plane. A JS terrain-edit function should call into `l2ss.js`'s existing
  decode primitives against a skill-effect sprite (Digger/Basher/Miner/Bomber/Builder crater or
  staircase shapes from `VLEMMS.DAT`/style data) and stamp the result into both `terrainPixels` (for
  removal: clear to background index; for addition: write the sprite's own pixels) and
  `terrainMask` (clear or set bits to match) — this is a direct, faithful port of a confirmed
  mechanism, not a reinterpretation.
- Collision queries (`ProbeTerrainHeight`/`TestTerrainBit`'s JS equivalents) read `terrainMask`
  only — never re-derive presence from `terrainPixels`' palette index, since background can
  legitimately share an index with the level's own foreground context in edge cases (keep the two
  buffers authoritative and independent, exactly as confirmed in the real driver).

## 10. Object / trigger system

`style.js` already exposes `L2OB` objects with raw, uninterpreted `interactionType` and
`triggerBitfield` per subentry. The port needs one runtime layer on top:

- **Trigger-area decode**: implement `docs/lemmings_2_style_file_format_l2gfx.txt` Appendix E's
  bitfield formula exactly (presence flags, x/y-offset, size code → 16×8/1×1/5×5/9×9 area, with the
  documented clipping rule for offsets that would extend outside the containing 16×8 tile) as a pure
  function `decodeTriggerArea(triggerBitfield) -> {x, y, w, h}`, unit-tested directly against all six
  worked examples in Appendix E before it's trusted for anything else — this is exactly the kind of
  byte-level check this project has relied on throughout, and it's cheap to get fully right before
  building gameplay on top of it.
- **Interaction dispatch**: switch on `interactionType` (Appendix D's 15 documented values —
  cannon/catapult components, remove-lem-and-run-anim, dragon/air-lock/robot, fire blower, fling,
  switch, trampoline, teleport, tube, chain) to an object-type-specific handler. Several of these
  (exit, trap, one-way wall equivalents) are the gameplay-critical common case and should be
  implemented and validated first; the more exotic tribe-specific ones (catapult, dragon, chain
  swing — note `PROCESS.RKO`'s already-traced `Chain`/`ProcessChains` rope-physics cluster is the
  real mechanism behind "chain") can follow.
- **Per-tick trigger test**: each active lemming's bounding box/foot position tested against every
  level object's decoded trigger area (a level has at most 64 objects per `L2BO`'s fixed 64-entry
  table, so brute-force per-tick testing is more than fast enough — no spatial index needed).
- **Sound cue**: firing a trigger also fires `soundEffectId` through the audio layer (§6), per the
  confirmed `L2OB`→runtime-sound-record mechanism.

## 11. Lemming physics/AI — the critical path

This is, honestly, the single largest remaining effort in the whole port, and the plan should treat
it that way rather than hand-wave it.

**What's already known, precisely:**
- 66-byte-stride lemming record array (`TotalReleased*0x42` confirmed).
- A 54-entry state dispatch table (`LemmStateDispatchTable`), every entry with at least a behavioral
  description in the RKO notes, and — critically — the state-ID-to-skill-name mapping is **proven**
  (not inferred) for 51 of 54 via `TransitionLemmState`'s own skill-activation jump table directly
  writing `state = N` for skill N.
- Two shared primitives every state handler uses: `TestTerrainBit` (PMASK bit test) and
  `TransitionLemmState` (the shared "commit a pending state change" trampoline).
- State 0 (`LemmStateWalk`) is understood in real behavioral detail: probe ground ahead via
  `ProbeTerrainHeight`, continue / auto-step a small ledge / reverse at a too-tall wall, with an
  "just reversed" flag to prevent oscillation — this is a complete, portable spec for walking alone.
- The terrain-editing skill cluster (Builder/Digger/Basher/Miner/Bomber-equivalents, `PutBOBInBack`/
  `TakeBOBFromBack`) is understood at the mechanism level (§9).
- Skill activation preconditions are understood in outline (Kayak/Swimmer gated on water/status
  checks, Shimmier gated on an "already hanging" sentinel, Archer/Laser Blaster/Roper gated on
  ammo-style cooldown flags).

**What's not fully resolved:** most of the other ~49 states have a description at "what it touches
and roughly what it does" resolution, not a byte-exact algorithm — normal for disassembly notes, but
it means a first JS implementation of most skills will be a best-effort translation of the RKO
notes' prose, not a mechanical transcription.

**Recommended implementation strategy:**
1. **Implement the shared primitives first**: `testTerrainBit(mask, x, y)`, `transitionLemmState`,
   ground-probing, direction/facing handling. Every state handler depends on these; get them right
   once.
2. **Implement states in confidence order**, not table order: start with the 11 CONFIRMED states
   (Walker, the terrain-editing cluster, Filler/Sand Pourer/Glue Pourer's shared handler, etc.),
   then the 8 HIGH-confidence ones, then MEDIUM. This means gameplay becomes *incrementally*
   testable — a level using only Walkers/Builders/Diggers is fully faithful long before the last
   skill lands.
3. **One state = one small file** under `tools/game/lemmings/states/`, named directly from the RKO
   notes' skill-name mapping, with a doc comment citing the exact RKO section and confidence level
   it's based on — so a future correction (from behavioral testing, §13) has a precise place to land
   and an honest record of how confident the original implementation was.
4. **For the 3 permanently-Ghidra-resistant dispatch entries and any state whose behavior is still
   too thin to implement confidently**: implement a clearly-flagged placeholder (e.g. behave like
   the nearest well-understood analog, log a console warning when hit in real gameplay) rather than
   silently guessing — consistent with this project's established norm of never quietly forcing an
   unresolved question to a guess.
5. **Track basic non-state fields plainly**: position (x,y — sub-pixel likely needed for smooth
   movement, confirm against behavioral testing), facing direction, current animation frame (via
   `vlemms.js`'s existing animation-chain resolution — already fully solved on the data side),
   assigned skill/blocker flag, health/countdown timers (bomber fuse, etc.).

## 12. Save system

`save.js` is a direct transcription of the documented format, explicitly unvalidated (no real save
file exists anywhere in this repo — fresh install). For the port:

- Implement `tools/game/save/saveState.js` against the documented 8-slots × 482-bytes / 12-tribes ×
  40-bytes-per-slot layout, but back it with `localStorage` (or IndexedDB if the payload grows),
  **not** a binary file the browser has no reason to read/write.
- Mirror the documented *semantics* (lemmings-saved count, medal 0-3, last-tribe-played) exactly,
  since that's what "truthful" means here — the on-disk byte layout itself is an implementation
  detail specific to a DOS file the browser port doesn't need to reproduce byte-for-byte.
- Flag this subsystem as best-effort in code comments, same honesty standard as `save.js` already
  carries — if a real `.sav` file ever surfaces, cross-validate against it the same way every other
  format in this repo was validated against real files.

## 13. Testing and validation strategy

Continue the project's established rigor, extended with two genuinely new techniques this phase
needs — one of them a much stronger oracle than anything used so far in this project.

- **Unit tests** (Vitest, `tools/test/game/`, mirroring the existing per-module convention): trigger
  area decode against Appendix E's worked examples, terrain mask mutation correctness, state
  transition table completeness (every of the 54 states has a registered handler, even if a
  placeholder), save-state round-tripping.
- **Visual comparison**: render a level's terrain/objects/lemmings to canvas and eyeball against
  real screenshots, same as every asset in `tools/` was validated — catches rendering-pipeline bugs
  (palette, tile resolution, sprite frame selection) independently of physics correctness.
- **A real live x86 debugger, via `dosbox-mcp` driving a `dosbox-automation` build with a built-in
  debugger, now confirmed working — this supersedes the `L2.EXE`-console approach below rather than
  extending it, and is the primary technique for §11/§15's open questions.** Full write-up in
  `CLAUDE.md`'s "HTML/JS port" section. This is a genuine remote debugger for the emulated machine:
  real breakpoints (execute/interrupt/memory), CPU register read/write, arbitrary guest-memory
  read/write, port I/O, memory freezes, and - the key capability - `debug_map_set_base`/
  `debug_map_to_live`/`debug_map_to_ghidra`, which correlate a Ghidra static address with the live
  `segment:offset` a bound `.RKO` module actually loaded at, once anchored at one known
  correspondence point. This directly delivers the plan's original optimistic scenario ("poke known
  state, break on a state handler, read back the exact result") that the `L2.EXE` console's `call`
  turned out not to support - a real breakpoint stops execution *before* the instruction runs, with
  full register/memory access, no console syntax limitations at all.
  - **Confirmed this session, using the real, unmodified game files**: `L2.EXE` boots cleanly through
    the full real chain (`AUTORUN.RKO` → real `BOOT.RKB` → `editor.rkb`'s binds → `call coldstart`)
    straight to the real main menu, zero manual intervention needed - captured in a real screenshot,
    the first genuine ground-truth screenshot of the actual running game anywhere in this project.
  - **Keyboard input (`input_key`/`input_type`) works reliably** and completely sidesteps the
    DOSBox-X/macOS-Accessibility blocker below, since it injects at the emulator layer directly
    rather than through OS-level automation - the exact problem that blocked the console approach is
    a non-issue here. (One real wrinkle: the host's German keyboard layout makes a few ASCII
    characters come out wrong via `input_type`'s apparent US-layout assumption - `/`, `y`/`z`, `"` -
    worked around by testing each character directly against `screen_text`/`screen_capture` and
    substituting `input_key` sequences where needed; see CLAUDE.md for the exact mapping found.)
  - **Not yet resolved: mouse input.** `input_sequence`'s mouse events produced no detectable effect
    on the game (rigorously checked via pixel-diffing raw frame captures against a confirmed-zero
    idle baseline, not just eyeballed), even though the CPU is confirmed still actively executing.
    This blocks reaching real gameplay (the main menu is mouse-driven) until resolved - a concrete
    next-session task, not a dead end; `L2.INI`'s `Input` field is one lead worth checking.
  - This was explored on the user's own already-running, shared `dosbox-automation` instance (not a
    fresh one for this project) - a couple of practical notes worth keeping: manually `MOUNT`-ing new
    host directories from the DOS shell failed for every path tried (likely sandboxed by design, not
    a typing issue - confirmed via the German-layout workaround above), so ask the user to mount
    rather than trying it directly; and be mindful this may be a live session the user is watching.
  - Treat results from this the same way the project already treats its independent-oracle
    cross-checks (e.g. the L2SS decoder's from-scratch second implementation): a result obtained by
    directly querying the real running system beats a result inferred from static analysis, and any
    RKO-notes description that disagrees with a live debugger result should be corrected in the
    notes, not explained away.
- **`L2.EXE`'s own debug console as a live oracle — explored first, now superseded by the debugger
  above, kept here for the record.** `L2.EXE` ships (per its own string table) a full interactive
  console — `bind`/`call`/`lpublics`/`lnames`/`alias`/`avail` — for the module-loader/linker system
  `docs/lemmings_2_exe_rko_analysis_plan.md` already fully cracked. Confirmed by running the real,
  unmodified DOS binary under plain DOSBox-X (a different, separate investigation from the debugger
  above): `lnames`/`lpublics` genuinely enumerate every export/global by name (format confirmed:
  `Num / Module / Address / Name`), but **`call` takes no arguments** (its own usage string is
  `call <public>`, a bare name only, and there's no `peek`/`poke` memory command) - ruling out the
  "poke state, call a handler, read back the result" scenario this narrower tool could never have
  delivered anyway. Also hit a real `-- More? --` pager requiring a genuine keypress that neither the
  driving script file nor stdout redirection could satisfy, and macOS Accessibility keystroke
  injection was denied for `osascript`. None of this needs solving now that the debugger route above
  works and doesn't share these limitations - full detail preserved in CLAUDE.md in case the debugger
  route ever becomes unavailable.
- **Behavioral reference capture (fallback/complement).** Where a breakpoint can't isolate a single
  function cleanly (e.g. an effect that only emerges from several systems interacting over many
  ticks), capture short DOSBox video clips of specific skill interactions (a Builder staircase, a
  Digger crater, a Blocker's block radius, a Bomber's explosion timing) and compare frame-by-frame
  against the JS port's own recording of the same level/skill/timing — the practical equivalent of
  this project's "visual PNG dump" methodology, applied to *motion* instead of a static asset. Treat
  any mismatch as a bug in the JS state handler to fix using the RKO notes (refined via the console
  where possible) to figure out what was missed, never as something to paper over with a tuned
  constant.
- **Regression discipline**: once a state/skill is behaviorally validated once, keep a short
  recorded-input replay test for it (a fixed sequence of skill assignments/clicks against a fixed
  level+seed) so future changes to shared primitives (terrain, collision) can't silently break it.

## 14. Phased roadmap

Each phase has a concrete "done" bar, not just a feature list, so progress is checkable.

**Phase 0 — Scaffolding — DONE**
Set up `tools/game/`, the canvas framebuffer + palette LUT pipeline (§5), and the fixed-timestep
loop (§8) with nothing in it but a static rendered level (terrain + objects, no lemmings, no input).
*Done when*: any real level renders pixel-faithfully (via visual comparison) with correct palette
and scrolling.

Shipped: `Framebuffer` (`tools/src/game/engine/framebuffer.js`), `buildTerrain`/`drawLevelObjects`
(`tools/src/game/world/{terrain,objects}.js`), entry point at `tools/game/index.html`. Terrain
rendering was cross-checked pixel-for-pixel against the inspector's own already-validated
`renderLevelTerrain` (zero differences across a real level's 246,272 pixels) rather than trusted on
sight - worth doing again for any future terrain-path change, since a first "it looks right"
Playwright screenshot comparison of two *different* crops/zooms of the same level briefly looked like
a real bug and wasn't; the pixel diff is what actually settled it. Object rendering is new
capability (the inspector never drew objects at their real level position, only listed them as
text) and is structurally sound across all 124 levels with no reference screenshot yet to confirm
exact placement offsets - flagged in `world/objects.js`'s doc comment, not silently assumed correct.
Full write-up (including the fixed-timestep loop and camera/input, which are Phase 1 scope and
*not* part of this phase - Phase 0's drag-to-pan is only a smoke test of `Framebuffer`'s viewport
mechanism) in `CLAUDE.md`'s "HTML/JS port" section.

**Phase 1 — Terrain + camera + input skeleton**
Mouse-driven camera scroll, cursor rendering (reusing `POINTER.DAT`), no gameplay yet.
*Done when*: a user can pan around a fully-rendered real level with the real cursor.

**Phase 2 — Lemmings spawn and walk**
Release-valve spawner, Walker/Faller states only, win/lose stubbed.
*Done when*: lemmings walk off the entrance hatch, navigate real terrain (auto-step/reverse), and
fall off ledges, matching DOSBox reference footage for at least 3 real levels.

**Phase 3 — Core terrain-editing skills**
Builder, Digger, Basher, Miner, Bomber-equivalents (the CONFIRMED terrain-editing cluster from §11),
using the real `l2ss.js`-based burn/dig mechanism (§9).
*Done when*: a real level solvable with only these skills can be completed faithfully.

**Phase 4 — Objects and triggers**
Exits, traps, one-way walls, teleporters — the gameplay-critical `L2OB` interaction types.
*Done when*: a level with a trap and a real exit can be fully played start to finish, with correct
sound cues.

**Phase 5 — Remaining skills, tribe by tribe**
Work through the HIGH- then MEDIUM-confidence states from §11, prioritizing by which tribes/levels
they unlock. Expect this phase to surface the most RKO-notes corrections; budget time for going back
to Ghidra when a behavioral mismatch can't be resolved from the existing notes alone.
*Done when*: all 12 tribes' full skill rosters are implemented and each tribe's first few levels are
completable.

**Phase 6 — Menu**
Native menu implementation (§7): title, tribe/level select, skill panel wired to real gameplay.
*Done when*: a user can go from a cold page load through menu navigation into a playable level and
back, using only real menu assets, no cutscenes.

**Phase 7 — Audio integration**
Wire music (OPL2 default) and SFX triggers (§6, §10) into the live game loop; settings toggle for
Tandy/PC-speaker.
*Done when*: level music plays on load, skill/trigger sounds fire correctly, win fanfare plays.

**Phase 8 — Save/progress + polish**
Save system (§12), remaining panel/UI polish (timer, counters, release-rate control), full-game
playthrough pass across all 124 levels checking for regressions.
*Done when*: a full playthrough of the game (start to last level) is possible end-to-end using real
data, real menu, real audio, no placeholder gameplay anywhere.

Phases are ordered by dependency and by "does this block anything else," not by calendar time —
several (e.g. Phase 6 menu work and Phase 5 skill work) can proceed in parallel once Phase 4 is
solid, since they touch mostly disjoint code.

## 15. Open risks, honestly

- **`PROCESS.RKO`'s remaining thin-evidence states** are still the single biggest fidelity risk, but
  the risk is now substantially lower than earlier drafts of this plan assumed: a real live x86
  debugger (`dosbox-mcp` / `dosbox-automation`, §13) is confirmed working against the actual game
  binary, with real breakpoints, register/memory access, and Ghidra-address correlation - the tool
  needed to settle a thin-evidence state by direct observation, not just re-reading disassembly.
  Budget real time in Phase 5 to actually use it (set a breakpoint on a state handler, single-step,
  read the lemming record) rather than only re-deriving from static analysis.
- **Exact tick rate / timing constants** (walk speed in px/tick, fall speed, terminal velocity,
  builder step timing, etc.) are not fully enumerated in the current RKO notes at a "here's the
  literal constant" level for every state. The debugger closes this cleanly once real gameplay is
  reachable (§15's next bullet): break inside the relevant handler, read the constant straight out of
  register/memory state. Until then, fall back to reading it from disassembly (the relevant functions
  are already located, just not exhaustively transcribed) or DOSBox reference footage by measurement.
- **Reaching real, running gameplay under the debugger is the current blocker, and it's a mouse-input
  problem, not a debugger-capability problem.** Confirmed this session (`CLAUDE.md`'s "HTML/JS port"
  section has the full log): the real, unmodified game boots cleanly all the way to the real main
  menu with zero manual intervention, and keyboard injection works reliably - but the menu is
  mouse-driven, and `input_sequence`'s mouse events produce no detectable effect on the game (checked
  rigorously via pixel-diffing raw frame captures, not eyeballing), even though the CPU is confirmed
  still actively executing. Explored, not solved this session - explicitly parked at the user's
  request ("good enough, stop here") rather than forced through. This is squarely a "next session"
  task, and probably a fairly shallow one (a missing mouse-capture/enable step somewhere, or a wrong
  assumption about `L2.INI`'s `Input` field) rather than a fundamental blocker.
- **`.GAL` menu-script semantics**, if the stretch goal in §7 is ever pursued, are only structurally
  (not fully semantically) decoded per `gal.js`'s own honest doc comment — do not assume this is a
  quick follow-on.
- **No real save file exists to validate `save.js` against** — the port's save system is
  spec-compliant but unverified against ground truth; treat any future real `.sav` file as a
  validation opportunity, not a blocker.
- **Roland/MT-32 in-game audio fidelity is intentionally not attempted** (§6) — flagged here so it's
  a documented decision, not a silently dropped feature.

## 16. Recommended first concrete steps

1. **Phase 0 — done.** Canvas framebuffer + palette LUT pipeline built, one real level's terrain +
   objects render pixel-faithfully, static, no lemmings yet. See CLAUDE.md's "HTML/JS port" section
   and §14 above for what shipped and how it was validated. **Phase 1 (terrain + camera + input
   skeleton) is the natural next step** — real mouse-driven scroll and cursor rendering on top of the
   `Framebuffer`/`buildTerrain` foundation already in place. Now that a real ground-truth screenshot
   of the actual game exists (see item 2), Phase 1 has something to visually compare against for the
   first time.
2. **Live-debugger track (`dosbox-mcp`) — real breakthrough, one concrete blocker left.** The `L2.EXE`
   console/DOSBox-X approach from earlier drafts of this plan is superseded - a real x86 debugger
   with Ghidra-address correlation is now confirmed working against the actual game binary (§13,
   §15, full log in CLAUDE.md), including a real screenshot of the actual main menu. The one thing
   blocking reaching actual gameplay is mouse input not registering. Next session should start there:
   check whether DOSBox's virtual mouse needs an explicit capture/enable call this bridge doesn't
   issue automatically, try `L2.INI`'s `Input` field with a different value, or ask the user to click
   through the menu manually (they have real mouse control over that window) while screenshots are
   captured at each step - any of these gets to the real payoff: setting a breakpoint inside
   `PROCESS.RKO`'s `LemmStateWalk` (or any other state handler) while a real lemming is walking, and
   reading the exact constants and behavior stored in the RKO notes as prose today.
