/**
 * Binds the eight `.RKO` modules into an emulator's memory the way `L2.EXE`'s kernel does
 * (`BindModule`, `asm/L2.EXE.asm` 0xCC9), so their real code can be called from tests.
 *
 * What the kernel does, and what is reproduced here:
 *  - Order: `BindAutorunModule` binds AUTORUN.RKO first, then BOOT.RKB's unknown command
 *    `editor` runs EDITOR.RKB: vga, text, load, process, l2, bobs256, gal (`BOOT_ORDER`).
 *  - Shared segment: one 64 KB block that is also the kernel stack (InitKernel 0xC53-0xC6B:
 *    SS = that block, SP = 0FF6h); module shared chunks are appended from offset 1000h
 *    (`SharedWriteOffset` [0B04h] = 1000h at 0xC5E) in bind order.
 *  - Each module's code blob goes to offset 0 of its own AllocMem'd segment (sizes rounded
 *    to 16 bytes, as AllocMem does).
 *  - Exports (RegisterExports 0xDCD): flag byte 0 -> SharedSegment : (chunk base + offset),
 *    else ModuleCodeSegment : offset. Names compare case-insensitively (InternNameGetId).
 *    The 15 kernel publics are registered first (InitKernel 0xC86). A name exported twice
 *    is appended twice, but ResolvePublicAddress (0x13A9) returns the first match, so the
 *    earlier module wins: GAL.RKO's `LoadStyle` is shadowed by L2.RKO's (`machine.duplicates`).
 *  - Simple relocations (ApplySimpleRelocations 0xF3B): bit 0 -> word += module's shared
 *    chunk base; else bit 1 clear -> word = shared segment, bit 1 set -> word = the chunk's
 *    own segment (code segment in the code pass, the shared segment in the shared pass).
 *    In the shared pass the target is relative to the module's chunk base.
 *  - Name relocations (ApplyNameRelocations 0xF7E, ResolvePendingFixup 0x1067): name index =
 *    type & 1FFFh; 4000h -> word = public's segment; 8000h -> word += public's offset, minus
 *    (target + 2) when bit 2000h is clear; neither -> byte += low byte (target-correct form of
 *    ResolvePendingFixup; unused by shipped files). The kernel resolves imports of
 *    later-bound modules through its pending-fixup chains; the patched result is the same
 *    as applying every relocation after all exports are registered, which is what this does.
 *    Shared-chunk name relocations (count 0 in every shipped file) patch
 *    SharedSegment:[target] without the chunk base, as the kernel does.
 *
 * Kernel publics (AllocMem, PrintF, ...) resolve to trap entry points in a small stub
 * segment; `machine.kernel[name] = (cpu, machine) => {...}` supplies behaviour (the trap
 * then returns with RETF). AllocMem/GetMemPointer/FreeMem/GetFreeMem have a default
 * DOS-memory-only implementation (EMS requests, type 8, fail with CF set, AX = 8001h);
 * the others throw until a handler is supplied.
 *
 * Unresolved imports are treated as the kernel treats them (PointFixupAtUnresolvedTrap,
 * 0x10E0): the target is OVERWRITTEN (not added to) with UnresolvedExternalTrap's address -
 * offset 1158h, segment = kernel code segment (here KERNEL_SEG, where a trap that throws
 * sits at 1158h). With the shipped files this happens for three names nobody exports:
 * TEXT.RKO `BOB` (one `mov bx, offset BOB`) and PROCESS.RKO `fLeavingIce` (three `ds:[...]`
 * byte operands), so those operands become 1158h - in PROCESS's case a byte of the shared
 * segment inside VGA.RKO's chunk. `machine.unresolved` lists them.
 *
 * Memory layout (real addresses are unknowable - the kernel takes whatever DOS/EMS gives -
 * so these are fixed choices): IVT 0000:0000; kernel stubs at segment 0060h; shared/stack
 * segment 1000h; module code segments packed from 2000h in bind order; a bump heap for
 * tests (`machine.alloc(bytes)`) after the last module, up to A000h.
 */
import { Cpu, CpuError, hex } from './emu.js'
import { parseRko } from '../rko.js'

export const BOOT_ORDER = ['AUTORUN', 'VGA', 'TEXT', 'LOAD', 'PROCESS', 'L2', 'BOBS256', 'GAL']

export const KERNEL_PUBLICS = [
  'AllocMem', 'GetMemPointer', 'FreeMem', 'GetFreeMem', 'MemError', 'DOSError', 'PrintF', 'PrintZ',
  'CallPublic', 'CheckPublic', 'RedirectCharOutput', 'RedirectCharInput', 'AddCmndTable', 'KernelError',
  'BindModule',
]

