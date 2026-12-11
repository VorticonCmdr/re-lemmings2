/**
 * L2.RKO's file loaders, transcribed (asm/L2.asm): the memory tables, the tribe-independent
 * sprite files, the level file and its four section handlers, the style file and its ten
 * section handlers, the panel icons and the VLEMMS animations a level needs.
 *
 * Faithful first: same order of reads and writes, 16-bit arithmetic, `loop` with CX = 0 running
 * 65536 times, and ReadBytes' returned ES:DI used exactly where the original uses it (see
 * files.js - the destination can be renormalised by a GSCM chunk boundary, and the handlers
 * that step DI back after a read then address relative to the new ES:DI, as the original does).
 * `m` = the setup machine (machine.js); offsets: L2V/VGAV relative to their chunk, exports via
 * m.at.
 */
import { L2V, VGAV, L2_CODE } from './layout.js'
import { parseIFF, openFile } from './files.js'
import { allocMem, getMemPointer, freeMem, GameError } from './machine.js'

const u16 = (v) => v & 0xffff
const s16 = (v) => (v << 16) >> 16
const loopCount = (cx) => (cx & 0xffff) || 0x10000

/** NUL-terminated string at seg:off */
export function cstr(m, seg, off) {
  let s = ''
  for (let o = off; m.r8(seg, o); o = u16(o + 1)) s += String.fromCharCode(m.r8(seg, o))
  return s
}

// ------------------------------------------------------------------------------ memory tables

/** the {far ptr handle var, dword size} records of SessionAllocTable / LevelAllocTable */
function allocTable(m, ax) {
  const out = []
  for (let si = ax ? L2_CODE.LevelAllocTable : L2_CODE.SessionAllocTable; ; si += 8) {
    const off = m.cs16('L2', si)
    const seg = m.cs16('L2', si + 2)
    if (!(off | seg)) return out
    out.push({ seg, off, size: (m.cs16('L2', si + 4) | (m.cs16('L2', si + 6) << 16)) >>> 0 })
  }
}

/** AllocMemoryTable 0x1168: AX = 0 session blocks, else level blocks; handles stored */
export function AllocMemoryTable(m, ax) {
  for (const r of allocTable(m, ax)) m.w16(r.seg, r.off, allocMem(m, r.size, 2))
}

/** FreeMemoryTable 0x11F2 */
export function FreeMemoryTable(m, ax) {
  for (const r of allocTable(m, ax)) freeMem(m, m.r16(r.seg, r.off))
}

// ------------------------------------------------------------------------------ sprite sections

/** ReadBytes the 2-byte section count into SectionCount (ES = SS), length - 2 -> returned */
function readCount(m, f, len) {
  const r = f.read(m.mem, 2, m.S, m.L(L2V.SectionCount))
  return { len: (len - 2) >>> 0, es: r.es }
}

/** StyleL2SSHandler 0x215A: sprite payloads back to back at SpriteAlloc */
export function StyleL2SSHandler(m, f, len0) {
  const { len } = readCount(m, f, len0)
  void len
  const ax = m.s16(m.L(L2V.SpriteAlloc))
  m.ws16(m.L(L2V.L2SSBase), ax)
  let { es, di } = getMemPointer(m, m.s16(m.L(L2V.SpriteMemHandle)), ax)
  let bp = 0
  for (let n = loopCount(m.s16(m.L(L2V.SectionCount))); n; n--) {
    ;({ es, di } = f.read(m.mem, 2, es, di))
    di = u16(di - 2)
    const cx = m.r16(es, di)
    bp = u16(bp + cx)
    ;({ es, di } = f.read(m.mem, cx, es, di))
  }
  m.ws16(m.L(L2V.SpriteSize), bp)
  m.ws16(m.L(L2V.SpriteAlloc), m.s16(m.L(L2V.SpriteAlloc)) + bp)
}

/** StyleL2SFHandler 0x21D1: 6-byte frame records, last word += L2SS base */
export function StyleL2SFHandler(m, f, len0) {
  const { len } = readCount(m, f, len0)
  const ax = m.s16(m.L(L2V.SpriteAlloc))
  m.ws16(m.L(L2V.L2SFBase), ax)
  let { es, di } = getMemPointer(m, m.s16(m.L(L2V.SpriteMemHandle)), ax)
  m.ws16(m.L(L2V.SpriteAlloc), m.s16(m.L(L2V.SpriteAlloc)) + len)
  for (let n = loopCount(m.s16(m.L(L2V.SectionCount))); n; n--) {
    ;({ es, di } = f.read(m.mem, 6, es, di))
    m.w16(es, di - 2, m.r16(es, di - 2) + m.s16(m.L(L2V.L2SSBase)))
  }
}

