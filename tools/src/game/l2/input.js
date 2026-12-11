/**
 * L2.RKO's in-level input layer (asm/L2.asm): the keyboard ISR and its hotkey handlers, the
 * mouse sampling of the timer-tick callback (GetCoords, with the FAN wheel), the per-frame
 * button edges (GetInputButtons), panel icon selection (SelectPanelIcon/ShowIconName), the
 * per-frame panel values and icon clicks (UpdatePanelAndIconClicks, CheckIcons).
 *
 * Input is injected, not read from hardware: `ctx.mouse` = {x, y, buttons} is what INT 33h
 * fn 3 returns (as INPUT units; the driver reports twice that, see mouseInt33), key presses
 * are fed to KeyboardISR as scan codes. VGA routines are named calls on `ctx.vga`.
 */
import { NotTranscribed } from './sound.js'

const u16 = (v) => v & 0xffff

/** L2 shared-chunk offsets used by the input layer (relative to L2's chunk) */
export const IN = Object.freeze({
  INPUT: 0x0000, // +0 x, +2 y, +4 new presses (bit 0 left, 1 right), +6 buttons held
  Keys: 0x4882,
  HotkeyTable: 0x487e, // far pointer (offset, segment)
  MouseButtons: 0x4b68,
  SampleReady: 0x4b70, // byte, 0FFh after GetCoords
  NukeCountdown: 0x4b86,
  SelectedIcon: 0x4c27, // PANEL+4
  PrevSlot: 0x4c2b, // PANEL+8
  FanIndex: 0x4c2d, // low byte step index, high byte ramp-down flag
  PanelDirty: 0x4c2f, // PANEL+0Ch
  PanelFlags: 0x4c31, // PANEL+0Eh (byte)
  PanelIn: 0x4c32,
  PanelOut: 0x4c34,
  IconVals: 0x4c36,
  DTmainText: 0x4c57,
  DTinText: 0x4c6b,
  DToutText: 0x4c74,
  DTtimeText: 0x4c7d,
  LevelTime: 0x2835,
  LemmingsAvailable: 0x2b01,
  EdgeScrollOff: 0x283b,
})

/** L2 code tables */
const CODE = Object.freeze({
  PanelHotkeyTable: 0x2dab,
  PanelIconRects: 0x300f,
  PanelIconNames: 0x3077,
  SkillNames: 0x30ab,
  CharWheelGlyphA: 0x29ff,
  CharWheelGlyphB: 0x2a25,
  CharWheelPrevTable: 0x2a4b,
  CharWheelNextTable: 0x2a71,
  CharWheelPosIndex: 0x2a97,
  CharWheelPositions: 0x2abd,
})

/** the mouse range InitMouseRange sets (INT 33h fn 7/8, driver units = 2 x INPUT units) */
export const MOUSE_RANGE = Object.freeze({ xMin: 0x30, xMax: 0x2b0, yMin: 0x10, yMax: 0x1a0 })

/**
 * INT 33h fn 3 as a mouse driver answers it for the injected state: CX/DX = position in driver
 * units (2 x INPUT units, clamped to the range InitMouseRange set - the clamp is what makes
 * MoveScreen's 'cursor == edge' tests work), BX = buttons.
 */
export function mouseInt33(mouse) {
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
  return {
    cx: clamp(Math.round((mouse.x ?? 0xb8) * 2), MOUSE_RANGE.xMin, MOUSE_RANGE.xMax),
    dx: clamp(Math.round((mouse.y ?? 0x60) * 2), MOUSE_RANGE.yMin, MOUSE_RANGE.yMax),
    bx: (mouse.buttons ?? 0) & 0xffff,
  }
}

export function vcall(ctx, name, regs = {}) {
  const f = ctx.vga[name]
  if (!f) throw new NotTranscribed(`VGA routine ${name} not supplied (ctx.vga.${name})`)
  if (ctx.vgaLog) ctx.vgaLog.push(name)
  return f(regs) ?? {}
}

// ------------------------------------------------------------------------- panel selection

/** ShowIconName 0x2FBA: 13-byte name of panel icon AX -> DTmain_txt text (0x4C57) */
export function ShowIconName(ctx, ax) {
  const { m } = ctx
  let si
  if (ax < 8) {
    m.ws16(m.L(IN.FanIndex), 0)
    const skill = m.s16(u16(m.at.IconsType + ax * 2))
    if (!skill) return
    si = u16(skill * 13 + CODE.SkillNames)
  } else si = u16(u16(ax - 8) * 13 + CODE.PanelIconNames)
  m.copy(m.S, m.L(IN.DTmainText), m.codeSeg.L2, si, 13)
}

