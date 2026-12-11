/**
 * The L2.RKO exports the frontend's .GAL scripts call by name (GalOp_CallNamed -> CheckPublic ->
 * far call with DS:SI = the script's context block): createsmallmap (INFO.GAL), fanfare
 * (AWARD.GAL, MEDALS.GAL), getinput (SAVE.GAL), setsensitivity (PREFS.GAL), setjoyvalue
 * (JOYSTICK.GAL), introplayfx (the intro scripts). Plus VGA.RKO's DrawSmallLevel (memory only:
 * it builds a planar bitmap in the block), which CreateSmallMap calls.
 *
 * `publics(fe)` returns `{ name: (regs) => outRegs }` keyed by the lower-case public name, the
 * shape a GAL runtime's CallNamed hook can dispatch to. regs: {si, ds?} (DS defaults to shared).
 * outRegs reports the CX the routine leaves (`cx`; absent = CX untouched, i.e. still what the
 * caller had - after GalOp_CallNamed that is CheckPublic's leftover): GalOp_CallNamed passes it
 * on to later GAL code. No other register they leave reaches anything (gal/README.md "CX").
 */
import { FE, FE_CODE } from './layout.js'
import { VGAV } from '../l2/layout.js'
import { parseIFF } from '../l2/files.js'
import { SetMapSize, cstr } from '../l2/loaders.js'
import { PlayFX } from '../l2/sound.js'
import { IntroPlayFX } from './sound.js'

const u16 = (v) => v & 0xffff

/**
 * NumberToTwoDigitAscii 0x1141: AX 0..999 -> {ax: hundreds | tens << 8 (ASCII), bl: units (ASCII),
 * cx: the tens digit (the second loop's counter, 0x1159)}
 */
export function NumberToTwoDigitAscii(ax) {
  // repeated signed subtraction (jns), as the original
  const s = (v) => (v << 16) >> 16
  let cx = 0
  do { cx++; ax = u16(ax - 100) } while (s(ax) >= 0)
  cx--; ax = u16(ax + 100)
  const h = cx
  cx = 0
  do { cx++; ax = u16(ax - 10) } while (s(ax) >= 0)
  cx--; ax = u16(ax + 10)
  const bl = (ax + 0x30) & 0xff
  return { ax: u16((h | (cx << 8)) + 0x3030), bl, cx }
}

// ------------------------------------------------------------------ CreateSmallMap and its loaders

/** PreviewLevelHeaderHandler 0xFA2 (L2LH): the header formatted into GALData for INFO.GAL */
function PreviewLevelHeaderHandler(m, f) {
  const L = m.L
  const buf = new Uint8Array(0x34)
  f.read(buf, 0x34, 0, 0)
  f.read(new Uint8Array(2), 2, 0, 0) // style word, discarded (to the stack)
  f.read(new Uint8Array(4), 4, 0, 0) // start x/y, discarded
  f.read(m.mem, 8, m.S, m.at.MAP + 0x14)
  f.read(m.mem, 2, m.S, L(FE.LemmsToLose))
  // name backwards: trailing blanks (before the first non-blank seen from the end) -> NUL
  let di = L(FE.GALData + 0x17)
  let bx = 0
  for (let i = 0x17; i >= 0; i--) {
    let al = buf[i]
    if (al === 0x20) { if (bx === 0) al = 0 } else bx++
    m.ws8(di, al)
    di = u16(di - 1)
  }
  di = L(FE.GALData + 0x18)
  const sw = (v) => { m.ws16(di, v); di = u16(di + 2) }
  sw(0)
  for (let i = 0; i < 8; i++) sw(buf[0x18 + 2 * i] | (buf[0x19 + 2 * i] << 8))
  for (let i = 0; i < 8; i++) sw(buf[0x28 + i])
  m.ws8(di, (buf[0x30] + 0x30) & 0xff); di = u16(di + 1)
  const t = NumberToTwoDigitAscii(buf[0x32])
  m.ws8(di, t.ax >> 8)
  m.ws8(di + 1, t.bl)
  di = u16(di + 3)
  sw(m.s16(L(FE.LemmingsAvailable)))
  sw(m.s16(L(FE.LevelMedal)))
}

/** PreviewMapTilesHandler 0x1092 (L2MP): GetMemPointer(MEM+8) -> MAP+0Ch, 1ECCh bytes to :0 (CF not checked) */
function PreviewMapTilesHandler(m, f) {
  const p = m.kmem.pointer(m.s16(m.at.MEM + 8), 0)
  // (a failing GetMemPointer leaves ES as it was; the kernel model answers every DOS handle)
  m.ws16(m.at.MAP + 0x0c, p.es)
  f.read(m.mem, 0x1ecc, p.es, 0)
}

