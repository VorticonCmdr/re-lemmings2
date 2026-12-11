/** States 131 (hop out of water), 132 (hang from ceiling), 133 (ceiling bump) and their activations. */
import { L } from '../../record.js'
import { u16, s8 } from '../../world.js'
import { ScanColumnUpForTerrain, LookupLemmingAnim } from '../../primitives.js'
import {
  TransitionLemmState_thunkA, TransitionLemmState_thunkB, setCategory, ActivateWalker,
  DivertIfRockClimber, DivertIfClimber,
} from '../../transition.js'
import { solid } from './common.js'

const DY_131 = 0x3c6e // LemmState131DyTable, 12 signed bytes

/**
 * LemmState131Hop (0x3C39-0x3C6D). Frame + 1; vx (word) != 0 ends at frame 3, else at frame
 * 0Dh (signed); hotY = LemmState131DyTable[frame - 1] (8 px higher with vx != 0). A negative
 * frame indexes code bytes before/after the table (kept).
 */
export function LemmState131Hop(w, si) {
  const f = (w.rd8(si + L.frame) + 1) & 0xff
  w.wr8(si + L.frame, f)
  const vx = w.rd16(si + L.vx)
  if (vx !== 0 && f === 3) return TransitionLemmState_thunkB(w, si)
  if (s8(f) >= 0x0d) return TransitionLemmState_thunkB(w, si)
  w.wr16(si + L.hotY, u16(s8(w.cs8(u16(f - 1 + DY_131)))))
  if (vx !== 0) w.wr16(si + L.hotY, u16(w.rd16(si + L.hotY) - 8))
  return undefined
}

/**
 * LemmState132HangFromCeiling (0x3C7A-0x3CDE). Terrain y..y-4 -> y + 1, turn, WALKER (loc_3CBB);
 * terrain y-4..y-8, or none at y-0Ah -> let go (loc_3CC4); else frames 1..7 cycle (signed), vx
 * counting the cycles down; reaching 0 lets go. Letting go: turn, then terrain in (x + new dir,
 * y+3..y-1) -> loc_3CBB (so a second turn), else fall.
 */
export function LemmState132HangFromCeiling(w, si) {
  const x = w.rd16(si + L.x)
  const y = w.rd16(si + L.y)
  if (!ScanColumnUpForTerrain(w, x, y, 4, 0).zf) return walk_3CBB(w, si)
  if (!ScanColumnUpForTerrain(w, x, y, 4, 0xfffc).zf) return letGo_3CC4(w, si)
  if (!solid(w, x, y - 0x0a)) return letGo_3CC4(w, si)
  let bl = (w.rd8(si + L.frame) + 1) & 0xff
  if (s8(bl) >= 8) {
    const v = u16(w.rd16(si + L.vx) - 1)
    w.wr16(si + L.vx, v)
    if (v === 0) return letGo_3CC4(w, si)
    bl = 1
  }
  w.wr8(si + L.frame, bl)
  return undefined
}

function walk_3CBB(w, si) {
  w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
  w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
  return TransitionLemmState_thunkB(w, si)
}

function letGo_3CC4(w, si) {
  w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
  const cx = u16(w.rd16(si + L.x) + w.rd16(si + L.dir))
  const dx = u16(w.rd16(si + L.y) + 3)
  if (!ScanColumnUpForTerrain(w, cx, dx, 4, 0).zf) return walk_3CBB(w, si)
  return TransitionLemmState_thunkA(w, si)
}

/**
 * LemmState133CeilingBump (0x3CDF-0x3D09). No terrain at (x, y-9) -> fall. Frame + 1 below 5
 * (signed) is stored; from 5 on, EVERY tick: turn, DivertIfRockClimber, y - 1, DivertIfClimber
 * (the frame is never advanced again, so a non-climber turns round every tick while it rises).
 */
export function LemmState133CeilingBump(w, si) {
  if (!solid(w, w.rd16(si + L.x), w.rd16(si + L.y) - 9)) return TransitionLemmState_thunkA(w, si)
  const bl = (w.rd8(si + L.frame) + 1) & 0xff
  if (s8(bl) < 5) {
    w.wr8(si + L.frame, bl)
    return undefined
  }
  w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
  if (DivertIfRockClimber(w, si)) return undefined
  w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
  DivertIfClimber(w, si)
  return undefined
}

/**
 * ActivateState131 (0x8A99-0x8AE3), entry 131: state 83h; vx (word) != 1 -> category 1; vx = 1:
 * own sprite (hot (-8 facing +1 / -7, -0Bh), animation 83h, left offset 0Dh, frame 0, box
 * 10h x 0Bh, DRAW), category 0.
 */
export function ActivateState131(w, si) {
  w.wr16(si + L.state, 0x83)
  if (w.rd16(si + L.vx) !== 1) {
    setCategory(w, 1)
    return 0
  }
  w.wr16(si + L.hotY, 0xfff5)
  w.wr16(si + L.hotX, w.rd16(si + L.dir) === 1 ? 0xfff8 : 0xfff9)
  LookupLemmingAnim(w, si, 0x83)
  w.wr8(si + L.frameLeft, 0x0d)
  w.wr8(si + L.frame, 0)
  w.wr16(si + L.boxW, 0x10)
  w.wr16(si + L.boxH, 0x0b)
  w.wr16(si + L.drawHandler, w.rd16(w.at.DRAW))
  setCategory(w, 0)
  return 0
}

/**
 * ActivateState132Hang (0x8AE4-0x8B18), entry 132: (x, y) and (x, y+1) free -> state 84h, vx = 2,
 * category 1. Else turn round (y - 1 when (x, y) itself was solid) and tail-jump to core's
 * ActivateWalker (a RUNNER becomes state 2).
 */
export function ActivateState132Hang(w, si) {
  const cx = w.rd16(si + L.x)
  let dx = w.rd16(si + L.y)
  if (solid(w, cx, dx)) dx = u16(dx - 1)
  else if (!solid(w, cx, dx + 1)) {
    w.wr16(si + L.state, 0x84)
    w.wr16(si + L.vx, 2)
    setCategory(w, 1)
    return 0
  }
  w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  return ActivateWalker(w, si)
}

/**
 * ActivateState133 (0x8B19-0x8B4E), entry 133: the first free pixel at y-9 among x, x+dir, ..
 * x+4*dir -> state 85h at (that column - dir, y), category 1. All solid -> y - 1 and
 * ActivateState132Hang (fall-through).
 */
export function ActivateState133(w, si, dx) {
  let cx = w.rd16(si + L.x)
  const y9 = u16(w.rd16(si + L.y) - 9)
  for (let bx = 4; bx >= 0; bx--) {
    if (!solid(w, cx, y9)) {
      w.wr16(si + L.state, 0x85)
      w.wr16(si + L.x, u16(cx - w.rd16(si + L.dir)))
      w.wr16(si + L.y, u16(y9 + 9))
      setCategory(w, 1)
      return 0
    }
    cx = u16(cx + w.rd16(si + L.dir))
  }
  w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
  return ActivateState132Hang(w, si, dx)
}
