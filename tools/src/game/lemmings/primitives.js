/**
 * Terrain and record primitives from PROCESS.RKO, transcribed one function per routine.
 * Register outputs are returned as objects named after the registers/flags (16-bit values).
 * Offsets are PROCESS code offsets (asm/PROCESS.asm `;@` markers).
 */
import { L } from './record.js'
import { u16 } from './world.js'

/**
 * TestTerrainBit (0xD2B-0xD4C): AL = PMASK[stride*DX + CX/8] & (80h >> (CX & 7)).
 * Out: AL, AH = bit mask, DI = byte offset, ZF = (AL == 0). Destroys: CL &= 7 (CH kept),
 * DX = high word of stride*DX (from MUL), ES.
 */
export function TestTerrainBit(w, cx, dx) {
  const prod = w.rd16(w.at.PMASK) * dx
  const di = u16(prod + (cx >>> 3))
  const ah = 0x80 >> (cx & 7)
  const al = w.pmask[di] & ah
  return { al, ah, di, zf: al === 0 ? 1 : 0, cx: (cx & 0xff00) | (cx & 7), dx: (prod >>> 16) & 0xffff }
}

/**
 * ProbeTerrainHeight (0x4E7F-0x4F10). In: SI lemming, CX = x, DX = y.
 * Note: CX += Lemming.dir first, so the probe is one pixel ahead (the asm header says "offset
 * from the lemming's own X"; the code adds the facing).
 *  - y-1 solid: scans up y-2..y-5; first clear row k -> DX = k+1, AL = 0, CF = 0, ZF = 0;
 *    all solid -> DX = y, AL = bit, CF = 1 (a wall).
 *  - y-1 clear: scans y..y+3; first solid row -> DX = it, AL = bit, CF = 0, ZF = 0;
 *    none -> DX = y+3, AX = 0, ZF = 1 (no ground).
 * Out also: CX = x + dir, BP = y, BX = row stride, DI = last byte offset tested.
 */
export function ProbeTerrainHeight(w, si, cx, dx) {
  cx = u16(cx + w.rd16(si + L.dir))
  const bp = dx
  const bx = w.rd16(w.at.PMASK)
  let di = u16(bx * dx + (cx >>> 3))
  const ah = 0x80 >> (cx & 7)
  const pm = w.pmask
  dx = u16(dx - 1)
  di = u16(di - bx)
  let al = pm[di] & ah
  if (al) {
    for (let k = 0; k < 4; k++) {
      dx = u16(dx - 1)
      di = u16(di - bx)
      al = pm[di] & ah
      if (!al) return { cx, dx: u16(dx + 1), al: 0, ah, bx, di, bp, cf: 0, zf: 0 }
    }
    return { cx, dx: bp, al, ah, bx, di, bp, cf: 1, zf: 0 }
  }
  for (let k = 0; k < 4; k++) {
    dx = u16(dx + 1)
    di = u16(di + bx)
    al = pm[di] & ah
    if (al) return { cx, dx, al, ah, bx, di, bp, cf: 0, zf: 0 }
  }
  return { cx, dx, al: 0, ah: 0, bx, di, bp, cf: 0, zf: 1 }
}

/**
 * ScanColumnUpForTerrain (0x7401-0x7418). In: CX = x, DX + BX = start y, AX = extra rows
 * (AX+1 pixels tested going up). Out: first solid pixel -> ZF = 0, AX = TestTerrainBit's AX,
 * BX = rows left; none -> ZF = 1, AX = 0, BX = -1 (for AX >= 0). DI from the last test.
 */
export function ScanColumnUpForTerrain(w, cx, dx, ax, bx) {
  let y = u16(dx + bx)
  bx = ax
  let t
  for (;;) {
    t = TestTerrainBit(w, cx, y)
    if (t.al) return { ax: (t.ah << 8) | t.al, bx, di: t.di, zf: 0 }
    y = u16(y - 1)
    bx = u16(bx - 1)
    if (bx & 0x8000) return { ax: 0, bx, di: t.di, zf: 1 }
  }
}

/**
 * LookupLemmingAnim (0x7E60-0x7E83): finds animation id AL in LemmingLoadList (count byte,
 * then 5-byte {id, offset, segment}) and stores the far pointer in Lemming.anim. Not found:
 * unchanged. Quirk kept: a count of 0 scans 65536 records (LOOP with CX = 0).
 */
export function LookupLemmingAnim(w, si, al) {
  let di = w.at.LemmingLoadList
  let cx = w.rd8(di)
  di = u16(di + 1)
  do {
    if (al === w.rd8(di)) {
      w.wr16(si + L.anim, w.rd16(di + 1))
      w.wr16(si + L.anim + 2, w.rd16(di + 3))
      return
    }
    di = u16(di + 5)
    cx = u16(cx - 1)
  } while (cx !== 0)
}

/**
 * RemoveLemming (0x3775-0x3794): frees the slot (x = -1). SUPER LEMMING (25h) clears +1Ah of
 * the object it carries ([si+22h]); LASER BLASTER (17h) re-enables SkillCooldownFlags[2].
 */
export function RemoveLemming(w, si) {
  const state = w.rd16(si + L.state)
  if (state === 0x25) w.wr16(w.rd16(si + L.vx) + 0x1a, 0)
  else if (state === 0x17) w.wr8(w.at.SkillCooldownFlags + 2, 1)
  w.wr16(si + L.x, 0xffff)
}
