/**
 * Hubs: CheckLemmingTerrainTriggers (PROCESS 0x3EF-0x749) with its collision-class handlers and
 * jump tables (CollisionClassJumpTable 0x482, CollisionClass7SubJumpTable 0x5B7,
 * LemmDirJumpTable_69E, CollisionType10JumpTable 0x74A), CollisionType10Case0-3 (0x752-0x822),
 * TestTriggerSubcell (0x823, CollisionSubcellJumpTable 0x849), NextRandom (0xA44) and
 * NukeNextLemming (0x3B0).
 *
 * Unbounded jump tables: the original indexes CollisionClassJumpTable with the CollIndex class
 * word, CollisionClass7SubJumpTable with the object's +6 word and CollisionType10JumpTable with
 * the cell's sub-type (6 bits) without any bound check. The game's level data stays inside the
 * tables (13 / 6 / 4 entries); past them the original jumps to whatever the following code
 * bytes say. The only out-of-range entry that lands on an instruction boundary is
 * CollisionClassJumpTable[13] (the bytes `C7 06` of loc_49C = 0x6C7, the teleporter scan
 * without its state test and without `xor cx,cx`) - transcribed as `teleporterScan`. Any other
 * out-of-range index throws `OutOfTable` (not reproducible).
 */
import { L } from '../record.js'
import { u16, s16 } from '../world.js'
import { RemoveLemming } from '../primitives.js'
import { TransitionLemmState } from '../transition.js'
import { ApplyChainReleaseImpulse, SpawnSplash } from './ballistic.js'

export class OutOfTable extends Error {}

/**
 * NextRandom (0xA44-0xA52): RandomSeed = RandomSeed * 5E5h + 29h. Out: AX = new seed,
 * DX = high word of the MUL.
 */
export function NextRandom(w) {
  const p = w.rd16(w.at.RandomSeed) * 0x5e5
  const ax = u16(p + 0x29)
  w.wr16(w.at.RandomSeed, ax)
  return { ax, dx: Math.floor(p / 0x10000) & 0xffff }
}

/**
 * TestTriggerSubcell (0x823-0x8B9). In: SI lemming, AX = cell word 1, DX = cell word 0 (CX, BP,
 * DI only pass through). Trigger size (DX & 30h) >> 4: 0 = whole cell (CF = 1); otherwise
 * point x = (DX bit 0 : AX bits 15-13), y = (DX >> 1) & 7, and size 1 = exact, 2 = +-2 px,
 * 3 = +-4 px around it (signed compares against x & 0Fh, y & 7). Out: CF, AX, BX, CX, BP, DI.
 */
export function TestTriggerSubcell(w, { si, ax, dx, cx = 0, bp = 0, di = 0 }) {
  let bx = dx & 0x30
  if (bx === 0) return { cf: 1, ax, bx, cx, bp, di }
  bp = ((((dx & 1) << 15) | (ax >>> 1)) >>> 12) & 0xf // shr/rcr/rol 4/and 0Fh
  di = (dx >>> 1) & 7
  cx = (cx & 0xff00) | 3
  bx >>>= 3
  const x = w.rd16(si + L.x) & 0xf
  const res = (cf) => ({ cf, ax, bx, cx, bp, di })
  if (bx === 2) { // loc_853: exact
    ax = x
    if (bp !== ax) return res(0)
    ax = w.rd16(si + L.y) & 7
    if (di !== ax) return res(0)
    return res(1)
  }
  const r = bx === 4 ? 2 : 4 // loc_868 / loc_891
  bp = u16(bp - r)
  ax = x
  if (s16(bp) > ax) return res(0)
  bp = u16(bp + 2 * r)
  if (s16(bp) < ax) return res(0)
  di = u16(di - r)
  ax = w.rd16(si + L.y) & 7
  if (s16(di) > ax) return res(0)
  di = u16(di + 2 * r)
  if (s16(di) < ax) return res(0)
  return res(1)
}

/**
 * CheckLemmingTerrainTriggers (0x3EF-0x749). In: SI lemming. See the asm header for the
 * whole story; the order of the tests and side effects is the original's.
 * Quirks kept: a free slot (x = -1) still goes through the Classic-tribe Blocker field test
 * (loc_710) with x = FFFFh and can get its facing changed; the switch (class 10) and the
 * teleporter (class 12) set FXNumber even when TransitionLemmState refuses.
 */
