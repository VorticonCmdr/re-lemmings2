/**
 * L2.RKO's per-tick level-object code (asm/L2.asm): ScanBlockRecordsAndQueueFX 0x3E4E and the
 * ObjectTickHandlers (0x3E89) it dispatches, AnimateObject/AnimateObjectReverse 0x4128/0x4166,
 * CheckBackCollision 0x3B4C and its CheckBackCollisionTable handlers, DrawChainSegments 0x3E0D,
 * and the fill particles (ProcessFillParticles 0x33A9, StepFillParticle, the PointMoveTable
 * handlers, GetFillNeighbourMask). The per-frame counterparts of objects.js's InitLevelObjects.
 *
 * Records: ObjList entries (LevelObj, docs/asm/structs.l2.json: +0 partCount, +6 state, +12h
 * fxFrame, +14h fxSound, then 8-byte ObjectPiece {x, y, flags, frame} from +16h), CollIndex
 * entries {obj, collType} (shared 3CD1h .. pCollIndex), FillTable blocks (4 x 1E8h).
 *
 * VGA routines (AnimateBlockObject(Dn), AnimateSpriteObject(Dn), AddBOB, DrawABackBlock,
 * PutPixelInBack) are named calls on ctx.vga; ChainRelease and GetCollision go to the lemming
 * world (PROCESS / imports transcriptions).
 */
import { vcall } from './input.js'
import { NotTranscribed } from './sound.js'
import { ChainRelease } from '../lemmings/top/chains.js'
import { GetCollision } from '../lemmings/imports.js'

const u16 = (v) => v & 0xffff
const s16 = (v) => (v << 16) >> 16
const loopCount = (cx) => (cx & 0xffff) || 0x10000

export const OBJ = Object.freeze({
  CollIndex: 0x3cd1,
  pObjList: 0x3dd3,
  pCollIndex: 0x3dd5,
  ObjList: 0x2cd1,
  FillTable: 0x4cba,
  SelectedIcon: 0x4c27,
  INPUT: 0x0000,
})

const CODE = Object.freeze({
  ObjectTickHandlers: 0x3e89,
  ObjectAnimStateTable: 0x3fda,
  CheckBackCollisionTable: 0x3b97,
  PointMoveTables: 0x345e,
})

// ------------------------------------------------------------------------- AnimateObject

/**
 * AnimateObject 0x4128 (far, export; also PROCESS 0x89FD): every piece one frame forward - flags
 * bit 2000h -> VGA AnimateSpriteObject, else (not the 8000h sentinel) AnimateBlockObject (AX =
 * flags, DI = piece); sentinels count as done. Returns {zf: done == partCount, bx: done, ax}:
 * AX as the last VGA call left it - for an object whose pieces are all sentinels it is the
 * caller's AX (`ax` argument; not reproducible from JS callers that do not track it, see the
 * README's quirks).
 */
export function AnimateObject(ctx, di, ax = 0, reverse = false) {
  const { m } = ctx
  let bx = 0
  const n = m.s16(di)
  let p = u16(di + 0x16)
  for (let cx = loopCount(n); cx; cx--, p = u16(p + 8)) {
    const flags = m.s16(p + 4)
    let cf
    if (flags & 0x2000) {
      const r = vcall(ctx, reverse ? 'AnimateSpriteObjectDn' : 'AnimateSpriteObject', { ax: flags, di: p })
      ax = r.ax ?? ax; cf = r.cf
    } else if (flags === 0x8000) cf = 0
    else {
      const r = vcall(ctx, reverse ? 'AnimateBlockObjectDn' : 'AnimateBlockObject', { ax: flags, di: p })
      ax = r.ax ?? ax; cf = r.cf
    }
    if (!cf) bx = u16(bx + 1)
  }
  return { zf: bx === m.s16(di) ? 1 : 0, bx, ax, cf: bx < m.s16(di) ? 1 : 0 }
}

/** AnimateObjectReverse 0x4166: the backward twin (AnimateBlockObjectDn / AnimateSpriteObjectDn) */
export function AnimateObjectReverse(ctx, di, ax = 0) {
  return AnimateObject(ctx, di, ax, true)
}

// ------------------------------------------------------------------------- object ticks

/** ObjectTickHandlers slot 6, TickAnimateOnceWithFX 0x3EA7 */
function TickAnimateOnceWithFX(ctx, di, ax) {
  const { m } = ctx
  if (m.s16(di + 6) === 0) return ax
  const r = AnimateObject(ctx, di, ax)
  if (r.zf) { m.ws16(di + 6, 0); return r.ax }
  if (m.s16(di + 0x14) === 0x25 && m.s16(di + 0x12) === r.ax) m.ws16(m.at.FXNumber, 0x25)
  return r.ax
}

