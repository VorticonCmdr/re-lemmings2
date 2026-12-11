/**
 * Decodes the DATA `MUSIC/BEEP.BIN` reads at runtime - the PC-speaker sound
 * driver, a much smaller sibling of `MUSIC/ADLIB.BIN` (see `adlibDriver.js`)
 * sharing the same driver lineage (same tracker-stream shape: note bytes
 * `<0x80`, special commands, a `>=0xE0` duration prefix with the identical
 * `(byte+0x21)&0xFF` formula) but driving a single square-wave voice via the
 * PIT (port `0x43`/`0x42`) and speaker gate (port `0x61`) instead of OPL2
 * registers. Like `ADLIB.BIN`, `BEEP.BIN` loads and runs flat at image base
 * 0000:0000, so every address below is a literal file byte offset - reverse
 * engineered this session by importing `BEEP.BIN` into Ghidra fresh (no
 * prior write-up existed for this file).
 *
 * Layout, confirmed via Ghidra:
 * - **Song table**: base `0x87C`, stride 5 bytes (1 tempo byte + 2x `u16le`
 *   anchor addresses, one per "channel" - though this driver only really
 *   drives one PC-speaker voice; the second anchor's real purpose wasn't
 *   pinned down beyond "gets serviced the same way"). Same two-level
 *   pointer indirection as `ADLIB.BIN`'s song table (`word_at(anchor)` is
 *   the real stream start) - confirmed by walking the anchor chain and
 *   finding it decodes to plausible tracker bytes at the far end.
 *   **Only one real entry exists in the shipped file** - this driver
 *   supports exactly one background tune, not a per-level table like
 *   `ADLIB.BIN`'s 18. Consistent with PC-speaker music in games of this era
 *   often being a single minimal fallback tune rather than a full score.
 * - **Pitch table**: `0xB2`, 86 entries, `u16le` **direct PIT reload
 *   values** (frequency = `1193182 / value`) - no fnum/block split needed,
 *   unlike OPL2; confirmed monotonically decreasing (higher notes = smaller
 *   divisor) with each octave's divisor being almost exactly half the one
 *   12 semitones below.
 * - **SFX table**: `0x4A1`, stride 15 bytes, up to 61 entries (`AL < 0x3D`
 *   validated in `AH=14`, same bound as `ADLIB.BIN`'s SFX table). Only
 *   partially mapped - byte offset 13-14 is a `u16le` "reload pitch" value;
 *   the rest of the record drives a per-tick glide/arpeggio state machine
 *   (mirroring `ADLIB.BIN`'s SFX envelope) that wasn't traced in full. SFX
 *   playback here is a documented simplification - see `simulateSfx`.
 * - **Special-command table**: 16 real entries for stream bytes `0x80-0x8F`
 *   (jump table at `0x82`, index = `(byte*2)&0xFF` - note the 8-bit
 *   wraparound, same "don't extend into a 16-bit index" gotcha `ADLIB.BIN`'s
 *   docs flag). All 16 targets' operand-byte counts were read directly from
 *   raw disassembly, not inferred - one slot (`0x87`) resolves to `POP AX`
 *   inside an unrelated "stop all sound" routine (mismatched stack if ever
 *   actually executed), almost certainly a dead/unused table entry rather
 *   than a real command; treated as a decode error here rather than guessed
 *   at, the same "some jump-table slots are unreachable and shouldn't be
 *   trusted" pattern this project has hit repeatedly (`.RKO` code, `.GAL`
 *   bytecode). Commands `0xA0-0xDF` are a separate "set channel parameter"
 *   family: the byte itself is both opcode and table index into a 64-entry
 *   lookup at effective address `0x834` (derived as `0x774 + (byte+0x20)`
 *   from the raw instruction operands - not a round number, worth double
 *   checking against the disassembly if this ever needs re-deriving).
 */

const SONG_TABLE_BASE = 0x87c
const SONG_TABLE_STRIDE = 5
const CHANNELS_PER_SONG = 2

const PITCH_TABLE = 0xb2
const PITCH_TABLE_SIZE = 86

const SFX_TABLE = 0x4a1
const SFX_STRIDE = 15
const SFX_COUNT = 61 // AH=14 validates AL < 0x3D

const PARAM_TABLE = 0x834 // 64 entries, index = streamByte - 0xA0

const PIT_CLOCK_HZ = 1193182

function readWord(bytes, addr) {
  return bytes[addr] | (bytes[addr + 1] << 8)
}

