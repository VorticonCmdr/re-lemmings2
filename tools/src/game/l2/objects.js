/**
 * Level objects: L2.RKO's CreateObjectList (ObjList / CollIndex built from the L2BO placements
 * and the style's L2OB definitions, object pieces stamped into the terrain map) and
 * InitLevelObjects (per-type init: chains, sliders, valves, teleporters, fill emitters), plus
 * the two PROCESS.RKO chain exports they call (ResetChains, ChainInit). asm/L2.asm,
 * asm/PROCESS.asm; offsets in the comments.
 */
import { L2V, PROCESS_CODE_TABLES as PT } from './layout.js'

const u16 = (v) => v & 0xffff
const s16 = (v) => (v << 16) >> 16
const swap = (v) => ((v & 0xff) << 8) | ((v >> 8) & 0xff)
const loopCount = (cx) => (cx & 0xffff) || 0x10000

// ------------------------------------------------------------------------------ CreateObjectList

/** StampObjectPieceIntoMap 0x18E8: AX = piece word, CX/DX = pixel position */
function StampObjectPieceIntoMap(m, ax, cx, dx) {
  const MAP = m.at.MAP
  const flags = m.s16(m.L(L2V.PieceMapFlags))
  const tileWord = m.s16(m.L(L2V.PieceMapTile))
  const cell = (x, y) => u16(m.s16(u16(m.s16(MAP + 0x10) + ((y >>> 2) & 0xfffe))) + ((x >>> 2) & 0xfffc))
  if (ax & 0x8000) {
    // 0x19AE: one cell, live map only: keep the tile's low 10 bits, OR in the piece's words
    const si = cell(cx, dx)
    const seg = m.s16(MAP + 0x0c)
    const t = (m.r16(seg, si + 2) & 0xff03) | tileWord
    m.w16(seg, si, flags)
    m.w16(seg, si + 2, t)
    return
  }
  ax &= 0xff
  const eb = m.L(L2V.EditBlock)
  m.ws16(eb, cx)
  m.ws16(eb + 2, dx)
  const es = m.s16(m.at.BlockDataSeg)
  const bx = m.r16(es, u16(ax * 2 + m.s16(m.L(L2V.BlockIndex))))
  let frame = 0
  if (m.s16(m.L(L2V.PieceFrameMode)) !== 0xff) {
    m.ws16(m.L(L2V.PieceFrame), m.s16(m.L(L2V.PieceFrame)) + 1)
    frame = m.s16(m.L(L2V.PieceFrame))
    if (frame >= m.r16(es, bx)) { m.ws16(m.L(L2V.PieceFrame), 0); frame = 0 }
  }
  let bp = m.r16(es, u16(bx + frame * 2 + 6))
  for (let rows = loopCount(m.r16(es, bx + 4)); rows; rows--) {
    const x0 = m.s16(eb)
    for (let cols = loopCount(m.r16(es, bx + 2)); cols; cols--) {
      const si = cell(m.s16(eb), m.s16(eb + 2))
      const tile = m.r16(es, bp)
      m.ws16(eb + 4, tile)
      const seg = m.s16(MAP + 0x0c)
      const t = swap((swap(tileWord) & 0xfc00) | tile)
      m.w16(seg, si, flags)
      m.w16(seg, si + 2, t)
      m.w16(seg, si + 0x1ecc, flags)
      m.w16(seg, si + 0x1ece, t)
      m.ws16(eb, m.s16(eb) + 0x10)
      bp = u16(bp + 2)
    }
    m.ws16(eb, x0)
    m.ws16(eb + 2, m.s16(eb + 2) + 8)
  }
}