/** slot 0, TickDelayedSpriteAnim 0x3ECE: byte +6 active, byte +7 countdown, +8 piece */
function TickDelayedSpriteAnim(ctx, di, ax, si) {
  const { m } = ctx
  if (m.s8(di + 6) === 0) return ax
  if (m.s8(di + 7) === 0) {
    const p = m.s16(di + 8)
    const r = vcall(ctx, 'AnimateSpriteObject', { ax: m.s16(p + 4), di: p })
    if (!r.cf) m.ws8(di + 6, 0)
    return r.ax ?? ax
  }
  const c = (m.s8(di + 7) - 1) & 0xff
  m.ws8(di + 7, c)
  if (c === 0) return ax
  const p = m.s16(di + 8)
  const r = vcall(ctx, 'AddBOB', { ax: 0xc015, bx: c & 7, cx: u16(m.s16(p) + 1), dx: u16(m.s16(p + 2) + 0x0e), si })
  return r.ax ?? 0xc015
}

/** slot 3, TickDelayedSpriteAnim2 0x3F10: animates piece [di+8]+8, nothing drawn during the countdown */
function TickDelayedSpriteAnim2(ctx, di, ax) {
  const { m } = ctx
  if (m.s8(di + 6) === 0) return ax
  if (m.s8(di + 7) !== 0) { m.ws8(di + 7, (m.s8(di + 7) - 1) & 0xff); return ax }
  const p = u16(m.s16(di + 8) + 8)
  const r = vcall(ctx, 'AnimateSpriteObject', { ax: m.s16(p + 4), di: p })
  if (!r.cf) m.ws8(di + 6, 0)
  return r.ax ?? ax
}

/** slot 7, TickOscillatingObject 0x3F37: ObjectAnimStateTable[+6] (states 0/1 idle, 2..5) */
function TickOscillatingObject(ctx, di, ax) {
  const { m } = ctx
  const st = m.s16(di + 6)
  const target = m.cs16('L2', u16(CODE.ObjectAnimStateTable + 2 * st))
  const fwd = () => AnimateObject(ctx, di, ax)
  const back = () => AnimateObjectReverse(ctx, di, ax)
  let r
  switch (target) {
    case 0x3f41: return ax
    case 0x3f42: // state 2
      m.ws16(di + 0x10, 1)
      r = fwd()
      if (r.zf) { m.ws16(di + 6, 1); return r.ax }
      if (r.ax >= m.s16(di + 0x0a)) { m.ws16(di + 6, 3); m.ws16(di + 8, 0x14) }
      return r.ax
    case 0x3f61: // state 4
      m.ws16(di + 0x10, 1)
      r = fwd()
      if (r.zf) m.ws16(di + 6, 1)
      return r.ax
    case 0x3f76: // state 5
      m.ws16(di + 0x10, 0xffff)
      r = back()
      if (r.zf || r.ax < m.s16(di + 0x0a)) { m.ws16(di + 6, 2); return r.ax }
      if (r.ax <= m.s16(di + 0x0c)) { m.ws16(di + 6, 3); m.ws16(di + 8, 0x14) }
      return r.ax
    case 0x3f9f: { // state 3
      r = m.s16(di + 0x10) === 1 ? fwd() : back()
      const c = u16(m.s16(di + 8) - 1)
      m.ws16(di + 8, c)
      if (c === 0) { m.ws16(di + 6, 4); return r.ax }
      if (r.ax > m.s16(di + 0x0c) || r.ax < m.s16(di + 0x0a)) {
        m.ws16(di + 0x10, u16(-m.s16(di + 0x10)))
        ax = r.ax
        r = m.s16(di + 0x10) === 1 ? fwd() : back()
      }
      return r.ax
    }
    default: throw new NotTranscribed(`TickOscillatingObject state ${st}: jump to ${target.toString(16)}`)
  }
}

/** slot 9, TickAnimateUntilDoneIfFlag 0x3FE6 */
function TickAnimateUntilDoneIfFlag(ctx, di, ax) {
  const { m } = ctx
  if (m.s16(di + 6) === 0) return 0
  const r = AnimateObject(ctx, di, m.s16(di + 6))
  if (r.zf && (m.s16(di + 0x0c) & 2)) m.ws16(di + 6, 0)
  return r.ax
}

/** slots 0Bh/0Ch, TickAnimateOnce 0x4001 */
function TickAnimateOnce(ctx, di) {
  const { m } = ctx
  if (m.s16(di + 6) === 0) return 0
  const r = AnimateObject(ctx, di, m.s16(di + 6))
  if (r.zf) m.ws16(di + 6, 0)
  return r.ax
}

