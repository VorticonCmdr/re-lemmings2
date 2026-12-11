# DOS Lemmings PC-Speaker Sound Format — Technical Reference

Reverse-engineered from **`main.dat` section 5** (not a standalone `.dat` file — see §1), the
built-in PC-speaker fallback driver bundled with the original 1991 DOS Lemmings. Unlike
`TANDYSND.DAT` (`SOUND_FORMAT.md`) and `ADLIB.DAT` (`SOUND_FORMAT_ADLIB.md`), this driver has **no
separate licensed-middleware file, no tracker format, and no background music** — it is a tiny
(758-byte) in-house fallback: 23 canned single-tone pitch-sweep "patches" plus ~380 bytes of driver
code, used only when no sound card is present. Analyzed with Ghidra against both the raw
decompressed 758-byte blob (disassembled with `capstone`, `CS_ARCH_X86, CS_MODE_16`) and
`lemmings/VGALEMMI.EXE` (to trace how and when the game actually calls it), and verified with a
from-scratch JS reimplementation that renders real WAV audio (`graphics_tools/render_pcspeaker_sound.js`).

**Status markers** follow `GRAPHICS_FORMAT.md`'s convention: **VERIFIED** (checksum/byte-exact or
confirmed against a known reference), **CONFIRMED** (traced directly in disassembly, internally
consistent), **PLAUSIBLE** (a specific traced code fact, but the semantic interpretation is inferred
rather than proven), **PARTIAL** (working but not fully closed out).

Reference implementation: `graphics_tools/render_pcspeaker_sound.js`.

---

## 1. Location and file-level wrapper — **VERIFIED**

This driver is **not** a standalone file the way `TANDYSND.DAT`/`ADLIB.DAT` are. It's **section 5**
of `main.dat` — the same LZ-compressed multi-section container used for the game's graphics data
(`GRAPHICS_FORMAT.md` §3; same decompressor, `graphics_tools/lem_decompress.js`). `main.dat` has 7
sections total; sections 0/3/4 are lemming sprite data (`GRAPHICS_FORMAT.md` §6.6), 1/2/6 are
unrelated small tables, and **section 5 decompresses to exactly 758 bytes** — raw x86 real-mode code
with no EXE header, the same "driver blob" shape as `TANDYSND.DAT`/`ADLIB.DAT`, just embedded inline
instead of shipped as its own file.

**Confirmed byte-identical across every game variant in this repo**: `lemmings`, `HLemm93`,
`HLemm94`, `xmaslem91`, `xmaslem92`, and both halves of `oh-no-more-lemmings`'s `MAIN.DAT` (which
stores the whole section set twice, once per game-half) all decompress section 5 to the exact same
758 bytes, byte-for-byte. This is the actual reason no dedicated `PCSPKR.DAT` file exists: unlike
Tandy PSG or AdLib OPL2, a PC speaker can only produce a single on/off square wave, so there's no
sample/song data large enough to justify its own file — the whole driver fits comfortably inline.

No embedded copyright/vendor string was found anywhere in the 758 bytes (a full-blob ASCII-run scan
found only coincidental printable-byte sequences that are actually opcode bytes, e.g. `"SQRVW"` at
offset `0x183` is really the `PUSH BX/CX/DX/SI/DI` opcodes `53 51 52 56 57`) — unlike `TANDYSND.DAT`/
`ADLIB.DAT`'s `"...Sound Images (c) 1991"` credits. Consistent with this being a compact in-house
fallback rather than licensed third-party middleware.

---

## 2. Driver entry point — AH-dispatch API — **CONFIRMED**

The blob's code starts at offset `0x188` (everything before that is the patch table, §3). Entry
prologue is textbook ISR shape:

```
push ds
push cs
pop  ds          ; force DS=CS so the driver's own internal offsets resolve regardless of caller's DS
xor  bh, bh
mov  bl, ah      ; BL = command number, from AH
sub  ah, 0x10
ja   fallback    ; AH > 0x10 (17) goes to a generic byte-read/write fallback path, not used by any
                 ; traced caller (see §9) — not characterized further here
shl  bl, 1
call word ptr [bx + 0x1e]   ; BX = command*2, jump table base 0x1e
pop  ds
pop  di / si / dx / cx / bx
iret
```

