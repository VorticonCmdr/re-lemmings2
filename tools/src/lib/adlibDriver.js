/**
 * Decodes the DATA `MUSIC/ADLIB.BIN` reads at runtime - not its x86 driver
 * code. `ADLIB.BIN` is a resident real-mode driver, not a song file (see
 * docs/lemmings_2_audio_driver_notes.md); it loads and runs flat at image
 * base 0000:0000, so every address below is a literal byte offset into the
 * file itself - confirmed this session by importing `ADLIB.BIN` into Ghidra
 * and reading these structures directly out of its disassembly, not by
 * inference from the docs' prose.
 *
 * Layout confirmed live via Ghidra (`FUN_0000_0710` song-load, `FUN_0000_0782`
 * per-channel setup, `FUN_0000_099C` tracker dispatcher, `FUN_0000_08C0`
 * instrument load, `FUN_0000_0A7C` SFX trigger):
 *
 * - Song table: 18 entries (AL validated `< 0x12`) x 13 bytes at `0x134C`:
 *   1 tempo byte, then 6x u16le "anchor addresses" (one per music channel).
 *   Each anchor address is itself a POINTER - `word_at(anchor)` is the real
 *   tracker-stream start offset. Special command `0x82` (loop) advances
 *   through a small array of alternate anchors starting 2 bytes past the
 *   channel's current anchor, using a `0` sentinel word to wrap back to the
 *   channel's original (song-table) anchor - this is what the driver calls
 *   `[DI+2]`/`[DI]` and why the loop points live in a shared pool rather
 *   than inline in the stream.
 * - Pitch tables: two 96-byte (8 octaves x 12 semitones) tables sit back to
 *   back, byte-indexed directly by `noteIndex` (no bounds check in the
 *   original - out-of-range indices read into whatever real driver data
 *   follows, faithfully reproduced here by indexing the same flat byte
 *   array): `FNUM_LOW_TABLE` at `0xB4` (F-Number low byte) and
 *   `FNUM_HIGH_BLOCK_TABLE` at `0x114` (Block[2:0]|F-Number-high[1:0]
 *   packed, register-ready).
 * - Instrument table: a word-pointer array at `0x174`, indexed by
 *   instrument index, each pointing to an 11-byte record (contiguous,
 *   stride 11, first record at `0x20E` - confirmed by the pointer table's
 *   own contents, not just the access pattern).
 * - SFX table: a word-pointer array at `0xDAF`, 61 entries (AL validated
 *   `< 0x3D`), each pointing to a 21-byte record (contiguous, stride 21,
 *   first record at `0xE29`).
 *
 * **Correction to `docs/lemmings_2_audio_driver_notes.md`'s instrument-patch
 * table**: that doc has the `[0x45]`/`[0x46]` operator-context bytes
 * swapped for which record offset is volume-scaled. Raw disassembly of
 * `FUN_0000_08C0` (traced live this session, not re-derived from the doc)
 * shows record byte `+0x3` (paired with `[0x45]`) is the one scaled by
 * master volume, and record byte `+0x8` (paired with `[0x46]`) is a direct
 * copy. Combined with the tempo-divider's `[0x45]`=higher-operator-offset
 * finding, `[0x45]` is the carrier and `[0x8]` is the un-scaled modulator -
 * which also matches real 2-operator FM convention (only the carrier's
 * level should track note/channel volume). This file follows the
 * disassembly; field names below are `carrier`/`modulator`, not `op1`/`op2`.
 *
 * Simplifications from the fully-mapped driver behavior (documented, not
 * hidden): master volume ([0x43]) is fixed at its song-load default (0x3F,
 * i.e. the scaling formula's identity case - no `AH=8` equivalent is
 * exposed), and SFX playback fires the trigger's register writes once
 * rather than simulating `FUN_0000_0C13`'s per-tick retrigger/arpeggio/
 * pitch-bend-glide loop (see "SFX subsystem" in the docs for what that
 * skips).
 */

const SONG_TABLE_BASE = 0x134c
const SONG_TABLE_STRIDE = 13
const SONG_COUNT = 18 // AH=2 validates AL < 0x12
const CHANNELS_PER_SONG = 6

const FNUM_LOW_TABLE = 0xb4
const FNUM_HIGH_BLOCK_TABLE = 0x114
const NOTE_TABLE_SIZE = 96 // 8 octaves x 12 semitones

const INSTRUMENT_PTR_TABLE = 0x174
const INSTRUMENT_RECORD_SIZE = 11

const SFX_PTR_TABLE = 0xdaf
const SFX_COUNT = 61 // AH=14 validates AL < 0x3D
const SFX_RECORD_SIZE = 21

