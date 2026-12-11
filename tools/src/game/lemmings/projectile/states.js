/**
 * Family "projectile": per-tick state handlers 5 (ARCHER), 16 (THROWER), 26 (BAZOOKA),
 * 27 (SPEARER), 33 (MORTAR), 37 (SUPER LEMMING), 45 (ROPER) and their aim helpers.
 * State handler convention: fn(w, si, regs) (regs = ProcessLemmings' CX/DX, see process.js). Jump tables are read from the original code bytes
 * and dispatched by target offset, so an out-of-range index fails loudly instead of guessing.
 */
import { L } from '../record.js'
import { u16, s16, s8 } from '../world.js'
import { TestTerrainBit, ProbeTerrainHeight } from '../primitives.js'
import {
  TransitionLemmState, TransitionLemmState_thunkA, TransitionLemmState_thunkB, TransitionLemmState_thunk66,
} from '../transition.js'
import { PCODE, SplitSignAbs, VectorToDirection32, DirectionOffset, DirectionBetweenPoints, TraceLineToPMaskHit } from './math.js'
import { OS, LaunchArrow, LaunchThrownObject, LaunchSpear, LaunchShell, LaunchRope, LineProjectileStep, CheckWaterSplash } from './slots.js'

const cursorX = (w) => w.rd16(w.at.CURSOR + 4)
const cursorY = (w) => w.rd16(w.at.CURSOR + 6)
const buttonDown = (w) => (w.rd16(w.at.INPUT + 4) & 1) !== 0

/** Jump-table entry: cs:[table + index] (index = byte offset, 16-bit). */
function jumpTarget(w, table, index, known, name) {
  const t = w.cs16(u16(table + index))
  if (!known.includes(t)) throw new Error(`${name}: jump table index ${index.toString(16)} -> ${t.toString(16)} is not a code target (garbage phase)`)
  return t
}

// ------------------------------------------------------------------------------- ARCHER (5)

/**
 * ArcherAimFrame (0x4D74-0x4D92). In: CX, DX = from. frame = LemmState05AimPhaseTable[dir & 0FEh]
 * (byte offset: word dir/2) + 20h, dir = DirectionBetweenPoints(from -> cursor + (0, 8)).
 */
export function ArcherAimFrame(w, si, cx, dx) {
  const d = DirectionBetweenPoints(w, cursorX(w), u16(cursorY(w) + 8), cx, dx).ax
  const bx = w.cs16(u16(PCODE.LemmState05AimPhaseTable + (d & 0xfe)))
  w.wr8(si + L.frame, (bx + 0x20) & 0xff)
}

/**
 * LemmState05SubDispatch (0x4D3A-0x4DE3), state 5 ARCHER. Phase (vy, already doubled) through
 * LemmState05PhaseJumpTable (0x4E04: 0, 2, 4).
 * Surprises kept: the phase-0 aim (0x4D5A) uses ProcessLemmings' CX/DX loop counters as the
 * "from" point (DispatchLemmState passes them in `regs`); a shot (phase 2, button down) also re-runs the ground test and the
 * aim in the same tick (jmp 0x4D66); phase 4 never returns to phase 2 - after the first shot the
 * frame runs up to 3Ah and byte xDecay (0Ah) counts ticks down to WALKER, so one ARCHER shoots
 * once (button presses before that only use up byte gravTimer).
 */
