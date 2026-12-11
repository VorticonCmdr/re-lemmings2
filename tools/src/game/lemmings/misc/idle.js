/**
 * Small per-tick states of family misc (attractor, blocker, dancing, going home, rise, pauses,
 * teleport, switch, trap kill) and the simple internal activations.
 */
import { L } from '../record.js'
import { u16, s8 } from '../world.js'
import { TestTerrainBit, RemoveLemming, LookupLemmingAnim } from '../primitives.js'
import {
  TransitionLemmState, TransitionLemmState_thunkA, TransitionLemmState_thunkB, ActivateState64Fall, setCategory,
} from '../transition.js'

/** Frame count of the lemming's animation: word 0 at the far pointer Lemming.anim. */
const frameCount = (w, si) => w.farRd16(w.rd16(si + L.anim + 2), w.rd16(si + L.anim))

/** Next frame of a looping animation: frame + 1, 0 when it equals the frame count (0x3B1E / 0x3B52). */
function loopFrame(w, si) {
  let al = (w.rd8(si + L.frame) + 1) & 0xff
  if (al === frameCount(w, si)) al = 0
  w.wr8(si + L.frame, al)
}

/** LemmState137TrapKill (0x3722): `jmp RemoveLemming`. */
export function LemmState137TrapKill(w, si) {
  RemoveLemming(w, si)
}

/**
 * LemmState51BlockerIdleCycleVariant (0x381A-0x3834), BLOCKER: frame = (frame + 1) & 0Fh; no
 * terrain at the feet -> TransitionLemmState(0) then RebuildBlockerMap (whatever the CF).
 */
export function LemmState51BlockerIdleCycleVariant(w, si) {
  w.wr8(si + L.frame, (w.rd8(si + L.frame) + 1) & 0x0f)
  if (TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y)).al) return
  TransitionLemmState(w, si, 0)
  w.call('RebuildBlockerMap') // own hub, by name (states/misc.js MISC_HUBS)
}

/**
 * LemmState80to91ExitHome (0x3AF2-0x3B0C): frame + 1 (stored); equal to the frame count ->
 * x = -1 and TotalHome + 1 (directly, not RemoveLemming).
 */
export function LemmState80to91ExitHome(w, si) {
  const al = (w.rd8(si + L.frame) + 1) & 0xff
  w.wr8(si + L.frame, al)
  if (al !== frameCount(w, si)) return
  w.wr16(si + L.x, 0xffff)
  w.wr16(w.at.TotalHome, u16(w.rd16(w.at.TotalHome) + 1))
}

/** LemmState06AttractorIdleCycle (0x3B0D-0x3B32): no ground -> state 40h; else the animation loops. */
export function LemmState06AttractorIdleCycle(w, si) {
  if (!TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y)).al) {
    TransitionLemmState(w, si, 0x40)
    return
  }
  loopFrame(w, si)
}

/**
 * LemmState53ConditionalIdleCycle (0x3B33-0x3B66), states 53/67-77 (dancing in an attractor
 * zone): cell bit 2000h clear (GetCollision word 0) -> walker; no ground -> falls; else loops.
 */
export function LemmState53ConditionalIdleCycle(w, si) {
  const g = w.call('GetCollision', { cx: w.rd16(si + L.x), dx: w.rd16(si + L.y) })
  if (!(g.bx & 0x2000)) return TransitionLemmState_thunkB(w, si)
  if (!TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y)).al) return TransitionLemmState_thunkA(w, si)
  loopFrame(w, si)
  return undefined
}

/** LemmState107RiseOutOfTerrain (0x3B67-0x3B87): frame 0..7; y - 1; feet clear -> y + 1, walker. */
export function LemmState107RiseOutOfTerrain(w, si) {
  w.wr8(si + L.frame, (w.rd8(si + L.frame) + 1) & 7)
  w.wr16(si + L.y, u16(w.rd16(si + L.y) - 1))
  if (TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y)).al) return
  w.wr16(si + L.y, u16(w.rd16(si + L.y) + 1))
  TransitionLemmState(w, si, 0)
}

/** LemmState108Pause (0x3B88-0x3B97): frame + 1; exactly 15h -> walker. */
export function LemmState108Pause(w, si) {
  const f = (w.rd8(si + L.frame) + 1) & 0xff
  w.wr8(si + L.frame, f)
  if (f === 0x15) TransitionLemmState(w, si, 0)
}

