# DOS Lemmings AdLib Sound Format — Technical Reference

Reverse-engineered from `ADLIB.DAT`, the AdLib/OPL2 sound driver + music/SFX data bundled with the
original 1991 DOS Lemmings. Same vendor (Sound Images, 1991 — copyright string confirmed) and same
overall shell architecture as `TANDYSND.DAT` (see `SOUND_FORMAT.md`), but targeting the AdLib/Sound
Blaster OPL2 (Yamaha YM3812) 9-channel FM synthesizer. Analyzed with Ghidra against the raw
decompressed driver blob (`ADLIB_section0.bin`, image base `0000:0000`) and verified with a
from-scratch JS reimplementation (`graphics_tools/render_adlib_sound.js`) whose output has been
confirmed correct by listening.

**Status markers:** **CONFIRMED** = traced directly in disassembly; **VERIFIED** = confirmed by two
independent methods; **PARTIAL** = write sites found, read sites not fully traced; **UNVERIFIED** =
inferred, not disassembled.

---

## 1. File loading — VERIFIED

`adlib.dat` uses the identical LZ wrapper as every other Lemmings `.dat` file (same decompressor as
used for graphics data — see `lem_decompress.js`). Decompresses to one **22125-byte** section,
offset 0 = raw x86 driver blob, no EXE header. Load it at a flat memory address and call it directly
via interrupt — the identical "raw blob" shape as `TANDYSND.DAT`.

---

## 2. Driver API (AH dispatch) — CONFIRMED

Entry point at offset 0. Caller sets AH, optionally AL, and calls the driver (in the real game via
`INT 61h`):

| AH | AL | Function |
|----|----|----------|
| 0  | —  | **Tick/service.** Advance all active channels by one tick. Call at 72.8261 Hz (see §8). |
| 1  | 0  | **AdLib hardware detection.** Returns success if a real OPL2 is present (see §3). |
| 2  | —  | **Stop all.** Key-off every channel, mark all inactive. |
| 3  | 1–21 | **Request tune.** Queues a song load; takes effect on the next AH=0 call. |
| 4  | 1–18 | **Request SFX.** Queues an SFX trigger; takes effect on the next AH=0 call. |
| 5  | —  | **Force tune-state byte** (used for bookmarking/looping). |
| ≥6 | —  | No-op. |

---

## 3. Initialization — CONFIRMED

### AdLib hardware detection (AH=1)

Bit-exact match to the widely published AdLib/OPL2 detection sequence:

```
write 0x60 → reg 0x04    // reset timers 1 and 2
write 0x80 → reg 0x04
read  status1 ← reg 0x00
write 0xFF → reg 0x02    // set timer 1 to 0xFF
write 0x21 → reg 0x04    // start timer 1
  <delay ~100 µs>
read  status2 ← reg 0x00
write 0x60 → reg 0x04    // reset timers again
write 0x80 → reg 0x04
success = ((status1 & 0xE0) == 0x00) && ((status2 & 0xE0) == 0xC0)
```

### OPL2 global init (written on every song load)

```
reg 0x01 = 0x20   // enable waveform-select registers (required before 0xE0–0xF5 work)
reg 0xBD = 0xC0   // deep tremolo + deep vibrato, non-rhythm mode
reg 0x08 = 0x00   // disable CSM, NOTE-SEL=0
reg 0x04 = 0x21   // start timer 1 (same boilerplate as detection above)
```

The `0xBD = 0xC0` write is critical: it permanently enables the **deep tremolo** (~±4.8 dB) and
**deep vibrato** (~±14 cents) global LFOs for the life of the session. Every operator with its AM or
VIB bit set will be modulated. Not implementing these LFOs produces flat, drone-like sustained notes
(heard as "constant humming" in testing).

---

## 4. Channel architecture — CONFIRMED

**9 FM channels**, one per physical OPL2 channel. Channel state structs are `0x14` (20) bytes apart:

```
CH[n] base = 0x5AC + n × 0x14    (n = 0..8)
```

- **Channels 0–3**: music channels. A song header specifies how many to use (3 or 4).
- **Channels 4–8**: SFX bank. Always use the fixed SFX instrument table at `0x54E3` regardless of
  the currently loaded song. SFX auto-allocation only searches channels **5–8** — channel 4 is never
  chosen by the free-channel search (a real quirk of the original driver).

### Operator register offsets

These are the standard, universally published OPL2 operator offsets. They are **compile-time
constants baked into each channel struct** at bytes `+0x05` and `+0x06`:

| Channel | op1 offset | op2 offset |
|---------|-----------|-----------|
| 0 | 0x00 | 0x03 |
| 1 | 0x01 | 0x04 |
| 2 | 0x02 | 0x05 |
| 3 | 0x08 | 0x0B |
| 4 | 0x09 | 0x0C |
| 5 | 0x0A | 0x0D |
| 6 | 0x10 | 0x13 |
| 7 | 0x11 | 0x14 |
| 8 | 0x12 | 0x15 |

To write to operator 1 of channel N: use register `baseReg + CH[N].op1Off` (e.g. `0x20 + op1Off`).

### Channel struct field map

