/**
 * Differential harness for tools/src/game/bobs256/: the original BOBS256.RKO exports run in the
 * emulator (bind.js + emu.js, all 8 modules bound) and the JS transcription runs on a copy of
 * the same flat memory, each side with its own vga/hw.js model (emulator: port I/O and every CPU
 * access to A0000h-AFFFFh routed into it, see vga/background-harness.js hookEmuVga).
 *
 * h.sync() copies the emulator's memory and VGA state to the JS side and clears both port logs;
 * h.diff() lists the first differences: memory (kernel stack excluded), VRAM planes, VGA
 * registers and the port-access log.
 */
import { bindModules, SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { parseRko } from '../../../src/lib/rko.js'
import { readAsset } from '../../testutil.js'
import { createVgaHw } from '../../../src/game/vga/hw.js'
import { createBobsContext } from '../../../src/game/bobs256/context.js'
import { hookEmuVga } from '../vga/background-harness.js'

export { SHARED_SEG }

export function makeRng(seed) {
  let s = seed >>> 0 || 1
  const next = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s }
  return { u32: next, int: (n) => next() % n, range: (a, b) => a + (next() % (b - a + 1)), pick: (a) => a[next() % a.length], chance: (p) => next() / 0x100000000 < p }
}

let cached = null

export function setupBobs() {
  if (cached) return cached
  const machine = bindModules({ readModule: (n) => readAsset(`${n}.RKO`) })
  const cpu = machine.cpu
  const emuVga = hookEmuVga(cpu)
  const code = parseRko(readAsset('BOBS256.RKO')).code
  const jsMem = new Uint8Array(cpu.mem.length)
  const jsVga = createVgaHw()
  const b = createBobsContext({ mem: jsMem, vga: jsVga, code, sharedSeg: SHARED_SEG })
  const stackLo = SHARED_SEG << 4
  const stackHi = stackLo + 0x1000
  const h = {
    machine, cpu, emuVga, code, jsMem, jsVga, b,
    bobsSeg: machine.modules.BOBS256.codeSeg,
    /** JS side := emulator side; both port logs cleared */
    sync() {
      jsMem.set(cpu.mem)
      emuVga.log = []
      jsVga.copyFrom(emuVga)
      jsVga.log = []
      emuVga.dirty = jsVga.dirty = false
    },
    /** call a BOBS256 export (or [module, offset]) in the emulator */
    callEmu(target, regs = {}, { far = true, maxSteps = 50_000_000 } = {}) {
      machine.call(target, { far, regs: { ds: SHARED_SEG, es: SHARED_SEG, ...regs }, maxSteps })
      return cpu
    },
    diff(limit = 6) {
      const out = []
      const a = cpu.mem
      const m = jsMem
      const A = Buffer.from(a.buffer, a.byteOffset, a.length)
      const B = Buffer.from(m.buffer, m.byteOffset, m.length)
      if (A.compare(B, 0, stackLo, 0, stackLo) !== 0 || A.compare(B, stackHi, a.length, stackHi, a.length) !== 0) {
        for (let i = 0; i < a.length && out.length < limit; i++) {
          if (i >= stackLo && i < stackHi) continue
          if (a[i] !== m[i]) out.push(`mem ${(i >> 4).toString(16)}:${(i & 15).toString(16)} emu=${a[i].toString(16)} js=${m[i].toString(16)}`)
        }
      }
      for (let p = 0; p < 4 && out.length < limit; p++) {
        const x = emuVga.planes[p]
        const y = jsVga.planes[p]
        if (Buffer.compare(Buffer.from(x.buffer, x.byteOffset, x.length), Buffer.from(y.buffer, y.byteOffset, y.length)) === 0) continue
        for (let i = 0; i < 0x10000 && out.length < limit; i++) if (x[i] !== y[i]) out.push(`plane ${p} ${i.toString(16)} emu=${x[i].toString(16)} js=${y[i].toString(16)}`)
      }
      for (const r of ['seq', 'gc', 'attr', 'crtc', 'dac', 'latch']) {
        const x = emuVga[r]
        const y = jsVga[r]
        for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) { out.push(`${r}[${i.toString(16)}] emu=${x[i]} js=${y[i]}`); break }
      }
      for (const k of ['seqIndex', 'gcIndex', 'attrIndex', 'attrFlip', 'crtcIndex', 'dacW', 'dacR']) {
        if (emuVga[k] !== jsVga[k]) out.push(`${k} emu=${emuVga[k]} js=${jsVga[k]}`)
      }
      const la = emuVga.log.map((e) => e.join(','))
      const lb = jsVga.log.map((e) => e.join(','))
      if (la.length !== lb.length || la.some((e, i) => e !== lb[i])) {
        const i = la.findIndex((e, k) => e !== lb[k])
        out.push(`port log differs at ${i}: emu=${la[i]} js=${lb[i]} (lengths ${la.length}/${lb.length})`)
      }
      return out.slice(0, limit).join('; ')
    },
  }
  cached = h
  return h
}
