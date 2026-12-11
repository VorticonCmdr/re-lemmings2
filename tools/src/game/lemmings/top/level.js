/**
 * Family "top" - level start and lemming release: InitProcess (export, 0x0-0xEC) and
 * InitALemming (export, 0xED-0x20A) with their code tables StyleHatchTuneTable (0x171),
 * StyleSpawnOffsetTable (0x20B) and StyleHatchOpenFrames (0x23B).
 */
import { L, LEMMING_SIZE } from '../record.js'
import { u16 } from '../world.js'
import { TransitionLemmState } from '../transition.js'

/** PROCESS code tables (read from w.code, see world.js). */
export const LEVEL_TABLES = Object.freeze({
  StyleHatchTuneTable: 0x171, // word per tribe: PlayTune number when the hatches open
  StyleSpawnOffsetTable: 0x20b, // (dx, dy) word pair per tribe: spawn point relative to the hatch
  StyleHatchOpenFrames: 0x23b, // word per tribe: hatch opening frames
})

/** LevelObj fields InitProcess/InitALemming touch (docs/asm/structs*.json). */
const OBJ = { size: 0x02, type: 0x04, part0: 0x16 }
/** ObjectPiece fields (the hatch pointer is part 0 of the object). */
const PIECE = { x: 0x00, y: 0x02, flags: 0x04, frame: 0x06 }

/**
 * InitProcess (0x0-0xEC), export: level start of the lemming simulation.
 *  - HatchState = FFh; HatchPtrList = part 0 (object+16h) of every ObjList record whose type
 *    low byte is 2 (entrance hatch), 0-terminated, each hatch's timer (part0+6) zeroed;
 *    pNextHatch = HatchPtrList. The walk is `cmp si,[pObjList]; jae` (unsigned) with
 *    si += record size; HatchPtrList has room for 10 hatches - more run on into nValve/pValve/
 *    ValveBase (not bounded by the original; real levels have fewer).
 *  - HatchState ^= FFh (-> 0) when at least one hatch was found; HatchStartDelay = 14h;
 *    TotalReleased/TotalHome/TotalIn = 0; ClearAttractorFlags; SplashSlots (24h bytes) zeroed;
 *    each ObjSlot's objType (+1Eh) and state (+1Ah) = 0; SkillCooldownFlags[0..2] = 1;
 *    fNuke = 0; RopeSlots..BigObjWorkBuffer-1 (21Ch bytes) zeroed.
 *  - ClipBounds: right = MAP+18h + 150h, bottom = MAP+1Ah + 0B8h, left = MAP+14h + 10h,
 *    top = MAP+16h + 10h (written in that order).
 *  - Classic tribe only (CurrentStyle 0): unless QSFlag = FFh (quick restart, already done),
 *    MaxBlockAlloc -= 7Fh and SpareBlockSeg = MAP+0Eh + MaxBlockAlloc*8 (a segment: the
 *    Blocker field map takes the last 7Fh 128-byte tile blocks); then ClearBlockerMap.
 */
export function InitProcess(w) {
  const at = w.at
  w.wr8(at.HatchState, 0xff)
  let si = at.ObjList
  let di = at.HatchPtrList
  w.wr16(at.pNextHatch, di)
  for (let guard = 0; si < w.rd16(at.pObjList); guard++) {
    if (guard > 0x10000) throw new Error('InitProcess: ObjList walk does not end (a record of size 0 - the original hangs)')
    if ((w.rd16(si + OBJ.type) & 0xff) === 2) {
      const bx = u16(si + OBJ.part0)
      w.wr16(di, bx)
      di = u16(di + 2)
      w.wr16(bx + PIECE.frame, 0)
    }
    si = u16(si + w.rd16(si + OBJ.size))
  }
  w.wr16(di, 0)
  if (di !== at.HatchPtrList) w.wr8(at.HatchState, w.rd8(at.HatchState) ^ 0xff)
  w.wr8(at.HatchStartDelay, 0x14)
  w.wr16(at.TotalReleased, 0)
  w.wr16(at.TotalHome, 0)
  w.wr16(at.TotalIn, 0)
  w.call('ClearAttractorFlags')
  for (let k = 0; k < 0x24; k++) w.wr8(at.SplashSlots + k, 0)
  for (let k = 0; k < 10; k++) {
    const slot = at.ObjSlots + k * 0x20
    w.wr16(slot + 0x1e, 0)
    w.wr16(slot + 0x1a, 0)
  }
  for (let k = 0; k < 3; k++) w.wr8(at.SkillCooldownFlags + k, 1)
  w.wr8(at.fNuke, 0)
  for (let k = 0; k < 0x21c; k++) w.wr8(at.RopeSlots + k, 0)
  const M = at.MAP
  const cb = at.ClipBounds
  w.wr16(cb, w.rd16(M + 0x18) + 0x150)
  w.wr16(cb + 4, w.rd16(M + 0x1a) + 0xb8)
  w.wr16(cb + 2, w.rd16(M + 0x14) + 0x10)
  w.wr16(cb + 6, w.rd16(M + 0x16) + 0x10)
  if (w.rd16(at.CurrentStyle) !== 0) return
  if (w.rd16(at.QSFlag) !== 0xff) {
    const dx = u16(w.rd16(at.MaxBlockAlloc) - 0x7f)
    w.wr16(at.MaxBlockAlloc, dx)
    w.wr16(at.SpareBlockSeg, w.rd16(M + 0x0e) + dx * 8)
  }
  w.call('ClearBlockerMap')
}