/**
 * The three skill-end pauses (125: 0x3BEB-0x3C04 limit 8, 124: 0x3C05-0x3C1E limit 0Ah, 123:
 * 0x3C1F-0x3C38 limit 8): no ground -> falls; frame + 1 >= limit (signed byte) -> walker.
 */
const skillEndPause = (limit) => (w, si) => {
  if (!TestTerrainBit(w, w.rd16(si + L.x), w.rd16(si + L.y)).al) return TransitionLemmState_thunkA(w, si)
  const f = (w.rd8(si + L.frame) + 1) & 0xff
  w.wr8(si + L.frame, f)
  if (s8(f) >= limit) return TransitionLemmState_thunkB(w, si)
  return undefined
}
export const LemmState125SkillEndPause = skillEndPause(8)
export const LemmState124SkillEndPause = skillEndPause(0x0a)
export const LemmState123SkillEndPause = skillEndPause(8)

/**
 * LemmState130OperateSwitch (0x3D0A-0x3D2D): frame + 1; at the frame count: switch object
 * (vx) +8 = 0, x += dir, walker.
 */
export function LemmState130OperateSwitch(w, si) {
  const f = (w.rd8(si + L.frame) + 1) & 0xff
  w.wr8(si + L.frame, f)
  if (f !== frameCount(w, si)) return
  w.wr16(u16(w.rd16(si + L.vx) + 8), 0)
  w.wr16(si + L.x, u16(w.rd16(si + L.x) + w.rd16(si + L.dir)))
  TransitionLemmState(w, si, 0)
}

/**
 * LemmState129Teleport (0x3D2E-0x3D86). vy != -1: frame + 1; at the frame count: destination
 * object (vx) +6 = 1, vy = -1, position = object (+8, +0Ah) + (+16h, +18h), FXNumber 2Ch.
 * vy = -1: frame - 1; exactly 9 -> x += dir, state 0 (19h if xDecay, the saved old state, is
 * 19h - compared as a word, so its +27h byte must be 0 too).
 */
export function LemmState129Teleport(w, si) {
  if (w.rd16(si + L.vy) !== 0xffff) {
    const f = (w.rd8(si + L.frame) + 1) & 0xff
    w.wr8(si + L.frame, f)
    if (f !== frameCount(w, si)) return
    const di = w.rd16(si + L.vx)
    w.wr16(u16(di + 6), 1)
    w.wr16(si + L.vy, 0xffff)
    w.wr16(si + L.x, u16(w.rd16(u16(di + 8)) + w.rd16(u16(di + 0x16))))
    w.wr16(si + L.y, u16(w.rd16(u16(di + 0x0a)) + w.rd16(u16(di + 0x18))))
    w.wr16(w.at.FXNumber, 0x2c)
    return
  }
  const f = (w.rd8(si + L.frame) - 1) & 0xff
  w.wr8(si + L.frame, f)
  if (f !== 9) return
  w.wr16(si + L.x, u16(w.rd16(si + L.x) + w.rd16(si + L.dir)))
  TransitionLemmState(w, si, w.rd16(si + L.xDecay) === 0x19 ? 0x19 : 0)
}

// ---------------------------------------------------------------- activations

/** ActivateState53 (0x87BF-0x87CA), entries 53 and 67-77: state 35h, category 1. */
export function ActivateState53(w, si) {
  w.wr16(si + L.state, 0x35)
  setCategory(w, 1)
  return 0
}

/** ActivateState54 (0x8950-0x895B), entry 54: state 36h, category 1. */
export function ActivateState54(w, si) {
  w.wr16(si + L.state, 0x36)
  setCategory(w, 1)
  return 0
}

/** ActivateState78 (0x8864-0x886F), entry 78: state 4Eh, category 1. */
export function ActivateState78(w, si) {
  w.wr16(si + L.state, 0x4e)
  setCategory(w, 1)
  return 0
}

/** ActivateState80 (0x887C-0x888D), entries 80-91: state 50h, FXNumber 0Ah, category 1. */
export function ActivateState80(w, si) {
  w.wr16(si + L.state, 0x50)
  w.wr16(w.at.FXNumber, 0x0a)
  setCategory(w, 1)
  return 0
}

/** ActivateState95 (0x88CA-0x88DB), entry 95: state 5Fh, FXNumber 33h, category 1. */
export function ActivateState95(w, si) {
  w.wr16(si + L.state, 0x5f)
  w.wr16(w.at.FXNumber, 0x33)
  setCategory(w, 1)
  return 0
}

