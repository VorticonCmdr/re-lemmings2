/**
 * Family "top" - chains (swinging ropes/vines): ResetChains 0x90F6, ChainInit 0x914D,
 * ProcessChains 0x91F1 (+ ApplyFanToChains 0x9356, FanForceAtPoint 0x9B81, VectorLength32
 * 0x9C12, AsinOfRatio16 0x9E6B), ChainRelease 0x948B. The lemming side of chains
 * (FindChainSegmentAtLemming, PlaceLemmingOnChainSegment, state 79) is family misc.
 *
 * Chain record (ProcChain, 146h bytes, 5 at the imported ChainBase) and segment (ProcChainSeg,
 * 1Eh bytes, 9 at +38h; +1Ah..+37h of the record is a pseudo-segment for the anchor) as in
 * docs/asm/structs.process2.json.
 */
import { L, LEMMING_SIZE } from '../record.js'
import { u16, s16 } from '../world.js'
import { TransitionLemmState } from '../transition.js'

/** PROCESS code tables. */
export const CHAIN_TABLES = Object.freeze({
  ChainSineTable: 0x8bd8, // 256 signed bytes, swing angle delta by phase
  ChainTypeSpeedTable: 0x8cd8, // signed byte per segment count (0..9)
  ChainAngleVectors: 0x8ce2, // 128 (dx, dy) word pairs, 1/128 px, indexed by angle*4
  ChainBaseOffsets: 0x90e2, // word per chain slot 0..4
  ChainTypeLengthTable: 0x90ec, // signed byte per segment count: hit-box half width
  AsinTable: 0x9880, // asin(i/256) in degrees, bytes
})

/** ProcChain / ProcChainSeg fields. */
export const C = Object.freeze({
  anchorX: 0x00, anchorY: 0x02, boxRight: 0x04, boxBottom: 0x06, boxLeft: 0x08, boxTop: 0x0a,
  phase: 0x0e, speed: 0x10, segCount: 0x12, targetAmp: 0x14, ampTimer: 0x16, owner: 0x18,
  accX: 0x1a, accY: 0x1c, rootFx: 0x28, rootFy: 0x2a, rootAngle: 0x2c, waveShift: 0x32, curAmp: 0x34,
  segs: 0x38,
})
export const SEG = Object.freeze({ x: 0x00, y: 0x02, angleHist: 0x04, fx: 0x0e, fy: 0x10, angle: 0x12, vx: 0x14, vy: 0x16, waveShift: 0x18, waveAmp: 0x1a, lemming: 0x1c })
export const CHAIN_SIZE = 0x146
export const SEG_SIZE = 0x1e

const cbw = (b) => (b & 0x80 ? b | 0xff00 : b)
const sar = (v, n) => u16(s16(v) >> n)
const abs16 = (v) => (v & 0x8000 ? u16(-v) : v)

/**
 * ResetChains (0x90F6-0x914C), export, AX = 0: ChainCount = 0 and the 5 records (65Eh bytes)
 * zeroed; else for each of the 5 records targetAmp = 4, ampTimer = 8, phase = 140h,
 * speed = ChainTypeSpeedTable[segCount] (an unchecked index: segCount is whatever the record
 * holds). Preserves every register. The odd-count `stosb` tail (0x9114-0x911C) is dead: the
 * byte count 65Eh is even, so `rcr cx,1` leaves CF clear and the jae is always taken.
 */
export function ResetChains(w, ax) {
  let di = w.at.ChainBase
  if (u16(ax) === 0) {
    w.wr16(w.at.ChainCount, 0)
    for (let k = 0; k < 0x65e; k++) w.wr8(di + k, 0)
    return
  }
  for (let n = 0; n < 5; n++) {
    w.wr16(di + C.targetAmp, 4)
    w.wr16(di + C.ampTimer, 8)
    w.wr16(di + C.phase, 0x140)
    w.wr16(di + C.speed, cbw(w.cs8(u16(w.rd16(di + C.segCount) + CHAIN_TABLES.ChainTypeSpeedTable))))
    di = u16(di + CHAIN_SIZE)
  }
}

