/**
 * VGA.RKO point plotters: DrawPointList (0x38AA, far; chain-coded lines - the POLE VAULTER's pole,
 * the SKIER trail, the ropes) and DrawExpPoints (0x3B32, far; the EXPLODER's particle burst).
 * Faithful transcriptions (asm/VGA.asm); VRAM/ports through `world.vga`.
 *
 * DS: DrawLemmSprites calls both with DS = PROCESS's code segment (`mov bp,cs; mov ds,bp` - the
 * tables are PROCESS code bytes), DrawRopes calls DrawPointList with DS = shared. The callers'
 * register objects carry no DS, so `regs.ds` (segs.js SHARED / CODE / a segment) is optional and
 * defaults per routine (see registerVgaDrawImports in index.js).
 */
import { NotTranscribed } from '../lemmings/world.js'
import { VS, segBytes, rd16, u16, s16 } from './segs.js'

/** PointListPlaneMapMask (0x3A8D) / ExpPointPlaneMapMask (0x3BE7): Map Mask for x&3 */
const PLANE_MAPMASK = [0x102, 0x202, 0x402, 0x802]
const GC_WRITE_MODE0 = [0x0001, 0x0003, 0x4005, 0xff08]

/** PointListStepTable (0x3A6D): direction nibble (+ 8 when mirrored) -> step */
const STEPS = ['up', 'upRight', 'right', 'downRight', 'down', 'downLeft', 'left', 'upLeft',
  'up', 'upLeft', 'left', 'downLeft', 'down', 'downRight', 'right', 'upRight']

/**
 * DrawPointList. In: CX/DX = x/y (map), DS:SI -> table of list offsets, BX = list index, AL =
 * step count (0: the list's first byte), AH = flags (bit 7 mirror x, bit 6 stop on a PMASK hit).
 * List: [count], start dx, start dy (signed bytes, dx negated when mirrored), then one direction
 * per nibble (high first). Each point inside the view (clip bits: x < 0 or > 180h, y < 0 or > D0h
 * at the start; the steps use x <= 10h (unsigned) / > 160h) is plotted in colour 4 on the draw
 * page and its cell set in the current dirty map; with bit 6 the PMASK bit under each point
 * (also outside the view) is tested after plotting.
 * Out: AX = AL - steps left (AL sign-extended), CF set = stopped on terrain.
 * A count of 0 runs 65536 steps (word counter). Direction nibbles 8..15 with the mirror flag
 * index past the 16-entry table (code bytes): NotTranscribed.
 */