Jump table read directly from the file bytes (word LE, base `0x1e`):

| AH | Target | Handler |
|----|--------|---------|
| 0 | `0x01d4` | **Tick/service** — advance the currently-playing patch by one tick (§5) |
| 1 | `0x024f` | **Reset/silence** — trivial (§6) |
| 2 | `0x0000` | *(unresolved — see below)* |
| 3 | `0x01b0` | **Select + play a patch** (§4) |
| 4 | `0x0000` | *(unresolved — see below)* |
| 5–16 | *(reads into patch-table data)* | *(unresolved — see below)* |

Only AH=0, 1, 3 resolve to real code inside the 758-byte blob. Every other slot from AH=5 onward
reads directly into the patch table's own byte data (§3) rather than a real address — e.g. AH=5's
"target" `0x0320` is exactly patch 0's first two bytes (`baseFreq`) reinterpreted as an address. AH=2
and AH=4 sit in the small gap between the real handlers and the patch table (`0x22`/`0x26`) and
happen to read as literal zero. The `sub ah,0x10; ja` bound that permits indices up to 16 is very
likely defensive/inherited boilerplate rather than an intentionally-sized table — the same pattern
`SOUND_FORMAT.md` §12.5 already documented for the Tandy driver's variant B/C (`CMP AL,0x16` bound
inherited from a version of the source that supported more slots than the compiled data actually
has). **Traced directly in `VGALEMMI.EXE` (§9) that the game never calls AH=2 or AH=4 on this
driver** — the empty slots are simply unreachable in practice, not a bug.

---

## 3. Patch record format — **CONFIRMED**

Offset `0x28`–`0x180` (345 bytes) is a table of **23 fixed 15-byte "patch" records**, indices 0–22.
Confirmed exact count and bounds: `23 × 15 = 345`, and `0x28 + 345 = 0x181` — 7 padding bytes, then
real code begins at `0x188`. No external SFX/song file is read anywhere; this table is the *entire*
sound data this driver has access to.

| Offset | Size | Field | Meaning |
|---|---|---|---|
| +0 | word | `baseFreq` | PIT divisor added into the pitch accumulator every tick |
| +2 | word | `accumSeed` | Initial value of the running pitch accumulator |
| +4 | word | `altFreq` | Periodically **overwrites** the accumulator outright (a "snap-back" reference point) |
| +6 | word | `stepA` | One of two alternating deltas added to the accumulator |
| +8 | word | `stepB` | The other alternating delta |
| +10 | byte | `stepSelectMask` | Rotated 1 bit per reload; the evicted bit selects `stepA` (1) or `stepB` (0) |
| +11 | byte | `gateMask` | Rotated 1 bit per tick; evicted bit = 1 means "silent this tick" (§5) |
| +12 | byte | `duration` | Ticks until auto-silence — every patch is a **bounded, self-terminating one-shot**, never a loop |
| +13 | byte | `altFreqReload` | Reload value for the "ticks until `altFreq` snap-back" counter |
| +14 | byte | `stepReload` | Reload value for the "ticks until `stepSelectMask` rotates" counter |

All words/bytes are read directly out of the table; every field above is a byte-for-byte disassembly
fact (which register loads from which offset), not inferred from behavior.

---

## 4. AH=3 — select and play a patch (`0x01b0`) — **CONFIRMED**

```
mov cx, 0xf              ; 15 (record stride)
mov bx, 0x28              ; table base
imul cl                   ; ax = al(patch index) * 15
add bx, ax                 ; bx = 0x28 + index*15
mov si, 0xa                 ; destination = local offset 0xa
mov byte ptr [1], ch        ; ch = 0 here (from "mov cx,0xf" above) -> local[1] = 0
[loop 15 times: copy byte [bx++] to [si++]]     ; copies the whole 15-byte record verbatim
mov ax, word ptr [0x17]      ; = the just-copied reload word (record bytes 13-14)
mov word ptr [8], ax          ; seeds BOTH the altFreq-reload counter (low byte) and the
                               ; step-reload counter (high byte) to their starting values in one write
dec byte ptr [1]               ; local[1]: 0 -> 0xFF ("active" flag; any nonzero value is "true")
ret
```

