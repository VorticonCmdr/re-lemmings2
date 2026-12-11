/**
 * A minimal Standard MIDI File (SMF format 0) writer - generic, not tied to
 * any one driver's decoder. Takes a flat list of `{time, bytes}` events
 * (`time` in seconds, `bytes` a complete MIDI message - a channel message
 * like `[0x90|ch, note, velocity]`, or a SysEx message starting with `0xF0`
 * and ending with `0xF7`) and produces a `Uint8Array` of a real `.mid` file
 * any standard MIDI player/synth can open.
 *
 * Absolute time is converted to MIDI ticks via a single fixed tempo (`bpm`)
 * and resolution (`ppq`) - the source driver's own tick/tempo semantics
 * (see e.g. `rolandDriver.js`) are already baked into each event's `time`
 * by the decoder, so this writer doesn't need to know anything about them;
 * it just needs *a* tempo to convert seconds to ticks, chosen once here.
 */

/** Variable-length quantity encoding (MIDI file delta-times and meta/sysex lengths). */
function writeVarLen(value) {
  const bytes = [value & 0x7f]
  value >>= 7
  while (value > 0) {
    bytes.unshift((value & 0x7f) | 0x80)
    value >>= 7
  }
  return bytes
}

function u32be(n) {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
}

function u16be(n) {
  return [(n >>> 8) & 0xff, n & 0xff]
}

/**
 * @param {{time:number, bytes:number[]}[]} events
 * @param {{ppq?:number, bpm?:number}} [opts]
 * @returns {Uint8Array}
 */
export function buildStandardMidiFile(events, { ppq = 480, bpm = 120 } = {}) {
  const sorted = [...events].sort((a, b) => a.time - b.time)
  const ticksPerSecond = (ppq * bpm) / 60
  const microsecondsPerQuarter = Math.round(60000000 / bpm)

  const track = []
  const pushEvent = (deltaTicks, data) => {
    track.push(...writeVarLen(deltaTicks))
    track.push(...data)
  }

  // Tempo meta-event at tick 0.
  pushEvent(0, [0xff, 0x51, 0x03, (microsecondsPerQuarter >> 16) & 0xff, (microsecondsPerQuarter >> 8) & 0xff, microsecondsPerQuarter & 0xff])

  let lastTick = 0
  for (const ev of sorted) {
    const tick = Math.round(ev.time * ticksPerSecond)
    const delta = Math.max(0, tick - lastTick)
    lastTick = tick
    if (ev.bytes[0] === 0xf0) {
      // SysEx: 0xF0, VLQ length, then the data bytes AFTER the leading 0xF0 (the spec's length counts
      // everything up to and including the trailing 0xF7, but not the leading 0xF0 status byte itself).
      const data = ev.bytes.slice(1)
      pushEvent(delta, [0xf0, ...writeVarLen(data.length), ...data])
    } else {
      pushEvent(delta, ev.bytes)
    }
  }

  // End-of-track meta-event.
  track.push(...writeVarLen(0), 0xff, 0x2f, 0x00)

  const header = [
    0x4d,
    0x54,
    0x68,
    0x64, // "MThd"
    ...u32be(6),
    ...u16be(0), // format 0
    ...u16be(1), // 1 track
    ...u16be(ppq),
  ]
  const trackChunk = [0x4d, 0x54, 0x72, 0x6b /* "MTrk" */, ...u32be(track.length), ...track]

  return new Uint8Array([...header, ...trackChunk])
}