| Offset | Field | Confidence | Notes |
|--------|-------|-----------|-------|
| `+0x00` | `note` | CONFIRMED | Raw tracker pitch byte (0x00–0x7F) |
| `+0x01` | `tickCounter` | CONFIRMED | Duration countdown; decremented each tick |
| `+0x02` | `patchPtr` (word) | CONFIRMED | Absolute pointer to current 16-byte instrument patch |
| `+0x04` | `instrIdx` | CONFIRMED | Raw instrument index |
| `+0x05` | `op1Off` | CONFIRMED | Operator 1 register offset (static, see table above) |
| `+0x06` | `op2Off` | CONFIRMED | Operator 2 register offset (static, see table above) |
| `+0x07` | `chanNum` | CONFIRMED | OPL2 channel number 0–8 (static) |
| `+0x08` | `lastRegPair` (word) | CONFIRMED | The `(0xB0+ch, data)` pair stored **without** the key-on bit set — see §4.1 |
| `+0x0A` | `loopListPtr` (word) | CONFIRMED | Cursor into the per-channel loop-destination table; consumed by the `0x80` stream command |
| `+0x0C` | `streamPtr` (word) | CONFIRMED | Live tracker byte-stream position; what the tick dispatcher reads |
| `+0x0E` | `scratch` | PARTIAL | Reused for two unrelated transient purposes; no single stable meaning |
| `+0x11` | `nextDuration` | CONFIRMED | Set by `0xE0–0xFF` prefix commands; copied into `tickCounter` on note-on |
| `+0x12` | `patchByte8` | PARTIAL | Cached patch byte 8; also written by `0x84` stream command; downstream consumer not traced |
| `+0x13` | `glideInc` | CONFIRMED | Pitch-glide increment: +1 (up) or 0xFF (−1 down); added to `note` every tick when nonzero |

### 4.1 `lastRegPair`: must be stored WITHOUT the key-on bit — CONFIRMED

`FUN_0000_0349` stores `lastRegPair` at `0000:039D`, **before** `OR AH, 0x20` executes at
`0000:03A1`. The stored copy therefore has the key-on bit (bit 5) **cleared**. Only the
immediately-following hardware write forces it on — and that write is not stored.

This enables the per-note retrigger pattern:

```
1. Send lastRegPair   → key-off (bit 5 = 0) — forces a 1→0 transition
2. Send lastRegPair | 0x20 → key-on (bit 5 = 1) — rising edge retriggers envelope
```

The OPL2 only restarts its ADSR envelope on a genuine **0→1 rising edge**. If `lastRegPair` stores
the key-on'd value, step 1 is not a real key-off, no rising edge happens, and any percussive
instrument decays once and stays silent for the rest of playback.

---

## 5. Instrument patch record — CONFIRMED

**16 bytes per instrument.** All bytes map directly to standard OPL2 registers. Channels 0–3 read
from the song's own instrument table (base at `instrTableAbs`, computed per song load); channels 4–8
always read from the fixed SFX bank at `0x54E3`.

| Byte | Register written | Meaning |
|------|-----------------|---------|
| 0 | `0x60 + op1Off` | op1 Attack (high nibble), Decay (low nibble) |
| 1 | `0x60 + op2Off` | op2 Attack, Decay |
| 2 | `0x80 + op1Off` | op1 Sustain level (high nibble), Release rate (low nibble) |
| 3 | `0x80 + op2Off` | op2 Sustain level, Release rate |
| 4 | `0x20 + op1Off` | op1 AM \| VIB \| EGT \| KSR \| MULT[3:0] |
| 5 | `0x20 + op2Off` | op2 AM \| VIB \| EGT \| KSR \| MULT[3:0] |
| 6 | `0xE0 + op1Off` | op1 Waveform select (0–3) |
| 7 | `0xE0 + op2Off` | op2 Waveform select (0–3) |
| 8 | — | Cached to `patchByte8` (`+0x12`); downstream use not traced |
| 9 | `0xC0 + chanNum` | Feedback depth (bits 3–1), Algorithm (bit 0: 0=FM, 1=additive) |
| 0xA | `0x40 + op1Off` | op1 KSL+level (not raw; see KSL note below) |
| 0xB | `0x40 + op2Off` | op2 KSL+level |
| 0xC | — | KSL 2-bit fields for both ops packed together (op1 in bits 7–6; op2 via ROR-2) |
| 0xD | — | Never observed being read; likely unused |
| 0xE | — | Legato/retrigger tick threshold, read by `FUN_0000_03CA` |
| 0xF | — | Never observed being read; likely unused |

**KSL note:** Bytes 0xA and 0xB are not raw `0x40+opOffset` register values. The level field
(`& 0x7F`) is looked up through a small table at `0x8A7` to get the actual `& 0x3F` output level;
byte 0xC provides the 2-bit KSL field separately (op1 in bits 7–6, op2 from bits 7–6 of the
ROR-2 of the same byte). These are recombined before the register write.

---

## 6. Tracker byte-stream — CONFIRMED

Each active channel has an independent byte stream, read from `streamPtr` (`+0x0C`). On each tick
where `tickCounter` reaches zero, the dispatcher reads bytes in a loop until it hits a note-on or
channel-stop.

### Byte range summary

| Range | Inline operand bytes | Action |
|-------|---------------------|--------|
| `0x00–0x7F` | 0 | **Note-on** — see §6.1 |
| `0x80–0x87` | varies | **Special commands** — see §6.2 |
| `0x88–0xAF` | 0 | Never legitimately emitted by real song/SFX data (confirmed by dumping the jump table). Safe to treat as a no-op. |
| `0xB0–0xBF` | 1 | **Expression/volume.** Consumes 1 byte; recomputes and resends both operators' `0x40+opOffset` registers. |
| `0xC0–0xDF` | 0 | **Instrument select.** Loads the 16-byte patch at index `(byte − 0xC0)` and writes all OPL2 registers for this channel. |
| `0xE0–0xFF` | 0 | **Duration prefix.** Sets `nextDuration = byte − 0xDF`, then immediately loops for the next stream byte (not a tick boundary). |

### 6.1 Note-on (0x00–0x7F)

```
note = byte
send lastRegPair              → key-off (rising-edge preparation)
compute fnum/block (§7)
send 0xA0+ch ← fnumLo
store lastRegPair ← (0xB0+ch, hi_without_keyon_bit)
send 0xB0+ch ← hi | 0x20    → key-on
tickCounter = nextDuration
advance streamPtr
```