/**
 * ChainInit (0x914D-0x91CA), export. In: AX = type (segment count; negative -> 4, >= 0Ah -> 9),
 * BX = slot 0..4, DI = chain array base, CX,DX = anchor x,y, SI -> owner (0 = fail). Out: CF
 * (1 = refused) and DI = record (base + ChainBaseOffsets[slot]), AX = 0, BX = type, CX = box
 * left, DX = box bottom on success; registers unchanged on a refusal.
 * Refused when ChainCount >= 5 (signed); ChainCount is incremented BEFORE the SI = 0 check, so
 * an SI = 0 call still uses up a count (0x9154 vs 0x9158).
 * Caller note (L2.RKO ObjInitChain 0x3CF9): it passes DI = its running record pointer and
 * stores the returned DI back, while ChainInit adds ChainBaseOffsets[slot] to DI - so the
 * k-th chain of a level lands at the SUM of offsets 0..k (0, 146h, 3D2h, 7A4h, 0C3Ch) rather
 * than at slot k: a third chain sits where ProcessChains expects slot 3 (slot 2 stays
 * unused, so a level with exactly 3 chains never swings its third), a fourth lies past the
 * 5 records.
 */
export function ChainInit(w, { ax = 0, bx = 0, cx = 0, dx = 0, si = 0, di = 0 }) {
  const at = w.at
  if (s16(w.rd16(at.ChainCount)) >= 5) return { cf: 1, ax, bx, cx, dx, di }
  w.wr16(at.ChainCount, w.rd16(at.ChainCount) + 1)
  if (si === 0) return { cf: 1, ax, bx, cx, dx, di }
  di = u16(di + w.cs16(u16(bx + bx + CHAIN_TABLES.ChainBaseOffsets)))
  if (ax & 0x8000) ax = 4
  if (ax >= 0x0a) ax = 9
  w.wr16(di + C.segCount, ax)
  w.wr16(di + C.owner, si)
  bx = ax
  w.wr16(di + C.speed, cbw(w.cs8(u16(bx + CHAIN_TABLES.ChainTypeSpeedTable))))
  w.wr16(di + C.targetAmp, 4)
  w.wr16(di + C.anchorX, cx)
  w.wr16(di + C.anchorY, dx)
  const len = cbw(w.cs8(u16(bx + CHAIN_TABLES.ChainTypeLengthTable)))
  dx = u16(dx + 0x0c)
  w.wr16(di + C.boxTop, dx)
  cx = u16(cx + len)
  w.wr16(di + C.boxRight, cx)
  dx = u16(dx + len)
  w.wr16(di + C.boxBottom, dx)
  cx = u16(cx - len - len)
  w.wr16(di + C.boxLeft, cx)
  w.wr16(di + C.ampTimer, 8)
  w.wr16(di + C.phase, 0x140)
  w.wr16(di + C.curAmp, 4)
  w.wr16(di + C.waveShift, 0)
  w.wr16(di + C.rootFx, 0)
  w.wr16(di + C.rootFy, 0)
  w.wr16(di + C.rootAngle, 0)
  return { cf: 0, ax: 0, bx, cx, dx, di }
}

/**
 * VectorLength32 (0x9C12-0x9C35). In: AX = dx, BX = dy (signed; |8000h| stays 8000h). Out:
 * DX:AX = dx^2 + dy^2 (32-bit), CX = floor(sqrt) (ISqrt32, family projectile, by name), BX = 0,
 * BP/DI from ISqrt32.
 */
export function VectorLength32(w, ax, bx) {
  const a = abs16(ax)
  const b = abs16(bx)
  const sum = (a * a + b * b) >>> 0
  const r = w.call('ISqrt32', { ax: sum & 0xffff, dx: sum >>> 16 })
  return { ax: sum & 0xffff, dx: sum >>> 16, cx: r.cx, bx: r.bx, bp: r.bp, di: r.di }
}

/**
 * AsinOfRatio16 (0x9E6B-0x9E88). In: AX = numerator, CX = denominator. DX:AX = AX << 8; CF = 1
 * (AX = AX << 8 low word, DX = AH) when CX = 0 or CX <= AH (signed compare); else AX =
 * cbw(AsinTable[quotient]), BX = quotient, DX = remainder, CF = 0. The signed test keeps the
 * division from overflowing (CX > AH as signed implies CX > AH unsigned).
 */