export const KERNEL_SEG = 0x0060
export const SHARED_SEG = 0x1000
export const SHARED_START = 0x1000
export const KERNEL_SP = 0x0ff6
export const CODE_SEG_START = 0x2000
export const HEAP_END_SEG = 0xa000
/** UnresolvedExternalTrap's offset in the kernel code segment (asm/L2.EXE.asm 0x1158). */
export const UNRESOLVED_OFF = 0x1158

/**
 * @param {object} opts
 * @param {(name: string) => Uint8Array} opts.readModule  returns the bytes of `<name>.RKO`
 * @param {string[]} [opts.order]
 * @param {Cpu} [opts.cpu]
 */
export function bindModules({ readModule, order = BOOT_ORDER, cpu = new Cpu() }) {
  const symbols = new Map() // lowercase name -> {name, seg, off, module, kind}
  const duplicates = []
  const register = (name, seg, off, module, kind) => {
    const key = name.toLowerCase()
    if (symbols.has(key)) { duplicates.push({ name, module, first: symbols.get(key).module }); return }
    symbols.set(key, { name, seg, off, module, kind })
  }

  const machine = {
    cpu,
    symbols,
    duplicates,
    modules: {},
    sharedSeg: SHARED_SEG,
    kernel: {},
    unresolved: [],
    heapSeg: 0,
    sym(name) {
      const s = symbols.get(name.toLowerCase())
      if (!s) throw new Error(`no such public: ${name}`)
      return s
    },
    /** Linear-free helpers for a module's shared chunk / code: {seg, off}. */
    shared(module, off) { return { seg: SHARED_SEG, off: machine.modules[module].sharedBase + off } },
    code(module, off) { return { seg: machine.modules[module].codeSeg, off } },
    /** Allocate `bytes` (paragraph-rounded) from the test heap; returns the segment. */
    alloc(bytes) {
      const seg = machine.heapSeg
      machine.heapSeg += (bytes + 15) >> 4
      if (machine.heapSeg > HEAP_END_SEG) throw new Error('emulator heap exhausted')
      return seg
    },
    /**
     * Call a public (by name) or a {seg, off} / ['MODULE', codeOffset] address.
     * Resets SS:SP to the kernel stack unless regs set ss/sp. opts: {far, regs, maxSteps}.
     */
    call(target, opts = {}) {
      let seg, off
      if (typeof target === 'string') ({ seg, off } = machine.sym(target))
      else if (Array.isArray(target)) ({ seg, off } = machine.code(target[0], target[1]))
      else ({ seg, off } = target)
      cpu.set({ ss: SHARED_SEG, sp: KERNEL_SP })
      return cpu.call(seg, off, opts)
    },
  }

  // kernel public stubs
  KERNEL_PUBLICS.forEach((name, i) => {
    const off = i * 4
    cpu.mem[(KERNEL_SEG << 4) + off] = 0xf4 // HLT: visible marker, never executed
    cpu.addTrap(KERNEL_SEG, off, (c) => {
      const h = machine.kernel[name]
      if (!h) throw new CpuError(`kernel public ${name} called (no handler) from ${callerOf(c)}`)
      h(c, machine)
    })
    register(name, KERNEL_SEG, off, 'KERNEL', 'kernel')
  })
  cpu.mem[(KERNEL_SEG << 4) + UNRESOLVED_OFF] = 0xf4
  cpu.addTrap(KERNEL_SEG, UNRESOLVED_OFF, (c) => {
    throw new CpuError(`call/jump to an unresolved external from ${callerOf(c)}`)
  })

  // load modules, register exports
  let sharedOff = SHARED_START
  let codeSeg = CODE_SEG_START
  const parsed = []
  for (const name of order) {
    const rko = parseRko(readModule(name))
    const sharedBase = sharedOff
    if (sharedBase + rko.sharedChunk.length > 0x10000) throw new Error('No Data Space available')
    cpu.mem.set(rko.sharedChunk, (SHARED_SEG << 4) + sharedBase)
    sharedOff += rko.sharedChunk.length
    const seg = codeSeg
    cpu.mem.set(rko.code, seg << 4)
    codeSeg += (rko.code.length + 15) >> 4
    const mod = { name, rko, codeSeg: seg, codeSize: rko.code.length, sharedBase, sharedSize: rko.sharedChunk.length }
    machine.modules[name] = mod
    parsed.push(mod)
    for (const e of rko.exportDescriptors) {
      if (e.flags === 0) register(e.name, SHARED_SEG, (sharedBase + e.offset) & 0xffff, name, 'shared')
      else register(e.name, seg, e.offset, name, 'code')
    }
  }
  machine.heapSeg = codeSeg

  // relocations
  const rd16 = (seg, off) => cpu.read16(seg, off)
  const wr16 = (seg, off, v) => { const a = (seg << 4) + (off & 0xffff); cpu.mem[a] = v & 0xff; cpu.mem[a + 1] = (v >> 8) & 0xff }
  for (const mod of parsed) {
    const { rko, codeSeg: cseg, sharedBase } = mod
    const applyName = (relocs, seg, chunk) => {
      for (const rel of relocs) {
        const name = rko.names[rel.typeWord & 0x1fff]
        const sym = name !== undefined ? symbols.get(name.toLowerCase()) : undefined
        const t = rel.targetOffset
        const tw = rel.typeWord
        if (!sym) {
          machine.unresolved.push({ module: mod.name, chunk, name, targetOffset: t, typeWord: tw })
          let v = UNRESOLVED_OFF
          if (!(tw & 0x2000)) v -= t + 2
          if (tw & 0x4000) wr16(seg, t, KERNEL_SEG)
          else if (tw & 0x8000) wr16(seg, t, v)
          else cpu.mem[(seg << 4) + t] = v & 0xff
          continue
        }
        if (tw & 0x4000) wr16(seg, t, sym.seg)
        else {
          let v = sym.off
          if (!(tw & 0x2000)) v -= t + 2
          if (tw & 0x8000) wr16(seg, t, rd16(seg, t) + v)
          else cpu.mem[(seg << 4) + t] = (cpu.mem[(seg << 4) + t] + v) & 0xff
        }
      }
    }
    const applySimple = (relocs, seg, base) => {
      for (const rel of relocs) {
        const t = (base + rel.targetOffset) & 0xffff
        if (rel.mode & 1) wr16(seg, t, rd16(seg, t) + sharedBase)
        else if (!(rel.mode & 2)) wr16(seg, t, SHARED_SEG)
        else wr16(seg, t, seg)
      }
    }
    applyName(rko.sharedNameRelocs, SHARED_SEG, 'shared')
    applySimple(rko.sharedSimpleRelocs, SHARED_SEG, sharedBase)
    applyName(rko.codeNameRelocs, cseg, 'code')
    applySimple(rko.codeSimpleRelocs, cseg, 0)
  }
  cpu.flushCache()

  installDefaultMemoryManager(machine)
  cpu.set({ ss: SHARED_SEG, sp: KERNEL_SP })
  return machine
}

