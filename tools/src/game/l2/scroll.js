/**
 * L2.RKO's scroll engine as the frame loop drives it (asm/L2.asm 0x375C-0x3B4A): MoveScreen and
 * its four 8-pixel steps (the next view position in SCREEN1/MAP1, the snapshot blocks), DrawStrips
 * (snapshot -> VGA's SCREEN/MAP, then the VGA strip routines) and SwapBuffers (page rotation,
 * run from the timer tick). Pure memory logic apart from the named VGA calls.
 *
 * SCREEN1 (0x545E) mirrors VGA's SCREEN: +0 row offset in the 8-row cell ((y & 7) * stride),
 * +2 byte column, +6/+8/+0Ah page offsets, +0Ch row counter, +0Eh row stride, +10h wrap limit,
 * +12h..+18h page bases, +20h redraw flags. MAP1 (0x5480) mirrors MAP: +0 x, +2 y, +16h min y,
 * +18h max x, +1Ah max y. SCROLLflags1 (0x545D): at-edge / moved bits.
 */
import { vcall } from './input.js'

const u16 = (v) => v & 0xffff
const s16 = (v) => (v << 16) >> 16

export const SC = Object.freeze({
  SCROLLflags: 0x545c,
  SCROLLflags1: 0x545d,
  SCREEN1: 0x545e,
  MAP1: 0x5480,
  SwapFlag: 0x54a2,
  EdgeScrollOff: 0x283b,
})

/** SwapBuffers 0x375C (far): only when SwapFlag = 0FFh (cleared): rotate/swap the page offsets, WaitBlank */
export function SwapBuffers(ctx) {
  const { m } = ctx
  const L = m.L
  if (m.s16(L(SC.SwapFlag)) !== 0xff) return
  m.ws16(L(SC.SwapFlag), 0)
  const SCREEN = m.at.SCREEN
  const S1 = L(SC.SCREEN1)
  const flags = m.s16(SCREEN + 0x20)
  if (flags & 0xc0) {
    if (flags & 0x40) m.ws16(S1 + 0x20, m.s16(S1 + 0x20) | 1)
    const ax = m.s16(SCREEN + 8)
    const cx = m.s16(SCREEN + 0x0a)
    const dx = m.s16(SCREEN + 6)
    m.ws16(SCREEN + 6, ax); m.ws16(SCREEN + 8, cx); m.ws16(SCREEN + 0x0a, dx)
    m.ws16(S1 + 6, ax); m.ws16(S1 + 8, cx); m.ws16(S1 + 0x0a, dx)
  } else {
    // 0x37C9: two pages - SCREEN+6/+8 swapped, SCREEN1+6/+8 swapped among themselves
    const ax = m.s16(SCREEN + 6)
    m.ws16(SCREEN + 6, m.s16(SCREEN + 8)); m.ws16(SCREEN + 8, ax)
    const bx = m.s16(S1 + 6)
    m.ws16(S1 + 6, m.s16(S1 + 8)); m.ws16(S1 + 8, bx)
  }
  vcall(ctx, 'WaitBlank')
}

/**
 * DrawStrips 0x37DF (far): SCREEN <- SCREEN1 (22h bytes), MAP <- MAP1 (1Ch), SCROLLflags =
 * SCROLLflags1, then VGA DrawTopStrip / DrawBottomStrip / DrawLeftStrip / DrawRightStrip per
 * SCREEN+20h bits 4 / 2 / 10h / 8 (each re-tested after the previous call).
 */
export function DrawStrips(ctx) {
  const { m } = ctx
  const L = m.L
  m.copy(m.S, m.at.SCREEN, m.S, L(SC.SCREEN1), 0x22)
  m.copy(m.S, m.at.MAP, m.S, L(SC.MAP1), 0x1c)
  m.ws8(L(SC.SCROLLflags), m.s8(L(SC.SCROLLflags1)))
  const f = () => m.s16(m.at.SCREEN + 0x20)
  if (f() & 4) vcall(ctx, 'DrawTopStrip')
  if (f() & 2) vcall(ctx, 'DrawBottomStrip')
  if (f() & 0x10) vcall(ctx, 'DrawLeftStrip')
  if (f() & 8) vcall(ctx, 'DrawRightStrip')
}

