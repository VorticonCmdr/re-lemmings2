/**
 * SkillActivationTable (PROCESS 0x7C15) entries of the terrain family. Each: fn(w, si, dx) -> CF
 * (1 = refused); DX = old state (saved by TransitionLemmState, so clobbering it does not leak).
 */
import { L } from '../../record.js'
import { u16 } from '../../world.js'
import { LookupLemmingAnim } from '../../primitives.js'
import { isTick, setCategory, activationRefused } from '../../transition.js'

/** A plain "state N, category 1" activation (no gate). */
const plain = (n) => (w, si) => {
  w.wr16(si + L.state, n)
  setCategory(w, 1)
  return 0
}

/** ActivateBomber (0x7FE2-0x7FED), entry 7. */
export const ActivateBomber = plain(0x07)
/** ActivateScooper (0x7FEE-0x7FF9), entry 8. */
export const ActivateScooper = plain(0x08)
/** ActivateClubBasher (0x8135-0x8140), entry 15. */
export const ActivateClubBasher = plain(0x0f)
/** ActivateDigger (0x81A3-0x81AE), entry 17. */
export const ActivateDigger = plain(0x11)
/** ActivateBasher (0x81EE-0x81F9), entry 20. */
export const ActivateBasher = plain(0x14)
/** ActivateMiner (0x81FA-0x8205), entry 21. */
export const ActivateMiner = plain(0x15)
/** ActivateFencer (0x8322-0x832D), entry 28. */
export const ActivateFencer = plain(0x1c)
/** ActivateStomper (0x832E-0x8339), entry 29. */
export const ActivateStomper = plain(0x1d)
/** ActivatePlanter (0x84D2-0x84DD), entry 39. */
export const ActivatePlanter = plain(0x27)

/**
 * ActivateFiller (0x7F4C-0x7F8F), entry 3; ActivateSandPourer (0x7F32, entry 47, type 1,
 * state 2Fh) and ActivateGluePourer (0x7F3F, entry 48, type 2, state 30h) join its tail at
 * 0x7F57: the state is set first, then the first of the 4 FillTable slots (1E8h bytes) with
 * word 0 == 0 is claimed: vx = slot, slot+2 = 0, slot+0 = 1, slot+6 = type, slot+4 = dir,
 * category 1. All busy: category 0, the old state is put back (`pop [si+10h]`), CF = 1.
 */
const fillTail = (state, type) => (w, si) => {
  const old = w.rd16(si + L.state)
  w.wr16(si + L.state, state)
  let di = w.at.FillTable
  for (let k = 0; k < 4; k++, di = u16(di + 0x1e8)) {
    if (w.rd16(di) !== 0) continue
    w.wr16(si + L.vx, di)
    w.wr16(di + 2, 0)
    w.wr16(di, 1)
    w.wr16(di + 6, type)
    w.wr16(di + 4, w.rd16(si + L.dir))
    setCategory(w, 1)
    return 0
  }
  setCategory(w, 0)
  w.wr16(si + L.state, old)
  return 1
}
export const ActivateFiller = fillTail(0x03, 0)
export const ActivateSandPourer = fillTail(0x2f, 1)
export const ActivateGluePourer = fillTail(0x30, 2)

/** ActivateBuilder (0x81DD-0x81ED), entry 19: state 13h, vx = 0Ch bricks. */
export function ActivateBuilder(w, si) {
  w.wr16(si + L.state, 0x13)
  w.wr16(si + L.vx, 0x0c)
  setCategory(w, 1)
  return 0
}

/**
 * ActivateLaserBlaster (0x8763-0x878B), entry 23: needs SkillCooldownFlags[2] (1DAh) != 0 and
 * clears it; state 17h, vx = 0, vy = -1. Else category 0, CF = 1.
 */
export function ActivateLaserBlaster(w, si) {
  const f = w.at.SkillCooldownFlags + 2
  if (w.rd8(f) === 0) return activationRefused(w)
  w.wr8(f, 0)
  w.wr16(si + L.state, 0x17)
  w.wr16(si + L.vx, 0)
  w.wr16(si + L.vy, 0xffff)
  setCategory(w, 1)
  return 0
}

