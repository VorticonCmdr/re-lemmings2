/**
 * Decodes the DATA `MUSIC/TANDY.BIN` reads at runtime - the Tandy/PCjr
 * 3-voice-PSG (SN76489-compatible) sound driver, sibling to `ADLIB.BIN` and
 * `BEEP.BIN` (see `adlibDriver.js`/`beepDriver.js`). Same driver lineage as
 * `BEEP.BIN` (shares its exact header/prologue bytes - no hardware-detection
 * gate, since PSG hardware is always present on a Tandy/PCjr) but scaled up
 * to 4 real PSG voices (3 square-wave "tone" channels + 1 noise channel)
 * instead of one PC-speaker voice. Loads and runs flat at image base
 * 0000:0000, so every address below is a literal file byte offset -
 * reverse engineered this session by importing `TANDY.BIN` into Ghidra
 * fresh (no prior write-up existed for this file).
 *
 * Layout, confirmed via Ghidra:
 * - **Song table**: base `0x1232`, stride 9 bytes (1 tempo byte + 4x `u16le`
 *   anchor addresses, one per channel: tone0/tone1/tone2/noise). 18 real
 *   entries (`AL < 0x12` validated in `AH=2`, same bound as `ADLIB.BIN`).
 *   Same two-level anchor-pointer indirection as the other drivers.
 * - **Channel state**: base `0xE5`, stride 20 bytes (`0xE5`, `0xF9`, `0x10D`,
 *   `0x121` for tone0/tone1/tone2/noise respectively - confirmed by tracing
 *   all 4 per-channel dispatch routines and finding identical *relative*
 *   field offsets at each base, not just assumed from the stride).
 *   Relative offsets: `+0` streamPtr, `+2`/`+4` loop-anchor pool (same
 *   pool-of-alternates-with-a-zero-sentinel scheme as `ADLIB.BIN`'s `0x82`),
 *   `+6` per-channel transpose, `+7` nextDuration, `+8` tickCounter.
 * - **Global state** (outside any channel struct): `0xDA`/`0xDB` tempo
 *   (dual-written, same convention as `ADLIB.BIN`'s `[0x3A]`/`[0x3B]`),
 *   `0xE1` global transpose.
 * - **Pitch table**: `0x1014`, `u16le` direct SN76489 period values
 *   (10-bit, frequency = `3579545 / (32 * period)`). Indices 33+ are a
 *   clean, monotonically decreasing chromatic progression; indices 0-32
 *   are a suspicious *exact* 12-value repeating cycle (not the expected
 *   octave-halving pattern) - not understood, but faithfully reproduced
 *   here exactly as the real driver would read it (real song data
 *   apparently never lands there in practice).
 * - **Tracker stream** (tone channels 0-2, byte-for-byte identical special-
 *   command set confirmed across all 3 channels' dispatch routines):
 *   `<0x60` note-on (`noteIndex = byte + globalTranspose(0xE1) +
 *   channelTranspose(+6)`, doubled, indexed into the pitch table),
 *   `0x60-0x7F` duration prefix (`nextDuration = (byte + 0xA1) & 0xFF` -
 *   same wraparound mechanism as `ADLIB.BIN`'s duration prefix, different
 *   constant), `0x80-0x8C` a 13-entry special-command set (a plain
 *   `CMP`/`JNZ` chain, not a jump table - every operand-byte count read
 *   directly from disassembly, not guessed).
 * - **Noise channel stream**: same duration-prefix encoding, but note-on
 *   uses only the low 3 bits of the byte directly (`AL & 0x7` - the
 *   standard SN76489 noise-control field: bits 0-1 shift-rate, bit 2
 *   feedback type) instead of a pitch-table lookup, and a smaller special-
 *   command subset (`0x81`/`0x82`/`0x83`/`0x85`/`0x86`/`0x88`/`0x89`/
 *   `0x8A`/`0x8B` - no `0x84`/`0x87`/`0x8C`).
 * - **Register write format** (standard SN76489/Tandy-PSG, port `0xC0`,
 *   confirmed against the driver's own "silence all channels" constants -
 *   `0x9F`/`0xBF`/`0xDF`/`0xFF`): tone frequency is 2 bytes
 *   (`0x80|(channel<<5)|(period&0xF)` then `period>>4`), tone/noise volume
 *   is 1 byte (`0x90|(channel<<5)|attenuation`, `0`=loudest `15`=silent),
 *   noise mode is 1 byte (`0xE0|(byte&0x7)`).
 *
 * **Known simplification**: real note/SFX volume is driven by a per-
 * "instrument" table-based envelope system (a table of envelopes at
 * `0x1208`, indexed by a per-note parameter, with variable per-step hold
 * durations - structurally similar to an ADSR but table-driven rather than
 * hardware-generated) that was identified but not fully traced this
 * session - see `FUN`-style post-processing routines at `0x3C2`/`0x552`/
 * `0x6E1` (tone channels, unexamined) and `0x849` (noise, examined enough
 * to confirm the envelope-table shape but not replicated). This driver
 * always emits maximum volume (attenuation 0) instead. `AH=14` (SFX
 * trigger) was left undecoded entirely for the same reason - out of scope
 * for this pass.
 */