/**
 * @returns {{index:number, tempo:number, channels:{anchorAddr:number}[]}[]} every real song-table entry (this file has exactly one).
 * `songTableBase` overrides the default for the `INTROBP.BIN` variant - same driver, same code, just a
 * relocated song table repacked to fit the smaller intro-sequence file (also 1 entry, auto-detected the
 * same way). See docs/lemmings_2_audio_driver_notes.md.
 */
export function readSongTable(bytes, { songTableBase = SONG_TABLE_BASE } = {}) {
  const songs = []
  for (let i = 0; ; i++) {
    const base = songTableBase + i * SONG_TABLE_STRIDE
    if (base + SONG_TABLE_STRIDE > bytes.length) break
    const tempo = bytes[base]
    const channels = []
    let valid = true
    for (let c = 0; c < CHANNELS_PER_SONG; c++) {
      const anchorAddr = readWord(bytes, base + 1 + c * 2)
      if (anchorAddr <= 0 || anchorAddr >= bytes.length) {
        valid = false
        break
      }
      channels.push({ anchorAddr })
    }
    if (!valid) break
    songs.push({ index: i, tempo, channels })
  }
  return songs
}

export function resolveSfx(bytes, index) {
  if (index < 0 || index >= SFX_COUNT) throw new RangeError(`SFX index out of range: ${index}`)
  const base = SFX_TABLE + index * SFX_STRIDE
  const raw = bytes.slice(base, base + SFX_STRIDE)
  return {
    index,
    address: base,
    raw,
    reloadPitch: raw[13] | (raw[14] << 8), // the one field this pass fully confirmed (mirrored into live state at trigger time)
  }
}

/**
 * Runs one channel's tracker stream forward until it commits a note-on/rest
 * (normal per-tick stop) or hits a stop/dead-slot condition. Mirrors
 * `FUN_0000_036e`'s dispatch instruction for instruction. `emit(freq, gate)`
 * is called with `freq=null` for silence (or a "rest" command) and a
 * PIT-derived frequency in Hz for a note-on.
 */
function processStream(bytes, ch, state, emit) {
  let pos = ch.streamPtr
  let guard = 0
  while (true) {
    if (++guard > 10000) return { pos, stop: true }
    const b = bytes[pos]
    pos++
    if (b >= 0xe0) {
      ch.nextDuration = (b + 0x21) & 0xff
      continue
    }
    if (b < 0x80) {
      const noteIndex = (b + state.globalTranspose + ch.transpose + ch.pitchOffset) & 0xff
      const divisor = readWord(bytes, PITCH_TABLE + (noteIndex % PITCH_TABLE_SIZE) * 2)
      emit(divisor > 0 ? PIT_CLOCK_HZ / divisor : null)
      break
    }
    if (b <= 0x8f) {
      switch (b) {
        case 0x80: // reset current pitch offset to 0, commit (a "rest"/hold-at-base event)
          ch.pitchOffset = 0
          emit(null)
          break
        case 0x81: // clear channel flags, keep reading
          ch.flags = 0
          continue
        case 0x82: { // set two vibrato/arpeggio-ish parameters (word + byte), keep reading
          pos += 2
          ch.flags |= 0x8
          pos += 1
          continue
        }
        case 0x83: // falls through into 0x84's handler in the real code - both flags end up set
          ch.flags |= 0x80
        // eslint-disable-next-line no-fallthrough
        case 0x84:
          ch.flags |= 0x40
          continue
        case 0x85: { // loop: advance through the anchor pool, same 2-level indirection as ADLIB's 0x82
          let addr = ch.loopB + 2
          if (readWord(bytes, addr) === 0) addr = ch.loopA
          ch.loopB = addr
          pos = readWord(bytes, addr)
          continue
        }
        case 0x86: // set a 3-byte vibrato-ish parameter block, keep reading
          pos += 3
          ch.flags |= 0x10
          continue
        case 0x87:
          return { pos, stop: true } // dead table slot - see file header
        case 0x88: // per-channel transpose
          ch.transpose = bytes[pos]
          pos++
          continue
        case 0x89: // set flag bit only
          ch.flags |= 0x2
          continue
        case 0x8a: // set instrument-ish byte; channel-2-specific side effect not modeled
          ch.instrument = bytes[pos]
          pos++
          continue
        case 0x8b: // commit immediately - equivalent to a hold/tie
          emit(null, true)
          break
        case 0x8c: // set GLOBAL transpose
          state.globalTranspose = bytes[pos]
          pos++
          continue
        case 0x8d: { // stream-jump: next 2 bytes are a pointer to a pointer (same shape as ADLIB's 0x88)
          const wordAddr = readWord(bytes, pos)
          pos += 2
          const val1 = readWord(bytes, wordAddr)
          ch.loopA = val1
          ch.loopB = val1
          pos = readWord(bytes, val1)
          continue
        }
        case 0x8e: // set tempo (both cached copies)
          state.tempo = bytes[pos]
          pos++
          continue
        case 0x8f: // fixed param reset (no operand byte)
          continue
        default:
          return { pos, stop: true }
      }
      break
    }
    if (b >= 0xa0 && b <= 0xdf) {
      ch.instrument = bytes[PARAM_TABLE + (b - 0xa0)]
      continue
    }
    return { pos, stop: true } // shouldn't occur with real data
  }
  ch.tickCounter = ch.nextDuration
  ch.streamPtr = pos
  return { pos, stop: false }
}