`AL` is the patch index (0–22), read directly as an array index — i.e. **the tune/patch number the
game requests is literally the array index**, no remapping. This is the *only* command that starts a
sound; there is no separate "note" concept, no sequencing beyond what one patch's own drift program
produces (§5), and no automatic replay — once a patch's `duration` counts out, the driver goes
silent and stays silent until another AH=3 call arrives.

---

## 5. AH=0 — per-tick service routine (`0x01d4`–`0x024e`) — **CONFIRMED**

Called once per game tick (~18.2065 Hz, the un-reprogrammed BIOS PIT rollover — see §12)
regardless of whether a patch is active. Ported
1:1 from the disassembly (register names below match `graphics_tools/render_pcspeaker_sound.js`):

```
cx = 2                      ; unconditional every call — the "silence" idiom (§5.1)
if (!active) goto writeHardware(cx)     ; nothing playing: just reprogram/confirm silence

duration--
if (duration == 0):
    active = false
    goto writeHardware(cx)               ; the tick that ends a note is itself silent, not one more tone

stepCounter--
if (stepCounter == 0):
    stepCounter = stepReload              ; NOTE: raw 8-bit reload, including 0 — see §5.2
    rotate stepSelectMask right 1 bit; carry = evicted bit
    accumulator += (carry ? stepA : stepB)

pitch = accumulator + baseFreq

altFreqCounter--
if (altFreqCounter == 0):
    altFreqCounter = altFreqReload         ; same 8-bit-wraparound caveat as above
    pitch = altFreq                        ; OVERRIDES the accumulator+baseFreq computation above

accumulator = pitch      ; note: base/altFreq gets baked back into the accumulator every cycle —
                          ; replicated faithfully, not "fixed"; it's bounded/self-correcting because
                          ; of the periodic altFreq snap-back, not a bug that needs normalizing

rotate gateMask right 1 bit; carry = evicted bit
if (!carry): cx = pitch   ; only reprogram the divisor if this tick's gate bit allows it

writeHardware(cx):
    if (cx != cachedDivisor):        ; avoid redundant PIT writes
        out 0x43, 0xB6               ; PIT command word: channel 2, mode 3 (square wave), binary
        out 0x42, low(cx)
        out 0x42, high(cx)
        cachedDivisor = cx
    al = in(0x61); al |= 3; out 0x61, al   ; ensure PIT-2-gate + speaker-data bits are enabled
```

### 5.1 The `cx = 2` silence idiom

`cx` is unconditionally reset to `2` at the very top of *every* AH=0 call — not just when inactive.
It only becomes the newly computed pitch if the gate-mask rotation for this tick allows it (`carry ==
0`); if the gate says "silent" (`carry == 1`), `cx` is simply left at its reset value of `2`. A PIT
divisor of 2 corresponds to `1193182 / 2 ≈ 596591 Hz` — far above both audible range and what a real
PC speaker can reproduce, i.e. this is the driver's way of encoding silence using the same code path
as a real tone, with no separate branch needed. **`gateMask` therefore encodes a per-tick
audible/silent rhythm pattern** (not a "hold the previous pitch" flag, as an earlier pass of this
investigation initially assumed before checking the actual reset behavior) — every tick genuinely
starts from silence and only becomes a tone if that tick's gate bit says so.

### 5.2 Zero-reload counters wrap, they do not fire immediately — a real footgun

`stepReload`/`altFreqReload` are raw 8-bit counters, seeded from the patch's byte **verbatim,
including 0**. A `DEC` on a counter that's already `0` wraps to `255` (`0xFF`) in real 8086
arithmetic — it does **not** immediately re-trigger. A reload byte of `0` therefore means "this
counter effectively never fires again within a normal patch's lifetime" (~256 ticks to wrap back to
0), not "fires every tick." **This was an actual bug caught while building the JS reference
implementation**: an early version defaulted a `0` reload to a JS-safe fallback (`|| 1` / `|| 0x100`),
which produced a spurious ~74.5 kHz tick on the "skill assigned" patch (tune 19, which has
`altFreqReload = 0`) until caught by inspecting the concrete per-tick frequency sequence rather than
just listening to the waveform. Fixed by using pure 8-bit wraparound (`(x - 1) & 0xff`) with no
special-casing of zero.

---

## 6. AH=1 — reset/silence (`0x024f`) — **CONFIRMED**

```
xor al, al
mov [1], al    ; local[1] = 0 -> deactivates whatever patch was playing
ret
```