/**
 * SelectPanelIcon 0x2F65: AX = icon (0-7 skill slots, 8 pause, 9 nuke, 0Ah fan, 0Bh fast
 * forward). Fan clears INPUT+4 bit 0; redraw bits; slots need IconVals and IconsType nonzero;
 * 8/0Ah/0Bh toggle back to the remembered slot PANEL+8. Then PANEL+4 = AX, FXNumber = 5 and
 * ShowIconName (fall-through).
 */
export function SelectPanelIcon(ctx, ax) {
  const { m } = ctx
  const L = m.L
  if (ax === 0x0a) m.ws16(L(IN.INPUT + 4), m.s16(L(IN.INPUT + 4)) & 0xfffe)
  m.ws8(L(IN.PanelFlags), m.s8(L(IN.PanelFlags)) | 5)
  m.ws16(L(IN.PanelDirty), m.s16(L(IN.PanelDirty)) | 0x100)
  if (ax !== 9) {
    if (ax < 8) {
      if (m.s8(u16(L(IN.IconVals) + ax)) === 0) return
      if (m.s16(u16(m.at.IconsType + 2 * ax)) === 0) return
    } else if (m.s16(L(IN.SelectedIcon)) === ax) {
      ax = m.s16(L(IN.PrevSlot))
    } else {
      const bx = m.s16(L(IN.SelectedIcon))
      if (bx < 8) m.ws16(L(IN.PrevSlot), bx)
    }
  }
  m.ws16(L(IN.SelectedIcon), ax)
  m.ws16(m.at.FXNumber, 5)
  ShowIconName(ctx, ax)
}

/**
 * CheckIcons 0x334F (far): index of the first IconRect (DS:SI, here CS:PanelIconRects) that
 * contains (INPUT x+8, INPUT y+8), inclusive bounds, signed compares; 0FFFFh when there is no new
 * left press or no hit.
 */
export function CheckIcons(ctx, si = CODE.PanelIconRects) {
  const { m } = ctx
  const s = (v) => (v << 16) >> 16
  if (!(m.s16(m.L(IN.INPUT + 4)) & 1)) return 0xffff
  const cx = s(u16(m.s16(m.L(IN.INPUT)) + 8))
  const dx = s(u16(m.s16(m.L(IN.INPUT + 2)) + 8))
  const r = (o) => m.cs16('L2', u16(si + o))
  for (let ax = 0; ; ax = u16(ax + 1), si = u16(si + 8)) {
    const x = r(0)
    if (x === 0xffff) return 0xffff
    if (s(x) > cx) continue
    if (s(u16(x + r(4))) < cx) continue
    const y = r(2)
    if (s(y) > dx) continue
    if (s(u16(y + r(6))) < dx) continue
    return ax
  }
}

/**
 * UpdatePanelAndIconClicks 0x2EB9: nuke-confirm countdown, panel values (lemmings left/in,
 * time) through VGA DTGetVal, then a click on the panel (CURSOR y >= 0B0h): SelectPanelIcon;
 * NUKE needs two clicks within 1Eh frames (pNextToNuke = Lemmings, fNuke = 0FFh).
 */
export function UpdatePanelAndIconClicks(ctx) {
  const { m } = ctx
  const L = m.L
  const at = m.at
  if (m.s16(L(IN.NukeCountdown)) !== 0) m.ws16(L(IN.NukeCountdown), u16(m.s16(L(IN.NukeCountdown)) - 1))
  let ax = u16(m.s16(L(IN.LemmingsAvailable)) - m.s16(at.TotalIn) + m.s16(at.TotalHome))
  m.ws16(L(IN.PanelIn), ax)
  m.ws16(L(IN.PanelDirty), m.s16(L(IN.PanelDirty)) | 0x200)
  m.ws16(L(IN.DTinText), vcall(ctx, 'DTGetVal', { ax }).ax)
  ax = m.s16(at.TotalHome)
  m.ws16(L(IN.PanelOut), ax)
  m.ws16(L(IN.PanelDirty), m.s16(L(IN.PanelDirty)) | 0x400)
  m.ws16(L(IN.DToutText), vcall(ctx, 'DTGetVal', { ax }).ax)
  const t = m.s16(L(IN.LevelTime))
  m.ws8(L(IN.DTtimeText), t & 0xff)
  m.ws8(L(IN.DTtimeText + 2), t >> 8)
  m.ws8(L(IN.DTtimeText + 3), m.s8(L(IN.LevelTime + 2)))
  m.ws8(L(IN.PanelFlags), m.s8(L(IN.PanelFlags)) | 1)
  m.ws16(L(IN.PanelDirty), m.s16(L(IN.PanelDirty)) | 0x800)
  if (m.s16(at.CURSOR + 2) < 0xb0) return
  const icon = CheckIcons(ctx)
  if (icon === 0xffff) return
  SelectPanelIcon(ctx, icon)
  if (m.s16(L(IN.SelectedIcon)) !== 9) return
  if (m.s8(at.fNuke) === 0xff) return
  if (m.s16(L(IN.NukeCountdown)) === 0) { m.ws16(L(IN.NukeCountdown), 0x1e); return }
  m.ws16(at.pNextToNuke, at.Lemmings)
  m.ws8(at.fNuke, 0xff)
}