/**
 * Simulates the (single) song forward, producing a time-ordered list of
 * `{time, freq}` events (`freq: null` means silence/gate-off) ready to drive
 * a square-wave oscillator. Same documented outer-tick-rate assumption as
 * `adlibDriver.js`'s `simulateSong` - the real game-side call frequency into
 * `AH=3` wasn't resolved this session either.
 */
export function simulateSong(bytes, songIndex = 0, { outerTickHz = 70, maxOuterTicks = 20000, maxSeconds = null, untilLoop = false, songTableBase } = {}) {
  const songs = readSongTable(bytes, { songTableBase })
  const song = songs[songIndex]
  if (!song) throw new RangeError(`invalid song index ${songIndex}`)

  const channels = song.channels.map((c) => ({
    loopA: c.anchorAddr,
    loopB: c.anchorAddr,
    streamPtr: readWord(bytes, c.anchorAddr),
    tickCounter: 1,
    nextDuration: 0,
    transpose: 0,
    pitchOffset: 0,
    flags: 0,
    instrument: 0,
    stopped: false,
  }))
  // channels whose pattern list has several entries (one-pattern channels repeat it all along)
  const multi = song.channels.map((c) => readWord(bytes, c.anchorAddr + 2) !== 0)
  let loops = false
  const state = { globalTranspose: 0, tempo: song.tempo }
  const events = []
  let tempoAcc = 0
  const outerDt = 1 / outerTickHz
  const limit = maxSeconds ? Math.min(maxOuterTicks, Math.ceil(maxSeconds * outerTickHz)) : maxOuterTicks

  let tick = 0
  for (; tick < limit; tick++) {
    if (state.tempo === 0) break
    const prevAcc = tempoAcc
    tempoAcc = (tempoAcc + state.tempo) & 0xff
    const overflow = prevAcc + state.tempo >= 256
    if (overflow) {
      const time = tick * outerDt
      const before = channels.map((c) => c.loopB)
      for (const ch of channels) {
        if (ch.stopped) continue
        ch.tickCounter--
        if (ch.tickCounter !== 0) continue
        const emit = (freq) => events.push({ time, freq })
        const result = processStream(bytes, ch, state, emit)
        if (result.stop) ch.stopped = true
      }
      // the tune is over where two or more pattern lists jump back together (82h wrap or 88h)
      if (untilLoop && channels.filter((c, k) => multi[k] && c.loopB < before[k]).length >= 2) {
        loops = true
        while (events.length && events.at(-1).time >= time) events.pop()
        break
      }
    }
    if (channels.every((c) => c.stopped)) {
      tick++
      break
    }
  }
  return { tempo: song.tempo, events, durationSeconds: tick * outerDt, loops }
}

/**
 * One-shot SFX trigger: a simplified single square-wave tone at the record's
 * reload pitch. This is a documented approximation - `FUN_0000_021C`'s real
 * per-tick SFX glide/arpeggio state machine (mirroring `ADLIB.BIN`'s SFX
 * envelope) was not fully traced this session (see file header).
 */
export function simulateSfx(bytes, index, { durationSeconds = 0.3 } = {}) {
  const sfx = resolveSfx(bytes, index)
  const freq = sfx.reloadPitch > 0 ? PIT_CLOCK_HZ / sfx.reloadPitch : null
  return { sfx, events: [{ time: 0, freq }], durationSeconds }
}

export const constants = {
  SONG_TABLE_BASE,
  SONG_TABLE_STRIDE,
  CHANNELS_PER_SONG,
  PITCH_TABLE,
  PITCH_TABLE_SIZE,
  SFX_TABLE,
  SFX_STRIDE,
  SFX_COUNT,
  PARAM_TABLE,
  PIT_CLOCK_HZ,
}

/** `MUSIC/INTROBP.BIN`'s song table location - same driver/code, see `readSongTable`'s doc comment. */
export const INTRO = { songTableBase: 0x660 }