/** PMASK bit at (x, y) as TickFillEmitter tests it (0x406A-0x408B: no PMASK+4 offset) */
function pmaskBit(m, x, y) {
  const di = u16(u16(m.s16(m.at.PMASK) * y) + (x >>> 3))
  return m.r8(m.s16(m.at.PMASK + 6), di) & (0x80 >> (x & 7))
}

/** claim a free FillTable block for an emitter (0x40F7-0x4125); returns the block or 0 */
function claimFillBlock(m, di) {
  let bx = m.L(OBJ.FillTable)
  for (let cx = 4; cx; cx--, bx = u16(bx + 0x1e8)) {
    if (m.s16(bx) === 0) {
      m.ws16(di + 0x0c, bx)
      m.ws16(bx + 2, 0)
      m.ws16(bx, 1)
      m.ws16(bx + 4, 1)
      m.ws16(bx + 6, 0)
      return bx
    }
  }
  return 0
}

/**
 * slot 0Dh, TickFillEmitter 0x4015: while active, writes one or two points {x, y, dir} into its
 * FillTable block per tick, stopping at terrain (see the asm header). Returns AX (= x, or the
 * block word values on the early paths).
 */
function TickFillEmitter(ctx, di, ax) {
  const { m } = ctx
  if (m.s16(di + 6) === 0) {
    const bx = m.s16(di + 0x0c)
    m.ws16(bx + 4, 1)
    m.ws16(bx, 1)
    return ax
  }
  let bx = m.s16(di + 0x0c)
  let cx
  ax = m.s16(bx)
  let claim = false
  if (ax === 0) claim = true
  else if (ax === 0xffff) { m.ws16(bx, 0); claim = true }
  else {
    ax = m.s16(bx + 2)
    if (ax === 0x4e) claim = true
    else cx = m.s16(bx + 4)
  }
  if (claim) {
    bx = claimFillBlock(m, di)
    if (!bx) return m.s16(u16(m.L(OBJ.FillTable) + 3 * 0x1e8)) // AX = the last block's word 0
    ax = 0
    cx = 1
  }
  // loc_4040
  const blk = bx
  const pt = u16(blk + 8 + u16(ax * 6))
  if ((m.s16(pt) | m.s16(pt + 2)) !== 0) return u16(ax * 6)
  const x = u16(m.s16(di + 8) + m.s16(di + 0x16))
  const y = u16(m.s16(di + 0x0a) + m.s16(di + 0x18))
  if (pmaskBit(m, x, y)) return x
  m.ws16(pt, x); m.ws16(pt + 2, y); m.ws16(pt + 4, cx)
  const y1 = u16(y - 1)
  if (pmaskBit(m, x, y1)) return x
  m.ws16(pt + 6, x); m.ws16(pt + 8, y1); m.ws16(pt + 0x0a, cx)
  m.ws16(blk + 2, u16(m.s16(blk + 2) + 2))
  return x
}

const TICK_HANDLERS = new Map([
  [0x3e88, null], // ObjectTickNop
  [0x3ea7, TickAnimateOnceWithFX],
  [0x3ece, TickDelayedSpriteAnim],
  [0x3f10, TickDelayedSpriteAnim2],
  [0x3f37, TickOscillatingObject],
  [0x3fe6, TickAnimateUntilDoneIfFlag],
  [0x4001, TickAnimateOnce],
  [0x4015, TickFillEmitter],
])

/**
 * ScanBlockRecordsAndQueueFX 0x3E4E: for each CollIndex entry (at most 40h, up to pCollIndex):
 * the object's first piece frame [obj+1Ch] = fxFrame and fxSound != 0 -> FXNumber = fxSound;
 * then ObjectTickHandlers[collType] (unchecked table, 15 entries). `ax` is threaded through the
 * handlers as the original's AX (only observable on all-sentinel objects, see AnimateObject).
 */
export function ScanBlockRecordsAndQueueFX(ctx, ax = 0) {
  const { m } = ctx
  let si = m.L(OBJ.CollIndex)
  for (let cx = 0x40; cx; cx--, si = u16(si + 4)) {
    if (si === m.s16(m.L(OBJ.pCollIndex))) break
    const bx = m.s16(si + 2)
    const di = m.s16(si)
    if (m.s16(di + 0x1c) === m.s16(di + 0x12)) {
      const snd = m.s16(di + 0x14)
      if (snd) m.ws16(m.at.FXNumber, snd)
    }
    const target = m.cs16('L2', u16(CODE.ObjectTickHandlers + 2 * bx))
    if (!TICK_HANDLERS.has(target)) throw new NotTranscribed(`ObjectTickHandlers[${bx}] -> ${target.toString(16)}`)
    const h = TICK_HANDLERS.get(target)
    if (h) ax = u16(h(ctx, di, ax, si) ?? ax)
  }
  return ax
}

