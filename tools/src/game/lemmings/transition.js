/**
 * TransitionLemmState and the parts of its machinery the transcribed states reach:
 * MagnoBootTransitionVeto, the core activation routines (SkillActivationTable, PROCESS 0x7C15 -
 * the table itself is `w.registry.activations`, these are registered by states/core.js), and
 * the four TransitionCategory handlers (0x7C0D).
 *
 * Activation routines return CF (1 = refused). They read ProcessBusy to tell a tick
 * (FFh, inside ProcessLemmings: switch state) from a panel click (grant the ability bit only).
 */
import { L, ABILITY } from './record.js'
import { u16, s8, PROCESS_CODE } from './world.js'
import { LookupLemmingAnim, ScanColumnUpForTerrain } from './primitives.js'

/** ProcessBusy = FFh: called from a tick (switch state), else from a panel click. */
export const isTick = (w) => w.rd8(w.at.ProcessBusy) === 0xff
/** TransitionCategory (shared 1E1h): 0/2 leave only, 1 LoadLemmStateInit, 3 InitWalkerSprite. */
export const setCategory = (w, c) => w.wr8(w.at.TransitionCategory, c)

/**
 * loc_7E84 (0x7E84-0x7E8A): shared activation failure exit - category 0, CF set. Exported for
 * the family files (many activation routines jump here).
 */
export function activationRefused(w) {
  setCategory(w, 0)
  return 1
}

/**
 * Click path shared by CLIMBER/FLOATER/PARACHUTER/SLIDER/ROCK CLIMBER: refuse if the ability
 * bit is already set, else set it with category 2 (ability only, state unchanged).
 */
function grantAbility(w, si, bit) {
  const f = w.rd16(si + L.flags)
  if (f & bit) return activationRefused(w)
  w.wr16(si + L.flags, f | bit)
  setCategory(w, 2)
  return 0
}

/** ActivateWalker (0x7E8B-0x7EA9), entry 0. RUNNER ability -> state 2 (loc_7F22). */
export function ActivateWalker(w, si) {
  if (w.rd16(si + L.flags) & ABILITY.RUNNER) return runnerTick(w, si)
  w.wr16(si + L.state, 0)
  w.wr8(si + L.vx, 0)
  w.wr16(si + L.fallDist, 0)
  setCategory(w, 3)
  return 0
}

/** ActivateRunner (0x7EFF-0x7F31), entry 2. */
export function ActivateRunner(w, si) {
  if (isTick(w)) return runnerTick(w, si)
  const f = w.rd16(si + L.flags)
  if (f & ABILITY.RUNNER) return activationRefused(w)
  w.wr16(si + L.flags, f | ABILITY.RUNNER)
  if (w.rd16(si + L.state) === 0) return runnerTick(w, si)
  setCategory(w, 2)
  return 0
}

/** loc_7F22: state 2, [si+22h] byte 0, category 1. */
function runnerTick(w, si) {
  w.wr16(si + L.state, 2)
  w.wr8(si + L.vx, 0)
  setCategory(w, 1)
  return 0
}

/** ActivateClimber (0x81AF-0x81DC), entry 18. */
export function ActivateClimber(w, si) {
  if (!isTick(w)) return grantAbility(w, si, ABILITY.CLIMBER)
  w.wr16(si + L.state, 0x12)
  w.wr16(si + L.flags, w.rd16(si + L.flags) | ABILITY.CLIMBER)
  setCategory(w, 1)
  return 0
}

/** ActivateFloater (0x8206-0x8238), entry 22. */
export function ActivateFloater(w, si) {
  if (!isTick(w)) return grantAbility(w, si, ABILITY.FLOATER)
  w.wr16(si + L.state, 0x16)
  w.wr16(si + L.flags, w.rd16(si + L.flags) | ABILITY.FLOATER)
  w.wr16(si + L.vx, 0)
  setCategory(w, 1)
  return 0
}