/** LoadL2SASection 0x2232: groups of frame offsets, each += L2SF base */
export function LoadL2SASection(m, f, len0) {
  const { len } = readCount(m, f, len0)
  const ax = m.s16(m.L(L2V.SpriteAlloc))
  m.ws16(m.L(L2V.L2SABase), ax)
  let { es, di } = getMemPointer(m, m.s16(m.L(L2V.SpriteMemHandle)), ax)
  m.ws16(m.L(L2V.SpriteAlloc), m.s16(m.L(L2V.SpriteAlloc)) + len)
  for (let n = loopCount(m.s16(m.L(L2V.SectionCount))); n; n--) {
    ;({ es, di } = f.read(m.mem, 2, es, di))
    for (let k = loopCount(m.r16(es, di - 2)); k; k--) {
      ;({ es, di } = f.read(m.mem, 2, es, di))
      m.w16(es, di - 2, m.r16(es, di - 2) + m.s16(m.L(L2V.L2SFBase)))
    }
  }
}

/** LoadL2SISection 0x22A5: SpriteIndex = SpriteAlloc; entries += L2SA base; SpriteAlloc paragraph-aligned */
export function LoadL2SISection(m, f, len0) {
  const { len } = readCount(m, f, len0)
  const ax = m.s16(m.L(L2V.SpriteAlloc))
  m.ws16(m.L(L2V.SpriteIndex), ax)
  let { es, di } = getMemPointer(m, m.s16(m.L(L2V.SpriteMemHandle)), ax)
  m.ws16(m.L(L2V.SpriteAlloc), m.s16(m.L(L2V.SpriteAlloc)) + len)
  for (let n = loopCount(m.s16(m.L(L2V.SectionCount))); n; n--) {
    ;({ es, di } = f.read(m.mem, 2, es, di))
    m.w16(es, di - 2, m.r16(es, di - 2) + m.s16(m.L(L2V.L2SABase)))
  }
  m.ws16(m.L(L2V.SpriteAlloc), (m.s16(m.L(L2V.SpriteAlloc)) + 15) & 0xfff0)
}

/** SpriteIFFTable (CS:1C30h): the L2SS..L2SI tail of StyleIFFTable */
const spriteHandlers = (m) => ({
  L2SS: (f, len) => StyleL2SSHandler(m, f, len),
  L2SF: (f, len) => StyleL2SFHandler(m, f, len),
  L2SA: (f, len) => LoadL2SASection(m, f, len),
  L2SI: (f, len) => LoadL2SISection(m, f, len),
})

// ------------------------------------------------------------------------------ style sections

/** StyleL2CLHandler 0x1F73: count, then the colours into LevelPalette (ES as ReadBytes left it) */
export function StyleL2CLHandler(m, f, len0) {
  const { len, es } = readCount(m, f, len0)
  f.read(m.mem, len, es, m.at.LevelPalette)
}

/** StyleL2BLHandler 0x1F9D: tile graphics at SpriteAlloc in MEM+0; block-pool sizing */
export function StyleL2BLHandler(m, f, len0) {
  const { len } = readCount(m, f, len0)
  const cx = m.s16(m.L(L2V.SectionCount))
  m.ws16(m.at.wMaxUniqueBlock, cx)
  m.ws16(m.at.wBlockAlloc, cx)
  const sa = m.s16(m.L(L2V.SpriteAlloc))
  const { es, di } = getMemPointer(m, m.s16(m.at.MEM), sa)
  f.read(m.mem, len, es, di)
  // MaxBlockAlloc = count + (20C00h - (size-2) - SpriteAlloc - 80h) / 128 (dx:ax shl 1, take bits 8..23)
  let v = (0x20c00 - len) >>> 0
  v = (v - sa) >>> 0
  v = (v - 0x80) >>> 0
  v = (v << 1) >>> 0
  m.ws16(m.L(L2V.MaxBlockAlloc), u16((v >>> 8) + m.s16(m.L(L2V.SectionCount))))
}

/** StyleL2OBHandler 0x2040: the whole section to SS:GALData */
export function StyleL2OBHandler(m, f, len) {
  f.read(m.mem, len, m.S, m.L(L2V.GALData))
}