/** PreviewPaletteHandler 0x10B9 (L2CL): 2-byte prefix skipped, the rest to the DAC via SetVGACols(CX=8080h) */
function PreviewPaletteHandler(fe, f, len) {
  const n = (len - 2) >>> 0
  f.read(new Uint8Array(2), 2, 0, 0)
  const buf = new Uint8Array(Math.max(n, 0))
  f.read(buf, n, 0, 0)
  fe.vga?.SetVGACols?.({ cx: 0x8080, bytes: buf })
}

/** PreviewSmallBlocksHandler 0x1106 (L2BS): 2-byte prefix skipped, the rest to pSmallBlocks */
function PreviewSmallBlocksHandler(m, f, len) {
  f.read(new Uint8Array(2), 2, 0, 0)
  f.read(m.mem, (len - 2) >>> 0, m.S, m.L(FE.pSmallBlocks))
}

/**
 * DrawSmallLevel (VGA.RKO 0x29D): the 1/8-scale planar minimap of the visible map at ES:DI - a
 * 9-word header, then per tile row and pair of map cells two L2BS bytes + 80h into planes 0/1 and
 * 2/3. Memory only.
 */
export function DrawSmallLevel(m, es, di) {
  const MAP = m.at.MAP
  const W = u16(m.s16(MAP + 0x18) + 0x140 - m.s16(MAP + 0x14))
  const w3 = W >>> 3
  const w4 = w3 >>> 1
  const H = u16(m.s16(MAP + 0x1a) + 0xa0 - m.s16(MAP + 0x16))
  const h3 = H >>> 3
  const w5 = w4 >>> 1
  const plane = (w5 * h3) & 0xffff
  let cx = u16(m.s16(MAP + 0x14) + 0x10)
  let dx = u16(m.s16(MAP + 0x16) + 0x10)
  let bx = m.s16(MAP + 0x10)
  dx = (dx >>> 2) & 0xfffe
  bx = m.s16(u16(bx + dx))
  cx = (cx >>> 2) & 0xfffc
  bx = u16(bx + cx)
  const hdr = [w3, h3, 8, w5, plane, u16(di + 0x12), es, 0, 0]
  for (const v of hdr) { m.w16(es, di, v); di = u16(di + 2) }
  const ds = m.s16(MAP + 0x0c)
  const blocks = m.at.L2 + FE.pSmallBlocks
  const rowStep = m.s16(MAP + 8)
  for (let rows = h3 || 0x10000; rows > 0; rows--) {
    const bx0 = bx
    const di0 = di
    for (let cols = (w4 >>> 1) || 0x10000; cols > 0; cols--) {
      const a = m.r16(ds, bx + 2)
      const b = m.r16(ds, bx + 6)
      let d = di
      const put = (tileWord) => {
        const t = (((tileWord >> 8) | (tileWord << 8)) & 0x3ff) * 2
        const si = u16(t + blocks)
        m.w8(es, d, (m.s8(si) + 0x80) & 0xff); d = u16(d + plane)
        m.w8(es, d, (m.s8(si + 1) + 0x80) & 0xff); d = u16(d + plane)
      }
      put(a)
      put(b)
      di = u16(di + 1)
      bx = u16(bx + 8)
    }
    di = u16(di0 + w5)
    bx = u16(bx0 + rowStep)
  }
}

/**
 * CreateSmallMap 0xED3 (INFO.GAL 'createsmallmap'; DS:SI -> {tribe, level}): lemmings carried
 * over (60 for a tribe's first level, else the previous level's best saved count), the level's
 * medal, the level header/map (LevelPreviewIFFTable), the tribe's L2BS/L2CL when the style changed,
 * then DrawSmallLevel into GALData+42h. Returns {cf, cx}: CX = 0 after DrawSmallLevel (its two
 * LOOPs, VGA 0x382/0x38F); when a ParseIFF fails (it preserves CX, LOAD 0x595/0x62D) the tens digit
 * NumberToTwoDigitAscii left (GetStyleFileName does not touch CX).
 */
