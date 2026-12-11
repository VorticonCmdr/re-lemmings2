/**
 * The memory model the lemming routines run on - see README.md in this directory.
 *
 * Faithful-first: the original keeps every global in one 64 KB "shared segment" (each module's
 * shared chunk appended from offset 1000h in bind order, L2.EXE `BindModule`), and lemming
 * records, chain records, object records etc. are addressed by 16-bit offsets into it. The
 * JS keeps exactly that: `world.shared` is a 64 KB Uint8Array, a lemming is identified by its
 * offset `si` in it, and globals are named offsets (`world.at.*`). This marshals byte-for-byte
 * to and from the emulator (tools/src/lib/x86/bind.js lays the segment out identically), and
 * the port can later swap the storage for structured objects behind the same accessors.
 *
 * Other segments the routines touch:
 *  - PMASK's bitmap (segment word at PMASK+6): `world.pmask`, a 64 KB Uint8Array indexed by the
 *    same 16-bit offset the original computes (stride*y + x/8, wrapping at 64 KB).
 *  - Other segments (animation data behind LemmingLoadList / Lemming.anim, the terrain map
 *    cells at MAP.mapSeg, the Blocker field map, ...): `world.far[seg]` 64 KB arrays, read and
 *    written with `farRd8/farRd16/farWr8/farWr16(seg, off)`; `readFar16` is kept as an alias.
 *  - PROCESS.RKO's own code segment, for its constant tables (LemmStateInitTable 7726h,
 *    StyleState6FxTable 7DF0h): `world.code`, the 64 KB code segment as the bound game has it
 *    (computeLayout().processCode: relocations applied, the next modules' code after it). The
 *    tables are read from the original bytes rather than copied, so there is one source of
 *    truth, and an unchecked index past a table reads what the original reads.
 *
 * Routines are dispatched through `world.registry` (filled by the family files in states/,
 * see registry.js); routines in other modules or not yet transcribed are reached by name with
 * `world.call(name, regs)`, resolved from `world.ext` (overrides/stubs) then the registry; a
 * missing one throws `NotTranscribed`.
 */
import { parseRko } from '../../lib/rko.js'

/** L2.EXE bind order (BOOT.RKB -> EDITOR.RKB); same as tools/src/lib/x86/bind.js BOOT_ORDER. */
export const BIND_ORDER = ['AUTORUN', 'VGA', 'TEXT', 'LOAD', 'PROCESS', 'L2', 'BOBS256', 'GAL']
export const SHARED_START = 0x1000

/**
 * PROCESS.RKO shared-chunk variables, offsets relative to the chunk (labels of
 * asm/PROCESS.shared.asm, where each one is documented; names = exports where exported).
 */
export const PROCESS_VARS = Object.freeze({
  ProcessBusy: 0x000, // byte, FFh while ProcessLemmings runs (activation routines: tick vs click path)
  fNuke: 0x001, // byte
  PMASK: 0x002, // +0 row stride in bytes, +6 bitmap segment
  TotalReleased: 0x00a,
  TotalIn: 0x00c,
  TotalHome: 0x00e,
  TotalLemmings: 0x010,
  LemmingDelay: 0x012,
  CurrentLemDelay: 0x014,
  ClipBounds: 0x016, // right, left, bottom, top (words)
  TraceHitXY: 0x01e,
  ProbePointXY: 0x022,
  HatchState: 0x026, // byte
  HatchStartDelay: 0x027, // byte
  pNextHatch: 0x028,
  HatchPtrList: 0x02a,
  nValve: 0x03e,
  pValve: 0x040,
  ValveBase: 0x042,
  nTeleporter: 0x056,
  pTeleporter: 0x058,
  TeleporterBase: 0x05a,
  RandomSeed: 0x06e,
  SpareBlockSeg: 0x070, // segment of the Blocker field map
  pNextToNuke: 0x072,
  ObjSlots: 0x074, // 10 x ProcObjSlot (20h)
  SplashSlots: 0x1b4, // 6 x ProcSplash (6)
  SkillCooldownFlags: 0x1d8, // bytes; [2] = 1DAh LASER BLASTER re-enable
  FanPower: 0x1db,
  FanVector: 0x1dd,
  TransitionCategory: 0x1e1, // byte, set by every activation routine
  ChainCount: 0x1e2,
  ChainReleaseList: 0x1e4,
  LemmingLoadList: 0x1fa, // count byte, then 5-byte {id, offset, segment} records
  IconsType: 0x29b,
  ObjMotionParams: 0x2ac,
  RopeSlots: 0x2b2, // 2 x ProcRope (10Eh)
  BigObjWorkBuffer: 0x4ce,
  PointListBufferPtr: 0x4f8,
  PointListBuffer: 0x4fa,
  CursorLemmings: 0x51e,
})