/** StyleL2BFHandler 0x2053: frame tile lists, size prefixes overwritten (payloads back to back) */
export function StyleL2BFHandler(m, f, len0) {
  const { len } = readCount(m, f, len0)
  let es = m.S
  let di = m.s16(m.L(L2V.BlockPoolPtr))
  m.ws16(m.L(L2V.L2BFBase), di)
  m.ws16(m.L(L2V.BlockPoolPtr), m.s16(m.L(L2V.BlockPoolPtr)) + len)
  for (let n = loopCount(m.s16(m.L(L2V.SectionCount))); n; n--) {
    ;({ es, di } = f.read(m.mem, 2, es, di))
    di = u16(di - 2)
    ;({ es, di } = f.read(m.mem, m.r16(es, di), es, di))
  }
}

/** StyleL2BAHandler 0x20A8: {frames, width, height} + frame offsets += L2BF base */
export function StyleL2BAHandler(m, f, len0) {
  const { len } = readCount(m, f, len0)
  let es = m.S
  let di = m.s16(m.L(L2V.BlockPoolPtr))
  m.ws16(m.L(L2V.L2BABase), di)
  m.ws16(m.L(L2V.BlockPoolPtr), m.s16(m.L(L2V.BlockPoolPtr)) + len)
  for (let n = loopCount(m.s16(m.L(L2V.SectionCount))); n; n--) {
    ;({ es, di } = f.read(m.mem, 6, es, di))
    for (let k = loopCount(m.r16(es, di - 6)); k; k--) {
      ;({ es, di } = f.read(m.mem, 2, es, di))
      m.w16(es, di - 2, m.r16(es, di - 2) + m.s16(m.L(L2V.L2BFBase)))
    }
  }
}

/** StyleL2BIHandler 0x210A: BlockIndex = pool pointer; entries += L2BA base */
export function StyleL2BIHandler(m, f, len0) {
  const { len } = readCount(m, f, len0)
  let es = m.S
  let di = m.s16(m.L(L2V.BlockPoolPtr))
  m.ws16(m.L(L2V.BlockIndex), di)
  m.ws16(m.L(L2V.BlockPoolPtr), m.s16(m.L(L2V.BlockPoolPtr)) + len)
  for (let n = loopCount(m.s16(m.L(L2V.SectionCount))); n; n--) {
    ;({ es, di } = f.read(m.mem, 2, es, di))
    m.w16(es, di - 2, m.r16(es, di - 2) + m.s16(m.L(L2V.L2BABase)))
  }
}

/** StyleIFFTable (CS:1C00h) */
const styleHandlers = (m) => ({
  L2CL: (f, len) => StyleL2CLHandler(m, f, len),
  L2BL: (f, len) => StyleL2BLHandler(m, f, len),
  L2OB: (f, len) => StyleL2OBHandler(m, f, len),
  L2BF: (f, len) => StyleL2BFHandler(m, f, len),
  L2BA: (f, len) => StyleL2BAHandler(m, f, len),
  L2BI: (f, len) => StyleL2BIHandler(m, f, len),
  ...spriteHandlers(m),
})

/** LoadStyle 0x19F1 (L2.RKO's; GAL.RKO's export of the same name is shadowed) */
export function LoadStyle(m, style) {
  const name = cstr(m, m.codeSeg.L2, m.cs16('L2', L2_CODE.StyleFileNames + u16(style * 2)))
  for (const v of [L2V.SpriteAlloc, L2V.L2SSBase, L2V.L2SFBase, L2V.L2SABase, L2V.SpriteIndex]) m.ws16(m.L(v), 0)
  m.ws16(m.L(L2V.SpriteMemHandle), m.s16(m.at.MEM))
  const pool = m.L(L2V.GALData + 0x800)
  for (const v of [L2V.BlockPoolPtr, L2V.L2BFBase, L2V.L2BABase, L2V.BlockIndex]) m.ws16(m.L(v), pool)
  parseIFF(m.readFile, name, styleHandlers(m))
}

// ------------------------------------------------------------------------------ global sprite files

