/**
 * The in-memory sprite bank the game builds from an L2SS/L2SF/L2SA/L2SI sprite file (MASKS.DAT,
 * INTERN.DAT, a style's special sprites): what PutBOBInBack/TakeBOBFromBack (and AddBOB) index
 * through MaskIndex/MaskSeg, InternIndex/InternSeg, SpriteIndex/SpriteShapeSeg.
 *
 * Built exactly as L2.RKO's ParseIFF section handlers do (LoadGlobalSpriteFiles 0x1B36 resets
 * SpriteAlloc to 0 for each of MASKS/INTERN, so their offsets start at 0 of their own block):
 *  - L2SS (StyleL2SSHandler 0x215A): the entries' payloads back to back, each payload written
 *    over its own 2-byte size word - (width, height, 4 plane-stream offsets, streams...). The
 *    stored plane offsets are already relative to the concatenated payloads (the file's "array"
 *    convention), so they are used unchanged.
 *  - L2SF (StyleL2SFHandler 0x21D1): the 6-byte (xOff, yOff, shape) records, shape += L2SS base.
 *  - L2SA (LoadL2SASection 0x2232): per group a count n and n frame offsets, each += L2SF base.
 *  - L2SI (LoadL2SISection 0x22A5): the entry offsets, each += L2SA base; SpriteIndex = its base;
 *    SpriteAlloc then rounded up to 16.
 * The section counts themselves are not stored. Runtime lookup (PutBOBInBack 0xBF4): group =
 * [index + 2*id], frame = [group + 2 + 2*frame], i.e. index[0] is entry 0 (not a count).
 */
import { gscmDecompress } from '../../lib/gscm.js'
import { parseForm } from '../../lib/iff.js'

const rd16 = (b, o) => b[o] | (b[o + 1] << 8)

/**
 * @param {Uint8Array} fileBytes  the sprite file (GSCM-compressed or plain FORM)
 * @param {number} [base]  SpriteAlloc before the load (0 for MASKS/INTERN)
 * @returns {{bytes: Uint8Array, index: number, end: number, groups: number}} bytes = the block
 *   image (64 KB), index = SpriteIndex (offset of the L2SI table), end = SpriteAlloc after it
 */
export function buildSpriteBank(fileBytes, base = 0) {
  const raw = String.fromCharCode(...fileBytes.subarray(0, 4)) === 'GSCM' ? gscmDecompress(fileBytes) : fileBytes
  const { sections } = parseForm(raw)
  const out = new Uint8Array(0x10000)
  let alloc = base
  const wr16 = (o, v) => { out[o & 0xffff] = v & 0xff; out[(o + 1) & 0xffff] = (v >> 8) & 0xff }
  // L2SS
  const ss = sections.get('L2SS')
  const ssBase = alloc
  {
    const n = rd16(ss, 0)
    let p = 2
    for (let i = 0; i < n; i++) {
      const size = rd16(ss, p)
      out.set(ss.subarray(p + 2, p + 2 + size), alloc)
      alloc += size
      p += 2 + size
    }
  }
  // L2SF
  const sf = sections.get('L2SF')
  const sfBase = alloc
  {
    const n = rd16(sf, 0)
    for (let i = 0; i < n; i++) {
      const o = 2 + i * 6
      wr16(alloc + i * 6, rd16(sf, o))
      wr16(alloc + i * 6 + 2, rd16(sf, o + 2))
      wr16(alloc + i * 6 + 4, rd16(sf, o + 4) + ssBase)
    }
    alloc += sf.length - 2
  }
  // L2SA
  const sa = sections.get('L2SA')
  const saBase = alloc
  let groups
  {
    groups = rd16(sa, 0)
    let p = 2
    let q = alloc
    for (let g = 0; g < groups; g++) {
      const n = rd16(sa, p)
      wr16(q, n)
      p += 2; q += 2
      for (let k = 0; k < n; k++) { wr16(q, rd16(sa, p) + sfBase); p += 2; q += 2 }
    }
    alloc += sa.length - 2
  }
  // L2SI
  const si = sections.get('L2SI')
  const index = alloc
  {
    const n = rd16(si, 0)
    for (let i = 0; i < n; i++) wr16(alloc + i * 2, rd16(si, 2 + i * 2) + saBase)
    alloc += si.length - 2
    alloc = (alloc + 15) & ~15
  }
  return { bytes: out, index, end: alloc, groups: rd16(si, 0) }
}

/**
 * The shapes of a bank as the runtime resolves them: [{id, frames: [{xOff, yOff, shape,
 * width, height}]}] for ids 0..groups-1.
 */
export function listSpriteFrames(bank) {
  const b = bank.bytes
  const out = []
  for (let id = 0; id < bank.groups; id++) {
    const g = rd16(b, bank.index + id * 2)
    const n = rd16(b, g)
    const frames = []
    for (let f = 0; f < n; f++) {
      const fr = rd16(b, g + 2 + f * 2)
      const shape = rd16(b, fr + 4)
      frames.push({ xOff: (rd16(b, fr) << 16) >> 16, yOff: (rd16(b, fr + 2) << 16) >> 16, shape, width: rd16(b, shape), height: rd16(b, shape + 2) })
    }
    out.push({ id, frames })
  }
  return out
}
