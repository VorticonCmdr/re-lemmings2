/**
 * Terrain removers: SCOOPER (8), CLUB BASHER (15), DIGGER (17), BASHER (20), MINER (21),
 * LASER BLASTER (23, + LemmState23_ScanUp, TestLaserBox), FENCER (28), STOMPER (29),
 * FLAME THROWER (36). Phase jump tables are read from PROCESS's code bytes (cs16) and
 * dispatched by target offset, like the original's `jmp word ptr cs:[bx+T]`.
 */
import { L } from '../../record.js'
import { u16, s8 } from '../../world.js'
import { TestTerrainBit } from '../../primitives.js'
import { TransitionLemmState } from '../../transition.js'
import { CheckLevelCollisionAlongDeltaTable } from './collision.js'

const solid = (w, cx, dx) => TestTerrainBit(w, u16(cx), u16(dx)).al !== 0
const take = (w, ax, bx, cx, dx) => w.call('TakeBOBFromBack', { ax, bx: u16(bx), cx: u16(cx), dx: u16(dx) })
const steel = (w, si, di, ax) => CheckLevelCollisionAlongDeltaTable(w, { si, di, ax })
const toWalker = (w, si) => TransitionLemmState(w, si, 0)
const toFall = (w, si) => TransitionLemmState(w, si, 0x40)
/** a phase table entry outside the routine's known targets: the original jumps into garbage */
const badPhase = (name, t) => { throw new Error(`${name}: phase jump to ${t.toString(16)} (frame out of the table's range)`) }

/** LemmState08StepDeltas (0x5380, 20 (dx, dy) word records) and LemmState08ProbeDeltas (0x53D0). */
const STATE08_STEP = 0x5380
const STATE08_PROBE = 0x53d0

/**
 * LemmState08ScooperTerrainRemoveStep (0x5305-0x537F), state 8 (SCOOPER).
 * frame = frame+1, 14h -> 0. Frames < 11h (unsigned) need ground at (x, y), else falling.
 * Moves by LemmState08StepDeltas[frame] (dx negated when dir < 0; the table is read for any
 * frame byte, as the original does). Frames 1..6 (signed frame-1 in 0..5): TakeBOBFromBack(8000h,
 * frame-1 (+6 unless dir == 1)) at (x + hotX, y + hotY), then the steel check
 * (LemmState08ProbeDeltas, 3): on steel `mov bl,0; jmp TransitionLemmState` - BH still holds
 * the steel cell's flag byte from GetCollision, so the requested state is (cell & FF00h); it
 * only matters to MagnoBootTransitionVeto, which ignores a scooper.
 */
export function LemmState08ScooperTerrainRemoveStep(w, si) {
  let al = (w.rd8(si + L.frame) + 1) & 0xff
  if (al === 0x14) al = 0
  w.wr8(si + L.frame, al)
  if (al < 0x11 && !solid(w, w.rd16(si + L.x), w.rd16(si + L.y))) return toFall(w, si)
  const bx = u16(STATE08_STEP + al * 4)
  w.wr16(si + L.y, u16(w.rd16(si + L.y) + w.cs16(bx + 2)))
  let d = w.cs16(bx)
  if (w.rd16(si + L.dir) & 0x8000) d = u16(-d)
  w.wr16(si + L.x, u16(w.rd16(si + L.x) + d))
  al = (al - 1) & 0xff
  if (s8(al) < 0 || s8(al) > 5) return undefined
  if (w.rd16(si + L.dir) !== 1) al += 6
  take(w, 0x8000, al, w.rd16(si + L.x) + w.rd16(si + L.hotX), w.rd16(si + L.y) + w.rd16(si + L.hotY))
  const r = steel(w, si, STATE08_PROBE, 3)
  if (!r.cf) return undefined
  return TransitionLemmState(w, si, r.bx & 0xff00)
}

/** LemmState15 tables: PhaseJumpTable 0x5A9B (32), ProbeDeltas 0x5ADB, DigOffsets 0x5B13, SpriteOffsets 0x5B21. */
const S15 = { phase: 0x5a9b, probe: 0x5adb, dig: 0x5b13, sprite: 0x5b21 }

