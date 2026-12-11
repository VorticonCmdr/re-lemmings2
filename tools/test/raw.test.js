import { describe, it, expect } from 'vitest'
import { parsePointer, parsePanel, parseIcons } from '../src/lib/raw.js'
import { readAsset } from './testutil.js'

describe('parsePointer', () => {
  it('decodes 18 16x16 cursor frames', () => {
    const frames = parsePointer(readAsset('POINTER.DAT'))
    expect(frames.length).toBe(18)
    for (const f of frames) {
      expect(f.width).toBe(16)
      expect(f.height).toBe(16)
      expect(f.pixels.length).toBe(256)
    }
  })
})

describe('parsePanel', () => {
  it('decodes the planar region and the RLE tail without error', () => {
    const panel = parsePanel(readAsset('PANEL.DAT'))
    expect(panel.large.width).toBe(32)
    expect(panel.large.height).toBe(30)
    expect(panel.medium.width).toBe(32)
    expect(panel.medium.height).toBe(20)
    expect(panel.small.length).toBe(59)
    expect(panel.wide.width).toBe(16)
    expect(panel.wide.height).toBe(9)
    expect(panel.rleFrames.length).toBe(0x1a)
    for (const f of panel.rleFrames) {
      expect(f.width).toBeGreaterThan(0)
      expect(f.height).toBeGreaterThan(0)
      expect(f.pixels.length).toBe(f.width * f.height)
    }
  })
})

describe('parseIcons', () => {
  it('decodes 0x36 RLE icon frames without error', () => {
    const frames = parseIcons(readAsset('ICONS.DAT'))
    expect(frames.length).toBe(0x36)
    for (const f of frames) {
      expect(f.width).toBeGreaterThan(0)
      expect(f.width).toBeLessThan(64)
      expect(f.height).toBeGreaterThan(0)
      expect(f.height).toBeLessThan(64)
      expect(f.pixels.length).toBe(f.width * f.height)
    }
  })
})