### 6.2 Special commands (0x80–0x87) — CONFIRMED

Jump table at absolute `0x3EA`. Only the first 8 entries point to real code:

| Byte | Operand | Behavior |
|------|---------|---------|
| `0x80` | 0 | **Loop/jump.** Reads the next word from `loopListPtr` (`+0x0A`), advances `loopListPtr` by 2. If the word is non-zero, redirects `streamPtr` to `word + 0xB6E`. |
| `0x81` | 0 | Resend `lastRegPair`, clear `glideInc`, reload `tickCounter` from `nextDuration`, advance `streamPtr`. No envelope retrigger. |
| `0x82` | 0 | **Hold/tie.** Reload `tickCounter` and advance `streamPtr` only — no register writes. The legato-retrigger check (`FUN_0000_03CA`) explicitly guards against this byte. |
| `0x83` | 0 | **Stop all sound** mid-stream (calls the stop-all routine). |
| `0x84` | **1 byte** | Overwrites `patchByte8` (`+0x12`) with the following byte. **Must consume the operand byte** or the stream desyncs, corrupting every subsequent instrument-select. |
| `0x85` | 0 | **Channel stop.** Sends `lastRegPair` (key-off), marks channel inactive, returns immediately without reading more bytes. How a stream signals "done." |
| `0x86` | 0 | Start pitch-glide **up** (sets `glideInc = 1`). |
| `0x87` | 0 | Start pitch-glide **down** (sets `glideInc = 0xFF` = −1 signed). |

---

## 7. Pitch / frequency computation — CONFIRMED

The lookup index is `(note + glideInc + 4) & 0xFF`:

1. **Block table** at `0xAA7` (byte): octave/block value 0–7. Increments by 1 exactly every 12
   entries — a standard 12-semitones-per-octave structure.
2. **Semitone-selector table** at `0xB07` (byte): cycles 0–11 in lockstep with the block table.
3. **F-Number table** at `0x927` (word LE): indexed as `FNUM_TABLE + selector × 32` bytes.

**Block/F-Number normalization** (mechanical port of `FUN_0000_0349` at `0371–0381`; the raw fnum
word is treated as signed):

```
block -= 1
if (fnum < 0): block += 1
if (block < 0): block += 1; fnum >>= 1   // arithmetic right shift
fnum &= 0x3FF
```

**Register writes:**
```
0xA0 + ch  ←  fnum & 0xFF           (F-Number low 8 bits)
0xB0 + ch  ←  (block << 2) | (fnum >> 8)   // key-on bit NOT set here — see §4.1
             then same byte | 0x20 for the actual key-on write
```

**OPL2 frequency formula** (standard published value):
```
freq_Hz = 49716 × fnum / 2^(20 − block)
```

---

## 8. Song & SFX tables — CONFIRMED

### Song table
- **Address:** `0xB6C`, 21 word LE entries, indices 1–21
- **Entry 0** is a RAM scratch slot: the song loader overwrites it with the active channel count;
  the stop-all routine reads it back as its loop bound.
- **Song header layout** (at the address each song-table entry points to):

| Offset | Size | Content |
|--------|------|---------|
| 0 | word | `sampleRateFactor` — read by the vendored `SoundImagePlayer` but dead at runtime (see Tick rate below); across the 21 real songs this sits in a narrow `0x4000`-`0x4400` band, 12 of 21 exactly `0x4000` — plausibly the composer tool's own intended PIT reload value, but neither this driver nor `VGALEMMI.EXE` ever reads it back |
| 2 | word | Instrument table offset (relative to `0xB6E`) |
| 4 | byte | `tickReload` — global tick-divider (see Tick rate below) |
| 5 | byte | Active channel count (3 or 4) |
| 6 | N×word | Per-channel stream-pointer-table offsets (relative to `0xB6E`) |

### SFX table
- **Address:** `0x55E3`, 18 word LE entries, indices 1–18
- All 18 entries are non-null (unlike Tandy, which has gaps)

### Tick-reload values (indices 1–21, CONFIRMED — identical to Tandy's confirmed-by-ear table)

```
7, 8, 7, 6, 5, 5, 8, 7, 7, 4, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9
```

### Tick rate: **72.8261 Hz** — CONFIRMED from `VGALEMMI.EXE`'s own PIT programming

The driver blob itself never touches the PIT — byte-scanned, zero `OUT 0x40/0x41/0x42/0x43` in all
22125 bytes (the same negative result this document's Tandy counterpart, `SOUND_FORMAT.md` §9,
records for that driver). The rate is set by the game executable, `gamedata/lemmings/vgalemmi.exe`:

- File offset `0x20b` (and again at `0x1798`, `0x17b9`): `MOV AL,0x36; OUT 0x43,AL; MOV AL,CL; OUT
  0x40,AL; MOV AL,CH; OUT 0x40,AL` — programs PIT channel 0, mode 3, reload word taken from
  `DS:0x1fc9`.
- File offset `0x16d4`, inside a routine starting at `0x16cd`: `CMP byte [0x200e],0xFF; JNZ +7; MOV
  word [0x1fc9],0x4000; RET` — on the default machine-type path, the reload word is the literal
  `0x4000`.

    TICK_HZ = PIT_CLOCK / 0x4000 = 1193182 / 16384 = **72.82605 Hz**

That single PIT interrupt is what the game also uses to throttle gameplay speed, alongside
servicing this driver's `AH=0` tick.