/**
 * LemmState15MultiPhaseAnim (0x5992-0x5A9A), state 15 (CLUB BASHER). frame = (frame+1) & 1Fh,
 * then LemmState15PhaseJumpTable:
 *  - 0x59A4 (walk frames): to (x+dir, y) if (x+dir, y) or (x+dir, y-1) is solid (note: y stays
 *    - the y-1 test is inside push/pop, so it is no step up), else the first solid of y+1, y+2;
 *    none -> falling with x, y unchanged. At frame 12h: no solid pixel in the 4 px from
 *    x+0Ah (x-0Dh when dir < 0) at y-6 -> walker.
 *  - 0x5A08 (swing frames 3..9): steel check (ProbeDeltas + 8*(frame-3), 2) -> walker
 *    (no sprite update); else TakeBOBFromBack(8006h, frame-3 (+7 when dir < 0)) at
 *    (x + DigOffsets.dx (negated) - 8, y + DigOffsets.dy - 18h).
 *  - 0x5A5B (every frame that gets there): the club sprite for DrawLemmSprites: vx = 0C009h,
 *    vy = frame (+20h when dir < 0), xDecay word = x + SpriteOffsets.dx - 8, scratch28 =
 *    y + SpriteOffsets.dy - 0Ah.
 */
export function LemmState15MultiPhaseAnim(w, si) {
  const bx = (w.rd8(si + L.frame) + 1) & 0x1f
  w.wr8(si + L.frame, bx)
  const t = w.cs16(S15.phase + bx * 2)
  if (t === 0x59a4) {
    const cx = u16(w.rd16(si + L.x) + w.rd16(si + L.dir))
    let dx = w.rd16(si + L.y)
    if (!solid(w, cx, dx) && !solid(w, cx, dx - 1)) {
      let found = false
      for (let k = 0; k < 2; k++) {
        dx = u16(dx + 1)
        if (solid(w, cx, dx)) { found = true; break }
      }
      if (!found) return toFall(w, si)
    }
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, dx)
    if (w.rd8(si + L.frame) === 0x12) {
      let px = u16(cx + 0x0a)
      if (w.rd16(si + L.dir) & 0x8000) px = u16(px - 0x17)
      const py = u16(dx - 6)
      let hit = false
      for (let k = 0; k < 4; k++, px = u16(px + 1)) if (solid(w, px, py)) { hit = true; break }
      if (!hit) return toWalker(w, si)
    }
  } else if (t === 0x5a08) {
    let b = u16(w.rd8(si + L.frame) - 3)
    if (steel(w, si, u16(S15.probe + b * 8), 2).cf) return toWalker(w, si)
    const di = u16(S15.dig + b * 2)
    let ax = s8(w.cs8(di))
    if (w.rd16(si + L.dir) & 0x8000) { b = u16(b + 7); ax = -ax }
    const cx = w.rd16(si + L.x) + ax - 8
    const dx = w.rd16(si + L.y) + s8(w.cs8(di + 1)) - 0x18
    take(w, 0x8006, b, cx, dx)
  } else if (t !== 0x5a5b) badPhase('LemmState15', t)
  // loc_5A5B
  let b = w.rd8(si + L.frame)
  const di = u16(S15.sprite + b * 2)
  let ax = s8(w.cs8(di))
  if (w.rd16(si + L.dir) & 0x8000) { b = u16(b + 0x20); ax = -ax }
  w.wr16(si + L.vx, 0xc009)
  w.wr16(si + L.vy, b)
  w.wr16(si + L.xDecay, u16(w.rd16(si + L.x) + ax - 8))
  w.wr16(si + L.scratch28, u16(w.rd16(si + L.y) + s8(w.cs8(di + 1)) - 0x0a))
  return undefined
}

/**
 * LemmState17DiggerTerrainRemoveAdvance (0x5B97-0x5C08), state 17 (DIGGER).
 * frame = (frame+1) & 0Fh; at 0 and 8: TakeBOBFromBack(8007h) at (x + hotX, y-2), steel check
 * (LemmState17ProbeDeltas 0x5C09, 3) -> walker; else y++ and if the 5 pixels x..x+4 of the new
 * row are all clear -> falling.
 */
export function LemmState17DiggerTerrainRemoveAdvance(w, si) {
  const bl = (w.rd8(si + L.frame) + 1) & 0x0f
  w.wr8(si + L.frame, bl)
  if (bl !== 0 && bl !== 8) return undefined
  take(w, 0x8007, 0, w.rd16(si + L.x) + w.rd16(si + L.hotX), w.rd16(si + L.y) - 2)
  if (steel(w, si, 0x5c09, 3).cf) return toWalker(w, si)
  w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
  let cx = w.rd16(si + L.x)
  const dx = w.rd16(si + L.y)
  for (let k = 0; k < 5; k++, cx = u16(cx + 1)) if (solid(w, cx, dx)) return undefined
  return toFall(w, si)
}

