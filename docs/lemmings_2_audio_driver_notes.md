# MUSIC/*.BIN — resident sound-driver blobs (in-progress RE notes)

**Not a third-party doc.** Unlike the other files in `docs/`, this one is original reverse-engineering
from a live Ghidra session (imported directly, no prior write-up existed for these files). Treat it as a
working log, not a finished spec — see "What's confirmed" vs. "What's still open" below.

## Summary

`MUSIC/*.BIN` are not song/instrument data files. **Each is a small, self-contained, resident x86
real-mode driver binary** that the game loads into memory and calls into directly via a far call with a
service number in `AH`. This mirrors the architecture already fully reverse-engineered for two other
Psygnosis-era games:

- **Pushover** (`OVER_AD.BIN`/`OVER_RLD.BIN`/`OVER_PC.BIN`, a sibling project's `docs/formats/audio.md`) —
  same "resident driver + shared command mailbox" design, though not byte-identical: Lemmings 2's variant
  uses a single entry point instead of two, a richer 7-field mailbox instead of 2 fields, and a
  hardware-timed (PIT-based) register-settle delay instead of dummy status reads.
- **Lemmings 1** (`lemmings/docs/SOUND_FORMAT_ADLIB.md` and friends - the `docs/` folder of the
  Lemmings 1 project, https://github.com/VorticonCmdr/lemmings, not part of this repository - a
  strikingly thorough independent RE + from-scratch JS-reimplementation effort, credited on-disk to
  "Sound Images (c) 1991"). **This one turned out to be directly predictive, not just architecturally
  similar**: hypothesizing that our driver's still-unmapped tracker byte-stream would follow Lemmings 1's
  exact range shape (`0x00-0x7F` note-on, `>=0x80` special-command jump table, `0xE0-0xFF` duration
  prefix) and then checking it directly in Ghidra confirmed it immediately - see "The tracker byte-stream
  dispatcher" below.

Likely all three are the same driver lineage/vendor, adapted or repackaged per title, not a shared binary.

## File inventory

None of these are GSCM-compressed (no `GSCM` magic, unlike every other asset in this repo) — they're the raw
driver binaries as-is.

| File | Size | Notes |
|---|---|---|
| `ADLIB.BIN` | 31826 | Full analysis below |
| `TANDY.BIN` | 27268 | Shares a *different* common header than ADLIB/ROLAND (see "Two driver families"). **Fully decoded and implemented** - see "Update: `TANDY.BIN` fully mapped" below |
| `ROLAND.BIN` | 48162 | Byte-identical header to ADLIB.BIN through at least offset 0x40. **Fully decoded** (real MT-32 SysEx confirmed, tracker mapped, exports to `.mid`) - see "Update: `ROLAND.BIN` fully mapped" below |
| `BEEP.BIN` | 2380 | PC speaker. **Fully decoded and implemented** - see "Update: `BEEP.BIN` fully mapped" below |
| `SBLAST.BIN` | 1568 | Distinct header again: `FB EB 04 00 00 00 00 53 51 52 56 57 1E 06 0E 1F` — a `JMP +4` jump-over-metadata pattern not seen in the others. **Fully decoded** - see "Update: `SBLAST.BIN` fully mapped" below |
| `SBLAST.VOC` | 691952 | **Decoded** - a 512-byte index table + 80 concatenated standard Creative Voice Files; see "Update: `SBLAST.VOC` decoded" below |
| `INTRORL.BIN` | 23354 | **Decoded** - same driver as ROLAND.BIN, one song, exports to `.mid` - see "Update: the four `INTRO*.BIN` variants" below |
| `INTROAD.BIN` | 4184 | **Decoded** - same driver as ADLIB.BIN, one song, pitch/instrument tables at the identical addresses |
| `INTROTY.BIN` | 4154 | **Decoded** - same driver as TANDY.BIN, one song, pitch table relocated (contents identical) |
| `INTROBP.BIN` | 1840 | **Decoded** - same driver as BEEP.BIN, one song, pitch table at the identical address |

No embedded composer-credit string was found (Pushover's equivalent files have one, e.g. `"AdLib Music by
K.TINMAN (c) 1992"`) - a plain `strings` pass over all files found nothing beyond opcode bytes that happen
to fall in printable ASCII range, except one suggestive fragment: `"Clari2"` in `INTRORL.BIN`, almost
certainly a truncated instrument name ("Clarinet") from an embedded instrument table.

### Two driver families

`ADLIB.BIN`/`INTROAD.BIN`/`INTRORL.BIN`/`ROLAND.BIN` share byte-identical leading bytes through at least
offset `0x40` (`FB 53 51 52 56 57 1E 06 8C CB 8E DB 8E C3 FC 80 3E ...`). `TANDY.BIN`/`INTROTY.BIN`/
`BEEP.BIN`/`INTROBP.BIN` share a *different* common prefix, diverging from the first group around offset
`0x10` (`... FC 32 FF 8A DC D0 E3 FF 97 ...`). `SBLAST.BIN` differs from both.

Working theory: the shared prefix in each family is generic entry/dispatch boilerplate (read `AH`, look up a
jump table) that doesn't care which chip it's driving; the AdLib/Roland family additionally needs the
explicit hardware-presence-detection dance (status-register polling) that PC speaker and Tandy's simpler,
always-present hardware don't require, hence a separate template. Not independently confirmed for
TANDY/ROLAND/BEEP - only ADLIB.BIN has been disassembled below.

## `ADLIB.BIN`: container shape (fully confirmed)

Imported into Ghidra as `x86:LE:16:Real Mode`, disassembled from offset 0 without auto-analysis.

```
offset 0x00: entry point (single far-call target - unlike Pushover's two-stub design)
  push all regs, DS=ES=CS, CLD
  CMP byte [0x3D], 0xFF
    == 0xFF (driver confirmed ready): fall through to jump-table dispatch
    != 0xFF (not yet confirmed):
      AH != 0: skip everything, restore regs, IRET (refuses all commands until ready)
      AH == 0: CALL 0x055D (hardware detection), AL = [0x3D] (result), restore regs, IRET
offset 0x23: jump-table dispatch region
  BX = AH * 2 (via XOR BH,BH; MOV BL,AH; SHL BL,1)
  CALL word ptr [BX + 0x64]      -- 16-entry jump table, one call slot per AH value 0-15
offset 0x2D: common cleanup (POP ES,DS,DI,SI,DX,CX,BX; IRET)
offset 0x35: word variable - the AdLib I/O port. Shipped value: bytes `88 03` = 0x0388,
  the standard AdLib base port. Not a runtime probe - baked into the file's own data.
offset 0x37-0x3D: the command mailbox (7 fields, see below)
offset 0x64: 16-entry jump table (u16le, near-call targets within this same code segment)
```

### The jump table (AH 0-15) — fully mapped, all 16 entries

Read directly from `ADLIB.BIN` offset `0x64`, all targets now decompiled:

| AH | Target | Role |
|---|---|---|
| 0 | `0x055D` | **Hardware detection.** Also reachable via the special-cased AH==0 path before the ready flag is set. |
| 1 | `0x05CF` | **Full reset/uninstall.** Calls AH=4's stop-all target, then clears the ready flag `[0x3D]=0` - forces re-detection on next use. |
| 2 | `0x0710` | **Select/load tune.** `AL` = tune index, validated `< 0x12` (18). Calls stop-all first, clears channel state (a 36-word/72-byte block at `0x63C`), looks up a **13-byte-stride song table** at `0x134C` indexed by `AL*0xD`, sets tempo fields `[0x3A]`/`[0x3B]`, and calls the per-channel setup routine (`0x0782`) **6 times** - i.e. up to 6 music channels per song. |
| 3 | `0x0798` | **Tick/service** - called periodically (presumably once per game tick) to drive playback. Gated on the ready flag and mailbox fields `[0x37]`/`[0x41]`; runs a countdown at `[0x42]` that reloads from `[0x41]` and, on expiry, calls AH=8's target (`0x0693`); unconditionally calls the tempo-divider (`0x07E4`) and the hardware-flush pair (`0x0C0D`). |
| 4 | `0x0A16` | **Stop all.** Clears mailbox fields `[0x37]`/`[0x38]`/`[0x39]` to 0, writes 8 silence register-pairs via the OPL2 primitive. Also called internally by AH=1 and AH=2. |
| 5 | `0x0A6F` | Conditional: if `[0x3E]!=0`, sets `[0x37]=0xFF`. Small tune-state helper. |
| 6 | `0x0684` | Sets `[0x41]=1` and `[0x42]=1` - "enable" flags (also the tick counter's reload source, see AH=3). |
| 7 | `0x068F` | Getter: returns `[0x40]`. |
| 8 | `0x0693` | **Set master music volume** (resolved below, via the instrument-record scaling logic). `AL` = volume; writes `AL` to `[0x40]` and `(AL>>2)` to `[0x43]` (the master-attenuation value every operator-1 level write reads), then re-applies it across all 6 channels by writing `[0x44]`/`[0x45]`/`[0x46]` (channel/op1/op2 context) through the same 6 triples the tempo-divider at `0x07E4` uses and calling the shared per-operator handler for each. Also called internally as part of AH=3's tick service. |
| 9 | `0x0047` | `MOV AL,[0x37]; RET` - mailbox getter |
| 10 | `0x0053` | `MOV AL,[0x38]; RET` - mailbox getter |
| 11 | `0x0057` | `MOV AL,[0x39]; RET` - mailbox getter |
| 12 | `0x005B` | `MOV AL,[0x3A]; RET` - mailbox getter |
| 13 | `0x005F` | `MOV [0x3C],AL; RET` - mailbox setter |
| 14 | `0x0A7C` | **Trigger SFX.** `AL` = SFX index (`0-0x3C`, 61 slots). The missing piece - see "The SFX subsystem" below for the full register-exact breakdown. |
| 15 | `0x0C28` | **Stop SFX** (channel A only - `[0x38]=0` plus one silencing register write). |

(Entries 9-13's addresses land in a tight cluster of six tiny stub functions at `0x47-0x62`; one more
getter (`[0x3A]`, addr `0x53`) and one more setter (`[0x3A]`, addr `0x57`) exist in that cluster but weren't
independently confirmed which AH value maps to which.)

All 16 jump-table entries are now disassembled. `AH=14` was the actual missing piece for a working
decoder - see "The SFX subsystem" below.

## The tick/tempo-divider chain (`0x0798` → `0x07E4` → `0x0C0D`)

`FUN_0000_07E4` (called unconditionally every AH=3 tick) is the **master tempo divider**: adds the
per-song tempo byte `[0x3A]` (set at song-load, AH=2) into an 8-bit accumulator `[0x3C]`, and only on
**overflow/carry** does it proceed - the same "coarse tick" pattern documented for the Lemmings 1 Tandy
driver's global tick counter (`SOUND_FORMAT.md` §4). On overflow, it calls a shared per-channel register
helper (`FUN_0000_099C`, same target AH=8 exposes directly) once per channel, for 6 channels, each with a
distinct `(channel index, OPL2 operator offset, register-slot)` triple - `0,1,2` and `8,9,10` for the
operator offsets, exactly the standard OPL2 9-channel/18-operator low-half offsets (channels 0-2 and 3-5).

`FUN_0000_0C0D` calls two further functions, `0x0C13` then `0x0CC9` - both fully decompiled, and both
turn out to be the **SFX channel A/B per-tick service routines**, not generic housekeeping as an earlier
pass of this document assumed. See "The SFX subsystem" below for the full picture.

## The tracker byte-stream dispatcher (`FUN_0000_099C`) — confirmed to match Lemmings 1's shape

Decompiled the per-voice event processor. This is the piece that reads one channel's note-event stream,
and its structure is a near-exact match to Lemmings 1's AdLib driver (`lemmings/docs/
SOUND_FORMAT_ADLIB.md` §6) - confirming the hypothesis that these are the same driver lineage extends all
the way down to the tracker format, not just the outer API shape:

```
1. Decrement this channel's tick counter (struct offset +6). If nonzero, return - not this channel's turn.
2. Read stream bytes in a loop from the channel's stream pointer (+4):
     byte >= 0xE0: DURATION PREFIX. Stashes (byte + 0x21) into +7 ("next duration"), keep reading.
                   (Lemmings 1's equivalent: byte - 0xDF into `nextDuration` - same role, different formula.)
     byte < 0xE0: stop reading, dispatch on this byte:
3a.    byte >= 0x80 (high bit set): DISPATCH via a computed jump table at a `bVar3<<1 + 0x9C`-shaped
       address. Ghidra could not auto-recover this table ("too many branches") - the *exact* same
       diagnostic Lemmings 1's own audio.md reports for its analogous table. Fully mapped below.
3b.    byte < 0x80: NOTE-ON.
         noteIndex = byte + globalTranspose[0x3F] + channelTranspose[+0xB]
         (matches Lemmings 1's `note + channelTranspose + globalTranspose` exactly)
         2x OPL2 register writes (F-Number low, likely), then a pitch-table lookup at
         PITCH_TABLE_BASE + noteIndex (table read from +0x114-relative), stored to +9
         1 more OPL2 register write (F-Number high / Block / Key-On, per the standard OPL2 pattern)
         commit: tickCounter (+6) = nextDuration (+7); streamPtr (+4) = advanced read position
```

### The `>=0x80` jump table: all 12 real entries mapped

The table (base `0x9C`, index = `((AL<<1) & 0xFF)` - an **8-bit wraparound** multiply, not a 16-bit one;
worth flagging since getting this shift width wrong is exactly the kind of bug that silently corrupts
every dispatch) has 96 theoretical word slots (`AL` `0x80`-`0xDF`, since `0xE0`-`0xFF` is already peeled
off as the duration prefix and `<0x80` is note-on). **Only the first 12 (`AL` `0x80`-`0x8B`) are real
code** - every remaining slot reads into unrelated repeating data (confirmed by reading all 192 bytes of
the table region directly: entries 12+ are either a repeating 6-word garbage cycle or, further along, what
looks like the start of an octave/block table - i.e. the dispatcher reads *past* its own table into
whatever data happens to follow). This is the same shape Lemmings 1's own equivalent table has (they found
8 real entries out of a larger theoretical range); the exact count (12 vs. 8) just reflects a different
compiled build.

Every entry's operand-byte count was verified against raw disassembly, not just the decompiler's
pseudocode - two entries (`0x87`, `0x88`) turned out to consume more than the decompiler's output implied
(dead-code-elimination had hidden a `LODSB` whose result fed a later call indirectly), which is exactly
the class of mistake both this document's own "what this means for a port" section and Lemmings 1's
`SOUND_FORMAT_ADLIB.md` §6.2 flag as the single highest-risk item for a correct reimplementation.

| `AL` | Target | Operand bytes | Confirmed behavior | Lemmings 1 analog |
|---|---|---|---|---|
| `0x80` | `0x09BD` | 0 | Resend the last `0xB0+ch` register pair (no envelope retrigger), then fall into the shared epilogue (commit `tickCounter=nextDuration`, `streamPtr=advanced`). | their `0x81` |
| `0x81` | `0x0A06` | 0 | Shared epilogue *only* - no register write. Hold/tie. | their `0x82` |
| `0x82` | `0x089D` | 0 (reads from the channel struct, not the stream) | **Loop/jump.** Reads a word from the channel's loop-cursor field (struct `+2`, itself offset `+2` again - a 2-level indirection); if that word is 0, falls back to struct `+0` instead. The result becomes the new stream-read pointer. | their `0x80` - same mechanism, different `AL` |
| `0x83` | `0x0A10` | 0 | **Stop all sound**, mid-stream - literally the same routine as the outer `AH=4` command and `AH=3`'s early-exit path. | their `0x83` - same `AL` value too |
| `0x84` | `0x08B2` | 1 | Set **per-channel transpose** (struct `+0xB`), continue reading. | their `0x84` - same `AL` value too |
| `0x85` | `0x08B9` | 1 | Set **global transpose** (`[0x3F]`), continue reading. | their variant-B/C `0x96` |
| `0x86` | `0x08C0` | 1 | **Instrument select.** Index → struct `+8`, then 11 OPL2 register writes (full instrument load), continue reading. | their `0xC0-0xDF` range - same role, different encoding (one discrete command byte here vs. a whole byte-range there) |
| `0x87` | `0x096C` | 1 | **Volume/expression.** Masks+clamps the operand against a byte at `[0x43]`, combines it with the *live* KSL bits read from the current instrument's own record (`instrumentTable[+3] & 0xC0` - not a pre-cached value the way Lemmings 1 does it), writes register `0x40+opOffset`. Does **not** commit the epilogue - loops back for more bytes instead. | their `0xB0-0xBF` - close structural match |
| `0x88` | `0x0891` | **2** (a word, not a byte) | Reads a word pointer from the stream, stores it to **both** `+0` and `+2` (the same fields `0x82`'s loop reads), dereferences it again for the new stream-read position. A "jump to a new stream location and repoint the loop table" command. | no equivalent in Lemmings 1's base 8-entry table |
| `0x89` | `0x0887` | 1 | Set **tempo divider** - writes the same byte to *both* `[0x3A]` and `[0x3B]` (the same two fields `AH=2`'s song loader also sets from the song table). Live mid-stream tempo change. | their variant-B/C `0x97` |
| `0x8A` | `0x0880` | 1 | Writes to struct `+0xA`, which the note-on math (`0x9E6-0x9ED`, inside `FUN_0000_099C` itself) adds directly into the F-Number-high/Block computation - almost certainly a **pitch-bend/octave-adjust** field. Continue reading. | structurally similar role to their `+0x20`/`+0x22` pitch-bend fields, not the same command |
| `0x8B` | `0x0876` | 1 | Writes the same byte to *both* `[0x41]` and `[0x42]` - the same "enable" fields `AH=6` sets and `AH=3`'s tick-countdown reads from. Live mid-stream rate/enable change. | same "live mid-stream rate reprogram" family as their `0x83`/`0x88`, not identical |

### `+0xA`: confirmed single-purpose - pitch-bend/octave-adjust

Program-wide instruction search for every reference to struct offset `+0xA` found exactly 2 hits: the
write in special-command `0x8A` (`0x0880`, `MOV [DI+0xA],AL`) and one read, inside the shared note-on
register-write sequence (`0x9EA`, `ADD AH,[DI+0xA]` - part of the F-Number-high/Block computation). No
other consumer exists anywhere in the disassembled code. This is as fully confirmed as it can get short of
finding a second call site: `+0xA` is a per-channel pitch-bend/octave-adjust value, set only by `0x8A`,
consumed only by note-on.

### The instrument-patch record: fully mapped, register-exact (11 bytes, not Lemmings 1's 16)

Disassembled `0x86`'s full 11-register instrument load (`0x08C0`-`0x0968`). Every byte's destination
register and role is now confirmed directly from the instruction operands, not inferred.

**Operator-offset labeling, corrected from an earlier draft of this document:** the tempo-divider
(`0x07E4`) sets `[0x44]`/`[0x45]`/`[0x46]` to `{0,3,0}`, `{1,4,1}`, `{2,5,2}`, `{3,0xB,8}`, ... per
channel (channel index, `[0x45]`, `[0x46]`) - matching real OPL2 channel/operator pairs (e.g. channel 0 =
operators `0`/`3`, channel 3 = operators `8`/`0xB`) confirms **`[0x46]` is always the *lower* offset
(conventionally "operator 1"/modulator) and `[0x45]` is the *higher* offset ("operator 2"/carrier)** - the
opposite of what an earlier pass of this document assumed from call order alone. This doesn't change any
of the confirmed register writes below, only which one is correctly called "op1" vs "op2":

| Byte | Register | OPL2 meaning |
|---|---|---|
| `+0x0` | `0x60 + [0x46]` (op1/modulator) | Attack (hi nibble) / Decay (lo nibble) |
| `+0x1` | `0x80 + [0x46]` | Sustain (hi) / Release (lo) |
| `+0x2` | `0x20 + [0x46]` | AM \| VIB \| EGT \| KSR \| Freq-Multiple |
| `+0x3` | `0x40 + [0x46]` (direct copy, no scaling) | Key-Scale-Level / Total-Level |
| `+0x4` | `0xE0 + [0x46]` | Waveform select |
| `+0x5` | `0x60 + [0x45]` (op2/carrier) | Attack / Decay |
| `+0x6` | `0x80 + [0x45]` | Sustain / Release |
| `+0x7` | `0x20 + [0x45]` | AM \| VIB \| EGT \| KSR \| Freq-Multiple |
| `+0x8` | `0x40 + [0x45]` (**scaled**, not a raw copy - see below) | Key-Scale-Level (top 2 bits, preserved) / Total-Level (bottom 6 bits, master-volume-scaled) |
| `+0x9` | `0xE0 + [0x45]` | Waveform select |
| `+0xA` | `0xC0 + [0x44]` (channel index, not an operator) | Feedback depth / Algorithm |

`[0x44]`/`[0x45]`/`[0x46]` are three small "current operator context" globals that every channel-servicing
routine sets before working on that channel - the same three the tempo-divider (`0x07E4`) and the `AH=8`
volume-fanout both write per-channel before calling the shared per-voice code.

**Byte `+0x8`'s scaling logic is the master-volume mechanism, and it resolves `AH=8` and `[0x43]` at the
same time.** The exact same mask/clamp/recombine sequence appears twice - once here (baked in at
instrument-load) and once in the live `0x87` volume command (§ above) - both reading the same global,
`[0x43]`:

```
level = byte & 0x3F                    // raw 6-bit level from the instrument/stream byte
level += ([0x43] XOR 0x3F)             // combine with the global attenuation value
if level >= 0x40: level = 0x3F         // clamp
ksl = byte & 0xC0                      // top 2 bits pass through unchanged
register 0x40+[0x45] = ksl | level      // always the carrier operator - see below
```

`[0x43]` is set exactly once in the disassembled code: by `AH=8` (`0x0693`), as `AL >> 2` where `AL` is
that call's own parameter. **This confirms `AH=8` = "set master music volume"** - and explains its
"iterate 6 fixed context-index triples" shape from earlier: after updating `[0x43]`, it re-applies the new
attenuation across every active channel by re-running the same per-operator level write.

Exactly matches Lemmings 1's own §5 finding for the analogous bytes (`0xA`/`0xB` there, looked up through a
table + a separately-packed KSL byte) and its §6.2 note that "the tracker's per-note volume command only
modulates the carrier operator's level, leaving the modulator's level fixed by the instrument patch" - here
that's the carrier/op2 (scaled, `+0x8`) vs. the modulator/op1 (fixed, `+0x3`), same asymmetry, same
reasoning (2-operator FM patches want only the carrier's loudness to vary, not the modulator's - modulator
level shapes timbre).

Still not independently confirmed: the instrument table's own base address/stride as a flat array (only
known via its access pattern, `pointerTable[instrumentIndex*2]` at `0x174`, i.e. one more indirection than
Lemmings 1's flat 16-byte-stride array - the *records* pointed to are now fully mapped, but where they live
and how they're laid out relative to each other wasn't traced).

## The SFX subsystem: fully found and register-exact mapped (`AH=14`, `AH=15`)

This was the actual blocker for a working decoder - neither `AH 0-8` nor any mailbox field turned out to
be a "trigger SFX" mechanism (see the mailbox-field corrections below); it's a **separate pair of AH
commands** that hadn't been disassembled yet.

### `AH=14` (`0x0A7C`): trigger SFX - fully register-exact

```
AL = SFX index. If AL >= 0x3D (61), silently ignored (jump straight past everything to RET).
Send a key-off for register 0xB8 (last-sent value for channel 8, masked to clear the key-on bit) -
  the same rising-edge retrigger preparation the music tracker's note-on does, here hardcoded to
  channel 8 specifically.
Look up a pointer in a table at 0xDAF, indexed by AL*2 (i.e. up to 61 SFX slots).
Copy 5 words (10 bytes) from that pointer into the state block at 0x132A (the same block FUN_0000_0C13
  services every tick - see below), then mirror a few of those fields into "live" copies alongside them
  (matching the tickCounter/nextDuration "reload vs. live" pattern seen throughout this driver).
Re-fetch the same pointer, then write 10 more OPL2 registers straight from record bytes +0xA through
  +0x14 - all hardcoded to real OPL2 channel 8's two operators (register offsets 0x12 and 0x15) and
  channel 8's own feedback/algorithm/F-Number/key-on registers (0xC8/0xA8/0xB8), using two of the words
  already cached into 0x132A's block for the F-Number/key-on write.
Decrement [0x38] - marks this SFX voice active for FUN_0000_0C13's per-tick service to keep advancing.
```

So `MUSIC/ADLIB.BIN` dedicates **hardware channel 8** (the last of OPL2's 9 channels) exclusively to SFX,
consistent with a very common convention in AdLib drivers of that era (reserve the top channel(s) so SFX
never steals a music channel). Records in the `0xDAF` table are a **self-contained one-shot
instrument+note descriptor** (at least 21 bytes: a 10-byte header consumed as pitch/duration/state, plus
11 bytes of direct OPL2 register data) - unlike music, which separates instrument-select/note-on/duration
into independent tracker-stream commands, each SFX is pre-baked as a single fixed record triggered by
index alone.

### `AH=15` (`0x0C28`): stop SFX (channel A only)

```c
*(byte*)0x38 = 0;
FUN_0000_05d8();   // one register write, presumably silencing channel 8
```

### `FUN_0000_0C13`/`FUN_0000_0CC9`: the SFX channels' own per-tick service routines, fully decoded

An earlier pass of this document described these as "global LFO/register-cycling housekeepers." That was
wrong in framing (though the mechanics documented were accurate): given `AH=14` writes fresh SFX data into
the exact same `0x132A` block `FUN_0000_0C13` polls every tick and gates on `[0x38]`, **`FUN_0000_0C13` is
SFX-channel-A's per-tick envelope/pitch service** - the SFX-triggered equivalent of the music tracker's
`FUN_0000_099C`, just working from a small fixed descriptor instead of a byte-stream. Raw disassembly (not
just decompiled pseudocode - two other routines in this driver already turned out to hide real behavior
that way) gives the complete per-tick algorithm:

```
if channel inactive ([0x38]==0): return.
if duration-countdown (+0x0) == 0 AND the auto-release gate (+0x8) == 0:
    deactivate channel ([0x38]=0), send key-off (register 0xB8, last-sent value masked to clear key-on), return.
    -- the voice's natural end: it free-runs until this specific pair of fields both hit zero.
if targetLevel (cached "1339"/"134A"-style field) != currentLevel (cached "1338"-style field):
    -- live volume glide: step currentLevel toward targetLevel by writing the new value to the carrier's
    -- Level register (0x55 = 0x40+0x15, channel 8's carrier operator) - though nothing in this routine
    -- itself ever changes targetLevel after the initial trigger-time value; see "still open" below.
DEC duration-countdown (+0x0) unconditionally (this is the field checked above).

if the retrigger-countdown *live counter* (derived from +0x1, NOT +0x1 itself) == 0:
    -- time to consider a retrigger.
    if the auto-release gate (+0x8) != 0:
        DEC the +0x7 counter (its result is not checked here - see below), then retrigger unconditionally.
    else (+0x8 == 0):
        if the +0x7 counter == 0: return (retriggering has been exhausted - no more repeats).
        else: DEC it, then retrigger.
    -- retrigger: reload the retrigger-countdown live counter from +0x1, reload base pitch (+0x2/+0x3)
    -- into the live pitch register, re-send F-Number-low (0xA8) and F-Number-high/Block/**Key-On**
    -- (0xB8) - a periodic RE-KEY-ON, not just a pitch refresh.
else:
    -- not yet time to retrigger this tick - spend it on pitch-bend/arpeggio instead.
    DEC the retrigger-countdown live counter.
    if the arpeggio reload byte (+0x9) != 0:
        DEC a nested "arpeggio tick" counter; on reaching 0, reload it from +0x9 - i.e. a second,
        slower countdown layered on top, gating how often the pitch-bend below actually fires relative
        to the base tick rate.
    if the direction flag (+0x6) == 0: return (no bend this tick).
    else: add or subtract the signed pitch-bend delta (+0x4/+0x5) to/from the live pitch (sign of +0x6
      selects direction), then re-send F-Number-low/high through the same write path as a retrigger -
      key-on stays set as it already was, since that bit is baked into the cached register value reused
      here, not recomputed.
```

The `+0x8`/`+0x7` interaction is a genuine, deliberate distinction: `+0x8` (the same field that gates
auto-release) makes retriggering **unconditional and permanent** for as long as the voice lives, while
`+0x7`, when `+0x8` is `0`, acts as a **limited repeat count** - once it's decremented to `0`, retriggering
stops entirely (the voice then just coasts on its already-set pitch/register state until the outer
duration countdown eventually kills it).

### The SFX record format: fully mapped, all 21 bytes (10-byte header + 11 bytes of direct register data)

Bytes `+0xA`-`+0x14` (11 bytes, direct OPL2 register data for channel 8's two operators + feedback/algo)
were already mapped in the previous pass. The header, `+0x0`-`+0x9` (the 5 words `AH=14` copies verbatim
into the state block via `REP MOVSW`), is now fully decoded from `FUN_0000_0C13`'s per-tick consumption of
it:

| Record byte(s) | State field (channel A) | Role |
|---|---|---|
| `+0x0` | `0x132A` | Duration countdown - decremented every active tick; paired with `+0x8` as the auto-release condition |
| `+0x1` | `0x132B` | Reload value for the note-step-rate live counter |
| `+0x2`/`+0x3` | `0x132C`/`0x132D` | Base pitch / F-Number - reloaded into the live pitch register on every note-step retrigger |
| `+0x4`/`+0x5` | `0x132E`/`0x132F` | Signed pitch-bend delta, added to or subtracted from the live pitch each bend tick |
| `+0x6` | `0x1330` | Pitch-bend direction/enable: `0`=off, positive=up, negative (high bit set)=down |
| `+0x7` | `0x1331` | Limited-repeat counter: when `+0x8==0`, retriggering stops for good once this reaches `0` (decremented once per retrigger) |
| `+0x8` | `0x1332` | Second half of the auto-release gate (paired with `+0x0`); when nonzero, makes retriggering unconditional/permanent instead of limited by `+0x7` |
| `+0x9` | `0x1333` | Arpeggio/pitch-bend-check-rate reload value; `0` disables the nested slow-countdown |

Channel B's identical layout (`FUN_0000_0CC9`, state at `0x133B`-`0x134B`, gated on `[0x39]`) independently
confirms every field above field-for-field - both routines were diffed instruction-by-instruction and are
structurally identical, just at a different base address and gate flag.

### SFX channel B: the trigger routine itself is found - `FUN_0000_0B46`, a byte-for-byte mirror of channel A's

The previous pass concluded the trigger path was simply unreached in the ~900 bytes disassembled so far.
That conclusion was too pessimistic: it was based on a code-flow walk outward from the two known entry
points, but the actual missing routine was sitting in an *undisassembled gap* immediately adjacent to
already-known code - right after channel A's trigger (`FUN_0000_0A7C`) returns at `0x0B45`, at `0x0B46`
through `0x0C0C`, in the space between it and the already-documented `FUN_0000_0C0D` hardware-flush stub.

`FUN_0000_0B46` is structurally identical to `FUN_0000_0A7C` instruction-for-instruction, with three
differences: it writes into channel B's state block (`0x133B`-`0x134B` instead of `0x132A`-`0x133A`), it
decrements `[0x39]` instead of `[0x38]` on entry, and every OPL2 register it writes is channel 7's instead
of channel 8's (`0xB7`/`0x94`/`0x34`/`0x54`/`0xF4`/`0x71`/`0x91`/`0x31`/`0x51`/`0xF1`/`0xC7`/`0xA7`/`0xB7`
vs. channel A's `0xB8`/`0x95`/`0x35`/`0x55`/`0xF5`/`0x72`/`0x92`/`0x32`/`0x52`/`0xF2`/`0xC8`/`0xA8`/`0xB8`).
Same `AL<0x3D` bounds check on the SFX index at entry, same `REP MOVSW` of the 10-byte header, same
pointer-table indirection through `[BX+0xDAF]` (i.e. it reads from the *same* 0x3D-entry SFX record table
as channel A - there's no separate "channel B record table"). This confirms every byte of the SFX record
format and the channel A/B service-routine algorithm documented above applies identically to whichever
channel a given SFX is triggered on; the two routines are two copies of the same code generated for two
different OPL2 channels, not two different behaviors.

**Who calls `FUN_0000_0B46`? Conclusively: nothing inside `ADLIB.BIN`.** Script execution
(`run_script_inline`) was initially blocked in this environment (`GHIDRA_MCP_ALLOW_SCRIPTS` unset); once
enabled (requires restarting the Ghidra process the plugin runs inside - the flag is read once at
class-load), a from-scratch Java scan of the raw bytes settled this exhaustively, superseding every
byte-pattern guess from the previous pass:

- **Every `E8`/`E9` (near `CALL`/`JMP rel16`) at every one of the file's 31826 byte offsets** was decoded
  and its target computed, regardless of whether Ghidra had that byte marked as code. Zero targets `0x0B46`
  anywhere. (For comparison, the same sweep correctly found the two real calls at `0x0C0D`/`0x0C10` into
  the channel A/B service routines, confirming the method isn't missing real hits.)
- **Every `FF /2` and `FF /4` (indirect `CALL`/`JMP r/m16`, all addressing modes, all 8 base registers,
  register-direct and memory-indirect alike) at every byte offset** - only 30 candidates exist in the
  *entire file*. Two are the genuine, already-known dispatch tables (`[BX+0x64]` at `0x0029` = the AH
  table, `[BX+0x9C]` at `0x09B9` = the tracker's `>=0x80` table - another correctness cross-check). One
  looked promising - `CALL word ptr [0x1712]` at `0x147E`, an indirect call through a fixed memory
  location, a pattern that could route to `0x0B46` without ever encoding it as a literal displacement -
  but its surrounding bytes decode to nonsense as code (`FST`/`FCOM`/`PUSHA` mid-stream; this driver uses
  no FPU instructions anywhere else), confirming it's data, not a real call; the value actually stored at
  `[0x1712]` is `0x1C84`, unrelated, and no instruction anywhere writes `0x0B46` there. Every remaining
  candidate is either an isolated register-direct call inside the same data-heavy region or a repeating
  `JMP [BP+DI]+0` byte pattern recurring at irregular intervals - both signatures of data misread as code,
  not real control flow.
- The `0x0084`-`0x009B` data block from the previous pass (containing `0x0B46` and, suspicively, `0x0CDE`
  one word later) is *not* one of the 30 candidates above and is now understood to be coincidental: neither
  value is ever read as a call/jump target by anything in the file.

This is no longer "not found in the code this session reached" - it's **"does not exist anywhere in
`ADLIB.BIN`'s 31826 bytes," proven by exhaustive instruction-level enumeration, not sampling.** `AH=4`
(stop-all) still explicitly keys off channel B's cached register value (`[0x1346]`) alongside channel A, so
the driver's own cleanup code treats it as a real, deliberately-written voice - not dead code by neglect.
The only remaining place a trigger could live is the game's own code calling directly into a hardcoded
offset within the loaded driver image (bypassing the `AH`-dispatch API entirely). Note this is *not*
`L2.EXE` itself - that 17KB file turns out to be only a module-loading kernel/debug console (see
`docs/lemmings_2_exe_rko_analysis_plan.md`); actual game logic lives in separate `.RKO` overlay modules
loaded at runtime, most plausibly `L2.RKO` (exports `FanFare`/`FXNumber` - directly suggestive of SFX
triggering) or `PROCESS.RKO` (the lemming simulation tick). Plausible for a bespoke driver shipped
alongside its one game, but unconfirmed and out of scope for this pass.

### Mailbox fields, corrected: `[0x37]`/`[0x38]`/`[0x39]` are NOT track-select/SFX-index fields

An earlier pass of this document left these fields' roles as "not yet determined... track select vs. SFX
index vs. volume." Raw disassembly of `AH=2`'s full song-load routine and the reference searches above
resolve all three, and none of them is a game-facing "which sound" selector:

- **`[0x37]`**: a "tune active" flag. `AH=2` (song load) clears it to 0 early, then unconditionally
  `DEC`s it at the very end of a successful load - `0 - 1` wraps to `0xFF` (byte underflow), the same
  "confirmed/ready" sentinel convention used elsewhere in this driver (`[0x3D]`'s hardware-detected flag,
  `AH=5`'s direct `[0x37]=0xFF` write). `AH=3`'s tick service gates its real work on `[0x37]!=0`.
- **`[0x3E]`**: decremented the same way, in the same place, as a companion flag - likely "a tune has ever
  been loaded" (persists differently than `[0x37]`, which `AH=4`'s stop-all clears but `AH=5` can restore
  from `[0x3E]`).
- **`[0x38]`/`[0x39]`**: SFX channel A/B's own "active" flags, per the section above - not part of the
  original 7-field "mailbox" concept at all, just two more per-voice state bytes that happen to sit near
  it in memory.

The real "which track"/"which SFX" parameters are exactly what they looked like from the outer API alone:
`AL` passed directly to `AH=2` (tune index, `0-0x11`) and `AL` passed directly to `AH=14` (SFX index,
`0-0x3C`). No indirection through the mailbox getters/setters (`AH=9-13`) is involved in triggering
either one - those remain genuinely open (see below), but are now known to be unrelated to playback
triggering.

### `AH=0`: hardware detection (fully decompiled)

```c
void FUN_0000_055d(void) {
  if (*(char *)0x3d == '\0') {              // only runs once, before first success
    out(port, 0x04); wait; wait;             // (delay calls elided per-instruction below)
    status1 = in(port+1);
    out(port, 0x04); wait; wait;
    status2 = in(port+1);
    wait; wait;
    if ((status1 & 0xE0) == 0 && (status2 & 0xE0) == 0xC0) {
      *(char *)0x3d = 0xff;                  // hardware confirmed present
    }
  }
}
```

This is the textbook two-stage OPL2/AdLib presence-detection sequence (reset timers, arm timer 1, poll
status, check bits `0xE0`/`0x40`/`0xC0`) - byte-for-byte the same algorithm Pushover's `FUN_0000_0441`
implements, just triggered differently (special-cased via `AH=0` here vs. a separate entry-point stub there).

### OPL2 register-write primitive (fully decompiled)

`FUN_0000_05d8`:
```c
void FUN_0000_05d8(void) {
  out(*(uint16*)0x35, AL);   // write register index to port 0x388
  FUN_0000_05f2();            // settle delay
  out(*(uint16*)0x35 + 1, AH); // write register data to port 0x389
  FUN_0000_05f2();            // settle delay
}
```

Confirms port `0x388`/`0x389` (index/data pair, standard OPL2) via the variable at offset `0x35`, whose
shipped bytes are literally `88 03`.

The delay primitive, `FUN_0000_05f2`, is more sophisticated than Pushover's dummy-status-read version - it
reprograms **PIT channel 2** (mode 3, `OUT 0x43,0xB6`) with a countdown latch of `0x1FFF`, then busy-polls by
latching and reading back the live count (`OUT 0x43,0x86` then two `IN 0x42` reads) until it drops below a
threshold, giving a hardware-timed delay rather than an approximate one. Toggles PC speaker gate bits on
port `0x61` around the measurement (standard technique for using the speaker's PIT channel as a stopwatch
without actually producing sound, since gate is held/released around the timing window).

### The mailbox: offsets `0x37`-`0x3D`

Getter/setter stubs (`AH=9-13`) expose 4 readable fields (`0x37`, `0x38`, `0x39`, `0x3A`) and at least 2
writable fields (`0x3A`, `0x3C`), plus the detection-result flag at `0x3D` already covered above. Field
meanings are now resolved - see "Mailbox fields, corrected" below (`[0x37]` is a tune-active flag,
`[0x38]`/`[0x39]` are the two SFX channels' own active-flags, not part of a game-facing "select what to
play" API at all).

## What's still open

- **The instrument table's own base/stride as a flat array** - the *records* it points to are now fully,
  register-exact mapped (see above); what's not traced is where the table of pointers at `0x174` itself
  lives relative to other data, or whether instrument indices are contiguous/how many exist. The
  `"Clari2"` string fragment in `INTRORL.BIN` (almost certainly "Clarinet") is indirect evidence an
  instrument table with named patches exists somewhere in this driver family.
- **`0x88`'s real-world use** - the mechanism (word-pointer stream jump + loop-table repoint) is fully
  disassembled, but *why* a track would use this over the simpler `0x82` loop hasn't been inferred - no
  Lemmings 1 equivalent to cross-reference for intent, only for the general "some special commands
  manipulate loop/pointer state" pattern.
- **`FUN_0000_0B46` (SFX channel B's trigger routine) is never called from anywhere in `ADLIB.BIN`** -
  proven exhaustively (every `E8`/`E9` near call/jump and every `FF /2`/`FF /4` indirect call/jump at every
  one of the file's 31826 byte offsets was enumerated and checked; see "SFX channel B" above for the full
  scan results). This is a closed question for this file: the only place a trigger could still live is the
  game's own code, calling directly into a hardcoded offset within the loaded driver image. That's *not*
  `L2.EXE` (a 17KB module-loading kernel, no game logic of its own) but one of its `.RKO` overlay modules -
  see `docs/lemmings_2_exe_rko_analysis_plan.md`. Not investigated this pass.
- **The SFX envelope's `targetLevel` field** (state `0x1339`/`0x134A`) - `FUN_0000_0C13`/`0xCC9` both
  compare it against `currentLevel` every tick and push a new register value on a mismatch, but nothing
  found this pass ever *writes* `targetLevel` to a value different from the one `AH=14` seeds it with
  (equal to `currentLevel` at trigger time) - meaning this live-volume-glide mechanism may never actually
  fire for SFX, relying entirely on OPL2's own hardware envelope instead. Not confirmed either way.
- **What `[0x40]`/`[0x41]`/`[0x42]` and the remaining mailbox getters (`AH=9-13`) are actually for** -
  now confirmed to be unrelated to triggering playback (that's `AH=2`/`AH=14`'s own `AL` parameters
  directly), but their own specific roles (`[0x41]`/`[0x42]` clearly drive `AH=3`'s tick-service
  countdown, per the jump-table entry for `AH=6`) aren't tied to a human-meaningful purpose beyond that
  mechanical description.
- **TANDY.BIN, ROLAND.BIN, BEEP.BIN, SBLAST.BIN** - only ADLIB.BIN has been imported/disassembled. Given the
  "two driver families" byte-sharing observation above, ROLAND.BIN's entry/dispatch code is likely
  near-identical to ADLIB's (same family), but its hardware output primitive will differ substantially
  (MIDI/MPU-401 UART output instead of OPL2 register writes, per Pushover's finding for the analogous
  `OVER_RLD.BIN`). TANDY/BEEP belong to the other family and haven't been characterized at all.
- **`SBLAST.VOC`** - now fully decoded, see "Update: SBLAST.VOC decoded" below. The file-level header
  mismatch noted above turned out to be a 512-byte index table sitting *in front of* the first real
  Creative Voice File, not a different container - the standard magic is present, just not at offset 0.
- **The game-side caller code** - not examined at all this pass. `L2.EXE` itself is not the target (see
  above); the actual candidates are the `.RKO` overlay modules, per
  `docs/lemmings_2_exe_rko_analysis_plan.md`. With the driver's own API now essentially fully mapped (all
  16 `AH` entries, the tracker format, the SFX format), the highest remaining value here would be
  confirming *when* the game actually calls `AH=2`/`AH=14` (which level events trigger which tune/SFX
  index) and resolving channel B's trigger, the way Pushover's and Lemmings 1's own docs traced their
  game-side callers for exactly that mapping.

## What this means for a web port

Same two options Pushover's `audio.md` lays out, in order of fidelity vs. effort:

1. **Run the actual driver code** via a small 8086 interpreter (only needs the instruction subset these
   drivers use) wired to a software OPL2 emulator standing in for the real chip's I/O ports at `0x388`/
   `0x389`. Reuses the original composer's driver logic byte-for-byte, highest fidelity.
2. **Reimplement the tracker format directly** in JS once the note-event stream and instrument table are
   decoded, translating straight into OPL2 register writes. Less faithful to driver-specific edge cases,
   avoids writing an x86 interpreter.

Either way, a JS OPL2 emulator (e.g. a port of Nuked-OPL3/DBOPL) is required for the AdLib path regardless
of which option is chosen. The Roland path would need either real MT-32/LAPC-1 emulation (heavy) or a
General MIDI fallback (much lighter, historically how most modern rereleases/source ports handle Roland-only
period titles). PC speaker and Tandy are comparatively simple (direct PIT/PSG register emulation).

**`lemmings/docs/SOUND_FORMAT_ADLIB.md` §10-11 is directly reusable regardless of which option above is
chosen** - it's chip documentation, not game-specific: the full OPL2 register map, FM synthesis math,
feedback formula, envelope/waveform/LFO implementation guide, and (§11) six lookup tables plus the
log-sin/exp synthesis technique extracted byte-exact from an independent third-party OPL2 reimplementation
(Golems, a .NET/WebAssembly Lemmings port) and cross-validated against public accurate-emulator constants
(MAME, Nuked-OPL3, dbopl). That section is the single best resource found so far for the *rendering* half
of this problem, independent of how far the *parsing* half (this document) gets.

## Update: option 2 implemented - a working JS decoder + software OPL2 player

`tools/src/lib/adlibDriver.js`/`opl2.js`/`adlibPlayer.js` now implement "reimplement the tracker
format directly" (option 2 above) end-to-end, with a "Music" tab in the inspector
(`tools/src/ui/app.js`) to play real songs and SFX from `MUSIC/ADLIB.BIN` in the browser. This
closed out the previously-open "instrument table's own base/stride" item and a few others, all
confirmed by re-opening `ADLIB.BIN` in Ghidra this session and reading the structures directly out
of its disassembly (not inferred from this doc's earlier prose):

- **Song table**: 18 entries (`AL < 0x12`, confirmed) x 13 bytes at `0x134C` - 1 tempo byte, then 6x
  `u16le` "anchor addresses" (one per music channel). Each anchor is itself a pointer:
  `word_at(anchor)` is the real tracker-stream start offset. Special command `0x82` (loop) advances
  through a small array of alternate anchors starting 2 bytes past the channel's *current* anchor
  (not the song-table one), using a `0` sentinel word to wrap back to the original - this is what
  `FUN_0000_089D` does with channel struct fields `+0`/`+2`, and explains the earlier-noted "loop
  points live in a pool, not inline" shape.
- **Two 96-byte (8 octaves x 12 semitones) pitch tables**, byte-indexed directly by `noteIndex` with
  no bounds check in the original (confirmed by reading their contents, not just the access
  pattern): `0xB4` = F-Number-low byte per note, `0x114` = packed Block\[2:0\]\|F-Number-high\[1:0\]
  register-ready byte per note. Both tables' raw bytes were read and confirm a clean, monotonic
  per-octave progression - no calibration/guessing needed for pitch, just table lookups exactly like
  the original.
- **Instrument table**: the word-pointer array at `0x174` points into a *contiguous*, 11-byte-stride
  record array starting at `0x20E` (confirmed from the pointer table's own contents, closing the
  previously-open "base/stride as a flat array" item). Register-exact instrument-load order,
  re-derived from `FUN_0000_08C0`'s raw disassembly rather than this doc's own instrument-record
  table above: **that table has the `[0x45]`/`[0x46]` operator-context columns swapped for which
  record byte is volume-scaled** - record `+0x3` (paired with `[0x45]`, the *higher* operator
  offset) is the one scaled by master volume, and `+0x8` (paired with `[0x46]`, the lower offset) is
  a direct copy. Combined with the tempo-divider's own `[0x45]`=higher-offset finding, `[0x45]` is
  the carrier and the scaled byte is the carrier's level - which is also the only version consistent
  with normal 2-operator FM voicing (only the carrier's loudness should track note volume, not the
  modulator's timbre-shaping level). `adlibDriver.js` follows the disassembly.
- **SFX table**: the word-pointer array at `0xDAF` (61 entries, `AL < 0x3D` confirmed) points into a
  contiguous 21-byte-stride record array starting at `0xE29` - same "pointer table over a contiguous
  array" shape as the instrument table, now confirmed for both.
- The register-exact note-on write sequence (`FUN_0000_099C`'s `< 0x80` path) was re-traced from raw
  disassembly rather than the decompiler's pseudocode (which drops the register-passed operands):
  key-off-prep resend of the channel's cached `0xB0+ch` byte, then F-Number-low = `pitchLowTable[noteIndex]
  + pitchBend + 3` (that literal `+3` is a real, confirmed constant, not a decoding artifact), then
  F-Number-high/Block/Key-On = `pitchHighTable[noteIndex] | 0x20`, caching the pre-OR byte back into
  the channel struct for the next note's key-off-prep.

The player is a documented simplification, not a full driver reimplementation: master volume is
fixed at the song-load default (`[0x43]=0x3F`, under which the volume-scaling formula is an
identity), and SFX playback fires `AH=14`'s 13 register writes once rather than simulating
`FUN_0000_0C13`'s per-tick retrigger/pitch-bend-glide/arpeggio service loop. The outer "driver tick"
rate (how often the game calls `AH=3`) is still unconfirmed - see "what's still open" above - so
`simulateSong`/`simulateSfx` expose it as a tunable `outerTickHz` option (default 70) rather than a
hardcoded constant. The synthesis side (`opl2.js`) implements `lemmings/docs/
SOUND_FORMAT_ADLIB.md` §10's approximate ("proven correct by listening") model, not §11's
hardware-exact log-sin/exp core - a documented, not-yet-taken step up in fidelity.

## Update: `SBLAST.VOC` decoded - a plain index table over 80 standard Creative Voice Files

The "doesn't match the standard Creative Voice File header" observation above turned out to be
literal and complete, not a sign of a different/proprietary container: `SBLAST.VOC` is a 512-byte
(`0x200`) header table of up to 128 `u32le` offsets, followed immediately by that many completely
standard, unmodified Creative Voice Files ("VOC" - the public DOS Sound Blaster sample format) back
to back. Confirmed directly against the real file, not assumed from the extension:

- **80 real table entries** (the rest of the 128-slot table is zero-padded). Each entry is
  **relative to the start of the first embedded file**, not the start of `SBLAST.VOC` - entry `i`'s
  absolute offset is `entry[i] + 0x200` (entry 0 is always `0`, since the first embedded file sits
  immediately after the table). Verified by cross-referencing every entry against a raw scan for
  `"Creative Voice File"` magic occurrences in the file: all 80 line up exactly, zero mismatches.
- Every embedded file's own 26-byte VOC header checksum (`~version + 0x1234`, version `0x10A` =
  VOC 1.10) validates, and every entry's block chain accounts for every byte up to the next entry's
  start (or EOF for the last one) - zero slack, checked exhaustively across all 80 entries.
- All 80 entries use plain 8-bit unsigned PCM (VOC block type 1, codec 0). Entries 0-78 are each a
  single short sound-data block (a short SFX/voice snippet). **Entry 79 - the last, left unbounded by
  the table since nothing marks its end but EOF - is structurally different**: 4 sound-data blocks
  separated by 3 silence gaps (block type 3), ~1.85s total, clearly a longer, paced piece rather than
  a one-shot effect - a plausible fanfare/jingle candidate, though not confirmed against a specific
  game trigger this pass. Only block types 0 (terminator), 1 (sound data), and 3 (silence) appear
  anywhere in the file; no continuation/marker/text/repeat/extended/new-format blocks are used.
- This is almost certainly the digitized/"Sound Blaster path" counterpart to `ADLIB.BIN`'s
  register-synthesized SFX table: `L2.RKO`'s `PlayFX` (see "Update from `L2.RKO` tracing" above)
  calls through a *second*, distinct cached driver pointer specifically for a Sound Blaster/digitized
  path, with the same `AH=14` service-number convention - consistent with, but not directly traced
  to, this specific 80-entry index space (`SBLAST.BIN`, the actual driver that presumably indexes
  into this file, remains undecoded - see "what's still open" above).

Implemented in `tools/src/lib/voc.js` (index table + full VOC block-chain decoder, all real block
types tested against every one of the 80 real entries; the rest of the public block spec is
implemented for completeness but untested here since this file never exercises it) and wired into
the inspector's Music tab for direct playback alongside the AdLib songs/SFX - this path needs no
synthesis approximation at all, since it's exact digitized PCM.

## Update: `SBLAST.BIN` fully mapped - the Sound Blaster DSP trigger, not a synthesizer

Imported into Ghidra this session (image base 0000:0000, same flat-load convention as `ADLIB.BIN` -
every address below is a literal file byte offset). At 1568 bytes, this is by far the smallest driver
here, and the reason becomes clear once mapped: **it has no music/tracker capability of its own** -
`AH=2` (song select), `AH=3` (tick/service), and `AH=5-13` are all stub `RET`s in the real 16-entry
`AH` jump table (base `0x3C`, same "resident driver, `CALL word[BX*2+table]`" shape as `ADLIB.BIN`).
Only `AH=0` (hardware detect - a multi-base-port Sound Blaster autodetect + DSP reset/version-check
scan), `AH=1` (reset), `AH=4`/`AH=15` (stop, via DSP command `0xD0` "Pause DMA"), and `AH=14` (trigger)
do real work.

**`AH=14` (trigger) is the key finding, and it's a genuinely different design from `ADLIB.BIN`'s:**
rather than taking an index into an internal table, it takes a **far pointer** (segment in `CX`,
offset in `BX`, cached to `[0x5EA]`/`[0x5E8]`) to a caller-supplied buffer - and that buffer turns out
to be, byte-for-byte, **the start of one of `SBLAST.VOC`'s own embedded VOC files**:

```
SI = ES:[caller pointer]                       ; the VOC file's own 26-byte header start
SI += word_at(SI + 0x14)                        ; += the VOC header's own declared headerSize field
                                                 ;    (0x14 = the standard VOC header-size field
                                                 ;    offset) - advances straight to the first block
AX = word_at(SI + 1) - 2                        ; sound-data block's 3-byte length field (low 16
                                                 ;    bits) minus the 2 header bytes = pure PCM length
if DL == 0: DL = byte_at(SI + 4)                ; block's own freqDiv byte (caller can override via DL)
codec = byte_at(SI + 5)                          ; block's own codec byte
dspCmd = table[0x5DD][codec]                     ; 0->0x14 (8-bit PCM), 1->0x75, 2->0x77, 3->0x17,
                                                  ;    4/5/6/7->0 (unmapped) - real SB DSP output-mode
                                                  ;    command bytes, confirmed against the public DSP
                                                  ;    command set
SI += 6                                          ; now points at the raw PCM data itself
... (DMA 64KB-page-boundary clamp/split, via a small helper at 0x1C0) ...
writeDsp(0x40); writeDsp(DL)                     ; DSP "Set Time Constant" = the VOC freqDiv byte
                                                  ;    directly, no translation - confirms VOC's
                                                  ;    freqDiv field IS the literal DSP time-constant
writeDsp(dspCmd)                                 ; start 8-bit (single-cycle) DMA output
writeDsp(len-1 low byte); writeDsp(len-1 high byte)
```

This is a complete, register-exact confirmation of `tools/src/lib/voc.js`'s own decode logic -
independently arrived at from the file-format side, now cross-validated from the driver-code side:
the `headerSize`-relative block start, the `blockLen-2` PCM length, and the `freqDiv`/`codec` byte
positions all match exactly. It also settles a real design question: **`SBLAST.BIN` has no concept of
"SFX index 0-79" at all** - whatever resolves an index to a `SBLAST.VOC` file offset must live in the
game's own code (most likely `L2.RKO`'s `PlayFX`, which is already known to call through a second,
distinct cached pointer for exactly this Sound-Blaster/digitized path - see the `PlayFX` notes above),
not in this driver. `writeDsp()` itself (`0x03F7`) is the standard "poll write-status port bit 7 until
clear, then write" DSP primitive, confirmed at port `[0x610]` (a fixed base-port-relative word, i.e.
the classic SB command/data port, base+0xC).

Not implemented in JS - unnecessary, since `tools/src/lib/voc.js` already plays these samples exactly
via Web Audio without needing DMA/DSP emulation at all.

## Update: `BEEP.BIN` fully mapped and implemented - PC-speaker square-wave driver

Also imported fresh this session. Same driver lineage as `ADLIB.BIN`/`SBLAST.BIN` but a different
"template" (matches the byte-shared prefix CLAUDE.md's "Two driver families" note describes for
TANDY/BEEP): entry prologue sets `DS=ES=CS` directly with no ready-flag gate (PC speaker hardware is
always present, so no detection dance is needed), then dispatches through a 16-entry `AH` table at
`0x4A`. Architecture is a near-exact structural mirror of `ADLIB.BIN`'s tracker system, just driving
one square-wave voice via the PIT (`out 0x43,0xB6` then a 16-bit reload to `0x42`) and the speaker
gate (port `0x61` bits 0-1) instead of OPL2 registers:

- **Song table**: `0x87C`, stride 5 (1 tempo byte + 2x `u16le` anchor addresses - same two-level
  anchor-pointer indirection as `ADLIB.BIN`'s song table). **Only one real entry exists in the shipped
  file** - unlike `ADLIB.BIN`'s 18, this driver supports exactly one background tune.
- **Pitch table**: `0xB2`, 86 entries, `u16le` **direct PIT reload values** (no fnum/block split needed
  - confirmed monotonically decreasing, each octave almost exactly half the divisor 12 semitones
  below).
- **Tracker stream**: `<0x80` note-on, `>=0xE0` duration prefix (`(byte+0x21)&0xFF` - the *exact same
  formula* as `ADLIB.BIN`, strong evidence of shared authorship/codegen), `0x80-0x8F` a 16-entry
  special-command table (base `0x82`, **all 16 targets' operand-byte counts read directly from raw
  disassembly** - one slot, `0x87`, resolves into the middle of an unrelated "stop all sound" routine
  with a mismatched `POP AX`, almost certainly a dead/unused table entry rather than a real command,
  treated as a decode error rather than guessed at), `0xA0-0xDF` a 64-entry "set channel parameter"
  table (effective address `0x834`, derived as `0x774 + (byte+0x20)` from the raw instruction operand
  - a non-obvious offset, worth re-deriving from disassembly rather than trusting by inspection if this
  ever needs revisiting).
- **SFX table**: `0x4A1`, stride 15, up to 61 entries (`AL < 0x3D`, same bound as `ADLIB.BIN`'s SFX
  table) - only partially mapped (the reload-pitch word at record offset 13-14 is confirmed; the rest
  drives a per-tick glide/arpeggio state machine, structurally similar to `ADLIB.BIN`'s SFX envelope,
  not traced in full this pass).

Implemented in `tools/src/lib/beepDriver.js` (decoder) and `beepPlayer.js` (a plain 50%-duty
square-wave renderer - much simpler than `opl2.js`, no FM/envelope needed since real PC-speaker
hardware has none either), wired into the inspector's Music tab as a third playable source. SFX
playback is a documented simplification (a single fixed tone at the record's reload pitch, not the
full glide/arpeggio simulation) for the same reason `ADLIB.BIN`'s SFX playback is simplified - see
that section above.

## Update: `TANDY.BIN` fully mapped and implemented - Tandy/PCjr 3-voice PSG driver

Same driver lineage/template as `BEEP.BIN` (identical header/prologue, no hardware-detection gate) but
scaled up to the PSG's 4 real voices (3 square-wave "tone" channels + 1 noise channel) instead of one
PC-speaker voice. Confirmed via Ghidra this session:

- **Song table**: `0x1232`, stride 9 (1 tempo + 4x `u16le` anchor addresses), 18 real entries
  (`AL < 0x12`, same bound as `ADLIB.BIN`).
- **Channel state**: base `0xE5`, stride 20 bytes (`0xE5`/`0xF9`/`0x10D`/`0x121` for
  tone0/tone1/tone2/noise) - the *relative* field offsets were independently cross-checked across all
  4 channels' separate dispatch routines (not just assumed from the stride): `+0` streamPtr, `+2`/`+4`
  loop-anchor pool, `+6` per-channel transpose, `+7` nextDuration, `+8` tickCounter. Global state
  outside any channel struct: `0xDA`/`0xDB` tempo, `0xE1` global transpose.
- **Pitch table**: `0x1014`, direct SN76489 10-bit period values (`freq = 3579545/(32*period)`).
  Indices 33+ are a clean chromatic progression; indices 0-32 are a suspicious *exact* 12-value
  repeating cycle (not an octave-halving pattern) - not understood, reproduced faithfully as-is since
  real song data apparently never lands there.
- **Tracker stream** (tone channels, identical special-command set confirmed across all 3 dispatch
  routines): `<0x60` note-on, `0x60-0x7F` duration prefix (`(byte+0xA1)&0xFF` - same wraparound
  mechanism as `ADLIB.BIN`, different constant), `0x80-0x8C` a 13-entry command set (a plain
  `CMP`/`JNZ` chain, every operand-byte count read directly from disassembly). The noise channel
  shares the same duration encoding and a subset of the commands, but its "note-on" is just the low 3
  bits of the byte (the real SN76489 noise-control field: shift-rate + feedback-type) instead of a
  pitch-table lookup.
- **Register format** (SN76489-standard, port `0xC0`, confirmed against the driver's own
  "silence all channels" constants `0x9F`/`0xBF`/`0xDF`/`0xFF`): tone frequency is 2 bytes
  (`0x80|(ch<<5)|(period&0xF)` then `period>>4`), volume is 1 byte
  (`0x90|(ch<<5)|attenuation`), noise mode is 1 byte (`0xE0|bits`).

**Known simplification**: real volume is driven by a per-"instrument" envelope table (found at
`0x1208` while tracing the noise channel's post-processing routine at `0x849` - a variable-step-
duration attenuation sequence, structurally an ADSR-like envelope but table-driven) that wasn't fully
traced (would need the 3 tone-channel equivalents at `0x3C2`/`0x552`/`0x6E1` too). Implemented at fixed
maximum volume instead. `AH=14` (SFX trigger) was left undecoded, same reasoning as `ADLIB.BIN`'s/
`BEEP.BIN`'s simplified SFX handling but taken one step further (skipped entirely) given time spent on
the music path. Implemented in `tools/src/lib/tandyDriver.js` (decoder) and `tandyPlayer.js` (a
software SN76489 - 3 square waves + an LFSR-based noise generator), wired into the inspector's Music
tab as a fourth playable source.

## Update: `ROLAND.BIN` fully mapped - real MT-32 SysEx confirmed, tracker decoded, `.mid` export shipped

The tracker byte-stream dispatcher (`0x3BE`/`0x3C9`, DI-parameterized and shared across all 5
channels - unlike `TANDY.BIN`'s per-channel-duplicated code, this driver uses the same "shared routine,
channel struct pointer in DI" style as `ADLIB.BIN`) is now fully traced, closing out everything the
earlier pass left open:

- **Confirmed genuinely MT-32-specific, not generic Roland MIDI**: `AH=2` (song load) sends a real
  Roland SysEx message, read directly from the file at `0x1B7` -
  `F0 41 10 16 12 10 00 16 64 76 F7`. Byte-exact breakdown: `F0`=SysEx start, `41`=Roland manufacturer
  ID, `10`=device ID, `16`=**MT-32 model ID** (not Sound Canvas/GS), `12`=DT1 ("Data Set 1", the
  standard Roland "write data" command), `10 00 16`=the MT-32 system-area address for **Master
  Volume**, `64`=100 (the value), `76`=checksum (verified: `128 - (sum(address+data) % 128) % 128 =
  0x76`, matching exactly), `F7`=SysEx end. `FUN_0000_0145` (already identified) is confirmed as the
  "send one MIDI byte to the MPU-401 UART" primitive both here and throughout the tracker.
- **Tracker stream**: identical shape to `ADLIB.BIN`'s - `<0x80` note-on, `0x80-0x8D` a 14-entry
  special-command table (base `0x96`; `0x8E`/`0x8F` resolve to implausible addresses and are dead
  slots), `>=0xE0` duration prefix using the *exact same* `(byte+0x21)&0xFF` formula as `ADLIB.BIN`.
- **Note-on** (`0x3F6`): sends an explicit Note Off for the channel's previously-cached note
  (status `0x80+ch`, cached note, velocity `0x40`) before every Note On - the MIDI-protocol equivalent
  of `ADLIB.BIN`'s OPL2 key-on retrigger safety. The new note is `streamByte + globalTranspose(0x3E) +
  channelTranspose(+0xD)` - **except global transpose is skipped when the channel's MIDI channel is 9
  (percussion)**, a real, deliberate check in the driver (`CMP byte[DI+8],9; JZ ...`) confirming the
  author understood that transposing a GM drum-map note picks a different instrument, not a different
  pitch. Velocity comes from `+0xA` (default 127, settable via special command `0x88`).
- **All 14 special commands mapped**: `0x80` note-off only, `0x81` hold/tie, `0x82` loop (same
  anchor-pool scheme as `ADLIB.BIN`'s `0x82`), `0x83` stop-all, `0x84` per-channel transpose, `0x85`
  global transpose, `0x86` **reassign this driver-channel's MIDI channel** (confirmed exercised by real
  song data - one song assigns a channel outside the initial `{1,2,3,4,9}` set), `0x87` Program Change,
  `0x88` set velocity, `0x89` set channel volume (sent as CC7), `0x8A` Pitch Bend (`streamByte+0x40` as
  the MSB, LSB fixed at 0), `0x8B` stream-jump (same word-pointer-to-a-pointer scheme as `ADLIB.BIN`'s
  `0x88`), `0x8C` set tempo, `0x8D` reload value for the periodic MT-32 master-volume SysEx resend
  (doesn't affect the note/CC stream, not modeled).

**Shipped as a Standard MIDI File exporter, not a synth** - the pragmatic choice discussed with the
user: real MT-32 playback needs sample-based instrument synthesis (MT-32's built-in LA-synthesis
timbres, not simple register/waveform synthesis), a fundamentally different and much larger deliverable
than the software chips built for the other three drivers. Instead, `tools/src/lib/rolandDriver.js`
decodes a song to a flat, time-ordered MIDI event list (including the Master Volume SysEx as the first
event), and the new general-purpose `tools/src/lib/midiFile.js` (not Roland-specific - reusable for any
driver's decoded event stream) writes it out as a real, standard-conformant `.mid` file any MIDI
player/synth can open. Wired into the inspector's Music tab as a "Export .mid" download button.
Playback fidelity in a generic GM-only player will be approximate (GM program numbers don't match
MT-32's own patch set 1:1), but the note/timing/percussion data itself is register-exact.

## Update: the four `INTRO*.BIN` variants decoded - same drivers, relocated (sometimes) data

All four imported into Ghidra this session. Confirmed to be **the same compiled driver code as their
main counterparts**, not a separate implementation: byte-diffing each pair shows a long identical
prefix (through the jump table and well into `AH=2`), and `AH=2`'s own logic - channel-state zeroing,
the per-channel init helper, the song-table read sequence - is instruction-for-instruction identical to
the corresponding main driver, just repacked with **exactly one song** (`INTROAD.BIN`/`INTROTY.BIN`/
`INTRORL.BIN` all validate `AL < 1`; `INTROBP.BIN` follows `BEEP.BIN`'s own always-one-song shape) to
fit files roughly 5-8x smaller. `readSongTable`/`simulateSong` in each of the four driver modules now
accept `songTableBase`/`songCount` overrides for exactly this reason, and each module exports an
`INTRO` constant with the right values - `tools/test/introDrivers.test.js` exercises all four against
the real files.

**Table relocation is not uniform, and assuming otherwise produces silent (not wrong-pitch) notes** -
a real mistake caught during this pass, worth recording so it isn't repeated:

- `INTROAD.BIN`: its pitch tables (`0xB4`/`0x114`) and instrument-pointer table (`0x174`) are
  **byte-identical, at the exact same addresses**, to `ADLIB.BIN`'s - confirmed by direct byte-range
  comparison, not assumed. Only the song table moved (`0x100C`, still 13-byte stride).
- `INTROBP.BIN`: same story - its pitch table is byte-identical to `BEEP.BIN`'s, at the same address
  (`0xB2`). Only the song table moved (`0x660`).
- `INTROTY.BIN`: **its pitch table's contents are byte-identical to `TANDY.BIN`'s, but the address
  is genuinely different** (`0xDDF`, not `0x1014` - `0x1014` doesn't even fit inside this 4154-byte
  file). Assuming the address carried over the way it did for the other two produced note-on events
  with a period of `0` (i.e. silent, not mistuned) for every channel, since the lookup landed on
  unrelated non-table data. Found by searching the file for the `MOV AX,[BX+disp16]` opcode bytes
  directly and reading off the real operand, rather than continuing to assume. `tandyDriver.js`'s
  `simulateSong` now takes a `pitchTable` override for this reason. This pass also fixed a related,
  previously-latent bug: `simulateSong` was seeding `state.globalTranspose` from the *raw on-disk byte*
  at `[0xE1]` instead of the constant `0` `AH=2` always resets it to (the byte happened to be `0` in
  both files checked previously, masking the bug) - now hardcoded correctly, with a comment explaining
  why, since nothing in `TANDY.BIN`'s real 13-command set ever mutates it at runtime anyway.
- `INTRORL.BIN`: no relocation risk here - MIDI note numbers are literal stream bytes, no pitch-table
  indirection exists to get wrong. Its channel-state base (`0x166`) and the 5-channel MIDI assignment
  (`1,2,3,4,9`) were independently re-confirmed directly from its own `AH=2` disassembly, not assumed
  from `ROLAND.BIN`'s addresses.

All four now play (or, for the Roland variant, export to `.mid`) from the inspector's Music tab
alongside their main-song counterparts, using the exact same synths/exporter - no new rendering code
was needed, only the table-location overrides above.

## Reference

- Imported into Ghidra this session: `MUSIC/ADLIB.BIN` (`x86:LE:16:Real Mode`, no auto-analysis - every
  address here was found by disassembling outward from the offset-0 entry point and following the jump
  table at `0x64`).
- Addresses of note in `ADLIB.BIN`: entry point `0x0000`, jump-table dispatch `0x0023`, cleanup `0x002D`,
  port variable `0x0035`, mailbox `0x0037-0x003D`, jump table `0x0064`, hardware-detect `0x055D`, OPL2
  register-write primitive `0x05D8`, PIT-timed delay `0x05F2`, tempo-divider `0x07E4`, hardware-flush
  `0x0C0D`/`0x0C13`, tracker-stream dispatcher `0x099C`, song-load `0x0710`, tick/service `0x0798`,
  stop-all `0x0A16`/`0x0A11`, song table `0x134C` (13-byte stride), per-channel setup `0x0782`,
  `>=0x80` special-command table `0x009C` (12 real entries, `0x09BD`-`0x0876`, see the mapping above),
  instrument-load/instrument-record layout `0x08C0`, instrument pointer-table indirection `0x0174`,
  SFX trigger (channel A) `0x0A7C`, SFX trigger (channel B, confirmed uncalled from anywhere in this file)
  `0x0B46`, SFX stop `0x0C28`, SFX channel A/B per-tick service `0x0C13`/`0x0CC9`, SFX record pointer table
  `0x0DAF`.
- Prior art / methodology reference #1: a sibling Psygnosis-era game's sound driver, fully
  reverse-engineered in a separate project at `~/Downloads/Pushover/pushover-rescue/docs/formats/audio.md`
  (that project's own Ghidra instance, project name "Pushover", has `OVER_AD.BIN`/`OVER_RLD.BIN`/
  `OVER_PC.BIN` open with the driver-management game-side functions already named and documented in
  `function-renames.md`). Same architecture family, not the same binary.
- Prior art / methodology reference #2, **the more directly predictive one**: `lemmings/docs/` (user-
  provided), an independent, extremely thorough RE + from-scratch JS-reimplementation project covering
  Lemmings 1's Tandy/AdLib/PC-speaker drivers (`SOUND_FORMAT.md`, `SOUND_FORMAT_ADLIB.md`,
  `SOUND_FORMAT_PCSPEAKER.md`) plus a music-asset naming convention doc. The AdLib tracker byte-stream
  hypothesis it suggested (note-on/special-command/duration-prefix ranges) was tested directly against
  `ADLIB.BIN` in this session and confirmed - see "The tracker byte-stream dispatcher" above. Also the
  source of the reusable OPL2 chip-documentation section noted just above, and full of engineering gotchas
  worth re-checking against this driver as more of it gets mapped (operand-length bugs desyncing a stream,
  zero-reload 8-bit-wraparound counters, a "just triggered" flag that turned out to be permanent rather
  than transient for one specific channel, KSL bytes needing a lookup pass before use).

## Update (2026-12-11): the game-side driver contract, confirmed from `L2.RKO`

Established from `asm/L2.asm` and checked by running the original routines and drivers in the
emulator (the port now plays sound this way: `tools/src/game/platform/audio*.js`).

- **Tick:** the timer ISR calls `SoundDriverTick` (L2 0x47BC) about 70 times a second with AH=3.
- **Tunes:** `PlayTune` (0x47D4): AH=2, AL=tune, only when Music=1 in `L2.INI`. Tribe tunes come
  from PROCESS 0x171 and start when the first hatch opens (Classic 3, Beach 0, Cavelems 1,
  Circus 2, Egyptian 4 ... Sports 11). 0Dh = title, 0Ch = ending, 0Eh-11h = fanfares
  (`FanFare` 0xC76: index 0/1/2/3 -> tune 0Eh/11h/10h/0Fh).
- **Effects:** `PlayFX` (0x47E3) maps the FX number through a 58-entry table at 0x4877. AdLib:
  AH=0Eh, AL=id; the panel click becomes 31h + selected icon. Sound Blaster: sample = id; tune
  entries become samples 32h-35h; icon clicks use sample 31h with a per-icon pitch (table at
  0x486B). Examples: hatch FX 8 -> 0Ah, explosion FX 9 -> 0Bh, "oh no" FX 21h -> 2Dh.
- **`SBLAST.BIN` AH=0Eh** plays only the first block of the sample's VOC file; DL overrides the
  pitch, DH is the play count, a new sample cuts the current one off.
- **Intro:** `IntroPlayFX` sends id-36h to `INTROAD.BIN`.

Corrections to earlier sections:
- **AH=6 is a music fade-out** (about 1.8 s), not "enable"; `EnableSoundDrivers` is misnamed.
- **`SBLAST.VOC` entry 79 is not the fanfare:** only its 36-byte first block would ever play, and
  `IntroPlayFX` skips it. The Sound Blaster fanfares are samples 32h-35h.
- The inspector's `adlibDriver.simulateSong` diverges from the real driver for songs 0, 13 and 14
  (`simulateSfx` matches exactly), and `opl2.js` treats the sustain level as linear amplitude
  instead of 3 dB steps. The port uses a new OPL2 core (`platform/audioOpl2.js`, after
  Nuked-OPL3) driven by the original `ADLIB.BIN` code. The inspector's Music tab plays AdLib
  tunes and effects (and `INTROAD.BIN`'s tune and 25 effects) through the same path
  (`platform/audioOffline.js`), and Sound Blaster samples as `SBLAST.BIN` plays them (first
  block only; the whole VOC file is an option).