/** PROCESS code-segment tables read by the transcribed routines. */
export const PROCESS_CODE = Object.freeze({
  LemmStateInitTable: 0x7726, // 8-byte records, indexed by state
  StyleState6FxTable: 0x7df0, // 11 words, styles 1..11
})

export class NotTranscribed extends Error {}

/**
 * The fixed memory choices of tools/src/lib/x86/bind.js (the emulator's binder), repeated here
 * so the port can lay out the same image without the emulator; world.test.js asserts both
 * agree byte for byte. Real addresses are whatever DOS gave the game; these are bind.js's.
 */
export const BIND = Object.freeze({
  KERNEL_SEG: 0x0060, // kernel publics: trap stubs at offset i*4 (KERNEL_PUBLICS order)
  SHARED_SEG: 0x1000,
  CODE_SEG_START: 0x2000, // module code segments packed from here in bind order (16-byte rounded)
  UNRESOLVED_OFF: 0x1158, // UnresolvedExternalTrap (L2.EXE): unresolved imports point here
})
export const KERNEL_PUBLICS = [
  'AllocMem', 'GetMemPointer', 'FreeMem', 'GetFreeMem', 'MemError', 'DOSError', 'PrintF', 'PrintZ',
  'CallPublic', 'CheckPublic', 'RedirectCharOutput', 'RedirectCharInput', 'AddCmndTable', 'KernelError',
  'BindModule',
]

/**
 * Binds all modules the way L2.EXE's BindModule does (rules documented in
 * tools/src/lib/x86/bind.js, which does the same into emulator memory): shared chunks from 1000h
 * in bind order, code segments packed from BIND.CODE_SEG_START, exports registered (first one
 * wins), then each module's name and simple relocations applied to its code and shared chunk.
 * Unresolved imports (PROCESS `fLeavingIce`, TEXT `BOB`) are overwritten with
 * UNRESOLVED_OFF (segment KERNEL_SEG). Returns the bound images; pure JS, no emulator.
 * @param {(name: string) => Uint8Array} readModule  bytes of `<name>.RKO`
 */