**Machine-type exception — PARTIAL, not modelled in code.** When `[0x200e] != 0xFF`, the same
routine instead falls through to code that measures the display (`[0x2011]` vs. `0x190`/`0xC8` =
400/200 lines) and computes a divisor dynamically rather than using the `0x4000` literal — this is
the VGA-refresh-sync path behind the startup menu's non-default machine-type options (strings at
file offset `0xbf8e`: `1 - For PC compatibles` [default], `2 - For High Performance PCs`, `3 - For
an IBM PS2 Machine`, `4 - For an AMSTRAD PC1640 or PC1512 Machine`). Two further blocks (file
offset `0x1302`, `0x145a`) write a third divisor, `0x3468` (≈88.94 Hz), alongside CRTC ports
`0x3d4`/`0x3da` — presumably the Amstrad/EGA branches. The exact option→divisor mapping has **not
been fully traced**; this project implements only the default machine type ("1 - For PC
compatibles").

#### Superseded: the 66.667 Hz `player.asm` hypothesis — REJECTED

Earlier revisions of this document recorded **66.667 Hz** here, derived from the Lemmings test
player `player.asm` (FASM MZ format; installs this exact driver at `INT 61h`), which calls `AH=0`
in a loop with `INT 15h AH=86h CX=0 DX=15000` between calls — 15,000 µs = 15 ms → `200/3 ≈
66.667 Hz`. That figure is **wrong**: it is the test harness's own convenience delay, not the
game's real timing — the real game runs no `INT 15h` delay at all, servicing this driver directly
from its own PIT-driven IRQ0 handler at the rate derived above. `player.asm` remains a valid
reference for the driver *API* (§2's dispatch table) — just not for the tick rate.

Kept as provenance rather than deleted: 66.667 Hz shipped in `src/gamedataMusicPlayer.js`,
`explorer.html`, and `graphics_tools/render_adlib_sound.js`, making all AdLib music and SFX play
**8.46% slow** (`72.8261 / 66.667 = 1.0924` — the correction speeds everything up by 9.24%). This
was the *second* correction to this figure; the first replaced an unverified 60 Hz carried over
from the Tandy driver.

**Applied to production:** `src/oplAudioEngine.js`'s vendored `SoundImagePlayer.getSamplingInterval()`
(ported verbatim from LemmingsJS) derives the tick rate from `sampleRateFactor` — a per-song value
at the song header's own offset 0 — via `sampleRateFactor / 210`, a formula that class's own
comment admits is "empirical... dont know if this is correct." Read directly from the real
`ADLIB.DAT`: `sampleRateFactor` sits in a narrow `0x4000`-`0x4400` band across all 21 songs rather
than tracking each song's real, widely-varying tempo (that's the separate `tickReload` byte, which
the class already reads correctly) — giving an effective tick rate of ~78.0-82.9Hz depending on
song, **7.1-13.8% faster** than this section's confirmed fixed 72.8261Hz.
`src/gamedataMusicPlayer.js` now overrides `getSamplingInterval()` per-instance (`patchTickRate()`,
applied to both `playAdlibTrack()` and `playAdlibSound()`) to always return the confirmed constant
instead — never editing the vendored class itself, matching this project's usual convention for
vendored engines.

---

## 9. Tick loop — CONFIRMED

Called by the host at 72.8261 Hz (one call per tick):

```
1. Check for a pending song-load request; if present, load it and reset all channels.
2. Decrement the global tick-divider counter.
3. For each of the 9 channels (in order):
     - If not active: skip.
     - Decrement tickCounter.
     - If tickCounter == 0: call noteOnDispatch() to read and execute stream bytes.
     - Else: apply pitch glide (note += glideInc) and legato-retrigger check.
4. If global tick-divider reached 0:
     - Service any pending SFX trigger (allocate a channel from 5–8, start its stream).
     - Reload global counter = tickReload (minimum 1).
```

Effective tempo: `TICK_HZ / tickReload`. With `TICK_HZ = 1193182/0x4000 ≈ 72.8261` and the real
`tickReload` values of 4–9: `4→18.21`, `5→14.57`, `6→12.14`, `7→10.40`, `8→9.10`, `9→8.09` Hz —
roughly **8.09–18.21 Hz** (note events per second per channel).

---

## 10. OPL2 synthesis — implementation guide

Everything in this section is needed to drive the YM3812 chip (or emulate it in software) correctly
for this driver's output.

### 10.1 Register address map

| Range | One per | Content |
|-------|---------|---------|
| `0x01` | — | Waveform-select enable (write `0x20` once at init) |
| `0x08` | — | CSM / NOTE-SEL |
| `0x20–0x35` | operator | AM, VIB, EGT, KSR, MULT[3:0] |
| `0x40–0x55` | operator | KSL[1:0], output level[5:0] |
| `0x60–0x75` | operator | Attack[3:0], Decay[3:0] |
| `0x80–0x95` | operator | Sustain[3:0], Release[3:0] |
| `0xA0–0xA8` | channel | F-Number low 8 bits |
| `0xB0–0xB8` | channel | Key-on (bit 5), Block[2:0] (bits 4–2), F-Num hi[1:0] (bits 1–0) |
| `0xBD` | — | Tremolo depth, vibrato depth, rhythm mode, rhythm key-ons |
| `0xC0–0xC8` | channel | Feedback[2:0] (bits 3–1), Algorithm (bit 0) |
| `0xE0–0xF5` | operator | Waveform select[1:0] (requires `0x01=0x20`) |

Operator registers use the **operator-offset addressing** from §4 — the register address is
`baseReg + opOffset`, not `baseReg + channelNumber`.

### 10.2 FM synthesis model (2 operators per channel)

The algorithm bit in `0xC0+ch` selects the routing:

```
Algorithm 0 (FM):       op1 → op2 → output
Algorithm 1 (additive): op1 ─┐
                         op2 ─┴─ sum → output
```

### 10.3 Frequency

```
baseFreq_Hz = 49716 × fnum / 2^(20 − block)

operatorFreq_Hz = baseFreq_Hz × MULT_TABLE[mult_nibble]
```

**MULT_TABLE** (standard OPL2 — nibble value is NOT used directly as a multiplier):

| Nibble | 0   | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 |
|--------|-----|---|---|---|---|---|---|---|---|---|----|----|----|----|----|-----|
| Mult   | 0.5 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 10 | 12 | 12 | 15 | 15 |

### 10.4 Feedback (self-modulation of op1)

```
fbMod = (fb > 0)
    ? (op1.prevOut1 + op1.prevOut2) × π / (1 << (7 − fb))
    : 0
```

Where `op1.prevOut1` and `op1.prevOut2` are the two most recent op1 output values, and `fb` is the
3-bit feedback depth from `0xC0+ch` bits 3–1.

- `fb = 0`: no feedback at all
- `fb = 1..7`: progressively stronger self-modulation (denominator halves each step)
- The denominator is **`1 << (7 − fb)`**, never zero. Using `8 >> (7 − fb)` instead is a common
  mistake that divides by zero for `fb = 1, 2, 3`, producing NaN and silencing those channels.

### 10.5 FM modulation is a TRANSIENT offset — not a phase accumulation

The modulator's output perturbs the carrier's **waveform argument at evaluation time only**.
It must never be added permanently to the carrier's phase accumulator:

```javascript
// CORRECT — modulation is a transient offset:
phaseArg = carrierPhase + modOutput × π
carrierOut = waveform(phaseArg) × envelope × levelAtten
carrierPhase += 2π × carrierFreq / sampleRate   // only own frequency advances phase

// WRONG — produces noise, not music:
carrierPhase += 2π × carrierFreq / sampleRate + modOutput   // permanent accumulation
```

The same rule applies to feedback: `fbMod` is added to `waveform(op1Phase + fbMod)`, not to
`op1Phase` itself.

### 10.6 The 4 OPL2 waveforms (register 0xE0+opOffset, bits 1–0)

| Value | Shape |
|-------|-------|
| 0 | Full sine |
| 1 | Half sine — positive half only; negative half clamped to 0 |
| 2 | Absolute value of sine |
| 3 | Pulse-sine — positive half-cycles of `|sin|` only; negative half clamped to 0 |

### 10.7 ADSR envelope

```
attack:  env: 0 → 1  at rate proportional to attack nibble
decay:   env: 1 → sustainLevel  at rate proportional to decay nibble
sustain: env holds at sustainLevel  (only if EGT bit = 1; otherwise immediately enters release)
release: env: sustainLevel → 0  at rate proportional to release nibble

sustainLevel = 1 − sustain_nibble / 15
```

**Key-on retrigger (rising-edge only):** The OPL2 only restarts the envelope on a genuine **0→1
transition** of the key-on bit. The driver handles this by always sending a key-off (`lastRegPair`,
bit 5 clear) immediately before the key-on write for each new note (see §4.1). In a software
emulator, check `if (keyOn && !wasOn) { restartEnvelope(); }`.

### 10.8 Output level attenuation

```
attenuation = 10^(−(outputLevel × 0.75) / 20)   // 0.75 dB per step
finalOut = waveform × envelopeValue × attenuation
```

`outputLevel` is bits 5–0 of the `0x40+opOffset` register (6-bit value, 0 = loudest, 63 = −47.25 dB).

### 10.9 Tremolo and vibrato (global LFOs)

This driver's init unconditionally writes `0xBD = 0xC0` (deep mode, non-rhythm) and never changes
it. Use these standard deep-mode values:

| LFO | Rate | Depth (deep mode) |
|-----|------|--------------------|
| Tremolo | ~3.7 Hz | ±4.8 dB |
| Vibrato | ~6.1 Hz | ±14 cents |

Per sample:

```
tremoloGain  = 10^(sin(2π × tremoloPhase) × 4.8 / 20)     // amplitude multiplier
vibratoRatio = 2^(sin(2π × vibratoPhase) × 14 / 1200)      // frequency multiplier

// Applied per operator:
if op.AM bit set:  finalOut  × = tremoloGain
if op.VIB bit set: operatorFreq × = vibratoRatio   // apply before phase advance
```

These are standard approximations (the real chip uses a stepped triangle LFO, not a sine). Sufficient
for audibly correct output.

---

## 11. Chip-accurate OPL2 core (cross-validated against an independent reimplementation)

Section 10's model (`Math.sin()`-based, approximate envelope curve) is proven to sound correct by
listening, but it is not how real OPL2 hardware generates its waveform or times its envelopes. This
section documents the **real chip-internal technique** — a logarithmic sine table combined with an
exponential ("antilog") table — for anyone who wants bit-for-bit hardware-accurate synthesis rather
than an approximation.

**Provenance:** this section's six lookup tables and physical operator-numbering scheme were
extracted directly from **Golems**, an independent from-scratch browser reimplementation of Lemmings
(`golems/framework/Golems.Core.wasm`, a .NET assembly compiled to a Blazor/Mono WebAssembly build).
The managed assembly is wrapped in Microsoft's **Webcil** container format (a trivial, documented,
losslessly-reversible transform of a normal PE/COFF `.dll`, designed to dodge firewalls that block
`.dll` downloads — see `docs/design/mono/webcil.md` in the `dotnet/runtime` repo). It was unwrapped
back to a standard PE and read with the `dnfile`/`dncil` Python libraries (ECMA-335 metadata + CIL
readers). **The six tables below are exact bytes read from the assembly's `FieldRVA`-backed static
data — not guessed, not reconstructed from documentation** — and their values are an exact match to
long-published, widely-verified OPL2 emulation constants (MAME's `fmopl.c`, Nuked-OPL3, dbopl), which
is itself strong cross-confirmation that both the extraction and the well-known public constants are
correct.

**What could NOT be recovered:** the actual method bodies (the algorithm's control flow — envelope
stepping, register dispatch, the exact fixed-point combination of the two tables below) were not
extractable. This build was published with .NET's IL trimmer, which deletes method bodies unreachable
by its (necessarily conservative but imperfect) static analysis — 596 of 617 methods in the audio-
relevant assembly have been reduced to empty stub bodies, including every method on the `YM3812`
class. Only the **data** (static readonly arrays, backed by `FieldRVA` file offsets) survives trimming
regardless of reachability, which is why the tables below are recoverable but the code is not. The
**algorithm structure** described below (log-sin/exp combination, KSR rate scaling, non-linear attack
with linear decay/release) is standard public knowledge from open-source accurate OPL2 emulators, not
verified against Golems' own (unrecoverable) implementation — treat the tables as extracted ground
truth and the surrounding algorithm as well-established public reference, not as independently
confirmed against this specific driver.

### 11.1 The six extracted tables

Confirmed present as six `get_` properties on `Golems.Audio.YM3812`: `_negLog2SinTable`,
`_invPow2Table`, `_ksl`, `_opAddressToOpIndex`, `_chIndexToOp1Index`, `_opIndexToChIndex`. Matched to
extracted data blobs by content (sizes and value patterns are unambiguous and match published
constants exactly):

**Physical operator ("slot") numbering.** Real OPL2 hardware processes its 18 operators in a fixed
physical order that does **not** match the register-address layout used elsewhere in this document
(§4's operator-offset table, e.g. channel 3 = registers `0x08`/`0x0B`). This is a *second*, independent
numbering — the chip's internal processing/slot order — that only matters for getting envelope/LFO
timing bit-exact; register-level programming (everything in §1–10) is unaffected and already correct.

```javascript
// channel index (0-8) -> physical slot index of that channel's operator 1 (op2 is always +3 in the same triad)
const CH_INDEX_TO_OP1_INDEX = [0, 1, 2, 6, 7, 8, 12, 13, 14];

// physical slot index (0-17) -> channel index (0-8) it belongs to
const OP_INDEX_TO_CH_INDEX = [0, 1, 2, 0, 1, 2, 3, 4, 5, 3, 4, 5, 6, 7, 8, 6, 7, 8];

// register operator-offset (0-31, i.e. the raw 0x00-0x1F low bits of an operator register)
// -> physical slot index (0-17). Value 18 = not a valid operator address (register gap).
const OP_ADDRESS_TO_OP_INDEX = [
   0,  1,  2,  3,  4,  5, 18, 18,
   6,  7,  8,  9, 10, 11, 18, 18,
  12, 13, 14, 15, 16, 17, 18, 18,
  18, 18, 18, 18, 18, 18, 18, 18,
];
```

**KSL (Key Scale Level) table** — 16 entries, one per semitone within an octave, used to compute how
much extra attenuation higher notes get at higher KSL settings. This is the exact, widely-published
OPL2 KSL constant table:

```javascript
const KSL_TABLE = [0, 32, 40, 45, 48, 51, 53, 55, 56, 58, 59, 60, 61, 62, 63, 64];
```

**Log-sine table** — 256 entries (one quarter of a full sine cycle; the other three quarters are
produced by symmetry, see §11.2). Each entry is `round(-log2(sin((i + 0.5) * π / 2 / 256)) * 256)`,
i.e. a base-2 log-attenuation value scaled by 256, monotonically decreasing from a large value (near
`sin(0) = 0`, clamped) down to `0` (at `sin(90°) = 1`). Exact match to MAME `fmopl.c`'s
`LogSinTable`/Nuked-OPL3's `logsinrom`:

```javascript
const NEG_LOG2_SIN_TABLE = [
  2137,1731,1543,1419,1326,1252,1190,1137,1091,1050,1013, 979, 949, 920, 894, 869,
   846, 825, 804, 785, 767, 749, 732, 717, 701, 687, 672, 659, 646, 633, 621, 609,
   598, 587, 576, 566, 556, 546, 536, 527, 518, 509, 501, 492, 484, 476, 468, 461,
   453, 446, 439, 432, 425, 418, 411, 405, 399, 392, 386, 380, 375, 369, 363, 358,
   352, 347, 341, 336, 331, 326, 321, 316, 311, 307, 302, 297, 293, 289, 284, 280,
   276, 271, 267, 263, 259, 255, 251, 248, 244, 240, 236, 233, 229, 226, 222, 219,
   215, 212, 209, 205, 202, 199, 196, 193, 190, 187, 184, 181, 178, 175, 172, 169,
   167, 164, 161, 159, 156, 153, 151, 148, 146, 143, 141, 138, 136, 134, 131, 129,
   127, 125, 122, 120, 118, 116, 114, 112, 110, 108, 106, 104, 102, 100,  98,  96,
    94,  92,  91,  89,  87,  85,  83,  82,  80,  78,  77,  75,  74,  72,  70,  69,
    67,  66,  64,  63,  62,  60,  59,  57,  56,  55,  53,  52,  51,  49,  48,  47,
    46,  45,  43,  42,  41,  40,  39,  38,  37,  36,  35,  34,  33,  32,  31,  30,
    29,  28,  27,  26,  25,  24,  23,  23,  22,  21,  20,  20,  19,  18,  17,  17,
    16,  15,  15,  14,  13,  13,  12,  12,  11,  10,  10,   9,   9,   8,   8,   7,
     7,   7,   6,   6,   5,   5,   5,   4,   4,   4,   3,   3,   3,   2,   2,   2,
     2,   1,   1,   1,   1,   1,   1,   1,   0,   0,   0,   0,   0,   0,   0,   0,
];
```

**Exp (inverse-power-of-2) table** — 256 entries, the antilog half of the pair. Given a fractional log
value, this converts it back to a linear amplitude. Decreasing from `4084` down to `2048` — matches
the standard published `ExpTable`/`AR_ADJUST`-style constant used across accurate OPL2 emulators:

```javascript
const INV_POW2_TABLE = [
  4084,4074,4062,4052,4040,4030,4020,4008,3998,3986,3976,3966,3954,3944,3932,3922,
  3912,3902,3890,3880,3870,3860,3848,3838,3828,3818,3808,3796,3786,3776,3766,3756,
  3746,3736,3726,3716,3706,3696,3686,3676,3666,3656,3646,3636,3626,3616,3606,3596,
  3588,3578,3568,3558,3548,3538,3530,3520,3510,3500,3492,3482,3472,3464,3454,3444,
  3434,3426,3416,3408,3398,3388,3380,3370,3362,3352,3344,3334,3326,3316,3308,3298,
  3290,3280,3272,3262,3254,3246,3236,3228,3218,3210,3202,3192,3184,3176,3168,3158,
  3150,3142,3132,3124,3116,3108,3100,3090,3082,3074,3066,3058,3050,3040,3032,3024,
  3016,3008,3000,2992,2984,2976,2968,2960,2952,2944,2936,2928,2920,2912,2904,2896,
  2888,2880,2872,2866,2858,2850,2842,2834,2826,2818,2812,2804,2796,2788,2782,2774,
  2766,2758,2752,2744,2736,2728,2722,2714,2706,2700,2692,2684,2678,2670,2664,2656,
  2648,2642,2634,2628,2620,2614,2606,2600,2592,2584,2578,2572,2564,2558,2550,2544,
  2536,2530,2522,2516,2510,2502,2496,2488,2482,2476,2468,2462,2456,2448,2442,2436,
  2428,2422,2416,2410,2402,2396,2390,2384,2376,2370,2364,2358,2352,2344,2338,2332,
  2326,2320,2314,2308,2300,2294,2288,2282,2276,2270,2264,2258,2252,2246,2240,2234,
  2228,2222,2216,2210,2204,2198,2192,2186,2180,2174,2168,2162,2156,2150,2144,2138,
  2132,2128,2122,2116,2110,2104,2098,2092,2088,2082,2076,2070,2064,2060,2054,2048,
];
```

All six tables above have been verified byte-exact against the raw extracted data (re-transcribed
programmatically from the extraction, not hand-typed). The same six arrays are also saved as JSON at
`graphics_tools/golems_opl2_tables.json` alongside this document for direct programmatic use.

### 11.2 Waveform generation from the two tables

The technique (standard across accurate OPL2 emulators): sine and antilog are combined in the
**logarithmic domain**, so that MULTIPLYING two linear amplitudes becomes ADDING their log values —
this is why an operator's own attenuation, its envelope level, tremolo, and total level can all be
summed together and passed through a single exponential lookup at the very end, rather than needing
floating-point multiplication anywhere in the signal path (this is precisely how the real chip's
1980s-era digital logic implements amplitude modulation cheaply).

```
1. phase: a 10-bit accumulator (0-1023) representing one full cycle (0-360°).
2. quadrant = (phase >> 8) & 3        // 0-3, which quarter of the cycle
3. index = phase & 0xFF               // 0-255, position within the quarter
   if quadrant is 1 or 3: index = 255 - index     // mirror for the falling half of each half-cycle
4. logAmplitude = NEG_LOG2_SIN_TABLE[index]        // always >= 0; big values = quiet, 0 = loudest
5. sign = (quadrant >= 2) ? -1 : +1                 // quadrants 2-3 are the negative half of the wave
6. totalLog = logAmplitude + envelopeAttenuation + totalLevelAttenuation + tremoloAttenuation
              // all four terms are already in the SAME logarithmic units — just add them
7. linear = INV_POW2_TABLE[totalLog & 0xFF] >> (totalLog >> 8)
              // the low 8 bits select the antilog table entry; the high bits become a bit-shift
              // (each full multiple of 256 in log-space is exactly one more halving in linear space)
8. output = sign * linear
```

The exact fixed-point scale factors tying together `NEG_LOG2_SIN_TABLE` units, envelope units, and
`INV_POW2_TABLE` units (step 6-7 above) could not be recovered from Golems (trimmed). Public reference
implementations (Nuked-OPL3, dbopl, MAME `fmopl.c`) all use this same structure with minor constant
differences; cross-check against one of those for the exact scale/shift constants if hardware-exact
timbre matching is the goal. Section 10's simpler `Math.sin()`-based model remains the
proven-by-listening fallback if exact chip fidelity isn't required.

### 11.3 Envelope generator: real (non-linear) structure

Real OPL2 envelopes are **not** the linear ramps used in §10. The register's 4-bit Attack/Decay/
Release rate is first scaled by "Key Scale Rate" (KSR) into a 6-bit **effective rate** (0-63):

```
rks = (block << 1) | fnumHighBit      // "rate key scale" — higher notes decay faster on real hardware
if KSR == 0: rks >>= 2                // KSR bit (from the instrument patch) reduces this scaling
effectiveRate = (registerRate == 0) ? 0 : min(63, registerRate * 4 + rks)
```

This matches Golems' own (structurally confirmed, even though the formula body was trimmed) field
names exactly: `ScaledAttackRate`, `ScaledDecayRate`, `ScaledReleaseRate`, `ScaledSustainRate`,
`KsrShift` — i.e. Golems' `Operator` struct stores the *scaled* (effective) rate per stage, computed
once when the instrument/note is set up, not the raw 4-bit register value.

The effective rate then splits into `rateHi = effectiveRate >> 2` (0-15) and `rateLo = effectiveRate
& 3` (0-3), which together determine both **how often** the envelope steps (a shared master clock
divides down more slowly for smaller `rateHi`) and **how much** it steps by on each such tick (a
4-value-by-8-phase increment pattern, indexed by `rateLo` and the master clock's low 3 bits) — this
combination is why real OPL2 envelopes have a subtly uneven, non-metronomic step pattern rather than
a perfectly smooth ramp. Attack is **exponential** (steeper at first, easing in as it approaches full
volume — implemented as a multiplicative reduction of remaining attenuation, not a linear subtraction);
Decay and Release are linear (constant attenuation added per step) until Release reaches silence.

The exact per-tick increment pattern table and the `rateHi` timing divisor table are standard, widely
published constants (again: Nuked-OPL3, dbopl, MAME `fmopl.c` all publish them identically) that could
not be independently extracted here since they live inside a trimmed method body. Cross-reference one
of those implementations directly for the exact numeric table if bit-exact envelope timing is the
goal — the *structure* above (KSR scaling → rateHi/rateLo split → non-uniform stepping → exponential
attack / linear decay-release) is what to implement; the fine-grained step table is a small, easily
copied constant once you're looking at the right structure.

### 11.4 Cross-checks this provides for the rest of this document

- Confirms register-level programming (§1-10) is standard, correct OPL2 usage — an independent,
  from-scratch implementation targets the exact same register semantics.
- Confirms the driver's field naming choices in this document (informed guesses at the time) land on
  real OPL2 concepts: `ScaledAttackRate`-style KSR-adjusted rates, not raw register nibbles.
- The physical slot-order tables (§11.1) are new information not derivable from the DOS driver's own
  disassembly (which only ever addresses operators by register offset, never by physical slot) — only
  relevant if pursuing hardware-exact envelope/LFO timing per §11.3.

---

## 12. Building a player — step-by-step

A minimal correct implementation:

1. **Load `adlib.dat`**: decompress with the Lemmings LZ wrapper, get the 22125-byte blob.
2. **Detect AdLib hardware** (AH=1 equivalent): send the detection sequence (§3) and bail if no
   OPL2 is found.
3. **Global OPL2 init** (§3): write `0x01=0x20`, `0xBD=0xC0`, `0x08=0x00`. Do this once, and again
   on every song change.
4. **Song load**: read the song header at `SONG_TABLE[n]` (§8), initialize `tickReload`, set each
   music channel's `streamPtr` and `tickCounter`, zero-out any active SFX channels.
5. **Per-tick loop** (call at 72.8261 Hz):
   - Decrement global counter; for each active channel:
     - Decrement `tickCounter`; when zero, call the stream dispatcher.
     - Otherwise: apply glide, check legato retrigger.
   - When global counter hits zero: service any SFX trigger, reload counter.
6. **Stream dispatcher** (§6): loop reading bytes, handling the five byte ranges. Key notes:
   - `0x84` **consumes 1 byte** — must advance the stream pointer past the operand.
   - `0x85` returns immediately (channel done).
   - Duration prefixes (`0xE0–0xFF`) loop back for the next byte without advancing the tick.
7. **Instrument load** (§5): write 9 OPL2 registers per channel from the 16-byte patch record.
8. **Note-on** (§6.1, §7): compute fnum/block via the three-table lookup (§7), write `0xA0+ch` and
   `0xB0+ch`, store `lastRegPair` **without** bit 5, then resend with bit 5 set.
9. **OPL2 synthesis** (§10): per sample, advance each operator's phase and envelope, apply feedback
   and FM modulation as transient offsets, apply tremolo/vibrato LFOs, sum channel outputs.

---

## 13. Known gaps

| Item | Status |
|------|--------|
| Instrument patch bytes 0xD, 0xF | Never observed being read in traced code paths. Likely unused. |
| Patch byte 0x8 / `patchByte8` (`+0x12`) | Written at instrument load and by `0x84`; downstream consumer not found. |
| `0xB0–0xBF` expression command | Confirmed to recompute and resend `0x40+opOffset` registers; exact recomputation formula not traced. |
| KSL scaling | The lookup at `0x8A7` and byte-0xC packing are confirmed; the effect on perceived loudness has not been independently verified. |
| Envelope rate curve | §10's renderer uses an approximation. §11.3 documents the real KSR-scaled structure (extracted architecture, cross-referenced against public rate tables) but the exact per-tick increment table and timing divisors were not independently extracted — see §11.3. |
| Tremolo/vibrato waveform | Real chip uses a stepped triangle; the renderer uses a sine approximation. Audibly adequate. |
| DOSBox ground-truth capture | The tick rate is now confirmed statically from `VGALEMMI.EXE`'s own PIT programming (§8), but no live register-write trace has been captured from the original unmodified driver binary under DOSBox, and no side-by-side audio comparison against real hardware/DOSBox output has been made. |
| Machine-type divisor mapping | §8's VGA-refresh-sync branch and the `0x3468` divisor are located but not mapped to specific startup-menu options ("For High Performance PCs" / "For an IBM PS2 Machine" / Amstrad) — this project implements only the default "For PC compatibles" rate. |
| §11's exact fixed-point scale constants | The two-table combination's exact bit-shift/scale constants (§11.2, step 6-7) could not be extracted — Golems' `YM3812` method bodies were trimmed by the .NET IL linker (dead-code elimination), leaving only the six `FieldRVA`-backed constant tables intact. Cross-reference a public accurate emulator (Nuked-OPL3, dbopl, MAME `fmopl.c`) for these. |