/**
 * ActivateState108 (0x88E8-0x8905), entry 108: state 6Ch, ApplyChainReleaseImpulse(CX = +2,
 * -2 facing left by the sign of dir, DX = -4), category 1. (LemmState108Pause never moves the
 * lemming, so the impulse is lost unless another state uses it.)
 */
export function ActivateState108(w, si) {
  w.wr16(si + L.state, 0x6c)
  const cx = w.rd16(si + L.dir) & 0x8000 ? 0xfffe : 2
  w.call('ApplyChainReleaseImpulse', { si, cx, dx: 0xfffc })
  setCategory(w, 1)
  return 0
}

/** ActivateState123 (0x8A78-0x8A8C), entry 123: state 7Bh, x + 1 when dir < 0, category 1. */
export function ActivateState123(w, si) {
  w.wr16(si + L.state, 0x7b)
  if (w.rd16(si + L.dir) & 0x8000) w.wr16(si + L.x, u16(w.rd16(si + L.x) + 1))
  setCategory(w, 1)
  return 0
}

/** ActivateState124 (0x8A8D-0x8A98), entry 124: state 7Ch, category 1. */
export function ActivateState124(w, si) {
  w.wr16(si + L.state, 0x7c)
  setCategory(w, 1)
  return 0
}

/**
 * ActivateState125 (0x8B95-0x8BB8), entry 125: terrain at (x, y..y+3) -> state 7Dh, category 1;
 * none -> tail-jumps to ActivateState64Fall (state 40h - the lemming falls instead).
 */
export function ActivateState125(w, si) {
  const cx = w.rd16(si + L.x)
  let dx = w.rd16(si + L.y)
  for (let k = 0; k < 4; k++, dx = u16(dx + 1)) {
    if (TestTerrainBit(w, cx, dx).al) {
      w.wr16(si + L.state, 0x7d)
      setCategory(w, 1)
      return 0
    }
  }
  return ActivateState64Fall(w, si)
}

/*
 * The activations below take a caller-supplied DI (object) / CL (animation id), which
 * TransitionLemmState(w, si, bx, regs) forwards to them as `regs` ({di, cx}).
 */

/** ActivateState129 (0x8A4F-0x8A68): xDecay = old state, state 81h, vx = DI, vy = 1, category 1. */
export function ActivateState129(w, si, dx, regs = {}) {
  w.wr16(si + L.xDecay, w.rd16(si + L.state))
  w.wr16(si + L.state, 0x81)
  w.wr16(si + L.vx, regs.di)
  w.wr16(si + L.vy, 1)
  setCategory(w, 1)
  return 0
}

/** ActivateState130 (0x8A69-0x8A77): state 82h, vx = DI, category 1. */
export function ActivateState130(w, si, dx, regs = {}) {
  w.wr16(si + L.state, 0x82)
  w.wr16(si + L.vx, regs.di)
  setCategory(w, 1)
  return 0
}

/** ActivateState137 (0x89F5-0x8A08): state 89h, vx = DI, AnimateObject(DI) (far, L2), category 0. */
export function ActivateState137(w, si, dx, regs = {}) {
  w.wr16(si + L.state, 0x89)
  w.wr16(si + L.vx, regs.di)
  w.call('AnimateObject', { di: regs.di })
  setCategory(w, 0)
  return 0
}

/**
 * ActivateState138 (0x8A09-0x8A4E): state 8Ah, boxW 10h, hotX -8, frame/frameLeft 0, vx = DI,
 * LookupLemmingAnim(CL); boxH = the heights (word +2) of the first two frame records: frame
 * pointer p = word at anim+2, h = [p+2] + [p+8] (es = anim segment), hotY = -boxH, DRAW,
 * category 0.
 */
export function ActivateState138(w, si, dx, regs = {}) {
  w.wr16(si + L.state, 0x8a)
  w.wr16(si + L.boxW, 0x10)
  w.wr16(si + L.hotX, 0xfff8)
  w.wr8(si + L.frameLeft, 0)
  w.wr8(si + L.frame, 0)
  w.wr16(si + L.vx, regs.di)
  LookupLemmingAnim(w, si, regs.cx & 0xff)
  const es = w.rd16(si + L.anim + 2)
  const p = w.farRd16(es, u16(w.rd16(si + L.anim) + 2))
  const h = u16(w.farRd16(es, u16(p + 2)) + w.farRd16(es, u16(p + 8)))
  w.wr16(si + L.boxH, h)
  w.wr16(si + L.hotY, u16(-h))
  w.wr16(si + L.drawHandler, w.rd16(w.at.DRAW))
  setCategory(w, 0)
  return 0
}