const SONG_TABLE_BASE = 0x1232
const SONG_TABLE_STRIDE = 9
const SONG_COUNT = 18 // AH=2 validates AL < 0x12

const CHANNEL_BASE = 0xe5
const CHANNEL_STRIDE = 20
const TONE_CHANNEL_COUNT = 3
const NOISE_CHANNEL_INDEX = 3

const GLOBAL_TRANSPOSE = 0xe1
const PITCH_TABLE = 0x1014
const TANDY_CLOCK_HZ = 3579545

function readWord(bytes, addr) {
  return bytes[addr] | (bytes[addr + 1] << 8)
}

/**
 * @returns {{index:number, tempo:number, channels:{anchorAddr:number}[]}[]}
 * `songTableBase`/`songCount` override the defaults for the `INTROTY.BIN` variant - same driver, same
 * code, just a relocated, 1-entry song table repacked for the smaller intro-sequence file.
 */
export function readSongTable(bytes, { songTableBase = SONG_TABLE_BASE, songCount = SONG_COUNT } = {}) {
  const songs = []
  for (let i = 0; i < songCount; i++) {
    const base = songTableBase + i * SONG_TABLE_STRIDE
    const tempo = bytes[base]
    const channels = []
    for (let c = 0; c < 4; c++) channels.push({ anchorAddr: readWord(bytes, base + 1 + c * 2) })
    songs.push({ index: i, tempo, channels })
  }
  return songs
}

function toneRegisters(channelIndex, period) {
  const cc = channelIndex << 5
  return [0x80 | cc | (period & 0xf), period >> 4]
}

function volumeRegister(channelIndex, attenuation = 0) {
  return 0x90 | (channelIndex << 5) | (attenuation & 0xf)
}

function noiseModeRegister(bits) {
  return 0xe0 | (bits & 0x7)
}

/** Processes one TONE channel's (0-2) stream forward until it commits a note/rest, mirroring the confirmed 0x80-0x8C command set. */
function processToneStream(bytes, ch, chIndex, state, emit) {
  let pos = ch.streamPtr
  let guard = 0
  while (true) {
    if (++guard > 10000) return { pos, stop: true }
    const b = bytes[pos]
    pos++
    if (b >= 0x60 && b < 0x80) {
      ch.nextDuration = (b + 0xa1) & 0xff
      continue
    }
    if (b < 0x60) {
      const noteIndex = (b + state.globalTranspose + ch.transpose) & 0xff
      const period = readWord(bytes, state.pitchTable + noteIndex * 2)
      const [lo, hi] = toneRegisters(chIndex, period)
      emit(lo)
      emit(hi)
      emit(volumeRegister(chIndex, 0))
      break
    }
    switch (b) {
      case 0x80: { // loop: advance through the anchor pool, same scheme as ADLIB's 0x82
        let addr = ch.loopB + 2
        if (readWord(bytes, addr) === 0) addr = ch.loopA
        ch.loopB = addr
        pos = readWord(bytes, addr)
        continue
      }
      case 0x81: // note off for this channel, commit
        emit(volumeRegister(chIndex, 15))
        break
      case 0x82: // mute flag, commit (no register write traced beyond the flag itself)
        break
      case 0x83: // vibrato-ish parameter, keep reading
        pos++
        continue
      case 0x84: // secondary duration-ish parameter, keep reading
        pos++
        continue
      case 0x85: // stop-all: falls back to global reset (handled by caller via `stopAll`)
        return { pos, stop: true, stopAll: true }
      case 0x86: // per-channel transpose
        ch.transpose = bytes[pos]
        pos++
        continue
      case 0x87: // second per-channel offset (added into note-on math on real hardware; not modeled - see file header)
        pos++
        continue
      case 0x88: { // stream-jump: next 2 bytes are a pointer to a pointer
        const wordAddr = readWord(bytes, pos)
        pos += 2
        const val1 = readWord(bytes, wordAddr)
        ch.loopA = val1
        ch.loopB = val1
        pos = readWord(bytes, val1)
        continue
      }
      case 0x89: // set tempo (dual copy)
        state.tempo = bytes[pos]
        pos++
        continue
      case 0x8a: // repeat-count parameter, keep reading
        pos++
        continue
      case 0x8b: // SFX-flag pair, keep reading
        pos++
        continue
      case 0x8c: // extra per-note parameter, keep reading
        pos++
        continue
      default:
        return { pos, stop: true }
    }
    break
  }
  ch.tickCounter = ch.nextDuration
  ch.streamPtr = pos
  return { pos, stop: false }
}