/** Standard OPL2 channel -> {modulator, carrier} operator-offset map (channels 0-5, the 6 music voices). */
export const CHANNEL_OPS = [
  { modulator: 0x00, carrier: 0x03 },
  { modulator: 0x01, carrier: 0x04 },
  { modulator: 0x02, carrier: 0x05 },
  { modulator: 0x08, carrier: 0x0b },
  { modulator: 0x09, carrier: 0x0c },
  { modulator: 0x0a, carrier: 0x0d },
]

/** SFX channel A is hardcoded to OPL2 channel 8 (operators 0x12/0x15) - see `FUN_0000_0A7C`. */
export const SFX_CHANNEL_INDEX = 8
export const SFX_CHANNEL_OPS = { modulator: 0x12, carrier: 0x15 }

function readWord(bytes, addr) {
  return bytes[addr] | (bytes[addr + 1] << 8)
}

function toSigned16(word) {
  return word >= 0x8000 ? word - 0x10000 : word
}

/**
 * @returns {{index:number, tempo:number, channels:{anchorAddr:number}[]}[]} all song-table entries.
 * `songTableBase`/`songCount` override the defaults for the `INTROAD.BIN` variant - same driver, same
 * code (confirmed byte-identical pitch/instrument tables), just a relocated, 1-entry song table
 * repacked to fit the much smaller intro-sequence file. See docs/lemmings_2_audio_driver_notes.md.
 */
export function readSongTable(bytes, { songTableBase = SONG_TABLE_BASE, songCount = SONG_COUNT } = {}) {
  const songs = []
  for (let i = 0; i < songCount; i++) {
    const base = songTableBase + i * SONG_TABLE_STRIDE
    const tempo = bytes[base]
    const channels = []
    for (let c = 0; c < CHANNELS_PER_SONG; c++) {
      channels.push({ anchorAddr: readWord(bytes, base + 1 + c * 2) })
    }
    songs.push({ index: i, tempo, channels })
  }
  return songs
}

/** Resolves instrument `index` to its 11-byte record, split into modulator/carrier/feedback fields. */
export function resolveInstrument(bytes, index) {
  const address = readWord(bytes, INSTRUMENT_PTR_TABLE + index * 2)
  const raw = bytes.slice(address, address + INSTRUMENT_RECORD_SIZE)
  return {
    index,
    address,
    raw,
    carrier: {
      attackDecay: raw[0],
      sustainRelease: raw[1],
      amVibEgtKsrMult: raw[2],
      kslTotalLevel: raw[3], // volume-scaled at note time (see writeInstrumentRegisters)
      waveform: raw[4],
    },
    modulator: {
      attackDecay: raw[5],
      sustainRelease: raw[6],
      amVibEgtKsrMult: raw[7],
      kslTotalLevel: raw[8], // direct copy, never scaled
      waveform: raw[9],
    },
    feedbackAlgorithm: raw[10],
  }
}

/** Resolves SFX `index` to its 21-byte record (10-byte header + 11 bytes of direct OPL2 register data). */
export function resolveSfx(bytes, index) {
  if (index < 0 || index >= SFX_COUNT) throw new RangeError(`SFX index out of range: ${index}`)
  const address = readWord(bytes, SFX_PTR_TABLE + index * 2)
  const raw = bytes.slice(address, address + SFX_RECORD_SIZE)
  return {
    index,
    address,
    raw,
    durationCountdown: raw[0],
    noteStepRateReload: raw[1],
    basePitch: raw[2] | (raw[3] << 8),
    pitchBendDelta: toSigned16(raw[4] | (raw[5] << 8)),
    pitchBendDirection: raw[6],
    repeatCount: raw[7],
    autoReleaseGate: raw[8],
    arpeggioReload: raw[9],
    registerData: raw.slice(10, 21),
  }
}

/** Volume-scales `level` (6-bit) by `masterAtten` (default 0x3F, the song-load default = identity). */
function scaleLevel(level, masterAtten = 0x3f) {
  let v = (level & 0x3f) + (masterAtten ^ 0x3f)
  if (v >= 0x40) v = 0x3f
  return v
}