// ------------------------------------------------------------------------- CheckBackCollision

/** slider handlers Dec1/Inc1/Dec2/Inc2 (0x3BCD/0x3BF6/0x3C1F/0x3C4B) */
function sliderStep(ctx, si, dir, linked) {
  const { m } = ctx
  const bx = m.s16(si + 8)
  if (dir < 0 ? m.s16(si + 0x0a) === m.s16(bx) : m.s16(bx) === m.s16(si + 0x0c)) return
  m.ws16(bx, u16(m.s16(bx) + dir))
  if (linked) m.ws16(u16(bx + 8), u16(m.s16(u16(bx + 8)) + dir))
  let p = u16(si + 0x1e)
  for (let cx = loopCount(u16(m.s16(si) - (linked ? 4 : 3))); cx; cx--, p = u16(p + 8)) {
    m.ws16(p + 6, (m.s16(p + 6) + dir) & 7)
    m.ws16(p + 4, m.s16(p + 4) | 0x400)
  }
}

const BACK_HANDLERS = new Map([
  [0x3bcc, null], // NoOp
  [0x3bcd, (c, si) => sliderStep(c, si, -1, false)],
  [0x3bf6, (c, si) => sliderStep(c, si, 1, false)],
  [0x3c1f, (c, si) => sliderStep(c, si, -1, true)],
  [0x3c4b, (c, si) => sliderStep(c, si, 1, true)],
  [0x3bb5, (c, si) => { // ChainRelease
    const { m } = c
    if (!(m.s16(m.L(OBJ.INPUT + 4)) & 1)) return
    m.ws16(m.at.FXNumber, 0x2f)
    ChainRelease(c.w, m.s16(si + 6))
  }],
])

/**
 * CheckBackCollision 0x3B4C (far, export; called by PROCESS CheckCursor): with a skill slot
 * selected and the left button held, GetCollision at the world cursor CURSOR+4/+6; a clickable
 * cell (word1 & 1800h = 1800h, word0 & 30h = 0) selects CollIndex entry (word0 >> 4) & 0FCh and
 * runs CheckBackCollisionTable[collType] on its object (unchecked, 15 entries).
 */
export function CheckBackCollision(ctx) {
  const { m } = ctx
  if (m.s16(m.L(OBJ.SelectedIcon)) >= 8) return
  if (!(m.s16(m.L(OBJ.INPUT + 6)) & 1)) return
  const r = GetCollision(ctx.w, { cx: m.s16(m.at.CURSOR + 4), dx: m.s16(m.at.CURSOR + 6) })
  if ((r.ax & 0x1800) !== 0x1800) return
  if (r.bx & 0x30) return
  const e = u16(((r.bx >> 4) & 0xfc) + m.L(OBJ.CollIndex))
  const bx = m.s16(e + 2)
  const si = m.s16(e)
  const target = m.cs16('L2', u16(CODE.CheckBackCollisionTable + 2 * bx))
  if (!BACK_HANDLERS.has(target)) throw new NotTranscribed(`CheckBackCollisionTable[${bx}] -> ${target.toString(16)}`)
  BACK_HANDLERS.get(target)?.(ctx, si)
}

// ------------------------------------------------------------------------- DrawChainSegments

/**
 * DrawChainSegments 0x3E0D: every piece of every ObjList object: flags bit 2000h -> VGA AddBOB
 * (AX = flags, BX = frame, CX/DX = x/y), AX/BX written back as flags/frame; else (not the
 * 8000h sentinel) VGA DrawABackBlock (SI = piece).
 */
export function DrawChainSegments(ctx) {
  const { m } = ctx
  let si = m.L(OBJ.ObjList)
  while (si !== m.s16(m.L(OBJ.pObjList))) {
    const n = m.s16(si)
    si = u16(si + 0x16)
    for (let cx = loopCount(n); cx; cx--, si = u16(si + 8)) {
      const ax = m.s16(si + 4)
      if (ax & 0x2000) {
        const r = vcall(ctx, 'AddBOB', { ax, bx: m.s16(si + 6), cx: m.s16(si), dx: m.s16(si + 2), si })
        m.ws16(si + 4, r.ax ?? ax)
        m.ws16(si + 6, r.bx ?? m.s16(si + 6))
      } else if (ax !== 0x8000) vcall(ctx, 'DrawABackBlock', { si })
    }
  }
}

