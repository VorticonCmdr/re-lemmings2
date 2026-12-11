/**
 * Differential harness for tools/src/game/gal/runtime.js: the ORIGINAL `gal` export (GAL.RKO with
 * the real BOBS256/LOAD/VGA/L2 code around it) in the emulator vs the JS session, tick by tick.
 *
 * Shared models, one instance per side: kernel memory (l2/memory.js), DOS (runtime.js createDos:
 * files, vectors, console queue), the mouse driver (createMouse), the VGA (vga/hw.js; the
 * emulator's A000h and port I/O are routed into it, port 60h answers the injected scan code).
 * Timer: the emulator's four busy-wait loops (RenderFrame 0x1538/0x1545, the VM's 0xF54/0xFA6)
 * are trapped - each spin runs one tick: the input for that tick (mouse state; key events
 * through the INT 09h vector, i.e. GAL's KeyboardISR via a `pushf / call far` thunk, or the
 * BIOS model), then L2's real TimerISR (same thunk; it calls GAL's VBlankISR through the
 * SetVBInterrupt pointer). A scheduler pass that ends without having waited (0x43F) counts
 * towards `passesPerTick`, as in the JS runtime. The music/intro drivers and the old INT 08h
 * handler are iret traps (logged).
 *
 * Named calls other than fanfare/introplayfx: the JS side runs the ORIGINAL L2 routine on its
 * own memory through a second emulator CPU (`publicsOracle`), so the rest of the runtime is
 * still compared exactly - or, with `fePublics`, the frontend's transcriptions
 * (frontend/publics.js; setjoyvalue stays the oracle: the port has no game port). The kernel's
 * CheckPublic is a model on both sides (the emulator's kernel stub; SCRIPT_PUBLIC_CX, checked
 * against the real L2.EXE in checkpublic.test.js). `sb`: Sound Blaster effects - SBLAST.VOC's bank
 * in EMS and a staging buffer on both sides (l2/sound.js loadSampleBank), an FX driver trap, so
 * FanFare/IntroPlayFX take the digitized path. The CX at GalOp_CallNamed's 0x7D2 (after the call)
 * is recorded on both sides (`emuCallNamedCX` / `jsCallNamedCX`).
 *
 * Compared at the start of every tick: memory (conventional memory above the kernel stack, minus
 * LOAD.RKO's file-layer chunk and TimerISR's saved SS:SP + private stack), the VGA planes and
 * registers, and the port log since the previous tick - as FNV hashes; on the first mismatch the
 * case is re-run to that tick for a readable diff.
 */
import { bindModules, SHARED_SEG, KERNEL_SP } from '../../../src/lib/x86/bind.js'
import { readAsset } from '../../testutil.js'
import { deflateSync } from 'node:zlib'
import { KernelMemory } from '../../../src/game/l2/memory.js'
import { createSetupMachine } from '../../../src/game/l2/machine.js'
import { createVgaHw } from '../../../src/game/vga/hw.js'
import { readGameFile } from '../l2/harness.js'
import { DRIVER_AL_SERVICES, loadSampleBank } from '../../../src/game/l2/sound.js'
import { CreateSmallMap, GetInput, SetSensitivity } from '../../../src/game/frontend/publics.js'
import { GalDivideError } from '../../../src/game/gal/vm.js'
import {
  createGalRuntime, galSession, createDos, createMouse, keyboardIrq, biosKey, timerTick,
  GV, GAL_RT_CODE, L2RT, PUBLICS_SEG, SCRIPT_PUBLICS, SCRIPT_PUBLIC_CX,
} from '../../../src/game/gal/runtime.js'

export const readModule = (n) => readAsset(`${n}.RKO`)
const VRAM = 0xa0000
const DRIVER_SEG = 0x0500
const THUNK_SEG = 0x0510
const L2_TIMER_ISR = 0x26b0
/** L2-chunk ranges the JS side does not reproduce: TimerISR's saved SS:SP and private stack */
const L2_NOT_REPRODUCED = [[0x4958, 0x4b5a - 0x4958]]