/** LoadGlobalSpriteFiles 0x1B36: masks.dat, intern.dat (sprite sections), pointer.dat, panel.dat (raw) */
export function LoadGlobalSpriteFiles(m) {
  m.ws16(m.L(L2V.BlockPoolPtr), 0)
  m.ws16(m.L(L2V.SpriteAlloc), 0)
  m.ws16(m.L(L2V.SpriteMemHandle), m.s16(m.at.MEM + 0x14))
  parseIFF(m.readFile, cstr(m, m.S, m.L(L2V.MasksName)), spriteHandlers(m))
  m.ws16(m.L(L2V.MaskIndex), m.s16(m.L(L2V.SpriteIndex)))
  m.ws16(m.L(L2V.SpriteAlloc), 0)
  m.ws16(m.L(L2V.SpriteMemHandle), m.s16(m.at.MEM + 0x16))
  parseIFF(m.readFile, cstr(m, m.S, m.L(L2V.InternName)), spriteHandlers(m))
  m.ws16(m.L(L2V.InternIndex), m.s16(m.L(L2V.SpriteIndex)))
  m.ws16(m.L(L2V.SpriteAlloc), 0)
  // SpriteFileLoadList (CS:1BE3h): {type, name, far ptr to handle}; type 0 = LoadFileToHandle
  for (let si = L2_CODE.SpriteFileLoadList; ; si += 7) {
    const doff = m.cs16('L2', si + 3)
    const dseg = m.cs16('L2', si + 5)
    if (!(doff | dseg)) break
    const type = m.cs8('L2', si)
    if (type !== 0) throw new GameError(`SpriteFileLoadList type ${type} (no shipped record uses it)`)
    const { es, di } = getMemPointer(m, m.r16(dseg, doff), 0)
    const f = openFile(m.readFile, cstr(m, m.S, m.cs16('L2', si + 1)))
    f.read(m.mem, f.length, es, di)
  }
}

// ------------------------------------------------------------------------------ level file

/** LevelInit 0x1221 */
export function LevelInit(m) {
  const MAP = m.at.MAP
  m.ws16(MAP + 0, 0xffe0)
  m.ws16(MAP + 2, 0)
  const mapSeg = m.s16(MAP + 0x0c)
  for (let i = 0; i < 0xf66 * 2; i++) m.w8(mapSeg, i, 0)
  m.ws8(m.L(L2V.Edited), 0)
  m.fill(m.S, m.L(L2V.ObjList), 0x1000, 0)
  m.fill(m.S, m.L(L2V.CollIndex), 0x100, 0)
  m.ws16(m.L(L2V.pObjList), m.L(L2V.ObjList))
  m.ws16(m.L(L2V.pCollIndex), m.L(L2V.CollIndex))
  m.ws16(m.L(L2V.wCollNum), 0)
  m.ws16(m.L(L2V.pCurrentObject), m.L(L2V.GALData + 2))
  m.ws16(m.L(L2V.pCurrentObject + 2), m.S)
  // `mov word ptr es:[di], 0` @0x1271: DI is left past CollIndex by the rep stosb (= pObjList's own
  // variable area start, CollIndex + 100h = wCollNum) - a second write of wCollNum = 0
  m.ws16(m.L(L2V.CollIndex + 0x100), 0)
  m.ws16(m.at.ChainCount, 0)
  for (let i = 0, di = m.L(L2V.ObjBuff); i < 0x40; i++, di += 10) {
    m.ws16(di, 0xffff)
    m.fill(m.S, di + 2, 8, 0)
  }
}

/** LevelL2LHHandler 0x13DF */
export function LevelL2LHHandler(m, f) {
  const S = m.S
  const practice = m.s16(m.L(L2V.PracticeFlag)) === 0xff
  f.read(m.mem, 0x18, S, m.L(L2V.ActualLevelName))
  f.read(m.mem, 0x10, S, practice ? m.L(L2V.IconsTypeShadow) : m.at.IconsType)
  f.read(m.mem, 8, S, practice ? m.L(L2V.IconsTypeShadow) : m.L(L2V.IconValsLive))
  m.copy(S, m.L(L2V.IconValsSaved), S, m.L(L2V.IconValsLive), 8)
  f.read(m.mem, 3, S, m.L(L2V.MinsNum))
  m.ws8(m.L(L2V.LevelTime), m.s8(m.L(L2V.MinsNum)) + 0x30)
  const secs = m.s8(m.L(L2V.MinsNum + 2))
  const tens = Math.floor((secs % 100) / 10)
  m.ws8(m.L(L2V.LevelTime + 1), tens + 0x30) // NumberToTwoDigitAscii 0x1141: AH = tens
  m.ws8(m.L(L2V.LevelTime + 2), (secs % 10) + 0x30) // BL = units
  m.ws16(m.L(L2V.MinsNum), m.s16(m.L(L2V.LevelTime)) - 0x3030)
  m.ws8(m.L(L2V.MinsNum + 2), m.s8(m.L(L2V.LevelTime + 2)) - 0x30)
  f.read(m.mem, 1, S, m.L(L2V.CurrentStyle))
  f.read(m.mem, 2, S, m.L(L2V.CurrentStyle))
  f.read(m.mem, 4, S, m.at.MAP)
  m.ws16(m.at.MAP, m.s16(m.at.MAP) - 0x20)
  f.read(m.mem, 8, S, m.at.MAP + 0x14)
  f.read(m.mem, 2, S, m.L(L2V.LemmsToLose))
  f.read(m.mem, 2, S, m.at.LemmingDelay)
  m.ws16(m.at.LemmingDelay, 0x15 - m.s16(m.at.LemmingDelay))
}

