import { describe, it, expect } from 'vitest'
import { buildTerrain, testTerrainBit } from '../../src/game/world/terrain.js'
import { loadLevelAndStyle } from './gameTestUtil.js'
import { makeCell } from '../../src/lib/level.js'

const TILE_W = 16
const TILE_H = 8

function solidTile(index) {
  return { width: TILE_W, height: TILE_H, pixels: new Uint8Array(TILE_W * TILE_H).fill(index) }
}

describe('buildTerrain: synthetic fg/bg behavior', () => {
  // a 2x2-cell map: (0,0) foreground, (1,0) background, (0,1) steel (solid), (1,1) a tile
  // index past the style's tiles (skipped); two leftover cells after the map, never drawn
  const level = {
    terrainStride: 2,
    rows: 2,
    terrain: [
      makeCell(0x0000, 0), // foreground
      makeCell(0x4000, 1), // background
      makeCell(0x1000, 0), // steel
      makeCell(0x0000, 0x3ff), // no such tile
      makeCell(0x0000, 1), // leftover
      makeCell(0x0000, 1), // leftover
    ],
  }
  const style = { tiles: [solidTile(3), solidTile(4)], palette: [[0, 0, 0]] }
  const terrain = buildTerrain(level, style)

  it('sizes the buffers from terrainStride, not a hardcoded width', () => {
    expect(terrain.width).toBe(2 * TILE_W)
    expect(terrain.height).toBe(2 * TILE_H)
    expect(terrain.tileCols).toBe(2)
    expect(terrain.tileRows).toBe(2)
  })

  it('draws both foreground and background tiles into the color buffer', () => {
    expect(terrain.framebuffer.pixels[0]).toBe(3) // (0,0) - foreground tile's own color
    expect(terrain.framebuffer.pixels[TILE_W]).toBe(4) // (16,0) - background tile's own color
  })

  it('marks foreground and steel solid, background not (DrawPlaneMask)', () => {
    expect(terrain.mask[0]).toBe(1) // under the foreground tile
    expect(terrain.mask[TILE_W]).toBe(0) // under the background tile - drawn, but not solid
    expect(terrain.mask[TILE_H * terrain.width]).toBe(1) // steel
    expect(terrain.framebuffer.pixels[TILE_H * terrain.width]).toBe(3)
  })

  it('skips missing tiles and draws only the map rows', () => {
    expect(terrain.framebuffer.pixels[TILE_H * terrain.width + TILE_W]).toBe(0)
    expect(terrain.mask[TILE_H * terrain.width + TILE_W]).toBe(0)
    expect(terrain.height).toBe(2 * TILE_H)
  })

  it('testTerrainBit matches the mask array and is false out of bounds', () => {
    expect(testTerrainBit(terrain, 0, 0)).toBe(true)
    expect(testTerrainBit(terrain, TILE_W, 0)).toBe(false)
    expect(testTerrainBit(terrain, -1, 0)).toBe(false)
    expect(testTerrainBit(terrain, terrain.width, 0)).toBe(false)
    expect(testTerrainBit(terrain, 0, terrain.height)).toBe(false)
  })
})

describe('buildTerrain: against a real level', () => {
  const { level, style } = loadLevelAndStyle('LEVELS/LEVEL000.DAT')
  const terrain = buildTerrain(level, style)

  it('produces a plausible-sized buffer matching terrainStride/terrain length', () => {
    expect(terrain.width).toBe(level.terrainStride * TILE_W)
    expect(terrain.tileRows).toBe(level.rows)
    expect(terrain.height).toBeGreaterThan(0)
  })

  it('actually draws real terrain (not an all-empty buffer)', () => {
    const nonZero = terrain.framebuffer.pixels.reduce((n, v) => n + (v !== 0 ? 1 : 0), 0)
    expect(nonZero).toBeGreaterThan(1000)
  })

  it('the collision mask is a subset of the drawn (non-zero) pixels', () => {
    let maskCount = 0
    let nonZeroCount = 0
    for (let i = 0; i < terrain.mask.length; i++) {
      if (terrain.mask[i]) maskCount++
      if (terrain.framebuffer.pixels[i] !== 0) nonZeroCount++
    }
    expect(maskCount).toBeGreaterThan(0)
    expect(maskCount).toBeLessThanOrEqual(nonZeroCount)
  })
})

// The authoritative check: the original setup's collision bitmap (PMASK, built by VGA.RKO's
// DrawPlaneMask from the map cells) against buildTerrain's mask from the level file, wherever the
// map cell still holds the file's words (CreateObjectList stamps object pieces into some cells).
describe('buildTerrain: mask = the game\'s PMASK', async () => {
  const { readAsset } = await import('../testutil.js')
  const { readGameFile } = await import('./l2/harness.js')
  const { createPlaySession } = await import('../../src/game/playcore.js')
  const { parseLevel } = await import('../../src/lib/level.js')
  const { pmaskInfo, pmaskSolid, mapInfo, readCell } = await import('../../src/game/debug/model.js')
  it.each([...Array(120).keys(), 904, 906, 908, 910])('level %i', (n) => {
    const name = `LEVELS/LEVEL${String(n).padStart(3, '0')}.DAT`
    const level = parseLevel(readAsset(name))
    const { style } = loadLevelAndStyle(name)
    const terrain = buildTerrain(level, style)
    const s = createPlaySession({ readModule: (x) => readAsset(`${x}.RKO`), readFile: readGameFile, level: n })
    const { m } = s
    const info = pmaskInfo(m)
    const mp = mapInfo(m)
    expect(mp.cols).toBe(level.cols)
    expect(mp.rows).toBe(level.rows)
    // DrawPlaneMask fills only the rows the view can reach: from scrollMinY + 16, (scrollMaxY +
    // A0h - scrollMinY) >> 3 cell rows (MAP+16h / +1Ah); everything else stays clear
    const sMin = (m.s16(m.at.MAP + 0x16) << 16) >> 16
    const sMax = (m.s16(m.at.MAP + 0x1a) << 16) >> 16
    const y0 = sMin + 16
    const y1 = y0 + (((sMax + 0xa0 - sMin) & 0xffff) >>> 3) * 8
    let compared = 0
    for (let row = 0; row < level.rows; row++) {
      for (let col = 0; col < level.cols; col++) {
        const fileCell = level.terrain[row * level.cols + col]
        const c = readCell(m, col, row, mp)
        if (c.w0 !== fileCell.flags || c.w1 !== fileCell.word1) continue
        for (let y = row * 8; y < row * 8 + 8; y++) {
          if (y >= info.height || y < y0 || y >= y1) continue
          for (let x = col * 16; x < col * 16 + 16; x++) {
            const want = pmaskSolid(m, x, y, info) ? 1 : 0
            if (terrain.mask[y * terrain.width + x] !== want) throw new Error(`mask differs at ${x},${y} (cell ${col},${row} ${fileCell.flags.toString(16)})`)
            compared++
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(10000)
  })
})