export function bindImage(readModule) {
  const symbols = new Map()
  const reg = (name, seg, off) => { const k = name.toLowerCase(); if (!symbols.has(k)) symbols.set(k, { seg, off }) }
  KERNEL_PUBLICS.forEach((n, i) => reg(n, BIND.KERNEL_SEG, i * 4))
  const shared = new Uint8Array(0x10000)
  const mods = {}
  let sharedOff = SHARED_START
  let seg = BIND.CODE_SEG_START
  for (const name of BIND_ORDER) {
    const rko = parseRko(readModule(name))
    const code = rko.code.slice()
    shared.set(rko.sharedChunk, sharedOff)
    mods[name] = { rko, code, codeSeg: seg, sharedBase: sharedOff }
    for (const e of rko.exportDescriptors) {
      if (e.flags === 0) reg(e.name, BIND.SHARED_SEG, (sharedOff + e.offset) & 0xffff)
      else reg(e.name, seg, e.offset)
    }
    sharedOff += rko.sharedChunk.length
    seg += (rko.code.length + 15) >> 4
  }
  const rw = (mem) => ({
    rd: (o) => mem[o & 0xffff] | (mem[(o + 1) & 0xffff] << 8),
    wr: (o, v) => { mem[o & 0xffff] = v & 0xff; mem[(o + 1) & 0xffff] = (v >> 8) & 0xff },
  })
  const unresolved = []
  for (const name of BIND_ORDER) {
    const { rko, code, codeSeg, sharedBase } = mods[name]
    const applyName = (relocs, mem, memSeg) => {
      const { rd, wr } = rw(mem)
      for (const rel of relocs) {
        const nm = rko.names[rel.typeWord & 0x1fff]
        const sym = nm !== undefined ? symbols.get(nm.toLowerCase()) : undefined
        const t = rel.targetOffset
        const tw = rel.typeWord
        if (!sym) {
          unresolved.push({ module: name, name: nm, targetOffset: t })
          let v = BIND.UNRESOLVED_OFF
          if (!(tw & 0x2000)) v -= t + 2
          if (tw & 0x4000) wr(t, BIND.KERNEL_SEG)
          else if (tw & 0x8000) wr(t, v)
          else mem[t & 0xffff] = v & 0xff
          continue
        }
        if (tw & 0x4000) wr(t, sym.seg)
        else {
          let v = sym.off
          if (!(tw & 0x2000)) v -= t + 2
          if (tw & 0x8000) wr(t, rd(t) + v)
          else mem[t & 0xffff] = (mem[t & 0xffff] + v) & 0xff
        }
      }
      void memSeg
    }
    const applySimple = (relocs, mem, memSeg, base) => {
      const { rd, wr } = rw(mem)
      for (const rel of relocs) {
        const t = (base + rel.targetOffset) & 0xffff
        if (rel.mode & 1) wr(t, rd(t) + sharedBase)
        else if (!(rel.mode & 2)) wr(t, BIND.SHARED_SEG)
        else wr(t, memSeg)
      }
    }
    applyName(rko.sharedNameRelocs, shared, BIND.SHARED_SEG)
    applySimple(rko.sharedSimpleRelocs, shared, BIND.SHARED_SEG, sharedBase)
    // code blobs are < 64 KB: a 64 KB scratch window gives the original's 16-bit offset wrap
    const win = new Uint8Array(0x10000)
    win.set(code)
    applyName(rko.codeNameRelocs, win, codeSeg)
    applySimple(rko.codeSimpleRelocs, win, codeSeg, 0)
    code.set(win.subarray(0, code.length))
  }
  /** 64 KB starting at a module's code segment, as the CPU sees cs:[0..FFFFh] (later modules follow) */
  const segmentImage = (name) => {
    const base = mods[name].codeSeg
    const img = new Uint8Array(0x10000)
    for (const n of BIND_ORDER) {
      const rel = (mods[n].codeSeg - base) * 16
      if (rel + mods[n].code.length <= 0 || rel >= 0x10000) continue
      const from = Math.max(0, -rel)
      img.set(mods[n].code.subarray(from, Math.min(mods[n].code.length, 0x10000 - rel)), rel + from)
    }
    return img
  }
  return { modules: mods, shared, symbols, unresolved, segmentImage }
}

/**
 * Shared-segment layout as L2.EXE builds it: chunk bases in bind order (`at.VGA`, `at.L2`, ...),
 * PROCESS_VARS, every shared-chunk export of every module as absolute offsets, plus the bound
 * images (bindImage): `processCode` = PROCESS's code segment as the CPU sees it (64 KB, all
 * relocations applied, followed by L2's and BOBS256's code exactly where bind.js puts them - so
 * table reads past PROCESS's own tables see the same bytes as the original), `shared` = the
 * initial shared segment (all chunks, relocated).
 * @param {(name: string) => Uint8Array} readModule  bytes of `<name>.RKO`
 */
export function computeLayout(readModule) {
  const img = bindImage(readModule)
  const bases = {}
  const exports = {}
  for (const name of BIND_ORDER) {
    const { rko, sharedBase } = img.modules[name]
    bases[name] = sharedBase
    for (const e of rko.exportDescriptors) {
      const key = e.name.toLowerCase()
      if (e.flags === 0 && !(key in exports)) exports[key] = { name: e.name, off: (sharedBase + e.offset) & 0xffff }
    }
  }
  const at = { ...Object.fromEntries(BIND_ORDER.map((n) => [n, bases[n]])) }
  for (const [k, v] of Object.entries(PROCESS_VARS)) at[k] = bases.PROCESS + v
  // every shared-chunk export of every module (MAP, CURSOR, ObjList, CollIndex, Lemmings, ...)
  for (const [, { name, off: o }] of Object.entries(exports)) if (!(name in at)) at[name] = o
  // fLeavingIce: imported by PROCESS, exported by nobody - bound to UnresolvedExternalTrap's
  // offset, i.e. the byte at shared 1158h (inside VGA's chunk)
  at.fLeavingIce = BIND.UNRESOLVED_OFF
  return { bases, at, processCode: img.segmentImage('PROCESS'), shared: img.shared, codeSegs: Object.fromEntries(BIND_ORDER.map((n) => [n, img.modules[n].codeSeg])) }
}

