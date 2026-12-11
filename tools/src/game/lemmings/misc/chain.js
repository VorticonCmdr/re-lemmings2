/**
 * Lemmings on chains/ropes (family misc): state 79 and the two chain helpers core's
 * TryAttachLemmingToChain calls by name.
 */
import { L } from '../record.js'
import { u16, s16 } from '../world.js'

/** ChainSegmentOffsets (PROCESS 0x76A6): (dx, dy) word pairs. */
const CHAIN_SEGMENT_OFFSETS = 0x76a6
/** ProcChain / ProcChainSeg fields (asm/structs.inc). */
const C = { boxRight: 0x04, boxBottom: 0x06, boxLeft: 0x08, boxTop: 0x0a, segCount: 0x12, targetAmp: 0x14, segs: 0x38 }
const CHAIN_SIZE = 0x146
const SEG_SIZE = 0x1e

/**
 * PlaceLemmingOnChainSegment (0x767F-0x76A5). BX -> chain segment. Position = segment
 * (x + 7, y + 0Ch) + ChainSegmentOffsets[w >> 1], frame = (w >> 1) low byte, where w is the
 * word at segment +0Ch. Header contradiction: the header calls +0Ch "angle"; by the struct
 * (ProcChainSeg) +0Ch is the last (oldest) word of the 5-entry angleHist (angle >> 3).
 */
export function PlaceLemmingOnChainSegment(w, si, bx) {
  let cx = u16(w.rd16(bx) + 7)
  let dx = u16(w.rd16(bx + 2) + 0x0c)
  let b = w.rd16(bx + 0x0c) >>> 1
  w.wr8(si + L.frame, b)
  b = u16(b * 4)
  cx = u16(cx + w.cs16(u16(b + CHAIN_SEGMENT_OFFSETS)))
  dx = u16(dx + w.cs16(u16(b + CHAIN_SEGMENT_OFFSETS + 2)))
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
}

/**
 * LemmState79OnChain (0x7676-0x767E): PlaceLemmingOnChainSegment(BX = scratch28, DI =
 * scratch2A). Called by name (hub, registered by states/misc.js MISC_HUBS).
 */
export function LemmState79OnChain(w, si) {
  w.call('PlaceLemmingOnChainSegment', { si, bx: w.rd16(si + L.scratch28), di: w.rd16(si + L.scratch2A) })
}

/**
 * FindChainSegmentAtLemming (0x93D5-0x9472). Out: {cf: 1, bx: segment, di: chain} or {cf: 0}.
 * Chains from ChainBase until the index equals ChainCount (`jne`: no early stop for a
 * negative count); chain bbox test signed; then a do-while over the segments (segCount <= 0
 * still tests segment 0), box x in [x+5-a, x+0Bh+a], y in [y+0Ah, y+16h] (all signed, 16-bit
 * sums), a = targetAmp >> 4 (arithmetic).
 */
export function FindChainSegmentAtLemming(w, si) {
  const count = w.rd16(w.at.ChainCount)
  if (count === 0) return { cf: 0 }
  const cx = s16(w.rd16(si + L.x))
  const dx = s16(w.rd16(si + L.y))
  let di = w.at.ChainBase
  let n = 0
  do {
    let bx = u16(di + C.segs)
    if (!(cx < s16(w.rd16(di + C.boxLeft)) || dx < s16(w.rd16(di + C.boxTop)) || cx > s16(w.rd16(di + C.boxRight)) || dx > s16(w.rd16(di + C.boxBottom)))) {
      const a = s16(w.rd16(di + C.targetAmp)) >> 4
      let k = 0
      do {
        const sx = w.rd16(bx)
        const sy = w.rd16(bx + 2)
        if (!(cx < s16(sx + 5 - a) || cx > s16(sx + 0x0b + a) || dx < s16(sy + 0x0a) || dx > s16(sy + 0x16))) return { cf: 1, bx, di }
        bx = u16(bx + SEG_SIZE)
        k = u16(k + 1)
      } while (s16(k) < s16(w.rd16(di + C.segCount)))
    }
    di = u16(di + CHAIN_SIZE)
    n = u16(n + 1)
  } while (n !== w.rd16(w.at.ChainCount))
  return { cf: 0 }
}