/** ActivateParachuter (0x84DE-0x8535), entry 40. */
export function ActivateParachuter(w, si) {
  if (!isTick(w)) return grantAbility(w, si, ABILITY.PARACHUTER)
  w.wr16(si + L.state, 0x28)
  w.wr16(si + L.flags, w.rd16(si + L.flags) | ABILITY.PARACHUTER)
  w.wr16(si + L.xDecay, 0)
  w.wr16(si + L.vx, 0x7d0)
  if (w.rd16(si + L.dir) !== 1) w.wr16(si + L.vx, u16(-w.rd16(si + L.vx)))
  w.wr16(si + L.vy, 0)
  w.wr16(si + L.scratch2A, 0)
  w.wr16(si + L.scratch2C, u16(w.rd16(si + L.x) - 8))
  w.wr16(si + L.scratch2E, u16(w.rd16(si + L.y) - 0x11))
  setCategory(w, 1)
  return 0
}

/** ActivateSlider (0x8536-0x85B6), entry 41. */
export function ActivateSlider(w, si) {
  if (!isTick(w)) return grantAbility(w, si, ABILITY.SLIDER)
  const st = w.rd16(si + L.state)
  if (st !== 0x86 && st !== 1 && st !== 0x2c) {
    w.wr16(si + L.state, 0x29)
    setCategory(w, 1)
    return 0
  }
  // loc_8570: turn round and set up the slide sprite directly (category 0)
  w.wr16(si + L.boxW, 0x10)
  w.wr16(si + L.boxH, 9)
  w.wr16(si + L.hotY, 0xfff7)
  w.wr16(si + L.x, u16(w.rd16(si + L.x) - w.rd16(si + L.dir)))
  w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
  w.wr16(si + L.hotX, 0xfffa)
  if (w.rd16(si + L.dir) !== 1) w.wr16(si + L.hotX, 0xfff7)
  w.wr8(si + L.frame, 9)
  w.wr8(si + L.frameLeft, 0x0c)
  w.wr16(si + L.drawHandler, w.rd16(w.at.DRAW))
  LookupLemmingAnim(w, si, 0x29)
  w.wr16(si + L.state, 0x29)
  setCategory(w, 0)
  return 0
}

/** ActivateRockClimber (0x85B7-0x8605), entry 42. */
export function ActivateRockClimber(w, si) {
  if (!isTick(w)) return grantAbility(w, si, ABILITY.ROCK_CLIMBER)
  const cx = u16(w.rd16(si + L.x) - w.rd16(si + L.dir))
  const r = ScanColumnUpForTerrain(w, cx, w.rd16(si + L.y), 6, 0xffff)
  if (!r.zf) {
    w.wr16(si + L.x, u16(w.rd16(si + L.x) - w.rd16(si + L.dir)))
    w.wr16(si + L.dir, u16(-w.rd16(si + L.dir)))
    setCategory(w, 0)
    return 1
  }
  w.wr16(si + L.state, 0x2a)
  w.wr8(si + L.vx, 0)
  setCategory(w, 1)
  return 0
}

/** ActivateState64Fall (0x878C-0x879C). */
export function ActivateState64Fall(w, si) {
  w.wr16(si + L.state, 0x40)
  w.wr16(si + L.fallDist, 0)
  setCategory(w, 1)
  return 0
}

/** ActivateState65Airborne (0x879D-0x87A8). */
export function ActivateState65Airborne(w, si) {
  w.wr16(si + L.state, 0x41)
  setCategory(w, 1)
  return 0
}

/** ActivateDefault66 (0x87A9-0x87BE): state 42h, loop count byte 1, FX 0Eh. */
export function ActivateDefault66(w, si) {
  w.wr16(si + L.state, 0x42)
  w.wr8(si + L.vx, 1)
  w.wr16(w.at.FXNumber, 0x0e)
  setCategory(w, 1)
  return 0
}

/** ActivateState79OnChain (0x8870-0x887B). */
export function ActivateState79OnChain(w, si) {
  w.wr16(si + L.state, 0x4f)
  setCategory(w, 1)
  return 0
}

/** ActivateState94 (0x88B8-0x88C9): splat, FX 0Fh. */
export function ActivateState94(w, si) {
  w.wr16(si + L.state, 0x5e)
  w.wr16(w.at.FXNumber, 0x0f)
  setCategory(w, 1)
  return 0
}

/** ActivateState107 (0x88DC-0x88E7). */
export function ActivateState107(w, si) {
  w.wr16(si + L.state, 0x6b)
  setCategory(w, 1)
  return 0
}