/**
 * @param {object} o
 * @param {object} o.at          absolute shared offsets (computeLayout().at)
 * @param {Uint8Array} o.code    PROCESS's bound code segment (computeLayout().processCode)
 * @param {Uint8Array} [o.shared]  64 KB shared segment
 * @param {Uint8Array} [o.pmask]   64 KB PMASK bitmap segment
 * @param {Record<number, Uint8Array>} [o.far]  other 64 KB segments by segment value (animation
 *   data, the terrain map cells at MAP.mapSeg, the Blocker field map at SpareBlockSeg, ...)
 * @param {(seg:number, off:number) => number} [o.readFar16]  fallback reader for segments not in `far`
 * @param {object} [o.registry]  transcribed routines (registry.js getRegistry()); states,
 *   activations and named routines are looked up here
 * @param {object} [o.ext]       overrides by name, checked before the registry (tests: stubs)
 * @param {{seg: number, bytes: Uint8Array}[]} [o.linear]  linear memory regions starting at paragraph
 *   `seg` (the tile graphics at MAP.tileSeg + tile*8: 128 KB, more than one segment) - used by the
 *   VGA.RKO terrain edits (tools/src/game/vga/mem.js)
 * @param {object} [o.vga]       VGA hardware model (tools/src/game/vga/hw.js createVgaHw): VRAM
 *   planes, registers, port log - written by the terrain edits' block redraws
 */
export function createWorld({ at, code, shared = new Uint8Array(0x10000), pmask = new Uint8Array(0x10000), far = {}, readFar16, registry, ext = {}, linear = [], vga = null }) {
  const segOf = (seg) => {
    const m = far[seg & 0xffff]
    if (!m) throw new NotTranscribed(`far segment ${(seg & 0xffff).toString(16)} not supplied to the world`)
    return m
  }
  const w = {
    at,
    code,
    shared,
    pmask,
    far,
    linear,
    vga,
    registry: registry ?? { states: new Map(), activations: new Map(), routines: new Map() },
    ext,
    rd8: (off) => shared[off & 0xffff],
    rd16: (off) => shared[off & 0xffff] | (shared[(off + 1) & 0xffff] << 8),
    wr8: (off, v) => { shared[off & 0xffff] = v & 0xff },
    wr16: (off, v) => { shared[off & 0xffff] = v & 0xff; shared[(off + 1) & 0xffff] = (v >> 8) & 0xff },
    /** byte/word at seg:off of a far segment (16-bit offset wrap, like the original) */
    farRd8: (seg, off) => segOf(seg)[off & 0xffff],
    farRd16(seg, off) {
      if (!far[seg & 0xffff] && readFar16) return readFar16(seg, off)
      const m = segOf(seg)
      return m[off & 0xffff] | (m[(off + 1) & 0xffff] << 8)
    },
    farWr8: (seg, off, v) => { segOf(seg)[off & 0xffff] = v & 0xff },
    farWr16: (seg, off, v) => { const m = segOf(seg); m[off & 0xffff] = v & 0xff; m[(off + 1) & 0xffff] = (v >> 8) & 0xff },
    /** word in PROCESS's code segment (cs:[off]) */
    cs8: (off) => code[off & 0xffff],
    cs16: (off) => code[off & 0xffff] | (code[(off + 1) & 0xffff] << 8),
    /**
     * Calls a routine by its original name: `ext[name]` (test stubs), else the registry's
     * transcription (reg.ext), else NotTranscribed. Convention for named routines:
     * `fn(w, regs)` with the input registers as an object ({si, cx, dx, ...}); returns the
     * output registers/flags the callers use ({cf, ax, ...}) or undefined.
     */
    call(name, regs = {}) {
      const f = ext[name] ?? w.registry.routines.get(name)
      if (!f) throw new NotTranscribed(`${name} is not transcribed and no ext.${name} was supplied`)
      return f(w, regs)
    },
  }
  /** animation data behind far pointers (LemmingLoadList / Lemming.anim) */
  w.readFar16 = (seg, off) => w.farRd16(seg, off)
  return w
}

// 16-bit helpers shared by the transcriptions
export const u16 = (v) => v & 0xffff
export const s16 = (v) => (v << 16) >> 16
export const s8 = (v) => (v << 24) >> 24
