/** SLIDER (state 41): slides down a wall. Its activation (ActivateSlider) is core's. */
import { L } from '../../record.js'
import { u16, s8 } from '../../world.js'
import { TestTerrainBit } from '../../primitives.js'
import { TransitionLemmState } from '../../transition.js'

/** LemmState41DyTable (cs:71D7h): 12 signed hot-spot y bytes (indexed by the frame byte, 0..FFh). */
const LemmState41DyTable = 0x71d7

/**
 * LemmState41TableDrivenTransition (0x7167-0x71D6). frame+1, signed byte >= 0Ch -> 0Ah;
 * hotY = DyTable[frame]. Frame 9 tests 6 rows (y..y+5), frames >= 0Ah (signed) 2 rows, others
 * stop here. A solid row -> x, y there, walker. All free -> wall test at (x - dir, y' - 6)
 * with y' = y + rows: no wall -> x -= dir, y' + 2, state 84h; wall -> x, y' stored.
 */
export function LemmState41TableDrivenTransition(w, si) {
  let bl = (w.rd8(si + L.frame) + 1) & 0xff
  if (s8(bl) >= 0x0c) bl = 0x0a
  w.wr8(si + L.frame, bl)
  w.wr16(si + L.hotY, u16(s8(w.cs8(LemmState41DyTable + bl))))
  let cx = w.rd16(si + L.x)
  let dx = w.rd16(si + L.y)
  let bx
  if (s8(bl) >= 0x0a) bx = 1
  else if (bl === 9) bx = 5
  else return undefined
  for (;;) {
    if (!TestTerrainBit(w, cx, dx).zf) {
      w.wr16(si + L.x, cx)
      w.wr16(si + L.y, dx)
      return TransitionLemmState(w, si, 0)
    }
    dx = u16(dx + 1)
    bx = u16(bx - 1)
    if (bx & 0x8000) break
  }
  if (!TestTerrainBit(w, u16(cx - w.rd16(si + L.dir)), u16(dx - 6)).zf) {
    w.wr16(si + L.x, cx)
    w.wr16(si + L.y, dx)
    return undefined
  }
  cx = u16(cx - w.rd16(si + L.dir))
  dx = u16(dx + 2)
  w.wr16(si + L.x, cx)
  w.wr16(si + L.y, dx)
  return TransitionLemmState(w, si, 0x84)
}
