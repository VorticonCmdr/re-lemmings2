/**
 * Family "top" - the cursor: CheckCursor 0xB9F2 (export), TryApplySkillAtCursor 0xBA2B,
 * FindLemmingsUnderCursor 0xBAA9, with StateCursorPriority (0xBB40) and RuleTable (0xBBE0).
 */
import { L, LEMMING_SIZE } from '../record.js'
import { u16, s16 } from '../world.js'
import { TransitionLemmState } from '../transition.js'

export const CURSOR_TABLES = Object.freeze({
  StateCursorPriority: 0xbb40, // byte per state: CursorLemmings slot (+1 with an ability flag)
  RuleTable: 0xbbe0, // ProcRuleEntry (4 words) per state: which skills may be applied
})

/**
 * FindLemmingsUnderCursor (0xBAA9-0xBB3F). CursorLemmings[0..4] = 0; world cursor
 * (CURSOR+0 + MAP+0 + 18h, CURSOR+2 + MAP+2 + 8) stored at CURSOR+4/+6 (also when the cursor
 * is over the panel). Unless the screen y CURSOR+2 >= 0B0h (panel, unsigned) every one of the
 * TotalReleased records - free ones (x = -1) included, the original does not skip them - is
 * hit-tested (signed): x+hotX <= cx <= x+hotX+boxW, y+hotY <= cy <= y+hotY+boxH; a hit goes
 * to CursorLemmings[StateCursorPriority[state] + (flags & 77C0h ? 1 : 0)] (a later hit in the
 * same slot wins).
 * Original bug kept (0xBB1F): the slot computation reuses BX, which holds the cursor y, so
 * after the first hit every further lemming is tested against y = 2*slot (0..8) - in
 * practice only the first lemming under the cursor (in record order) is found, plus any
 * whose box reaches the top 8 rows of the level.
 */
export function FindLemmingsUnderCursor(w) {
  const at = w.at
  for (let k = 0; k < 10; k += 2) w.wr16(at.CursorLemmings + k, 0)
  const C = at.CURSOR
  const ax = u16(w.rd16(C) + w.rd16(at.MAP) + 0x10 + 8)
  let bx = u16(w.rd16(C + 2) + w.rd16(at.MAP + 2) + 8)
  w.wr16(C + 4, ax)
  w.wr16(C + 6, bx)
  if (w.rd16(C + 2) >= 0xb0) return
  let cx = w.rd16(at.TotalReleased)
  if (cx === 0) return
  let si = at.Lemmings
  do {
    const x0 = u16(w.rd16(si + L.x) + w.rd16(si + L.hotX))
    const x1 = u16(x0 + w.rd16(si + L.boxW))
    const y0 = u16(w.rd16(si + L.y) + w.rd16(si + L.hotY))
    const y1 = u16(y0 + w.rd16(si + L.boxH))
    if (!(s16(x0) > s16(ax) || s16(x1) < s16(ax) || s16(y0) > s16(bx) || s16(y1) < s16(bx))) {
      bx = w.rd16(si + L.state)
      let bl = w.cs8(u16(bx + CURSOR_TABLES.StateCursorPriority))
      if (w.rd16(si + L.flags) & 0x77c0) bl = (bl + 1) & 0xff
      bx = bl * 2
      w.wr16(at.CursorLemmings + bx, si)
    }
    si = u16(si + LEMMING_SIZE)
    cx = u16(cx - 1)
  } while (cx !== 0)
}

/**
 * TryApplySkillAtCursor (0xBA2B-0xBAA8). In: SI lemming; `regs` = the caller's DI and CX,
 * passed on to TransitionLemmState (with CL replaced by skill & 0Fh) - only the activations
 * that read DI/CL care (none of them is a panel skill). Returns CF (0 = applied).
 * icon = PANEL+4 must be < 8 (unsigned), INPUT+4 bit 0 (click) set, IconVals[icon] (byte) != 0;
 * skill = IconsType[icon]; RuleTable word [state*8 + 6 - ((skill >> 3) & ~1)] must have bit
 * (skill & 0Fh) - unchecked: skill >= 40h reads the previous states' entries, a state past
 * 138 reads past the table (the game keeps both in range). Then TransitionLemmState(skill);
 * on success FXNumber = 0Dh unless the activation set one, IconVals[icon] -= 1, PANEL+0Ch |=
 * 1 << icon, byte PANEL+0Eh |= 1.
 */
export function TryApplySkillAtCursor(w, si, { di = 0, cx = 0 } = {}) {
  const at = w.at
  const icon = w.rd16(at.PANEL + 4)
  if (icon >= 8) return 1
  if (!(w.rd16(at.INPUT + 4) & 1)) return 1
  if (w.rd8(at.IconVals + icon) === 0) return 1
  const skill = w.rd16(u16(at.IconsType + icon * 2))
  const bit = 1 << (skill & 0x0f)
  const ax = (skill >>> 3) & 0xfffe
  const idx = u16(u16(w.rd16(si + L.state) * 8) + 6 - ax)
  if (!(w.cs16(u16(idx + CURSOR_TABLES.RuleTable)) & bit)) return 1
  const oldFx = w.rd16(at.FXNumber)
  if (TransitionLemmState(w, si, skill, { di, cx: (cx & 0xff00) | (skill & 0x0f) })) return 1
  if (w.rd16(at.FXNumber) === oldFx) w.wr16(at.FXNumber, 0x0d)
  w.wr8(at.IconVals + icon, w.rd8(at.IconVals + icon) - 1)
  w.wr16(at.PANEL + 0x0c, w.rd16(at.PANEL + 0x0c) | (1 << icon))
  w.wr8(at.PANEL + 0x0e, w.rd8(at.PANEL + 0x0e) | 1)
  return 0
}

/**
 * CheckCursor (0xB9F2-0xBA2A), export: FindLemmingsUnderCursor, then CursorLemmings from slot
 * 4 down to 0: TryApplySkillAtCursor on each lemming until one succeeds (DI = the slot's
 * address, CX = 5..1 reach the activation). Any lemming under the cursor -> VGA MakeCursorBox;
 * none -> MakeCursorCross and L2.RKO CheckBackCollision (by name).
 */
export function CheckCursor(w) {
  FindLemmingsUnderCursor(w)
  let di = u16(w.at.CursorLemmings + 8)
  let dx = 0
  for (let cx = 5; cx !== 0; cx--) {
    const si = w.rd16(di)
    if (si !== 0) {
      dx++
      if (!TryApplySkillAtCursor(w, si, { di, cx })) {
        w.call('MakeCursorBox')
        return
      }
    }
    di = u16(di - 2)
  }
  if (dx !== 0) {
    w.call('MakeCursorBox')
    return
  }
  w.call('MakeCursorCross')
  w.call('CheckBackCollision')
}