export function CheckLemmingTerrainTriggers(w, { si }) {
  if (w.rd16(si + L.x) === 0xffff) return blockerField(w, si)
  const x = w.rd16(si + L.x)
  const y = w.rd16(si + L.y)
  const cb = w.at.ClipBounds // right, left, bottom, top
  if (s16(x) <= s16(w.rd16(cb + 2)) || s16(x) >= s16(w.rd16(cb)) || s16(y) <= s16(w.rd16(cb + 6)) || s16(y) > s16(w.rd16(cb + 4))) {
    w.wr16(w.at.FXNumber, 0x0b) // loc_49C
    RemoveLemming(w, si)
    return
  }
  const state = w.rd16(si + L.state)
  if (state === 0x5e || state === 0x42) return blockerField(w, si)
  const g = w.call('GetCollision', { cx: x, dx: y })
  let { ax, bx } = g
  if (bx & 0x2000) { // loc_4A5: attractor zone
    const st = w.rd16(si + L.state)
    if (st === 0) {
      // AutoStateBitmap (0x4E9): word 6 - 2*(state>>4) bytes in, bit state & 15
      const map = w.cs16(u16(0x4e9 + u16(6 - ((st >>> 3) & 0xfe))))
      if (map & (1 << (st & 0xf))) {
        if (!(NextRandom(w).ax & 0x0c)) {
          TransitionLemmState(w, si, u16(w.rd16(w.at.CurrentStyle) + 0x42), { cx: st & 0xff00, di: g.di })
          return
        }
      }
    }
  }
  // loc_43F
  let dx = bx
  let cx = ax & 0x1800
  if (cx === 0) return blockerField(w, si)
  if ((cx >> 8) === 0x10) { // loc_6F9: terrain class
    const t = TestTriggerSubcell(w, { si, ax, dx, cx, di: g.di })
    if (!t.cf) return blockerField(w, si)
    const idx = ((dx & 0x0fc0) >>> 5) & 0x7e
    const fn = COLLISION_TYPE10_JUMP_TABLE[idx >> 1]
    if (!fn) throw new OutOfTable(`CollisionType10JumpTable[${idx >> 1}] at 0x70B: target ${w.cs16(0x74a + idx).toString(16)} is not code`)
    fn(w, { si, cx: (t.cx & 0xff00) | 5, di: t.di })
    return
  }
  if ((cx >> 8) !== 0x08) return blockerField(w, si)
  const t = TestTriggerSubcell(w, { si, ax, dx, cx, di: g.di }) // loc_45C: object trigger
  if (!t.cf) return blockerField(w, si)
  cx = (t.cx & 0xff00) | 4
  dx &= 0x0fc0
  bx = u16(((dx >>> 4) & 0xfc) + w.at.CollIndex)
  const di = w.rd16(bx)
  const cls = w.rd16(bx + 2)
  const k = u16(cls * 2) >>> 1
  if (k <= 12) return CLASS_HANDLERS[k](w, si, di, cx)
  if (k === 13) return teleporterScan(w, si, di, cx) // the bytes of loc_49C: `C7 06` = 06C7h
  throw new OutOfTable(`CollisionClassJumpTable[${cls}] at 0x47D: target ${w.cs16(u16(0x482 + cls * 2)).toString(16)} is not a handler`)
}

/** loc_710-0x749: Classic tribe only - the Blocker field map turns the lemming round. */
function blockerField(w, si) {
  if (w.rd16(w.at.CurrentStyle) !== 0) return
  const cx = w.rd16(si + L.x) >>> 2
  const dx = w.rd16(si + L.y) >>> 2
  const di = u16(0x148 * dx + cx)
  const al = w.farRd8(w.rd16(w.at.SpareBlockSeg), di)
  if (al === 1) w.wr16(si + L.dir, 0xffff)
  else if (al === 2) w.wr16(si + L.dir, 1)
}

/** loc_4F1 (class 2) / loc_524 (class 5): launcher at object part x + 8 / + 18h. */
function launcher(state, xoff, fx, dec) {
  return (w, si, di, cx) => {
    const ax = w.rd16(si + L.state)
    if (ax === state) return
    if (s16(ax) >= 0x43 && s16(ax) <= 0x4d) return
    if (u16(w.rd16(w.rd16(di + 8)) + xoff) !== w.rd16(si + L.x)) return
    if (w.rd8(di + 6) === 0xff) return
    if (dec) w.wr16(si + L.x, u16(w.rd16(si + L.x) - 1))
    w.wr8(di + 6, 0xff)
    w.wr8(di + 7, fx)
    TransitionLemmState(w, si, state, { cx, di })
  }
}

/** loc_559 (class 6): one-shot trap. */
function trapOneShot(w, si, di, cx) {
  if (w.rd16(di + 6) !== 0) return
  w.wr16(di + 6, 0xffff)
  TransitionLemmState(w, si, 0x89, { cx, di })
}

