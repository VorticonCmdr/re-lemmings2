/**
 * Far memory as the terrain-edit routines address it (segment:offset, 16-bit offset wrap):
 *  - `world.far[seg]`: whole 64 KB segments (the map cells at MAP.mapSeg, the sprite banks at
 *    MaskSeg/InternSeg/SpriteShapeSeg),
 *  - the PMASK segment (word at PMASK+6): `world.pmask`,
 *  - `world.linear`: [{seg, bytes}] linear regions starting at paragraph `seg` - the tile
 *    graphics, addressed as MAP.tileSeg + tile*8 (128-byte tiles, 1024 of them span 128 KB, so
 *    they cannot be one 64 KB segment). A region may carry `dirty`, a Set that collects the
 *    indexes of the 128-byte blocks written.
 * Anything else throws NotTranscribed (a segment the world was not given).
 */
import { NotTranscribed } from '../lemmings/world.js'

export function farMem(w) {
  const pmaskSeg = () => w.rd16(w.at.PMASK + 6)
  /** [array, index] of seg:off */
  const loc = (seg, off) => {
    seg &= 0xffff
    off &= 0xffff
    const f = w.far[seg]
    if (f) return [f, off]
    if (seg === pmaskSeg()) return [w.pmask, off]
    const lin = seg * 16 + off
    for (const r of w.linear ?? []) {
      const i = lin - r.seg * 16
      if (i >= 0 && i < r.bytes.length) return [r.bytes, i, r]
    }
    throw new NotTranscribed(`far address ${seg.toString(16)}:${off.toString(16)} is in no segment or region of the world`)
  }
  const rd8 = (seg, off) => { const [a, i] = loc(seg, off); return a[i] }
  // a region with a `dirty` Set records the 128-byte blocks written (tests sync only those)
  const wr8 = (seg, off, v) => { const [a, i, r] = loc(seg, off); a[i] = v & 0xff; if (r?.dirty) r.dirty.add(i >> 7) }
  return {
    rd8,
    wr8,
    rd16: (seg, off) => rd8(seg, off) | (rd8(seg, off + 1) << 8),
    wr16: (seg, off, v) => { wr8(seg, off, v); wr8(seg, off + 1, v >> 8) },
  }
}
