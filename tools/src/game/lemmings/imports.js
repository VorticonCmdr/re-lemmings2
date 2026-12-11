/**
 * Routines of other modules that the lemming code calls (CALLF), transcribed here so the
 * PROCESS transcriptions can run without the emulator. Registered by name in states/core.js
 * and reached with `w.call(name, regs)` (named-routine convention: input registers in, output
 * registers/flags out).
 */
import { u16 } from './world.js'

/** MapVars (MAP export, VGA shared) field offsets used here (docs/asm/structs.vga.json). */
const MAP_MAPSEG = 0x0c
const MAP_ROWTABLE = 0x10

/** Shared cell addressing of GetCollision/GetPureCollision (L2 0x3688-0x36AD). */
function readCell(w, cx, dx) {
  const seg = w.rd16(w.at.MAP + MAP_MAPSEG)
  dx = (dx >>> 2) & 0xfffe
  let di = u16(w.rd16(w.at.MAP + MAP_ROWTABLE) + dx)
  di = w.rd16(di)
  cx = (cx >>> 2) & 0xfffc
  di = u16(di + cx)
  const swap = (v) => ((v & 0xff) << 8) | (v >> 8)
  return { bx: swap(w.farRd16(seg, di)), ax: swap(w.farRd16(seg, u16(di + 2))), cx, dx, di, es: seg }
}

/**
 * GetCollision (L2.RKO 0x3688-0x36AF, far). In: {cx: x, dx: y}. Out: BX = MapCell word 0
 * (flags), AX = word 1 (both byte-swapped from the big-endian cell), CX = (x >> 2) & ~3,
 * DX = (y >> 2) & ~1, DI = cell offset in MAP.mapSeg, ES = MAP.mapSeg.
 */
export function GetCollision(w, { cx, dx }) {
  return readCell(w, cx, dx)
}

/**
 * GetPureCollision (L2.RKO 0x36B0-0x36FC, far). Same cell; class = (word1 & 1800h) >> 11.
 * Class 2 (terrain): CF = 1, AX = BX = (word0 & 0FC0h) >> 6 (0 exit, 1 water, 2 ice).
 * Otherwise CF = 0, AX = class, BX = word 0.
 */
export function GetPureCollision(w, regs) {
  const r = readCell(w, regs.cx, regs.dx)
  const cls = (r.ax & 0x1800) >> 11
  if (cls !== 2) return { ...r, ax: cls, cf: 0 }
  const sub = (r.bx & 0x0fc0) >> 6
  return { ...r, ax: sub, bx: sub, cf: 1 }
}
