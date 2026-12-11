/**
 * ProcessLemmings (PROCESS 0x253-0x299) and the per-state dispatch (LemmStateDispatchTable 0x29A).
 * The table itself is `w.registry.states`, filled by the family files in states/ (registry.js).
 */
import { L, LEMMING_SIZE } from './record.js'
import { u16 } from './world.js'

/** LemmStateNoOp (0x3EE): target of every unused state (52, 54-63, 78, 96-106, 112-122, 126, 128). */
export function LemmStateNoOp() {}

/**
 * One dispatch: `mov bx,[si+10h]; add bx,bx; call cs:[bx+29Ah]` (0x26B-0x275).
 * `regs` = ProcessLemmings' loop registers at the call: CX = slots left including this one,
 * DX = slot number + 1 (ARCHER's phase-0 aim reads them, 0x4D5A). State handler signature:
 * `fn(w, si, regs)`. `w.ext['LemmState_<n>']` (test stubs) wins over the registry.
 */
export function DispatchLemmState(w, si, regs = {}) {
  const state = w.rd16(si + L.state)
  w.trace?.('state', state, si)
  const name = `LemmState_${state}`
  const f = w.ext[name] ? null : w.registry.states.get(state)
  if (f) f(w, si, regs)
  else w.call(name, { ...regs, si })
}

/**
 * ProcessLemmings (0x253-0x299), export. ProcessBusy = FFh while the TotalReleased slots are
 * ticked: each live slot (x != -1) runs its state handler then CheckLemmingTerrainTriggers.
 * TotalIn = number of the TotalReleased slots that are free after their tick (free before
 * included). TotalReleased = 0 skips the loop, TotalIn and the two object passes. Then
 * ProcessBusy = 0 and NukeNextLemming. CheckLemmingTerrainTriggers, ProcessObjSlots,
 * CheckProjectilesVsBalloons and NukeNextLemming are hubs routines, called by name.
 */
export function ProcessLemmings(w) {
  w.wr8(w.at.ProcessBusy, 0xff)
  let si = w.at.Lemmings
  const cx = w.rd16(w.at.TotalReleased)
  if (cx !== 0) {
    let dx = 0
    for (let n = cx; n !== 0; n = u16(n - 1)) {
      dx = u16(dx + 1)
      if (w.rd16(si + L.x) !== 0xffff) {
        DispatchLemmState(w, si, { cx: n, dx })
        w.call('CheckLemmingTerrainTriggers', { si })
        if (w.rd16(si + L.x) !== 0xffff) dx = u16(dx - 1)
      }
      si = u16(si + LEMMING_SIZE)
    }
    w.wr16(w.at.TotalIn, dx)
    w.call('ProcessObjSlots')
    w.call('CheckProjectilesVsBalloons')
  }
  w.wr8(w.at.ProcessBusy, 0)
  w.call('NukeNextLemming')
}