Trivial — no hardware writes of its own; the *next* AH=0 tick call will naturally output silence
once it sees `active == false`.

---

## 7. Hardware output — 8253/8254 PIT + PC-speaker gate — **CONFIRMED**

Standard real-mode PC speaker programming, textbook and unambiguous (see the `writeHardware` block
in §5):

- `OUT 0x43, 0xB6` — PIT command register: select channel 2, access mode lobyte/hibyte, mode 3
  (square wave generator), binary counting.
- `OUT 0x42, low(divisor)` then `OUT 0x42, high(divisor)` — channel 2's 16-bit frequency divisor;
  audible frequency = `1193182 / divisor` Hz (standard 8253/8254 input clock).
- `IN AL, 0x61; OR AL, 3; OUT 0x61, AL` — sets bits 0 and 1 of the 8255 port B: bit 0 gates PIT
  channel 2's output into the speaker circuit, bit 1 enables the speaker-data path. This is the
  textbook PC-speaker-enable sequence, done unconditionally on every tick regardless of whether a
  tone or silence (`cx=2`) is being programmed.

---

## 8. Loading — when this driver is used — **CONFIRMED** (traced in `VGALEMMI.EXE`)

Traced the `main.dat` loader, `FUN_1000_58d2` → `FUN_1000_1baf` (the latter is the exact same LZ
bitstream decompressor documented in `GRAPHICS_FORMAT.md` §3). Sections 0–4 of `main.dat` load
unconditionally; **section 5 loads only if byte `[DS:0x200e] == 0xFF`**, after which the decompressed
758 bytes are relocated from the load buffer to a fixed home at segment offset `0xa0`.

`[0x200e]` is set to `0xFF` by the `-d` or `-x` command-line switches (found in the argument parser,
`FUN_1000_1293`, alongside `-a` → AdLib flag `[0x2010]`, `-o`/`-p` → other card-specific setup) — and
almost certainly also by runtime hardware auto-detection when no AdLib/Tandy card is found, though
the exact auto-detect write site wasn't traced this pass. This confirms section 5 is genuinely the
**no-sound-card fallback**, loaded on demand rather than always resident.

`VGALEMMI.EXE` is a VGA+AdLib+PC-speaker build; **Tandy support lives entirely in the separate
`TGALEMMI.EXE`** binary (`SOUND_FORMAT.md`), which has no PC-speaker-fallback branching at all since
it's Tandy-only.

---

## 9. Tune-index → game-event mapping — traced in `VGALEMMI.EXE`

Mirrors `SOUND_FORMAT.md` §11's method (tracing every call site that invokes the driver via its
install vector) applied to this driver instead. `VGALEMMI.EXE` hooks the same `INT 0x60`/`INT 0x61`
vectors documented for the Tandy build.

### 9.1 AH=4 (the rich per-event SFX path) never reaches this driver — **CONFIRMED**

Every per-lemming-action SFX trigger (`AH=4,AL=sfxNumber` — bomb explosion, digging-steel clink,
skill-assigned chime, etc., the same catalogue `SOUND_FORMAT.md` §11 documents for Tandy) is wrapped
in `if (DAT_19a9_2010 == -1) { INT 0x61 }`. `DAT_19a9_2010` is the **AdLib-active** flag (set by the
`-a` switch and by the AdLib hardware-probe routine, `FUN_1000_054e`, on success) — not "any rich
driver," specifically AdLib. This is exactly why AH=4 (§2) is unreachable dead weight in this
driver's own dispatch table: `VGALEMMI.EXE` simply never sends it.

Where a fallback exists for the `DAT_19a9_2010 != -1` (non-AdLib) case, the *same* call sites instead
fire `AH=3` over `INT 0x60` with a fixed literal `AL` — a different, much smaller substitute cue
system, covered next. Where no such fallback branch exists at all (several of §11's SFX, e.g.
falling-death, drowning), those specific events are **silent** in PC-speaker mode.

### 9.2 The "tune" index space — **CONFIRMED**, and it is NOT background music

The game's central per-level tune selector, `FUN_1000_482f`, writes the byte that becomes `AL` at
this driver's main `AH=3` call site (`FUN_1000_031e` @ `0x3b4`: `MOV AL,[0x54]; MOV AH,3; INT 0x61`).
It reads from one of two tables **embedded directly in code**:

- **17-entry rotation table** at `CS:0x4877`: `6, 7, 8, 10, 11, 4, 12, 13, 14, 15, 5, 16, 17, 18,
  19, 20, 21` — advanced one step per call. This is tunes **4–21 except 9**, and matches almost
  exactly `SOUND_FORMAT.md` §12.5's independently-confirmed **21 real Tandy songs** for this same
  game pack — i.e. the tune-number space is shared game-wide across every sound backend, PC speaker
  included; each of this driver's canned patches is standing in for one Tandy/AdLib song index.
- **4-entry "forced tune" table** at `CS:0x4888`: `1, 9, 3, 2`, selected instead whenever byte
  `[DS:0xfe8]` is nonzero (`index = [0xfe8]-1`). Traced `[0xfe8]`'s *meaning* independently via the
  level loader `FUN_1000_197d`, which patches the digit character of the on-disk filename string
  `"vgaspec0.dat"` with `[0xfe8]+'/'`(=`'0'+([0xfe8]-1)`) whenever `[0xfe8] != 0` — literally the code
  that opens `vgaspecN.dat`, the already-documented "special-graphics level" terrain format
  (`GRAPHICS_FORMAT.md` §6.5a, 4 files `vgaspec0-3.dat`). So `[0xfe8]` is the **special-level
  selector**, and this table gives each of the 4 special levels' tune directly: `vgaspec0.dat`→**1**,
  `vgaspec1.dat`→**9**, `vgaspec2.dat`→**3**, `vgaspec3.dat`→**2**. This accounts for every tune
  number missing from the 17-entry rotation above — they were reserved for special levels, not
  unused.

**⚠️ Despite being requested through the same "tune number" API slot the game uses for real
background music on Tandy/AdLib, this driver never produces anything resembling a song.** Every
patch is a bounded, self-silencing one-shot (§3's `duration` field, typically well under 1.5 seconds
— see §10) with no loop mechanism found anywhere in the traced code. **This matches the real,
independently-known fact that PC-speaker-mode Lemmings has no background music at all, only
occasional beeps** — confirmed both by external research and by listening to this project's own
renders (§10). Earlier working notes in this investigation used the label "level-music rotation" for
the 17-entry table above; that label describes *which game-code path* selects the patch (the same
one used for real music on other sound cards), not what the PC-speaker output actually sounds or
functions like — treat every one of these 17 slots as a **short stinger/cue**, not a track.

### 9.3 Individual confirmed/plausible special-cue literals

| Tune | Site | Trigger | Confidence |
|---|---|---|---|
| 19 | `FUN_1000_3150`, `LAB_1000_31e5` | The shared tail reached by **every successful** skill assignment (blocker/basher/builder/miner/digger/etc.) — the same tail `SOUND_FORMAT.md` §11 documents as the source of Tandy/AdLib SFX 4. | **CONFIRMED** |
| — | `FUN_1000_3150`, `LAB_1000_3287` | The *rejected*-assignment tail (source of §11 SFX 18) has **no** `AH=3` fallback branch at all — rejected assignments are silent on PC speaker. | **CONFIRMED** |
| 2 | `FUN_1000_2ec0`, case `AL==1` | The "climbing" branch of the 6-way default-lemming dispatch (source of §11 SFX 16) — fires when climbing starts. Also `vgaspec3.dat`'s special-level tune (§9.2) — a coincidental reuse of the same number from two unrelated tables, not a conflict. | **CONFIRMED** |
| 12 | `FUN_1000_2350` | Fires on a per-lemming animation-frame-counter wraparound, gated on a terrain-type check. Exact skill/event this belongs to (builder/blocker family, by code shape) not conclusively identified — this slot is also already covered by the general rotation (§9.2), so this literal trigger may be redundant/defensive rather than a distinct cue. | **PLAUSIBLE only** |
| 0, 22 | — | No call site found this pass. | Unknown — presumed silence (0) / spare (22) |

