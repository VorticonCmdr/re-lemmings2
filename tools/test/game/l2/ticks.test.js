// A set-up real level handed to the lemming logic (src/game/l2/adapter.js -> lemmings/world.js):
// the original InitProcess + per-tick InitALemming/ProcessLemmings in the emulator vs the JS
// transcriptions on the JS-built state, compared byte for byte after every tick. Only other
// modules' routines are stubbed, identically on both sides (no drawing, sound, terrain edits);
// GetCollision/GetPureCollision run for real on both.
import { describe, it, expect } from 'vitest'
import { createMachine, runSession, runStartNewGame, diffMemory, readGameFile } from './harness.js'
import { readAsset } from '../../testutil.js'
import { SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { getRegistry } from '../../../src/game/lemmings/registry.js'
import { InitProcess, InitALemming } from '../../../src/game/lemmings/top/level.js'
import { ProcessLemmings } from '../../../src/game/lemmings/process.js'
import { setupLevel } from '../../../src/game/l2/setup.js'
import { createLevelWorld } from '../../../src/game/l2/adapter.js'

const STUBS = {
  AddBOB: { fn: () => ({ cf: 0 }) },
  DrawPointList: {}, DrawExpPoints: {}, PlayTune: {}, MakeCursorBox: {}, MakeCursorCross: {}, CheckBackCollision: {},
  PutBOBInBack: {}, TakeBOBFromBack: {}, PutPixelInBack: {},
  AnimateObject: { fn: (rd16, { di }) => ({ zf: rd16(di + 6) & 1, bx: 0 }) },
}
const TICKS = 1000

describe('real level: InitProcess + ticks, original vs JS', () => {
  for (const level of [5, 47]) {
    it(`LEVEL${String(level).padStart(3, '0')}: ${TICKS} ticks`, { timeout: 30000 }, () => {
      const h = createMachine()
      runSession(h)
      runStartNewGame(h, { level })
      const log = { emu: [], js: [] }
      for (const [name, s] of Object.entries(STUBS)) {
        const t = h.machine.sym(name)
        h.cpu.addTrap(t.seg, t.off, (c) => {
          log.emu.push(name)
          const o = s.fn?.((off) => h.cpu.read16(SHARED_SEG, off), { di: c.di })
          if (o) c.set(o)
        }, 'far')
      }
      const m = setupLevel({ readModule: (n) => readAsset(`${n}.RKO`), readFile: readGameFile, level })
      const ext = Object.fromEntries(Object.entries(STUBS).map(([name, s]) => [name, (w, regs) => { log.js.push(name); return s.fn?.(w.rd16, regs) }]))
      const w = createLevelWorld(m, { registry: getRegistry(), ext })
      h.call('InitProcess')
      InitProcess(w)
      expect(diffMemory(h, m.mem)).toEqual([])
      for (let t = 0; t < TICKS; t++) {
        h.call('InitALemming'); InitALemming(w)
        h.call('ProcessLemmings'); ProcessLemmings(w)
        const d = diffMemory(h, m.mem, 5)
        if (d.length) expect(d, `tick ${t}`).toEqual([])
      }
      expect(log.js).toEqual(log.emu)
      expect(w.rd16(w.at.TotalReleased)).toBeGreaterThan(10)
    })
  }
})