/**
 * InitALemming (0xED-0x20A), export: one tick of hatch opening / lemming release.
 *
 * Hatches closed (HatchState = 0): while HatchStartDelay runs down nothing else happens
 * (FXNumber = 0Ch at 0Fh). Then for every hatch in HatchPtrList: part flags |= 600h, timer
 * (part0+6) += 1 (FXNumber = 8 when it was 0); a timer reaching StyleHatchOpenFrames[style]
 * increments HatchState, stays at frames-1 and clears flag 200h; the first one to open
 * (HatchState = 1) plays StyleHatchTuneTable[style] unless QSFlag = FFh.
 *
 * Original bug kept (0x159-0x169): the PlayTune branch reuses BX for the tune-table index, so
 * the timer store that follows (`mov [bx+6],ax`) writes PlayTune's returned AX (the tune
 * number unless PlayTune changes AX) to shared [2*CurrentStyle + 6] - in the kernel stack
 * below 1000h - instead of the hatch's timer, which therefore keeps last tick's frames-1
 * (the same value it would have got). Harmless in practice.
 *
 * Hatches open (HatchState != 0): nothing while fNuke = FFh; CurrentLemDelay counts down and
 * reloads from LemmingDelay; at 0, unless TotalReleased = TotalLemmings, the record at
 * Lemmings + TotalReleased*42h becomes a lemming: the hatch from pNextHatch (round robin,
 * wrapping at the 0 terminator), position = hatch part0 (x, y) + StyleSpawnOffsetTable[style],
 * or (32h, 32h) when the level has no hatch (HatchState = FFh: pNextHatch then walks on past
 * the terminator through whatever follows - unused, harmless); dir = 1, state = 0,
 * TransitionLemmState(40h, falling), TotalReleased += 1. The other fields of the record are
 * NOT cleared (L2 zeroes the Lemmings array at level load).
 */
export function InitALemming(w) {
  const at = w.at
  const style = w.rd16(at.CurrentStyle)
  if (w.rd8(at.HatchState) === 0) {
    const al = w.rd8(at.HatchStartDelay)
    if (al !== 0) {
      if (al === 0x0f) w.wr16(at.FXNumber, 0x0c)
      w.wr8(at.HatchStartDelay, al - 1)
      return
    }
    const di = u16(LEVEL_TABLES.StyleHatchOpenFrames + style + style)
    for (let si = at.HatchPtrList; ; si = u16(si + 2)) {
      let bx = w.rd16(si)
      if (bx === 0) return
      w.wr16(bx + PIECE.flags, w.rd16(bx + PIECE.flags) | 0x600)
      let ax = w.rd16(bx + PIECE.frame)
      if (ax === 0) w.wr16(at.FXNumber, 8)
      ax = u16(ax + 1)
      if (ax === w.cs16(di)) {
        w.wr8(at.HatchState, w.rd8(at.HatchState) + 1)
        ax = u16(ax - 1)
        w.wr16(bx + PIECE.flags, w.rd16(bx + PIECE.flags) & 0xfdff)
        if (w.rd8(at.HatchState) === 1 && w.rd16(at.QSFlag) !== 0xff) {
          bx = u16(style + style)
          ax = w.cs16(u16(bx + LEVEL_TABLES.StyleHatchTuneTable))
          const out = w.call('PlayTune', { ax })
          if (out?.ax !== undefined) ax = out.ax
        }
      }
      w.wr16(bx + PIECE.frame, ax)
    }
  }
  if (w.rd8(at.fNuke) === 0xff) return
  const delay = u16(w.rd16(at.CurrentLemDelay) - 1)
  w.wr16(at.CurrentLemDelay, delay)
  if (delay !== 0) return
  w.wr16(at.CurrentLemDelay, w.rd16(at.LemmingDelay))
  const released = w.rd16(at.TotalReleased)
  if (w.rd16(at.TotalLemmings) === released) return
  const si = u16(at.Lemmings + released * LEMMING_SIZE)
  let di = w.rd16(at.pNextHatch)
  let bx = w.rd16(di)
  if (bx === 0) {
    di = at.HatchPtrList
    bx = w.rd16(di)
  }
  di = u16(di + 2)
  w.wr16(at.pNextHatch, di)
  if (w.rd8(at.HatchState) === 0xff) {
    w.wr16(si + L.x, 0x32)
    w.wr16(si + L.y, 0x32)
  } else {
    const d = u16(style * 4)
    w.wr16(si + L.x, w.rd16(bx + PIECE.x) + w.cs16(u16(d + LEVEL_TABLES.StyleSpawnOffsetTable)))
    w.wr16(si + L.y, w.rd16(bx + PIECE.y) + w.cs16(u16(d + LEVEL_TABLES.StyleSpawnOffsetTable + 2)))
  }
  w.wr16(si + L.dir, 1)
  w.wr16(si + L.state, 0)
  TransitionLemmState(w, si, 0x40)
  w.wr16(at.TotalReleased, w.rd16(at.TotalReleased) + 1)
}
