/**
 * Draws a level's placed objects (traps, exits, entrances, decorations,
 * ...) onto a Framebuffer - static, first-frame-only (Phase 0 has no
 * animation loop yet). Nothing here has been in the inspector before:
 * `tools/src/ui/app.js`'s Levels tab only ever *listed* `level.objects` as
 * text; it never resolved them to real sprites at their real level
 * position. This module is the first thing in the repo that does.
 *
 * Two things are assumed rather than confirmed, both flagged here instead
 * of guessed at silently (per this project's established norm):
 *
 * 1. **`level.objects[i].objectId` indexes directly into `style.objects`.**
 *    Nothing in `docs/lemmings_2_level_file_format.txt` states this
 *    explicitly, but it's the only field that could plausibly serve as a
 *    style-object selector, and every real level's in-range placements
 *    resolve to a `style.objects` entry without throwing (see
 *    `tools/test/game/objects.test.js`) - a weak but real structural
 *    check, not proof.
 * 2. **A subentry's own `x`/`y` are pixel offsets added directly to the
 *    placement's `x`/`y`.** `style.js`'s `resolveObjectGraphics` already
 *    resolves a subentry to a drawable frame; for the "special" sprite
 *    kind, that frame also carries its own `xOffset`/`yOffset` (from L2SF)
 *    which is likewise added directly. This has **not** been cross-checked
 *    against a real screenshot yet (no reference screenshots exist in this
 *    repo - see docs/lemmings_2_html_port_plan.md's Phase 0 write-up) - if
 *    a future visual comparison shows objects offset from where they
 *    should be, this is the first place to look.
 */

/**
 * @param {import('../engine/framebuffer.js').Framebuffer} framebuffer
 * @param {ReturnType<typeof import('../../lib/level.js').parseLevel>} level
 * @param {ReturnType<typeof import('../../lib/style.js').parseStyle>} style
 * @returns {{ drawn: number, skipped: number, errors: string[] }}
 */
export function drawLevelObjects(framebuffer, level, style) {
  let drawn = 0
  let skipped = 0
  const errors = []

  for (const placement of level.objects) {
    if (placement.objectId === 0xffff) continue // unused slot, per app.js's existing convention
    const obj = style.objects[placement.objectId]
    if (!obj) {
      skipped++
      continue
    }
    for (const sub of obj.subentries) {
      let anim
      try {
        anim = style.resolveObjectGraphics(sub)
      } catch (err) {
        errors.push(`object ${placement.objectId} subentry: ${err.message}`)
        skipped++
        continue
      }
      const frame = anim.frames[0]
      if (!frame) {
        skipped++
        continue
      }
      if (anim.kind === 'tile') {
        stampTileFrame(framebuffer, frame, anim.tilesWide, placement.x + sub.x, placement.y + sub.y)
      } else {
        framebuffer.stampPixels(frame.sprite.pixels, frame.sprite.width, frame.sprite.height, placement.x + sub.x + frame.xOffset, placement.y + sub.y + frame.yOffset)
      }
      drawn++
    }
  }

  return { drawn, skipped, errors }
}

const TILE_W = 16
const TILE_H = 8

/** `tiles` here are already-resolved tile objects ({ pixels, ... }), per style.js's resolveObjectGraphics. */
function stampTileFrame(framebuffer, tiles, tilesWide, dx, dy) {
  tiles.forEach((tile, i) => {
    const tx = dx + (i % tilesWide) * TILE_W
    const ty = dy + Math.floor(i / tilesWide) * TILE_H
    framebuffer.stampPixels(tile.pixels, TILE_W, TILE_H, tx, ty)
  })
}