export function CreateSmallMap(fe, { si, ds }) {
  const { m } = fe
  const L = m.L
  const seg = ds ?? m.S
  const tribe = m.r16(seg, si)
  const level = m.r16(seg, si + 2)
  const n = u16(u16(tribe * 10) + level)
  const rec = u16(u16(n * 4) + L(FE.Progress))
  m.ws16(L(FE.LemmingsAvailable), 0x3c)
  m.ws16(L(FE.LevelMedal), m.s16(rec + 2))
  if (level !== 0) m.ws16(L(FE.LemmingsAvailable), m.s16(u16(rec - 4)))
  const t = NumberToTwoDigitAscii(n)
  m.ws16(L(FE.LevelAscii), t.ax)
  m.ws8(L(FE.LevelAscii + 2), t.bl)
  try {
    parseIFF(fe.readFile, cstr(m, m.S, L(FE.LevelName)), {
      L2LH: (f) => PreviewLevelHeaderHandler(m, f),
      L2MH: (f) => { const b = new Uint8Array(4); f.read(b, 4, 0, 0); SetMapSize(m, b[2] | (b[3] << 8)) },
      L2MP: (f) => PreviewMapTilesHandler(m, f),
    })
  } catch (e) {
    if (/not found|not a FORM/.test(e.message)) return { cf: 1, cx: t.cx }
    throw e
  }
  if (tribe !== m.s16(L(FE.CurrentStyle))) {
    m.ws16(L(FE.CurrentStyle), tribe)
    const name = cstr(m, m.codeSeg.L2, m.cs16('L2', FE_CODE.StyleFileNames + u16(tribe * 2)))
    try {
      parseIFF(fe.readFile, name, {
        L2BS: (f, len) => PreviewSmallBlocksHandler(m, f, len),
        L2CL: (f, len) => PreviewPaletteHandler(fe, f, len),
      })
    } catch (e) {
      if (/not found|not a FORM/.test(e.message)) return { cf: 1, cx: t.cx }
      throw e
    }
  }
  DrawSmallLevel(m, m.S, L(FE.GALData + 0x42))
  return { cf: 0, cx: 0 }
}

// ------------------------------------------------------------------ the small ones

/** FanFare 0xC76 (DS:SI -> fanfare index): PlayFX(FanFareFXTable[index]), index unchecked; PlayFX's CX */
export function FanFare(fe, { si, ds }) {
  const { m } = fe
  const bx = u16(m.r16(ds ?? m.S, si) * 2)
  return PlayFX(fe, m.cs16('L2', u16(bx + FE_CODE.FanFareFXTable)))
}

/**
 * SetSensitivity 0x2AE1 (DS:SI -> block, word +2 = level 0..2, unchecked): IniSensitivity = level,
 * INT 33h AX=0Fh with the table's mickey ratios. CX = the horizontal ratio (0x2AED; the mouse
 * driver's fn 0Fh returns nothing).
 */
export function SetSensitivity(fe, { si, ds }) {
  const { m } = fe
  const bx = m.r16(ds ?? m.S, si + 2)
  m.ws16(m.L(FE.IniSensitivity), bx)
  const t = u16(FE_CODE.MouseSensitivityTable + u16(bx * 4))
  const cx = m.cs16('L2', t)
  fe.int33?.({ ax: 0x0f, cx, dx: m.cs16('L2', t + 2) })
  return { cx }
}

/**
 * SetJoyValue 0x2BD7 (JOYSTICK.GAL): DetectJoystick waits for a joystick button (CL 0/1) or Esc
 * (CL 3). The port has no game port: `fe.joystick` may supply {cl, bx, cx, buttons}; without it the answer
 * is Esc (IniInput = 0FFFFh, so InitInputDevice falls back to the mouse). CX: 3 after Esc
 * (DetectJoystick 0x2D5F), the y count ReadJoystickA/B leave after a button. (CL = 2 cannot come
 * out of DetectJoystick; that branch, 0x2BE4, is dead.)
 */
export function SetJoyValue(fe) {
  const { m } = fe
  const j = fe.joystick?.() ?? { cl: 3 }
  if (j.cl === 3) { m.ws16(m.L(FE.IniInput), 0xffff); return { cx: 3 } }
  if (j.cl === 2) return {}
  // ReadJoystickA/B (0x2CB1/0x2CD1): axis mask [4B71h] = 3 / 0Ch, buttons word [4B7Ch] (port 201h's
  // button bits 4-5 / 6-7, active low, -> bits 0-1; `j.buttons`, default 0)
  m.ws8(m.L(0x4b71), j.cl === 0 ? 3 : 0x0c)
  m.ws16(m.L(0x4b7c), (j.buttons ?? 0) & 3)
  m.ws16(m.L(0x4b72), j.bx ?? 0)
  m.ws16(m.L(0x4b74), j.cx ?? 0)
  m.ws16(m.L(0x4b76), j.cl === 0 ? 0x2cb1 : 0x2cd1)
  return { cx: j.cx ?? 0 }
}

/** GalSaveBlock fields */
const G = { bufStart: 0, editState: 2, bufEnd: 4, cursor: 6, oldInt9: 8, underCursor: 0x0c }

/**
 * GetInput 0x2482 (SAVE.GAL 'getinput', DS:SI -> GalSaveBlock): one step of the slot-name editor
 * per call. State 0: saves the current INT 09h vector in the block, ReSetKInterrupt (BIOS keyboard
 * back, type-ahead flushed), clears 15h bytes at block+bufStart (made absolute), '_' cursor.
 * State 1: one DOS AH=6 poll (`fe.dosKey()` -> null | byte; an extended key is 0 then its scan
 * code). Esc and Enter both finish (state 2, INT 09h vector back). Pointers are DS-relative words.
 * CX: 0 after a state-0 call (the `rep stosb` at 0x24B6), untouched otherwise (`{}`).
 */