class StopAt extends Error {}

/** route a Cpu's A000h accesses and ports into a hw model; port 60h answers `state.scan` */
function hookVga(cpu, hw, state) {
  cpu.onPortOut = (port, value, size) => hw.out(port, value, size)
  cpu.onPortIn = (port, size) => {
    if ((port & 0xffff) === 0x60) { hw.log.push(['in', 0x60, size]); return state.scan }
    if ((port & 0xffff) === 0x201) { hw.log.push(['in', 0x201, size]); return state.joy ?? 0xff }
    return hw.in(port, size)
  }
  const write8 = cpu.write8.bind(cpu)
  const read8 = cpu.read8.bind(cpu)
  const read16 = cpu.read16.bind(cpu)
  cpu.write8 = (seg, off, v) => {
    const a = (seg << 4) + (off & 0xffff)
    if (a >= VRAM && a < VRAM + 0x10000) { hw.write(a - VRAM, v); return }
    write8(seg, off, v)
  }
  cpu.read8 = (seg, off) => {
    const a = (seg << 4) + (off & 0xffff)
    if (a >= VRAM && a < VRAM + 0x10000) return hw.read(a - VRAM)
    return read8(seg, off)
  }
  cpu.read16 = (seg, off) => {
    const a = (seg << 4) + (off & 0xffff)
    if (a >= VRAM - 1 && a < VRAM + 0x10000) return cpu.read8(seg, off) | (cpu.read8(seg, off + 1) << 8)
    return read16(seg, off)
  }
}

/** INT 21h / 33h / 10h / 0 through the shared models */
function hookInts(cpu, dos, mouse) {
  const cstr = (seg, off) => { let s = ''; for (let k = 0; k < 128; k++) { const c = cpu.mem[(seg << 4) + ((off + k) & 0xffff)]; if (!c) break; s += String.fromCharCode(c) } return s }
  cpu.onInt = (n, c) => {
    if (n === 0x21) {
      const r = dos.int21(cpu.mem, { ah: c.ah, al: c.al, bx: c.bx, cx: c.cx, dx: c.dx, ds: c.ds, name: c.ah === 0x3d ? cstr(c.ds, c.dx) : undefined })
      for (const k of ['ax', 'bx', 'dx', 'es']) if (r[k] !== undefined) c[k] = r[k]
      if (r.al !== undefined) c.al = r.al
      if (r.cf !== undefined) c.cf = r.cf
      if (r.zf !== undefined) c.zf = r.zf
      return true
    }
    if (n === 0x33) { const r = mouse.int33({ ax: c.ax, bx: c.bx, cx: c.cx, dx: c.dx }); for (const k of ['bx', 'cx', 'dx']) if (r[k] !== undefined) c[k] = r[k]; return true }
    if (n === 0x10 || n === 0x16) return true
    if (n === 0) throw new GalDivideError('INT 0 (emulator)')
    return false
  }
}

/** the pre-gal() state L2 leaves (both sides): sound pointers, INI values, timer vars, video mode */
function prepare(w16, l2, bios, { soundFX = 1, mono = 0 } = {}) {
  const L = (o) => (l2 + o) & 0xffff
  w16(bios + 2, 0x3d4) // VGA.RKO BIOS record: the CRTC port (InitVGA)
  w16(L(0x5d24), 0); w16(L(0x5d26), DRIVER_SEG) // music driver
  w16(L(0x5d3e), 0x20); w16(L(0x5d40), DRIVER_SEG) // intro driver
  w16(L(0x493e), 0x10); w16(L(0x4940), DRIVER_SEG) // old INT 08h
  w16(L(L2RT.IniSoundFX), soundFX)
  w16(L(L2RT.MonoFlag), mono)
  w16(L(L2RT.TimerTick), 0)
}