export function AsinOfRatio16(w, ax, cx) {
  const dx = (ax >> 8) & 0xff
  const lo = (ax & 0xff) << 8
  if (cx === 0 || s16(cx) <= dx) return { cf: 1, ax: lo, dx, cx }
  const n = dx * 0x10000 + lo
  const bx = Math.floor(n / cx)
  return { cf: 0, ax: cbw(w.cs8(u16(bx + CHAIN_TABLES.AsinTable))), bx, dx: n % cx, cx }
}

/**
 * FanForceAtPoint (0x9B81-0x9BC7, far). In: AX,BX = point x,y. Out: AX = horizontal (cosine)
 * and CX = vertical (sine) force (ScaleBySinCos, family flyers, by name), both 0 when the
 * point is too far / at the cursor / FanPower is 0.
 * d = point - world cursor (CURSOR+4/+6); VectorLength32(d): CX = |d|, DX:AX = |d|^2;
 * angle = AsinOfRatio16(|dy|, |d|+1) (CF -> 0); force = dword FanPower / low word of
 * (|d|^2 + 1) - the high word of the divisor is dropped (0x9B96). Overflow guard only when
 * FanPower's low word is 0: then high word 0 -> no force, divisor > high word (signed) -> div,
 * else no force. With FanPower's low word non-zero the DIV runs unguarded: it faults (#DE, a
 * crash in the original) when FanPower's high word >= the divisor. Thrown here. The game
 * keeps FanPower's high word 0, and the divisor is never 0 (|d|^2 + 1 = 0 mod 65536 would
 * need a sum of two squares = 3 mod 4), so the game never faults.
 */
export function FanForceAtPoint(w, ax, bx) {
  const dxv = u16(ax - w.rd16(w.at.CURSOR + 4))
  const dyv = u16(bx - w.rd16(w.at.CURSOR + 6))
  const v = VectorLength32(w, dxv, dyv)
  const cx = u16(v.cx + 1)
  const di = u16(v.ax + 1)
  const asin = AsinOfRatio16(w, abs16(dyv), cx)
  if (asin.cf) return { ax: 0, cx: 0 }
  const angle = asin.ax
  const lo = w.rd16(w.at.FanPower)
  const hi = w.rd16(w.at.FanPower + 2)
  if (lo === 0 && (hi === 0 || !(s16(di) > s16(hi)))) return { ax: 0, cx: 0 }
  if (di === 0 || hi >= di) throw new Error(`FanForceAtPoint: DIV overflow (#DE) - FanPower ${hi.toString(16)}:${lo.toString(16)} / ${di.toString(16)}`)
  const bp = Math.floor((hi * 0x10000 + lo) / di)
  const r = w.call('ScaleBySinCos', { ax: angle, bp })
  return { ax: r.ax, cx: r.cx }
}

/**
 * ApplyFanToChains (0x9356-0x93A3), called by ProcessChains. For each of ChainCount records
 * (owner or not): targetAmp = min(FanForceAtPoint(anchor x, anchor y - 26h).AX >> 3, 43h) + 4;
 * the owner's part 1 (owner - 18h; owner = part 4 of the chain object): frame (+6) =
 * curAmp >> 3, flags (+4) |= 400h. A record without owner writes at FFEEh/FFECh (the original
 * does the same; L2's chain records within ChainCount always have one unless the
 * ObjInitChain/ChainInit offset accumulation, see ChainInit, leaves a gap).
 */
export function ApplyFanToChains(w) {
  let di = w.at.ChainBase
  for (let n = w.rd16(w.at.ChainCount); n !== 0; n = u16(n - 1)) {
    let ax = FanForceAtPoint(w, w.rd16(di + C.anchorX), u16(w.rd16(di + C.anchorY) - 0x26)).ax
    ax >>>= 3
    if (ax > 0x43) ax = 0x43
    w.wr16(di + C.targetAmp, ax + 4)
    const bx = u16(w.rd16(di + C.owner) - 0x18)
    w.wr16(bx + 6, w.rd16(di + C.curAmp) >>> 3)
    w.wr16(bx + 4, w.rd16(bx + 4) | 0x400)
    di = u16(di + CHAIN_SIZE)
  }
}