// ------------------------------------------------------------------------- mouse

/**
 * GetCoords 0x2940 (near; called by VBCallbackInputFX every timer tick): INT 33h fn 3 ->
 * INPUT x/y (/2), buttons -> [4B68h], [4B70h] = 0FFh. With the FAN icon (0Ah) selected the
 * held left button winds the fan wheel up, released it winds down (char-wheel tables), VGA
 * MakeCursorFan animates the cursor and FanPower = CharWheelPositions[...]; otherwise
 * FanPower = 0. Returns {cx, dx} = INPUT x/y.
 */
export function GetCoords(ctx) {
  const { m } = ctx
  const L = m.L
  m.ws8(L(IN.SampleReady), 0xff)
  const r = mouseInt33(ctx.mouse)
  m.ws16(L(IN.INPUT), r.cx >>> 1)
  m.ws16(L(IN.INPUT + 2), r.dx >>> 1)
  m.ws16(L(IN.MouseButtons), r.bx)
  if (m.s16(L(IN.SelectedIcon)) !== 0x0a) {
    const out = { cx: m.s16(L(IN.INPUT)), dx: m.s16(L(IN.INPUT + 2)) }
    m.ws16(m.at.FanPower, 0)
    m.ws16(m.at.FanPower + 2, 0)
    return out
  }
  const xlat = (tab, al) => m.cs8('L2', u16(tab + al))
  let ax = m.s16(L(IN.FanIndex))
  let al = ax & 0xff
  let ah = ax >> 8
  let glyph
  if (m.s16(L(IN.INPUT + 6)) & 1) {
    if (ah !== 0) {
      ah = 0
      al = (xlat(CODE.CharWheelNextTable, al >> 1) << 1) & 0xff
    } else {
      al = (al + 1) & 0xff
      if (al === 0x4c) al = 0x48
    }
    m.ws16(L(IN.FanIndex), (ah << 8) | al)
    glyph = xlat(CODE.CharWheelGlyphA, al >> 1)
  } else {
    if (ah === 0) {
      ah = 0xff
      al = (xlat(CODE.CharWheelPrevTable, al >> 1) << 1) & 0xff
    } else if (al !== 0) al = (al - 1) & 0xff
    m.ws16(L(IN.FanIndex), (ah << 8) | al)
    glyph = xlat(CODE.CharWheelGlyphB, al >> 1)
  }
  vcall(ctx, 'MakeCursorFan', { ax: (ah << 8) | glyph })
  // loc_2995
  const bx = xlat(CODE.CharWheelPosIndex, (m.s16(L(IN.FanIndex)) & 0xff) >> 1)
  m.ws16(m.at.FanPower, m.cs16('L2', u16(bx + CODE.CharWheelPositions)))
  m.ws16(m.at.FanPower + 2, m.cs16('L2', u16(bx + CODE.CharWheelPositions + 2)))
  return { cx: m.s16(L(IN.INPUT)), dx: m.s16(L(IN.INPUT + 2)) }
}

/**
 * GetInputButtons 0x28D6 (far, MainLoop): needs a fresh sample ([4B70h] = 0FFh; the original
 * spins until the next timer tick), clears it; INPUT+4 = buttons newly down since INPUT+6,
 * INPUT+6 = buttons. A new left click in the playfield (CURSOR y < 0B0h) while PAUSE or FAST
 * FORWARD is selected toggles that icon off.
 */
export function GetInputButtons(ctx) {
  const { m } = ctx
  const L = m.L
  if (m.s8(L(IN.SampleReady)) !== 0xff) throw new Error('GetInputButtons: no mouse sample since the last frame (the original would spin until the next timer tick)')
  m.ws8(L(IN.SampleReady), 0)
  m.ws16(L(IN.INPUT + 4), 0)
  const bx = m.s16(L(IN.MouseButtons))
  const ax = m.s16(L(IN.INPUT + 6))
  m.ws16(L(IN.INPUT + 6), bx)
  let bp = 0
  if (!(ax & 1) && (bx & 1)) bp |= 1
  if (!(ax & 2) && (bx & 2)) bp |= 2
  m.ws16(L(IN.INPUT + 4), bp)
  if (!(bp & 1)) return
  if (m.s16(m.at.CURSOR + 2) >= 0xb0) return
  const sel = m.s16(L(IN.SelectedIcon))
  if (sel === 8) SelectPanelIcon(ctx, 8)
  else if (sel === 0x0b) SelectPanelIcon(ctx, 0x0b)
}