/** a driver call as both sides log it (the FX driver's AH=0Eh: CX:BX -> the sample, DX) */
function driverEntry(drv, c) {
  if (drv === 'fx' && c.ah === 0x0e) return { drv, ah: c.ah, dx: c.dx, cx: c.cx, bx: c.bx }
  return DRIVER_AL_SERVICES.has(c.ah) ? { drv, ah: c.ah, al: c.al } : { drv, ah: c.ah }
}

/** an FX driver (LoadSoundDrivers' result with FXName = SBLAST.BIN): handle != 0, entry = the fx trap */
function prepareFx(w16, l2) {
  const L = (o) => (l2 + o) & 0xffff
  w16(L(0x5d2c), 0x8888) // FxHandle (only tested for 0)
  w16(L(0x5d2e), 0x30); w16(L(0x5d30), DRIVER_SEG)
}

/**
 * The frontend's transcriptions (frontend/publics.js) on the runtime's machine: `fe` wired to the
 * runtime's DOS (vectors, console keys), mouse, VGA models and driver log.
 */
export function frontendFe(m, rt) {
  return {
    m,
    driverLog: rt.driverLog,
    readFile: m.readFile,
    int33: (r) => rt.mouse.int33(r),
    getVector: (n) => { const v = rt.dos.vectors.get(n) ?? { seg: 0, off: 0 }; return { seg: v.seg, off: v.off } },
    setVector: (n, v) => { rt.dos.vectors.set(n, { seg: v.seg & 0xffff, off: v.off & 0xffff }) },
    dosKey: () => { const k = rt.dos.keyQueue.shift(); return k === undefined ? null : k & 0xff },
    flushDosKeys: () => { rt.dos.keyQueue.length = 0 },
    vga: {
      SetVGACols: ({ cx, bytes }) => {
        const n = ((cx & 0xff) || 0x100) * 3
        rt.hw.out(0x3c8, (cx >> 8) & 0xff, 1)
        for (let i = 0; i < n; i++) rt.hw.out(0x3c9, bytes[i] ?? 0, 1)
      },
    },
  }
}
function frontendPublics(m, rt) {
  const fe = frontendFe(m, rt)
  return {
    createsmallmap: (_rt, r) => CreateSmallMap(fe, r),
    getinput: (_rt, r) => GetInput(fe, r),
    setsensitivity: (_rt, r) => SetSensitivity(fe, r),
  }
}

/** mode 13h + VGA.RKO GALSetMode, run on the emulator; the JS model copies the result */
function videoMode(h) {
  const { cpu, hw } = h
  // mode 13h as the BIOS leaves it (the registers the models keep)
  hw.out(0x3c4, 0x0e04, 2); hw.out(0x3c4, 0x0f02, 2)
  hw.out(0x3ce, 0x4005, 2); hw.out(0x3ce, 0x0506, 2)
  hw.out(0x3d4, 0x4014, 2); hw.out(0x3d4, 0xa317, 2); hw.out(0x3d4, 0x2813, 2)
  hw.out(0x3d4, 0x000c, 2); hw.out(0x3d4, 0x000d, 2)
  hw.out(0x3d4, 0xff18, 2); hw.out(0x3d4, 0x1f07, 2); hw.out(0x3d4, 0x4109, 2)
  hw.in(0x3da); hw.out(0x3c0, 0x30); hw.out(0x3c0, 0x41); hw.out(0x3c0, 0x33); hw.out(0x3c0, 0)
  const t = h.machine.sym('GALSetMode')
  cpu.set({ ds: SHARED_SEG, es: SHARED_SEG, ss: SHARED_SEG, sp: KERNEL_SP })
  cpu.call(t.seg, t.off, { maxSteps: 10_000_000 })
  hw.log.length = 0
}