/** Emits the 11 register writes `0x86` (instrument select) issues, register-exact per `FUN_0000_08C0`. */
function writeInstrumentRegisters(bytes, instrIndex, chIndex, emit) {
  const ptr = readWord(bytes, INSTRUMENT_PTR_TABLE + instrIndex * 2)
  const ops = CHANNEL_OPS[chIndex]
  emit(0x60 + ops.carrier, bytes[ptr + 0])
  emit(0x80 + ops.carrier, bytes[ptr + 1])
  emit(0x20 + ops.carrier, bytes[ptr + 2])
  const ksl = bytes[ptr + 3] & 0xc0
  emit(0x40 + ops.carrier, ksl | scaleLevel(bytes[ptr + 3]))
  emit(0xe0 + ops.carrier, bytes[ptr + 4])
  emit(0x60 + ops.modulator, bytes[ptr + 5])
  emit(0x80 + ops.modulator, bytes[ptr + 6])
  emit(0x20 + ops.modulator, bytes[ptr + 7])
  emit(0x40 + ops.modulator, bytes[ptr + 8])
  emit(0xe0 + ops.modulator, bytes[ptr + 9])
  emit(0xc0 + chIndex, bytes[ptr + 10])
}

/**
 * Runs one channel's tracker stream forward from its current position until
 * it commits a note-on/hold/resend (normal per-tick stop) or a mid-stream
 * stop-all. Mutates `ch` in place. Mirrors `FUN_0000_099C` instruction for
 * instruction, including special commands `0x80`-`0x8B` (`0x8C`-`0xDF` are
 * unmapped/unreachable in the real 12-entry table and treated as a safety
 * stop, matching the driver reading into non-code data there).
 */
function processStream(bytes, ch, chIndex, state, emit) {
  let pos = ch.streamPtr
  let guard = 0
  while (true) {
    if (++guard > 10000) return { pos, stop: true } // malformed/self-looping stream safety net
    const b = bytes[pos]
    pos++
    if (b >= 0xe0) {
      ch.nextDuration = (b + 0x21) & 0xff
      continue
    }
    if (b < 0x80) {
      const noteIndex = (b + state.globalTranspose + ch.transpose) & 0xff
      emit(0xb0 + chIndex, ch.lastB0Byte)
      const fnumLow = (bytes[FNUM_LOW_TABLE + noteIndex] + ch.pitchBend + 3) & 0xff
      emit(0xa0 + chIndex, fnumLow)
      const fnumHighBlock = bytes[FNUM_HIGH_BLOCK_TABLE + noteIndex]
      ch.lastB0Byte = fnumHighBlock
      emit(0xb0 + chIndex, fnumHighBlock | 0x20)
      break
    }
    switch (b) {
      case 0x80:
        emit(0xb0 + chIndex, ch.lastB0Byte)
        break
      case 0x81:
        break
      case 0x82: {
        let addr = ch.loopB + 2
        if (readWord(bytes, addr) === 0) addr = ch.loopA
        ch.loopB = addr
        pos = readWord(bytes, addr)
        continue
      }
      case 0x83:
        return { pos, stop: true }
      case 0x84:
        ch.transpose = bytes[pos]
        pos++
        continue
      case 0x85:
        state.globalTranspose = bytes[pos]
        pos++
        continue
      case 0x86: {
        const idx = bytes[pos]
        pos++
        ch.instrument = idx
        writeInstrumentRegisters(bytes, idx, chIndex, emit)
        continue
      }
      case 0x87: {
        const v = bytes[pos]
        pos++
        let level = (v & 0x3f) - (0x3f ^ 0x3f)
        if (level < 0) level = 0
        level ^= 0x3f
        const ptr = readWord(bytes, INSTRUMENT_PTR_TABLE + ch.instrument * 2)
        emit(0x40 + CHANNEL_OPS[chIndex].carrier, (bytes[ptr + 3] & 0xc0) | level)
        continue
      }
      case 0x88: {
        const wordAddr = readWord(bytes, pos)
        pos += 2
        const val1 = readWord(bytes, wordAddr)
        ch.loopA = val1
        ch.loopB = val1
        pos = readWord(bytes, val1)
        continue
      }
      case 0x89:
        state.tempo = bytes[pos]
        pos++
        continue
      case 0x8a:
        ch.pitchBend = bytes[pos]
        pos++
        continue
      case 0x8b:
        pos++ // sets [0x41]/[0x42] "enable" fields - no audible effect modeled
        continue
      default:
        return { pos, stop: true } // 0x8C-0xDF: not real opcodes, driver would read garbage data
    }
    break
  }
  ch.tickCounter = ch.nextDuration
  ch.streamPtr = pos
  return { pos, stop: false }
}

/**
 * Simulates song `songIndex` forward, producing a flat, time-ordered list of
 * OPL2 register writes ready to feed to an `OPL2` instance. Reproduces the
 * driver's 3-level tick hierarchy: an assumed outer "driver tick" rate (the
 * real game-side call frequency into `AH=3` was not resolved this session -
 * see docs/lemmings_2_audio_driver_notes.md's "what's still open" - so this
 * is a documented assumption, tunable via `outerTickHz`), an 8-bit
 * tempo-accumulator that only services channels on overflow (so the
 * *effective* per-channel tick rate is `outerTickHz * tempo/256`), and each
 * channel's own note-duration countdown.
 *
 * `songTableBase`/`songCount` override for the `INTROAD.BIN` variant - see `readSongTable`.
 *
 * @returns {{tempo:number, events:{time:number,reg:number,val:number}[], durationSeconds:number}}
 */
