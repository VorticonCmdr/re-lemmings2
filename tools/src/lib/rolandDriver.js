/**
 * Decodes the DATA `MUSIC/ROLAND.BIN` reads at runtime - the Roland MT-32
 * sound driver, sibling to `ADLIB.BIN` (see `adlibDriver.js`) sharing its
 * exact header/prologue bytes and jump-table shape, but outputting real
 * MIDI over an MPU-401 UART instead of OPL2 register writes. Loads and
 * runs flat at image base 0000:0000, so every address below is a literal
 * file byte offset - reverse engineered this session by importing
 * `ROLAND.BIN` into Ghidra fresh (no prior write-up existed for this file).
 *
 * Confirmed this is genuinely **MT-32-specific**, not generic "Roland
 * MIDI": `AH=2` (song load) sends a real Roland SysEx message
 * (`F0 41 10 16 12 10 00 16 64 76 F7`) whose model ID byte (`0x16`) is the
 * MT-32's, whose command ID (`0x12`) is the standard "DT1" (Data Set 1)
 * write command, and whose 3-byte address (`10 00 16`) is the MT-32 system
 * area's Master Volume parameter - checksummed correctly
 * (`128 - (sum(address+data) % 128) % 128 = 0x76`, verified against the
 * real bytes). This driver would need real MT-32/GM instrument synthesis to
 * sound correct - out of scope here (see the header note in the "Update"
 * section of docs/lemmings_2_audio_driver_notes.md for the full reasoning)
 * - so this module exports a decoded MIDI event stream for use as a
 * Standard MIDI File instead (see `midiFile.js`), not for direct playback.
 *
 * Layout, confirmed via Ghidra:
 * - **Song table**: `0xC50`, stride 11 bytes (1 tempo byte + 5x `u16le`
 *   anchor addresses - one more channel than `ADLIB.BIN`'s 6, since MIDI
 *   only needs one stream per logical part), 18 entries (`AL < 0x12`, same
 *   bound as `ADLIB.BIN`). Same two-level anchor-pointer indirection.
 * - **Channel state**: base `0x166`, stride 14 bytes (`0x166`/`0x174`/
 *   `0x182`/`0x190`/`0x19E`). Relative offsets: `+4` streamPtr, `+6`
 *   tickCounter, `+7` nextDuration (same convention as `ADLIB.BIN`'s
 *   channel struct), `+8` the real MIDI channel number this driver channel
 *   is bound to (**hardcoded at song-load to 1, 2, 3, 4, 9** - channel 9 is
 *   General MIDI's standard percussion channel, confirming the 5th voice is
 *   a drum track), `+9` cached program number, `+0xA` velocity (init
 *   `0x7F`=127), `+0xB` channel-volume CC value, `+0xC` the last note
 *   played on this channel (for the note-off-before-note-on pairing below),
 *   `+0xD` per-channel transpose. Global state: `0x38`/`0x39` tempo (dual-
 *   written), `0x3A` tempo accumulator, `0x3E` global transpose.
 * - **Tracker stream** (identical shape to `ADLIB.BIN`'s dispatcher, same
 *   duration-prefix formula `(byte+0x21)&0xFF`): `<0x80` note-on,
 *   `0x80-0x8D` a 14-entry special-command table (base `0x96`, all operand
 *   counts read directly from disassembly - `0x8E`/`0x8F` resolve to
 *   implausible addresses, i.e. dead table slots, and are treated as a
 *   decode error rather than guessed at), `>=0xE0` duration prefix.
 * - **Note-on** (`0x3F6`onward): sends an explicit **Note Off for the
 *   channel's previously-cached note first** (status `0x80+ch`, the cached
 *   note, velocity `0x40`) before the new Note On - the same "force a real
 *   0-to-1 transition" safety pattern `ADLIB.BIN`'s OPL2 key-on retrigger
 *   uses, just for MIDI instead of a hardware envelope. The new note number
 *   is `streamByte + globalTranspose(0x3E) + channelTranspose(+0xD)` -
 *   **except global transpose is skipped entirely when the channel's MIDI
 *   channel is 9 (percussion)**, since drum-map note numbers select an
 *   instrument, not a pitch, and transposing them would silently pick the
 *   wrong drum sound. Velocity is `+0xA` (settable via special command
 *   `0x88`, default 127).
 * - **Special commands confirmed**: `0x80` note-off only (no new note),
 *   `0x81` hold/tie (commit immediately, no register write), `0x82` loop
 *   (same anchor-pool scheme as `ADLIB.BIN`'s `0x82`), `0x83` stop-all,
 *   `0x84` per-channel transpose, `0x85` global transpose, `0x86`
 *   reassign this driver-channel's MIDI channel number, `0x87` Program
 *   Change, `0x88` set velocity, `0x89` set channel volume (sent as CC7),
 *   `0x8A` pitch bend (`streamByte+0x40` as the MSB, LSB always 0),
 *   `0x8B` stream-jump (same word-pointer-to-a-pointer scheme as
 *   `ADLIB.BIN`'s `0x88`), `0x8C` set tempo, `0x8D` set the MT-32
 *   master-volume-resend countdown reload (periodic SysEx refresh, not
 *   modeled here - it doesn't affect the note/CC event stream).
 */