/** EmitObjectPiece 0x183E: ObjList piece record, CollIndex entry, map stamp */
function EmitObjectPiece(m, ax, bx, cx, dx) {
  const saved = m.s16(m.L(L2V.PieceMapFlags))
  let idx = -1
  if (bx & 0x400) idx = u16(m.s16(m.L(L2V.wCollNum)) - 1)
  else if (bx & 0x800) {
    const di = m.s16(m.L(L2V.pCollIndex))
    m.ws16(di + 2, bx & 0xff)
    m.ws16(di, m.s16(m.L(L2V.CurObjHeader)))
    m.ws16(m.L(L2V.pCollIndex), di + 4)
    idx = m.s16(m.L(L2V.wCollNum))
    m.ws16(m.L(L2V.wCollNum), idx + 1)
  }
  if (idx >= 0) m.ws16(m.L(L2V.PieceMapFlags), saved | swap(u16(idx << 6)))
  m.ws16(m.L(L2V.ObjX), cx)
  m.ws16(m.L(L2V.ObjY), dx)
  cx = u16(cx + m.s16(m.at.CURSOR + 4))
  dx = u16(dx + m.s16(m.at.CURSOR + 6))
  const di = m.s16(m.L(L2V.pObjList))
  m.ws16(di, cx)
  m.ws16(di + 2, dx)
  m.ws16(di + 4, ax)
  m.ws16(di + 6, m.s16(m.L(L2V.PieceFrame)))
  m.ws16(m.L(L2V.pObjList), di + 8)
  m.ws16(m.L(L2V.CurObjPieces), m.s16(m.L(L2V.CurObjPieces)) + 1)
  if (!(ax & 0x2000)) StampObjectPieceIntoMap(m, ax, cx, dx)
  m.ws16(m.L(L2V.PieceMapFlags), saved)
}

/** EmitObjectRowRepeatX 0x1808 */
function EmitObjectRowRepeatX(m, ax, bx, cx, dx) {
  if (!(bx & 0x2000)) {
    if (bx & 0x8000) cx = u16(cx + m.s16(m.L(L2V.ObjX)))
    EmitObjectPiece(m, ax, bx, cx, dx)
    return
  }
  let di = m.s16(m.L(L2V.ObjX))
  let bp = m.s16(m.L(L2V.ObjRepX))
  do {
    if (bx & 0x8000) di = u16(di + cx)
    EmitObjectPiece(m, ax, bx, di, dx)
    bp = u16(bp - 1)
  } while (!(bp & 0x8000))
}

/** BuildObjectInstance 0x172D: one ObjList record (16h-byte header + 8-byte pieces) */
function BuildObjectInstance(m) {
  m.ws16(m.L(L2V.ObjX), 0)
  m.ws16(m.L(L2V.ObjY), 0)
  const hdr = m.s16(m.L(L2V.pObjList))
  m.ws16(m.L(L2V.CurObjHeader), hdr)
  m.ws16(m.L(L2V.pObjList), hdr + 0x16)
  m.ws16(m.L(L2V.CurObjPieces), 0)
  const ds = m.s16(m.L(L2V.pCurrentObject + 2))
  let si = m.s16(m.L(L2V.pCurrentObject))
  let count = m.r16(ds, si)
  const type = m.r16(ds, si + 2)
  si = u16(si + 0x14)
  m.ws16(m.L(L2V.PieceFrameMode), type === 6 ? 0 : 0xff)
  do {
    const bx = m.r16(ds, si)
    const cx = m.r16(ds, si + 2)
    let dx = m.r16(ds, si + 4)
    m.ws16(m.L(L2V.PieceMapTile), swap(m.r16(ds, si + 6)))
    m.ws16(m.L(L2V.PieceMapFlags), swap(m.r16(ds, si + 8)))
    const ax = m.r16(ds, si + 10)
    si = u16(si + 12)
    m.ws16(m.L(L2V.PieceFrame), 0)
    if (!(bx & 0x1000)) {
      if (bx & 0x4000) dx = u16(dx + m.s16(m.L(L2V.ObjY)))
      EmitObjectRowRepeatX(m, ax, bx, cx, dx)
    } else {
      let bp = m.s16(m.L(L2V.ObjRepY))
      let di = m.s16(m.L(L2V.ObjY))
      do {
        const objX = m.s16(m.L(L2V.ObjX))
        EmitObjectRowRepeatX(m, ax, bx, cx, di)
        m.ws16(m.L(L2V.ObjX), objX)
        if (bx & 0x4000) di = u16(di + dx)
        bp = u16(bp - 1)
      } while (!(bp & 0x8000))
      m.ws16(m.L(L2V.ObjY), di)
    }
    count = u16(count - 1)
  } while (count)
  m.ws16(hdr, m.s16(m.L(L2V.CurObjPieces)))
  m.ws16(hdr + 4, type)
  m.ws16(hdr + 2, m.s16(m.L(L2V.pObjList)) - m.s16(m.L(L2V.CurObjHeader)))
  m.copy(m.S, hdr + 6, m.s16(m.L(L2V.pCurrentObject + 2)), m.s16(m.L(L2V.pCurrentObject)) + 4, 0x10)
}