export function LemmState05SubDispatch(w, si, regs = {}) {
  const pc = jumpTarget(w, 0x4e04, w.rd16(si + L.vy), [0x4d42, 0x4d5e, 0x4db9], 'LemmState05')
  if (pc === 0x4d42) {
    const f = (w.rd8(si + L.frame) + 1) & 0xff
    w.wr8(si + L.frame, f)
    if (f !== 0x10) return
    w.wr16(si + L.vy, 2)
    w.wr16(si + L.hotX, 0xfff8)
    w.wr8(si + L.frameLeft, 0)
    ArcherAimFrame(w, si, regs.cx, regs.dx)
    return
  }
  if (pc === 0x4d5e) {
    if (buttonDown(w)) { // loc_4D93
      const n = (w.rd8(si + L.gravTimer) - 1) & 0xff
      w.wr8(si + L.gravTimer, n)
      if (n === 0) return archerDone(w, si)
      const x = w.rd16(si + L.x)
      const y = w.rd16(si + L.y)
      if (LaunchArrow(w, x, u16(y - 8), cursorX(w), cursorY(w)).cf) return
      w.wr16(si + L.vy, 4)
      w.wr16(w.at.FXNumber, 2)
    }
    // loc_4D66
    const x = w.rd16(si + L.x)
    const y = w.rd16(si + L.y)
    if (!TestTerrainBit(w, x, y).al) { // loc_4DCC
      TransitionLemmState(w, si, 0x40)
      w.wr8(w.at.SkillCooldownFlags, 1)
      return
    }
    ArcherAimFrame(w, si, x, y)
    return
  }
  // loc_4DB9
  const al = w.rd8(si + L.frame)
  if (al < 0x3a) {
    w.wr8(si + L.frame, al + 0x0d)
    return
  }
  const n = (w.rd8(si + L.xDecay) - 1) & 0xff
  w.wr8(si + L.xDecay, n)
  if (n === 0) archerDone(w, si)
}

/** loc_4DD8: WALKER, then SkillCooldownFlags[0] = 1 (another ARCHER may start). */
function archerDone(w, si) {
  TransitionLemmState(w, si, 0)
  w.wr8(w.at.SkillCooldownFlags, 1)
}

// ------------------------------------------------------------------------------- THROWER (16)

/**
 * LemmState16ObjectDock (0x4297-0x4399), state 16 THROWER; DI = Lemming.vx = the carried slot.
 * Normal path: the held object follows ObjCarryOffsetTableB[frame] (no bound: frames >= 0Dh with
 * the object held read past the table into code), frame 0Dh throws (5, -5), 15h -> WALKER.
 * RUNNER path (xDecay bit 1000h): frames 15h..19h loop vy times, then throw (6, -5) at 19h;
 * two ProbeTerrainHeight steps per tick up to frame 1Ah (unsigned), x/y stored even when the step
 * hits a wall or drop (then release, WALKER); 28h -> WALKER.
 */
export function LemmState16ObjectDock(w, si) {
  const t = TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y))
  let di = w.rd16(si + L.vx)
  if (!t.al) { // loc_4314
    if (w.rd16(di + OS.state) === 1) w.wr16(di + OS.state, 0)
    return TransitionLemmState_thunkA(w, si)
  }
  let cl = (w.rd8(si + L.frame) + 1) & 0xff
  if (!(w.rd16(si + L.xDecay) & 0x1000)) {
    w.wr8(si + L.frame, cl)
    if (cl === 0x0d) return throwObject(w, si, di, 5, 0xfffb)
    if (w.rd16(di + OS.state) === 1) {
      const b = u16(cl * 4)
      let ax = w.cs16(u16(b + PCODE.ObjCarryOffsetTableB))
      const by = u16(w.cs16(u16(b + PCODE.ObjCarryOffsetTableB + 2)) - 1)
      ax = u16(ax + 2)
      if (w.rd16(si + L.dir) !== 1) ax = u16(-ax - 5)
      ax = u16(ax + w.rd16(si + L.x))
      const bx = u16(by + w.rd16(si + L.y))
      w.wr16(di + OS.x, ax)
      w.wr16(di + OS.y, bx)
    }
    if (cl === 0x15) return TransitionLemmState_thunkB(w, si)
    return
  }
  // loc_4325
  if (cl === 0x19) {
    const v = u16(w.rd16(si + L.vy) - 1)
    w.wr16(si + L.vy, v)
    if (v !== 0) cl = 0x15
  }
  w.wr8(si + L.frame, cl)
  if (cl === 0x19) return throwObject(w, si, di, 6, 0xfffb)
  if (w.rd16(di + OS.state) === 1) {
    w.wr16(di + OS.x, u16((w.rd16(si + L.dir) === 1 ? 0xffff : 0xfffc) + w.rd16(si + L.x)))
    w.wr16(di + OS.y, u16(0xfff6 + w.rd16(si + L.y)))
  }
  if (!(cl > 0x1a)) { // ja: unsigned
    let p = ProbeTerrainHeight(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
    w.wr16(si + L.x, p.cx)
    w.wr16(si + L.y, p.dx)
    if (!p.cf && !p.zf) {
      p = ProbeTerrainHeight(w, si, p.cx, p.dx)
      w.wr16(si + L.x, p.cx)
      w.wr16(si + L.y, p.dx)
    }
    if (p.cf || p.zf) { // loc_4385
      di = w.rd16(si + L.vx)
      w.wr16(di + OS.state, 0)
      return TransitionLemmState_thunkB(w, si)
    }
  }
  if (cl === 0x28) return TransitionLemmState_thunkB(w, si)
}