export function DrawPointList(w, { ax = 0, bx = 0, cx = 0, dx = 0, si = 0, ds } = {}) {
  const D = segBytes(w, ds)
  const A = w.at.VGA
  const vga = w.vga
  const P = w.pmask
  const stride = w.rd16(w.at.PMASK)
  const stepCount = ax & 0xff
  let flags = (ax >> 8) & 0xff
  si = rd16(D, u16(bx * 2 + si))
  let al = ax & 0xff
  if (al !== 0) si = u16(si + 1)
  else { al = D[si]; si = u16(si + 1) }
  let left = al
  let a = (D[si] << 24) >> 24
  si = u16(si + 1)
  let mirror = 0
  if (flags & 0x80) { a = -a; mirror = 0x10 }
  cx = u16(cx + a)
  a = (D[si] << 24) >> 24
  si = u16(si + 1)
  dx = u16(dx + a)
  let pb = u16(Math.imul(stride, s16(dx)))
  pb = u16(pb + (s16(cx) >> 3))
  let pmaskBit = 0x80 >> (cx & 7)
  cx = u16(cx - w.rd16(A + VS.MAP) - 0x10)
  dx = u16(dx - w.rd16(A + VS.MAP + 2))
  flags &= 0xf0
  if (s16(cx) < 0) flags |= 8
  if (s16(cx) > 0x180) flags |= 4
  if (s16(dx) < 0) flags |= 1
  if (s16(dx) > 0xd0) flags |= 2
  let planeBit = PLANE_MAPMASK[cx & 3] >> 8
  let di = u16(Math.imul(0x60, s16(dx)))
  for (const v of GC_WRITE_MODE0) vga.out(0x3ce, v, 2)
  di = u16(di + (s16(cx) >> 2) + w.rd16(A + VS.xPhase) + w.rd16(A + VS.drawPage))

  const rol8 = (v) => ((v << 1) | (v >> 7)) & 0xff
  const ror8 = (v) => ((v >> 1) | (v << 7)) & 0xff
  const step = {
    up() {
      pb = u16(pb - stride); di = u16(di - 0x60); dx = u16(dx - 1)
      if (dx & 0x8000) flags |= 1; else flags &= 0xfe
    },
    down() {
      pb = u16(pb + stride); di = u16(di + 0x60); dx = u16(dx + 1)
      if (dx & 0x8000) flags |= 1; else flags &= 0xfe
      if (s16(dx) > 0xd0) flags |= 2; else flags &= 0xfd
    },
    right() {
      planeBit = rol8(planeBit)
      if (planeBit === 0x10) { di = u16(di + 1); planeBit = 1 }
      const c = pmaskBit & 1
      pmaskBit = ror8(pmaskBit)
      if (c) pb = u16(pb + 1)
      cx = u16(cx + 1)
      if (cx & 0x8000) flags |= 8; else flags &= 0xf7
      if (s16(cx) > 0x160) flags |= 4; else flags &= 0xfb
    },
    left() {
      const c = planeBit & 1
      planeBit = ror8(planeBit)
      if (c) { di = u16(di - 1); planeBit = 8 }
      const c2 = pmaskBit & 0x80
      pmaskBit = rol8(pmaskBit)
      if (c2) pb = u16(pb - 1)
      cx = u16(cx - 1)
      if (cx > 0x10) flags &= 0xf7; else flags |= 8
    },
    downRight() { step.down(); step.right() },
    upRight() { step.up(); step.right() },
    downLeft() { step.down(); step.left() },
    upLeft() { step.up(); step.left() },
  }
  const plot = () => {
    if (flags & 0x0f) return
    vga.out(0x3c4, (planeBit << 8) | 0x02, 2)
    vga.write(di, 4)
    const d = u16(w.rd16(u16(A + VS.DirtyMapRowOffsets + (dx >>> 3) * 2)) + (cx >>> 3) + w.rd16(A + VS.DirtyMapPtrs))
    w.wr8(d, 1)
  }
  const hit = () => (flags & 0x40) !== 0 && (P[pb] & pmaskBit) !== 0
  const doStep = (nib2) => {
    const idx = (nib2 + mirror) >> 1
    if (idx >= 16) throw new NotTranscribed(`DrawPointList direction index ${idx} is past PointListStepTable`)
    step[STEPS[idx]]()
  }
  const out = (cf) => ({ ax: u16(((stepCount << 24) >> 24) - left), cf })
  for (;;) {
    plot()
    if (hit()) return out(1)
    left = u16(left - 1)
    if (left === 0) return out(0)
    doStep((D[si] & 0xf0) >> 3)
    plot()
    if (hit()) return out(1)
    left = u16(left - 1)
    if (left === 0) return out(0)
    doStep((D[si] & 0x0f) << 1)
    si = u16(si + 1)
  }
}

/**
 * DrawExpPoints. In: CX/DX = x/y (map), DS:SI -> 80 (dx, dy) signed byte pairs. dx = -80h marks
 * an unused entry (skipped, the colour not advanced). Points with view x <= 10h or >= 170h, or y
 * outside 0..CFh are not drawn but advance the colour. Drawn: one pixel of the colour on the draw
 * page, its cell set in the current dirty map; colour = (colour + 1) & 0Fh per point.
 * Correction to the header ("AL = first colour"): AX is overwritten by the GC setup before the
 * loop (`mov ax,0A000h; mov es,ax` at 0x3B56), so the colours always start at 0 - the AX = PROCESS
 * code segment its only caller (DrawLemmSprites) passes is irrelevant.
 */
export function DrawExpPoints(w, { cx = 0, dx = 0, si = 0, ds } = {}) {
  const D = segBytes(w, ds)
  const A = w.at.VGA
  const vga = w.vga
  cx = u16(cx - w.rd16(A + VS.MAP) - 0x10)
  dx = u16(dx - w.rd16(A + VS.MAP + 2))
  for (const v of GC_WRITE_MODE0) vga.out(0x3ce, v, 2)
  let al = 0 // AX = A000h
  for (let bp = 0x50; bp > 0; bp--) {
    const ex = (D[si] << 24) >> 24
    const x = u16(cx + ex)
    const y = u16(dx + ((D[u16(si + 1)] << 24) >> 24))
    si = u16(si + 2)
    if ((ex & 0xff) === 0x80) continue
    if (s16(x) > 0x10 && s16(x) < 0x170 && !(y & 0x8000) && s16(y) < 0xd0) {
      const di = u16(Math.imul(0x60, s16(y)) + (s16(x) >> 2) + w.rd16(A + VS.xPhase) + w.rd16(A + VS.drawPage))
      vga.out(0x3c4, PLANE_MAPMASK[x & 3], 2)
      vga.write(di, al)
      const d = u16(w.rd16(u16(A + VS.DirtyMapRowOffsets + (y >>> 3) * 2)) + (x >>> 3) + w.rd16(A + VS.DirtyMapPtrs))
      w.wr8(d, 1)
    }
    al = (al + 1) & 0x0f
  }
}