const SONG_TABLE_BASE = 0xc50
const SONG_TABLE_STRIDE = 11
const SONG_COUNT = 18 // AH=2 validates AL < 0x12
const CHANNELS_PER_SONG = 5
const PERCUSSION_MIDI_CHANNEL = 9

const CHANNEL_BASE = 0x166
const CHANNEL_STRIDE = 14
const INITIAL_MIDI_CHANNELS = [1, 2, 3, 4, 9] // hardcoded per channel index at AH=2 song-load

/** The MT-32 "set master volume to 100" SysEx sent at song load - see file header for the byte-exact derivation. */
export const MT32_MASTER_VOLUME_SYSEX = [0xf0, 0x41, 0x10, 0x16, 0x12, 0x10, 0x00, 0x16, 0x64, 0x76, 0xf7]

function readWord(bytes, addr) {
  return bytes[addr] | (bytes[addr + 1] << 8)
}

/**
 * @returns {{index:number, tempo:number, channels:{anchorAddr:number}[]}[]}
 * `songTableBase`/`songCount` override the defaults for the `INTRORL.BIN` variant - same driver, same
 * code, same MIDI-channel assignment, just a relocated, 1-entry song table for the smaller file.
 */
export function readSongTable(bytes, { songTableBase = SONG_TABLE_BASE, songCount = SONG_COUNT } = {}) {
  const songs = []
  for (let i = 0; i < songCount; i++) {
    const base = songTableBase + i * SONG_TABLE_STRIDE
    const tempo = bytes[base]
    const channels = []
    for (let c = 0; c < CHANNELS_PER_SONG; c++) channels.push({ anchorAddr: readWord(bytes, base + 1 + c * 2) })
    songs.push({ index: i, tempo, channels })
  }
  return songs
}

