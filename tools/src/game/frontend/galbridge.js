/**
 * `gal` for the frontend through the GAL agent's JS runtime (tools/src/game/gal/runtime.js):
 * one runtime per machine, sharing the frontend's VGA model, DOS (vectors, console key queue),
 * driver log and the L2 named calls of publics.js (createsmallmap, getinput, setsensitivity,
 * setjoyvalue; fanfare / introplayfx are the runtime's own). One generator step = one
 * `startGal(...).step(input)` (a vertical blank).
 */
import { createGalRuntime, startGal, biosKey, GV } from '../gal/runtime.js'

const L2_NAMED = ['createsmallmap', 'getinput', 'setsensitivity', 'setjoyvalue']

export function runtimeGal({ passesPerTick } = {}) {
  return (fe) => {
    let rt = null
    const runtime = () => {
      if (rt) return rt
      const publics = Object.fromEntries(L2_NAMED.map((n) => [n, (_rt, r) => fe.publics[n](r)]))
      rt = createGalRuntime(fe.m, { hw: fe.vgaHw, publics, driverLog: fe.driverLog, dos: fe.dos, ...(passesPerTick ? { passesPerTick } : {}) })
      fe.galRuntime = rt
      // the machine's BIOS INT 09h (fe.hw.vectors[9]): GetInput gives the keyboard back to it
      // while a save name is typed; it fills the DOS key buffer like the runtime's own BIOS model
      const bios = fe.hw?.vectors?.[0x09]
      rt.onForeignKey = (scan, v) => {
        if (bios && v.seg === bios.seg && v.off === bios.off) biosKey(rt.dos, rt.m.mem, (rt.S << 4) + rt.G(GV.ScanToAscii), scan)
      }
      return rt
    }
    return function* gal(regs) {
      const s = startGal(runtime(), regs)
      while (!s.done) {
        const input = yield { mode: 'gal', script: regs.ax }
        s.step({ mouse: input?.mouse, keys: input?.keys ?? [] })
      }
      return { cf: s.cf }
    }
  }
}
