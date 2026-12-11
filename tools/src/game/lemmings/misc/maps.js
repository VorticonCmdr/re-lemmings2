/**
 * The Attractor zone bits in the level collision map and the Classic-tribe Blocker field map,
 * with the activations that stamp them (family misc). Hub routines: core's OnLeaveLemmState
 * calls ClearAttractorFlags/RestampAllAttractors/ClearBlockerMap/RebuildBlockerMap by name.
 */
import { L, LEMMING_SIZE } from '../record.js'
import { u16, s16 } from '../world.js'
import { setCategory } from '../transition.js'

/** MapVars (MAP export) fields read here. */
const MAP_WIDTH = 0x04
const MAP_HEIGHT = 0x06
const MAP_ROWBYTES = 0x08
const MAP_MAPSEG = 0x0c
/** CircleMask16 (PROCESS 0x946): 10 rows read (an 11th word follows). */
const CIRCLE_MASK16 = 0x946

/**
 * StampAttractorZone (0x8BA-0x945): ORs bit 20h into byte 0 (the high byte of the big-endian
 * word 0) of every collision cell under CircleMask16 around (x - 80h, y - 28h).
 * Left clipping: x - 80h < 0 (signed) -> the mask is shifted left by (-(x-80h)) >> 4 cells
 * and only 16 - shift cells are walked from column 0. Quirks kept: the shift count is CL
 * (masked to 5 bits by the CPU) while the cell count is the full 16-bit 16 - shift, so for
 * x in 8000h+80h.. the "shift" is large, CL & 31 small and the walk runs ~64K cells (only the
 * first 16 can hit, the mask is shifted out after that); the bounds test is signed
 * (cell x/y < 0 or >= MAP width/height skipped) but the cell pointer still advances.
 */
export function StampAttractorZone(w, si) {
  let shift = 0
  let cx = u16(w.rd16(si + L.x) - 0x80)
  let dx = w.rd16(si + L.y)
  if (cx & 0x8000) {
    shift = u16(-cx) >>> 4
    cx = 0
  }
  dx = u16(dx - 0x28)
  if (dx & 0x8000) dx = 0
  const g = w.call('GetCollision', { cx, dx })
  let bp = dx
  const ax0 = cx
  let di = g.di
  const es = g.es
  const width = s16(w.rd16(w.at.MAP + MAP_WIDTH))
  const height = s16(w.rd16(w.at.MAP + MAP_HEIGHT))
  for (let row = 0, bx = CIRCLE_MASK16; row < 10; row++, bx += 2) {
    let mask = (w.cs16(bx) << (shift & 0x1f)) & 0xffff
    let n = u16(16 - shift)
    let ax = ax0
    let d = di
    // `loop` until CX = 0; once the mask is empty nothing more can be written
    while (n !== 0 && mask !== 0) {
      const carry = mask & 0x8000
      mask = (mask << 1) & 0xffff
      if (carry && !(ax & 0x8000) && !(bp & 0x8000) && s16(ax) < width && s16(bp) < height) {
        w.farWr8(es, d, w.farRd8(es, d) | 0x20)
      }
      ax = u16(ax + 0x10)
      d = u16(d + 4)
      n = u16(n - 1)
    }
    bp = u16(bp + 8)
    di = u16(di + w.rd16(w.at.MAP + MAP_ROWBYTES))
  }
}

/**
 * RestampAllAttractors (0x95C-0x97D): StampAttractorZone for each of the TotalReleased records
 * in state 6. Quirks kept: free slots (x = -1) still in state 6 are stamped too; the register
 * restore order is swapped (AX and CX come back exchanged - no visible effect here).
 */
export function RestampAllAttractors(w) {
  let si = w.at.Lemmings
  for (let cx = w.rd16(w.at.TotalReleased); cx !== 0; cx = u16(cx - 1)) {
    if (w.rd16(si + L.state) === 6) StampAttractorZone(w, si)
    si = u16(si + LEMMING_SIZE)
  }
}

/** ClearAttractorFlags (0x97E-0x996): clears bit 20h of byte 0 of the first 7B3h cells of MAP.mapSeg. */
export function ClearAttractorFlags(w) {
  const es = w.rd16(w.at.MAP + MAP_MAPSEG)
  for (let i = 0, di = 0; i < 0x7b3; i++, di += 4) w.farWr8(es, di, w.farRd8(es, di) & 0xdf)
}