/**
 * ActivateExploder (0x824A-0x8291), entry 24. Click (ProcessBusy != FFh): refuse if the fuse
 * bit 800h is set, else set it, fuse = 4Bh, category 2. Tick: state 18h; fallDist != 0 ->
 * frame 10h, flags |= 8000h, category 2 (no LoadLemmStateInit: it keeps the old sprite and
 * starts past the settle-down frames); else category 1.
 */
export function ActivateExploder(w, si) {
  if (!isTick(w)) {
    const fl = w.rd16(si + L.flags)
    if (fl & 0x800) return activationRefused(w)
    w.wr16(si + L.flags, fl | 0x800)
    w.wr16(si + L.fuse, 0x4b)
    setCategory(w, 2)
    return 0
  }
  w.wr16(si + L.state, 0x18)
  if (w.rd16(si + L.fallDist) === 0) {
    setCategory(w, 1)
    return 0
  }
  w.wr8(si + L.frame, 0x10)
  w.wr16(si + L.flags, w.rd16(si + L.flags) | 0x8000)
  setCategory(w, 2)
  return 0
}

/**
 * ActivateStacker (0x8390-0x83D6), entry 31: state 1Fh, vx = 0Ch. dir < 0: sets its own sprite
 * (LookupLemmingAnim 1Fh, frame 10h, box 10h x 0Dh, DRAW, hotY -0Bh, frameLeft 0, hotX -8),
 * category 0; else category 1.
 */
export function ActivateStacker(w, si) {
  w.wr16(si + L.state, 0x1f)
  w.wr16(si + L.vx, 0x0c)
  if (!(w.rd16(si + L.dir) & 0x8000)) {
    setCategory(w, 1)
    return 0
  }
  LookupLemmingAnim(w, si, 0x1f)
  w.wr8(si + L.frame, 0x10)
  w.wr16(si + L.boxW, 0x10)
  w.wr16(si + L.boxH, 0x0d)
  w.wr16(si + L.drawHandler, w.rd16(w.at.DRAW))
  w.wr16(si + L.hotY, 0xfff5)
  w.wr8(si + L.frameLeft, 0)
  w.wr16(si + L.hotX, 0xfff8)
  setCategory(w, 0)
  return 0
}

/**
 * ActivatePlatformer (0x8404-0x845C), entry 34: state 22h. From state 7Ch (the end pause):
 * continues with its own sprite (box 10h x 0Dh, hotY -0Dh, frame 15h, frameLeft 26h, DRAW,
 * LookupLemmingAnim 22h, hotX -9 / -6 when dir < 0), vx = 0Ch, category 0. Otherwise vx = 0Bh,
 * category 1.
 */
export function ActivatePlatformer(w, si) {
  const old = w.rd16(si + L.state)
  w.wr16(si + L.state, 0x22)
  if (old !== 0x7c) {
    w.wr16(si + L.vx, 0x0b)
    setCategory(w, 1)
    return 0
  }
  w.wr16(si + L.boxW, 0x10)
  w.wr16(si + L.boxH, 0x0d)
  w.wr16(si + L.hotY, 0xfff3)
  w.wr8(si + L.frame, 0x15)
  w.wr8(si + L.frameLeft, 0x26)
  w.wr16(si + L.drawHandler, w.rd16(w.at.DRAW))
  LookupLemmingAnim(w, si, 0x22)
  w.wr16(si + L.hotX, (w.rd16(si + L.dir) & 0x8000) ? 0xfffa : 0xfff7)
  w.wr16(si + L.vx, 0x0c)
  setCategory(w, 0)
  return 0
}

/** ActivateFlameThrower (0x8752-0x8762), entry 36: state 24h, vx = 0. */
export function ActivateFlameThrower(w, si) {
  w.wr16(si + L.state, 0x24)
  w.wr16(si + L.vx, 0)
  setCategory(w, 1)
  return 0
}
