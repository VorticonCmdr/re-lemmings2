/**
 * Differential harness for VGA.RKO's sprite / cursor / panel drawing (bobs.js, points.js,
 * cursor.js, panel.js, text.js): a REAL level set up by the original in the emulator (the L2
 * harness: L2.RKO's session part + StartNewGame up to InitProcess, real game files - VLEMMS
 * animations, sprite banks, the panel graphics, the cursor shapes, the font), with the VGA behind
 * a hw.js model (ports, CPU reads and writes of A0000h-AFFFFh routed into it - emu.js untouched,
 * instance hooks only). The JS side runs on a copy of the emulator's whole memory
 * (`h.jsMem`, the world's segments are views into it, like l2/adapter.js) and its own hw.js model.
 *
 * h.sync() copies the emulator's memory and VGA state to the JS side; h.diffs() compares
 * everything from the shared segment (above the kernel stack, 1000:1000) to A000:0, the VRAM
 * planes, latches, the VGA registers and the port log. h.run(name, regs, js) does both runs.
 */
import { createMachine, runSession, runStartNewGame } from '../l2/harness.js'
import { readAsset } from '../../testutil.js'
import { SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { computeLayout } from '../../../src/game/lemmings/world.js'
import { getRegistry } from '../../../src/game/lemmings/registry.js'
import { createLevelWorld } from '../../../src/game/l2/adapter.js'
import { createVgaHw } from '../../../src/game/vga/hw.js'
import { VS } from '../../../src/game/vga/segs.js'
import { codeOffset } from '../lemmings/harness/index.js'

export const VRAM_LIN = 0xa0000
const hex = (v) => (typeof v === 'number' ? v.toString(16) : String(v))

let layoutCache = null
const layout = () => (layoutCache ??= computeLayout((n) => readAsset(`${n}.RKO`)))

/** routes the emulator's VGA ports and A000h accesses into a hw.js model */
export function hookVga(cpu, vga) {
  cpu.onPortOut = (port, value, size) => vga.out(port, value, size)
  cpu.onPortIn = (port, size) => vga.in(port, size)
  const w8 = cpu.write8.bind(cpu)
  const r8 = cpu.read8.bind(cpu)
  cpu.write8 = (seg, off, v) => {
    const a = (seg << 4) + (off & 0xffff)
    if (a >= VRAM_LIN && a < VRAM_LIN + 0x10000) vga.write(a - VRAM_LIN, v)
    else w8(seg, off, v)
  }
  cpu.read8 = (seg, off) => {
    const a = (seg << 4) + (off & 0xffff)
    if (a >= VRAM_LIN && a < VRAM_LIN + 0x10000) return vga.read(a - VRAM_LIN)
    return r8(seg, off)
  }
  cpu.read16 = (seg, off) => cpu.read8(seg, off) | (cpu.read8(seg, off + 1) << 8)
}

/**
 * The harness for one level.
 * @param {number} level  LEVELS\LEVELnnn.DAT
 * @param {object} [o]  `vgaDuringSetup`: hook the VGA before the setup runs (its VRAM writes -
 *   the background - land in the model); `ext`: extra JS-side overrides
 */
export function levelHarness(level, { vgaDuringSetup = true, ext = {} } = {}) {
  const lm = createMachine()
  const { cpu, machine } = lm
  const emuVga = createVgaHw()
  if (vgaDuringSetup) hookVga(cpu, emuVga)
  runSession(lm)
  runStartNewGame(lm, { level })
  if (!vgaDuringSetup) hookVga(cpu, emuVga)
  // the L2 harness stubs DrawPanel (not part of the setup transcription): run it for real here
  const dp = machine.sym('DrawPanel')
  cpu.traps.delete(cpu.lin(dp.seg, dp.off))
  cpu.flushCache()

  const L = layout()
  const at = L.at
  const jsMem = new Uint8Array(cpu.mem.length)
  jsMem.set(cpu.mem)
  const m = {
    at,
    layout: L,
    S: SHARED_SEG,
    s16: (off) => jsMem[(SHARED_SEG << 4) + (off & 0xffff)] | (jsMem[(SHARED_SEG << 4) + ((off + 1) & 0xffff)] << 8),
    segment: (seg) => jsMem.subarray(seg << 4, Math.min(jsMem.length, (seg << 4) + 0x10000)),
  }
  const jsExt = {
    GetMemPointer: (w, { bx = 0, ax = 0, dx = 0 } = {}) => {
      const r = lm.mem.pointer(bx, ((dx << 16) | ax) >>> 0)
      return r.ok ? { cf: 0, es: r.es, di: r.di } : { cf: 1, ax: r.ax }
    },
    ...ext,
  }
  const world = createLevelWorld(m, { registry: getRegistry(), ext: jsExt })
  world.vga = createVgaHw()
  // PROCESS's code segment as the emulator has it (synced like the rest of memory)
  world.code = m.segment(L.codeSegs.PROCESS)

  const S = SHARED_SEG
  const h = {
    lm, cpu, machine, at, A: at.VGA, emuVga, jsMem, world, layout: L,
    rd16: (off) => cpu.read16(S, off),
    rd8: (off) => cpu.mem[(S << 4) + (off & 0xffff)],
    wr16: (off, v) => { cpu.mem[(S << 4) + (off & 0xffff)] = v & 0xff; cpu.mem[(S << 4) + ((off + 1) & 0xffff)] = (v >> 8) & 0xff },
    wr8: (off, v) => { cpu.mem[(S << 4) + (off & 0xffff)] = v & 0xff },
    /** far byte/word of the emulator */
    frd8: (seg, off) => cpu.mem[(seg << 4) + (off & 0xffff)],
    frd16: (seg, off) => cpu.mem[(seg << 4) + (off & 0xffff)] | (cpu.mem[(seg << 4) + ((off + 1) & 0xffff)] << 8),
    sync() {
      jsMem.set(cpu.mem)
      emuVga.log.length = 0
      world.vga.copyFrom(emuVga)
    },
    /** differences: memory (1000:1000 .. A000:0), VRAM planes, latches, registers, ports */
    diffs(max = 8) {
      const out = []
      const a = cpu.mem
      const from = (S << 4) + 0x1000
      const to = VRAM_LIN
      if (!Buffer.from(a.buffer, a.byteOffset + from, to - from).equals(Buffer.from(jsMem.buffer, jsMem.byteOffset + from, to - from))) {
        for (let i = from; i < to && out.length < max; i++) {
          if (a[i] !== jsMem[i]) {
            const where = i >= (S << 4) && i < (S << 4) + 0x10000 ? `shared ${hex(i - (S << 4))}` : `${hex(i >> 4)}:${hex(i & 15)}`
            out.push(`${where}: emu=${hex(a[i])} js=${hex(jsMem[i])}`)
          }
        }
      }
      const jv = world.vga
      for (let p = 0; p < 4; p++) {
        const e = emuVga.planes[p]
        const j = jv.planes[p]
        if (Buffer.from(e.buffer).equals(Buffer.from(j.buffer))) continue
        for (let i = 0; i < 0x10000 && out.length < max; i++) if (e[i] !== j[i]) out.push(`VRAM plane ${p} +${hex(i)}: emu=${hex(e[i])} js=${hex(j[i])}`)
      }
      const regs = (v) => [...v.seq, '|', ...v.gc, '|', ...v.attr, '|', ...v.latch, '|', v.seqIndex, v.gcIndex, v.attrFlip].join(',')
      if (regs(emuVga) !== regs(jv) && out.length < max) out.push(`VGA registers emu [${regs(emuVga)}] js [${regs(jv)}]`)
      const fmt = (l) => l.map((e) => e.map(hex).join(' ')).join('; ')
      const el = fmt(emuVga.log)
      const jl = fmt(jv.log)
      if (el !== jl && out.length < max) {
        let k = 0
        while (k < el.length && el[k] === jl[k]) k++
        out.push(`ports (${emuVga.log.length} vs ${jv.log.length}) differ at char ${k}: emu ...${el.slice(Math.max(0, k - 40), k + 80)} js ...${jl.slice(Math.max(0, k - 40), k + 80)}`)
      }
      return out
    },
    /** call on the emulator: an export name or ['VGA', off] / ['TEXT', off] (far unless `near`) */
    callEmu(target, regs = {}, { near = false, maxSteps = 20_000_000 } = {}) {
      machine.call(target, { far: !near, regs: { ds: S, es: S, ...regs }, maxSteps })
      return cpu
    },
    /** sync, run both, compare; throws with the differences. Returns the JS result. */
    run(target, regs, js, ctx = '') {
      h.sync()
      const trace = process.env.VGA_TRACE ? [[], []] : null
      if (trace) {
        for (const [k, v] of [[0, emuVga], [1, world.vga]]) {
          v.__w = v.write
          v.write = (o, b) => { trace[k].push(`${o.toString(16)}=${b.toString(16)}`); v.__w(o, b) }
        }
      }
      let out
      try {
        h.callEmu(target, regs)
        out = js(world, { ...regs })
      } finally {
        if (trace) { emuVga.write = emuVga.__w; world.vga.write = world.vga.__w }
      }
      const d = h.diffs(8)
      if (trace && d.length) {
        let k = 0
        while (k < trace[0].length && trace[0][k] === trace[1][k]) k++
        d.push(`first differing VRAM write #${k} of ${trace[0].length}/${trace[1].length}: emu ${trace[0].slice(Math.max(0, k - 3), k + 6).join(' ')} | js ${trace[1].slice(Math.max(0, k - 3), k + 6).join(' ')}`)
      }
      if (d.length) throw new Error(`${Array.isArray(target) ? target.join(':') : target} differs ${ctx} regs ${JSON.stringify(Object.fromEntries(Object.entries(regs).map(([k, v]) => [k, hex(v)])))}\n  ${d.join('\n  ')}`)
      return out
    },
  }
  return h
}

/** the original's instructions executed so far in a module's code segment (decode cache) */
export function executedOffsets(cpu, seg) {
  const out = new Set()
  for (const key of cpu.cache.keys()) if (Math.floor(key / 0x10000) === seg) out.add(key & 0xffff)
  return out
}

/**
 * A random view on the emulator side: scroll anywhere in the level (sometimes off the 8/16-pixel
 * grid), draw page, x phase, mode flags, SCREEN column; PrepareForDraw (rebuilds ScreenYTable and
 * the row/column maps); dirty map A or B current (WaitBlank swaps them).
 */
export function randomView(h, rng) {
  const { A } = h
  const M = A + VS.MAP
  const span = (lo, hi) => (hi > lo ? rng.range(lo, hi) : lo)
  h.wr16(M, span(h.rd16(M + 0x14), h.rd16(M + 0x18)) & rng.pick([0xfff0, 0xfff8, 0xffff]))
  h.wr16(M + 2, span(h.rd16(M + 0x16), h.rd16(M + 0x1a)) & rng.pick([0xfff8, 0xffff]))
  h.wr16(A + VS.drawPage, rng.pick([0x5d60, 0x0f60, 0xab60]) + rng.int(0x60))
  h.wr16(A + VS.xPhase, rng.pick([0, 0, rng.int(0x300)]))
  h.wr16(A + VS.SCREEN + 2, h.rd16(M) >> 2)
  h.wr16(A + VS.modeFlags, rng.pick([0, 0, 0x40, 0x80, 0xc0]))
  h.callEmu(['VGA', codeOffset('VGA', 'PrepareForDraw')])
  h.wr16(A + VS.DirtyMapPtrs, A + (rng.chance(0.5) ? 0x38ae : 0x3e1e))
}