/** CreateObjectList 0x16A7 */
export function CreateObjectList(m) {
  const keep = [m.L(L2V.pCurrentObject), m.at.CURSOR + 4, m.at.CURSOR + 6, m.L(L2V.ObjRepX), m.L(L2V.ObjRepY)]
  const saved = keep.map((o) => m.s16(o))
  m.ws16(m.L(L2V.pObjList), m.L(L2V.ObjList))
  m.ws16(m.L(L2V.pCollIndex), m.L(L2V.CollIndex))
  m.ws16(m.L(L2V.wCollNum), 0)
  for (let i = 0, si = m.L(L2V.ObjBuff); i < 0x40; i++, si += 10) {
    let id = m.s16(si)
    if (id === 0xffff) continue
    const ds = m.s16(m.L(L2V.pCurrentObject + 2))
    let p = m.L(L2V.GALData + 2)
    for (;;) {
      m.ws16(m.L(L2V.pCurrentObject), p)
      if (!id) break
      p = u16(p + 0x14 + u16(m.r16(ds, p) * 12))
      id--
    }
    m.ws16(m.at.CURSOR + 4, m.s16(si + 2))
    m.ws16(m.at.CURSOR + 6, m.s16(si + 4))
    m.ws16(m.L(L2V.ObjRepX), m.s16(si + 6))
    m.ws16(m.L(L2V.ObjRepY), m.s16(si + 8))
    BuildObjectInstance(m)
  }
  keep.forEach((o, i) => m.ws16(o, saved[i]))
}

// ------------------------------------------------------------------------------ chains (PROCESS)

/** ResetChains (PROCESS 0x90F6): AX = 0 full clear, else soft reset of the 5 records */
export function ResetChains(m, ax) {
  let di = m.at.ChainBase
  if (!ax) {
    m.ws16(m.at.ChainCount, 0)
    m.fill(m.S, di, 0x65e, 0)
    return
  }
  for (let n = 0; n < 5; n++, di = u16(di + 0x146)) {
    m.ws16(di + 0x14, 4)
    m.ws16(di + 0x16, 8)
    m.ws16(di + 0x0e, 0x140)
    m.ws16(di + 0x10, s16(m.cs8('PROCESS', u16(PT.ChainTypeSpeedTable + m.s16(di + 0x12))) << 8) >> 8)
  }
}

/** ChainInit (PROCESS 0x914D) -> {cf, di} */
export function ChainInit(m, { ax, bx, cx, dx, si, di }) {
  if (s16(m.s16(m.at.ChainCount)) >= 5) return { cf: 1, di }
  m.ws16(m.at.ChainCount, m.s16(m.at.ChainCount) + 1)
  if (!si) return { cf: 1, di }
  di = u16(di + m.cs16('PROCESS', u16(PT.ChainBaseOffsets + u16(bx * 2))))
  if (ax & 0x8000) ax = 4
  if (ax >= 10) ax = 9
  const cbw = (b) => ((b << 24) >> 24) & 0xffff
  m.ws16(di + 0x12, ax)
  m.ws16(di + 0x18, si)
  m.ws16(di + 0x10, cbw(m.cs8('PROCESS', PT.ChainTypeSpeedTable + ax)))
  m.ws16(di + 0x14, 4)
  m.ws16(di + 0x00, cx)
  m.ws16(di + 0x02, dx)
  const len = cbw(m.cs8('PROCESS', PT.ChainTypeLengthTable + ax))
  dx = u16(dx + 0x0c)
  m.ws16(di + 0x0a, dx)
  cx = u16(cx + len)
  m.ws16(di + 0x04, cx)
  dx = u16(dx + len)
  m.ws16(di + 0x06, dx)
  cx = u16(cx - u16(len * 2))
  m.ws16(di + 0x08, cx)
  m.ws16(di + 0x16, 8)
  m.ws16(di + 0x0e, 0x140)
  m.ws16(di + 0x34, 4)
  for (const o of [0x32, 0x28, 0x2a, 0x2c]) m.ws16(di + o, 0)
  return { cf: 0, di }
}

// ------------------------------------------------------------------------------ InitLevelObjects

/** ObjInitRegisterValve's append (0x3DA2) */
function appendValve(m, si) {
  if (m.s16(m.at.nValve) === 0x0a) return
  m.ws16(m.s16(m.at.pValve), si)
  m.ws16(m.at.nValve, m.s16(m.at.nValve) + 1)
  m.ws16(m.at.pValve, m.s16(m.at.pValve) + 2)
}

