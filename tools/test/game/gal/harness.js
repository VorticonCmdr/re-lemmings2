/**
 * Differential-test harness for tools/src/game/gal/: runs GAL.RKO code on the emulated original
 * (tools/src/lib/x86/bind.js + emu.js) and the JS transcription on identical copies of the whole
 * real-mode memory image, then compares memory and the sequence of external calls.
 *
 * External routines are emulator traps / kernel stubs / interrupt hooks on the original side and
 * `ext` functions on the JS side; both log into one list in the same format and share one
 * deterministic oracle (which works on a linear memory image, so it behaves identically on
 * cpu.mem and world.mem).
 */
import { bindModules, SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { readAsset } from '../../testutil.js'
import { computeGalLayout, createGalWorld, MEM_SIZE } from '../../../src/game/gal/world.js'
import { GalDivideError } from '../../../src/game/gal/vm.js'

/** GAL code offsets of routines that stay external (not part of the VM). */
export const GAL_EXT = {
  far: {
    CopyBackgroundRect: 0x1503,
    RenderFrame: 0x152c,
    DrawBobEntry: 0x159e,
    ReadPaletteFromDac: 0x18e9,
    DrawTextString: 0x2196,
    ReadCRTPortInfo: 0x1a4e,
    InstallKeyboardISR: 0x1026,
    InitLevelSession: 0x10b8,
    RestoreKeyboardISR: 0x1046,
    FreeConfiguredBuffers: 0x1b3e,
  },
  near: { SetAttributeRegister: 0x1000 },
}

/** names CheckPublic finds (the CALLF targets the shipped scripts use, plus a few) */
export const KNOWN_PUBLICS = ['fanfare', 'createsmallmap', 'introplayfx', 'setjoyvalue', 'setsensitivity', 'getinput', 'playfx', 'ab']

export function makeRng(seed) {
  let s = seed >>> 0 || 1
  const next = () => {
    s ^= s << 13; s >>>= 0
    s ^= s >>> 17
    s ^= s << 5; s >>>= 0
    return s
  }
  return {
    u32: next,
    int: (n) => next() % n,
    range: (a, b) => a + (next() % (b - a + 1)),
    pick: (arr) => arr[next() % arr.length],
    chance: (p) => next() / 0x100000000 < p,
  }
}

const lin = (seg, off) => ((seg & 0xffff) << 4) + (off & 0xffff)
const m8 = (mem, seg, off) => mem[lin(seg, off)]
const m16 = (mem, seg, off) => mem[lin(seg, off)] | (mem[lin(seg, off + 1)] << 8)
const w8 = (mem, seg, off, v) => { mem[lin(seg, off)] = v & 0xff }
const w16 = (mem, seg, off, v) => { w8(mem, seg, off, v); w8(mem, seg, off + 1, v >> 8) }
const cstr = (mem, seg, off) => { let s = ''; for (let k = 0; k < 256; k++) { const c = m8(mem, seg, off + k); if (!c) break; s += String.fromCharCode(c) } return s }

let cached = null

export function setup() {
  if (cached) return cached
  const machine = bindModules({ readModule: (n) => readAsset(`${n}.RKO`) })
  const cpu = machine.cpu
  const layout = computeGalLayout((n) => readAsset(`${n}.RKO`))
  const { at } = layout
  if (at.GAL !== machine.modules.GAL.sharedBase) throw new Error('layout mismatch')
  const galSeg = machine.modules.GAL.codeSeg
  const seg = {
    script: machine.alloc(0x10000),
    ctx: machine.alloc(0x10000),
    text: machine.alloc(0x10000),
    l2si: machine.alloc(0x10000),
    stub: machine.alloc(0x1000),
    file: machine.alloc(0x1000), // AllocMem'd script buffer of gal()
  }

  /** the shared oracle; `side` is 'emu' or 'js' */
  const oracle = {
    log: [],
    pass: { emu: 0, js: 0 },
    files: { emu: null, js: null },
    onPass: null, // (side, mem, pass) snapshot hook
    input: null, // (pass) -> {x, y, buttons, key}
    record(side, ...a) { oracle.log.push([side, ...a]) },
    checkPublic(side, mem, ds, si) {
      const name = cstr(mem, ds, si)
      oracle.record(side, 'CheckPublic', name)
      const idx = KNOWN_PUBLICS.indexOf(name.toLowerCase())
      // CX as the kernel's leaves it: 0 when not found, else (the real) PublicsCount - index
      if (idx < 0) return { cf: 1, cx: 0 }
      const di = 0x10 + idx * 8
      w16(mem, seg.stub, di, 0x100 + idx * 4)
      w16(mem, seg.stub, di + 2, seg.stub)
      return { cf: 0, es: seg.stub, di, cx: 0xf7 - 0x7f - 3 * idx }
    },
    /** the callee: CX on entry logged; even-numbered stubs leave CX alone, odd ones write it */
    callee(side, mem, cs, ip, ds, si, cx) {
      oracle.record(side, 'CallFar', cs, ip, ds, si, cx)
      const v = m16(mem, ds, si + 0x20)
      w16(mem, ds, si + 0x20, v + 1) // a visible side effect in the context
      return ((ip - 0x100) >> 2) & 1 ? { cx: (v * 0x9e37 + 0x1234) & 0xffff } : {}
    },
    int33(side, mem, r) {
      if (r.ax === 3) {
        const p = oracle.pass[side]++
        const inp = oracle.input ? oracle.input(p) : { x: 0, y: 0, buttons: 0, key: 0 }
        oracle.record(side, 'int33', 3)
        oracle.onPass?.(side, mem, p)
        w8(mem, SHARED_SEG, at.LastKeyAscii, inp.key) // the keyboard ISR's effect, between passes
        return { bx: inp.buttons, cx: inp.x, dx: inp.y }
      }
      oracle.record(side, 'int33', r.ax, r.cx, r.dx)
      return {}
    },
    vblank(side, mem) {
      oracle.record(side, 'VBlankISR')
      w16(mem, SHARED_SEG, at.PageFlipPending, 0)
    },
    int21(side, mem, r) {
      if (r.ah === 0x3d) {
        oracle.record(side, 'int21', 0x3d, r.name)
        const path = r.name.replace(/\\/g, '/').toUpperCase()
        try { oracle.files[side] = readAsset(path) } catch { return { cf: 1, ax: 2 } }
        return { cf: 0, ax: 5 }
      }
      if (r.ah === 0x3f) {
        oracle.record(side, 'int21', 0x3f, r.bx, r.cx, r.ds, r.dx)
        const f = oracle.files[side]
        const n = Math.min(r.cx, f.length)
        for (let k = 0; k < n; k++) w8(mem, r.ds, r.dx + k, f[k])
        return { cf: 0, ax: n }
      }
      oracle.record(side, 'int21', r.ah, r.bx)
      return { cf: 0 }
    },
    initLevelSession(side, mem, r) {
      oracle.record(side, 'InitLevelSession', r.bx, r.cl, r.dx)
      // what the real routine would leave behind for the VM: L2SI/L2TI table pointers
      w16(mem, SHARED_SEG, at.L2SITableSeg, seg.l2si)
      w16(mem, SHARED_SEG, at.L2SITableOff, 0x0100)
      w16(mem, SHARED_SEG, at.TextSeg, seg.text)
      w16(mem, SHARED_SEG, at.TextTableOff, 0x0100)
    },
  }

  // ---- emulator side
  const traps = (seg_, table, ret) => {
    for (const [name, off] of Object.entries(table)) {
      cpu.addTrap(seg_, off, (c) => {
        switch (name) {
          case 'CopyBackgroundRect': oracle.record('emu', name, c.ax, c.bx, c.cx, c.dx); break
          case 'DrawBobEntry': oracle.record('emu', name, c.di); break
          case 'ReadPaletteFromDac': oracle.record('emu', name, c.cx, c.es, c.di); break
          case 'DrawTextString':
            // SetTextColour's call passes CX on unset (left over from earlier code): compared too
            if (c.si === at.GalCharTextCommand) oracle.record('emu', name, c.es, c.si, c.ax, c.bx, c.cx, c.dx, c.bp)
            else oracle.record('emu', name, c.es, c.si, c.ax, c.bx, c.cx, c.bp)
            break
          case 'SetAttributeRegister': oracle.record('emu', name, c.bx); break
          case 'InitLevelSession': oracle.initLevelSession('emu', cpu.mem, { bx: c.bx, cl: c.cl, dx: c.dx }); break
          default: oracle.record('emu', name)
        }
      }, ret)
    }
  }
  traps(galSeg, GAL_EXT.far, 'far')
  traps(galSeg, GAL_EXT.near, 'near')
  // VBlankISR's effect on the two busy-wait loops: trap the JNE of each loop
  for (const [jne, loop, out] of [[0xf54, 0xf4f, 0xf56], [0xfa6, 0xfa1, 0xfa8]]) {
    cpu.addTrap(galSeg, jne, (c) => {
      if (cpu.read16(SHARED_SEG, at.PageFlipPending) !== 0) { oracle.vblank('emu', cpu.mem); c.ip = loop } else c.ip = out
    }, 'none')
  }
  const bobWorldOpen = machine.sym('BOBWorldOpen')
  cpu.addTrap(bobWorldOpen.seg, bobWorldOpen.off, (c) => oracle.record('emu', 'BOBWorldOpen', c.ax, c.bx, c.cx, c.si))
  const bobDraw = machine.sym('BOBDraw')
  cpu.addTrap(bobDraw.seg, bobDraw.off, (c) => oracle.record('emu', 'BOBDraw', c.ds, c.si, c.bx, c.ax, c.cx, c.dx, c.bp))
  const errorHandler = machine.sym('ErrorHandler')
  cpu.addTrap(errorHandler.seg, errorHandler.off, () => { throw new Error('ErrorHandler') })
  for (let idx = 0; idx < KNOWN_PUBLICS.length; idx++) {
    cpu.addTrap(seg.stub, 0x100 + idx * 4, (c) => {
      const ip = cpu.read16(c.ss, c.sp)
      const r = oracle.callee('emu', cpu.mem, seg.stub, 0x100 + idx * 4, c.ds, c.si, c.cx)
      if (r.cx !== undefined) c.cx = r.cx
      void ip
    })
  }
  machine.kernel.CheckPublic = (c) => {
    const r = oracle.checkPublic('emu', cpu.mem, c.ds, c.si)
    c.cf = r.cf
    c.cx = r.cx
    if (!r.cf) { c.es = r.es; c.di = r.di }
  }
  machine.kernel.AllocMem = (c) => { oracle.record('emu', 'AllocMem', c.bx, c.ax, c.dx); c.bx = 0x0203; c.cf = 0 }
  machine.kernel.GetMemPointer = (c) => { oracle.record('emu', 'GetMemPointer', c.bx, c.ax, c.dx); c.es = seg.file; c.di = 0x10; c.cf = 0 }
  machine.kernel.FreeMem = (c) => { oracle.record('emu', 'FreeMem', c.bx); c.cf = 0 }
  cpu.onInt = (n, c) => {
    if (n === 0x33) {
      const r = oracle.int33('emu', cpu.mem, { ax: c.ax, bx: c.bx, cx: c.cx, dx: c.dx })
      if (c.ax === 3) { c.bx = r.bx; c.cx = r.cx; c.dx = r.dx }
      return true
    }
    if (n === 0x21) {
      const r = oracle.int21('emu', cpu.mem, { ah: c.ah, al: c.al, bx: c.bx, cx: c.cx, ds: c.ds, dx: c.dx, name: c.ah === 0x3d ? cstr(cpu.mem, c.ds, c.dx) : undefined })
      c.cf = r.cf
      if (r.ax !== undefined) c.ax = r.ax
      return true
    }
    if (n === 0) throw new GalDivideError('INT 0 (emulator)')
    return false
  }
  cpu.flushCache()

  // ---- JS side
  const log = (name, ...a) => oracle.record('js', name, ...a)
  const ext = {
    SetAttributeRegister: (w, r) => log('SetAttributeRegister', r.bx),
    CopyBackgroundRect: (w, r) => log('CopyBackgroundRect', r.ax, r.bx, r.cx, r.dx),
    RenderFrame: () => log('RenderFrame'),
    DrawBobEntry: (w, r) => log('DrawBobEntry', r.di),
    ReadPaletteFromDac: (w, r) => log('ReadPaletteFromDac', r.cx, r.es, r.di),
    DrawTextString: (w, r) => (r.si === at.GalCharTextCommand ? log('DrawTextString', r.es, r.si, r.ax, r.bx, r.cx, r.dx, r.bp) : log('DrawTextString', r.es, r.si, r.ax, r.bx, r.cx, r.bp)),
    ReadCRTPortInfo: () => log('ReadCRTPortInfo'),
    InstallKeyboardISR: () => log('InstallKeyboardISR'),
    RestoreKeyboardISR: () => log('RestoreKeyboardISR'),
    FreeConfiguredBuffers: () => log('FreeConfiguredBuffers'),
    InitLevelSession: (w, r) => oracle.initLevelSession('js', w.mem, r),
    VBlankISR: (w) => oracle.vblank('js', w.mem),
    BOBWorldOpen: (w, r) => log('BOBWorldOpen', r.ax, r.bx, r.cx, r.si),
    BOBDraw: (w, r) => log('BOBDraw', r.ds, r.si, r.bx, r.ax, r.cx, r.dx, r.bp),
    ErrorHandler: () => { throw new Error('ErrorHandler') },
    CheckPublic: (w, r) => oracle.checkPublic('js', w.mem, r.ds, r.si),
    CallFar: (w, r) => oracle.callee('js', w.mem, r.cs, r.ip, r.ds, r.si, r.cx),
    AllocMem: (w, r) => { log('AllocMem', r.bx, r.ax, r.dx); return { cf: 0, bx: 0x0203 } },
    GetMemPointer: (w, r) => { log('GetMemPointer', r.bx, r.ax, r.dx); return { cf: 0, es: seg.file, di: 0x10 } },
    FreeMem: (w, r) => { log('FreeMem', r.bx); return { cf: 0 } },
    int33: (w, r) => oracle.int33('js', w.mem, r),
    int21: (w, r) => oracle.int21('js', w.mem, r),
  }
  const world = createGalWorld({ at, code: layout.code, sharedSeg: SHARED_SEG, mem: new Uint8Array(MEM_SIZE), ext, maxIterations: 200000 })
  if (cpu.mem.length !== MEM_SIZE) throw new Error('memory size mismatch')

  const stackLo = SHARED_SEG << 4
  const stackHi = stackLo + 0x1000
  const h = {
    machine, cpu, at, layout, galSeg, seg, oracle, world,
    /** copy the emulator's memory into the JS world (call before each case) */
    sync() {
      world.mem.set(cpu.mem)
      oracle.log.length = 0
      oracle.pass.emu = oracle.pass.js = 0
    },
    /** call a GAL routine on the emulator */
    callEmu(off, regs = {}, { far = false, maxSteps = 3_000_000 } = {}) {
      machine.call(['GAL', off], { far, regs: { ds: SHARED_SEG, ...regs }, maxSteps })
      return cpu
    },
    /** first differences between the two memory images (kernel stack excluded), '' if equal */
    memDiff(limit = 6) {
      const a = cpu.mem
      const b = world.mem
      const A = Buffer.from(a.buffer, a.byteOffset, a.length)
      const Bf = Buffer.from(b.buffer, b.byteOffset, b.length)
      if (A.compare(Bf, 0, stackLo, 0, stackLo) === 0 && A.compare(Bf, stackHi, a.length, stackHi, a.length) === 0) return ''
      const out = []
      for (let i = 0; i < a.length && out.length < limit; i++) {
        if (i >= stackLo && i < stackHi) continue
        if (a[i] !== b[i]) out.push(`${(i >> 4).toString(16)}:${(i & 15).toString(16)} lin ${i.toString(16)} emu=${a[i].toString(16)} js=${b[i].toString(16)}`)
      }
      return out.join('; ')
    },
    /** ext-call sequences of both sides, stripped of their side tag */
    calls() {
      const f = (s) => oracle.log.filter((r) => r[0] === s).map((r) => r.slice(1).map((v) => (typeof v === 'number' ? v.toString(16) : v)).join(','))
      return { emu: f('emu'), js: f('js') }
    },
  }
  cached = h
  return h
}

export { lin, m8, m16, w8, w16 }