/**
 * ProcessChains (0x91F1-0x9355), export: per-tick swing of all chains. Nothing when
 * ChainCount = 0; else ApplyFanToChains, then for each of ChainCount records with an owner:
 *  - curAmp steps towards targetAmp every 8 ticks (+8 up to 43h, or -2), floored at 4
 *    (the floor and the waveShift = (curAmp-4) >> 5 (unsigned) store run on every tick that
 *    differs, timer expired or not);
 *  - phase -= 2*waveShift + speed; the anchor pseudo-segment's accX/accY/angle = 0;
 *  - segment i (a do-while: segment 0 even with segCount <= 0): delta =
 *    ChainSineTable[(phase/2 + 8i) & 0FFh]; |delta| <= 15 copies the previous segment's
 *    waveShift/waveAmp (the anchor's waveShift/curAmp for segment 0); acc += vector of the
 *    previous segment's angle; angle = ((delta * ((i << waveShift) + waveAmp)) low word
 *    sar 6) + 4 & 1FCh (the shift count is CL & 31, as the CPU masks it); acc += its vector;
 *    the 5-word history shifts in angle >> 3; vx/vy = acc - old fx/fy, fx/fy = acc,
 *    x/y = (acc sar 7) + anchor;
 *  - the owner's 8-byte entries get each segment's (x, y, newest history word) at +0/+2/+6.
 */
export function ProcessChains(w) {
  const T = CHAIN_TABLES
  const count = w.rd16(w.at.ChainCount)
  if (count === 0) return
  ApplyFanToChains(w)
  let di = w.at.ChainBase
  for (let n = count; n !== 0; n = u16(n - 1)) {
    if (w.rd16(di + C.owner) !== 0) {
      let si = u16(di + C.accX)
      let ax = w.rd16(si + SEG.waveAmp)
      const target = w.rd16(di + C.targetAmp)
      if (ax !== target) {
        const timer = u16(w.rd16(di + C.ampTimer) - 1)
        w.wr16(di + C.ampTimer, timer)
        if (s16(ax) > s16(target)) {
          if (timer === 0) { ax = u16(ax - 2); w.wr16(di + C.ampTimer, 8) }
        } else if (timer === 0) {
          ax = u16(ax + 8)
          if (s16(ax) > 0x43) ax = 0x43
          w.wr16(di + C.ampTimer, 8)
        }
        if (s16(ax) < 4) ax = 4
        w.wr16(si + SEG.waveAmp, ax)
        w.wr16(si + SEG.waveShift, u16(ax - 4) >>> 5)
      }
      w.wr16(di + C.phase, w.rd16(di + C.phase) - u16(w.rd16(si + SEG.waveShift) * 2 + w.rd16(di + C.speed)))
      w.wr16(si + SEG.x, 0)
      w.wr16(si + SEG.y, 0)
      w.wr16(si + SEG.angle, 0)
      let bp = 0
      do {
        si = u16(si + SEG_SIZE)
        let bx = ((w.rd16(di + C.phase) >>> 1) + u16(bp << 3)) & 0xff
        const delta = cbw(w.cs8(u16(bx + T.ChainSineTable)))
        if (s16(delta) <= 15 && s16(delta) >= -15) {
          w.wr16(si + SEG.waveShift, w.rd16(si - 6))
          w.wr16(si + SEG.waveAmp, w.rd16(si - 4))
        }
        bx = w.rd16(si - 0x0c)
        w.wr16(di + C.accX, w.rd16(di + C.accX) + w.cs16(u16(bx + T.ChainAngleVectors)))
        w.wr16(di + C.accY, w.rd16(di + C.accY) + w.cs16(u16(bx + T.ChainAngleVectors + 2)))
        const sh = w.rd16(si + SEG.waveShift) & 0x1f
        const factor = u16(u16(bp << sh) + w.rd16(si + SEG.waveAmp))
        let a = u16(s16(delta) * s16(factor))
        a = u16(sar(a, 6) + 4) & 0x1fc
        bx = a
        w.wr16(di + C.accX, w.rd16(di + C.accX) + w.cs16(u16(bx + T.ChainAngleVectors)))
        w.wr16(di + C.accY, w.rd16(di + C.accY) + w.cs16(u16(bx + T.ChainAngleVectors + 2)))
        w.wr16(si + SEG.angle, bx)
        const h = SEG.angleHist
        w.wr16(si + h + 8, w.rd16(si + h + 6))
        w.wr16(si + h + 6, w.rd16(si + h + 4))
        w.wr16(si + h + 4, w.rd16(si + h + 2))
        w.wr16(si + h + 2, w.rd16(si + h))
        w.wr16(si + h, a >>> 3)
        let acc = w.rd16(di + C.accX)
        w.wr16(si + SEG.vx, acc - w.rd16(si + SEG.fx))
        w.wr16(si + SEG.fx, acc)
        w.wr16(si + SEG.x, sar(acc, 7) + w.rd16(di + C.anchorX))
        acc = w.rd16(di + C.accY)
        w.wr16(si + SEG.vy, acc - w.rd16(si + SEG.fy))
        w.wr16(si + SEG.fy, acc)
        w.wr16(si + SEG.y, sar(acc, 7) + w.rd16(di + C.anchorY))
        bp = u16(bp + 1)
      } while (s16(bp) < s16(w.rd16(di + C.segCount)))
      si = u16(di + C.segs)
      let bx = w.rd16(di + C.owner)
      for (let k = w.rd16(di + C.segCount); k !== 0; k = u16(k - 1)) {
        w.wr16(bx, w.rd16(si))
        w.wr16(bx + 2, w.rd16(si + 2))
        w.wr16(bx + 6, w.rd16(si + 4))
        si = u16(si + SEG_SIZE)
        bx = u16(bx + 8)
      }
    }
    di = u16(di + CHAIN_SIZE)
  }
}