/**
 * LemmState20MultiPhaseMove (0x5CB1-0x5D6F), state 20 (BASHER). frame = (frame+1) & 1Fh, then
 * LemmState20PhaseJumpTable (0x5D7C):
 *  - 0x5CC5 (bash): TakeBOBFromBack(8005h, (frame & 0Fh) - 2 (+4 unless dir == 1)) at
 *    (x + hotX + dir, y + hotY - 6); steel check (LemmState20ProbeDeltas 0x5D70, 3) -> walker;
 *    at frame 5: nothing solid at x + 8*dir, +dir, +2*dir on row y-6 -> walker.
 *  - 0x5D3B (step): x += dir; ground at y, else y+1, y+2 (y follows the test); none -> y += 3
 *    and falling.
 */
export function LemmState20MultiPhaseMove(w, si) {
  const bl = (w.rd8(si + L.frame) + 1) & 0x1f
  w.wr8(si + L.frame, bl)
  const t = w.cs16(0x5d7c + bl * 2)
  if (t === 0x5cc5) {
    const dir = w.rd16(si + L.dir)
    const cx = w.rd16(si + L.x) + w.rd16(si + L.hotX) + dir
    const dx = w.rd16(si + L.y) + w.rd16(si + L.hotY) - 6
    let bx = (bl & 0x0f) - 2
    if (dir !== 1) bx += 4
    take(w, 0x8005, bx, cx, dx)
    if (steel(w, si, 0x5d70, 3).cf) return toWalker(w, si)
    if (w.rd8(si + L.frame) !== 5) return undefined
    const d = w.rd16(si + L.dir)
    let px = u16(w.rd16(si + L.x) + ((d << 3) & 0xffff))
    const py = u16(w.rd16(si + L.y) - 6)
    if (solid(w, px, py)) return undefined
    px = u16(px + d)
    if (solid(w, px, py)) return undefined
    px = u16(px + d)
    if (solid(w, px, py)) return undefined
    return toWalker(w, si)
  }
  if (t === 0x5d3b) {
    w.wr16(si + L.x, u16(w.rd16(si + L.x) + w.rd16(si + L.dir)))
    const r = TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y))
    if (r.al) return undefined
    const stride = w.rd16(w.at.PMASK)
    let di = r.di
    for (let k = 0; k < 2; k++) {
      w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
      di = u16(di + stride)
      if (w.pmask[di] & r.ah) return undefined
    }
    w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
    return toFall(w, si)
  }
  if (t !== 0x5d6f) badPhase('LemmState20', t)
  return undefined
}

/**
 * LemmState21MinerShortMoveDispatch (0x5DBC-0x5E2C), state 21 (MINER). frame+1, 18h -> 0, then
 * LemmState21PhaseJumpTable (0x5E2D, 24 entries; a frame byte of 18h..FEh jumps past it into
 * garbage in the original - thrown here):
 *  - 0x5DD4 (frames 1, 2): TakeBOBFromBack(8002h, frame-1 (+2 unless dir == 1)) at (x + hotX
 *    (+dir and one lower from frame 2), y + hotY - 3); steel check (0x5E5D, 3) -> walker.
 *  - 0x5E0E (frame 0): y++. 0x5E12 (frame 3): y++, then as 0x5E15 (frame 0Fh): x += 2*dir and
 *    no ground at (x, y) -> falling.
 */
export function LemmState21MinerShortMoveDispatch(w, si) {
  let bl = (w.rd8(si + L.frame) + 1) & 0xff
  if (bl === 0x18) bl = 0
  w.wr8(si + L.frame, bl)
  const t = w.cs16(u16(0x5e2d + bl * 2))
  switch (t) {
    case 0x5dd4: {
      let cx = w.rd16(si + L.x) + w.rd16(si + L.hotX)
      let dx = w.rd16(si + L.y) + w.rd16(si + L.hotY) - 3
      let bx = bl - 1
      if (bx !== 0) { cx += w.rd16(si + L.dir); dx += 1 }
      if (w.rd16(si + L.dir) !== 1) bx += 2
      take(w, 0x8002, bx, cx, dx)
      if (steel(w, si, 0x5e5d, 3).cf) return toWalker(w, si)
      return undefined
    }
    case 0x5e0e:
      w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
      return undefined
    case 0x5e12:
      w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
    // fall through
    case 0x5e15: {
      const ax = w.rd16(si + L.dir)
      w.wr16(si + L.x, u16(w.rd16(si + L.x) + ax))
      w.wr16(si + L.x, u16(w.rd16(si + L.x) + ax))
      if (!solid(w, w.rd16(si + L.x), w.rd16(si + L.y))) return toFall(w, si)
      return undefined
    }
    case 0x5e2c:
      return undefined
    default:
      return badPhase('LemmState21', t)
  }
}