const fnv = (h, v) => Math.imul(h ^ v, 0x01000193) >>> 0
function hashBytes(h, a, from, to) {
  let i = from
  for (; i + 4 <= to; i += 4) h = fnv(h, a[i] | (a[i + 1] << 8) | (a[i + 2] << 16) | (a[i + 3] << 24))
  for (; i < to; i++) h = fnv(h, a[i])
  return h
}
function hashHw(hw) {
  let h = 0x811c9dc5
  for (const p of hw.planes) h = hashBytes(h, p, 0, p.length)
  for (const r of [hw.seq, hw.gc, hw.attr, hw.crtc, hw.dac, hw.latch]) h = hashBytes(h, r, 0, r.length)
  for (const v of [hw.seqIndex, hw.gcIndex, hw.attrIndex, hw.attrFlip, hw.crtcIndex, hw.dacW, hw.dacR]) h = fnv(h, v)
  for (const e of hw.log) for (const v of e) h = fnv(h, typeof v === 'string' ? v.charCodeAt(0) : v)
  return h
}

/**
 * One side's input for tick n -> {mouse: {x, y, buttons} (driver units), keys: [scan...]}.
 * Applied the same way on both sides by `deliver`.
 */
function deliver(side, input, n) {
  const inp = input?.(n)
  if (!inp) return
  if (inp.mouse) side.mouse.set(inp.mouse)
  for (const k of inp.keys ?? []) side.key(k)
}

/**
 * A pair: the emulator machine and the JS machine/runtime, fresh, same state.
 * @param {object} o  passesPerTick, soundFX
 */