/** loc_42F8: LaunchThrownObject(DI, x-4, y-6, +-CX, DX); CF -> WALKER. */
function throwObject(w, si, di, cx, dx) {
  if (w.rd16(si + L.dir) !== 1) cx = u16(-cx)
  const r = LaunchThrownObject(w, di, u16(w.rd16(si + L.x) - 4), u16(w.rd16(si + L.y) - 6), cx, dx)
  if (r.cf) TransitionLemmState_thunkB(w, si)
}

// ------------------------------------------------------------------------------- SPEARER (27)

/**
 * LemmState27ObjectDockVariant (0x4093-0x41EE), state 27 SPEARER; DI = Lemming.vx = the spear's
 * slot, whose dir (+18h, used as the sprite frame) is set every tick to 0Fh/1 by facing.
 * Normal path: frames < 0Dh (signed) with the spear held follow ObjCarryOffsetTableA (a frame
 * >= 80h is negative, passes the test and indexes up to 3FCh bytes past the table); frame 0Dh
 * throws (6, -4) from (x-1, y-8); 15h+ -> WALKER. RUNNER path: like THROWER's, but the walk
 * steps only store x/y when both succeed, frame 1Ah throws (7, -4), and the loop/throw frames
 * are 19h/1Ah.
 */
export function LemmState27ObjectDockVariant(w, si) {
  let di = w.rd16(si + L.vx)
  w.wr16(di + OS.dir, 0x0f)
  if (w.rd16(si + L.dir) !== 1) w.wr16(di + OS.dir, 1)
  let bl = (w.rd8(si + L.frame) + 1) & 0xff
  w.wr8(si + L.frame, bl)
  if (w.rd16(si + L.xDecay) & 0x1000) return spearerRunner(w, si, di, bl)
  if (bl === 0x0d) return launchSpear(w, si, di, 6)
  let ground
  if (!(s8(bl) > 0x0d) && w.rd16(di + OS.state) === 1) {
    const b = u16(bl * 4)
    const dy = u16(w.cs16(u16(b + PCODE.ObjCarryOffsetTableA + 2)) + w.rd16(si + L.y))
    w.wr16(di + OS.y, dy)
    let cx = u16(w.cs16(u16(b + PCODE.ObjCarryOffsetTableA)) + 4)
    if (w.rd16(si + L.dir) !== 1) cx = u16(-cx - 1)
    w.wr16(di + OS.x, u16(cx + w.rd16(si + L.x)))
    ground = TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y)).al
    if (!ground) {
      di = w.rd16(si + L.vx)
      w.wr16(di + OS.state, 0)
      return TransitionLemmState_thunkA(w, si)
    }
  } else { // loc_4106
    if (!TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y)).al) return TransitionLemmState_thunkA(w, si)
  }
  // loc_4113
  if (s8(bl) >= 0x15) return TransitionLemmState_thunkB(w, si)
}