/**
 * LemmState23 (0x5EF6-0x5F75), state 23 (LASER BLASTER). frame = (frame+1) & 1.
 * No ground at (x, y) -> SkillCooldownFlags[2] = 1, falling. vx counts ticks mod 16; when it
 * is 0, LemmState23_ScanUp measures the beam: unchanged length (= vy) -> cooldown flag 1,
 * walker; else vy = length. Then vx++ & 0Fh and the beam: xDecay word = 8009h, scratch28 =
 * vx & 3, scratch2A/2C = start (x + hotX + 2*dir, y - 11h), scratch2E = vy + 1, and
 * TakeBOBFromBack(8009h) at vy+1 points 8 px apart going up (the loop runs `dec bp; jns`, so
 * a negative vy still digs once).
 */
export function LemmState23(w, si) {
  w.wr8(si + L.frame, ((w.rd8(si + L.frame) + 1) & 0xff) & 1)
  if (!solid(w, w.rd16(si + L.x), w.rd16(si + L.y))) {
    w.wr8(w.at.SkillCooldownFlags + 2, 1)
    return toFall(w, si)
  }
  let ax = w.rd16(si + L.vx)
  if (ax === 0) {
    const { bx } = LemmState23_ScanUp(w, { si })
    if (w.rd16(si + L.vy) === bx) {
      w.wr8(w.at.SkillCooldownFlags + 2, 1)
      return toWalker(w, si)
    }
    w.wr16(si + L.vy, bx)
    ax = 0
  }
  ax = (ax + 1) & 0x0f
  w.wr16(si + L.vx, ax)
  const dir = w.rd16(si + L.dir)
  const cx = u16(w.rd16(si + L.x) + w.rd16(si + L.hotX) + dir + dir)
  let dx = u16(w.rd16(si + L.y) - 0x11)
  let bp = w.rd16(si + L.vy)
  w.wr16(si + L.xDecay, 0x8009)
  w.wr16(si + L.scratch28, w.rd16(si + L.vx) & 3)
  w.wr16(si + L.scratch2A, cx)
  w.wr16(si + L.scratch2C, dx)
  w.wr16(si + L.scratch2E, u16(bp + 1))
  do {
    take(w, 0x8009, 0, cx, dx)
    dx = u16(dx - 8)
    bp = u16(bp - 1)
  } while (!(bp & 0x8000))
  return undefined
}

/**
 * LemmState23_ScanUp (0x5F76-0x5F9C): boxes from (x + hotX + 2*dir, y - 11h) going up 8 px at a
 * time, at most 0Ch; BX = index of the first box TestLaserBox finds terrain in, 0Ch when none,
 * or (count - 1) when y goes negative (signed) first. In: {si}. Out: {bx, cx, dx, bp}.
 */
export function LemmState23_ScanUp(w, { si }) {
  const dir = w.rd16(si + L.dir)
  const cx = u16(w.rd16(si + L.x) + w.rd16(si + L.hotX) + dir + dir)
  let dx = u16(w.rd16(si + L.y) - 0x11)
  let bp = 0x0b
  let bx = 0
  for (;;) {
    if (!TestLaserBox(w, { cx, dx }).zf) return { bx, cx, dx, bp }
    bx = u16(bx + 1)
    dx = u16(dx - 8)
    if (dx & 0x8000) return { bx: u16(bx - 1), cx, dx, bp }
    bp = u16(bp - 1)
    if (bp & 0x8000) return { bx, cx, dx, bp }
  }
}

/**
 * TestLaserBox (0x5F9D-0x5FCB): ZF = 0 when any of (x+6, y), (x+9, y), (x+9, y+7), (x+6, y+7)
 * is solid (tested in that order). In: {cx, dx} (both kept). Out: {zf, cx, dx}.
 */
export function TestLaserBox(w, { cx, dx }) {
  for (const [ox, oy] of [[6, 0], [9, 0], [9, 7], [6, 7]]) {
    if (solid(w, cx + ox, dx + oy)) return { zf: 0, cx, dx }
  }
  return { zf: 1, cx, dx }
}

/**
 * LemmState28FencerScanAheadMove (0x6496-0x6550), state 28 (FENCER). frame = (frame+1) & 0Fh,
 * then LemmState28PhaseJumpTable (0x6559):
 *  - 0x64A8 (step): ahead = x+dir. Ground at (ahead, y) or something at (ahead, y-1): climb -
 *    the first clear row of y-1..y-4 gives y = row+1; all four solid -> dir = -dir, walker
 *    (x unchanged). Otherwise the first solid of y+1, y+2 (y = it); none -> x = ahead (y kept),
 *    falling.
 *  - 0x64F5 (cut): steel check (0x6551, 2) -> walker; else TakeBOBFromBack(8004h, 0 / 1 when
 *    dir < 0) at (x-3 (-0Ch when dir < 0), y-10h).
 *  - 0x6526 (check): nothing solid in 3 px from x+dir+0Ah (x+dir-0Ch when dir < 0) at y-3 ->
 *    walker.
 */