/**
 * MoveScreen 0x38B6 (far): SCREEN1+20h = 0, SCROLLflags1 &= 5; unless vertical edge scrolling is
 * off ([283Bh] = 0FFh): CURSOR y = 8 -> ScrollUpStep, = 0D0h -> ScrollDownStep; then CURSOR x =
 * 18h -> ScrollLeftStep, = 158h -> ScrollRightStep.
 */
export function MoveScreen(ctx) {
  const { m } = ctx
  const L = m.L
  m.ws16(L(SC.SCREEN1 + 0x20), 0)
  m.ws8(L(SC.SCROLLflags1), m.s8(L(SC.SCROLLflags1)) & 5)
  if (m.s16(L(SC.EdgeScrollOff)) !== 0xff) {
    const y = m.s16(m.at.CURSOR + 2)
    if (y === 8) ScrollUpStep(ctx)
    else if (y === 0xd0) ScrollDownStep(ctx)
  }
  const x = m.s16(m.at.CURSOR)
  if (x === 0x18) ScrollLeftStep(ctx)
  else if (x === 0x158) ScrollRightStep(ctx)
}

function orFlags1(m, v) { m.ws8(m.L(SC.SCROLLflags1), m.s8(m.L(SC.SCROLLflags1)) | v) }
function andFlags1(m, v) { m.ws8(m.L(SC.SCROLLflags1), m.s8(m.L(SC.SCROLLflags1)) & v) }
function orS1(m, v) { const o = m.L(0x547e); m.ws16(o, m.s16(o) | v) }
const w16 = (m, off, v) => m.ws16(m.L(off), u16(v))
const r16 = (m, off) => m.s16(m.L(off))

/** ScrollUpStep 0x38F5 */
export function ScrollUpStep(ctx) {
  const { m } = ctx
  const old = r16(m, 0x5482)
  let ax = u16(old - 8)
  if (s16(ax) < s16(r16(m, 0x5496))) ax = r16(m, 0x5496)
  else { orFlags1(m, 0x20); andFlags1(m, 0xfe) }
  w16(m, 0x5482, ax)
  w16(m, 0x545e, (ax & 7) * r16(m, 0x546c))
  if ((ax & 0xfff8) === (old & 0xfff8)) return
  let si = 0x5468
  const bp0 = r16(m, 0x546e)
  w16(m, 0x546a, r16(m, 0x546a) + 8)
  if (r16(m, 0x546a) > bp0) {
    w16(m, 0x546a, 8)
    const dx = r16(m, 0x5460) & 0xfffc
    const a = u16(r16(m, 0x5474) + dx)
    const b = u16(r16(m, 0x5472) + dx)
    const c = u16(r16(m, 0x5476) + dx)
    if (r16(m, 0x5466) !== b) {
      w16(m, 0x5466, c); w16(m, 0x5464, b); w16(m, 0x5468, a)
      orS1(m, 0x20)
    } else {
      orS1(m, 0x40)
      w16(m, 0x5466, c); w16(m, 0x5464, a); w16(m, 0x5468, b)
      si = 0x5464
    }
  }
  // loc_398E
  const bp = u16(r16(m, 0x546c) << 3)
  w16(m, 0x5466, r16(m, 0x5466) - bp)
  w16(m, 0x5464, r16(m, 0x5464) - bp)
  w16(m, 0x5468, r16(m, 0x5468) - bp)
  if (r16(m, si) < r16(m, 0x5474)) w16(m, si, (r16(m, 0x5460) & 0xfffc) + r16(m, 0x5470) - bp)
  orS1(m, 4)
}