// ------------------------------------------------------------------------- fill particles

/** GetFillNeighbourMask 0x3613: 1 right, 2 below-right, 4 below, 8 below-left, 10h left */
export function GetFillNeighbourMask(m, es, cx, dx) {
  const stride = m.s16(m.at.PMASK)
  let di = u16(u16(stride * dx) + (cx >>> 3))
  let ah = 0x80 >> (cx & 7)
  let al = m.r8(es, di)
  let bl = 0
  di = u16(di + stride)
  al = m.r8(es, di)
  if (al & ah) bl |= 4
  let c = ah & 1; ah = (ah >> 1) | (c << 7)
  if (c) { di = u16(di + 1); al = m.r8(es, di) }
  if (al & ah) bl |= 2
  di = u16(di - stride)
  al = m.r8(es, di)
  if (al & ah) bl |= 1
  c = ah >> 7; ah = ((ah << 1) & 0xff) | c
  if (c) { di = u16(di - 1); al = m.r8(es, di) }
  c = ah >> 7; ah = ((ah << 1) & 0xff) | c
  if (c) { di = u16(di - 1); al = m.r8(es, di) }
  if (al & ah) bl |= 0x10
  di = u16(di + stride)
  al = m.r8(es, di)
  if (al & ah) bl |= 8
  return bl
}

/** StepFillParticle 0x33FC: one step of the point at SI; returns CF (1 = no second step) */
function StepFillParticle(ctx, es, si, frame) {
  const { m } = ctx
  const MAP = m.at.MAP
  const cx = m.s16(si)
  const dx = m.s16(si + 2)
  const out = () => { m.ws16(si, 0); m.ws16(si + 2, 0); return 1 }
  if (s16(cx) > s16(u16(m.s16(MAP + 0x18) + 0x150))) return out()
  if (s16(dx) > s16(u16(m.s16(MAP + 0x1a) + 0xb0))) return out()
  if (s16(cx) < s16(u16(m.s16(MAP + 0x14) + 0x10))) return out()
  if (s16(dx) < s16(u16(m.s16(MAP + 0x16) + 0x10))) return out()
  if ((cx | dx) === 0) return 1
  if (m.s16(si + 4) === 0) return 0
  let bx = GetFillNeighbourMask(m, es, cx, dx) * 2
  if (m.s16(si + 4) !== 0xffff) bx += 0x40
  const target = m.cs16('L2', u16(bx + frame.table))
  switch (target) {
    case 0x35e4: m.ws16(si + 2, u16(dx + 1)); frame.moved = u16(frame.moved + 1); return 0 // Fall
    case 0x35ec: m.ws16(si + 4, u16(-m.s16(si + 4))) // ReverseAndMoveLeft, falls through
    // eslint-disable-next-line no-fallthrough
    case 0x35ef: frame.moved = u16(frame.moved + 1); m.ws16(si, u16(cx - 1)); return 0 // MoveLeft
    case 0x35f6: m.ws16(si + 4, u16(-m.s16(si + 4))) // ReverseAndMoveRight
    // eslint-disable-next-line no-fallthrough
    case 0x35f9: m.ws16(si, u16(cx + 1)); frame.moved = u16(frame.moved + 1); return 0 // MoveRight
    case 0x3600: // Settle: the particle becomes terrain
      vcall(ctx, 'PutPixelInBack', { cx, dx, ax: 3 })
      m.ws16(si + 4, 0)
      return 1
    default: throw new NotTranscribed(`PointMoveTable handler ${target.toString(16)}`)
  }
}

/**
 * ProcessFillParticles 0x33A9: per FillTable block with words +0 and +2 nonzero, 80 points get
 * one StepFillParticle, a second one unless the first returned CF; no point moved -> block +0 = 4.
 * The move table is PointMoveTables[block +6] (unchecked).
 */
export function ProcessFillParticles(ctx) {
  const { m } = ctx
  const es = m.s16(m.at.PMASK + 6)
  let di = m.L(OBJ.FillTable)
  for (let n = 4; n; n--, di = u16(di + 0x1e8)) {
    if (m.s16(di) === 0 || m.s16(di + 2) === 0) continue
    const frame = { table: m.cs16('L2', u16(CODE.PointMoveTables + u16(m.s16(di + 6) * 2))), moved: 0 }
    let si = u16(di + 8)
    for (let cx = 0x50; cx; cx--, si = u16(si + 6)) {
      if (!StepFillParticle(ctx, es, si, frame)) StepFillParticle(ctx, es, si, frame)
    }
    if (frame.moved === 0) m.ws16(di, 4)
  }
}
