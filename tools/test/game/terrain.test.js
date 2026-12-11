import { describe, it, expect } from 'vitest'
import { buildTerrain, testTerrainBit } from '../../src/game/world/terrain.js'
import { loadLevelAndStyle } from './gameTestUtil.js'

const TILE_W = 16
const TILE_H = 8

function solidTile(index) {
  return { width: TILE_W, height: TILE_H, pixels: new Uint8Array(TILE_W * TILE_H).fill(index) }
}

describe('buildTerrain: synthetic fg/bg behavior', () => {
  // 2 tiles wide, 2 tiles tall: (0,0) real foreground, (1,0) real background,
  // (0,1)/(1,1) padding/invalid (neither 0x0000 nor 0x4000 modifier).
  const level = {
    terrainStride: 2,
    terrain: [
      { background: false, rawModifier: 0x0000, pieceId: 0 }, // foreground
      { background: true, rawModifier: 0x4000, pieceId: 1 }, // background
      { background: false, rawModifier: 0x1234, pieceId: 0 }, // invalid/padding
      { background: true, rawModifier: 0x1234, pieceId: 1 }, // invalid/padding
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

  it('marks only the foreground tile solid in the collision mask (documented open assumption)', () => {
    expect(terrain.mask[0]).toBe(1) // under the foreground tile
    expect(terrain.mask[TILE_W]).toBe(0) // under the background tile - drawn, but not solid
  })

  it('leaves padding/invalid slots untouched (still index 0, not solid)', () => {
    const paddingRowStart = TILE_H * terrain.width // row 1 starts here
    expect(terrain.framebuffer.pixels[paddingRowStart]).toBe(0)
    expect(terrain.mask[paddingRowStart]).toBe(0)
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
    expect(terrain.tileRows).toBe(Math.floor(level.terrain.length / level.terrainStride))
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