/** ObjectInitHandlers (CS:3CD9h), by object type */
const OBJ_INIT = {
  // 0 ObjInitChain 0x3CF9
  0(m, si) {
    const bx = m.s16(m.L(L2V.ChainAllocCount))
    m.ws16(si + 6, bx)
    const part4 = u16(si + 0x36)
    const r = ChainInit(m, {
      ax: u16(m.s16(si) - 4), bx, cx: m.s16(part4), dx: u16(m.s16(part4 + 2) - 0x0c), si: part4,
      di: m.s16(m.L(L2V.ChainAllocPtr)),
    })
    m.ws16(m.L(L2V.ChainAllocPtr), r.di)
    m.ws16(m.L(L2V.ChainAllocCount), m.s16(m.L(L2V.ChainAllocCount)) + 1)
  },
  // 1 ObjInitSliderLimits 0x3D29
  1(m, si) {
    let bx = u16(si + m.s16(si + 2) - 8)
    m.ws16(si + 8, bx)
    bx = u16(bx - 8)
    m.ws16(si + 0x0c, m.s16(bx) - 0x1c)
    m.ws16(si + 0x0a, m.s16(si + 0x16) + 0x0c)
    m.ws8(si + 6, 0)
    m.ws8(si + 7, 0)
  },
  // 7 ObjInitType7 0x3D5A
  7(m, si) {
    let bx = u16(si + m.s16(si + 2) - 0x10)
    m.ws16(si + 8, bx)
    bx = u16(bx - 8)
    m.ws16(si + 0x0c, m.s16(bx) - 0x30)
    m.ws16(si + 0x0a, m.s16(si + 0x16) + 0x10)
    m.ws8(si + 6, 0)
    m.ws8(si + 7, 0)
  },
  // 9 ObjInitType9 0x3D89
  9(m, si) { m.ws16(si + 6, 0) },
  // 10 ObjInitType10 0x3D8F
  10(m, si) { m.ws16(si + 6, 1); m.ws16(si + 0x10, 1) },
  // 12 ObjInitRegisterValve 0x3D9B (slot 11 is a bare ret, ObjInitNopType11)
  12(m, si) { if (!(m.s16(si + 0x0c) & 2)) appendValve(m, si) },
  // 13 ObjInitSequenceNumber 0x3DBA
  13(m, si) {
    const c = m.L(L2V.ObjSeqCounter)
    m.ws16(si + 6, m.s16(c))
    m.ws16(c, m.s16(c) + 1)
  },
  // 14 ObjInitRegisterTeleporter 0x3DC5
  14(m, si) {
    if (m.s16(m.at.nTeleporter) === 0x0a) return
    m.ws16(m.s16(m.at.pTeleporter), si)
    m.ws16(m.at.nTeleporter, m.s16(m.at.nTeleporter) + 1)
    m.ws16(m.at.pTeleporter, m.s16(m.at.pTeleporter) + 2)
  },
  // 15 ObjInitFillEmitter 0x3DDD
  15(m, si) {
    let bx = m.L(L2V.FillTable)
    for (let n = 0; n < 4; n++, bx = u16(bx + 0x1e8)) {
      if (m.s16(bx)) continue
      m.ws16(si + 0x0c, bx)
      m.ws16(bx + 2, 0)
      m.ws16(bx, 1)
      m.ws16(bx + 4, 1)
      m.ws16(bx + 6, 0)
      appendValve(m, si)
      return
    }
    m.ws16(si + 6, 0)
  },
  // 2-6, 8, 11: bare ret
}

/** InitLevelObjects 0x3C77 */
export function InitLevelObjects(m) {
  m.ws16(m.L(L2V.ChainAllocCount), 0)
  m.ws16(m.L(L2V.ChainAllocPtr), m.L(L2V.ChainRecords))
  m.ws16(m.at.nValve, 0)
  m.ws16(m.L(L2V.ObjSeqCounter), 0)
  m.ws16(m.at.pValve, m.at.ValveBase)
  m.ws16(m.at.nTeleporter, 0)
  m.ws16(m.at.pTeleporter, m.at.TeleporterBase)
  for (let si = m.L(L2V.ObjList); si < m.s16(m.L(L2V.pObjList)); si = u16(si + m.s16(si + 2))) {
    const type = m.s16(si + 4)
    if (type > 15) throw new Error(`ObjectInitHandlers[${type}]: past the table (the original calls code bytes)`)
    OBJ_INIT[type]?.(m, si)
    let p = u16(si + 0x16)
    for (let n = loopCount(m.s16(si)); n; n--, p = u16(p + 8)) {
      const f = m.s16(p + 4)
      if (!(f & 0x2000) && f !== 0x8000) m.ws16(p + 4, f | 0x400)
    }
  }
}
