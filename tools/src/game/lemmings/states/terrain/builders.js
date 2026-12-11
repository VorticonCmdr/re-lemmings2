/**
 * Terrain adders: FILLER / SAND POURER / GLUE POURER (3/47/48), BUILDER (19), STACKER (31),
 * PLATFORMER (34), PLANTER (39).
 */
import { L } from '../../record.js'
import { u16, s16, s8 } from '../../world.js'
import { TestTerrainBit } from '../../primitives.js'
import { TransitionLemmState } from '../../transition.js'

const solid = (w, cx, dx) => TestTerrainBit(w, u16(cx), u16(dx)).al !== 0
const put = (w, ax, bx, cx, dx) => w.call('PutBOBInBack', { ax, bx: u16(bx), cx: u16(cx), dx: u16(dx) })
const toWalker = (w, si) => TransitionLemmState(w, si, 0)
const badPhase = (name, t) => { throw new Error(`${name}: phase jump to ${t.toString(16)} (frame out of the table's range)`) }

/**
 * LemmState03QueueFrameDraw (0x50F9-0x51C9), states 3, 47, 48 (FILLER, SAND POURER, GLUE
 * POURER). Lemming.vx = the FillTable slot (1E8h bytes: active, count, facing, type, then 6-byte
 * grain records {x, y, facing}).
 * Frame 4 = pouring: unless count == 4Eh, the spawn point (x + 4*slot.facing, y-8) and the
 * pixel above it must be clear; each passing test writes its grain record at
 * slot + 8 + 6*count (the first is written even when the second test fails), both passing ->
 * count += 2, frame stays 4. A blocked spawn point frees the slot when its count is 0
 * (slot.active = 0); full or blocked -> frame 5. Other frames: frame+1, at 0Bh (signed) walker.
 */
export function LemmState03QueueFrameDraw(w, si) {
  let al = w.rd8(si + L.frame)
  if (al === 4) {
    const slot = w.rd16(si + L.vx)
    const count = w.rd16(slot + 2)
    if (count !== 0x4e) {
      const cx = w.rd16(slot + 4)
      const di = u16(slot + 8 + u16(count * 6))
      const bx = u16(w.rd16(si + L.x) + u16(cx * 4))
      let dx = u16(w.rd16(si + L.y) - 8)
      let blocked = solid(w, bx, dx)
      if (!blocked) {
        w.wr16(di, bx)
        w.wr16(di + 2, dx)
        w.wr16(di + 4, cx)
        dx = u16(dx - 1)
        blocked = solid(w, bx, dx)
        if (!blocked) {
          w.wr16(di + 6, bx)
          w.wr16(di + 8, dx)
          w.wr16(di + 0x0a, cx)
          w.wr16(slot + 2, u16(w.rd16(slot + 2) + 2))
          return undefined
        }
      }
      // loc_5110
      if (w.rd16(slot + 2) === 0) w.wr16(slot, 0)
    }
    al = 4 // loc_511E
  }
  al = (al + 1) & 0xff // loc_5100
  if (s8(al) >= 0x0b) return toWalker(w, si)
  w.wr8(si + L.frame, al)
  return undefined
}

/**
 * LemmState19BuilderTerrainAddStep (0x5C15-0x5CB0), state 19 (BUILDER). frame = (frame+1) & 0Fh.
 *  - frame 0Ah with vx (bricks left) <= 3 (signed): FXNumber = 10h. Frame 9: PutBOBInBack(0C00Dh)
 *    at (x + hotX (-4 unless dir == 1), y-1).
 *  - frame 0: x += dir, y--; a solid pixel at (x, y-1) -> turn there; at (x+dir, y-1) -> turn at
 *    x+dir; else vx--: 0 -> x += dir, state 7Bh; a solid pixel at (x+3*dir, y-9) -> turn at
 *    x+dir; else x += dir. So a full brick step moves 2 px. Turn = dir = -dir, walker.
 */