/** LevelL2MHHandler 0x13B6: CurrentStyle (overrides L2LH's), CurrentMapSize */
export function LevelL2MHHandler(m, f) {
  f.read(m.mem, 2, m.S, m.L(L2V.CurrentStyle))
  f.read(m.mem, 2, m.S, m.L(L2V.CurrentMapSize))
}

/** LevelL2MPHandler 0x159B: 1ECCh bytes to [MAP+0Ch]:0 and a copy at +1ECCh */
export function LevelL2MPHandler(m, f) {
  const seg = m.s16(m.at.MAP + 0x0c)
  f.read(m.mem, 0x1ecc, seg, 0)
  m.copy(seg, 0x1ecc, seg, 0, 0xf66 * 2)
}

/** LevelL2BOHandler 0x15C9 */
export function LevelL2BOHandler(m, f) {
  f.read(m.mem, 0x280, m.S, m.L(L2V.ObjBuff))
}

/** SetUpMapTable 0x1661 */
export function SetUpMapTable(m) {
  const MAP = m.at.MAP
  let di = m.L(L2V.MapRowTable)
  m.ws16(MAP + 0x10, di)
  const rows = m.s16(MAP + 6) >>> 3
  let bx = m.s16(MAP + 4) >>> 4
  const cols = bx
  bx = u16(bx * 4)
  m.ws16(MAP + 8, bx)
  let ax = m.s16(MAP + 0x0a)
  for (let n = loopCount(rows); n; n--) { m.ws16(di, ax); di = u16(di + 2); ax = u16(ax + bx) }
  m.ws16(MAP + 0x12, di)
  ax = 0
  for (let n = loopCount(cols); n; n--) { m.ws16(di, ax); di = u16(di + 2); ax = u16(ax + 4) }
  ax = 0
  for (let n = 0x18; n; n--) { m.ws16(di, ax); di = u16(di + 2); ax = u16(ax + 4) }
}

/** SetMapSize 0x15E2 */
export function SetMapSize(m, code) {
  const MAP = m.at.MAP
  const bx = u16(code * 6)
  m.ws16(MAP + 4, m.cs16('L2', L2_CODE.MapSizeTable + bx))
  m.ws16(MAP + 6, m.cs16('L2', L2_CODE.MapSizeTable + 2 + bx))
  m.ws8(m.L(L2V.SCROLLflags), m.cs16('L2', L2_CODE.MapSizeTable + 4 + bx))
  SetUpMapTable(m)
  const x = u16(m.s16(MAP) + 0x20)
  const mx = m.s16(MAP + 0x18)
  if (mx === m.s16(MAP + 0x14) || mx === x) m.ws8(m.L(L2V.SCROLLflags), m.s8(m.L(L2V.SCROLLflags)) | 4)
  const my = m.s16(MAP + 0x1a)
  if (my === m.s16(MAP + 0x16) || my === m.s16(MAP + 2)) m.ws8(m.L(L2V.SCROLLflags), m.s8(m.L(L2V.SCROLLflags)) | 1)
}

/** UnpackIconFrame 0x12FC: DS = icon image segment, ES = SS; returns the new DI */
function UnpackIconFrame(m, ds, icon, bx, di) {
  let si = m.r16(ds, u16(icon * 2))
  const S = m.S
  m.w16(S, bx, di)
  let hb = u16(di + 4)
  for (let i = 0; i < 12; i++) { m.w8(S, di, m.r8(ds, si)); di = u16(di + 1); si = u16(si + 1) }
  for (let stream = 0; stream < 4; stream++) {
    m.w16(S, hb, di)
    hb = u16(hb + 2)
    let al
    do { al = m.r8(ds, si); m.w8(S, di, al); di = u16(di + 1); si = u16(si + 1) } while (al !== 0xff)
  }
  return di
}