/** loc_4122: LaunchSpear(DI, x-1, y-8, +-CX, -4); CF -> WALKER. */
function launchSpear(w, si, di, cx) {
  if (w.rd16(si + L.dir) !== 1) cx = u16(-cx)
  const r = LaunchSpear(w, di, u16(w.rd16(si + L.x) - 1), u16(w.rd16(si + L.y) - 8), cx, 0xfffc)
  if (r.cf) TransitionLemmState_thunkB(w, si)
}

/** loc_4170-0x41D4: SPEARER with the RUNNER ability. */
function spearerRunner(w, si, di, bl) {
  if (bl === 0x19) {
    const v = u16(w.rd16(si + L.vy) - 1)
    w.wr16(si + L.vy, v)
    if (v !== 0) bl = 0x15
  }
  w.wr8(si + L.frame, bl)
  if (bl === 0x1a) return launchSpear(w, si, di, 7) // loc_41E8
  if (w.rd16(di + OS.state) === 1) {
    w.wr16(di + OS.x, u16((w.rd16(si + L.dir) === 1 ? 1 : 0xfffe) + w.rd16(si + L.x)))
    w.wr16(di + OS.y, u16(w.rd16(si + L.y) - 0x0a))
  }
  if (!(s8(bl) > 0x1a)) {
    const p = ProbeTerrainHeight(w, si, w.rd16(si + L.x), w.rd16(si + L.y))
    let ok = !p.cf && !p.zf
    let q = p
    if (ok) {
      q = ProbeTerrainHeight(w, si, p.cx, p.dx)
      ok = !q.cf && !q.zf
    }
    if (!ok) { // loc_41CD
      w.wr16(di + OS.state, 0)
      return TransitionLemmState_thunkB(w, si)
    }
    w.wr16(si + L.x, q.cx)
    w.wr16(si + L.y, q.dx)
  }
  if (bl === 0x28) return TransitionLemmState_thunkB(w, si)
}

// ------------------------------------------------------------------------------- MORTAR (33), BAZOOKA (26)

/**
 * LemmState33BounceOrWaitVariant (0x41FE-0x424F), state 33 MORTAR: frame += vy (+1 unless vy = 1
 * ... i.e. vy != 1 counts down); 0Dh wraps to 9 and flips vy; a count-down below 0 -> WALKER;
 * frame 0Ch fires LaunchShell(x+1 or x-2, y-1, +-5, -5), CF -> WALKER.
 */
export function LemmState33BounceOrWaitVariant(w, si) {
  if (!TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y)).al) return TransitionLemmState_thunkA(w, si)
  let bl = w.rd8(si + L.frame)
  if (w.rd16(si + L.vy) === 1) bl = (bl + 1) & 0xff
  else {
    bl = (bl - 1) & 0xff
    if (bl & 0x80) return TransitionLemmState_thunkB(w, si)
  }
  if (bl === 0x0d) {
    bl = 9
    w.wr16(si + L.vy, u16(-w.rd16(si + L.vy)))
  }
  w.wr8(si + L.frame, bl)
  if (bl !== 0x0c) return
  let ax = u16(w.rd16(si + L.x) + 1)
  const bx = u16(w.rd16(si + L.y) - 1)
  let cx = 5
  if (w.rd16(si + L.dir) !== 1) { cx = u16(-cx); ax = u16(ax - 3) }
  if (LaunchShell(w, ax, bx, cx, 0xfffb).cf) TransitionLemmState_thunkB(w, si)
}

/**
 * LemmState26ProbeThenExit (0x4250-0x4296), state 26 BAZOOKA: frame + 1, WALKER at 1Bh (signed);
 * frame 0Ah fires LaunchShell(x-2 or x-5, y-6, +-8, -3), CF -> WALKER.
 */