export function LemmState19BuilderTerrainAddStep(w, si) {
  const bl = (w.rd8(si + L.frame) + 1) & 0x0f
  w.wr8(si + L.frame, bl)
  if (bl !== 0) {
    if (bl === 0x0a && s16(w.rd16(si + L.vx)) <= 3) w.wr16(w.at.FXNumber, 0x10)
    if (bl !== 9) return undefined
    let cx = w.rd16(si + L.x) + w.rd16(si + L.hotX)
    if (w.rd16(si + L.dir) !== 1) cx -= 4
    put(w, 0xc00d, 0, cx, w.rd16(si + L.y) - 1)
    return undefined
  }
  const bp = w.rd16(si + L.dir)
  w.wr16(si + L.x, u16(w.rd16(si + L.x) + bp))
  w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
  let cx = w.rd16(si + L.x)
  const dx = w.rd16(si + L.y)
  const turn = (x) => {
    w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
    w.wr16(si + L.x, x)
    w.wr16(si + L.y, dx)
    return toWalker(w, si)
  }
  if (solid(w, cx, dx - 1)) return turn(cx)
  cx = u16(cx + bp)
  if (solid(w, cx, dx - 1)) return turn(cx) // DX is still y-1 here (`dec dx` before the pushes)
  w.wr16(si + L.vx, u16(w.rd16(si + L.vx) - 1))
  if (w.rd16(si + L.vx) === 0) {
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, dx)
    return TransitionLemmState(w, si, 0x7b)
  }
  if (solid(w, cx + bp + bp, dx - 9)) return turn(cx)
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  return undefined
}

/**
 * LemmState31MultiPhaseTimer (0x6B41-0x6BC5), state 31 (STACKER). frame = (frame+1) & 1Fh, then
 * LemmState31PhaseJumpTable (0x6BC6):
 *  - 0x6B53 / 0x6B58 (lay, BX 1 / 0): PutBOBInBack(0C003h, BX) at (x-7 (-8 when dir < 0), y-6);
 *    FXNumber 10h when vx <= 3 (signed).
 *  - 0x6B82 (count): vx--, 0 -> state 7Bh; a solid pixel at (x, y-0Ah) -> walker; else
 *    hotY = -0Bh.
 *  - 0x6BA1: y -= 2, hotY = -9. 0x6BAB: dir = -dir; now >= 0: hotX = -7, x--; else hotX = -8,
 *    x++.
 */
export function LemmState31MultiPhaseTimer(w, si) {
  const bx = (w.rd8(si + L.frame) + 1) & 0x1f
  w.wr8(si + L.frame, bx)
  const t = w.cs16(0x6bc6 + bx * 2)
  switch (t) {
    case 0x6b53:
    case 0x6b58: {
      let cx = w.rd16(si + L.x) - 7
      if (w.rd16(si + L.dir) & 0x8000) cx -= 1
      put(w, 0xc003, t === 0x6b53 ? 1 : 0, cx, w.rd16(si + L.y) - 6)
      if (s16(w.rd16(si + L.vx)) <= 3) w.wr16(w.at.FXNumber, 0x10)
      return undefined
    }
    case 0x6b82: {
      w.wr16(si + L.vx, u16(w.rd16(si + L.vx) - 1))
      if (w.rd16(si + L.vx) === 0) return TransitionLemmState(w, si, 0x7b)
      if (solid(w, w.rd16(si + L.x), w.rd16(si + L.y) - 0x0a)) return toWalker(w, si)
      w.wr16(si + L.hotY, 0xfff5)
      return undefined
    }
    case 0x6ba1:
      w.wr16(si + L.y, u16(w.rd16(si + L.y) - 2))
      w.wr16(si + L.hotY, 0xfff7)
      return undefined
    case 0x6bab: {
      const d = u16(-w.rd16(si + L.dir))
      w.wr16(si + L.dir, d)
      if (d & 0x8000) {
        w.wr16(si + L.hotX, 0xfff8)
        w.wr16(si + L.x, u16(w.rd16(si + L.x) + 1))
      } else {
        w.wr16(si + L.hotX, 0xfff9)
        w.wr16(si + L.x, u16(w.rd16(si + L.x) - 1))
      }
      return undefined
    }
    case 0x6bbf:
      return undefined
    default:
      return badPhase('LemmState31', t)
  }
}