export function createPair({ passesPerTick = 16, soundFX = 1, mono = 0, joy = 0xff, fePublics = false, sb = false } = {}) {
  // ---- emulator
  const machine = bindModules({ readModule })
  const cpu = machine.cpu
  const emuKmem = new KernelMemory(machine.heapSeg)
  emuKmem.install(machine)
  const emuHw = createVgaHw()
  const emu = { joy, machine, cpu, hw: emuHw, dos: createDos(readGameFile), mouse: createMouse(), scan: 0, driverLog: [], ticks: 0, passes: 0 }
  hookVga(cpu, emuHw, emu)
  hookInts(cpu, emu.dos, emu.mouse)
  cpu.mem[0x463] = 0xd4; cpu.mem[0x464] = 0x03
  const l2 = machine.modules.L2.sharedBase
  const galSeg = machine.modules.GAL.codeSeg
  const l2seg = machine.modules.L2.codeSeg
  for (const [off, drv] of [[0, 'music'], [0x20, 'intro'], [0x30, 'fx']]) cpu.addTrap(DRIVER_SEG, off, (c) => { emu.driverLog.push(driverEntry(drv, c)) }, 'iret')
  cpu.addTrap(DRIVER_SEG, 0x10, () => {}, 'iret') // old INT 08h
  const thunk = (off, seg, target) => cpu.load(THUNK_SEG, off, Uint8Array.from([0x9c, 0x9a, target & 0xff, target >> 8, seg & 0xff, seg >> 8, 0xcb]))
  thunk(0, l2seg, L2_TIMER_ISR)
  thunk(0x10, galSeg, GAL_RT_CODE.KeyboardISR)
  const errorHandler = machine.sym('ErrorHandler')
  cpu.addTrap(errorHandler.seg, errorHandler.off, () => { throw new Error('ErrorHandler (emulator)') })
  machine.kernel.CheckPublic = (c) => {
    let name = ''
    for (let k = 0; k < 64; k++) { const ch = cpu.mem[(c.ds << 4) + ((c.si + k) & 0xffff)]; if (!ch) break; name += String.fromCharCode(ch) }
    const names = Object.keys(SCRIPT_PUBLICS)
    const i = names.indexOf(name.toLowerCase())
    if (i < 0) { c.cf = 1; c.cx = 0; return }
    cpu.write16(PUBLICS_SEG, 8 * i, SCRIPT_PUBLICS[names[i]])
    cpu.write16(PUBLICS_SEG, 8 * i + 2, l2seg)
    c.es = PUBLICS_SEG; c.di = 8 * i; c.cf = 0; c.cx = SCRIPT_PUBLIC_CX[names[i]]
  }
  const isr = (off) => {
    const saved = cpu.regs()
    const savedStop = cpu.stop
    cpu.stop = null
    try { cpu.call(THUNK_SEG, off, { maxSteps: 50_000_000 }) } finally { cpu.set(saved); cpu.stop = savedStop }
  }
  emu.key = (k) => {
    emu.scan = k & 0xff
    const v = emu.dos.vectors.get(9)
    if (v && v.seg === galSeg && v.off === GAL_RT_CODE.KeyboardISR) isr(0x10)
    else if (!v || (v.seg | v.off) === 0) biosKey(emu.dos, cpu.mem, (SHARED_SEG << 4) + machine.modules.GAL.sharedBase + GV.ScanToAscii, k)
    else throw new Error(`INT 09h vector ${v.seg.toString(16)}:${v.off.toString(16)}`)
  }
  prepare((o, v) => cpu.write16(SHARED_SEG, o, v), l2, machine.sym('BIOS').off, { soundFX, mono })
  if (sb) {
    emuKmem.enableEms({ mem: cpu.mem })
    const mm = { kmem: emuKmem, mem: cpu.mem, L: (o) => (l2 + o) & 0xffff, ws8: (o, v) => cpu.write8(SHARED_SEG, o, v), ws16: (o, v) => cpu.write16(SHARED_SEG, o, v) }
    if (!loadSampleBank(mm, readGameFile('music\\sblast.voc'))) throw new Error('sample bank (emu)')
    prepareFx((o, v) => cpu.write16(SHARED_SEG, o, v), l2)
  }

  // ---- JS
  const m = createSetupMachine({ readModule, readFile: readGameFile })
  for (const n of Object.keys(m.codeSeg)) if (m.codeSeg[n] !== machine.modules[n].codeSeg) throw new Error(`code segment mismatch ${n}`)
  if (m.heapSeg !== machine.heapSeg) throw new Error('heap mismatch')
  const jsHw = createVgaHw()
  if (sb) {
    if (!loadSampleBank(m, readGameFile('music\\sblast.voc'))) throw new Error('sample bank (js)')
    prepareFx((o, v) => m.ws16(o, v), l2)
  }
  const rt = createGalRuntime(m, { hw: jsHw, passesPerTick })
  rt.joy = joy // game port 201h for SetJoyValue (the publics oracle reads it)
  const oracle = publicsOracle(m, rt)
  rt.publics = { ...oracle.publics, ...rt.publics, ...(fePublics ? frontendPublics(m, rt) : {}) }
  const js = { m, rt, hw: jsHw, mouse: rt.mouse, key: (k) => keyboardIrq(rt, k), driverLog: rt.driverLog }

  const pair = { emu, js, l2, galSeg, passesPerTick, machine, cpu }
  pair.videoMode = () => {
    videoMode({ cpu, machine, hw: emuHw })
    m.mem.set(cpu.mem.subarray(0, VRAM))
    jsHw.copyFrom(emuHw)
    jsHw.log.length = 0
  }
  pair.hashMem = (mem) => hashMemory(pair, mem)
  /**
   * ColdStart's session part (L2 AllocMemoryTable(0), LoadGlobalSpriteFiles, AllocMemoryTable(1),
   * InitVGA, FreeMemoryTable(1)) - the buffers CreateSmallMap/DrawSmallLevel draw through - run
   * as original code on both sides (JS: the publics oracle CPU on the JS memory).
   */
  pair.session = () => {
    const steps = [[0x1168, { ax: 0 }, false], [0x1b36, {}, false], [0x1168, { ax: 1 }, false], ['InitVGA', {}, true], [0x11f2, { ax: 1 }, false]]
    for (const [t, regs, far] of steps) {
      const run = (c, mach) => {
        const tgt = typeof t === 'string' ? mach.sym(t) : { seg: mach.modules.L2.codeSeg, off: t }
        c.set({ ax: 0, bx: 0, cx: 0, dx: 0, si: 0, di: 0, bp: 0, ...regs, ds: SHARED_SEG, es: SHARED_SEG, ss: SHARED_SEG, sp: KERNEL_SP })
        c.call(tgt.seg, tgt.off, { far, maxSteps: 400_000_000 })
      }
      run(cpu, machine)
      run(oracle.cpu, oracle.mach)
    }
  }
  return pair
}