/** Processes one channel's stream forward until it commits a note event, mirroring `0x3BE`/`0x3C9` instruction for instruction. */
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
      // Note off for the previously-cached note, then note on for the new one.
      emit([0x80 | ch.midiChannel, ch.lastNote, 0x40])
      let note = b
      if (ch.midiChannel !== PERCUSSION_MIDI_CHANNEL) note = (note + state.globalTranspose) & 0xff
      note = (note + ch.transpose) & 0xff
      ch.lastNote = note & 0x7f
      emit([0x90 | ch.midiChannel, ch.lastNote, ch.velocity])
      break
    }
    switch (b) {
      case 0x80: // note-off only, commit
        emit([0x80 | ch.midiChannel, ch.lastNote, 0x40])
        break
      case 0x81: // hold/tie, commit with no register write
        break
      case 0x82: { // loop: same anchor-pool scheme as ADLIB.BIN's 0x82
        let addr = ch.loopB + 2
        if (readWord(bytes, addr) === 0) addr = ch.loopA
        ch.loopB = addr
        pos = readWord(bytes, addr)
        continue
      }
      case 0x83: // stop-all
        return { pos, stop: true, stopAll: true }
      case 0x84: // per-channel transpose
        ch.transpose = bytes[pos]
        pos++
        continue
      case 0x85: // global transpose
        state.globalTranspose = bytes[pos]
        pos++
        continue
      case 0x86: // reassign this driver-channel's MIDI channel
        ch.midiChannel = bytes[pos] & 0xf
        pos++
        continue
      case 0x87: { // program change
        const program = bytes[pos] & 0x7f
        pos++
        ch.program = program
        emit([0xc0 | ch.midiChannel, program])
        continue
      }
      case 0x88: // set velocity
        ch.velocity = bytes[pos] & 0x7f
        pos++
        continue
      case 0x89: { // set channel volume, sent as CC7
        const volume = bytes[pos] & 0x7f
        pos++
        ch.volume = volume
        emit([0xb0 | ch.midiChannel, 7, volume])
        continue
      }
      case 0x8a: { // pitch bend (LSB always 0)
        const msb = (bytes[pos] + 0x40) & 0x7f
        pos++
        emit([0xe0 | ch.midiChannel, 0, msb])
        continue
      }
      case 0x8b: { // stream-jump: same word-pointer-to-a-pointer scheme as ADLIB.BIN's 0x88
        const wordAddr = readWord(bytes, pos)
        pos += 2
        const val1 = readWord(bytes, wordAddr)
        ch.loopA = val1
        ch.loopB = val1
        pos = readWord(bytes, val1)
        continue
      }
      case 0x8c: // set tempo (dual copy)
        state.tempo = bytes[pos]
        pos++
        continue
      case 0x8d: // MT-32 master-volume-resend countdown reload - doesn't affect the note/CC stream, just consume the operand
        pos++
        continue
      default:
        return { pos, stop: true } // 0x8E/0x8F and beyond: dead table slots, not real commands
    }
    break
  }
  ch.tickCounter = ch.nextDuration
  ch.streamPtr = pos
  return { pos, stop: false }
}

/**
 * Simulates song `songIndex` forward, producing a time-ordered list of raw
 * MIDI event byte arrays (`{time, bytes}` - `bytes` is a complete MIDI
 * message: 2 bytes for Program Change, 3 for Note On/Off/CC/Pitch Bend).
 * Same documented outer-tick-rate assumption as `adlibDriver.js`.
 */
export function simulateSong(bytes, songIndex, { outerTickHz = 70, maxOuterTicks = 20000, maxSeconds = null, untilLoop = false, includeSysex = true, songTableBase, songCount } = {}) {
  const songs = readSongTable(bytes, { songTableBase, songCount })
  const song = songs[songIndex]
  if (!song) throw new RangeError(`invalid song index ${songIndex}`)

  const channels = song.channels.map((c, i) => ({
    loopA: c.anchorAddr,
    loopB: c.anchorAddr,
    streamPtr: readWord(bytes, c.anchorAddr),
    tickCounter: 1,
    nextDuration: 0,
    midiChannel: INITIAL_MIDI_CHANNELS[i],
    program: 0,
    velocity: 0x7f,
    volume: 0x7f,
    lastNote: 0,
    transpose: 0,
    stopped: false,
  }))
  // channels whose pattern list has several entries (one-pattern channels repeat it all along)
  const multi = song.channels.map((c) => readWord(bytes, c.anchorAddr + 2) !== 0)
  let loops = false
  const state = { globalTranspose: 0, tempo: song.tempo }
  const events = includeSysex ? [{ time: 0, bytes: MT32_MASTER_VOLUME_SYSEX }] : []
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
      for (const ch of channels) {
        if (ch.stopped) continue
        ch.tickCounter--
        if (ch.tickCounter !== 0) continue
        const emit = (msgBytes) => events.push({ time, bytes: msgBytes })
        const result = processStream(bytes, ch, state, emit)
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
  CHANNELS_PER_SONG,
  CHANNEL_BASE,
  CHANNEL_STRIDE,
  PERCUSSION_MIDI_CHANNEL,
  INITIAL_MIDI_CHANNELS,
}

/** `MUSIC/INTRORL.BIN`'s song table location/count - same driver/code, see `readSongTable`'s doc comment. */
export const INTRO = { songTableBase: 0x9c4, songCount: 1 }