/**
 * MagnoBootTransitionVeto (0x7D2B-0x7D51): CF = 1 refuses the change when the lemming is a
 * MAGNO BOOTER (state 19h) past frame 7 (signed byte compare), unless BX < 0 or BX is
 * 5Dh/18h/8Ah.
 */
export function MagnoBootTransitionVeto(w, si, bx) {
  if (bx & 0x8000) return 0
  if (bx === 0x5d || bx === 0x18 || bx === 0x8a) return 0
  if (w.rd16(si + L.state) !== 0x19) return 0
  return s8(w.rd8(si + L.frame)) > 7 ? 1 : 0
}

/**
 * TransitionLemmState (0x7BD8-0x7C0C): BX = requested state. Veto, then the activation
 * routine SkillActivationTable[BL] (DX = old state), then TransitionCategoryCallTable[cat & 3]
 * unless the activation refused. Saves all registers; returns CF (1 = refused).
 *
 * `regs`: the caller's other registers, which the original passes through untouched to the
 * activation routine (it only changes BX and DX). Activations 92, 110, 129, 130, 137, 138 read
 * DI (the object that triggered them) and 138 also CL (animation id) - see the probe in
 * README.md "Calling conventions". Activation signature: `fn(w, si, dx, regs)`.
 * `w.ext['Activate_<n>']` (test stubs) wins over the registry, so a registered activation can
 * be stubbed by name like an unregistered one.
 */
export function TransitionLemmState(w, si, bx, regs = {}) {
  bx = u16(bx)
  if (MagnoBootTransitionVeto(w, si, bx)) return 1
  const dx = w.rd16(si + L.state)
  const idx = bx & 0xff
  w.trace?.('activation', idx, si)
  const name = `Activate_${idx}`
  const act = w.ext[name] ? null : w.registry.activations.get(idx)
  const cf = act ? act(w, si, dx, regs) : (w.call(name, { ...regs, si, dx })?.cf ?? 0)
  if (cf) return 1
  TransitionCategoryCallTable[w.rd8(w.at.TransitionCategory) & 3](w, si, dx)
  return 0
}

/**
 * LoadLemmStateInit (0x7D52-0x7DEF), category 1: loads LemmStateInitTable[state] (8 bytes:
 * anim id, box height, hot x facing left/right, hot y word, frame, frame-left).
 * Tribe remaps: state 6 -> record 5Fh+style and FXNumber = StyleState6FxTable[style-1];
 * 35h -> 42h+style; 36h -> 6Fh+style; 50h -> 50h+style.
 * Quirk kept: state 6 with CurrentStyle 0 takes animation 5Fh and box height from record 6,
 * but hot spot and frames from record 0 (DI is left at CurrentStyle = 0).
 */
export function LoadLemmStateInit(w, si, dx) {
  const T = PROCESS_CODE.LemmStateInitTable
  const bx = w.rd16(si + L.state)
  let di = u16(bx * 8)
  w.wr16(si + L.boxW, 0x10)
  let ax = w.cs16(di + T)
  let bp = ax
  ax = (ax & 0xff) | (ax & 0x80 ? 0xff00 : 0) // cbw
  let remap = false
  if (bx === 6) {
    ax = w.rd16(w.at.CurrentStyle)
    di = ax
    ax = (ax & 0xff00) | ((ax + 0x5f) & 0xff)
    if (di !== 0) {
      di = w.cs16(u16((di - 1) * 2) + PROCESS_CODE.StyleState6FxTable)
      w.wr16(w.at.FXNumber, di)
      remap = true
    }
  }
  if (!remap) {
    for (const [st, add] of [[0x35, 0x42], [0x36, 0x6f], [0x50, 0x50]]) {
      if (bx === st) {
        ax = w.rd16(w.at.CurrentStyle)
        ax = (ax & 0xff00) | ((ax + add) & 0xff)
        remap = true
        break
      }
    }
  }
  if (remap) { // loc_7DAB
    di = u16(ax * 8)
    bp = w.cs16(di + T)
  }
  LookupLemmingAnim(w, si, ax & 0xff)
  w.wr16(si + L.boxH, u16(s8(bp >> 8)))
  ax = w.cs16(di + T + 2)
  if (w.rd16(si + L.dir) === 1) ax = ((ax & 0xff) << 8) | (ax >> 8)
  w.wr16(si + L.hotX, u16(s8(ax)))
  w.wr16(si + L.hotY, w.cs16(di + T + 4))
  ax = w.cs16(di + T + 6)
  w.wr8(si + L.frame, ax)
  w.wr8(si + L.frameLeft, ax >> 8)
  w.wr16(si + L.drawHandler, w.rd16(w.at.DRAW))
  OnLeaveLemmState(w, si, dx)
}