function skipRanges(pair) {
  const sb = SHARED_SEG << 4
  const load = pair.machine.modules.LOAD
  const r = [[0, sb + 0x1000], [sb + load.sharedBase, sb + load.sharedBase + load.sharedSize]]
  for (const [o, n] of L2_NOT_REPRODUCED) r.push([sb + pair.l2 + o, sb + pair.l2 + o + n])
  return r.sort((a, b) => a[0] - b[0])
}
function hashMemory(pair, mem) {
  let h = 0x811c9dc5
  let from = 0
  for (const [a, b] of skipRanges(pair)) { if (a > from) h = hashBytes(h, mem, from, a); from = Math.max(from, b) }
  return hashBytes(h, mem, from, VRAM)
}

/** first differing bytes of the two memories (compared ranges only) */
export function diffMem(pair, max = 8) {
  const a = pair.cpu.mem
  const b = pair.js.m.mem
  const out = []
  let from = 0
  const ranges = []
  for (const [x, y] of skipRanges(pair)) { if (x > from) ranges.push([from, x]); from = Math.max(from, y) }
  ranges.push([from, VRAM])
  const bases = Object.entries(pair.machine.modules).map(([n, md]) => [n, md.sharedBase, md.sharedSize])
  for (const [x, y] of ranges) {
    for (let i = x; i < y && out.length < max; i++) {
      if (a[i] === b[i]) continue
      let where = `${(i >> 4).toString(16)}:${(i & 15).toString(16)}`
      if ((i >> 16) === 1) { const o = i & 0xffff; const bb = bases.find(([, s, z]) => z && o >= s && o < s + z); if (bb) where = `shared ${o.toString(16)} (${bb[0]}+${(o - bb[1]).toString(16)})` }
      out.push(`${where} emu=${a[i].toString(16)} js=${b[i].toString(16)}`)
    }
  }
  return out
}

/** first VGA differences */
export function diffHw(a, b, max = 8) {
  const out = []
  for (let p = 0; p < 4; p++) for (let i = 0; i < 0x10000 && out.length < max; i++) if (a.planes[p][i] !== b.planes[p][i]) out.push(`plane ${p} ${i.toString(16)} emu=${a.planes[p][i]} js=${b.planes[p][i]}`)
  for (const k of ['seq', 'gc', 'attr', 'crtc', 'dac', 'latch']) for (let i = 0; i < a[k].length && out.length < max; i++) if (a[k][i] !== b[k][i]) out.push(`${k}[${i.toString(16)}] emu=${a[k][i]} js=${b[k][i]}`)
  for (const k of ['seqIndex', 'gcIndex', 'attrIndex', 'attrFlip', 'crtcIndex', 'dacW', 'dacR']) if (a[k] !== b[k]) out.push(`${k} emu=${a[k]} js=${b[k]}`)
  const n = Math.min(a.log.length, b.log.length)
  let i = 0
  while (i < n && a.log[i].join() === b.log[i].join()) i++
  if (i < a.log.length || i < b.log.length) out.push(`port log #${i}: emu=${a.log[i]?.join()} js=${b.log[i]?.join()} (lengths ${a.log.length}/${b.log.length})`)
  return out
}

/**
 * Named calls the JS runtime has no transcription for, run as the ORIGINAL L2 code on the JS
 * machine's memory (a second emulator CPU whose memory is m.mem, VGA into rt.hw, DOS/mouse =
 * the runtime's models).
 */