export function GetInput(fe, { si, ds }) {
  const { m } = fe
  const S = ds ?? m.S
  const rd = (o) => m.r16(S, si + o)
  const wr = (o, v) => m.w16(S, si + o, v)
  const b8 = (o) => m.r8(S, o)
  const w8 = (o, v) => m.w8(S, o, v)
  const st = rd(G.editState)
  if (st !== 0 && st !== 1) return {}
  const out = st === 0 ? { cx: 0 } : {}
  if (st === 0) {
    const v = fe.getVector(9)
    wr(G.oldInt9 + 2, v.seg)
    wr(G.oldInt9, v.off)
    ReSetKInterrupt(fe)
    wr(G.editState, 1)
    let di = u16(rd(G.bufStart) + si)
    wr(G.bufStart, di)
    wr(G.cursor, di)
    for (let i = 0; i < 0x15; i++) w8(u16(di + i), 0)
    w8(di, 0x5f)
    wr(G.bufEnd, u16(di + 0x14))
    w8(u16(si + G.underCursor), 0)
  }
  const finish = () => {
    wr(G.editState, 2)
    w8(rd(G.cursor), b8(u16(si + G.underCursor)))
    fe.setVector(9, { off: rd(G.oldInt9), seg: rd(G.oldInt9 + 2) })
    return out
  }
  const moveTo = (di) => {
    const al = b8(di)
    w8(di, 0x5f)
    w8(u16(si + G.underCursor), al)
    wr(G.cursor, di)
  }
  for (;;) {
    const al = fe.dosKey()
    if (al === null) return out
    if (al !== 0) {
      if (al === 0x1b || al === 0x0d) return finish()
      if (al === 0x08) {
        let di = rd(G.cursor)
        if (di === rd(G.bufStart)) return out
        w8(di, b8(u16(si + G.underCursor)))
        di = u16(di - 1)
        const end = u16(rd(G.bufEnd) + 1)
        for (let d = di; d !== end; d = u16(d + 1)) w8(d, b8(u16(d + 1)))
        moveTo(di)
        return out
      }
      // signed compares: 20h..7Ah are inserted
      const sal = (al << 24) >> 24
      if (sal < 0x20 || sal > 0x7a) return out
      let di = rd(G.cursor)
      if (di === rd(G.bufEnd)) return finish()
      w8(di, b8(u16(si + G.underCursor)))
      for (let bx = u16(rd(G.bufEnd) - 1); bx !== u16(di - 1); bx = u16(bx - 1)) w8(u16(bx + 1), b8(bx))
      w8(di, al)
      di = u16(di + 1)
      moveTo(di)
      return out
    }
    // extended key: a second AH=6 read gives the scan code (none -> AL = 0)
    const sc = fe.dosKey() ?? 0
    if (sc === 0x4b) {
      const di = rd(G.cursor)
      if (di === rd(G.bufStart)) continue // jmp 0x24C6: poll again
      w8(di, b8(u16(si + G.underCursor)))
      moveTo(u16(di - 1))
      return out
    }
    if (sc === 0x4d) {
      const di = rd(G.cursor)
      if (di === rd(G.bufEnd)) return out
      const u = b8(u16(si + G.underCursor))
      if (u === 0) return out
      w8(di, u)
      moveTo(u16(di + 1))
      return out
    }
    if (sc === 0x53) {
      const di = rd(G.cursor)
      if (di === rd(G.bufEnd)) return out
      const end = u16(rd(G.bufEnd) + 1)
      for (let d = di; d !== end; d = u16(d + 1)) w8(d, b8(u16(d + 1)))
      moveTo(di)
      return out
    }
    return out
  }
}

/** ReSetKInterrupt 0x2331: INT 09h vector = the one SaveKeyboardVector kept; DOS type-ahead flushed (AX=0C06h) */
export function ReSetKInterrupt(fe) {
  const { m } = fe
  fe.setVector(9, { off: m.s16(m.L(FE.KbdVector)), seg: m.s16(m.L(FE.KbdVector + 2)) })
  fe.flushDosKeys()
  fe.dosKey() // the direct console read after the flush (nothing left)
}

/** the frontend publics by lower-case name: (regs) => outRegs */
export function publics(fe) {
  return {
    createsmallmap: (r) => CreateSmallMap(fe, r),
    fanfare: (r) => FanFare(fe, r),
    getinput: (r) => GetInput(fe, r),
    setsensitivity: (r) => SetSensitivity(fe, r),
    setjoyvalue: (r) => SetJoyValue(fe, r),
    introplayfx: (r) => IntroPlayFX(fe, r),
  }
}

export { VGAV }