/** LoadPanelSkillIcons 0x1296: icons.dat to [MAP+0Eh]:0, frames for the 8 skills + icons 33h-35h */
export function LoadPanelSkillIcons(m) {
  const f = openFile(m.readFile, cstr(m, m.S, m.L(L2V.IconsName)))
  const ds = m.s16(m.at.MAP + 0x0e)
  f.read(m.mem, f.length, ds, 0)
  let bx = m.L(L2V.GALData + 0x1100)
  let di = u16(bx + 0x16)
  let si = m.at.IconsType
  for (let n = 0; n < 8; n++) {
    const ax = u16(m.s16(si) - 1)
    if (ax & 0x8000) m.ws16(bx, 0)
    else di = UnpackIconFrame(m, ds, ax, bx, di)
    bx = u16(bx + 2)
    si = u16(si + 2)
  }
  di = UnpackIconFrame(m, ds, 0x33, bx, di)
  bx = u16(bx + 2)
  di = UnpackIconFrame(m, ds, 0x34, bx, di)
  bx = u16(bx + 2)
  UnpackIconFrame(m, ds, 0x35, bx, di)
}

/** LoadLevel 0x1341: digits -> LevelAscii, LevelInit, ParseIFF, map size, icons, style, map copy */
export function LoadLevel(m, d0, d1, d2) {
  m.ws8(m.L(L2V.LevelAscii), d0 + 0x30)
  m.ws8(m.L(L2V.LevelAscii + 1), d1 + 0x30)
  m.ws8(m.L(L2V.LevelAscii + 2), d2 + 0x30)
  LevelInit(m)
  parseIFF(m.readFile, cstr(m, m.S, m.L(L2V.LevelName)), {
    L2LH: (f) => LevelL2LHHandler(m, f),
    L2MH: (f) => LevelL2MHHandler(m, f),
    L2MP: (f) => LevelL2MPHandler(m, f),
    L2BO: (f) => LevelL2BOHandler(m, f),
  })
  SetMapSize(m, m.s16(m.L(L2V.CurrentMapSize)))
  LoadPanelSkillIcons(m)
  LoadStyle(m, m.s16(m.L(L2V.CurrentStyle)))
  const seg = m.s16(m.at.MAP + 0x0c)
  m.copy(seg, 0x1ecc, seg, 0, 0xf66 * 2)
}

// ------------------------------------------------------------------------------ VLEMMS animations

/** ResolveAnimSetId 0x1D80 */
function ResolveAnimSetId(m, al, di) {
  if (al === 0x06) return (0x60 + m.s8(m.L(L2V.CurrentStyle)) - 1) & 0xff
  if (al === 0x50) return (al + m.s8(m.L(L2V.CurrentStyle))) & 0xff
  if (al === 0xfe || al === 0xfd) {
    if (di === undefined) throw new GameError('ResolveAnimSetId FEh/FDh outside AddObjectAnims (DI is a stale register there)')
    return m.s8(di + (al === 0xfe ? 0x0e : 0x0a))
  }
  return al
}

/** AddLemmingAnim 0x1DA7 -> CF (1 = not added) */
function AddLemmingAnim(m, al) {
  const list = m.at.LemmingLoadList
  if (al === 0xff) return 1
  let si = list + 1
  const n = m.s8(list)
  for (let i = 0; i < n; i++, si += 5) if (m.s8(si) === al) return 1
  m.ws8(si, al)
  m.ws16(si + 1, 0)
  m.ws16(si + 3, 0)
  m.ws8(list, m.s8(list) + 1)
  if (m.s8(list) >= 0x20) throw new GameError('LemmingLoadList full: the original hangs (jmp $ @0x1DDC)')
  return 0
}