export function LemmState28FencerScanAheadMove(w, si) {
  const bx = (w.rd8(si + L.frame) + 1) & 0x0f
  w.wr8(si + L.frame, bx)
  const t = w.cs16(0x6559 + bx * 2)
  if (t === 0x64a8) {
    const cx = u16(w.rd16(si + L.x) + w.rd16(si + L.dir))
    let dx = w.rd16(si + L.y)
    if (solid(w, cx, dx) || solid(w, cx, dx - 1)) {
      for (let k = 0; k < 4; k++) {
        dx = u16(dx - 1)
        if (!solid(w, cx, dx)) {
          w.wr16(si + L.x, cx)
          w.wr16(si + L.y, u16(dx + 1))
          return undefined
        }
      }
      w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
      return toWalker(w, si)
    }
    for (let k = 0; k < 2; k++) {
      dx = u16(dx + 1)
      if (solid(w, cx, dx)) {
        w.wr16(si + L.x, cx)
        w.wr16(si + L.y, dx)
        return undefined
      }
    }
    w.wr16(si + L.x, cx)
    return toFall(w, si)
  }
  if (t === 0x64f5) {
    if (steel(w, si, 0x6551, 2).cf) return toWalker(w, si)
    let b = 0
    let cx = w.rd16(si + L.x) - 3
    if (w.rd16(si + L.dir) & 0x8000) { cx -= 9; b = 1 }
    take(w, 0x8004, b, cx, w.rd16(si + L.y) - 0x10)
    return undefined
  }
  if (t === 0x6526) {
    let cx = u16(w.rd16(si + L.x) + w.rd16(si + L.dir) + 0x0a)
    if (w.rd16(si + L.dir) & 0x8000) cx = u16(cx - 0x16)
    const dx = u16(w.rd16(si + L.y) - 3)
    for (let k = 0; k < 3; k++, cx = u16(cx + 1)) if (solid(w, cx, dx)) return undefined
    return toWalker(w, si)
  }
  if (t !== 0x6525) badPhase('LemmState28', t)
  return undefined
}

/**
 * LemmState29StomperTerrainRemoveShort (0x6579-0x65C6), state 29 (STOMPER). frame =
 * (frame+1) & 7, hotY -= LemmState29DyTable[frame] (signed bytes at 0x65CF). Frame 7: steel
 * check (0x65C7, 2) -> walker; else TakeBOBFromBack(8003h) at (x-8, y-6), y += 2, no ground at
 * (x, y) -> falling.
 */
export function LemmState29StomperTerrainRemoveShort(w, si) {
  const bx = (w.rd8(si + L.frame) + 1) & 7
  w.wr8(si + L.frame, bx)
  w.wr16(si + L.hotY, u16(w.rd16(si + L.hotY) - s8(w.cs8(0x65cf + bx))))
  if (bx !== 7) return undefined
  if (steel(w, si, 0x65c7, 2).cf) return toWalker(w, si)
  take(w, 0x8003, 0, w.rd16(si + L.x) - 8, w.rd16(si + L.y) - 6)
  w.wr16(si + L.y, u16(w.rd16(si + L.y) + 2))
  if (!solid(w, w.rd16(si + L.x), w.rd16(si + L.y))) return toFall(w, si)
  return undefined
}

/**
 * LemmState36 (0x6DB8-0x6DF2), state 36 (FLAME THROWER). No ground at (x, y) -> falling.
 * vx = (vx+1) & 0Fh; 0 -> walker (vx not stored). Else TakeBOBFromBack(800Bh, 0 / 1 when
 * dir < 0) at (x (-20h when dir < 0), y - 0Ch).
 */
export function LemmState36(w, si) {
  const x = w.rd16(si + L.x)
  const y = w.rd16(si + L.y)
  if (!solid(w, x, y)) return toFall(w, si)
  const ax = (w.rd16(si + L.vx) + 1) & 0x0f
  if (ax === 0) return toWalker(w, si)
  w.wr16(si + L.vx, ax)
  let cx = x
  let bx = 0
  if (w.rd16(si + L.dir) & 0x8000) { cx = u16(cx - 0x20); bx = 1 }
  take(w, 0x800b, bx, cx, y - 0x0c)
  return undefined
}