/**
 * InitWalkerSprite (0x7E06-0x7E3A), category 3: box 8x0Ah, hot spot (-2,-0Ah), DRAW+4,
 * frame = ((x + hotX) & 7) | (dir & 8).
 */
export function InitWalkerSprite(w, si, dx) {
  w.wr16(si + L.boxW, 8)
  w.wr16(si + L.boxH, 0x0a)
  w.wr16(si + L.hotX, 0xfffe)
  w.wr16(si + L.hotY, 0xfff6)
  w.wr16(si + L.drawHandler, w.rd16(w.at.DRAW + 4))
  w.wr16(si + L.boxW, 8)
  const al = ((w.rd16(si + L.x) + w.rd16(si + L.hotX)) & 7) | (w.rd16(si + L.dir) & 8)
  w.wr8(si + L.frame, al)
  OnLeaveLemmState(w, si, dx)
}

/**
 * OnLeaveLemmState (0x7E3B-0x7E5F), categories 0/2 and the tail of 1/3. DX = state left.
 * ATTRACTOR (6) and BLOCKER (33h) rebuild their maps (misc hubs, by name); LASER BLASTER
 * (17h) re-enables SkillCooldownFlags[2].
 */
export function OnLeaveLemmState(w, si, dx) {
  if (dx === 6) {
    w.call('ClearAttractorFlags')
    w.call('RestampAllAttractors')
  } else if (dx === 0x33) {
    w.call('ClearBlockerMap')
    w.call('RebuildBlockerMap')
  } else if (dx === 0x17) {
    w.wr8(w.at.SkillCooldownFlags + 2, 1)
  }
}

/** TransitionCategoryCallTable (PROCESS 0x7C0D). */
export const TransitionCategoryCallTable = [OnLeaveLemmState, LoadLemmStateInit, OnLeaveLemmState, InitWalkerSprite]

/** TransitionLemmState_thunkB (0x3724): TransitionLemmState(0). */
export const TransitionLemmState_thunkB = (w, si) => TransitionLemmState(w, si, 0)
/** TransitionLemmState_thunkA (0x372A): TransitionLemmState(40h), start falling. */
export const TransitionLemmState_thunkA = (w, si) => TransitionLemmState(w, si, 0x40)
/** TransitionLemmState_thunk66 (0x3730): TransitionLemmState(42h). */
export const TransitionLemmState_thunk66 = (w, si) => TransitionLemmState(w, si, 0x42)


/**
 * DivertIfRockClimber (0x3736) / DivertIfClimber (0x3745) / DivertIfSlider (0x37C7) /
 * DivertIfSwimmer (0x37D6): if the ability bit is set, `pop ax` (drops the caller's return
 * address) and `jmp TransitionLemmState` with BX = 2Ah / 12h / 29h / 0Ch, so control returns to
 * the caller's CALLER. JS: returns 1 when diverted - the caller must return at once
 * (`if (DivertIfClimber(w, si)) return`); 0 when the bit is clear (plain ret, nothing changed).
 * The TransitionLemmState result (CF) is lost, as in the original.
 */
const divertIf = (bit, state) => (w, si) => {
  if (!(w.rd16(si + L.flags) & bit)) return 0
  TransitionLemmState(w, si, state)
  return 1
}
export const DivertIfRockClimber = divertIf(ABILITY.ROCK_CLIMBER, 0x2a)
export const DivertIfClimber = divertIf(ABILITY.CLIMBER, 0x12)
export const DivertIfSlider = divertIf(ABILITY.SLIDER, 0x29)
export const DivertIfSwimmer = divertIf(ABILITY.SWIMMER, 0x0c)
