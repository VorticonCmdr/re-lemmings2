import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'
import { readIndexTable, parseVocFile, parseVocBank, pcm8ToFloat32, TABLE_BYTES } from '../src/lib/voc.js'

const bytes = readAsset('MUSIC/SBLAST.VOC')

describe('voc: readIndexTable', () => {
  const offsets = readIndexTable(bytes)

  it('finds exactly 80 real entries in the real file', () => {
    expect(offsets).toHaveLength(80)
  })

  it('entry 0 always points right past the 0x200-byte table itself', () => {
    expect(offsets[0]).toBe(TABLE_BYTES)
  })

  it('every entry is strictly increasing and within the file', () => {
    for (let i = 1; i < offsets.length; i++) expect(offsets[i]).toBeGreaterThan(offsets[i - 1])
    for (const off of offsets) expect(off).toBeLessThan(bytes.length)
  })

  it('every entry lines up with a real "Creative Voice File" magic in the raw bytes', () => {
    const magic = 'Creative Voice File\x1a'
    for (const off of offsets) {
      const found = String.fromCharCode(...bytes.subarray(off, off + magic.length))
      expect(found).toBe(magic)
    }
  })
})

describe('voc: parseVocFile', () => {
  const offsets = readIndexTable(bytes)
  const bounds = offsets.map((start, i) => [start, i + 1 < offsets.length ? offsets[i + 1] : bytes.length])

  it.each(bounds.map(([start, end], i) => [i, start, end]))('entry #%i decodes with a valid header checksum and zero trailing slack', (i, start, end) => {
    const voc = parseVocFile(bytes, start, end)
    expect(voc.checksumValid).toBe(true)
    expect(voc.trailingBytes).toBeGreaterThanOrEqual(0)
    expect(voc.trailingBytes).toBeLessThanOrEqual(1) // room for the 1-byte terminator itself past `end` on the very last entry
    expect(voc.warnings).toEqual([])
  })

  it('every block across every entry is one of the 3 real types this file actually uses (0, 1, 3)', () => {
    const seen = new Set()
    for (const [start, end] of bounds) {
      const voc = parseVocFile(bytes, start, end)
      for (const b of voc.blocks) seen.add(b.type)
    }
    expect([...seen].sort()).toEqual([0, 1, 3])
  })

  it('every sound-data block uses codec 0 (8-bit unsigned PCM)', () => {
    for (const [start, end] of bounds) {
      const voc = parseVocFile(bytes, start, end)
      for (const b of voc.blocks) if (b.type === 1) expect(b.codec).toBe(0)
    }
  })

  it('entries 0-78 are a single short sound-data block; entry 79 is the long, multi-block one', () => {
    for (let i = 0; i < 79; i++) {
      const [start, end] = bounds[i]
      const voc = parseVocFile(bytes, start, end)
      expect(voc.blocks.filter((b) => b.type === 1)).toHaveLength(1)
    }
    const [start, end] = bounds[79]
    const last = parseVocFile(bytes, start, end)
    expect(last.blocks.filter((b) => b.type === 1).length).toBeGreaterThan(1)
    expect(last.blocks.filter((b) => b.type === 3).length).toBeGreaterThan(0)
  })

  it('decoded PCM is non-empty and sample rates are plausible (4kHz-22kHz for a DOS-era Sound Blaster clip)', () => {
    for (const [start, end] of bounds) {
      const voc = parseVocFile(bytes, start, end)
      expect(voc.pcm.length).toBeGreaterThan(0)
      expect(voc.sampleRate).toBeGreaterThanOrEqual(4000)
      expect(voc.sampleRate).toBeLessThanOrEqual(22050)
    }
  })
})

describe('voc: parseVocBank', () => {
  it('parses all 80 entries end to end', () => {
    const bank = parseVocBank(bytes)
    expect(bank.entries).toHaveLength(80)
    expect(bank.entries[0].index).toBe(0)
    expect(bank.entries[79].index).toBe(79)
  })
})

describe('voc: pcm8ToFloat32', () => {
  it('maps the unsigned-8-bit midpoint (silence) to 0 and the extremes to -1/1', () => {
    const out = pcm8ToFloat32(new Uint8Array([0, 128, 255]))
    expect(out[0]).toBeCloseTo(-1, 5)
    expect(out[1]).toBeCloseTo(0, 5)
    expect(out[2]).toBeCloseTo(0.9921875, 5)
  })

  it('round-trips a real entry to finite floats within [-1, 1]', () => {
    const bank = parseVocBank(bytes)
    const floats = pcm8ToFloat32(bank.entries[0].pcm)
    expect(floats.length).toBe(bank.entries[0].pcm.length)
    for (const s of floats) {
      expect(Number.isFinite(s)).toBe(true)
      expect(s).toBeGreaterThanOrEqual(-1)
      expect(s).toBeLessThanOrEqual(1)
    }
  })
})
