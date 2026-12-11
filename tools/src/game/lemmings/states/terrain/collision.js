/**
 * CheckLevelCollisionAlongDeltaTable - the steel check of the terrain-removing skills (hub:
 * also used by the flyers' Twister, which reaches it by name).
 */
import { L } from '../../record.js'
import { u16 } from '../../world.js'

/**
 * CheckLevelCollisionAlongDeltaTable (PROCESS 0x3835-0x3876).
 * In: {si, di: CS offset of the (dx, dy) word pairs, ax: count}.
 * Each point is (x + dx (negated unless dir == 1), y - 1 + dy), always relative to the lemming;
 * GetCollision (L2.RKO) gives the cell's word 0 in BX; steel = bit 1000h set and 4000h
 * (background) clear -> FXNumber = 6, CF = 1.
 * Out (all registers the original leaves): {cf, ax, bx, cx, dx, di}.
 *  - steel: AX = lemming x (the 4th of the four `pop ax`), BX/CX/DX/DI = GetCollision's
 *    outputs for that point. Callers use CF, and SCOOPER uses BH (`mov bl,0; jmp
 *    TransitionLemmState`, 0x5374), so the requested state carries the cell's flag byte in BH.
 *  - none: CF = 0, AX = 0, BX = last cell word 0, CX = x, DX = y - 1, DI past the table.
 * Quirk kept: a count of 0 runs 65536 points (`dec ax; jne`).
 */
export function CheckLevelCollisionAlongDeltaTable(w, { si, di, ax }) {
  const cx = w.rd16(si + L.x)
  const dx = u16(w.rd16(si + L.y) - 1)
  let bx = 0
  for (;;) {
    let d = w.cs16(di)
    if (w.rd16(si + L.dir) !== 1) d = u16(-d)
    const r = w.call('GetCollision', { cx: u16(cx + d), dx: u16(dx + w.cs16(di + 2)) })
    bx = r.bx
    if (!(bx & 0x4000) && (bx & 0x1000)) {
      w.wr16(w.at.FXNumber, 6)
      return { cf: 1, ax: cx, bx, cx: r.cx, dx: r.dx, di: r.di }
    }
    di = u16(di + 4)
    ax = u16(ax - 1)
    if (ax === 0) return { cf: 0, ax, bx, cx, dx, di }
  }
}
