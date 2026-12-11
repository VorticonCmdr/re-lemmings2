# DOS Lemmings Tandy Sound Format — Technical Reference

Reverse-engineered from `TANDYSND.DAT`, the Tandy 1000-family 3-voice sound driver + music/SFX data
bundled with the original 1991 Lemmings (`lemmings/TANDYSND.DAT`, byte-identical to the top-level
directory's copy). Analyzed with Ghidra against the raw decompressed driver blob (imported as its
own Ghidra program, `TANDYSND_section0.bin`, image base `0000:0000`, real-mode 16-bit x86) and
verified with a from-scratch JS reimplementation that renders real WAV audio. See §9 for what is
and isn't independently confirmed — **no output has yet been compared against real Tandy hardware
or a known-good capture**, per this project's standing verification house rule (see
[[verify_against_real_screenshot]] in memory) — treat the "musically sane" internal checks in §9 as
supporting evidence, not proof.

Status markers follow `GRAPHICS_FORMAT.md`'s convention: **VERIFIED** (checksum/byte-exact or
confirmed against a known reference), **CONFIRMED** (traced directly in disassembly, internally
consistent), **PARTIAL** (working but not fully closed out), **UNVERIFIED** (plausible hypothesis,
not proven).

Reference implementation: `graphics_tools/render_tandy_sound.js`.

---

## 1. File-level wrapper — **VERIFIED**

`tandysnd.dat` uses the exact same LZ compression as the graphics `.dat` files (see
`GRAPHICS_FORMAT.md` §3; same decompressor, `graphics_tools/lem_decompress.js`). It decompresses to
a single 21702-byte section starting at offset 0, containing **raw x86 code with no EXE header** —
i.e. this is a driver blob meant to be loaded at some fixed segment and jumped/called into directly
by the game executable, not a standalone program. `adlib.dat` (the AdLib equivalent) uses the same
wrapper and decompresses similarly (22125 bytes) but was not analyzed as part of this pass.

Two embedded copyright strings confirm authorship and rule out this being original Lemmings-team
code: `"Tandy Music by Sound Images (c) 1991"` (offset ~0x4e) and `"MUSIC BY SOUND IMAGES (C) 1991"`
(offset ~0x7c2) — Sound Images was a contract audio middleware vendor for several early-90s UK
titles.

## 2. Driver entry point — AH-dispatch API — **CONFIRMED**

The blob's address 0000:0000 is a jump table keyed on `AH`, every case ending in `IRET` — i.e. it is
installed and invoked like an interrupt handler by the game:

| AH | Target | Behavior |
|----|--------|----------|
| 0 | `0x72` | **Tick/service.** Called once per game tick to advance playback (see §4). |
| 1 | `0x43` | Sets `AL=0`, returns. Trivial status/reset query. |
| 2 | `0x31` | Calls `FUN_0000_0641` — **stop all sound** (silences all 4 hw registers, clears channel-active flags, resets PC-speaker gate port 0x61). Also called internally by the tick handler's song-load path before loading a new tune. |
| 3 | `0x19` | Sets byte `[0x4a] = AL` — **request tune number** (consumed by the tick handler's song loader). |
| 4 | `0x21` | Sets byte `[0x4c] = AL` — **request SFX number** (consumed by the tick handler's SFX trigger). |
| 5 | `0x29` | Sets byte `[0x4b] = AL` — force the "current tune" state byte directly. |
| ≥6 | — | No-op. |

## 3. Channel architecture — **CONFIRMED**

Four "channel" control-block structs, `0x30` bytes apart, at absolute addresses `0x89a`, `0x8ca`,
`0x8fa`, `0x92a`. The first three drive **music channels 1-3**; the fourth is the **SFX channel**.
These are writable scratch variables that happen to be laid out in unused gaps between the driver's
read-only data tables (pitch table, song table) — not part of the on-disk constant data.

Hardware mapping (`FUN_0000_00d8`, the register writer — **VERIFIED** via the standard SN76489
two-byte register protocol, `1cctdddd` + data byte, observed exactly):

- Channel 1 (`0x89a`) → hw tone channel 0, unconditionally (period at `+6`→`0x8a0`, volume at
  `+8`→`0x8a2`, volume XORed with `0xf` before `OUT` since the game stores 0=silent/15=loud but the
  hardware register wants 15=silent/0=loud attenuation).
- Channel 2 (`0x8ca`) → hw tone channel 1, unconditionally (`0x8d0`/`0x8d2`).
- Channel 3 (`0x8fa`) → hw tone channel 2, **unless** an SFX is active (`[0x4d] != 0`), in which
  case the SFX channel (`0x92a`, fields `0x930`/`0x932`) silently steals that hw slot instead. Only
  3 physical PSG tone channels exist; the 4th logical channel can never sound alongside channel 3.
- Noise register: written unconditionally every tick to `0xE5` (channel 3, type 0/tone-select,
  data 0101 = white noise, shift rate 1024). Its volume (`0x769`) is muxed from whichever logical
  channel currently "owns" the noise generator — see §8 for what's NOT resolved here.

### Channel struct field map (all offsets relative to the channel's base address)

| Offset | Name | Confidence | Meaning |
|---|---|---|---|
| `+0x00` | — | CONFIRMED | word, set by channel setup; not observed read elsewhere in traced code |
| `+0x02` | `streamPtr` | CONFIRMED | word, absolute read position in the note-stream |
| `+0x04` | `flags` | CONFIRMED | byte bitfield: bit0=vibrato/effect-program active, bit1/bit2=two independently-gated entry points into the same pitch-bend routine, bit6=portamento-ramp direction toggle |
| `+0x05` | `tickCounter` | CONFIRMED | ticks remaining until the next stream byte is read (note duration countdown) |
| `+0x06` | `period` | CONFIRMED | word, final PSG tone period, written to hardware verbatim |
| `+0x08` | `attackLevel` | CONFIRMED | current envelope level (0-15), the "volume" register |
| `+0x09` | (reused as "current note") | CONFIRMED | holds the active note value between note-on and pitch lookup |
| `+0x0a` | `portaTarget` | CONFIRMED | portamento slide target note |
| `+0x0b` | `attackRate` (raw) | CONFIRMED | only read once, at note-on, to derive `+0xc`/`+0xd` |
| `+0x0c` | `attackCounterHi` | CONFIRMED | attack step-count remaining (envelope gate) |
| `+0x0d` | `attackCounterLo` | CONFIRMED | attack increment amount per step |
| `+0x0e` | `decayRate` (raw) | CONFIRMED | only read once, at note-on, to derive `+0xf`/`+0x10` |
| `+0x0f` | `decayCounterHi` | CONFIRMED | decay step-count remaining |
| `+0x10` | `decayCounterLo` | CONFIRMED | decay decrement amount per step |
| `+0x11` | `nextAttackLevel` | CONFIRMED | instrument's attack-level param, applied on next note-on |
| `+0x12` | (arpeggio rate) | CONFIRMED | gate for `FUN_0000_03c0`; zeroed everywhere it's touched and never observed being set by traced code — **appears dormant/unused by the real song data** |
| `+0x13` | `portaThreshold` | CONFIRMED | compared against `tickCounter` to gate the legato re-trigger check |
| `+0x14` | `sustainLevel` | CONFIRMED | envelope floor decrement amount, stage 3 (sustain-release) |
| `+0x15` | `vibratoActive` | CONFIRMED | gates envelope stage 3; set by the legato re-trigger check |
| `+0x16`/`+0x17` | vibrato/attack rate hi/lo | CONFIRMED | envelope stage-1 tick-rate counter/reload |
| `+0x18`/`+0x19` | decay rate hi/lo | CONFIRMED | envelope stage-2 tick-rate counter/reload |
| `+0x1a`/`+0x1b` | sustain rate hi/lo | CONFIRMED | envelope stage-3 tick-rate counter/reload |
| `+0x1c` | `effectProgPtr` | CONFIRMED | absolute pointer to the selected vibrato/effect delta-program |
| `+0x1e` | `effectProgIdx` | CONFIRMED | read index into the effect program (auto-loops on a high-bit-set terminator byte) |
| `+0x1f` | `pitchBendCountdown` | CONFIRMED | ticks remaining for the current pitch-bend leg |
| `+0x20` | — | UNVERIFIED | named but unused by the traced implementation (early mis-mapping corrected — see §9) |
| `+0x22` | `pitchBendCounterInit` | CONFIRMED | signed 16-bit delta added/subtracted from period each active tick |
| `+0x24` | `pitchBendFlagByte` | CONFIRMED | reload value for `pitchBendCountdown`, applied on note-on when `flags` bit2 is set |
| `+0x25` | `portaRate` | CONFIRMED | portamento gate-check subtrahend |
| `+0x26`/`+0x27` | `portaCounterHi`/`Lo` | CONFIRMED | live/reload glide step size, added to or subtracted from period every tick while ramping |
| `+0x28`/`+0x29` | `envRate2`/`envRate2Reload` | CONFIRMED | glide direction-flip tick-rate counter/reload (reload is 2× the raw instrument byte; halved back on note-on) |
| `+0x2a`/`+0x2b` | `arpCounterHi`/`Lo` | CONFIRMED | secondary counter that makes `portaCounterHi` grow over time — the glide **accelerates** the longer it runs |
| `+0x2c` | `transpose` | CONFIRMED | per-channel signed detune added before the pitch-table lookup |
| `+0x2d` | `active` | CONFIRMED | 0=inactive, 1=normal, 2="just triggered" (bypasses the outer global-tick gate for one pass — see §4) |
| `+0x2e` | `instrumentDecay`/escape byte | CONFIRMED | normally 0; only nonzero via the rare instrument-record 0x2f global-params escape (§6) |
| `+0x2f` | — | UNVERIFIED | per-channel scratch byte read only by the 0x2f escape path; nothing else observed writing it |

## 4. Per-tick service routine (`AH=0`, `FUN_0000_007e`→`00d8`) — **CONFIRMED**

Real call order, traced directly from disassembly (this matters — an earlier draft of this
reimplementation had it wrong in three places before being corrected against the raw listing):

1. `FUN_0000_0176` — service the song loader (see §5).
2. `DEC byte [0x7a0]` — decrement the **global** tick counter (happens once, before any channel is touched).
3. `FUN_0000_020c` on each of the 4 channel structs in order (1, 2, 3, SFX) — see §6.
4. Compute the noise-ownership mask into `[0x76a]` (OR of `[0x8c8]`/`[0x8f8]`/`[0x928]`, replaced by `[0x958]` when an SFX is active) and call `FUN_0000_058a` to mux the noise volume — **PARTIAL**, see §8.
5. If the (already-decremented) global tick counter is now 0: reload it from `[0x79f]` and call `FUN_0000_071b`, the SFX trigger arbiter (see §7).
6. Always call `FUN_0000_00d8` to push the resolved period/volume state to the actual PSG registers (§3).

### 4.1 Per-channel service tail order (`FUN_0000_020c`) — **CONFIRMED**

Reported symptom (external, from an outside expert comparing this engine's output against real
DOS Lemmings): "significant sequencing issues resulting in extreme desync and misplaced effects."
Three concrete suspects were identified in `src/tandyAudioEngine.js`'s `processChannel()` and
traced directly against `FUN_0000_020c`'s disassembly (decompiled via Ghidra, program
`TANDYSND_section0.bin`). Two are faithful; one was a real, confirmed divergence.

- **Tail call order is faithful.** `processChannel`'s tail —
  `applyEnvelope → pitchBendMain → pitchBendGate → applyPortamento → applyEffectProgram`, every
  tick, regardless of whether that tick also ran the note-dispatch branch — matches
  `FUN_0000_020c`'s real call order exactly: `FUN_0000_044f → FUN_0000_0696 → FUN_0000_068f →
  FUN_0000_06b7 → FUN_0000_03d0`.
- **The effect-program period overwrite is faithful.** `FUN_0000_03d0` (`applyEffectProgram`) runs
  *last*, and — when `flags` bit 0 is set — unconditionally overwrites the channel's period from
  the pitch table (identical logic to `FUN_0000_03f5`, the note-on pitch apply: read the table,
  then if `flags` bit 2 is set, add the pitch-bend delta and **reload the bend countdown**, every
  single call). This looks like a bug (an active effect program appears to fight with pitch-bend
  glide over the same field every tick, and a gated bend can never expire on its own via
  countdown decrement) but it is exactly what the shipped 1991 driver does. **The real SN76489's
  10-bit tone-period truncation (§6.1) is very likely why this was never audible on real
  hardware** — a runaway/wrapped period this produces gets folded back into range by the chip,
  landing on *some* real pitch rather than the JS engine's previous unclipped, sometimes
  sub-audio (<2 Hz) result.
- **CONFIRMED BUG, fixed:** the channel `active` field (offset `+0x2d`) is not a transient "just
  triggered" flag. Exhaustive search of every instruction referencing this field in the whole
  21702-byte driver found exactly four: two reads (both in `FUN_0000_020c`, `CMP ...,0` and
  `CMP ...,2`) and two writes — `FUN_0000_01e3` (song loader's per-channel init, §5) sets it to
  `1`; `FUN_0000_071b` (SFX trigger, §7) sets it to `2`. **No instruction anywhere resets it from
  `2` back to `1`**, and `FUN_0000_0641` (stop-all) writes 0 to the three music channels' `active`
  bytes (`0x8c7`/`0x8f7`/`0x927`) but never to the SFX channel's (`0x957`). So `2` is not
  transient at all — it is a **permanent per-channel mode**: "dispatch every tick, ungated by the
  song's tempo counter," for as long as that channel plays. It only ever applies to the SFX
  channel. A prior version of this port (both the live engine and `render_tandy_sound.js`) reset
  `active` back to `1` after one tick — an explicitly-flagged guess in the offline renderer's own
  comment ("the disassembly doesn't show where active resets from 2->1"). That guess was wrong:
  it fell the SFX channel back onto the music's coarse tempo grid instead of its own per-tick
  one after its first step, which is very likely a real contributor to the reported desync —
  SFX would drift against their own intended timing after the first tick, exactly the reported
  symptom. Fixed by removing the reset; `active==2` now stays permanent, matching the disassembly.

## 5. Song loader (`FUN_0000_0176`) — **CONFIRMED**

Triggered whenever `[0x4b]` (current-tune state) is 0 and `[0x7a1]` (the pending tune request,
copied from `[0x4a]` when idle) is nonzero. Calls the stop-all routine first (clearing `[0x4a]`,
`[0x4b]`, `[0x7a1]`, all channel volumes, and the noise register — a real side effect, not just
validation), then re-validates the *pre-call* pending value against the range `1..0x15` (22 — values
`≥0x16` are silently dropped and never retried).

**Song table indirection (important, and easy to get backwards):** `SONG_TABLE` (absolute offset
`0x95c`, word LE, 21 entries) does **not** hold relative offsets — each entry is itself an absolute
pointer to a per-song header block, used directly (`MOV SI,AX` with no `+0x95c` adjustment). The
header block layout:

```
word   miscValue        -> stored to [0x5630] (purpose not traced further; not consumed by anything
                            in the confirmed playback path)
word   instrTableOffset  -> +0x95c, stored to [0x95a] (base pointer for this song's 16-byte
                            instrument-patch records, selected by tracker bytes 0xc0-0xdf)
byte   tickReload        -> stored to [0x79f], the global tick-counter reload value
byte[] 3x channel-setup words, consumed by FUN_0000_01e3 (see below)
```

`FUN_0000_01e3` (channel setup, called once per music channel — not the SFX channel — at load
time): consumes one word from the header stream; if that word is 0, aborts the **entire** load
(remaining channels are left unconfigured — a real, if harsh-looking, quirk, faithfully preserved).
Otherwise treats the word as a relative offset (`+0x95c`) to a **pointer table entry**, reads the
word there (`+0x95c` again) as the channel's actual note-stream start address, and marks the channel
active (`+0x2d = 1`).

## 6. Tracker byte-stream format (`FUN_0000_020c`) — **CONFIRMED**

Each active channel's note-stream is a byte sequence interpreted per-tick. Five ranges:

- **`0x00`-`0x7f`** — note-on. Stores the note value at `+9`, calls the pitch lookup (§6.1), copies
  `nextAttackLevel`→`attackLevel`, resets vibrato/portamento/envelope-step counters from the current
  instrument patch, and sets `tickCounter = portaTarget` (i.e. `portaTarget`, despite the name, is
  really "how many ticks this note holds before the next stream byte is read" in the common case).
- **`0xa0`-`0xaf`** — select vibrato/effect program. Looks up a pointer table at absolute offset
  `0x7a2` — **only 12 valid entries** (`0x7a2`-`0x7b9`; entries past that alias into the effect
  programs' own data, since entry 0's pointer value `0x7ba` exactly equals where the 12-entry table
  ends — real song data presumably never selects index ≥12). Stores the selected pointer,
  resets the read index, sets `flags` bit0.
- **`0xb0`-`0xbf`** — set `nextAttackLevel = value - 0xb0` (staged for the *next* note-on).
- **`0xc0`-`0xdf`** — select a 16-byte instrument-patch record (§6.2). Table base is `[0x95a]`
  (this song's table) normally, or a **hardcoded fixed table at `0x52da`** when the channel is the
  SFX channel — i.e. SFX always use a small fixed instrument bank regardless of which song is
  currently playing.
- **`0xe0`-`0xff`** — set `portaTarget = value - 0xdf` (a prefix/modifier byte; stream continues,
  does not end the tick's read).
- **`0x80`-`0x9f`** is not directly handled by any range check and was not exercised by real data in
  testing — **UNVERIFIED** whether real streams ever emit it.

### 6.1 Pitch table — **VERIFIED (internally, mathematically)**

A real (not formula-derived) word-LE lookup table at absolute offset `0x809`. Index formula:
`(note + channelTranspose[+0x2c] + globalTranspose[0x5958] + 7) * 2` — the `+7` gives ~7 semitones
of downward-transpose headroom before the index would go negative.

Extracted and checked: consecutive table entries have an average ratio of **1.05946**, matching
`2^(1/12) = 1.05946...` (true equal temperament) to 5 significant figures. This is a genuine
mathematical self-check (not "it looks like a game," which this project's house rules correctly
treat as insufficient) — the table is a real chromatic PSG-period scale, and reading it directly
(rather than re-deriving periods from a formula) is the highest-fidelity option available without
knowing the exact Tandy PSG clock (see §9).

**The real SN76489's tone-period register is 10 bits.** Read directly from `gamedata/lemmings/
tandysnd.dat` (independently re-verified: 21702-byte decompressed blob, table at file offset
`0x809`, byte-identical across all three driver variants): **9 of the 72 entries exceed 1023** —
indices 0-8, `1710,1614,1523,1438,1357,1281,1209,1141,1077` (the bottom octave). A driver-computed
period above 1023 physically cannot reach the chip; the MSB is truncated, scattering these 9
notes **+16 to +52 semitones** onto unrelated pitches — not just an octave shift. Nothing masked
this until `src/tandyAudioEngine.js`'s `psgPeriod()`/`HW.accuratePeriods` (default on — real
hardware genuinely produces these pitches; off octave-folds instead, trading authenticity for a
cleaner sound on the 9 affected notes), gated by the "Hardware Accuracy" setting (`src/settings.js`'s
`hardwareAccuracyOn`). A written period of exactly 0 is likewise chip-interpreted as 1024 (the
divider's full range), not silence — also handled by `psgPeriod()`.

### 6.2 Instrument-patch record (16 bytes) — **CONFIRMED**

Selected by `0xc0`-`0xdf` tracker bytes; index = `((byte - 0xc0) & 0x1f) - 1` (yes, `-1` — byte
value `0xc0` itself maps to index `-1`, reading 16 bytes *before* the table start; faithfully
preserved from the disassembly's `DEC AL` rather than assumed to be clamped). Byte layout, in read
order:

| Byte | Field | Notes |
|---|---|---|
| 0 | (escape check) | if `== 0x2f`, this record is a **global-params block**: `+0x2e` is set from the channel's own scratch byte `+0x2f` instead of 0, and 4 extra trailing bytes (12-15) are read into `[0x768]`/`[0x767]`/`[0x765]`/`[0x766]` |
| 1 | `transpose` (`+0x2c`) | |
| 2 | `nextAttackLevel` (`+0x11`) | |
| 3 | `attackRate` raw (`+0xb`) | split into `+0xc`/`+0xd` at note-on |
| 4 | `decayRate` raw (`+0xe`) | split into `+0xf`/`+0x10` at note-on |
| 5 | envelope stage-1 rate | high nibble → `+0x16`/`+0x17`, low nibble → `+0x18`/`+0x19` |
| 6 | `portaThreshold` (`+0x13`) | |
| 7 | envelope stage-3 rate / sustain | high nibble → `+0x1a`/`+0x1b`, low nibble → `sustainLevel` (`+0x14`) |
| 8 | `portaRate` (`+0x25`) | |
| 9 | `portaCounterHi`/`Lo` (`+0x26`/`+0x27`) | same value written to both |
| 10 | `envRate2` raw (`+0x28`) | doubled into `envRate2Reload` (`+0x29`) |
| 11 | `arpCounterHi`/`Lo` (`+0x2a`/`+0x2b`) | same value written to both |
| 12-15 | (global escape only) | tempo/volume-ish global params, not fully characterized — see §9 |

This is a full ADSR + vibrato + portamento-glide instrument definition, up to 32 (well, 31 usable
given the `-1` index quirk) per song.

## 7. SFX trigger (`FUN_0000_071b`) — **CONFIRMED**

Runs once whenever the global tick counter reaches 0 (i.e. at the same cadence as a music-channel
note boundary, not every raw tick). Reads the pending SFX request `[0x4c]`; valid range is `1..0x12`
(18) — `0` means nothing pending, `≥0x13` is invalid. **Rejected requests (invalid range, or a
lower-priority request than the currently-playing SFX) are left in `[0x4c]` uncleared** — a real
quirk: a rejected SFX silently keeps getting re-checked every subsequent tick rather than being
dropped. On success: `[0x4d]` (active-SFX priority; **lower numeric value = higher priority**, since
a new request only preempts when strictly less than the current `[0x4d]`) is set to the request
number, the SFX channel struct is reset and marked "just triggered" (`+0x2d = 2`), and execution
jumps directly into the tracker's note-on entry point (`0x23d`) using a pointer from the **SFX
pointer table** at absolute offset `0x53ea` (18 entries, index = raw SFX number `1..18`; entry 0 is
unused/reserved). This confirms SFX and music share exactly the same tracker byte-stream
interpreter — SFX are just short streams with their own fixed instrument bank (§6).

## 8. Noise-channel arbitration (`FUN_0000_058a`) — **PARTIAL, not fully resolved**

The main tick handler ORs together three per-channel "active" byte flags (`[0x8c8]`, `[0x8f8]`,
`[0x928]` — associated with channels 2, 3, and SFX respectively; **channel 1's flag is deliberately
excluded**, consistent with channel 1 never needing noise arbitration since it always owns hw
channel 0 outright) into `[0x76a]`, then `FUN_0000_058a` decodes `[0x76a]` bit-by-bit via a
`SHR`/`JC` chain to decide which channel's volume feeds the shared noise-volume register (`0x769`).
The *control flow* of this decode is fully traced (§3), but **the exact bit each flag occupies
within `[0x8c8]`/`[0x8f8]`/`[0x928]` was not independently confirmed** — those bytes are set
somewhere in code paths not fully walked in this pass. `render_tandy_sound.js` approximates this as
"SFX channel owns noise if active, otherwise noise is silent," which is correct for the common case
(music mostly doesn't use noise) but may miss real music-only noise usage (e.g. a snare-like
percussive hit voiced through channel 2 or 3). This is a secondary coloring detail on top of a
fully-traced 3-voice tone/envelope engine that carries the actual melodic/harmonic content.

## 9. Open questions / unverified assumptions

- **Tick rate and PSG clock — REVISED, both were wrong; corrected values below CONFIRMED from the
  shipped `VGALEMMI.EXE`/game architecture.** This driver never reprograms the PIT itself (no
  `OUT 0x43`/`0x40`/`0x41` in the disassembly; the one port-0x61 access, in the song loader, only
  touches PC-speaker gate bits), so neither constant was derivable from this file alone — both
  were originally shipped as flagged assumptions (60 Hz, 1789772.5 Hz), "confirmed" only by a
  listening test on two songs (`song01.wav`, `song05.wav`) judged "sounds perfect." **That
  confirmation was false positive.** Two independent errors survived it:
  - **Tick rate is 72.8261 Hz, not 60 Hz.** The real game drives this driver from the *same* PIT
    interrupt that services the AdLib driver — `docs/SOUND_FORMAT_ADLIB.md` §8 traced
    `VGALEMMI.EXE` reprogramming PIT channel 0 to reload `0x4000`, giving
    `1193182/16384 = 72.82605 Hz`. 60 Hz was never more than a plausible-looking round number.
  - **PSG clock is 3579545 Hz (the real SN76489/NTSC colorburst), not 1789772.5 Hz ("colorburst
    ÷2").** The period formula `clk/(32×period)` already contains the ÷2 the PSG's own internal
    divider performs — feeding it a pre-halved clock double-counts that division and plays
    everything exactly one octave too low. Cross-check: pitch-table entry 0 (period 1710) is
    65.42 Hz = C2 at the corrected clock (the classic SN76489 range) vs. 32.71 Hz = C1 at the old
    one — a bass note this hardware cannot reproduce.

  **Why a listening test missed both:** a uniform tempo shift and a uniform octave shift are
  exactly the errors that survive an uncritical listen — the music stays internally coherent (an
  equal-temperament tuning check can't distinguish a clock and its double: every ratio is
  preserved). The listening test could only ever catch something that broke that coherence, not a
  transform applied uniformly to everything. Both errors were reported to this project by an
  outside expert directly comparing against known DOS Lemmings behavior, not found internally.
  See §4.1 for a related sequencing question this same investigation resolved, and
  `src/tandyAudioEngine.js`'s `psgPeriod()`/`HW.accuratePeriods` for the real SN76489's 10-bit
  tone-period register, also unmentioned here until now — see §6.1.
- **SFX tick-reload — BUG FOUND AND FIXED.** The first SFX render pass was reported "broken" by the
  user. Root cause: `[0x79f]`/`tickReload` is a single global byte shared between music and SFX
  (SFX have no independent tempo — see §7/§4) and is only ever set by the song loader (§5). The
  standalone SFX test harness created a fresh `Driver` with no song loaded, so `tickReload` stayed at
  its cold-start value of 0, which the tick loop's `this.tickReload || 1` fallback turned into 1 —
  every real song header's tick-reload byte is actually 4-9 (surveyed all 21: values 4,5,5,6,7,7,7,7,
  8,8,9×11), never 1, so SFX were playing back 4-9x faster than any real song ever runs. Fixed in
  `render_tandy_sound.js` by setting `tickReload = 9` (the most common value, 11 of 21 songs) before
  driving an isolated SFX render. This is still an approximation — the *real* rate for a given SFX
  depends on whichever song happens to be playing when it triggers in-game, which isn't a fixed fact
  recoverable from the SFX data alone — but it's a defensible representative default, confirmed to
  produce coherent-sounding output after the fix (user re-listen pending as of this writing).
- **Noise-channel bit encoding** — see §8. Approximated, not resolved.
- **No audio comparison has been done against real hardware or a known-good capture for the SFX
  bank specifically** (songs are now confirmed per above). The confidence in §6.1 (pitch table ratio
  matching equal temperament to 5 significant figures) and in the period/envelope traces
  (octave-related simultaneous periods, working attack/decay contours observed in `song01`'s first 40
  post-load ticks) are strong *internal* consistency checks for the shared engine, but the SFX-specific
  instrument bank (§5, fixed table at `0x52da`) and the tick-reload default above haven't had the same
  external confirmation yet.
- **Loop/end behavior — very likely resolved, not yet fully confirmed.** `0x80` (§12.4.3) is almost
  certainly the real mechanism: it's a loop/jump via a two-level indirect list, and it's by far the
  most common special-command byte in real music data (156 of 236 occurrences across a 20s/song
  sample, all 21 songs). This byte was previously silently no-op'd (variant A's own copy of the
  special-command table was disabled — see §12.4.3), so no song could ever have actually looped via
  it; now enabled, `0x80` fires 162 times across the same 21-song/20s sample, confirming the
  mechanism is live. What's NOT yet confirmed: whether it produces a *correct* loop back to a
  musically sensible earlier point (the two list levels' exact semantics are still PARTIAL, per
  §12.4.3's `0x80` row) — that needs a longer render and a check that the resulting stream position
  matches a sensible repeat point, not just that the jump executes.
- **Struct offset `0x00`, `0x20`, and `0x2f`**, and the song header's first word (→`[0x5630]`), are
  confirmed to exist and be written/read by name, but their downstream consumption was not traced
  far enough to characterize what they actually control.
- **Global-params escape bytes 12-15** (§6.2, written to `0x768`/`0x767`/`0x765`/`0x766`) are
  observed being *set* but their consumption elsewhere was not traced in this pass — likely
  song-wide tempo/volume/detune, not confirmed.

## 10. Reference implementation

`graphics_tools/render_tandy_sound.js` — decompresses `tandysnd.dat`, runs a faithful JS port of
the driver logic above against a 64 KB flat "memory" buffer (padded past the 21702-byte file image
since some scratch addresses, e.g. `0x5630`, fall outside the file's own extent — the real driver
evidently runs inside a larger memory allocation than just its on-disk content), drives a software
SN76489-compatible PSG (3 square-wave tone channels + 1 LFSR noise channel), and writes 16-bit PCM
WAV files. Usage: `node render_tandy_sound.js [outDir] [--songs=1,2,3] [--sfx]`. Default output:
`tandy_sounds_out/` (21 songs + optionally 18 SFX in `tandy_sounds_out/sfx/`; the SFX run also emits
`tandy_sounds_out/sfx/MANIFEST.txt`, see §11).

## 11. SFX number → game event mapping (traced in `TGALEMMI.EXE`, not by listening)

Found by tracing every call site that invokes the driver via its install vector. **`INT 0x60` and
`INT 0x61` are the two software-interrupt numbers `TGALEMMI.EXE` hooks the driver onto** (real-mode
DOS reserves `0x60`-`0x66` for user programs) — `INT 0x61` carries `AH`/`AL` exactly as documented in
§2 (confirmed directly: e.g. `MOV AX,0x0403` followed by `INT 0x61` is `AH=4,AL=3` = request SFX 3).
`INT 0x60` is used identically but exclusively for `AH=3` tune-selection calls in the sites checked —
i.e. the game splits tune-change and SFX-trigger onto two different vectors even though both reach
the same underlying driver dispatch. No `MOV AH,imm`/`MOV AX,imm` pair was ever found feeding an
indirect/far call — every invocation is a direct `INT`, confirming the driver is vector-hooked, not
called through a stored function pointer.

Every SFX/tune trigger in the game is gated by the same pair of checks: `[0x2010] == 0xff` (Tandy
sound mode selected) and `[0x24cf] & mask` (a per-trigger enable-bitmask, mask value varies 1/2/3 by
call site) — omitted below since it's identical boilerplate at every site.

The dispatcher at `FUN_1000_1c8f` is the per-object/per-lemming animation-state machine: a 16-bit
flags word at struct offset `+8` is tested bit-by-bit (priority order) to select which of ~16 action
handlers runs this tick; the same generic struct/dispatcher is shared by regular lemmings **and**
special one-off level objects (exit, results-screen cutscene, etc.), so not every bit corresponds to
a player-assignable skill. `FUN_1000_2f2e` is the skill-assignment handler (dispatches on an assigned
skill-type index at `[SI+0x82]`, values 2-9) and has two universal shared tails: one reached by every
successful assignment, one reached by every rejected/already-active one.

| SFX | Confidence | Trigger (code fact) | Likely event |
|---|---|---|---|
| 4 | **CONFIRMED** | Shared tail (`0x2fc3`) reached by every successful branch of the skill-assignment dispatcher (`FUN_1000_2f2e`) — blocker, builder, basher, miner, digger assignments all funnel here on success. | Skill successfully assigned (universal "click confirmed" chime). |
| 18 | **CONFIRMED** | Shared tail (`0x3065`) reached from multiple skill-assignment branches when the assignment is rejected (already at max count / already active), plus one direct site in an unrelated action handler with an analogous "count exhausted" check. | Skill assignment denied / rejected (universal "can't do that" buzz). |
| 5 | **CONFIRMED** | `FUN_1000_2be2`: fires exactly once, the instant a per-lemming countdown byte (`[SI+0x20]`) — set to `0x4f` (79) when the bomber skill is assigned — decrements to 0, on the branch where no conflicting state bit is set. | Bomb detonation (the actual explosion). |
| 12 | **CONFIRMED** | Same countdown-zero event as SFX 5, but on the *other* branch (a conflicting state bit already set) **and** again every 16 frames thereafter for as long as that post-explosion animation state (`+8` bit `0x8000`) keeps looping. | Bomber countdown tick/beep (repeats during the pre-explosion state). |
| 10 | **CONFIRMED** | Identical terrain-pixel-type-9 check reached independently from 3 different action handlers (bits `0x10`, `0x200`, `0x800` in the `+8` flags word) — each is a distinct digging-style skill hitting the same special terrain type. | Digging tool strikes steel / indestructible terrain (the classic "clink"). |
| 16 | PLAUSIBLE | First case (`AL==1`) of the 6-way "what does this default lemming do here" dispatch (`FUN_1000_2c9e`), gated on flags-word bit `0x4` not yet being set, sets up a distinct climbing-pose animation. | Climbing started. |
| 17 | PLAUSIBLE | 5th case (`AL==5`) of the same 6-way dispatch, gated on flags-word bit `0x1000` (the falling-distance tracking bit) not yet set, small new animation. | Fall death / splat. |
| 13 | PLAUSIBLE | 6th and last case (`AL==6`) of the same dispatch, gated on flags-word bit `0x4000`, distinct new animation. | Drowning. |
| 8 | PLAUSIBLE | Sub-branch of the flags-word-bit-`0x4` handler, reached when a distance counter (`[SI+0x23]`) stays `<= 0x3c` (60). | Successful climb (reaching the top). |
| 2 | PLAUSIBLE | `FUN_1000_028e` (per-frame UI/screen-state handler), fires when a screen-state byte `[0x52] == 0xf`. | Menu/screen-transition sound (which screen unidentified). |
| 3 | PLAUSIBLE | Same handler, fires when `[0x52] == 0x23`. | Menu/screen-transition sound (which screen unidentified). |
| 1, 6, 7, 9, 11, 14, 15 | **UNKNOWN** | No fixed-literal `AH=4` trigger site found anywhere in `TGALEMMI.EXE` for these 7 numbers. | Not identified this pass — see below, likely level/object-data-driven. |

**Important architectural finding, not just a gap:** one call site (`0x2dd3`, inside the same 6-way
default-lemming dispatch above, case `AL==4`, the "reached a special level object" case) does **not**
use a fixed literal SFX number — it sets `AH=4` and leaves `AL` populated from a byte read out of a
per-object data table (`[DI+0x1b]`, `DI` indexed off an object-instance table at absolute offset
`0x17cb`, stride `0x1c`/28 bytes) that only fires if that byte is nonzero. This is the game reading
each level object's own configured SFX number and playing it directly — i.e. it lines up exactly
with the already-documented per-object `trap_sound_effect_id` field (`GRAPHICS_FORMAT.md` object
record, offset `+27`, 1 byte). **This means several of the 18 SFX slots are level-author-assignable
per-object sounds (traps, water, exit, etc.), not fixed one-to-one game-event sounds** — which is
also the most likely explanation for the 7 "UNKNOWN" entries above: they may only ever be reached
via this data-driven path for specific levels/objects, never from a fixed code literal, so a full
mapping for those 7 would require walking actual level data's `trap_sound_effect_id` bytes rather
than game-logic disassembly.

None of this table was produced or adjusted by listening to the rendered WAVs — every row is backed
by a specific traced call site, consistent with this project's house rule (see
[[verify_against_real_screenshot]]) that internal/plausible inference must be labeled as such, not
promoted to fact.

---

## 12. Variant drivers: the other 5 gamedata packs' `TANDYSND.DAT` — **CONFIRMED** (2026-07-23)

Every gamedata pack ships its own `TANDYSND.DAT`. By MD5 there are exactly **3 distinct binaries**
across the 6 packs (`lemmings`, `oh-no-more-lemmings`, `HLemm93`, `HLemm94`, `xmaslem91`,
`xmaslem92`):

| Variant | Packs | Decompressed size | MD5 (decompressed) |
|---|---|---|---|
| **A** (already fully documented above) | `lemmings` | 21702 bytes | `bbba800ecbf1ba1aa8d80119deab60cd` |
| **B** | `oh-no-more-lemmings`, `HLemm94` | 8560 bytes | `99a434be848b7a9be506ceb7ebe3c973` |
| **C** | `HLemm93`, `xmaslem91`, `xmaslem92` | 5101 bytes | `25b1cbd738bb6109f9155e9e359dee90` |

Both B and C were disassembled the same way as variant A (Ghidra, raw binary, `x86:LE:16:Real Mode`,
function created at `0000:0000`) and cross-checked instruction-by-instruction against each other and
against variant A. Both carry the identical `"Tandy Music by Sound Images (c) 1991"` copyright
string — same vendor, same source lineage, just a different compiled revision of it, evidenced by:
the AH-dispatch chain's `DEC AH; JZ rel8` sequence for AH=1-5 is **byte-identical** between A/B/C (the
five `74 xx` relative-jump bytes match exactly across all three), and B vs. C are so close that their
disassembled instruction *mnemonics* are identical start-to-finish for every routine checked — only
the absolute address *operands* differ (confirmed by diffing the two raw binaries: differences are
small scattered runs at instruction-operand positions, never in opcode bytes). **B and C are the
same source recompiled with a smaller embedded song/SFX data set** (this is also *why* they're
smaller files — less tracker data, not less driver code), not a different implementation.

### 12.1 What does NOT need to change — same architecture, verified identical

These carry over from §1-§8 above **unchanged**, confirmed by direct disassembly of B and C:

- Same AH-dispatch shape (0=tick, 1=status, 2=stop-all, 3=request tune, 4=request SFX, 5=force
  tune-state), same 4-channel architecture (3 music + 1 SFX, `0x30` bytes apart), same **channel
  struct field layout** (every offset in §3's table, `+0x00` through `+0x2f`, confirmed field-for-field
  via disassembly of the note-on handler, channel-setup routine, and instrument-select routine).
- Same **16-byte instrument-patch record** format, byte-for-byte identical to §6.2's table — traced
  directly in both B and C's instrument-select handler and found to write the exact same struct
  fields from the exact same 16 byte positions, including the `0x2f` global-params escape sub-block.
- Same **song header layout** (§5): word1 (misc, unused) → word instrTableOffset → byte tickReload →
  3× channel-setup words, and the same "channel setup aborts entire load on a zero word" quirk.
- Same **tracker byte-stream base ranges**: `0x00-0x7f` note-on, `0xb0-0xbf` nextAttackLevel,
  `0xc0-0xdf` instrument-select, `0xe0-0xff` portaTarget-prefix — unchanged semantics and unchanged
  byte-range boundaries.
- Same **SFX trigger** mechanics (§7): priority arbitration (lower value wins), fixed SFX instrument
  bank separate from the current song's table, valid raw SFX range `1-18`.
- **Implication for `tandyAudioEngine.js`/`tandySfxMapping.js`: none of the actual byte-level parsing
  logic (`TandyDriver`'s method bodies) needs to change.** What's needed is (a) a second and third set
  of the address constants currently hardcoded as top-level `const`s, selected by which binary was
  loaded, and (b) the two real behavioral differences in §12.4 below.

### 12.2 Constant table — Variant B (`oh-no-more-lemmings`, `HLemm94`)

```
CH               = [0x8e0, 0x910, 0x940, 0x970]   // channel 1, 2, 3, SFX (was [0x89a,0x8ca,0x8fa,0x92a])
PITCH_TABLE      = 0x850                          // (was 0x809)
SONG_TABLE       = 0x9a2                          // word LE — see 12.5, only 6 real entries despite a 21-slot bound
SFX_TABLE        = 0x2087                         // word LE x18 (index 1-18) — all 18 populated
EFFECT_TABLE     = 0x7d0                          // vibrato/effect-program pointer table (was 0x7a2)
SPECIAL_CMD_TABLE= 0x799                          // NEW — see §12.4, not present/inert in variant A
SFX_INSTR_TABLE  = 0x1f77                          // fixed SFX instrument bank (was 0x52da)

// control bytes (all single bytes unless noted)
tuneRequest        = 0x7a   // AH=3 target (was 0x4a)
curTuneState       = 0x7b   // AH=5 target (was 0x4b)
sfxRequest         = 0x7c   // AH=4 target (was 0x4c)
pendingTuneScratch = 0x7cf  // internal to serviceSongLoad (was 0x7a1)
activeSfxPriority  = 0x7d   // (was 0x4d)
tickCounterGlobal  = 0x7ce  // (was 0x7a0)
tickReload         = 0x7cd  // (was 0x79f)
globalTranspose    = 0x790  // small in-file address, NOT a far scratch address like variant A's 0x5958
songInstrTablePtr  = 0x9a0  // word, current song's instrument-table base (was 0x95a)
noiseMask          = 0x798  // (was 0x76a)
noiseVolumeResolved= 0x797  // (was 0x769)
psgPortWord        = 0x7e   // word — see §12.4.1, NOT present as a fixed concept in variant A
globalEscapeBytes  = [0x796, 0x795, 0x793, 0x794]  // (was [0x768,0x767,0x765,0x766])
stopAll (jump target)   = 0x66f
serviceSongLoad         = 0x1a4
processChannel          = 0x23a
sfxTrigger              = 0x749
writeHardware           = 0x10a
```

### 12.3 Constant table — Variant C (`HLemm93`, `xmaslem91`, `xmaslem92`)

Same structure as B, addresses shifted again (this is the file `tandyAudioEngine.js`'s own
`KNOWN_GOOD_ROM_SIZE` comment already flagged as producing garbage if variant A's addresses are
reused against it — confirmed here with variant C's own *correct* addresses instead):

```
CH               = [0x8ea, 0x91a, 0x94a, 0x97a]
PITCH_TABLE      = 0x859
SONG_TABLE       = 0x9ac        // word LE — only 3 valid slots, see §12.5 (driver itself enforces this: AH=3 rejects AL>=4)
SFX_TABLE        = 0x1311       // word LE x18 (index 1-18) — all 18 populated
EFFECT_TABLE     = 0x7d9
SPECIAL_CMD_TABLE= 0x7a2
SFX_INSTR_TABLE  = 0x1201

tuneRequest        = 0x7a
curTuneState       = 0x7b
sfxRequest         = 0x7c
pendingTuneScratch = 0x7d8
activeSfxPriority  = 0x7d
tickCounterGlobal  = 0x7d7
tickReload         = 0x7d6
globalTranspose    = 0x799
songInstrTablePtr  = 0x9aa
noiseMask          = 0x7a1
noiseVolumeResolved= 0x7a0
psgPortWord        = 0x7e
globalEscapeBytes  = [0x79f, 0x79e, 0x79c, 0x79d]
stopAll (jump target)   = 0x66c
serviceSongLoad         = 0x1a4
processChannel          = 0x23a
sfxTrigger              = 0x752
writeHardware           = 0x10a
```

Both variants' song-header/instrument-select/note-on routines were independently disassembled (not
assumed-by-analogy) to extract these addresses — every constant above was read directly out of a
`MOV`/`ADD`/`CMP` immediate operand in the traced code, the same standard this document already holds
itself to for variant A.

### 12.4 Genuine behavioral differences (not just relocated addresses)

Four real differences were found, beyond addresses moving. Three are almost certainly irrelevant to
a software (non-hardware) reimplementation; the fourth is a **do-not-skip** item.

#### 12.4.1 AH=1 now does real Tandy/port detection (irrelevant for a JS port)

Variant A's AH=1 is a trivial `AL=0; IRET` status stub (§2). Variants B/C's AH=1 is a real detection
routine: reads the BIOS equipment word (`INT 0x1a, AX=0x8100`), and if a specific ROM signature byte
at `F000:C000` equals `0x21`, sets a **PSG I/O port word** (`psgPortWord` above) to `0xC0` (the real
Tandy 1000 SN76489 port) and returns `AL=1` (detected); otherwise derives a fallback port from the
BIOS equipment word (`(equipWord >> ...) - 4`) and still returns `AL=1`. `writeHardware` (`0x10a`)
reads this port word before every `OUT` — i.e. **the real driver auto-detects its own I/O port instead
of hardcoding `0xC0`.**

**This does not need porting.** `tandyAudioEngine.js`'s `TandyDriver` doesn't do real port I/O at all
— `writeHardware()` computes `periods[]`/`reg.a[]`/`reg.noise` directly as software state, with no
`OUT` instruction anywhere, so there's no real hardware to detect and no port number that matters.
Mentioned here only so the "why does AH=1 look so different" question doesn't cause confusion later.

#### 12.4.2 Wider vibrato/effect-program range: `0x98-0xaf` (24 slots), not `0xa0-0xaf` (16 slots)

§6's `0xa0-0xaf` range (12 valid effect-program slots) is confirmed unchanged in *meaning*, but the
byte-range boundary moved: variants B/C treat `0x98-0xaf` (24 possible values) as the effect-select
range, dispatching everything below `0x98` through the new special-command table (§12.4.3) instead.
`EFFECT_TABLE` in §12.2/12.3 is a plain word-LE pointer table exactly like variant A's, just at a
different base and covering (potentially) more entries — how many of the 24 slots are actually
populated with real (non-garbage) pointers in each pack's shipped data was not surveyed in this pass;
apply the same plausibility check used in §12.5 before trusting a slot.

#### 12.4.3 A fully-populated 24-entry special-command table for `0x80-0x97` — present in ALL THREE variants, **must be implemented, not skipped**

Variant A's §6 marked `0x80-0x9f` as "not directly handled by any range check... UNVERIFIED whether
real streams ever emit it," and this section originally documented the table as B/C-exclusive.
**Both of those were wrong — variant A has this exact table too, just never recognized.**

Confirmed directly: variant A's own `processChannel` has an indirect jump-table CALL for exactly
this byte range that Ghidra's static analysis couldn't resolve ("could not recover jumptable, too
many branches"), which is why an earlier pass read it as unstructured/no-op territory instead of a
real dispatch. Reading the table directly from `gamedata/lemmings/tandysnd.dat`: base **`0x76b`**,
24 valid word entries (`0x80`-`0x97` — `0x98`-`0x9a` are null, `0x9b`-`0x9f` are garbage, confirming
exactly 24 entries, not 32). Six of the 24 targets were decompiled and checked byte-for-byte against
the already-traced B/C semantics below — **`0x80`, `0x85`, `0x86`, `0x8d`, `0x8e`, `0x92`, all
identical** (the 3 most-hit-by-real-data codes, per a 20s/song frequency scan, plus 3 more for
spread). `src/tandyAudioEngine.js`'s `VARIANTS[21702].specialCmdTable` is now `0x76b` (was `null`);
the switch itself needed no changes, since it was already written generically against `this.c.*`.

**Real-world impact, confirmed:** the real SFX byte streams are saturated with these bytes — every
one of the 18 real SFX streams hits at least one within its first ~12 bytes, and the streams are
packed contiguously with no gaps (SFX 2's data literally starts 4 bytes into SFX 1's own). With the
table disabled, every one of these bytes was silently skipped as a no-op instead of executing its
real command (most commonly `0x92`, "stop"), so SFX playback just kept reading into whatever
followed — usually the *next* SFX's own data. Measured before/after in
`graphics_tools/render_tandy_sound.js --sfx`: pre-fix RMS across the 18 SFX was a smooth,
monotonically decreasing sequence (`0.1607` down to `0.1133`) — the exact signature of 18 streams
converging onto shared trailing data; post-fix RMS is scattered with no such pattern (`0.0082`-
`0.0521`), each SFX now terminating/behaving on its own real command sequence. Real music data also
hits these bytes — 236 occurrences across a 20s/song sample of all 21 songs, 156 of them `0x80`
(see §9's loop/end-behavior note, updated below) — so this was not an SFX-only bug.

The rest of this subsection (traced instruction-by-instruction for variant B, cross-checked
structurally against variant C) remains accurate for B/C's own copy of the same table:

**This is the single highest-risk item for a correct port.** Exactly like the AdLib driver's `0x84`
operand-length bug (`SOUND_FORMAT_ADLIB.md` §6.2) taught: getting a command's *operand length* wrong
desyncs the entire rest of that channel's stream into garbage. The table below gives the operand
length for all 24 — implement the dispatch and consume exactly this many stream bytes per command,
even for the ones whose deeper semantics are left PARTIAL below.

| Byte | Stream operand bytes | Behavior (traced) | Confidence |
|---|---|---|---|
| `0x80` | **0** | Loop/jump via a **two-level indirect list read from the channel's own `+0x00` field** (not the tracker stream) — read word at `[+0x00]`; if nonzero, `+0x9a2`-relative-ize it and jump there; if the list is exhausted (reads 0), fall through to a second-level list read (same pattern again) to find the real target. Resolves variant A's own `+0x00` field, previously "CONFIRMED to exist... not observed read elsewhere" (§3) — variant A's own copy of this table (base `0x76b`, §12.4.3 above) actively uses this as its real loop/end mechanism: `0x80` is real music data's most common special-command byte (156 of 236 hits in a 20s/song sample of all 21 songs), very likely the answer to §9's open "how do songs loop/end" question. | CONFIRMED structure, PARTIAL semantics (what populates the two list levels wasn't traced) |
| `0x81` | **0** | `+0x12 = 1` (arpeggio-rate-like field), re-enter stream loop. | CONFIRMED |
| `0x82` | **0** | `+0x12 = 0xff` (i.e. -1 signed). | CONFIRMED |
| `0x83` | **2** | byte→`+0x13` (portaThreshold); next byte's nibbles→`+0x1a`/`+0x1b` (env stage-3 rate) and, ANDed with `0xf`, a THIRD byte→`+0x14` (sustainLevel) — i.e. 2 stream bytes total, matching the instrument record's own byte 7/8 nibble-split pattern (§6.2). Live envelope-stage-3 reprogram. | CONFIRMED |
| `0x84` | **0** | Clears `flags` bit0 (vibrato/effect-program active). | CONFIRMED |
| `0x85` | **3** | word→`+0x20`; byte→`+0x1f` (pitchBendCountdown); sets `flags` bit1. **Resolves variant A's own `+0x20` field**, previously "UNVERIFIED... named but unused" (§3) — it's a second pitch-bend delta register, and variant A's own copy of this table (base `0x76b`) means `+0x20` is a genuinely live field for that variant too, not a curiosity. Decompiled and confirmed byte-for-byte identical for variant A's own `0x85` target (`0x506`). | CONFIRMED |
| `0x86` | **5** | word→`+0x22` (pitchBendCounterInit, already-known field); word→`+0x20` (again — shared between both pitch-bend gates); byte→`+0x24` (pitchBendFlagByte); sets `flags` bit2. Decompiled variant A's own `0x86` target (`0x51a`): identical register writes, then jumps to `FUN_0000_023d` — decompiled that too and it's byte-for-byte the same "read next stream byte" loop as `processChannel`'s own body (just entered via a different label), i.e. functionally equivalent to re-entering the stream loop. | CONFIRMED |
| `0x87` | **0** | Clears `flags` bit2. | CONFIRMED |
| `0x88` | **3** | byte→`+0x25` (portaRate); byte→`+0x26`/`+0x27` (portaCounterHi/Lo, same value); byte→`+0x28` (envRate2, doubled into `+0x29`); sets `flags` bits 3+6. Live portamento reprogram, mirrors the instrument record's own portamento fields (§6.2 bytes 8-10). | CONFIRMED |
| `0x89` | **0** | Clears `flags` bit3. | CONFIRMED |
| `0x8a` | **0** | `+0x2e &= ~(+0x2f)` (bitwise), then also clears `flags` bit0 (falls through into `0x84`'s code). | CONFIRMED |
| `0x8b` | **4** | Reads 4 bytes into the same 4 "global escape" targets as the instrument record's own `0x2f`-escape trailer (§6.2 bytes 12-15) — i.e. a standalone version of that sub-block, usable without a full instrument-select. Then `+0x2e \|= +0x2f`. | CONFIRMED |
| `0x8c` | **4** | **Identical to `0x8b`** — literally falls through into the same code (confirmed alias, not a transcription error). | CONFIRMED |
| `0x8d` | **0** | Hold/tie — jumps directly into the shared note-on **epilogue** (store `streamPtr`, `tickCounter = portaTarget`), skipping pitch/envelope retrigger entirely. Decompiled variant A's own `0x8d` target (`0x28e`): byte-for-byte identical. | CONFIRMED for all three variants |
| `0x8e` | **0** | Mute/rest — `+0x8 = 0` (attackLevel forced to silence) then jumps into the same shared epilogue as `0x8d`. A "silent hold," distinct from `0x8d`'s "continue sounding." Decompiled variant A's own `0x8e` target (`0x298`): byte-for-byte identical (zeroes attackLevel, calls the `0x8d` routine). | CONFIRMED for all three variants |
| `0x8f` | **1** | byte→`+0x2c` (transpose) directly, re-enter stream loop. | CONFIRMED |
| `0x90` | **0** | Jumps directly into **`stopAll`** mid-stream — silences all 4 hardware channels, resets PC-speaker gate, clears song/tune state. Exact structural analog of the AdLib driver's `0x83` "stop-all-sound, mid-stream" command. | CONFIRMED |
| `0x91` | **0** | Forces the "list exhausted" branch of `0x80`'s loop logic directly (skips the normal-case fast path). | CONFIRMED structure, same PARTIAL semantics as `0x80` |
| `0x92` | **0** | Clears `activeSfxPriority` to 0 and **returns immediately** (does not loop back into the stream reader) — exact structural analog of the AdLib driver's `0x85` "channel-stop" command. Decompiled variant A's own `0x92` target (`0x62f`): `*(byte*)0x4d = 0; return;` — `0x4d` is `activeSfxPriority`, byte-for-byte identical. This is the specific command whose absence caused variant A's SFX to bleed into each other instead of stopping cleanly (§12.4.3 above). | CONFIRMED for all three variants |
| `0x93` | **0** | Triggers a fixed/built-in note: computes a note value from a small constant minus `transpose`, feeds it into the shared note-on **prologue** (pitch/envelope retrigger runs normally), and along the way hardcodes a fixed instrument-like payload and a fixed effect-program pointer. A "built-in percussion/special-instrument" trigger. | CONFIRMED structure, PARTIAL (exact musical intent of the hardcoded payload not characterized) |
| `0x94` | **0** | True no-op — jumps straight back into the stream loop. | CONFIRMED |
| `0x95` | **0** | Same shape as `0x93` (fixed built-in note trigger via the prologue), different hardcoded constants. | CONFIRMED structure, PARTIAL (same caveat as `0x93`) |
| `0x96` | **1** | byte→**global transpose** (the same far-scratch address §6.1's pitch formula reads) — i.e. a live, mid-stream "change global transpose" command. Variant A only ever resets this to 0 at song-load time (§5); this exposes it as a real mid-song command. | CONFIRMED |
| `0x97` | **1** | byte→**tickReload** (the same global tempo-divisor byte §5 sets once at song load) — i.e. a live, mid-stream tempo-change command. Not present as a mid-stream capability in variant A. | CONFIRMED |

All 24 targets were confirmed present (not aliasing into unrelated code, unlike the song-table
aliasing found in §12.5) by direct disassembly of every listed address for variant B, then
cross-checked structurally against variant C's own jump table (identical relative code, addresses
shifted by the exact same constant as every other shared routine — see §12's opening paragraph).

### 12.5 Real song/SFX counts — do not trust "nonzero pointer = valid tune"

The existing `tandyAudioEngine.js` scans `SONG_TABLE` for nonzero pointers to build its tune list
(`getRom()`). That check is **not sufficient** on its own for variant B: naively scanning all 21
theoretical slots finds 20 "non-empty" entries, but most are garbage — variant B's *real* song table
is only **6 entries long**, and reading slots 7-21 actually reads into **song 1's own header bytes**
(confirmed: "song 7"'s bogus pointer value `0x4400` is byte-identical to song 1's own header's first
word at that exact overlapping address). The driver's own AH=3 validity check (`CMP AL,0x16`) is a
generic bound inherited unchanged from a version of the source that supported more songs — it does
NOT mean this particular compiled data actually has that many.

**Correct validation approach** (confirmed working, used to produce the counts below): a table entry
is only a real song if (a) the pointer value is nonzero, (b) the pointer lands past the driver's own
code (i.e., `> CH[0]` is a safe rough bound, since real song-header/instrument/tracker data all live
in the same region as or after the channel structs), and (c) the byte read as `tickReload` at the
expected header offset is a small plausible value (this project's convention: `1-20`; every real
value found was `2-9`, consistent with variant A's own confirmed `4-9` spread).

| Variant | Real song count | Tick-reload values found | Real SFX count |
|---|---|---|---|
| A (`lemmings`) | 21 (already documented) | `4,5,5,6,7,7,7,8,8,9×11` | 18 |
| B (`oh-no-more-lemmings`/`HLemm94`) | **6** (slots 1-6; slots 7-21 are aliased garbage, see above) | `4,3,4,6,7,6` | 18 (all slots 1-18 populated with plausible pointers) |
| C (`HLemm93`/`xmaslem91`/`xmaslem92`) | **3** (driver itself enforces this: AH=3 rejects `AL>=4`, i.e. the compiled bound is 3, not inherited-and-unused like B's) | `4,6,9` | 18 (all slots 1-18 populated with plausible pointers) |

SFX tables for both B and C were spot-checked at the pointer level (not full tracker-stream parses):
every one of the 18 entries in both variants points past the code region and to a byte in the
`0xc1-0xd1` range (a real instrument-select tracker byte) — strong evidence all 18 are genuinely
populated real SFX for both variants, unlike the song table's aliasing problem. Both variants'
first-instrument-selected-per-SFX sequence (`c1,c2,c3,c4,c3,c5,c6,c7,c8,c9,ca,cb,cc,cd,ce,cf,d0,d1`)
is identical between B and C, suggesting the SFX bank itself may be shared/very similar data across
both variants (not independently verified beyond this first-byte check).

### 12.6 What needs to change in `tandyAudioEngine.js` / `tandySfxMapping.js`

Everything below is guidance for implementing this — the actual code is intentionally not modified
here.

1. **Add per-variant constant sets.** Replace the single top-level `PITCH_TABLE`/`SONG_TABLE`/
   `SFX_TABLE`/`EFFECT_TABLE`/`CH`/`F`-adjacent-address constants with a lookup keyed by the
   decompressed ROM's byte length (already how `KNOWN_GOOD_ROM_SIZE` gates variant A) or, more
   robustly, by its MD5/content hash (three known-good hashes are in §12's opening table) — three
   variants exist, not two, so the existing binary "known-good vs. unanalyzed" gate needs to become a
   3-way (or N-way, if this pattern repeats for other packs) dispatch. Everything under `TandyDriver`
   that reads/writes these addresses can be parameterized off one such constants object per variant;
   the method bodies themselves (§12.1) don't need logic changes.
2. **Implement the `0x80-0x97` special-command dispatch** (§12.4.3) for variants B/C — this is the one
   correctness-critical addition, since getting any operand length wrong desyncs that channel's whole
   remaining stream. The table above gives operand lengths for all 24; several (`0x93`/`0x95`'s exact
   built-in payload, `0x80`/`0x91`'s two-level loop-list semantics) are flagged PARTIAL and would
   benefit from a listening test once implemented, per this project's standing verification rule.
3. **Real per-variant song/SFX counts** (§12.5): use the plausibility-filtered count (6 for B, 3 for
   C), not a naive nonzero-pointer scan, when building each pack's tune list.
4. **`tandySfxMapping.js`**: unaffected in structure (still a 1-18 raw-index name map), but its single
   seeded entry (`10: 'chink'`) was traced from variant A's own game executable (`TGALEMMI.EXE`,
   §11) — whether the *same* SFX index means the same event in variants B/C's own game executables
   (`oh-no-more-lemmings`/`HLemm93`/`HLemm94`/`xmaslem91`/`xmaslem92` each presumably has its own
   executable) was not checked in this pass. Given all 18 SFX slots' *first instrument byte* sequence
   is identical between B and C (§12.5) and plausibly close to variant A's own bank, index 10 is a
   reasonable starting guess for B/C too, but should be confirmed the same way variant A's was
   (call-site tracing in each pack's own executable, or a listening pass) before trusting it blindly.
5. **AH=1's port auto-detection** (§12.4.1) needs no porting — noted only to avoid confusion.
6. **Effect-table range widened to `0x98-0xaf`** (§12.4.2) for variants B/C — update the byte-range
   boundary check alongside the new special-command dispatch, since both share the same "is this byte
   below the instrument-select/prefix ranges" branch point in the original code.

**Applied to production (2026-07-23):** all 6 items above are implemented in `src/tandyAudioEngine.js`.
A `VARIANTS` table (keyed by decompressed ROM byte length) replaces the old single-variant top-level
constants; `TandyDriver` takes a variant config in its constructor and every method reads its own
addresses off `this.c` instead of a hardcoded module-level const. The `0x80-0x97` dispatch (item 2)
is implemented for all 24 commands with the documented operand lengths — the PARTIAL ones (`0x80`/
`0x91`'s loop-list jump target, `0x93`/`0x95`'s hardcoded built-in-note payload) are either a best-
effort per the structural description (`0x80`/`0x91`) or a safe no-op that still consumes the
documented 0 operand bytes rather than fabricate unconfirmed constants (`0x93`/`0x95`) — a listening
pass to firm these up, per this project's standing verification rule, hasn't happened yet. Item 3's
per-variant song counts are the hardcoded `realSongCount` values from §12.5's own table (21/6/3), not
a re-derived plausibility filter. Item 4 (`tandySfxMapping.js`'s single seeded entry) was deliberately
left as-is — extending it to B/C needs its own confirmation pass, out of scope for this port.
