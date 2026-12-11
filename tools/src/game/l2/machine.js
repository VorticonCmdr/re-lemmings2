/**
 * The memory the level setup runs on: one flat real-mode address space, laid out exactly as the
 * emulator's binder (tools/src/lib/x86/bind.js) lays it out - shared segment at 1000h, module
 * code segments packed from 2000h in bind order (world.js bindImage), then the heap the kernel's
 * memory manager hands out (memory.js). Far data (tiles, sprites, lemming animations, the map,
 * PMASK, ...) lives in that heap, addressed by the segment values the original stores in its
 * records, so pointers in the shared segment mean the same thing on both sides and a
 * differential test compares the two address spaces byte for byte.
 *
 * Accessors take (segment, offset) with the original's 16-bit offset wrap.
 */
import { bindImage, computeLayout, BIND_ORDER, BIND } from '../lemmings/world.js'
import { KernelMemory } from './memory.js'

export const MEM_SIZE = 0x110000
export const SHARED_SEG = BIND.SHARED_SEG

/**
 * @param {object} o
 * @param {(name: string) => Uint8Array} o.readModule  `<name>.RKO` bytes
 * @param {(dosPath: string) => Uint8Array|null} o.readFile  game file by the game's own path
 *   (e.g. 'styles\\beach.dat'; case-insensitive, '\\' separators)
 */
export function createSetupMachine({ readModule, readFile }) {
  const img = bindImage(readModule)
  const layout = computeLayout(readModule)
  const mem = new Uint8Array(MEM_SIZE)
  mem.set(img.shared, SHARED_SEG << 4)
  let end = BIND.CODE_SEG_START
  const codeSeg = {}
  for (const n of BIND_ORDER) {
    const mod = img.modules[n]
    codeSeg[n] = mod.codeSeg
    mem.set(mod.code, mod.codeSeg << 4)
    end = mod.codeSeg + ((mod.code.length + 15) >> 4)
  }
  const at = layout.at
  const S = SHARED_SEG
  const m = {
    mem,
    layout,
    at,
    codeSeg,
    readFile,
    S,
    heapSeg: end,
    kmem: new KernelMemory(end),
    r8: (seg, off) => mem[(seg << 4) + (off & 0xffff)],
    r16: (seg, off) => mem[(seg << 4) + (off & 0xffff)] | (mem[(seg << 4) + ((off + 1) & 0xffff)] << 8),
    w8: (seg, off, v) => { mem[(seg << 4) + (off & 0xffff)] = v & 0xff },
    w16: (seg, off, v) => { mem[(seg << 4) + (off & 0xffff)] = v & 0xff; mem[(seg << 4) + ((off + 1) & 0xffff)] = (v >> 8) & 0xff },
    /** shared segment (DS = SS = 1000h in all module code) */
    s8: (off) => mem[(S << 4) + (off & 0xffff)],
    s16: (off) => mem[(S << 4) + (off & 0xffff)] | (mem[(S << 4) + ((off + 1) & 0xffff)] << 8),
    ws8: (off, v) => { mem[(S << 4) + (off & 0xffff)] = v & 0xff },
    ws16: (off, v) => { mem[(S << 4) + (off & 0xffff)] = v & 0xff; mem[(S << 4) + ((off + 1) & 0xffff)] = (v >> 8) & 0xff },
    /** L2.RKO / VGA.RKO private shared variables (offsets relative to the chunk) */
    L: (off) => (at.L2 + off) & 0xffff,
    V: (off) => (at.VGA + off) & 0xffff,
    /** a byte/word of a module's bound code (constant tables, cs:[...]) */
    cs8: (module, off) => mem[(codeSeg[module] << 4) + (off & 0xffff)],
    cs16: (module, off) => mem[(codeSeg[module] << 4) + (off & 0xffff)] | (mem[(codeSeg[module] << 4) + ((off + 1) & 0xffff)] << 8),
    /** the 64 KB segment `seg` as a view (writes go through) */
    segment: (seg) => mem.subarray(seg << 4, Math.min(MEM_SIZE, (seg << 4) + 0x10000)),
    /** rep stosb/stosw / movsb helpers inside one segment (offset wrap) */
    fill(seg, off, n, v) { for (let i = 0; i < n; i++) mem[(seg << 4) + ((off + i) & 0xffff)] = v },
    copy(dseg, doff, sseg, soff, n) {
      for (let i = 0; i < n; i++) mem[(dseg << 4) + ((doff + i) & 0xffff)] = mem[(sseg << 4) + ((soff + i) & 0xffff)]
    },
  }
  return m
}

/** the kernel's ErrorHandler is where every CF from AllocMem/GetMemPointer goes: the game ends */
export class GameError extends Error {}

/** AllocMem / GetMemPointer / FreeMem with the kernel's contracts (memory.js) */
export function allocMem(m, size, type) {
  const r = m.kmem.alloc(size, type)
  if (!r.ok) throw new GameError(`AllocMem failed (AX=${r.ax.toString(16)}) -> ErrorHandler`)
  return r.handle
}
export function getMemPointer(m, handle, offset) {
  const r = m.kmem.pointer(handle, offset >>> 0)
  if (!r.ok) throw new GameError(`GetMemPointer(${handle.toString(16)}) failed -> ErrorHandler`)
  return r
}
export function freeMem(m, handle) {
  if (m.kmem.free(handle)) throw new GameError(`FreeMem(${handle.toString(16)}) failed -> ErrorHandler`)
}
