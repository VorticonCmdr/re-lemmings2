/**
 * Builds a level's terrain buffers: a persistent palette-index color
 * buffer (drawn once at load time, then mutated in place by terrain edits
 * - see the port plan's §9) and a parallel 1-byte-per-pixel presence mask.
 *
 * This mirrors the confirmed real design where VGA.RKO's rendering
 * (`PutPixelInBack`/`DrawBackBlock`) and PROCESS.RKO's physics
 * (`ProbeTerrainHeight`/`TestTerrainBit`) share ONE underlying `PMASK`
 * bitmap, not two independently-derived copies (see
 * docs/lemmings_2_exe_rko_analysis_plan.md's PROCESS.RKO section). Keeping
 * color and presence as two parallel arrays here, rather than deriving
 * presence from "is this pixel's color index non-zero", mirrors that real
 * separation directly.
 *
 * Tile resolution (which grid cell draws which tile, at what stride) is a
 * straight port of tools/src/ui/app.js's `renderLevelTerrain`, already
 * validated against real levels (including the terrainStride-vs-
 * tilesPerLine correction documented in level.js) - see that function's
 * doc comment and CLAUDE.md's "Corrections to the docs" for the
 * background. This module adds nothing new to *that* part; the new piece
 * is splitting the draw into a persisted Framebuffer plus a collision
 * mask, and deciding what counts as solid - see "Open assumption" below.
 *
 * **Open assumption, not yet RKO-confirmed**: only foreground pieces
 * (`!entry.background`) are marked solid in the collision mask; background
 * pieces are drawn into the color buffer (so they're visible) but are
 * *not* marked solid. This matches the standard Lemmings series convention
 * (background = non-interactive decoration drawn behind the action,
 * foreground = the terrain lemmings actually stand on/dig through), and
 * is consistent with the file format doc's bare `0x4000`="background"/
 * `0x0000`="foreground" modifier naming - but the RKO notes for
 * `DrawBlock`/`ProbeTerrainHeight` don't yet spell out this distinction
 * explicitly. Treat this as the first thing to double-check if a level's
 * background scenery is ever observed to wrongly support a lemming's
 * weight once real physics lands (§11/§13 of the port plan - this is
 * exactly the kind of thing the DOSBox console/video oracle should
 * settle).
 */

import { Framebuffer } from '../engine/framebuffer.js'

const TILE_W = 16
const TILE_H = 8

/**
 * @param {ReturnType<typeof import('../../lib/level.js').parseLevel>} level
 * @param {ReturnType<typeof import('../../lib/style.js').parseStyle>} style
 * @returns {{
 *   framebuffer: Framebuffer,
 *   mask: Uint8Array,
 *   width: number,
 *   height: number,
 *   tileCols: number,
 *   tileRows: number,
 * }}
 */
export function buildTerrain(level, style) {
  const tileCols = level.terrainStride
  const tileRows = Math.floor(level.terrain.length / tileCols)
  const width = tileCols * TILE_W
  const height = tileRows * TILE_H

  const framebuffer = new Framebuffer(width, height)
  framebuffer.setPalette(style.palette)
  const mask = new Uint8Array(width * height)

  for (let row = 0; row < tileRows; row++) {
    for (let col = 0; col < tileCols; col++) {
      const entry = level.terrain[row * tileCols + col]
      const validFg = !entry.background && entry.rawModifier === 0x0000
      const validBg = entry.background && entry.rawModifier === 0x4000
      if (!validFg && !validBg) continue
      const tile = style.tiles[entry.pieceId]
      if (!tile) continue

      const dx = col * TILE_W
      const dy = row * TILE_H
      framebuffer.stampPixels(tile.pixels, TILE_W, TILE_H, dx, dy)
      if (validFg) stampMask(mask, width, height, tile.pixels, TILE_W, TILE_H, dx, dy)
    }
  }

  return { framebuffer, mask, width, height, tileCols, tileRows }
}

function stampMask(mask, maskWidth, maskHeight, srcPixels, srcWidth, srcHeight, dx, dy) {
  const y0 = Math.max(0, -dy)
  const y1 = Math.min(srcHeight, maskHeight - dy)
  const x0 = Math.max(0, -dx)
  const x1 = Math.min(srcWidth, maskWidth - dx)
  for (let y = y0; y < y1; y++) {
    const rowBase = (dy + y) * maskWidth
    const srcRowBase = y * srcWidth
    for (let x = x0; x < x1; x++) {
      if (srcPixels[srcRowBase + x] !== 0) mask[rowBase + dx + x] = 1
    }
  }
}

/**
 * Presence test used by physics/collision code - the JS analog of the
 * confirmed real `TestTerrainBit` primitive (see port plan §11).
 *
 * @param {{ mask: Uint8Array, width: number, height: number }} terrain
 * @param {number} x
 * @param {number} y
 * @returns {boolean}
 */
export function testTerrainBit(terrain, x, y) {
  if (x < 0 || x >= terrain.width || y < 0 || y >= terrain.height) return false
  return terrain.mask[y * terrain.width + x] !== 0
}
