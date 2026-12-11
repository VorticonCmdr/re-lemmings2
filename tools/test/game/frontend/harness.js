/**
 * Differential harness for tools/src/game/frontend/: the ORIGINAL ColdStart (L2.RKO 0x0) running
 * in the emulator against the JS ColdStart generator, both fed the same scripted world.
 *
 * Emulator side - nothing of L2/LOAD/VGA is replaced except what is hardware or another module's
 * screen work:
 *  - `gal` (GAL.RKO) and `StartNewGame` are traps answering from the same script as the JS side's
 *    stubGal / fake level: an answer writes words into the parameter block and sets CF; a level
 *    writes TotalHome (both sides). Every gal/level entry is a comparison point (memory snapshot).
 *  - the retrace/PIT measurements (MeasureRetraceLength 0x27C4, MeasureDisplayLength 0x27F9,
 *    PitRestartCounter 0x282E, PitReadElapsed 0x284B) answer the HW model's tick counts; the
 *    retrace-status port 3DAh toggles bit 3 so the inline sync waits pass;
 *  - VGA.RKO runs for real with VRAM and ports behind a hw.js model (drawharness hookVga);
 *    DO_THE_ANIM is a trap (logged);
 *  - DOS: INT 21h file I/O over game/ plus a writable overlay (3Ch create, 40h write), 25h/35h on a
 *    vector table, 09h print, 06h/0Ch console input from a key queue, INT 25h the HW boot sector,
 *    F000:FFF5 the HW BIOS date; INT 33h the same mouse model as the JS side; INT 10h ignored;
 *    the dummy sound-driver entry (L2 477Eh) logs {ah, al}; a loaded STUB_DRIVER logs the same, or
 *    {ah, dx, cx, bx} for the FX driver's AH=0Eh (the digitized trigger's sample pointer).
 * JS side: createFrontend with stubGal, a fake playLevel, the same HW model and overlay.
 */