/** IsBlockerFieldCell (0x9FC-0xA09): ZF = byte ES:[DI] is 1, 3 or 2. */
export function IsBlockerFieldCell(w, es, di) {
  const al = w.farRd8(es, di)
  return { al, zf: al === 1 || al === 3 || al === 2 ? 1 : 0 }
}

/**
 * StampBlockerField (0x997-0x9FB): the 3x3 field at ((x-4)>>2, (y-6)>>2) (unsigned shifts,
 * 148h bytes per row, 16-bit offset) in the SpareBlockSeg map. Any cell already 1/2/3 -> CF = 1,
 * nothing written; else rows of 1, 3, 2 and CF = 0. Out also CX, the row counter of its
 * `loop` (0 after a stamp, 3/2/1 when row 0/1/2 was occupied) - RebuildBlockerMap's loop
 * counter is CX too (see there).
 */
export function StampBlockerField(w, si) {
  const cx = u16(w.rd16(si + L.x) - 4) >>> 2
  const dx = u16(w.rd16(si + L.y) - 6) >>> 2
  const di0 = u16(0x148 * dx + cx)
  const es = w.rd16(w.at.SpareBlockSeg)
  let di = di0
  for (let r = 0; r < 3; r++) {
    for (let k = 0; k < 3; k++) {
      if (IsBlockerFieldCell(w, es, di).zf) return { cf: 1, cx: 3 - r }
      if (k < 2) di = u16(di + 1)
    }
    di = u16(di + 0x146)
  }
  di = di0
  for (let r = 0; r < 3; r++) {
    for (const v of [1, 3, 2]) { w.farWr8(es, di, v); di = u16(di + 1) }
    if (r < 2) di = u16(di + 0x145)
  }
  return { cf: 0, cx: 0 }
}

/**
 * RebuildBlockerMap (0xA0A-0xA35): CurrentStyle 0 only: ClearBlockerMap, then StampBlockerField
 * for each of the TotalReleased records in state 33h (free slots included, CF ignored).
 * Original bug kept: StampBlockerField destroys CX, which is this loop's `loop` counter - after a
 * successful stamp CX = 0 and the `loop` wraps it to FFFFh, so the scan goes on for 65535 more
 * 42h-byte "records", wrapping round the whole shared segment many times and stamping a field
 * wherever a word 33h sits at +10h (positions from +0/+2); after a refused stamp it continues
 * with CX = 2/1/0 (row 0/1/2 occupied), i.e. a shortened or again wrapped scan.
 */
export function RebuildBlockerMap(w) {
  if (w.rd16(w.at.CurrentStyle) !== 0) return
  ClearBlockerMap(w)
  let si = w.at.Lemmings
  let cx = w.rd16(w.at.TotalReleased)
  if (cx === 0) return
  do {
    if (w.rd16(si + L.state) === 0x33) cx = StampBlockerField(w, si).cx
    si = u16(si + LEMMING_SIZE)
    cx = u16(cx - 1)
  } while (cx !== 0)
}

/** ClearBlockerMap (0xA36-0xA43): zeroes 1EC0h words of SpareBlockSeg from offset 0 (any tribe). */
export function ClearBlockerMap(w) {
  const es = w.rd16(w.at.SpareBlockSeg)
  for (let di = 0; di < 0x3d80; di++) w.farWr8(es, di, 0)
}

/** ActivateAttractor (0x7FD3-0x7FE1), entries 6 and 96-106: state 6, StampAttractorZone, category 1. */
export function ActivateAttractor(w, si) {
  w.wr16(si + L.state, 6)
  StampAttractorZone(w, si)
  setCategory(w, 1)
  return 0
}

/**
 * ActivateBlocker (0x8239-0x8249), entry 51: StampBlockerField; refused (CF) -> returns CF with
 * TransitionCategory untouched (quirk: every other refusal sets it to 0); else state 33h,
 * category 1. Note the field is stamped on every tribe, while RebuildBlockerMap only runs on
 * Classic.
 */
export function ActivateBlocker(w, si) {
  if (StampBlockerField(w, si).cf) return 1
  w.wr16(si + L.state, 0x33)
  setCategory(w, 1)
  return 0
}
