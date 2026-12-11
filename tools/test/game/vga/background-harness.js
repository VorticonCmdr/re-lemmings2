/**
 * Differential harness for the VGA background/scroll routines (src/game/vga/background.js,
 * scroll.js, palette.js) on REAL levels: the original runs in the emulator after its own
 * StartNewGame set the level up (tools/test/game/l2/harness.js), the JS side runs on the
 * memory the l2 tree builds from the same files (src/game/l2/setup.js setupLevel) through a
 * level world (src/game/l2/adapter.js). Each side gets a hw.js VGA model: the emulator's port
 * I/O and every CPU read/write of A0000h-AFFFFh go to its model (instance hooks, emu.js is not
 * modified; reads load the latches, so ReplaceBack's latch copies are the real thing).
 *
 * h.sync() copies the emulator's memory (10000h-9FFFFh) and VGA state to the JS side;
 * h.diffs() compares memory (above the kernel stack), VRAM planes, every VGA register, the
 * latches and the port log.
 */
import { createMachine, runSession, runStartNewGame, readGameFile, SHARED_SEG } from '../l2/harness.js'
import { readAsset } from '../../testutil.js'
import { setupLevel } from '../../../src/game/l2/setup.js'
import { createLevelWorld } from '../../../src/game/l2/adapter.js'
import { createVgaHw } from '../../../src/game/vga/hw.js'
import { codeOffset } from '../lemmings/harness/index.js'

export { SHARED_SEG }
const VRAM = 0xa0000
const LO = 0x11000 // above the kernel stack (1000:0..0FFF)
const HI = 0xa0000

export const fmtLog = (l) => l.map((e) => e.map((v) => (typeof v === 'number' ? v.toString(16) : v)).join(' ')).join('; ')

/** hooks the emulator's ports and A000h window into a fresh VGA model; returns it */
export function hookEmuVga(cpu) {
  const vga = createVgaHw()
  cpu.onPortOut = (port, value, size) => vga.out(port, value, size)
  cpu.onPortIn = (port, size) => vga.in(port, size)
  const write8 = cpu.write8.bind(cpu)
  const read8 = cpu.read8.bind(cpu)
  cpu.write8 = (seg, off, v) => {
    const a = (seg << 4) + (off & 0xffff)
    if (a >= VRAM && a < VRAM + 0x10000) { vga.write(a - VRAM, v); return }
    write8(seg, off, v)
  }
  cpu.read8 = (seg, off) => {
    const a = (seg << 4) + (off & 0xffff)
    if (a >= VRAM && a < VRAM + 0x10000) return vga.read(a - VRAM)
    return read8(seg, off)
  }
  const read16 = cpu.read16.bind(cpu)
  cpu.read16 = (seg, off) => {
    const a = (seg << 4) + (off & 0xffff)
    if (a >= VRAM - 1 && a < VRAM + 0x10000) return cpu.read8(seg, off) | (cpu.read8(seg, off + 1) << 8)
    return read16(seg, off)
  }
  cpu.mem[0x463] = 0xd4; cpu.mem[0x464] = 0x03
  return vga
}

const readModule = (n) => readAsset(`${n}.RKO`)

/**
 * A real level on both sides, state = StartNewGame just before InitProcess.
 * @returns h: {emu (l2 harness), cpu, m (JS machine), w (JS world), emuVga, at, A, call, js...}
 */