/** Processes the NOISE channel's stream - same duration encoding, a smaller command set, and a 3-bit mode instead of a pitch lookup. */
function processNoiseStream(bytes, ch, state, emit) {
  let pos = ch.streamPtr
  let guard = 0
  while (true) {
    if (++guard > 10000) return { pos, stop: true }
    const b = bytes[pos]
    pos++
    if (b >= 0x60 && b < 0x80) {
      ch.nextDuration = (b + 0xa1) & 0xff
      continue
    }
    if (b < 0x60) {
      emit(noiseModeRegister(b))
      emit(volumeRegister(NOISE_CHANNEL_INDEX, 0))
      break
    }
    switch (b) {
      case 0x80: {
        let addr = ch.loopB + 2
        if (readWord(bytes, addr) === 0) addr = ch.loopA
        ch.loopB = addr
        pos = readWord(bytes, addr)
        continue
      }
      case 0x81:
        emit(volumeRegister(NOISE_CHANNEL_INDEX, 15))
        break
      case 0x82:
        break
      case 0x83:
        pos++
        continue
      case 0x85:
        return { pos, stop: true, stopAll: true }
      case 0x86:
        ch.transpose = bytes[pos]
        pos++
        continue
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
        pos++
        continue
      case 0x8b:
        pos++
        continue
      default:
        return { pos, stop: true }
    }
    break
  }
  ch.tickCounter = ch.nextDuration
  ch.streamPtr = pos
  return { pos, stop: false }
}

/**
 * Simulates song `songIndex` forward, producing a time-ordered list of raw
 * SN76489 register-write bytes (port `0xC0`, one write per array entry -
 * unlike the other drivers this file doesn't need a `reg` field, since the
 * chip has no addressable registers, just a stream of command bytes).
 * Same documented outer-tick-rate assumption as `adlibDriver.js`.
 */
export function simulateSong(bytes, songIndex, { outerTickHz = 70, maxOuterTicks = 20000, maxSeconds = null, untilLoop = false, songTableBase, songCount, pitchTable = PITCH_TABLE } = {}) {
  const songs = readSongTable(bytes, { songTableBase, songCount })
  const song = songs[songIndex]
  if (!song) throw new RangeError(`invalid song index ${songIndex}`)

  const channels = song.channels.map((c) => ({
    loopA: c.anchorAddr,
    loopB: c.anchorAddr,
    streamPtr: readWord(bytes, c.anchorAddr),
    tickCounter: 1,
    nextDuration: 0,
    transpose: 0,
    stopped: false,
  }))
  // AH=2 (song load) always resets [0xE1] to 0 before any special command can change it - the file's
  // own raw byte there is meaningless static data, not a real initial value (see `GLOBAL_TRANSPOSE`).
  // channels whose pattern list has several entries (one-pattern channels repeat it all along)
  const multi = song.channels.map((c) => readWord(bytes, c.anchorAddr + 2) !== 0)
  let loops = false
  const state = { globalTranspose: 0, tempo: song.tempo, pitchTable }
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
      let stopAll = false
      for (let ci = 0; ci < channels.length; ci++) {
        const ch = channels[ci]
        if (ch.stopped) continue
        ch.tickCounter--
        if (ch.tickCounter !== 0) continue
        const emit = (byte) => events.push({ time, byte })
        const result = ci === NOISE_CHANNEL_INDEX ? processNoiseStream(bytes, ch, state, emit) : processToneStream(bytes, ch, ci, state, emit)
        if (result.stop) ch.stopped = true
        if (result.stopAll) stopAll = true
      }
      if (stopAll) channels.forEach((c) => (c.stopped = true))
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

export const constants = {
  SONG_TABLE_BASE,
  SONG_TABLE_STRIDE,
  SONG_COUNT,
  CHANNEL_BASE,
  CHANNEL_STRIDE,
  TONE_CHANNEL_COUNT,
  NOISE_CHANNEL_INDEX,
  PITCH_TABLE,
  TANDY_CLOCK_HZ,
}

/**
 * `MUSIC/INTROTY.BIN`'s song table location/count - same driver/code, see `readSongTable`'s doc
 * comment. Unlike `INTROAD.BIN` (whose pitch/instrument tables sit at the exact same addresses as
 * `ADLIB.BIN`'s), this variant's pitch table is genuinely relocated (`0xDDF`, not `0x1014` - `0x1014`
 * doesn't even fit inside this file's 4154 bytes) even though its *contents* are byte-identical to
 * `TANDY.BIN`'s own table - found by searching for the `MOV AX,[BX+disp16]` opcode bytes directly
 * rather than assuming, after an initial wrong assumption produced silent (period-0) notes.
 */
export const INTRO = { songTableBase: 0xffc, songCount: 1, pitchTable: 0xddf }