function publicsOracle(m, rt) {
  const mach = bindModules({ readModule })
  const cpu = mach.cpu
  cpu.mem = m.mem
  cpu.codeMark.fill(0)
  cpu.flushCache()
  m.kmem.install(mach)
  hookVga(cpu, rt.hw, rt)
  hookInts(cpu, rt.dos, rt.mouse)
  for (const [off, drv] of [[0, 'music'], [0x20, 'intro'], [0x30, 'fx']]) cpu.addTrap(DRIVER_SEG, off, (c) => { rt.driverLog.push(driverEntry(drv, c)) }, 'iret')
  const out = {}
  for (const name of ['createsmallmap', 'getinput', 'setsensitivity', 'setjoyvalue']) {
    out[name] = (rt_, { ds, si, cx }) => {
      // CX = CheckPublic's (passed on); the other registers are not read by these routines
      cpu.set({ ax: 0, bx: 0, cx, dx: 0, di: 0, bp: 0, si, ds, es: SHARED_SEG, ss: SHARED_SEG, sp: KERNEL_SP })
      cpu.call(mach.modules.L2.codeSeg, SCRIPT_PUBLICS[name], { maxSteps: 50_000_000 })
      return { cx: cpu.cx } // the CX the original routine leaves (GalOp_CallNamed passes it on)
    }
  }
  return { publics: out, cpu, mach }
}

/**
 * Run one gal() call on both sides, comparing at every tick.
 * @param {object} pair  createPair()
 * @param {object} regs  {ax, bx, cx, dx, es, di}
 * @param {object} o     input(n) -> {mouse, keys}; maxTicks; ctx: [[offset, word]] written into the
 *                       parameter block first (what the L2 call site puts there)
 * @returns {{ticks, emuEnd, jsEnd, emuCf, jsCf, firstMismatch, emuHashes, jsHashes}}
 */