export function LemmState26ProbeThenExit(w, si) {
  if (!TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y)).al) return TransitionLemmState_thunkA(w, si)
  const bl = (w.rd8(si + L.frame) + 1) & 0xff
  if (!(s8(bl) < 0x1b)) return TransitionLemmState_thunkB(w, si)
  w.wr8(si + L.frame, bl)
  if (bl !== 0x0a) return
  let ax = u16(w.rd16(si + L.x) - 2)
  const bx = u16(w.rd16(si + L.y) - 6)
  let cx = 8
  if (w.rd16(si + L.dir) !== 1) { cx = u16(-cx); ax = u16(ax - 3) }
  if (LaunchShell(w, ax, bx, cx, 0xfffd).cf) TransitionLemmState_thunkB(w, si)
}

// ------------------------------------------------------------------------------- SUPER LEMMING (37)

const S37_TARGETS = [0x45ec, 0x43e5, 0x4406, 0x44f1, 0x4543, 0x457a, 0x45b2, 0x45ca, 0x45e2]

/**
 * LemmState37SubDispatch (0x43CE-0x468F), state 37 SUPER LEMMING; DI = Lemming.vx = its slot
 * (type 5), sub-state at slot+1Ah through LemmState37ObjTypeJumpTable (0x4692, no bound check).
 * Sub-states 2 and 3 share the take-off code: every tick of the flight re-aims at the cursor.
 * Surprise kept: once the lemming is within 8 px of the cursor, the turn's x velocity is the
 * negated slot+4 - the displacement LineProjectileStep made last tick (0x44B1) - and the facing
 * follows it, but the y half (slot+6) is only negated, never used for the facing.
 */
