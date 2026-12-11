import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'
import { buildStandardMidiFile } from '../src/lib/midiFile.js'
import { simulateSong } from '../src/lib/rolandDriver.js'

/** Minimal reader for the exact subset of SMF this writer produces - used to validate round-tripping. */
function parseSmf(bytes) {
  let pos = 0
  const u8 = () => bytes[pos++]
  const u16 = () => (u8() << 8) | u8()
  const u32 = () => (u8() << 24) | (u8() << 16) | (u8() << 8) | u8()
  const tag = () => String.fromCharCode(u8(), u8(), u8(), u8())
  const readVarLen = () => {
    let value = 0
    while (true) {
      const b = u8()
      value = (value << 7) | (b & 0x7f)
      if (!(b & 0x80)) break
    }
    return value
  }

  const headerTag = tag()
  const headerLen = u32()
  const headerEnd = pos + headerLen
  const format = u16()
  const trackCount = u16()
  const ppq = u16()
  pos = headerEnd

  const trackTag = tag()
  const trackLen = u32()
  const trackEnd = pos + trackLen
  const events = []
  let tick = 0
  while (pos < trackEnd) {
    const delta = readVarLen()
    tick += delta
    const status = bytes[pos]
    if (status === 0xff) {
      pos++
      const type = u8()
      const len = readVarLen()
      const data = Array.from(bytes.slice(pos, pos + len))
      pos += len
      events.push({ tick, meta: type, data })
    } else if (status === 0xf0) {
      pos++
      const len = readVarLen()
      const data = Array.from(bytes.slice(pos, pos + len))
      pos += len
      events.push({ tick, sysex: true, data })
    } else {
      const len = (status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0 ? 2 : 3
      const data = Array.from(bytes.slice(pos, pos + len))
      pos += len
      events.push({ tick, data })
    }
  }

  return { headerTag, format, trackCount, ppq, trackTag, events }
}

describe('midiFile: buildStandardMidiFile', () => {
  it('produces a well-formed format-0 SMF header for a tiny synthetic event list', () => {
    const events = [
      { time: 0, bytes: [0x90, 60, 100] },
      { time: 0.5, bytes: [0x80, 60, 0] },
    ]
    const file = buildStandardMidiFile(events, { ppq: 480, bpm: 120 })
    const parsed = parseSmf(file)
    expect(parsed.headerTag).toBe('MThd')
    expect(parsed.format).toBe(0)
    expect(parsed.trackCount).toBe(1)
    expect(parsed.ppq).toBe(480)
    expect(parsed.trackTag).toBe('MTrk')
  })

  it('emits a tempo meta-event first, at tick 0', () => {
    const file = buildStandardMidiFile([{ time: 0, bytes: [0x90, 60, 100] }], { bpm: 120 })
    const parsed = parseSmf(file)
    expect(parsed.events[0].tick).toBe(0)
    expect(parsed.events[0].meta).toBe(0x51)
    const microsecondsPerQuarter = (parsed.events[0].data[0] << 16) | (parsed.events[0].data[1] << 8) | parsed.events[0].data[2]
    expect(Math.round(60000000 / microsecondsPerQuarter)).toBe(120)
  })

  it('ends with an end-of-track meta-event', () => {
    const file = buildStandardMidiFile([{ time: 0, bytes: [0x90, 60, 100] }])
    const parsed = parseSmf(file)
    const last = parsed.events[parsed.events.length - 1]
    expect(last.meta).toBe(0x2f)
  })

  it('converts event times to ticks proportionally (double the time -> double the tick, relative to the tempo event)', () => {
    const events = [
      { time: 1, bytes: [0x90, 60, 100] },
      { time: 2, bytes: [0x80, 60, 0] },
    ]
    const file = buildStandardMidiFile(events, { ppq: 480, bpm: 120 })
    const parsed = parseSmf(file)
    const noteOn = parsed.events.find((e) => e.data?.[0] === 0x90)
    const noteOff = parsed.events.find((e) => e.data?.[0] === 0x80)
    expect(noteOff.tick).toBe(noteOn.tick * 2)
  })

  it('sorts out-of-order input events by time', () => {
    const events = [
      { time: 1, bytes: [0x80, 60, 0] },
      { time: 0, bytes: [0x90, 60, 100] },
    ]
    const file = buildStandardMidiFile(events)
    const parsed = parseSmf(file)
    const channelEvents = parsed.events.filter((e) => e.data && !e.meta)
    expect(channelEvents[0].data[0]).toBe(0x90)
    expect(channelEvents[1].data[0]).toBe(0x80)
  })

  it('encodes a SysEx event with the leading 0xF0 as the status byte and a correct VLQ length', () => {
    const sysex = [0xf0, 0x41, 0x10, 0x16, 0x12, 0x10, 0x00, 0x16, 0x64, 0x76, 0xf7]
    const file = buildStandardMidiFile([{ time: 0, bytes: sysex }])
    const parsed = parseSmf(file)
    const sysexEvent = parsed.events.find((e) => e.sysex)
    expect(sysexEvent.data).toEqual(sysex.slice(1)) // length-prefixed data excludes the leading 0xF0
  })

  it('round-trips a real decoded ROLAND.BIN song into a parseable SMF file', () => {
    const bytes = readAsset('MUSIC/ROLAND.BIN')
    const { events } = simulateSong(bytes, 0, { maxSeconds: 10 })
    const file = buildStandardMidiFile(events)
    expect(file[0]).toBe(0x4d) // 'M'
    const parsed = parseSmf(file)
    expect(parsed.headerTag).toBe('MThd')
    // +1 for the tempo meta-event, +1 for the end-of-track meta-event
    expect(parsed.events.length).toBe(events.length + 2)
  })
})
