/**
 * Family "projectile": SkillActivationTable entries 5, 16, 26, 27, 33, 37, 45 (PROCESS 0x7C15).
 * Activation convention: fn(w, si, dx) -> CF (1 = refused), DX = old state (unused by these).
 */
import { L, ABILITY } from '../record.js'
import { LookupLemmingAnim } from '../primitives.js'
import { setCategory, activationRefused } from '../transition.js'
import { OS, ClaimObjSlot, IsSuperLemmingActive } from './slots.js'

/**
 * ActivateArcher (0x7FA7-0x7FD2), entry 5: needs SkillCooldownFlags[0] (cleared on use, given
 * back by LemmState05); state 5, vy = 0, byte xDecay = 0Ah (shots-after counter), byte
 * gravTimer = 6 (button presses). Category 1 is written before gravTimer (order kept).
 */
export function ActivateArcher(w, si) {
  if (w.rd8(w.at.SkillCooldownFlags) === 0) return activationRefused(w)
  w.wr8(w.at.SkillCooldownFlags, 0)
  w.wr16(si + L.state, 5)
  w.wr16(si + L.vy, 0)
  w.wr8(si + L.xDecay, 0x0a)
  setCategory(w, 1)
  w.wr8(si + L.gravTimer, 6)
  return 0
}

/** RUNNER variant shared by ActivateThrower (0x816F) and ActivateSpearer (0x82E0): own sprite, category 0. */
function runnerCarry(w, si, anim, boxH, hotY, order) {
  if (order === 'thrower') {
    LookupLemmingAnim(w, si, anim)
    w.wr16(si + L.boxW, 0x10)
    w.wr16(si + L.boxH, boxH)
    w.wr16(si + L.hotX, 0xfff9)
    w.wr16(si + L.hotY, hotY)
    w.wr8(si + L.frameLeft, 0x28)
  } else {
    LookupLemmingAnim(w, si, anim)
    w.wr16(si + L.hotX, 0xfff9)
    w.wr16(si + L.hotY, hotY)
    w.wr8(si + L.frameLeft, 0x28)
    w.wr16(si + L.boxW, 0x10)
    w.wr16(si + L.boxH, boxH)
  }
  w.wr16(si + L.drawHandler, w.rd16(w.at.DRAW))
  w.wr8(si + L.frame, 0x14)
  w.wr16(si + L.vy, 3)
  setCategory(w, 0)
  return 0
}

/**
 * ActivateThrower (0x8141-0x81A2), entry 16: ClaimObjSlot -> Lemming.vx, slot type 2, state 1,
 * dir 0; state 10h; xDecay (word) = flags copy. RUNNER (1000h): own animation 10h, category 0.
 * No free slot: CF = 1 without touching TransitionCategory (the jb goes straight to the ret).
 */
export function ActivateThrower(w, si) {
  const c = ClaimObjSlot(w)
  if (c.cf) return 1
  const di = c.di
  w.wr16(si + L.vx, di)
  w.wr16(di + OS.objType, 2)
  w.wr16(di + OS.state, 1)
  w.wr16(di + OS.dir, 0)
  w.wr16(si + L.state, 0x10)
  const ax = w.rd16(si + L.flags)
  w.wr16(si + L.xDecay, ax)
  if (!(ax & ABILITY.RUNNER)) {
    setCategory(w, 1)
    return 0
  }
  return runnerCarry(w, si, 0x10, 0x0a, 0xfff6, 'thrower')
}

/** ActivateBazooka (0x82AD-0x82BD), entry 26: state 1Ah, vy = 5. */
export function ActivateBazooka(w, si) {
  w.wr16(si + L.state, 0x1a)
  w.wr16(si + L.vy, 5)
  setCategory(w, 1)
  return 0
}

/**
 * ActivateSpearer (0x82BE-0x8321), entry 27: like ActivateThrower with slot type 3 (spear),
 * slot dir untouched; state 1Bh; RUNNER: own animation 1Bh, box 10h x 9. No free slot: category 0, CF.
 */
export function ActivateSpearer(w, si) {
  const c = ClaimObjSlot(w)
  if (c.cf) return activationRefused(w)
  const di = c.di
  w.wr16(si + L.vx, di)
  w.wr16(di + OS.state, 1)
  w.wr16(di + OS.objType, 3)
  w.wr16(si + L.state, 0x1b)
  const ax = w.rd16(si + L.flags)
  w.wr16(si + L.xDecay, ax)
  if (!(ax & ABILITY.RUNNER)) {
    setCategory(w, 1)
    return 0
  }
  return runnerCarry(w, si, 0x1b, 9, 0xfff7, 'spearer')
}

/** ActivateMortar (0x83F3-0x8403), entry 33: state 21h, vy = 1 (frame direction). */
export function ActivateMortar(w, si) {
  w.wr16(si + L.state, 0x21)
  w.wr16(si + L.vy, 1)
  setCategory(w, 1)
  return 0
}

/**
 * ActivateSuperLemming (0x8492-0x84D1), entry 37: refused while a type-5 slot is active or no slot
 * is free; else slot type 5, state 1, dir 0, tip = lemming position, FXNumber = 29h, state 25h.
 */
export function ActivateSuperLemming(w, si) {
  if (IsSuperLemmingActive(w).cf) return activationRefused(w)
  const c = ClaimObjSlot(w)
  if (c.cf) return activationRefused(w)
  const di = c.di
  w.wr16(si + L.vx, di)
  w.wr16(di + OS.objType, 5)
  w.wr16(di + OS.state, 1)
  w.wr16(di + OS.dir, 0)
  w.wr16(di + OS.tipX, w.rd16(si + L.x))
  w.wr16(di + OS.tipY, w.rd16(si + L.y))
  w.wr16(w.at.FXNumber, 0x29)
  w.wr16(si + L.state, 0x25)
  setCategory(w, 1)
  return 0
}

/**
 * ActivateRoper (0x86D0-0x86FE), entry 45: needs SkillCooldownFlags[1] (cleared on use, given
 * back by LemmState45); scratch28 = facing, xDecay (word) = 6 shots, state 2Dh, vy = 0 (phase).
 */
export function ActivateRoper(w, si) {
  if (w.rd8(w.at.SkillCooldownFlags + 1) === 0) return activationRefused(w)
  w.wr8(w.at.SkillCooldownFlags + 1, 0)
  w.wr16(si + L.scratch28, w.rd16(si + L.dir))
  w.wr16(si + L.xDecay, 6)
  w.wr16(si + L.state, 0x2d)
  w.wr16(si + L.vy, 0)
  setCategory(w, 1)
  return 0
}