export function LemmState37SubDispatch(w, si) {
  w.wr16(si + L.hotX, 0xfff7)
  w.wr16(si + L.hotY, 0xfff0)
  const di = w.rd16(si + L.vx)
  let pc = jumpTarget(w, 0x4692, u16(w.rd16(di + OS.state) << 1), S37_TARGETS, 'LemmState37')
  let cx = 0
  let dx = 0
  const X = () => w.rd16(si + L.x)
  const Y = () => w.rd16(si + L.y)
  const setXY = (x, y) => { w.wr16(si + L.x, x); w.wr16(si + L.y, y) }
  for (;;) {
    switch (pc) {
      case 0x43e5: { // take-off: frames to 13h on the ground
        if (!TestTerrainBit(w, X(), Y()).al) { pc = 0x45f5; continue }
        const bl = w.rd8(si + L.frame)
        if (s8(bl) < 0x13) { w.wr8(si + L.frame, bl + 1); return }
        w.wr16(si + L.y, u16(Y() - 7))
      }
      // falls through
      case 0x4406: { // aim at the cursor
        cx = X()
        dx = Y()
        w.wr16(di + OS.x, cx)
        w.wr16(di + OS.y, dx)
        const ax = u16(cursorX(w) - cx)
        const bx = u16(cursorY(w) - dx)
        w.wr16(di + OS.vx, ax)
        w.wr16(di + OS.vy, bx)
        const s = SplitSignAbs(w, ax, bx)
        if (s16(s.cx) < 8 && s16(s.dx) < 8) {
          cx = w.rd16(di + OS.x)
          dx = w.rd16(di + OS.y)
          if (w.rd16(di + OS.state) === 1) { // loc_445E
            w.wr16(si + L.y, u16(Y() + 7))
            pc = 0x45d9
            continue
          }
          const nx = u16(-w.rd16(di + OS.x8))
          w.wr16(di + OS.vx, nx)
          w.wr16(si + L.dir, nx & 0x8000 ? 0xffff : 1)
          w.wr16(di + OS.y8, u16(-w.rd16(di + OS.y8)))
          w.wr16(di + OS.state, 4)
          pc = 0x44f1
          continue
        }
        // loc_4465
        w.wr16(di + OS.stepRate, 7)
        w.wr16(di + OS.dragCount, s.si)
        w.wr16(di + OS.gravCount, s.bp)
        w.wr16(di + OS.state, 2)
        let m = s.cx
        if (!(s16(s.cx) > s16(s.dx))) {
          w.wr16(di + OS.state, 3)
          m = s.dx
        }
        w.wr16(di + OS.lineErr, m >>> 1)
        const dir = VectorToDirection32(w, w.rd16(di + OS.vx), w.rd16(di + OS.vy), PCODE.DirGrid9x9).ax
        w.wr16(di + OS.dir, dir)
        w.wr8(si + L.frame, dir + 0x14)
        w.wr16(di + OS.x8, w.rd16(di + OS.x))
        w.wr16(di + OS.y8, w.rd16(di + OS.y))
        LineProjectileStep(w, di)
        cx = w.rd16(di + OS.x)
        dx = w.rd16(di + OS.y)
        w.wr16(di + OS.x8, u16(w.rd16(di + OS.x8) - cx))
        w.wr16(di + OS.y8, u16(w.rd16(di + OS.y8) - dx))
      }
      // falls through
      case 0x44b7: { // move to (cx, dx): trace the head from the previous tip to the new one
        const o = DirectionOffset(w, w.rd16(di + OS.dir), PCODE.DirVectorsC, cx, dx)
        const ox = w.rd16(di + OS.tipX)
        const oy = w.rd16(di + OS.tipY)
        w.wr16(di + OS.tipX, o.ax)
        w.wr16(di + OS.tipY, o.bp)
        const t = TraceLineToPMaskHit(w, ox, u16(oy - 1), o.ax, o.bp)
        if (!t.zf) { pc = 0x460a; continue }
        setXY(cx, dx)
        w.wr16(si + L.hotX, 0xfff9)
        w.wr16(si + L.hotY, 0xfff8)
        return
      }
      case 0x44f1: { // turn (frames 14h..33h), position += LemmState37DeltaTable[frame - 14h]
        const bh = w.rd8(si + L.frame)
        let bl = bh
        if (bl === 0x2c) { // loc_4536
          w.wr16(di + OS.state, 5)
          w.wr8(si + L.frame, 0x33)
          w.wr16(si + L.y, u16(Y() + 8))
          pc = 0x4543
          continue
        }
        if (s8(bl) > 0x2c || s8(bl) < 0x1c) {
          bl = (bl - 1) & 0xff
          if (s8(bl) < 0x14) bl = 0x33
        } else bl = (bl + 1) & 0xff
        w.wr8(si + L.frame, bl)
        const b = u16(u16(bh - 0x14) * 4)
        const ddx = w.cs16(u16(b + PCODE.LemmState37DeltaTable))
        const ddy = w.cs16(u16(b + PCODE.LemmState37DeltaTable + 2))
        w.wr16(di + OS.vy, ddy)
        w.wr16(si + L.x, u16(X() + ddx))
        w.wr16(si + L.y, u16(Y() + ddy))
        cx = X()
        dx = Y()
        pc = 0x44b7
        continue
      }
      case 0x4543: { // rise (frames 34h..3Fh), y -= LemmState37RiseTable
        w.wr8(si + L.frame, w.rd8(si + L.frame) + 1)
        const bl = w.rd8(si + L.frame)
        if (!(s8(bl) >= 0x40)) {
          const ax = w.cs16(u16(PCODE.LemmState37RiseTable + ((bl - 0x34) & 0xff) * 2))
          w.wr16(si + L.y, u16(Y() - ax))
          if (TestTerrainBit(w, u16(X() - 9), Y()).al) { pc = 0x460a; continue }
          return
        }
        w.wr16(di + OS.state, 6) // loc_4571
        w.wr8(si + L.frame, 0x3f)
      }
      // falls through
      case 0x457a: { // hover down 3 px per tick (frames 40h..4Fh)
        const x = X()
        const y = Y()
        const t = TraceLineToPMaskHit(w, x, u16(y - 1), x, u16(y + 3))
        if (t.zf) {
          setXY(x, u16(y + 3))
          let bl = (w.rd8(si + L.frame) + 1) & 0xff
          if (s8(bl) > 0x4f) bl = 0x40
          w.wr8(si + L.frame, bl)
          return
        }
        setXY(t.cx, t.dx) // loc_45A4: onto the solid pixel
        w.wr16(di + OS.state, 7)
        w.wr8(si + L.frame, 0x4f)
      }
      // falls through
      case 0x45b2: {
        const bl = (w.rd8(si + L.frame) + 1) & 0xff
        if (s8(bl) < 0x54) { w.wr8(si + L.frame, bl); return }
        w.wr16(di + OS.state, 8)
        w.wr8(si + L.frame, 0x0b)
      }
      // falls through
      case 0x45ca: {
        const bl = (w.rd8(si + L.frame) + 1) & 0xff
        if (s8(bl) < 0x14) { w.wr8(si + L.frame, bl); return }
      }
      // falls through
      case 0x45d9:
        w.wr16(di + OS.state, 9)
        w.wr8(si + L.frame, 0x0c)
      // falls through
      case 0x45e2: {
        const bl = (w.rd8(si + L.frame) - 1) & 0xff
        if (bl & 0x80) { // loc_45ED
          w.wr16(di + OS.state, 0)
          return TransitionLemmState_thunkB(w, si)
        }
        w.wr8(si + L.frame, bl)
        return
      }
      case 0x45ec:
        return
      case 0x45f5:
        w.wr16(di + OS.state, 0)
        return TransitionLemmState_thunkA(w, si)
      case 0x45fd:
        setXY(cx, dx)
        w.wr16(di + OS.state, 0)
        return TransitionLemmState_thunk66(w, si)
      case 0x460a: { // hit: back to the last free point, splash, stun or bounce off
        cx = w.rd16(w.at.TraceHitXY)
        dx = w.rd16(w.at.TraceHitXY + 2)
        setXY(cx, dx)
        w.wr16(di + OS.state, 0)
        w.wr16(si + L.dir, 1)
        if (CheckWaterSplash(w, cx, u16(dx - 1)).cf) {
          w.wr16(si + L.y, u16(Y() - 1))
          return TransitionLemmState(w, si, 0x5d)
        }
        if (w.rd16(di + OS.vy) & 0x8000) {
          let found = false
          for (let bx = 9; bx !== 0; bx--) {
            dx = u16(dx + 1)
            if (TestTerrainBit(w, cx, dx).al) { found = true; break }
          }
          if (found) { pc = 0x45fd; continue }
        }
        setXY(cx, dx) // loc_464F
        let vx = w.rd16(di + OS.vx)
        if (vx & 0x8000) {
          w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
          vx = u16(s16(vx) >> 3)
        } else vx = u16(-(s16(u16(-vx)) >> 3))
        let vy = w.rd16(di + OS.vy)
        if (vy & 0x8000) vy = u16(s16(vy) >> 3)
        else vy = u16(-(s16(u16(-vy)) >> 3))
        w.call('ApplyChainReleaseImpulse', { si, cx: vx, dx: vy })
        return TransitionLemmState(w, si, 0x41)
      }
      default:
        throw new Error(`LemmState37: no code at ${pc.toString(16)}`)
    }
  }
}