export function simulateSong(bytes, songIndex, { outerTickHz = 70, maxOuterTicks = 20000, maxSeconds = null, songTableBase, songCount } = {}) {
  const songs = readSongTable(bytes, { songTableBase, songCount })
  const song = songs[songIndex]
  if (!song) throw new RangeError(`invalid song index ${songIndex}`)

  const channels = song.channels.map((c) => ({
    loopA: c.anchorAddr,
    loopB: c.anchorAddr,
    streamPtr: readWord(bytes, c.anchorAddr),
    tickCounter: 1,
    nextDuration: 0,
    instrument: 0,
    pitchBend: 0,
    transpose: 0,
    lastB0Byte: 0,
    stopped: false,
  }))
  const state = { globalTranspose: 0, tempo: song.tempo }
  const events = []
  let tempoAcc = 0
  const outerDt = 1 / outerTickHz
  const limit = maxSeconds ? Math.min(maxOuterTicks, Math.ceil(maxSeconds * outerTickHz)) : maxOuterTicks

  let tick = 0
  for (; tick < limit; tick++) {
    if (state.tempo === 0) break // accumulator would never overflow again
    const prevAcc = tempoAcc
    tempoAcc = (tempoAcc + state.tempo) & 0xff
    const overflow = prevAcc + state.tempo >= 256
    if (overflow) {
      const time = tick * outerDt
      for (let ci = 0; ci < channels.length; ci++) {
        const ch = channels[ci]
        if (ch.stopped) continue
        ch.tickCounter--
        if (ch.tickCounter !== 0) continue
        const emit = (reg, val) => events.push({ time, reg, val })
        const result = processStream(bytes, ch, ci, state, emit)
        if (result.stop) ch.stopped = true
      }
    }
    if (channels.every((c) => c.stopped)) {
      tick++
      break
    }
  }
  return { tempo: song.tempo, events, durationSeconds: tick * outerDt }
}

/**
 * One-shot SFX trigger: the register writes `AH=14` issues, register-exact
 * per `FUN_0000_0A7C`. Does not simulate `FUN_0000_0C13`'s per-tick
 * retrigger/pitch-bend/arpeggio service - see file header.
 */
export function simulateSfx(bytes, index, { outerTickHz = 70 } = {}) {
  const sfx = resolveSfx(bytes, index)
  const events = []
  const emit = (reg, val) => events.push({ time: 0, reg, val })
  const ops = SFX_CHANNEL_OPS
  emit(0xb0 + SFX_CHANNEL_INDEX, 0) // key-off prep (cold trigger: no prior cached value)
  const rd = sfx.registerData
  emit(0x60 + ops.carrier, rd[0])
  emit(0x80 + ops.carrier, rd[1])
  emit(0x20 + ops.carrier, rd[2])
  emit(0x40 + ops.carrier, rd[3])
  emit(0xe0 + ops.carrier, rd[4])
  emit(0x60 + ops.modulator, rd[5])
  emit(0x80 + ops.modulator, rd[6])
  emit(0x20 + ops.modulator, rd[7])
  emit(0x40 + ops.modulator, rd[8])
  emit(0xe0 + ops.modulator, rd[9])
  emit(0xc0 + SFX_CHANNEL_INDEX, rd[10])
  emit(0xa0 + SFX_CHANNEL_INDEX, sfx.basePitch & 0xff)
  emit(0xb0 + SFX_CHANNEL_INDEX, ((sfx.basePitch >> 8) & 0x1f) | 0x20)
  const durationSeconds = Math.max(sfx.durationCountdown, 1) / outerTickHz
  return { sfx, events, durationSeconds }
}

export const constants = {
  SONG_TABLE_BASE,
  SONG_TABLE_STRIDE,
  SONG_COUNT,
  CHANNELS_PER_SONG,
  FNUM_LOW_TABLE,
  FNUM_HIGH_BLOCK_TABLE,
  NOTE_TABLE_SIZE,
  INSTRUMENT_PTR_TABLE,
  INSTRUMENT_RECORD_SIZE,
  SFX_PTR_TABLE,
  SFX_COUNT,
  SFX_RECORD_SIZE,
}

/** `MUSIC/INTROAD.BIN`'s song table location/count - same driver/code, see `readSongTable`'s doc comment. */
export const INTRO = { songTableBase: 0x100c, songCount: 1 }