/** ScrollDownStep 0x39C2 */
export function ScrollDownStep(ctx) {
  const { m } = ctx
  if (m.s8(m.L(SC.SCROLLflags1)) & 1) return
  const old = r16(m, 0x5482)
  let ax = u16(old + 8)
  const bx = r16(m, 0x549a)
  if (s16(ax) < s16(bx)) orFlags1(m, 0x10)
  else { ax = bx; orFlags1(m, 3) }
  w16(m, 0x5482, ax)
  w16(m, 0x545e, (ax & 7) * r16(m, 0x546c))
  if ((ax & 0xfff8) === (old & 0xfff8)) return
  const d = u16(r16(m, 0x546c) << 3)
  w16(m, 0x5466, r16(m, 0x5466) + d)
  w16(m, 0x5464, r16(m, 0x5464) + d)
  w16(m, 0x5468, r16(m, 0x5468) + d)
  const lim = r16(m, 0x546e)
  const cnt = u16(r16(m, 0x546a) - 8)
  w16(m, 0x546a, cnt)
  if (cnt === 0 || (cnt & 0x8000)) {
    w16(m, 0x546a, lim)
    const dx = r16(m, 0x5460) & 0xfffc
    const a = u16(r16(m, 0x5474) + dx)
    const b = u16(r16(m, 0x5472) + dx)
    const c = u16(r16(m, 0x5476) + dx)
    if (r16(m, 0x5466) !== b) {
      w16(m, 0x5466, a); w16(m, 0x5464, b); w16(m, 0x5468, c)
    } else {
      w16(m, 0x5466, a); w16(m, 0x5464, c); w16(m, 0x5468, b)
      orS1(m, 0x80)
    }
  }
  orS1(m, 2)
}

/** shared column tail of ScrollLeftStep/ScrollRightStep (0x3AA5 / 0x3B15), CX = 8 */
function columnStep(m, ax, bx, sign) {
  // 4-pixel planar column changed: SCREEN1+2 +-= (8 (+4 if not a multiple of 4)) / 4
  m.ws16(m.L(0x5460), u16(r16(m, 0x5460) + sign * 2))
  if ((ax & 0xfff0) === (bx & 0xfff0)) return
  w16(m, 0x5468, r16(m, 0x5468) + sign * 4)
  w16(m, 0x5466, r16(m, 0x5466) + sign * 4)
  w16(m, 0x5464, r16(m, 0x5464) + sign * 4)
  orS1(m, sign < 0 ? 0x10 : 8)
}

/** ScrollLeftStep 0x3A72: MAP1+0 -= 8, clamped to MAP+14h - 20h */
export function ScrollLeftStep(ctx) {
  const { m } = ctx
  const bx = r16(m, 0x5480)
  let ax = u16(bx - 8)
  const dx = u16(m.s16(m.at.MAP + 0x14) - 0x20)
  if (s16(ax) < s16(dx)) ax = dx
  else { orFlags1(m, 0x80); andFlags1(m, 0xfb) }
  w16(m, 0x5480, ax)
  if ((ax & 0xfffc) === (bx & 0xfffc)) return
  columnStep(m, ax & 0xfffc, bx & 0xfffc, -1)
}

/** ScrollRightStep 0x3ADE: skipped at the right edge (SCROLLflags1 bit 2); MAP1+0 += 8, clamped to [5498h] - 20h */
export function ScrollRightStep(ctx) {
  const { m } = ctx
  if (m.s8(m.L(SC.SCROLLflags1)) & 4) return
  const bx = r16(m, 0x5480)
  let ax = u16(bx + 8)
  const dx = u16(r16(m, 0x5498) - 0x20)
  if (s16(ax) < s16(dx)) orFlags1(m, 0x40)
  else { ax = dx; orFlags1(m, 0x0c) }
  w16(m, 0x5480, ax)
  if ((ax & 0xfffc) === (bx & 0xfffc)) return
  columnStep(m, ax & 0xfffc, bx & 0xfffc, 1)
}