/**
 * LemmState34FrameCycleMotion (0x6C06-0x6CDF), state 34 (PLATFORMER). frame+1; at 26h or more
 * (signed byte) vx-- (0 -> state 7Ch) and the frame restarts at 16h. Then
 * LemmState34PhaseJumpTable (0x6CE0, 38 entries; a frame byte of 7Fh..FEh gives a negative
 * signed frame that passes the cap and jumps through bytes before/after the table into garbage
 * in the original - thrown here):
 *  - 0x6C23: x += dir, y--. 0x6C2A: y--.
 *  - 0x6C2E: x += dir (always written); a solid pixel at (x+dir (one more left when dir < 0),
 *    y-1) -> state 7Ch.
 *  - 0x6C53: PutBOBInBack(0C004h) at (x+dir-5 (-9 when dir < 0), y-8); solid at
 *    (x+dir+-5, y-2) -> walker.
 *  - 0x6C95: FXNumber 10h when vx <= 3; PutBOBInBack(0C004h) at (x+dir-6 (-8), y-6); solid at
 *    (x+dir+-4, y) -> walker.
 */
export function LemmState34FrameCycleMotion(w, si) {
  let bl = (w.rd8(si + L.frame) + 1) & 0xff
  if (s8(bl) >= 0x26) {
    w.wr16(si + L.vx, u16(w.rd16(si + L.vx) - 1))
    if (w.rd16(si + L.vx) === 0) return TransitionLemmState(w, si, 0x7c)
    bl = 0x16
  }
  w.wr8(si + L.frame, bl)
  const t = w.cs16(0x6ce0 + bl * 2)
  const dir = w.rd16(si + L.dir)
  const neg = (dir & 0x8000) !== 0
  switch (t) {
    case 0x6c23:
      w.wr16(si + L.x, u16(w.rd16(si + L.x) + dir))
    // fall through
    case 0x6c2a:
      w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
      return undefined
    case 0x6c2e: {
      const cx = u16(w.rd16(si + L.x) + dir)
      const dx = w.rd16(si + L.y)
      const hit = solid(w, neg ? cx - 1 : cx, dx - 1)
      w.wr16(si + L.y, dx)
      w.wr16(si + L.x, cx)
      if (hit) return TransitionLemmState(w, si, 0x7c)
      return undefined
    }
    case 0x6c53: {
      let cx = w.rd16(si + L.x) + dir - 5
      if (neg) cx -= 4
      put(w, 0xc004, 0, cx, w.rd16(si + L.y) - 8)
      const px = w.rd16(si + L.x) + w.rd16(si + L.dir) + ((w.rd16(si + L.dir) & 0x8000) ? -5 : 5)
      if (solid(w, px, w.rd16(si + L.y) - 2)) return toWalker(w, si)
      return undefined
    }
    case 0x6c95: {
      if (s16(w.rd16(si + L.vx)) <= 3) w.wr16(w.at.FXNumber, 0x10)
      let cx = w.rd16(si + L.x) + dir - 6
      if (neg) cx -= 2
      put(w, 0xc004, 0, cx, w.rd16(si + L.y) - 6)
      const px = w.rd16(si + L.x) + w.rd16(si + L.dir) + ((w.rd16(si + L.dir) & 0x8000) ? -4 : 4)
      if (solid(w, px, w.rd16(si + L.y))) return toWalker(w, si)
      return undefined
    }
    case 0x6cdf:
      return undefined
    default:
      return badPhase('LemmState34', t)
  }
}

/**
 * LemmState39PlanterTerrainAddWait (0x4C25-0x4C57), state 39 (PLANTER). frame++, at 1Eh walker.
 * From frame 16h on (frame-16h non-negative as a signed byte): PutBOBInBack(0C012h, frame-16h)
 * at (x - 10h + 3*dir, y-8).
 */
export function LemmState39PlanterTerrainAddWait(w, si) {
  const f = (w.rd8(si + L.frame) + 1) & 0xff
  w.wr8(si + L.frame, f)
  if (f === 0x1e) return toWalker(w, si)
  const bl = (f - 0x16) & 0xff
  if (bl & 0x80) return undefined
  const dir = w.rd16(si + L.dir)
  put(w, 0xc012, bl, w.rd16(si + L.x) - 0x10 + dir + dir + dir, w.rd16(si + L.y) - 8)
  return undefined
}
