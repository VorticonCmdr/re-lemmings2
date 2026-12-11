/**
 * Family "flyers": SkillActivationTable entries (PROCESS 0x7C15) 4, 14, 38, 43, 46, 49, 50.
 * All accept unconditionally (CF = 0, TransitionCategory 1 -> LoadLemmStateInit) - on a tick
 * and on a panel click alike: none of them reads ProcessBusy.
 */
import { L } from '../../record.js'
import { u16 } from '../../world.js'
import { setCategory } from '../../transition.js'

/** ActivateBallooner (0x7F90-0x7FA6): state 4, vx = vy = 0, xDecay word (with gravTimer) = 0. */
export function ActivateBallooner(w, si) {
  w.wr16(si + L.state, 4)
  w.wr16(si + L.vx, 0)
  w.wr16(si + L.vy, 0)
  w.wr16(si + L.xDecay, 0)
  setCategory(w, 1)
  return 0
}

/** ActivateMagicCarpet (0x811E-0x8134): state 0Eh, vx = vy = xDecay word = 0. */
export function ActivateMagicCarpet(w, si) {
  w.wr16(si + L.state, 0x0e)
  w.wr16(si + L.vx, 0)
  w.wr16(si + L.vy, 0)
  w.wr16(si + L.xDecay, 0)
  setCategory(w, 1)
  return 0
}

/** ActivateSurfer (0x8BB9-0x8BD6): state 26h, vx = vy = 0, scratch28 byte = 2Dh, FXNumber = 32h. */
export function ActivateSurfer(w, si) {
  w.wr16(si + L.state, 0x26)
  w.wr16(si + L.vx, 0)
  w.wr16(si + L.vy, 0)
  w.wr8(si + L.scratch28, 0x2d)
  w.wr16(w.at.FXNumber, 0x32)
  setCategory(w, 1)
  return 0
}

/** ActivateJetPack (0x8606-0x8626): state 2Bh, vx = vy = xDecay word = 0, fuel scratch28 = 96h, scratch2A = 0. */
export function ActivateJetPack(w, si) {
  w.wr16(si + L.state, 0x2b)
  w.wr16(si + L.vx, 0)
  w.wr16(si + L.vy, 0)
  w.wr16(si + L.xDecay, 0)
  w.wr16(si + L.scratch28, 0x96)
  w.wr16(si + L.scratch2A, 0)
  setCategory(w, 1)
  return 0
}

/** ActivateTwister (0x873B-0x8751): state 2Eh, xDecay word = vy = vx = 0. */
export function ActivateTwister(w, si) {
  w.wr16(si + L.state, 0x2e)
  w.wr16(si + L.xDecay, 0)
  w.wr16(si + L.vy, 0)
  w.wr16(si + L.vx, 0)
  setCategory(w, 1)
  return 0
}

/** ActivateIcarusWings (0x86FF-0x871A): state 31h, vx = vy = xDecay word = 0, rise counter scratch28 = 8. */
export function ActivateIcarusWings(w, si) {
  w.wr16(si + L.state, 0x31)
  w.wr16(si + L.vx, 0)
  w.wr16(si + L.vy, 0)
  w.wr16(si + L.xDecay, 0)
  w.wr16(si + L.scratch28, 8)
  setCategory(w, 1)
  return 0
}

/** ActivateHangGlider (0x871B-0x873A): state 32h, xDecay word = 0, vy = FA24h (-1500), vx = dir << 8. */
export function ActivateHangGlider(w, si) {
  w.wr16(si + L.state, 0x32)
  w.wr16(si + L.xDecay, 0)
  w.wr16(si + L.vy, 0xfa24)
  w.wr16(si + L.vx, u16(w.rd16(si + L.dir) << 8))
  setCategory(w, 1)
  return 0
}