// ------------------------------------------------------------------------- keyboard

/** hotkey tail 0x2E03: SelectPanelIcon(AX) unless Keys bit 15 (VGA's panel-busy flag) */
function hotkeySelect(ctx, ax) {
  const { m } = ctx
  if (!(m.s16(m.L(IN.Keys)) & 0x8000)) SelectPanelIcon(ctx, ax)
}

/** HotkeyPrevSkill 0x2E32 / HotkeyNextSkill 0x2E5F: step to the previous/next usable slot */
function hotkeyStepSkill(ctx, step) {
  const { m } = ctx
  let ax = m.s16(m.L(IN.SelectedIcon))
  if (ax > 7) { hotkeySelect(ctx, 0); return }
  for (let cx = 1; ; cx++) {
    ax = u16(ax + step)
    if (cx === 8) return
    ax &= 7
    if (m.s8(u16(m.L(IN.IconVals) + ax)) === 0) continue
    if (m.s16(u16(m.at.IconsType + 2 * ax)) !== 0) { hotkeySelect(ctx, ax); return }
  }
}

const orKeys = (ctx, bits) => ctx.m.ws16(ctx.m.L(IN.Keys), ctx.m.s16(ctx.m.L(IN.Keys)) | bits)

/** PanelHotkeyTable handlers by code offset (0x2E00-0x2EB1) */
const HOTKEY_HANDLERS = new Map([
  [0x2e00, (c) => hotkeySelect(c, 0)], [0x2e0f, (c) => hotkeySelect(c, 1)],
  [0x2e14, (c) => hotkeySelect(c, 2)], [0x2e19, (c) => hotkeySelect(c, 3)],
  [0x2e1e, (c) => hotkeySelect(c, 4)], [0x2e23, (c) => hotkeySelect(c, 5)],
  [0x2e28, (c) => hotkeySelect(c, 6)], [0x2e2d, (c) => hotkeySelect(c, 7)],
  [0x2e32, (c) => hotkeyStepSkill(c, -1)], // HotkeyPrevSkill (Z)
  [0x2e5f, (c) => hotkeyStepSkill(c, 1)], // HotkeyNextSkill (X)
  [0x2e8f, (c) => hotkeySelect(c, 0x0a)], // HotkeyFan (Space)
  [0x2e95, (c) => orKeys(c, 8)], // HotkeyPause (P)
  [0x2e9c, (c) => orKeys(c, 0x10)], // HotkeyFastForward (Enter)
  [0x2ea3, (c) => orKeys(c, 1)], // HotkeyEscape (Esc)
  [0x2eaa, (c) => orKeys(c, 4)], // HotkeyDelete (Del)
  [0x2eb1, (c) => { const L = c.m.L(IN.EdgeScrollOff); c.m.ws16(L, c.m.s16(L) ^ 0xff) }], // HotkeyToggleEdgeScroll (S)
])

/**
 * KeyboardISR 0x2351 (INT 09h) for one scan code: E0h prefixes and break codes are ignored;
 * otherwise the first record of the hotkey table at [487Eh] (SetHotkeyTable; null = none)
 * whose scan code matches gets its handler called.
 */
export function KeyboardISR(ctx, scan) {
  const { m } = ctx
  scan &= 0xff
  if (scan === 0xe0 || (scan & 0x80)) return
  let di = m.s16(m.L(IN.HotkeyTable))
  const es = m.s16(m.L(IN.HotkeyTable + 2))
  if ((es | di) === 0) return
  for (;;) {
    const bl = m.r8(es, di)
    if (bl === 0) return
    if (bl === scan) {
      const off = m.r16(es, u16(di + 1))
      const seg = m.r16(es, u16(di + 3))
      const h = seg === m.codeSeg.L2 && HOTKEY_HANDLERS.get(off)
      if (!h) throw new NotTranscribed(`hotkey handler ${seg.toString(16)}:${off.toString(16)}`)
      h(ctx)
      return
    }
    di = u16(di + 5)
  }
}

/** scan codes of PanelHotkeyTable (for scripted input) */
export const SCAN = Object.freeze({
  F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e, F5: 0x3f, F6: 0x40, F7: 0x41, F8: 0x42,
  SPACE: 0x39, P: 0x19, ENTER: 0x1c, Z: 0x2c, X: 0x2d, ESC: 0x01, S: 0x1f, DEL: 0x53,
})

export { CODE as INPUT_CODE }