/** loc_590 (class 7): multi-phase trap via CollisionClass7SubJumpTable[[di+6]]. */
function trapMultiPhase(w, si, di, cx) {
  if (w.rd16(si + L.state) === 0x8a) return
  const k = w.rd16(di + 6)
  switch (k) {
    case 0: case 2: case 5: return // loc_5AC / loc_5A6
    case 1: w.wr16(di + 6, 2); return // loc_5A7
    case 3: TransitionLemmState(w, si, 0x8a, { cx: w.rd16(di + 0x0e), di }); return // loc_5AD
    case 4: w.wr16(di + 6, 5); return // loc_5A1
    default: throw new OutOfTable(`CollisionClass7SubJumpTable[${k}] at 0x59C`)
  }
}

/** loc_56C (class 8): state change to [di+0Ah] while [di+6] <= [di+1Ch] <= [di+8] (unsigned). */
function stateChange(w, si, di) {
  const target = w.rd16(di + 0x0a)
  if (w.rd16(si + L.state) === target) return
  const v = w.rd16(di + 0x1c)
  const cx = w.rd16(di + 8)
  if (w.rd16(di + 6) > v) return
  if (cx < v) return
  TransitionLemmState(w, si, target, { cx, di })
}

/** loc_5C3 (class 9): impulse object. */
function impulseObject(w, si, di) {
  if (w.rd16(si + L.state) === 0x19) return
  const flags = w.rd16(di + 0x0c)
  if (flags & 2) {
    if (w.rd16(di + 6) !== 0) return
    w.wr16(di + 6, 0xff)
  } else if (w.rd16(di + 6) === 0) return
  let cx = w.rd16(di + 8)
  const dx = w.rd16(di + 0x0a)
  if (!(w.rd16(di + 0x0c) & 1) && (w.rd16(si + L.dir) & 0x8000)) cx = u16(-cx)
  const r = ApplyChainReleaseImpulse(w, { si, cx, dx })
  TransitionLemmState(w, si, 0x41, { cx: r.cx, di })
}

/** loc_605 (class 10): switch - toggles the ValveBase object [di+6]. */
function switchObject(w, si, di, cx) {
  if (w.rd16(di + 8) !== 0) return
  w.wr16(di + 8, 1)
  const bx = w.rd16(u16(u16(w.rd16(di + 6) * 2) + w.at.ValveBase))
  w.wr16(bx + 6, w.rd16(bx + 6) ^ 0xff)
  let ax = w.rd16(bx + 0x10)
  if (w.rd16(bx + 6) !== 0xff) ax = w.rd16(bx + 0x0e)
  w.wr16(bx + 0x1a, ax)
  TransitionLemmState(w, si, 0x82, { cx, di })
  w.wr16(w.at.FXNumber, 0x2a)
}

/** loc_63E (class 11): re-launch; impulse by x & 0Fh (LemmDirJumpTable_69E). */
function relaunch(w, si, di, cx) {
  if (w.rd16(di + 6) === 1) return
  const st = w.rd16(si + L.state)
  if (st !== 0x41 && st !== 1 && st !== 9) {
    if (st !== 0x40) return
    TransitionLemmState(w, si, 1, { cx, di })
    ApplyChainReleaseImpulse(w, { si, cx: u16(w.rd16(si + L.dir) * 2), dx: 3 })
  }
  // loc_66C
  cx = w.rd16(si + L.vx)
  const ax = w.rd16(si + L.dir)
  w.wr16(di + 6, 1)
  const kind = LEMM_DIR_TABLE[w.rd16(si + L.x) & 0xf]
  const dx = [0xfffc, 0xfffb, 0xfffa][kind]
  cx = u16(cx + ax * (kind === 0 ? 1 : 2))
  ApplyChainReleaseImpulse(w, { si, cx, dx })
}
/** LemmDirJumpTable_69E: 0 = loc_683 (vy -4, vx + dir), 1 = loc_68A (-5, + 2 dir), 2 = loc_693 (-6, + 2 dir). */
const LEMM_DIR_TABLE = [0, 0, 1, 1, 1, 2, 2, 2, 2, 2, 2, 1, 1, 1, 0, 0]

/** loc_6BE (class 12): teleporter - partner = index ^ 1 in TeleporterBase. */
function teleporter(w, si, di) {
  if (w.rd16(si + L.state) === 0x81) return
  teleporterScan(w, si, di, 0)
}

/**
 * loc_6C7-0x6F8: scans TeleporterBase for DI with CX counting up to 10. Entered at 0x6C7 by
 * CollisionClassJumpTable[13] too, then CX starts at 0804h and the scan only stops when CX
 * wraps round to 10 (0xF80A words, BX wrapping through the whole segment).
 */