export function runBoth(pair, regs, { input, maxTicks = 400, onEmuTick, onJsTick, ctx } = {}) {
  const { emu, js, cpu, galSeg } = pair
  // the parameter block as the L2 call site fills it (both sides)
  for (const [off, v] of ctx ?? []) { cpu.write16(regs.es, regs.di + off, v); js.m.w16(regs.es, regs.di + off, v) }
  // ---- emulator
  const emuHashes = []
  const tick = () => {
    const n = emu.ticks
    emuHashes.push([pair.hashMem(cpu.mem), hashHw(emu.hw)])
    onEmuTick?.(n)
    if (n >= maxTicks) throw new StopAt(`tick ${n}`)
    emu.hw.log.length = 0
    emu.ticks++
    emu.passes = 0
    deliver(emu, input, n)
    isr(0)
  }
  const isr = (off) => {
    const saved = cpu.regs()
    const savedStop = cpu.stop
    try { cpu.call(THUNK_SEG, off, { maxSteps: 50_000_000 }) } finally { cpu.set(saved); cpu.stop = savedStop }
  }
  const at = pair.machine.modules.GAL.sharedBase
  const TimerTick = pair.l2 + L2RT.TimerTick
  const PFP = at + GV.PageFlipPending
  const spin = (trapAt, loop, out, cond) => cpu.addTrap(galSeg, trapAt, (c) => { if (cond(c)) { tick(); c.ip = loop } else c.ip = out }, 'none')
  spin(0x1538, 0x1533, 0x153a, (c) => cpu.read16(SHARED_SEG, TimerTick) < c.cx)
  spin(0x1545, 0x1540, 0x1547, () => cpu.read16(SHARED_SEG, PFP) !== 0)
  spin(0xf54, 0xf4f, 0xf56, () => cpu.read16(SHARED_SEG, PFP) !== 0)
  spin(0xfa6, 0xfa1, 0xfa8, () => cpu.read16(SHARED_SEG, PFP) !== 0)
  // GalOpFFF_SetTextColour's CALLF DrawTextString (0xC97): record the CX it passes on (left
  // over from the scheduler and earlier handlers; compared with the JS VM's, not replayed),
  // then do the CALLF
  const emuTextColourCX = []
  cpu.addTrap(galSeg, 0xc97, (c) => {
    emuTextColourCX.push(c.cx)
    c.push(galSeg); c.push(0xc9c)
    c.ip = cpu.read16(galSeg, 0xc98); c.sr[1] = cpu.read16(galSeg, 0xc9a)
  }, 'none')
  // GalOp_CallNamed 0x7D2 (after CheckPublic / the callee): record CX, scramble AX, BX, DX, DI
  // and the flags (what CheckPublic / the callee leave there is not modelled: proven dead if the
  // run still matches), then do its `pop ds`
  const emuCallNamedCX = []
  cpu.addTrap(galSeg, 0x7d2, (c) => {
    emuCallNamedCX.push(c.cx)
    const k = emuCallNamedCX.length * 0x9e37
    c.set({ ax: k ^ 0x5a5a, bx: k ^ 0x1234, dx: k ^ 0xfedc, di: k ^ 0x0f0f, flags: (k ^ 0x08d5) & 0x08d5 })
    c.sr[3] = c.pop(); c.ip = 0x7d3
  }, 'none')
  cpu.addTrap(galSeg, 0x43f, (c) => { emu.passes++; if (emu.passes >= pair.passesPerTick) tick(); c.ip = 0x41d }, 'none')
  cpu.flushCache()
  let emuEnd = 'return'
  let emuCf = null
  try {
    pair.machine.call('gal', { far: true, regs: { ...regs }, maxSteps: 4_000_000_000 })
    emuCf = cpu.cf
    emuHashes.push([pair.hashMem(cpu.mem), hashHw(emu.hw)])
  } catch (e) {
    if (!(e instanceof StopAt)) throw e
    emuEnd = 'stopped'
  }
  // ---- JS
  const { rt } = js
  const jsTextColourCX = []
  const dts = rt.w.ext.DrawTextString
  rt.w.ext.DrawTextString = (w, r) => {
    if (r.si === rt.at.GalColourTextCommand) jsTextColourCX.push(r.cx)
    return dts(w, r)
  }
  const jsCallNamedCX = []
  rt.w.onCallNamed = (cx) => jsCallNamedCX.push(cx)
  const jsHashes = []
  rt.onBeforeTick = (n) => {
    jsHashes.push([pair.hashMem(js.m.mem), hashHw(js.hw)])
    onJsTick?.(n)
    if (n >= maxTicks) throw new StopAt(`tick ${n}`)
    js.hw.log.length = 0
    deliver(js, input, n)
  }
  let jsEnd = 'return'
  let jsCf = null
  try {
    const g = galSession(rt, regs)
    let r = g.next()
    while (!r.done) { if (r.value !== 'inline') timerTick(rt); r = g.next() }
    jsCf = r.value.cf
    jsHashes.push([pair.hashMem(js.m.mem), hashHw(js.hw)])
  } catch (e) {
    if (!(e instanceof StopAt)) throw e
    jsEnd = 'stopped'
  }
  let firstMismatch = -1
  const n = Math.max(emuHashes.length, jsHashes.length)
  for (let i = 0; i < n; i++) {
    const a = emuHashes[i]
    const b = jsHashes[i]
    if (!a || !b || a[0] !== b[0] || a[1] !== b[1]) { firstMismatch = i; break }
  }
  return { ticks: emu.ticks, emuEnd, jsEnd, emuCf, jsCf, firstMismatch, emuHashes, jsHashes, emuTextColourCX, jsTextColourCX, emuCallNamedCX, jsCallNamedCX }
}

export { StopAt }

/** RGBA image -> PNG bytes */
export function png({ width, height, data }) {
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) { raw[y * (width * 4 + 1)] = 0; Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1) }
  const table = []
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0 }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, body) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length)
    const tb = Buffer.concat([Buffer.from(type), body])
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(tb))
    return Buffer.concat([len, tb, c])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