/**
 * ChainRelease (0x948B-0x94FB), export. In: BX = chain slot 0..4 (L2's CheckBackCollision
 * handler passes the chain object's number). Nothing when TotalReleased = 0; else FXNumber =
 * 2Fh, ChainReleaseList = [-1]; every lemming in state 4Fh (79, on a chain) whose chain record
 * (+2Ah) is ChainBase + ChainBaseOffsets[slot] and whose segment (+28h) is not yet in the list:
 * the segment is appended, ApplyChainReleaseImpulse(segment vx sar 7, vy sar 7) (family hubs,
 * by name), FXNumber = 1Ch, TransitionLemmState(41h, airborne). So one lemming per segment is
 * released per call; others on the same segment stay. The list (11 words up to
 * LemmingLoadList) holds 9 segments + terminator. Free records are not skipped (state only).
 */
export function ChainRelease(w, bx) {
  const at = w.at
  let si = at.Lemmings
  let cx = w.rd16(at.TotalReleased)
  if (cx === 0) return
  w.wr16(at.FXNumber, 0x2f)
  const chain = u16(w.cs16(u16(bx + bx + CHAIN_TABLES.ChainBaseOffsets)) + at.ChainBase)
  w.wr16(at.ChainReleaseList, 0xffff)
  do {
    if (w.rd16(si + L.state) === 0x4f && w.rd16(si + L.scratch2A) === chain) {
      const seg = w.rd16(si + L.scratch28)
      let di = at.ChainReleaseList
      let dup = false
      for (;;) {
        const v = w.rd16(di)
        if (v === 0xffff) break
        if (v === seg) { dup = true; break }
        di = u16(di + 2)
      }
      if (!dup) {
        w.wr16(di, seg)
        w.wr16(di + 2, 0xffff)
        w.call('ApplyChainReleaseImpulse', { si, cx: sar(w.rd16(seg + SEG.vx), 7), dx: sar(w.rd16(seg + SEG.vy), 7) })
        w.wr16(at.FXNumber, 0x1c)
        TransitionLemmState(w, si, 0x41)
      }
    }
    si = u16(si + LEMMING_SIZE)
    cx = u16(cx - 1)
  } while (cx !== 0)
}