import { bindModules, SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { CpuError } from '../../../src/lib/x86/emu.js'
import { readAsset } from '../../testutil.js'
import { KernelMemory } from '../../../src/game/l2/memory.js'
import { readGameFile } from '../l2/harness.js'
import { hookVga } from '../vga/drawharness.js'
import { createVgaHw } from '../../../src/game/vga/hw.js'
import { createFrontend, stubGal, HW_DEFAULTS } from '../../../src/game/frontend/index.js'
import { memoryStorage } from '../../../src/game/frontend/storage.js'
import { FE, FE_CODE } from '../../../src/game/frontend/layout.js'
import { DRIVER_AL_SERVICES } from '../../../src/game/l2/sound.js'

export const readModule = (n) => readAsset(`${n}.RKO`)

class Stop extends Error {}

/** every emulator run of this process (instruction coverage: their decode caches) */
export const emuRuns = []

/** 11 BIOS date bytes (F000:FFF5) whose byte sum is 650 = the shipped L2.INI's Bios */
export const BIOS_DATE = Uint8Array.from([...'11/11/11'].map((c) => c.charCodeAt(0)).concat([0x0a, 0xfc, 0x00]))
/** a 512-byte boot sector whose first 24 words sum to 23087 = the shipped L2.INI's Boot */
export function bootSector(sum = 23087) {
  const b = new Uint8Array(512)
  b.set([0xeb, 0x3c, 0x90, ...[...'MSDOS5.0'].map((c) => c.charCodeAt(0)), 0x00, 0x02, 0x08])
  b[510] = 0x55; b[511] = 0xaa
  let s = 0
  for (let i = 0; i < 48; i += 2) s = (s + b[i] + (b[i + 1] << 8)) & 0xffff
  const fix = (sum - s) & 0xffff
  b[0x2e] = fix & 0xff; b[0x2f] = fix >> 8
  return b
}

export const HW = { ...HW_DEFAULTS, biosDate: BIOS_DATE, bootSector: bootSector() }

/**
 * A sound-driver file for both sides: `int 0F0h / iret` at offset 0 (the emulator logs the call
 * there and answers AH=0, init, with AH=1 - what the JS side's default driverInit returns), padded.
 */
export const STUB_DRIVER = (() => { const b = new Uint8Array(0x40); b.set([0xcd, 0xf0, 0xcf]); return b })()

/** applies a stub answer to memory through an accessor */
function applyAnswer(a, w16, w8, es, di, wl) {
  for (const [o, v] of Object.entries(a.l2 ?? {})) {
    if (Array.isArray(v)) v.forEach((x, i) => wl(Number(o) + 2 * i, x))
    else wl(Number(o), v)
  }
  for (const [o, v] of Object.entries(a.words ?? {})) w16(es, (di + Number(o)) & 0xffff, v)
  for (const [o, bs] of Object.entries(a.bytes ?? {})) bs.forEach((b, i) => w8(es, (di + Number(o) + i) & 0xffff, b))
}

const L2_NEAR = { MeasureRetraceLength: 0x27c4, MeasureDisplayLength: 0x27f9, PitRestartCounter: 0x282e, PitReadElapsed: 0x284b }

/**
 * Runs the original ColdStart to its retf with `script` = [{gal answer} | {level: {home}}] and
 * the overlay files. Returns {snaps, files, driverLog, vgaLog, int33Log, prints, cpu, machine}.
 */
export function runOriginal({ script, files = {}, hw = HW, keys = [], snap = true, maxSteps = 2_000_000_000, trace, ems }) {
  const machine = bindModules({ readModule })
  const cpu = machine.cpu
  // L2 instructions executed (the decode cache, kept across the emulator's cache flushes)
  const hits = new Set()
  const l2cs = machine.modules.L2.codeSeg
  const collect = () => { for (const k of cpu.cache.keys()) if (Math.floor(k / 0x10000) === l2cs) hits.add(k & 0xffff) }
  const flush = cpu.flushCache.bind(cpu)
  cpu.flushCache = () => { collect(); flush() }
  emuRuns.push({ hits, collect })
  const kmem = new KernelMemory(machine.heapSeg)
  kmem.install(machine)
  if (ems) kmem.enableEms({ mem: cpu.mem, ...(ems === true ? {} : ems) })
  const S = SHARED_SEG
  const l2 = machine.modules.L2
  const l2seg = l2.codeSeg
  const L = (o) => (l2.sharedBase + o) & 0xffff
  const overlay = memoryStorage(files)
  const readDos = (name) => overlay.read(name) ?? readGameFile(name)
  const vgaHw = createVgaHw()
  hookVga(cpu, vgaHw)
  let toggle = 0
  const portIn = cpu.onPortIn
  cpu.onPortIn = (port, size) => {
    if (port === 0x3da) { toggle ^= 8; return 0xf7 | toggle }
    return portIn(port, size)
  }
  // BIOS date
  hw.biosDate.forEach((b, i) => cpu.write8(0xf000, 0xfff5 + i, b))
  const ivt = new Map(Object.entries(hw.vectors).map(([n, v]) => [Number(n), { ...v }]))
  const handles = new Map()
  let nextHandle = 5
  const keyQueue = [...keys]
  const prints = []
  const driverLog = []
  const vgaLog = []
  const int33Log = []
  const cstr = (seg, off) => { let s = ''; for (let o = off; cpu.read8(seg, o); o++) s += String.fromCharCode(cpu.read8(seg, o)); return s }
  cpu.onInt = (n, c) => {
    if (n === 0x21) {
      switch (c.ah) {
        case 0x3d: {
          const name = cstr(c.ds, c.dx)
          const data = readDos(name)
          if (!data) { c.ax = 2; c.cf = 1; return true }
          const h = nextHandle++
          handles.set(h, { name, data, pos: 0 })
          c.ax = h; c.cf = 0; return true
        }
        case 0x3c: {
          const name = cstr(c.ds, c.dx)
          const h = nextHandle++
          handles.set(h, { name, data: new Uint8Array(0), pos: 0, write: true })
          c.ax = h; c.cf = 0; return true
        }
        case 0x40: {
          const f = handles.get(c.bx)
          const out = new Uint8Array(c.cx)
          for (let i = 0; i < c.cx; i++) out[i] = cpu.mem[(c.ds << 4) + c.dx + i]
          const d = new Uint8Array(f.data.length + out.length); d.set(f.data); d.set(out, f.data.length)
          f.data = d; f.pos = d.length
          c.ax = c.cx; c.cf = 0; return true
        }
        case 0x3f: {
          const f = handles.get(c.bx)
          if (!f) { c.ax = 6; c.cf = 1; return true }
          const k = Math.min(c.cx, f.data.length - f.pos)
          cpu.mem.set(f.data.subarray(f.pos, f.pos + k), (c.ds << 4) + c.dx)
          f.pos += k; c.ax = k; c.cf = 0; return true
        }
        case 0x42: {
          const f = handles.get(c.bx)
          f.pos = [0, f.pos, f.data.length][c.al] + (((c.cx << 16) | c.dx) >>> 0)
          c.dx = f.pos >>> 16; c.ax = f.pos & 0xffff; c.cf = 0; return true
        }
        case 0x3e: {
          const f = handles.get(c.bx)
          if (f?.write) overlay.write(f.name, f.data)
          handles.delete(c.bx); c.cf = 0; return true
        }
        case 0x25: ivt.set(c.al, { off: c.dx, seg: c.ds }); return true
        case 0x35: { const v = ivt.get(c.al) ?? { off: 0, seg: 0 }; c.es = v.seg; c.bx = v.off; return true }
        case 0x09: { let s = ''; for (let o = c.dx; cpu.read8(c.ds, o) !== 0x24; o++) s += String.fromCharCode(cpu.read8(c.ds, o)); prints.push(s.replace(/\r\n$/, '')); return true }
        case 0x0c: keyQueue.length = 0; c.ah = c.al; // falls into the AL function (06h)
        // eslint-disable-next-line no-fallthrough
        case 0x06: {
          if (keyQueue.length) { c.al = keyQueue.shift(); c.zf = 0 } else { c.al = 0; c.zf = 1 }
          return true
        }
        default: throw new CpuError(`INT 21h AH=${c.ah.toString(16)} not supported`)
      }
    }
    if (n === 0x25) {
      hw.bootSector.forEach((b, i) => cpu.write8(c.ds, (c.bx + i) & 0xffff, b))
      c.push(c.flags & ~1) // INT 25h leaves the flags on the stack
      c.cf = 0
      return true
    }
    if (n === 0x33) {
      int33Log.push({ ax: c.ax, ...(c.ax === 0 || c.ax === 3 ? {} : { cx: c.cx, dx: c.dx }) })
      if (c.ax === 0) { c.ax = 0xffff; c.bx = 2 } else if (c.ax === 3) { c.cx = 320; c.dx = 200; c.bx = 0 }
      return true
    }
    if (n === 0x10) return true
    if (n === 0xf0) { // STUB_DRIVER: a loaded sound driver's entry
      // the FX driver's AH=0Eh (digitized trigger): CX:BX -> the sample's VOC file, DX = repeat/rate
      const fxSeg = cpu.read16(S, L(FE.FxDriver + 2))
      if (c.ah === 0x0e && c.sr[1] === fxSeg && cpu.read16(S, L(FE.FxHandle)) !== 0) driverLog.push({ ah: c.ah, dx: c.dx, cx: c.cx, bx: c.bx })
      else driverLog.push(DRIVER_AL_SERVICES.has(c.ah) ? { ah: c.ah, al: c.al } : { ah: c.ah })
      if (c.ah === 0) c.ah = 1
      return true
    }
    return false
  }
  for (const [name, off] of Object.entries(L2_NEAR)) {
    cpu.addTrap(l2seg, off, (c) => {
      if (name === 'MeasureRetraceLength') c.cx = hw.retraceTicks
      else if (name === 'MeasureDisplayLength') c.cx = hw.displayTicks
      else if (name === 'PitReadElapsed') c.cx = hw.overheadTicks
    }, 'near')
  }
  cpu.addTrap(l2seg, FE_CODE.DummyDriverEntry, (c) => { driverLog.push(DRIVER_AL_SERVICES.has(c.ah) ? { ah: c.ah, al: c.al } : { ah: c.ah }) }, 'iret')
  const eh = machine.sym('ErrorHandler')
  cpu.addTrap(eh.seg, eh.off, (c) => { throw new CpuError(`ErrorHandler AX=${c.ax.toString(16)}`) })
  for (const n of ['DO_THE_ANIM']) {
    const t = machine.sym(n)
    // DO_THE_ANIM (VGA 0x4AF7) is retf 4 (ES:DI pushed): logged, not run (its frames are VGA's work)
    cpu.addTrap(t.seg, t.off, (c) => {
      vgaLog.push(n)
      c.ip = c.pop(); c.sr[1] = c.pop(); c.sp = (c.sp + 4) & 0xffff
    }, 'none')
  }
  const snaps = []
  const takeSnap = (what) => { trace?.push(`${what} @${cpu.steps}`); if (snap) snaps.push({ what, mem: cpu.mem.slice((S << 4) + 0x1000, 0xa0000) }) }
  const queue = [...script]
  const g = machine.sym('gal')
  cpu.addTrap(g.seg, g.off, (c) => {
    takeSnap(`gal ${c.ax.toString(16)}`)
    const a = queue.shift()
    if (!a || a.level) throw new Stop(`gal ${c.ax.toString(16)}: no answer`)
    if (a.script !== undefined && a.script !== c.ax) throw new Error(`emu: expected script ${a.script}, got ${c.ax}`)
    applyAnswer(a, (s, o, v) => cpu.write16(s, o, v), (s, o, v) => cpu.write8(s, o, v), c.es, c.di, (o, v) => cpu.write16(S, L(o), v))
    for (const p of a.pubs ?? []) {
      keyQueue.push(...(p.keys ?? []))
      const saved = { ...Object.fromEntries(['ax', 'bx', 'cx', 'dx', 'si', 'di', 'bp', 'es', 'ds'].map((r) => [r, c[r]])), flags: c.flags }
      const t = machine.sym(p.name)
      cpu.call(t.seg, t.off, { regs: { ds: S, si: L(FE.GALData + p.si) } })
      for (const [r, v] of Object.entries(saved)) if (r === 'flags') c.flags = v; else c[r] = v
    }
    c.cf = a.cf ? 1 : 0
  })
  cpu.addTrap(l2seg, FE_CODE.StartNewGame, (c) => {
    takeSnap('level')
    const a = queue.shift()
    if (!a?.level) throw new Stop('StartNewGame: no level answer')
    cpu.write16(S, machine.sym('TotalHome').off, a.level.home ?? 0)
  })
  let end = 'exit'
  try {
    machine.call('ColdStart', { maxSteps })
  } catch (e) {
    if (!(e instanceof Stop)) throw e
    end = e.message
  }
  takeSnap('end')
  const vectors = Object.fromEntries([8, 9, 0x33].map((n) => [n, ivt.get(n)]))
  return { snaps, end, files: overlay, driverLog, vgaLog, int33Log, prints, cpu, machine, vgaHw, L, vectors }
}

/** the JS side with the same world; returns the same shape */
export function runJs({ script, files = {}, hw = HW, keys = [], snap = true, ems }) {
  const overlay = memoryStorage(files)
  const snaps = []
  let fe = null
  const takeSnap = (what) => { if (snap) snaps.push({ what, mem: fe.m.mem.slice((SHARED_SEG << 4) + 0x1000, 0xa0000) }) }
  const queue = [...script]
  const galStub = () => function* (regs) {
    takeSnap(`gal ${regs.ax.toString(16)}`)
    const a = queue.shift()
    if (!a || a.level) throw new Stop(`gal ${regs.ax.toString(16)}: no answer`)
    if (a.script !== undefined && a.script !== regs.ax) throw new Error(`js: expected script ${a.script}, got ${regs.ax}`)
    yield { mode: 'gal', script: regs.ax }
    applyAnswer(a, (s, o, v) => fe.m.w16(s, o, v), (s, o, v) => fe.m.w8(s, o, v), regs.es, regs.di, (o, v) => fe.m.ws16(fe.m.L(o), v))
    for (const p of a.pubs ?? []) {
      fe.queueKeys(p.keys ?? [])
      fe.publics[p.name.toLowerCase()]({ ds: fe.m.S, si: fe.m.L(FE.GALData + p.si) })
    }
    return { cf: a.cf ? 1 : 0 }
  }
  const f = createFrontend({ readModule, readFile: readGameFile, storage: overlay, gal: galStub, hw, ems })
  fe = f.fe
  fe.playLevel = function* () {
    takeSnap('level')
    const a = queue.shift()
    if (!a?.level) throw new Stop('StartNewGame: no level answer')
    yield { mode: 'level' }
    fe.m.ws16(fe.m.at.TotalHome, a.level.home ?? 0)
  }
  const vgaLog = []
  fe.doTheAnim = function* () { vgaLog.push('DO_THE_ANIM'); yield { mode: 'anim' } }
  let end = 'exit'
  try {
    for (let i = 0; i < 100000; i++) { const r = f.step(i === 0 ? { chars: keys } : {}); if (r.done) break }
  } catch (e) {
    if (!(e instanceof Stop)) throw e
    end = e.message
  }
  takeSnap('end')
  const vectors = Object.fromEntries([8, 9, 0x33].map((n) => [n, fe.getVector(n)]))
  return { vgaHw: fe.vgaHw, vectors, snaps, end, files: overlay, driverLog: fe.driverLog.map(({ drv, sample, ...r }) => r), vgaLog, int33Log: fe.int33Log, prints: fe.events.filter((e) => e.startsWith('print ')).map((e) => e.slice(6)), fe, f }
}


/** byte ranges (shared offsets) left out of the comparison: LOAD.RKO's chunk (file-cache scratch) */
export function excluded(machine) {
  const load = machine.modules.LOAD
  return [[load.sharedBase, load.sharedBase + load.sharedSize]]
}

/** first differences between two snapshots (linear addresses from 1000:1000) */
export function diffSnap(a, b, skip, max = 8) {
  const out = []
  const base = (SHARED_SEG << 4) + 0x1000
  if (Buffer.from(a.buffer, a.byteOffset, a.length).equals(Buffer.from(b.buffer, b.byteOffset, b.length))) return out
  for (let i = 0; i < a.length && out.length < max; i++) {
    if (a[i] === b[i]) continue
    const lin = base + i
    const off = lin - (SHARED_SEG << 4)
    if (off < 0x10000 && skip.some(([x, y]) => off >= x && off < y)) continue
    out.push(`${off < 0x10000 ? `shared ${off.toString(16)}` : `${(lin >> 4).toString(16)}:${(lin & 15).toString(16)}`} emu=${a[i].toString(16)} js=${b[i].toString(16)}`)
  }
  return out
}

/** runs both sides and compares every snapshot; returns {emu, js, diffs: [{what, diff}]} */
export function runBoth(opts) {
  const emu = runOriginal(opts)
  const js = runJs(opts)
  const skip = excluded(emu.machine)
  const diffs = []
  const n = Math.max(emu.snaps.length, js.snaps.length)
  for (let i = 0; i < n; i++) {
    const a = emu.snaps[i]
    const b = js.snaps[i]
    if (!a || !b || a.what !== b.what) { diffs.push({ what: `${a?.what} vs ${b?.what}`, diff: ['sequence differs'] }); break }
    const d = diffSnap(a.mem, b.mem, skip)
    if (d.length) diffs.push({ what: `#${i} ${a.what}`, diff: d })
  }
  return { emu, js, diffs }
}

export { FE }
