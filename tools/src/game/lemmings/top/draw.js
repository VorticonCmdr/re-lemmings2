/**
 * Family "top" - the render side: DrawLemmSprites 0xA53 (export) with the Bomber fuse,
 * DrawObjSlots 0xB2F4 and its ObjSlotTypeCallTable_B31F handlers (DrawArrow 0xB32C,
 * DrawThrownObject 0xB390, DrawSpear 0xB3FD, DrawShell 0xB3A3, ObjSlotDrawNone 0xB32B,
 * DrawRopeHead 0xB34B), DrawSplashes 0xB462.
 *
 * AddBOB, DrawPointList and DrawExpPoints are VGA.RKO imports, called by name with the
 * registers the original loads ({ax, bx, cx, dx}; DrawPointList also SI, DrawExpPoints CX, DX,
 * SI - both with DS = PROCESS's code segment, so SI is a PROCESS code offset: passed as
 * `ds: CODE` (vga/segs.js, the symbolic PROCESS code segment; a caller that needs the segment
 * value, like l2/mainloop.js, maps it). DrawExpPoints also gets AX = that segment value, `mov
 * ax,cs; mov ds,ax`; VGA's DrawExpPoints overwrites AX before use, so it is not passed).
 */
import { L, LEMMING_SIZE } from '../record.js'
import { u16 } from '../world.js'
import { TransitionLemmState } from '../transition.js'
import { RemoveLemming } from '../primitives.js'
import { OutOfTable } from '../hubs/triggers.js'
import { CODE } from '../../vga/segs.js'

/** PROCESS code tables / data passed to the VGA routines. */
export const DRAW_TABLES = Object.freeze({
  PointListState32: 0xd4d, // DrawPointList list for the POLE VAULTER's pole
  PointListState30: 0x1504, // DrawPointList list for the SKIER trail
  ExplosionParticleFrames: 0x15c4, // DrawExpPoints frames, 0A0h bytes each
  ObjSlotDirFrameTable: 0xb3bd, // shell frame per direction 0..31
})

/** ProcObjSlot / ProcSplash fields. */
const SLOT = { x: 0x00, y: 0x02, dir: 0x18, state: 0x1a, objType: 0x1e }
const SPLASH = { active: 0, frame: 1, x: 2, y: 4 }

const addBob = (w, ax, bx, cx, dx) => w.call('AddBOB', { ax: u16(ax), bx: u16(bx), cx: u16(cx), dx: u16(dx) })

/**
 * DrawLemmSprites (0xA53-0xC92), export. ProcessBusy = FFh while the TotalReleased records
 * are walked; free ones (x = -1) skipped. Per lemming:
 *  - Bomber fuse (flags 800h): unless PANEL+4 = 8 (pause) the fuse (+20h) is decremented
 *    (three times with PANEL+4 = 0Bh, fast forward, each tested for 0). At 0: non-Classic
 *    tribes detonate (a SUPER LEMMING, state 25h, first clears +1Ah of its flight record
 *    [+22h]; LemmState07BomberDetonateTail (terrain, by name), RemoveLemming); Classic turns
 *    the lemming into an EXPLODER (TransitionLemmState(18h), FXNumber = 21h, flag 800h
 *    cleared - both even if the transition was refused). Otherwise the countdown digit
 *    AddBOB(0C00Fh, fuse >> 4) goes at (x + hotX, y + hotY - 7), 6 px further left for states
 *    0 and 40h. A fuse of 0 on entry decrements to FFFFh (digit 0FFFh). A detonated lemming
 *    (x = -1 now) still goes through the state part below.
 *  - by state: 4 BALLOONER AddBOB(+28h, +2Ah, +2Ch, +2Eh); 0Fh CLUB BASHER AddBOB(+22h, +24h,
 *    +26h, +28h); 20h POLE VAULTER DrawPointList(PointListState32, AX = (dir & 8000h | 4000h)
 *    high byte + byte +2Ah, BX = +28h, CX = +24h, DX = +26h), then byte +2Bh = AL, bit 7 set
 *    when DrawPointList returned CF; 18h EXPLODER: frame 10h AddBOB(0C00Ah, 0, x-0Dh, y-0Eh),
 *    frames > 10h DrawExpPoints(SI = ExplosionParticleFrames + (frame-11h)*0A0h, x, y); 17h LASER BLASTER: +2Eh beam segments AddBOB(0C010h, +28h, +2Ah, +2Ch - 8k)
 *    (a count of 0 skips, a "negative" one loops 65536-ish times - the game keeps it small);
 *    24h FLAME THROWER AddBOB(0C011h, (+22h & 3) + 4 facing left, x (-20h facing left),
 *    y-0Ch); 1Eh SKIER and 87h DrawPointList(PointListState30, AX = dir & 8000h, BX = +38h,
 *    CX = x - 7 (x + 7 facing left), DX = y - 8); 28h AddBOB(0C013h, +2Ah, +2Ch, +2Eh);
 *    2Bh JET PACK AddBOB(0C016h, +2Ah, x-7, y-2).
 * Then DrawObjSlots; ProcessBusy = 0.
 */