export function levelPair(level, { lemmings = 60 } = {}) {
  const emu = createMachine()
  runSession(emu)
  runStartNewGame(emu, { level, lemmings })
  const { cpu } = emu
  const emuVga = hookEmuVga(cpu)
  const m = setupLevel({ readModule, readFile: readGameFile, level, lemmings })
  const w = createLevelWorld(m)
  w.vga = createVgaHw()
  const at = m.at
  const h = {
    level, emu, cpu, m, w, emuVga, at, A: at.VGA,
    r16: (o) => cpu.read16(SHARED_SEG, o),
    w16: (o, v) => cpu.write16(SHARED_SEG, o, v & 0xffff),
    r8: (o) => cpu.read8(SHARED_SEG, o),
    w8: (o, v) => cpu.write8(SHARED_SEG, o, v & 0xff),
    /** run an original routine: name in VGA (or [module, name]) */
    call(name, regs = {}, far = true) {
      const [mod, label] = Array.isArray(name) ? name : ['VGA', name]
      emu.call([mod, codeOffset(mod, label)], { far, regs })
      return cpu
    },
    /** emulator -> JS: memory and VGA state; both port logs cleared */
    sync() {
      m.mem.set(cpu.mem.subarray(0x10000, HI), 0x10000)
      w.vga.copyFrom(emuVga)
      emuVga.log.length = 0
      w.vga.log.length = 0
    },
    clearLogs() { emuVga.log.length = 0; w.vga.log.length = 0 },
    diffs(max = 8) {
      const out = []
      const a = cpu.mem
      const b = m.mem
      if (!Buffer.from(a.buffer, a.byteOffset + LO, HI - LO).equals(Buffer.from(b.buffer, b.byteOffset + LO, HI - LO))) {
        for (let i = LO; i < HI && out.length < max; i++) {
          if (a[i] !== b[i]) {
            const o = i - (SHARED_SEG << 4)
            const where = o >= 0 && o < 0x10000 ? `shared ${o.toString(16)}${o >= at.VGA && o < at.VGA + 0x5000 ? ` (VGA+${(o - at.VGA).toString(16)})` : ''}` : `lin ${i.toString(16)}`
            out.push(`${where}: emu ${a[i].toString(16)} js ${b[i].toString(16)}`)
          }
        }
      }
      const ev = emuVga
      const jv = w.vga
      for (let p = 0; p < 4 && out.length < max; p++) {
        const x = ev.planes[p]
        const y = jv.planes[p]
        if (Buffer.from(x.buffer, x.byteOffset, x.length).equals(Buffer.from(y.buffer, y.byteOffset, y.length))) continue
        for (let i = 0; i < 0x10000 && out.length < max; i++) if (x[i] !== y[i]) out.push(`VRAM plane ${p} +${i.toString(16)}: emu ${x[i].toString(16)} js ${y[i].toString(16)}`)
      }
      for (const k of ['seq', 'gc', 'attr', 'crtc', 'dac', 'latch']) {
        const x = ev[k].join(',')
        const y = jv[k].join(',')
        if (x !== y && out.length < max) out.push(`VGA ${k}: emu [${x.slice(0, 200)}] js [${y.slice(0, 200)}]`)
      }
      for (const k of ['seqIndex', 'gcIndex', 'attrIndex', 'attrFlip', 'crtcIndex', 'dacW', 'dacR']) {
        if (ev[k] !== jv[k] && out.length < max) out.push(`VGA ${k}: emu ${ev[k]} js ${jv[k]}`)
      }
      if (ev.log.length !== jv.log.length || fmtLog(ev.log) !== fmtLog(jv.log)) {
        let i = 0
        while (i < ev.log.length && i < jv.log.length && ev.log[i].join() === jv.log[i].join()) i++
        out.push(`ports differ at #${i} (emu ${ev.log.length}, js ${jv.log.length}): emu [${fmtLog(ev.log.slice(i, i + 6))}] js [${fmtLog(jv.log.slice(i, i + 6))}]`)
      }
      return out
    },
  }
  return h
}

/** the level's block pieces (ObjList sub-entries without 2000h, not the 8000h sentinel): offsets */
export function blockPieces(h) {
  const L = h.at.L2
  const out = []
  for (let si = L + 0x2cd1; si < h.r16(L + 0x3dd3); si = (si + h.r16(si + 2)) & 0xffff) {
    let p = si + 0x16
    for (let n = h.r16(si); n; n--, p += 8) {
      const f = h.r16(p + 4)
      if (!(f & 0x2000) && f !== 0x8000) out.push(p)
    }
    if (!h.r16(si + 2)) break
  }
  return out
}

/** offsets executed by the emulator in a module's code segment (from the decode cache) */
export function executedIn(cpu, seg, into = new Set()) {
  for (const key of cpu.cache.keys()) if (Math.floor(key / 0x10000) === seg) into.add(key & 0xffff)
  return into
}