function callerOf(cpu) {
  const ip = cpu.read16(cpu.ss, cpu.sp)
  const cs = cpu.read16(cpu.ss, cpu.sp + 2)
  return `${hex(cs)}:${hex(ip)} (far return address)`
}

/**
 * Default AllocMem/GetMemPointer/FreeMem/GetFreeMem: DOS blocks from the test heap,
 * following the kernel's register contracts (asm/L2.EXE.asm 0x14B0, 0x15A0). Handles are
 * BL = index, BH = 2 (DOS). Type 8 (EMS only) fails: CF set, AX = 8001h.
 */
export function installDefaultMemoryManager(machine) {
  const blocks = []
  const k = machine.kernel
  k.AllocMem = (cpu) => {
    let size = ((cpu.dx << 16) | cpu.ax) >>> 0
    size = (size + 15) & ~15
    if (cpu.bx === 8) { cpu.ax = 0x8001; cpu.cf = 1; return }
    const seg = machine.alloc(size)
    blocks.push({ seg, size })
    cpu.bx = ((blocks.length - 1) & 0xff) | 0x200
    cpu.cf = 0
  }
  k.GetMemPointer = (cpu) => {
    const b = blocks[cpu.bl]
    if (!(cpu.bh & 2) || !b) { cpu.ax = 0x8004; cpu.cf = 1; return }
    const off = ((cpu.dx << 16) | cpu.ax) >>> 0
    cpu.es = b.seg + (off >>> 4)
    cpu.di = off & 15
    cpu.cf = 0
  }
  k.FreeMem = (cpu) => { cpu.cf = (cpu.bh & 2) ? 0 : 1 }
  k.GetFreeMem = (cpu) => {
    const paras = HEAP_END_SEG - machine.heapSeg
    const bytes = paras * 16
    cpu.ax = bytes & 0xffff; cpu.dx = bytes >>> 16
    cpu.bx = 0; cpu.cx = 0
    cpu.si = 0x10000 - 0x1000
  }
}