// ------------------------------------------------------------------------------- ROPER (45)

/**
 * RoperAimFrame (0x4864-0x4889): frame = LemmState45AimPhaseTable[dir & 0FEh] + 1Dh, dir =
 * DirectionBetweenPoints(lemming -> cursor + (0, 8)).
 */
export function RoperAimFrame(w, si) {
  const d = DirectionBetweenPoints(w, cursorX(w), u16(cursorY(w) + 8), w.rd16(si + L.x), w.rd16(si + L.y)).ax
  const bx = w.cs16(u16(PCODE.LemmState45AimPhaseTable + (d & 0xfe)))
  w.wr8(si + L.frame, (bx + 0x1d) & 0xff)
}

/**
 * LemmState45SubDispatch (0x473E-0x483B), state 45 ROPER; phase in vy (already doubled) through
 * LemmState45PhaseJumpTable (0x483C: 0, 2, 4, 6).
 * Surprises kept: frame 9 of the dig-in jumps straight to 12h (and burns the anchor); a click
 * fires without checking the ground or the shots left - the shot counter (word xDecay) is only
 * tested while the button is up, so failed launches with the button held can run it below 0
 * (FFFFh, never 0 again: the ROPER then stays until it falls); phase 4's end test is a signed
 * byte compare (frames >= 80h never finish).
 */