function teleporterScan(w, si, di, cx) {
  let bx = w.at.TeleporterBase
  for (;;) {
    if (w.rd16(bx) === di) break
    bx = u16(bx + 2)
    cx = u16(cx + 1)
    if (cx === 10) return
  }
  bx = u16(bx + 2)
  if (cx & 1) bx = u16(bx - 4)
  w.wr16(di + 6, 1)
  TransitionLemmState(w, si, 0x81, { cx, di: w.rd16(bx) })
  w.wr16(w.at.FXNumber, 0x2c)
}

const ret = () => {}
/** CollisionClassJumpTable (0x482), entries 0-12. */
const CLASS_HANDLERS = [
  ret, ret, launcher(0x5c, 8, 0x2e, false), ret, ret, launcher(0x6e, 0x18, 0x34, true), trapOneShot, trapMultiPhase,
  stateChange, impulseObject, switchObject, relaunch, teleporter,
]

/** CollisionType10Case0 (0x752-0x769): exit - state 50h + CurrentStyle unless already in 50h..5Bh. */
export function CollisionType10Case0(w, { si, cx, di }) {
  const ax = w.rd16(si + L.state)
  if (s16(ax) >= 0x50 && s16(ax) <= 0x5b) return
  TransitionLemmState(w, si, u16(w.rd16(w.at.CurrentStyle) + 0x50), { cx, di })
}

/** CollisionType10Case1 (0x76A-0x7A5): water - drown (5Dh) or SWIMMER (0Ch), with a splash. */
export function CollisionType10Case1(w, { si, di }) {
  const st = w.rd16(si + L.state)
  if (st === 0x0b || st === 0x26 || st === 0x5d) return
  if (!(w.rd16(si + L.flags) & 0x4000)) {
    const r = SpawnSplash(w, { cx: w.rd16(si + L.x), dx: w.rd16(si + L.y) })
    TransitionLemmState(w, si, 0x5d, { cx: r.cx, di })
    return
  }
  if (st === 0x0c) return
  const r = SpawnSplash(w, { cx: w.rd16(si + L.x), dx: w.rd16(si + L.y) })
  TransitionLemmState(w, si, 0x0c, { cx: r.cx, di })
}

/**
 * CollisionType10Case2 (0x7A6-0x7E1): ice - SKATER (0Ah) with ability bit 80h, else 6Fh.
 * fLeavingIce set: cleared, nothing else. CollisionExemptStates (0x7E2) is scanned 22h times
 * with DI stepping ONE byte (quirk kept: odd steps compare misaligned words, and only the
 * first 34 bytes - 17 aligned words - are reached).
 */
export function CollisionType10Case2(w, { si }) {
  if (w.rd8(w.at.fLeavingIce) !== 0) { w.wr8(w.at.fLeavingIce, 0); return }
  const ax = w.rd16(si + L.state)
  for (let di = 0x7e2, n = 0x22; n !== 0; n--, di++) if (ax === w.cs16(di)) return
  const di = 0x7e2 + 0x22
  if (!(w.rd16(si + L.flags) & 0x80)) {
    if (ax === 0x6f) return
    TransitionLemmState(w, si, 0x6f, { cx: 0, di })
    return
  }
  if (ax === 0x0a) return
  TransitionLemmState(w, si, 0x0a, { cx: 0, di })
}

/** CollisionType10Case3 (0x822): bare ret. */
export function CollisionType10Case3() {}

/** CollisionType10JumpTable (0x74A), 4 entries. */
const COLLISION_TYPE10_JUMP_TABLE = [CollisionType10Case0, CollisionType10Case1, CollisionType10Case2, CollisionType10Case3]

/**
 * NukeNextLemming (0x3B0-0x3ED): unless PANEL+4 = 8 or fNuke = 0, walks from pNextToNuke to
 * the first live slot below Lemmings + TotalReleased*42h (signed compare) and makes it an
 * EXPLODER (TransitionLemmState(18h)); pNextToNuke moves past every slot looked at.
 */
export function NukeNextLemming(w) {
  if (w.rd16(w.at.PANEL + 4) === 8) return
  if (w.rd8(w.at.fNuke) === 0) return
  for (;;) {
    let si = w.rd16(w.at.pNextToNuke)
    const p = 0x42 * w.rd16(w.at.TotalReleased)
    const ax = u16(p + w.at.Lemmings)
    if (s16(ax) <= s16(si)) return
    if (w.rd16(si + L.x) !== 0xffff) {
      TransitionLemmState(w, si, 0x18, { cx: w.rd16(w.at.TotalReleased) })
      si = u16(si + 0x42)
      w.wr16(w.at.pNextToNuke, si)
      return
    }
    w.wr16(w.at.pNextToNuke, u16(si + 0x42))
  }
}