export function DrawLemmSprites(w) {
  const at = w.at
  w.wr8(at.ProcessBusy, 0xff)
  let si = at.Lemmings
  let cx = w.rd16(at.TotalReleased)
  if (cx !== 0) {
    do {
      if (w.rd16(si + L.x) !== 0xffff) drawOne(w, si)
      si = u16(si + LEMMING_SIZE)
      cx = u16(cx - 1)
    } while (cx !== 0)
  }
  DrawObjSlots(w)
  w.wr8(at.ProcessBusy, 0)
}

/** One lemming of DrawLemmSprites (0xA6F-0xC7F). */
function drawOne(w, si) {
  const at = w.at
  const r16 = (f) => w.rd16(si + f)
  if (r16(L.flags) & 0x800) {
    const panel = w.rd16(at.PANEL + 4)
    let boom = false
    if (panel !== 8) {
      const dec = () => { const v = u16(r16(L.fuse) - 1); w.wr16(si + L.fuse, v); return v === 0 }
      if (panel === 0x0b) boom = dec() || dec() || dec()
      else boom = dec()
    }
    if (boom) {
      if (w.rd16(at.CurrentStyle) !== 0) {
        if (r16(L.state) === 0x25) w.wr16(r16(L.vx) + 0x1a, 0)
        w.call('LemmState07BomberDetonateTail', { si })
        RemoveLemming(w, si)
      } else {
        TransitionLemmState(w, si, 0x18)
        w.wr16(at.FXNumber, 0x21)
        w.wr16(si + L.flags, r16(L.flags) & 0xf7ff)
      }
    } else {
      let x = u16(r16(L.x) + r16(L.hotX))
      const y = u16(r16(L.y) + r16(L.hotY) - 7)
      const st = r16(L.state)
      if (st === 0x40 || st === 0) x = u16(x - 6)
      addBob(w, 0xc00f, r16(L.fuse) >>> 4, x, y)
    }
  }
  const state = r16(L.state)
  switch (state) {
    case 0x04:
      addBob(w, r16(L.scratch28), r16(L.scratch2A), r16(L.scratch2C), r16(L.scratch2E))
      return
    case 0x0f:
      addBob(w, r16(L.vx), r16(L.vy), r16(L.xDecay), r16(L.scratch28))
      return
    case 0x20: {
      const ax = ((((r16(L.dir) >> 8) & 0x80) | 0x40) << 8) | w.rd8(si + L.scratch2A)
      const out = w.call('DrawPointList', { ax, bx: r16(L.scratch28), cx: r16(L.vy), dx: r16(L.xDecay), si: DRAW_TABLES.PointListState32, ds: CODE }) ?? {}
      let al = out.ax !== undefined ? out.ax & 0xff : out.al !== undefined ? out.al & 0xff : ax & 0xff
      if (out.cf) al |= 0x80
      w.wr8(si + L.scratch2A + 1, al)
      return
    }
    case 0x18: {
      const frame = w.rd8(si + L.frame)
      if (frame < 0x10) return
      if (frame === 0x10) {
        addBob(w, 0xc00a, 0, r16(L.x) - 0x0d, r16(L.y) - 0x0e)
        return
      }
      const ax = u16((frame - 0x11) * 0xa0)
      w.call('DrawExpPoints', { cx: r16(L.x), dx: r16(L.y), si: u16(ax + DRAW_TABLES.ExplosionParticleFrames), ds: CODE })
      return
    }
    case 0x17: {
      const cxv = r16(L.scratch2A)
      let dx = r16(L.scratch2C)
      let bp = r16(L.scratch2E)
      if (bp === 0) return
      do {
        addBob(w, 0xc010, r16(L.scratch28), cxv, dx)
        dx = u16(dx - 8)
        bp = u16(bp - 1)
      } while (bp !== 0)
      return
    }
    case 0x24: {
      let x = r16(L.x)
      let bx = r16(L.vx) & 3
      if (r16(L.dir) !== 1) { x = u16(x - 0x20); bx += 4 }
      addBob(w, 0xc011, bx, x, r16(L.y) - 0x0c)
      return
    }
    case 0x87:
    case 0x1e: {
      const dir = r16(L.dir)
      const d = dir & 0x8000 ? u16(-7) : 7
      w.call('DrawPointList', { ax: dir & 0x8000, bx: r16(L.scratch38), cx: u16(r16(L.x) - d), dx: u16(r16(L.y) - 8), si: DRAW_TABLES.PointListState30, ds: CODE })
      return
    }
    case 0x28:
      addBob(w, 0xc013, r16(L.scratch2A), r16(L.scratch2C), r16(L.scratch2E))
      return
    case 0x2b:
      addBob(w, 0xc016, r16(L.scratch2A), r16(L.x) - 7, r16(L.y) - 2)
  }
}