export function LemmState45SubDispatch(w, si) {
  const pc = jumpTarget(w, 0x483c, w.rd16(si + L.vy), [0x4746, 0x479c, 0x47f1, 0x480f], 'LemmState45')
  if (pc === 0x4746) {
    const bl = (w.rd8(si + L.frame) + 1) & 0xff
    if (bl === 9) {
      w.wr8(si + L.frame, 0x12)
      w.call('PutBOBInBack', { ax: 0xc00c, bx: 0, cx: u16(w.rd16(si + L.x) - 2), dx: u16(w.rd16(si + L.y) - 3) })
      return
    }
    if (!(s8(bl) >= 0x1d)) { w.wr8(si + L.frame, bl); return }
    w.wr16(si + L.vy, 2) // loc_4774
    RoperAimFrame(w, si)
    w.wr8(si + L.frameLeft, 0)
    w.wr16(si + L.hotX, 0xfff8)
    return roperHotY(w, si)
  }
  if (pc === 0x479c) {
    if (buttonDown(w)) { // loc_47BD
      const cx = w.rd16(si + L.x)
      const dx = w.rd16(si + L.y)
      const ax = cursorX(w)
      const bx = cursorY(w)
      w.wr16(si + L.scratch28, 1)
      if (!(s16(cx) <= s16(ax))) w.wr16(si + L.scratch28, 0xffff)
      if (LaunchRope(w, si, cx, u16(dx - 1), ax, bx).cf) {
        w.wr16(si + L.xDecay, u16(w.rd16(si + L.xDecay) - 1))
        return
      }
      w.wr8(si + L.frame, w.rd8(si + L.frame) + 0x0b)
      w.wr16(si + L.vy, 4)
      w.wr16(w.at.FXNumber, 2)
      return
    }
    if (w.rd16(si + L.xDecay) === 0) return roperDone(w, si)
    if (!TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y)).al) { // loc_4831
      w.wr8(w.at.SkillCooldownFlags + 1, 1)
      return TransitionLemmState(w, si, 0x40)
    }
    RoperAimFrame(w, si)
    return roperHotY(w, si)
  }
  if (pc === 0x47f1) {
    w.wr8(si + L.frame, w.rd8(si + L.frame) + 0x0b)
    if (!(s8(w.rd8(si + L.frame)) > 0x3d)) return
    w.wr16(si + L.vy, 6)
    w.wr8(si + L.frame, w.rd16(si + L.scratch28) === 1 ? 0 : 9)
    return
  }
  // loc_480F: wait while the rope head flies
  const di = w.rd16(si + L.vx)
  const st = w.rd16(di + OS.state)
  if (st === 0 || st === 5) return roperDone(w, si)
}

/** loc_4785: hot y -0Ah, -8 on frames 1Dh and 27h. */
function roperHotY(w, si) {
  w.wr16(si + L.hotY, 0xfff6)
  const f = w.rd8(si + L.frame)
  if (f === 0x1d || f === 0x27) w.wr16(si + L.hotY, 0xfff8)
}

/** loc_481F: step back, SkillCooldownFlags[1] = 1, WALKER. */
function roperDone(w, si) {
  w.wr16(si + L.x, u16(w.rd16(si + L.x) - w.rd16(si + L.dir)))
  w.wr8(w.at.SkillCooldownFlags + 1, 1)
  return TransitionLemmState(w, si, 0)
}
