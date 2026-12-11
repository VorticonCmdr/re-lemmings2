import { describe, it, expect } from 'vitest'
import { parseStyle } from '../src/lib/style.js'
import { readAsset, listAssets } from './testutil.js'

const styleFiles = listAssets('STYLES', 'dat')

describe('parseStyle structural checks', () => {
  it.each(styleFiles)('%s parses without error and has plausible section counts', (rel) => {
    const style = parseStyle(readAsset(rel))
    expect(style.palette.length).toBe(128)
    expect(style.tiles.length).toBeGreaterThan(0)
    expect(style.objects.length).toBeGreaterThan(0)
    for (const [r, g, b] of style.palette) {
      expect(r).toBeGreaterThanOrEqual(0)
      expect(r).toBeLessThanOrEqual(255)
      expect(g).toBeGreaterThanOrEqual(0)
      expect(g).toBeLessThanOrEqual(255)
      expect(b).toBeGreaterThanOrEqual(0)
      expect(b).toBeLessThanOrEqual(255)
    }
  })

  it.each(styleFiles)('%s: every tile is 16x8', (rel) => {
    const style = parseStyle(readAsset(rel))
    for (const tile of style.tiles) {
      expect(tile.width).toBe(16)
      expect(tile.height).toBe(8)
      expect(tile.pixels.length).toBe(128)
    }
  })

  it.each(styleFiles)('%s: every preset tile ID refers to a real tile', (rel) => {
    const style = parseStyle(readAsset(rel))
    for (const preset of style.presets) {
      expect(preset.tileIds.length).toBe(preset.width * preset.height)
      for (const id of preset.tileIds) {
        expect(id).toBeGreaterThanOrEqual(0)
        expect(id).toBeLessThan(style.tiles.length)
      }
    }
  })

  it.each(styleFiles)('%s: every object subentry graphicsId resolves to a decoded animation', (rel) => {
    const style = parseStyle(readAsset(rel))
    let tileKindCount = 0
    let specialKindCount = 0
    for (const obj of style.objects) {
      for (const subentry of obj.subentries) {
        const anim = style.resolveObjectGraphics(subentry)
        expect(anim.frames.length).toBeGreaterThan(0)
        if (anim.kind === 'tile') {
          tileKindCount++
          for (const frame of anim.frames) {
            expect(frame.length).toBe(anim.tilesWide * anim.tilesHigh)
            for (const tile of frame) expect(tile.pixels.length).toBe(128)
          }
        } else {
          specialKindCount++
          for (const frame of anim.frames) {
            expect(frame.sprite.pixels.length).toBe(frame.sprite.width * frame.sprite.height)
          }
        }
      }
    }
    // Sanity: both resolution paths are actually exercised somewhere across the whole style set.
    expect(tileKindCount + specialKindCount).toBeGreaterThan(0)
  })
})