/** BuildLemmingAnimList 0x1CD2 (AddSkillAnims, AddObjectAnims, AddAnimDependencies, SortLemmingAnimList) */
export function BuildLemmingAnimList(m) {
  const list = m.at.LemmingLoadList
  m.ws8(list, 0)
  AddLemmingAnim(m, 0x40)
  AddLemmingAnim(m, 0x6b)
  for (let i = 0, si = m.at.IconsType; i < 8; i++, si += 2) {
    const ax = m.s16(si)
    if (ax) AddLemmingAnim(m, ResolveAnimSetId(m, ax & 0xff))
  }
  for (let di = m.L(L2V.ObjList); di < m.s16(m.L(L2V.pObjList)); di = u16(di + m.s16(di + 2))) {
    const al = m.cs8('L2', u16(L2_CODE.ObjectTypeSpriteSet + m.s16(di + 4)))
    AddLemmingAnim(m, ResolveAnimSetId(m, al, di))
  }
  for (;;) {
    let added = 0
    const n = loopCount(m.s8(list))
    for (let i = 0, si = list + 1; i < n; i++, si += 5) {
      const bx = u16(m.s8(si) * 2)
      if (!AddLemmingAnim(m, ResolveAnimSetId(m, m.cs8('L2', L2_CODE.SpriteSetDependencies + bx)))) added++
      if (!AddLemmingAnim(m, ResolveAnimSetId(m, m.cs8('L2', L2_CODE.SpriteSetDependencies + 1 + bx)))) added++
    }
    if (!added) break
  }
  // SortLemmingAnimList 0x1D56: swap the out-of-order id bytes, restart from the top
  for (let sorted = false; !sorted;) {
    sorted = true
    const n = u16(m.s8(list) - 1)
    for (let i = 0, si = list + 1; i < n; i++, si += 5) {
      const a = m.s8(si)
      if (a < m.s8(si + 5)) continue
      m.ws8(si, m.s8(si + 5))
      m.ws8(si + 5, a)
      sorted = false
      break
    }
  }
}

/** LoadLemmingSection 0x1F00: place an LMxy section in MEM+4 at the running offset */
export function LoadLemmingSection(m, f, len) {
  const offVar = m.L(L2V.VlemmsLoadOffset)
  const off = (m.s16(offVar) | (m.s16(offVar + 2) << 16)) >>> 0
  let { es, di } = getMemPointer(m, m.s16(m.L(L2V.MEM + 4)), off)
  es = u16(es + (di >>> 4))
  di = 0
  const ax = u16((len & 0xfff0) + 0x10)
  const next = (off + ax + ((len >>> 16) << 16)) >>> 0
  m.ws16(offVar, next & 0xffff)
  m.ws16(offVar + 2, next >>> 16)
  if (s16((next >>> 16) - 1 - ((next & 0xffff) < 0x5000 ? 1 : 0)) < 0) {
    const si = m.s16(m.L(L2V.VlemmsNextPtr))
    m.ws16(si, di)
    m.ws16(si + 2, es)
    m.ws16(m.L(L2V.VlemmsNextPtr), si + 5)
    f.read(m.mem, len, es, di)
  }
}

/** LoadLemmings 0x1C58: list, runtime ParseIFF table at 2B9Ah, ParseIFF vlemms.dat */
export function LoadLemmings(m) {
  BuildLemmingAnimList(m)
  const list = m.at.LemmingLoadList
  let di = m.L(L2V.LemmingIFFTable)
  const hex = (v) => { const c = v + 0x30; return c > 0x39 ? c + 7 : c }
  const handlers = {}
  const n = loopCount(m.s8(list))
  for (let i = 0, si = list + 1; i < n; i++, si += 5) {
    const id = m.s8(si)
    const lo = hex(id & 0x0f)
    const hi = hex(id >> 4)
    m.ws8(di, lo); m.ws8(di + 1, hi); m.ws8(di + 2, 0x4d); m.ws8(di + 3, 0x4c)
    m.ws16(di + 4, L2_CODE.LoadLemmingSection)
    m.ws16(di + 6, m.codeSeg.L2)
    di += 8
    const tag = String.fromCharCode(0x4c, 0x4d, hi & 0xff, lo & 0xff)
    if (!(tag in handlers)) handlers[tag] = (f, len) => LoadLemmingSection(m, f, len)
  }
  m.fill(m.S, di, 8, 0)
  m.ws16(m.L(L2V.VlemmsLoadOffset), 0)
  m.ws16(m.L(L2V.VlemmsLoadOffset + 2), 0)
  m.ws16(m.L(L2V.VlemmsNextPtr), list + 2)
  parseIFF(m.readFile, cstr(m, m.S, m.L(L2V.VlemmsName)), handlers)
}

export { VGAV }