/** ObjSlotDrawNone (0xB32B): type 5 (super lemming, drawn as a lemming). */
export function ObjSlotDrawNone() {}

/** DrawArrow (0xB32C-0xB34A): AddBOB(0C002h, dir, x-7, y-7) unless state 1 (only claimed). */
export function DrawArrow(w, di) {
  if (w.rd16(di + SLOT.state) === 1) return
  addBob(w, 0xc002, w.rd16(di + SLOT.dir), w.rd16(di + SLOT.x) - 7, w.rd16(di + SLOT.y) - 7)
}

/** DrawRopeHead (0xB34B-0xB369): AddBOB(0C00Bh, dir, x-7, y-7) unless state 1. */
export function DrawRopeHead(w, di) {
  if (w.rd16(di + SLOT.state) === 1) return
  addBob(w, 0xc00b, w.rd16(di + SLOT.dir), w.rd16(di + SLOT.x) - 7, w.rd16(di + SLOT.y) - 7)
}

/** DrawThrownObject (0xB390-0xB3A2): AddBOB(0C007h, dir, x, y), any state. */
export function DrawThrownObject(w, di) {
  addBob(w, 0xc007, w.rd16(di + SLOT.dir), w.rd16(di + SLOT.x), w.rd16(di + SLOT.y))
}

/**
 * DrawShell (0xB3A3-0xB3BC): AddBOB(0C008h, ObjSlotDirFrameTable[dir], x-1, y-1), any state;
 * the direction (0..31 from VectorToDirection32) is not bounded by the original.
 */
export function DrawShell(w, di) {
  const bx = w.cs16(u16(w.rd16(di + SLOT.dir) * 2 + DRAW_TABLES.ObjSlotDirFrameTable))
  addBob(w, 0xc008, bx, w.rd16(di + SLOT.x) - 1, w.rd16(di + SLOT.y) - 1)
}

/** DrawSpear (0xB3FD-0xB418): AddBOB(0C006h, dir & 0Fh, x-7, y-7), any state. */
export function DrawSpear(w, di) {
  addBob(w, 0xc006, w.rd16(di + SLOT.dir) & 0x0f, w.rd16(di + SLOT.x) - 7, w.rd16(di + SLOT.y) - 7)
}

/** ObjSlotTypeCallTable_B31F (0xB31F): objType 1..6. */
const SLOT_DRAW = [DrawArrow, DrawThrownObject, DrawSpear, DrawShell, ObjSlotDrawNone, DrawRopeHead]

/**
 * DrawObjSlots (0xB2F4-0xB31E): for each of the 10 ObjSlots with state != 0 and objType != 0,
 * ObjSlotTypeCallTable_B31F[objType-1](DI = slot); then DrawSplashes and DrawRopes (hubs, by
 * name). The table is unchecked: objType > 6 calls into code after it (the game only makes
 * types 1..6) - thrown here.
 */
export function DrawObjSlots(w) {
  let di = w.at.ObjSlots
  for (let n = 0; n < 10; n++) {
    const type = w.rd16(di + SLOT.objType)
    if (w.rd16(di + SLOT.state) !== 0 && type !== 0) {
      const fn = SLOT_DRAW[type - 1]
      if (!fn) throw new OutOfTable(`ObjSlotTypeCallTable_B31F[${type - 1}] at 0xB31F: objType ${type} past the table`)
      fn(w, di)
    }
    di = u16(di + 0x20)
  }
  DrawSplashes(w)
  w.call('DrawRopes')
}

/**
 * DrawSplashes (0xB462-0xB49C): each active SplashSlot: AddBOB(0C00Eh, frame, x, y); unless
 * PANEL+4 = 8 (pause) the frame advances and the splash ends after frame 8 (unsigned).
 */
export function DrawSplashes(w) {
  let si = w.at.SplashSlots
  for (let n = 0; n < 6; n++) {
    if (w.rd8(si + SPLASH.active) !== 0) {
      addBob(w, 0xc00e, w.rd8(si + SPLASH.frame), w.rd16(si + SPLASH.x), w.rd16(si + SPLASH.y))
      if (w.rd16(w.at.PANEL + 4) !== 8) {
        const f = (w.rd8(si + SPLASH.frame) + 1) & 0xff
        w.wr8(si + SPLASH.frame, f)
        if (f > 8) w.wr8(si + SPLASH.active, 0)
      }
    }
    si = u16(si + 6)
  }
}