Two other `AH=3`-shaped literals initially flagged during this investigation (`AL=0` at
`FUN_1000_6f7b`, `AL=4` at `FUN_1000_7eb2`) turned out on closer disassembly to be **VGA
Sequencer/Graphics Controller `OUT DX,AX` register writes** (ports `0x3c4`/`0x3ce`) that happened to
share the `MOV AX,0x3xx` byte shape — not sound calls. Worth remembering as a search-method pitfall
for anyone extending this table: verify a `MOV AX,0x3xx` hit's surrounding context (does it precede
an actual `INT 0x60`?) before trusting it.

---

## 10. What this actually sounds like — confirmed by listening

Rendered all 23 patches plus a medley of the 17-entry rotation with `graphics_tools/render_pcspeaker_sound.js`
and listened to the output. Every patch is a short (roughly 0.1–1.3 second), self-terminating
descending/warbling square-wave "blip" or two-note "chime" — indistinguishable in character from a
game sound effect, not from music. This is the expected, correct result: §9.2 already established
from the code that these patches can't loop or sequence into a melody, and this matches independently
known, real-world history that DOS Lemmings' PC-speaker mode shipped with no background music, only
occasional beeps. **No fix or reinterpretation was needed based on this listen** — it confirms the
code-level finding in §9.2 rather than contradicting it; the only correction made was to this
document's own *labeling* (see §9.2's callout), not to the underlying algorithm or trace.

---

## 11. Reference implementation

`graphics_tools/render_pcspeaker_sound.js` — extracts `main.dat` section 5 (`lem_decompress.js`),
parses all 23 patch records (§3), runs a faithful JS port of the AH=0 tick algorithm (§5, including
the 8-bit-wraparound counters from §5.2), synthesizes real square-wave PCM at the PIT's actual clock
(`1193182 / divisor` Hz), and writes 16-bit PCM WAV files.

```
node graphics_tools/render_pcspeaker_sound.js [mainDatPath] [outDir] [--tunes=1,2,19] [--medley]
```

Default output: `pcspeaker_sounds_out/tuneNN_<label>.wav` for each of the 23 patches (label drawn
from §9's mapping where known), plus optionally `level_music_cycle_medley.wav` (`--medley`) stitching
the 17-entry rotation (§9.2) together in its real in-game order, silence-gapped, for a quick listen
through the whole set.

---

## 12. Open questions / known gaps

- **Tick rate is currently modelled as the un-reprogrammed BIOS PIT rollover, ~18.2065 Hz**
  (`1193182/65536` — `src/pcSpeakerAudioEngine.js`), replacing a prior 60 Hz assumed by analogy
  with Tandy. This may itself still be wrong: `SOUND_FORMAT_ADLIB.md` §8 has since confirmed
  that `VGALEMMI.EXE` reprograms PIT **channel 0** — the single system-wide IRQ0 timer, not a
  per-driver one — to reload `0x4000` (~72.826 Hz) to service the AdLib driver. Because IRQ0 is
  global, if the PC speaker driver is *also* serviced from that same IRQ0 (its own driver sits
  at `INT 60h`, right beside AdLib's `INT 61h`, in the same ISR — §9.1), it cannot simultaneously
  run at a separate ~18 Hz "BIOS default" — it would run at whatever rate IRQ0 actually fires
  at while the game is active, most likely the same reprogrammed ~72.826 Hz (or a fraction of it,
  if gated to alternate ticks). This has **not been traced** for this driver and is a real
  candidate follow-up, not just a hypothetical — durations/pitch-sweep *speed* haven't been
  checked against a real reference, only that the output is audibly SFX-shaped, per §10.
- **`[0xfe8]`'s own write site** (the special-level selector, §9.2) wasn't found — it's written
  through a register-computed address, not a literal `MOV`. Its *meaning* was confirmed independently
  via the level-loader's filename-patching side effect (§9.2), so this is a minor loose end, not a
  gap in the actual tune mapping.
- **Tune 0 and tune 22** have no traced call site — presumed silence and spare capacity respectively,
  not confirmed.
- **Tune 12's exact trigger** is unresolved beyond "a per-lemming animation-tick cue" (§9.3).
- **The `sub ah,0x10; ja` fallback path** (§2, AH > 0x10) was never observed being exercised by any
  traced caller and was not characterized further — it reads/writes a byte via a computed address
  relative to `bx`, structurally similar to a generic peek/poke debug hook, but this is a guess.
- **Runtime hardware auto-detection's write to `[0x200e]`** (§8) wasn't traced — only the
  command-line-switch write sites were found.
