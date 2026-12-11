import { describe, it, expect } from 'vitest'
import { readAsset } from './testutil.js'
import {
  readPalette,
  decodeAnm,
  decodeAnmFrames,
  planesToLinear,
  PALETTE_ENTRIES,
  PIXEL_DATA_START,
  ASSUMED_WIDTH,
  WIDTH,
  HEIGHT,
  PLANE_BYTES,
  FRAME_COUNT,
} from '../src/lib/anm.js'

// Every fact tested here is derived from VGA.RKO's DO_THE_ANIM (asm/VGA.asm 0x4AFB..0x4D27) - see
// docs/lemmings_2_anm_format_notes.md.
const bytes = readAsset('ARK.ANM')

describe('anm: constants match DO_THE_ANIM', () => {
  it('palette is 0x300 bytes (ReadBytes AX=0x300 @0x4B55), planes are 0x3E80 bytes (@0x4C27/0x4C9D), 1+0x63 frames (@0x4BAB)', () => {
    expect(PIXEL_DATA_START).toBe(0x300)
    expect(PLANE_BYTES).toBe(16000)
    expect(PLANE_BYTES * 4).toBe(WIDTH * HEIGHT)
    expect(FRAME_COUNT).toBe(100)
  })
})

describe('anm: readPalette', () => {
  const palette = readPalette(bytes)

  it('has 256 entries, every channel within 6-bit VGA DAC range (used unscaled by FadePalette/SetVGACols)', () => {
    expect(palette).toHaveLength(PALETTE_ENTRIES)
    for (const [r, g, b] of palette) {
      for (const c of [r, g, b]) {
        expect(c).toBeGreaterThanOrEqual(0)
        expect(c).toBeLessThanOrEqual(63)
      }
    }
  })
})

describe('anm: decodeAnmFrames', () => {
  const result = decodeAnmFrames(bytes)

  it('consumes the real file exactly: palette + 100 frames x 4 planes, every plane landing on exactly 16000 bytes', () => {
    expect(result.bytesConsumed).toBe(bytes.length)
    expect(result.trailingBytes).toBe(0)
  })

  it('produces 100 frames of 320x200', () => {
    expect(result.frames).toHaveLength(100)
    for (const f of result.frames) expect(f.length).toBe(WIDTH * HEIGHT)
  })

  it('exercises every opcode class (run, literal, 0x80 extended, keep)', () => {
    const c = result.opcodeCounts
    expect(c.run).toBeGreaterThan(0)
    expect(c.literal).toBeGreaterThan(0)
    expect(c.extended).toBeGreaterThan(0)
    expect(c.keep).toBeGreaterThan(0)
  })

  it('key frame is the largest frame; delta frames are much smaller', () => {
    const sizes = result.frameOffsets.map((o, i) => (result.frameOffsets[i + 1] ?? result.bytesConsumed) - o)
    expect(sizes[0]).toBe(Math.max(...sizes))
    expect(sizes.slice(1).every((s) => s < sizes[0] / 3)).toBe(true)
  })

  it('consecutive frames differ only partially (delta "keep" copies the previous frame)', () => {
    let identical = 0
    for (let f = 1; f < result.frames.length; f++) {
      let diff = 0
      const a = result.frames[f - 1]
      const b = result.frames[f]
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++
      expect(diff).toBeLessThan(WIDTH * HEIGHT / 2)
      if (diff === 0) identical++
    }
    expect(identical).toBeLessThan(10)
  })

  it('throws on a truncated stream instead of silently returning partial frames', () => {
    expect(() => decodeAnmFrames(bytes.subarray(0, bytes.length - 1))).toThrow()
  })
})

describe('anm: planesToLinear', () => {
  it('places plane p byte i at x = (i % 80) * 4 + p, y = i / 80', () => {
    const planes = [0, 1, 2, 3].map((p) => {
      const a = new Uint8Array(PLANE_BYTES)
      a[81] = 10 + p // row 1, column 1
      return a
    })
    const out = planesToLinear(planes)
    expect([...out.subarray(WIDTH + 4, WIDTH + 8)]).toEqual([10, 11, 12, 13])
  })
})

describe('anm: decodeAnm (back-compat single-image API)', () => {
  it('returns the key frame at 320x200 plus all frames', () => {
    const { palette, pixels, width, height, frames } = decodeAnm(bytes, ASSUMED_WIDTH)
    expect(palette).toHaveLength(256)
    expect(width).toBe(320)
    expect(height).toBe(200)
    expect(pixels).toEqual(frames[0])
    expect(frames).toHaveLength(100)
  })
})
