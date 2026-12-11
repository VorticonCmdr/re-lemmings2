// The browser glue (src/game/playcore.js + platform/vga.js: setup with the full JS VGA, runFrame,
// vgaToRgba) headless, against the same loop with the ORIGINAL VGA.RKO: a second level built by
// setupLevel whose `vga` routines run the original code in the emulator, in place on that
// machine's memory, with VRAM and ports behind a hw.js model (like mainloop-harness.js's
// createVgaOracle, plus the VRAM hook of vga/drawharness.js). Both get the same scripted input;
// memory (above the kernel stack), the VRAM planes and the displayed image must match after the
// setup and after every frame.
import { describe, it, expect } from 'vitest'
import { bindModules, SHARED_SEG, KERNEL_SP } from '../../src/lib/x86/bind.js'
import { readAsset } from '../testutil.js'
import { readGameFile } from './l2/harness.js'
import { hookVga } from './vga/drawharness.js'
import { makeScript } from './l2/mainloop-script.js'
import { createPlaySession } from '../../src/game/playcore.js'
import { setupLevel } from '../../src/game/l2/setup.js'
import { createFrameContext, enterMainLoop, runFrame } from '../../src/game/l2/mainloop.js'
import { createVgaHw } from '../../src/game/vga/hw.js'
import { vgaToRgba } from '../../src/game/vga/image.js'

const readModule = (n) => readAsset(`${n}.RKO`)
const LO = (SHARED_SEG << 4) + 0x1000 // above the kernel stack
const HI = 0xa0000

/** the original VGA.RKO over m.mem, VRAM in `hw`: name -> (regs) => output registers */
function originalVga(m, hw) {
  const mach = bindModules({ readModule })
  const cpu = mach.cpu
  cpu.mem = m.mem
  cpu.codeMark.fill(0)
  cpu.flushCache()
  m.kmem.install(mach)
  hookVga(cpu, hw)
  cpu.onInt = (n) => n === 0x10 || n === 0x33
  return new Proxy({}, {
    get(_, name) {
      if (typeof name !== 'string') return undefined
      let t
      try { t = mach.sym(name) } catch { return undefined }
      if (t.module !== 'VGA') return undefined
      return (regs = {}) => {
        cpu.set({ ax: 0, bx: 0, cx: 0, dx: 0, si: 0, di: 0, bp: 0, ...regs, ds: regs.ds ?? SHARED_SEG, es: SHARED_SEG, ss: SHARED_SEG, sp: KERNEL_SP })
        cpu.call(t.seg, t.off, { maxSteps: 100_000_000 })
        return cpu.regs()
      }
    },
  })
}

function diffs(js, orig, max = 6) {
  const out = []
  const a = js.m.mem
  const b = orig.m.mem
  if (!Buffer.from(a.buffer, LO, HI - LO).equals(Buffer.from(b.buffer, LO, HI - LO))) {
    for (let i = LO; i < HI && out.length < max; i++) if (a[i] !== b[i]) out.push(`mem ${i.toString(16)}: js ${a[i].toString(16)} orig ${b[i].toString(16)}`)
  }
  for (let p = 0; p < 4 && out.length < max; p++) {
    const x = js.hw.planes[p]
    const y = orig.hw.planes[p]
    if (Buffer.from(x.buffer).equals(Buffer.from(y.buffer))) continue
    for (let i = 0; i < 0x10000 && out.length < max; i++) if (x[i] !== y[i]) out.push(`VRAM plane ${p} +${i.toString(16)}: js ${x[i].toString(16)} orig ${y[i].toString(16)}`)
  }
  for (const k of ['crtc', 'attr', 'dac']) if (js.hw[k].join() !== orig.hw[k].join()) out.push(`VGA ${k} differs`)
  const ia = js.image().data
  const ib = vgaToRgba(orig.hw).data
  if (!Buffer.from(ia.buffer).equals(Buffer.from(ib.buffer))) out.push('displayed images differ')
  return out
}

describe('browser glue (playcore): full JS VGA vs the original VGA.RKO in the same loop', () => {
  for (const [level, frames] of [[5, 400], [47, 300]]) {
    it(`LEVEL${String(level).padStart(3, '0')}: setup + ${frames} frames of scripted play`, { timeout: 120000 }, () => {
      const js = createPlaySession({ readModule, readFile: readGameFile, level })
      const hw = createVgaHw()
      const m = setupLevel({ readModule, readFile: readGameFile, level, vga: (mm) => originalVga(mm, hw) })
      const ctx = createFrameContext(m, { vga: originalVga(m, hw) })
      enterMainLoop(ctx)
      const orig = { m, hw, ctx }
      expect(diffs(js, orig), 'after the setup').toEqual([])
      const script = makeScript(level, { nukeAt: frames - 60 })
      const exits = []
      for (let f = 0; f < frames; f++) {
        const input = script(f, js.m)
        const a = js.frame(input)
        const b = runFrame(orig.ctx, input)
        expect(a.exit, `frame ${f}`).toBe(b.exit)
        if (a.exit) exits.push(a.exit)
        const d = diffs(js, orig)
        if (d.length) expect(d, `frame ${f} input ${JSON.stringify(input)}`).toEqual([])
        if (a.exit === 'MLOut') break
      }
      expect(js.ctx.driverLog).toEqual(orig.ctx.driverLog)
      expect(js.stats().released).toBeGreaterThan(2)
      // the screen shows something: more than a handful of distinct colours
      const img = js.image().data
      const colours = new Set()
      for (let i = 0; i < img.length; i += 4) colours.add((img[i] << 16) | (img[i + 1] << 8) | img[i + 2])
      expect(colours.size).toBeGreaterThan(16)
    })
  }
})

describe('platform/files.js: the browser file provider', () => {
  it('runWithFiles fetches exactly what the setup misses, then the level plays', async () => {
    const { createFileStore, runWithFiles } = await import('../../src/game/platform/files.js')
    const { resolveGamePath } = await import('./l2/harness.js')
    const store = createFileStore()
    const fetched = []
    const urlOf = (k) => resolveGamePath(k)
    const fetchFn = async (rel) => { fetched.push(rel); const b = readAsset(rel); return { ok: true, arrayBuffer: async () => b.slice().buffer } }
    const s = await runWithFiles(store, () => createPlaySession({ readModule: store.readModule, readFile: store.readFile, level: 10 }), urlOf, { fetchFn })
    expect(fetched).toContain('LEVELS/LEVEL010.DAT')
    expect(fetched).toContain('STYLES/BEACH.DAT')
    expect(fetched).toContain('PROCESS.RKO')
    expect(fetched.length).toBeLessThan(20)
    for (let f = 0; f < 50; f++) s.frame({})
    expect(s.stats().released).toBeGreaterThan(0)
  })
})
