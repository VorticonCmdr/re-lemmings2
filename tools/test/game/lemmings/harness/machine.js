/**
 * The emulated original + the JS world, side by side (one per test file; binding takes
 * ~100 ms). See README.md in src/game/lemmings for the memory model and "How to add a state".
 *
 * Both sides run on identical copies of: the shared segment, the PMASK bitmap and the far
 * segments the lemming code reaches (animation data, terrain map cells, Blocker field map).
 * Routines that a test does not want to run for real are *stubbed* on both sides: on the
 * emulator a trap replaces the routine (near or far return), in the JS world `w.ext[name]`
 * overrides the registry. Both log `[name, ...input registers]` and call the same oracle
 * function on their own memory, so the call sequences and the effects compare exactly.
 */
import { bindModules, SHARED_SEG, KERNEL_SP } from '../../../../src/lib/x86/bind.js'
import { readAsset } from '../../../testutil.js'
import { computeLayout, createWorld } from '../../../../src/game/lemmings/world.js'
import { LEMMING_SIZE, L } from '../../../../src/game/lemmings/record.js'
import { getRegistry } from '../../../../src/game/lemmings/registry.js'
import { parseAsm } from './asm.js'
import { makeSymbolizer } from './symbols.js'
import { attachVga } from '../../vga/harness.js'

export { SHARED_SEG }

/** PROCESS code tables the harness needs. */
export const DISPATCH_TABLE = 0x29a // LemmStateDispatchTable, 139 words
export const ACTIVATION_TABLE = 0x7c15 // SkillActivationTable, 139 words
export const STATE_COUNT = 139

/**
 * Default stubs: routines that stay stubbed in every test while they are not transcribed
 * (registered); a test can override a spec, add stubs for other routines, or pass `false` to
 * run one for real. Spec: `{ in: [input registers logged and passed], fn?(m, regs) -> outputs }`
 * where `m` is the side's memory (rd8, rd16, wr8, wr16, pmask, farRd8/16, farWr8/16, at) and outputs are
 * registers/flags written back ({cf, bx, ...}).
 */
export const STD_STUBS = {
  // PROCESS routines (near)
  ClearAttractorFlags: { in: [] },
  RestampAllAttractors: { in: [] },
  ClearBlockerMap: { in: [] },
  RebuildBlockerMap: { in: [] },
  ProcessObjSlots: { in: [] },
  CheckProjectilesVsBalloons: { in: [] },
  NukeNextLemming: { in: [] },
  // "found" for some positions; the segment lies in ChainBase
  FindChainSegmentAtLemming: {
    in: ['si'],
    fn(m, { si }) {
      const x = m.rd16(si + L.x)
      const y = m.rd16(si + L.y)
      if (((x ^ y) & 0x0f) !== 0) return { cf: 0 }
      return { cf: 1, bx: (m.at.ChainBase + 0x10 + ((x & 3) * 0x1e)) & 0xffff, di: m.at.ChainBase }
    },
  },
  PlaceLemmingOnChainSegment: { in: ['si', 'bx', 'di'] },
  // removes some lemmings (exercises TotalIn counting)
  CheckLemmingTerrainTriggers: {
    in: ['si'],
    fn(m, { si }) { if ((m.rd16(si + L.y) & 7) === 3) m.wr16(si + L.x, 0xffff) },
  },
  // other modules (far; VGA.RKO's AddBOB, DrawPointList, DrawExpPoints, MakeCursorBox/Cross run
  // for real on both sides, tools/src/game/vga registerVgaDrawImports)
  AnimateObject: { in: ['di'], fn: (m, { di }) => ({ zf: m.rd16(di + 6) & 1, bx: 0 }) },
  PlayTune: { in: ['ax'] },
  CheckBackCollision: { in: [] }, // L2.RKO, called by CheckCursor when no lemming is under the cursor
}

/** Stub for an untranscribed SkillActivationTable entry n: state = n, category 0, CF = 0. */
export const activationStub = (n) => ({
  in: ['si', 'dx'],
  fn(m, { si }) { m.wr16(si + L.state, n); m.wr8(m.at.TransitionCategory, 0); return { cf: 0 } },
})
/** Stub for an untranscribed state handler: does nothing (logged). */
export const stateStub = () => ({ in: ['si'] })

let cached = null

/** One bound machine + JS world per test file. */
export function setup() {
  if (cached) return cached
  const machine = bindModules({ readModule: (n) => readAsset(`${n}.RKO`) })
  const cpu = machine.cpu
  const layout = computeLayout((n) => readAsset(`${n}.RKO`))
  const { at } = layout
  const pmaskSeg = machine.alloc(0x10000)
  const animSeg = machine.alloc(0x10000)
  const mapSeg = machine.alloc(0x10000)
  const blockSeg = machine.alloc(0x10000)
  cpu.write16(SHARED_SEG, at.PMASK + 6, pmaskSeg)
  const procSeg = machine.modules.PROCESS.codeSeg
  const registry = getRegistry()
  const farSegs = [animSeg, mapSeg, blockSeg]
  const linOf = (seg) => seg << 4
  const sharedLin = SHARED_SEG << 4
  const emuShared = cpu.mem.subarray(sharedLin, sharedLin + 0x10000)
  const emuPmask = cpu.mem.subarray(linOf(pmaskSeg), linOf(pmaskSeg) + 0x10000)
  const emuFar = Object.fromEntries(farSegs.map((s) => [s, cpu.mem.subarray(linOf(s), linOf(s) + 0x10000)]))

  const oracle = { log: [] }
  /** the emulator's memory with the world's accessor names (for stub oracles and generators) */
  const emuMem = {
    at,
    pmask: emuPmask,
    rd8: (off) => emuShared[off & 0xffff],
    rd16: (off) => cpu.read16(SHARED_SEG, off),
    wr8: (off, v) => { emuShared[off & 0xffff] = v & 0xff },
    wr16: (off, v) => cpu.write16(SHARED_SEG, off, v),
    farRd8: (seg, off) => cpu.read8(seg, off),
    farRd16: (seg, off) => cpu.read16(seg, off),
    farWr8: (seg, off, v) => cpu.write8(seg, off, v),
    farWr16: (seg, off, v) => cpu.write16(seg, off, v),
  }

  const ext = {}
  const world = createWorld({
    at,
    code: layout.processCode,
    far: Object.fromEntries(farSegs.map((s) => [s, new Uint8Array(0x10000)])),
    registry,
    ext,
  })
  const procAsm = parseAsm('PROCESS.asm')

  // ---------------------------------------------------------------- traps and stubs
  const myTraps = new Map() // lin -> trap object we installed
  const addTrap = (seg, off, fn, ret) => {
    const lin = cpu.lin(seg, off)
    if (myTraps.has(lin)) throw new Error(`two stubs at ${seg.toString(16)}:${off.toString(16)}`)
    cpu.addTrap(seg, off, fn, ret)
    myTraps.set(lin, cpu.traps.get(lin))
    return lin
  }
  const removeTrap = (lin) => { cpu.traps.delete(lin); myTraps.delete(lin) }

  const handlerOf = (state) => cpu.read16(procSeg, DISPATCH_TABLE + state * 2)
  const activationOf = (n) => cpu.read16(procSeg, ACTIVATION_TABLE + n * 2)

  /** Where a stub name lives: {seg, off, ret}. */
  function stubTarget(name) {
    let m = /^Activate_(\d+)$/.exec(name)
    if (m) return { seg: procSeg, off: activationOf(+m[1]), ret: 'near' }
    m = /^LemmState_(\d+)$/.exec(name)
    if (m) return { seg: procSeg, off: handlerOf(+m[1]), ret: 'near' }
    const off = procAsm.labelOff.get(name)
    if (off !== undefined) return { seg: procSeg, off, ret: 'near' }
    const sym = machine.symbols.get(name.toLowerCase())
    if (sym && sym.kind === 'code') return { seg: sym.seg, off: sym.off, ret: 'far' }
    throw new Error(`cannot stub ${name}: neither a PROCESS label nor a code export`)
  }

  /**
   * Installs stubs (name -> spec) on both sides; returns a function that removes them.
   * `Activate_<n>` / `LemmState_<n>` names stub SkillActivationTable / LemmStateDispatchTable
   * entries; on the emulator the entry number is taken from BX (= 2n at the table call) /
   * Lemming.state, and stubs that share a routine are installed once.
   */
  function installStubs(specs) {
    const lins = []
    const names = []
    const byTarget = new Map()
    for (const [name, spec] of Object.entries(specs)) {
      const t = stubTarget(name)
      const key = `${t.seg}:${t.off}`
      if (!byTarget.has(key)) byTarget.set(key, { t, list: [] })
      byTarget.get(key).list.push([name, spec])
      // JS side
      if (Object.prototype.hasOwnProperty.call(ext, name)) throw new Error(`stub ${name} installed twice`)
      ext[name] = (w, regs = {}) => {
        oracle.log.push(['js', name, ...spec.in.map((r) => regs[r])])
        return spec.fn?.(w, regs)
      }
      names.push(name)
    }
    for (const { t, list } of byTarget.values()) {
      const pick = (c) => {
        const [first] = list[0]
        if (first.startsWith('Activate_')) {
          const n = (c.bx >> 1) & 0xff
          return list.find(([nm]) => nm === `Activate_${n}`) ?? [`Activate_${n}?`, activationStub(n)]
        }
        if (first.startsWith('LemmState_')) {
          const n = cpu.read16(SHARED_SEG, c.si + L.state)
          return list.find(([nm]) => nm === `LemmState_${n}`) ?? [`LemmState_${n}?`, stateStub()]
        }
        return list[0]
      }
      lins.push(addTrap(t.seg, t.off, (c) => {
        const [name, spec] = pick(c)
        const regs = Object.fromEntries(spec.in.map((r) => [r, c[r]]))
        oracle.log.push(['emu', name, ...spec.in.map((r) => regs[r])])
        const out = spec.fn?.(emuMem, regs)
        if (out) c.set(out)
      }, t.ret))
    }
    return () => {
      for (const lin of lins) removeTrap(lin)
      for (const n of names) delete ext[n]
    }
  }

  /**
   * The stub set for a test: STD_STUBS entries that are not registered (transcribed), plus
   * unregistered activations (Activate_<n>), plus (stubStates) unregistered state handlers,
   * then the test's own `stubs` (spec, `true` = the STD_STUBS spec, `false` = run for real),
   * minus the routine under test.
   */
  function stubSet({ stubs = {}, stubStates = false, exclude = [] } = {}) {
    const out = {}
    for (const [n, s] of Object.entries(STD_STUBS)) if (!registry.routines.has(n)) out[n] = s
    for (let n = 0; n < STATE_COUNT; n++) if (!registry.activations.has(n)) out[`Activate_${n}`] = activationStub(n)
    if (stubStates) {
      const transcribed = new Set([...registry.states.keys()].map(handlerOf))
      for (let s = 0; s < STATE_COUNT; s++) {
        if (registry.states.has(s)) continue
        if (transcribed.has(handlerOf(s))) throw new Error(`handler ${handlerOf(s).toString(16)} shared by registered and unregistered states (${s})`)
        out[`LemmState_${s}`] = stateStub()
      }
    }
    for (const [n, s] of Object.entries(stubs)) {
      if (s === false) delete out[n]
      else out[n] = s === true ? STD_STUBS[n] : s
    }
    for (const n of exclude) delete out[n]
    return out
  }

  /** Runs fn with every harness trap removed (used by the generators to run real code). */
  function withoutStubs(fn) {
    const saved = [...myTraps]
    for (const [lin] of saved) cpu.traps.delete(lin)
    try { return fn() } finally { for (const [lin, t] of saved) cpu.traps.set(lin, t) }
  }

  const symbolize = makeSymbolizer(layout, emuMem.rd16)

  const h = {
    machine, cpu, at, layout, registry, oracle, world, emuMem, symbolize,
    procSeg, pmaskSeg, animSeg, mapSeg, blockSeg, farSegs,
    emuShared, emuPmask, emuFar,
    handlerOf, activationOf, installStubs, stubSet, withoutStubs, stubTarget,
    lemmingSi: (i) => (at.Lemmings + i * LEMMING_SIZE) & 0xffff,
    /** PROCESS code offset of a label (or the number itself) */
    procOffset: (r) => (typeof r === 'number' ? r : (() => {
      const o = procAsm.labelOff.get(r)
      if (o === undefined) throw new Error(`no PROCESS label ${r}`)
      return o
    })()),
    /** copy the emulator's shared segment, PMASK and far segments into the JS world; clears the call log */
    sync() {
      world.shared.set(emuShared)
      world.pmask.set(emuPmask)
      for (const s of farSegs) world.far[s].set(emuFar[s])
      oracle.log.length = 0
    },
    /**
     * Call a routine on the emulator: a PROCESS offset or label (near unless far), or
     * ['MODULE', codeOffset] (far by default). DS = shared segment.
     */
    callEmu(target, regs = {}, far = false, maxSteps = 2_000_000) {
      if (Array.isArray(target)) {
        machine.call(target, { far: far || target[0] !== 'PROCESS', regs: { ds: SHARED_SEG, ...regs }, maxSteps })
      } else {
        machine.call(['PROCESS', h.procOffset(target)], { far, regs: { ds: SHARED_SEG, ...regs }, maxSteps })
      }
      return cpu
    },
    /**
     * Calls a PROCESS routine that may abandon its caller (`pop ax` + jmp, e.g. DivertIfClimber):
     * a fake caller frame catches the return to the caller's caller. Returns {cpu, abandoned}.
     */
    callEmuAbandoning(target, regs = {}, maxSteps = 2_000_000) {
      const S = KERNEL_SP
      const CATCH = 0xfff0
      let abandoned = false
      cpu.write16(SHARED_SEG, S - 2, CATCH)
      const lin = addTrap(procSeg, CATCH, (c) => { abandoned = true; c.sp = S - 2; c.ip = 0xfffe }, 'none')
      try {
        machine.call(['PROCESS', h.procOffset(target)], { far: false, regs: { ds: SHARED_SEG, ss: SHARED_SEG, sp: S - 2, ...regs }, maxSteps })
      } finally { removeTrap(lin) }
      return { cpu, abandoned }
    },
    /**
     * Differences between the two sides (shared segment from 1000h - below is the kernel
     * stack -, PMASK, far segments): [{where, off, name, emu, js}], at most `max`.
     */
    diffs(max = 8) {
      const out = []
      const cmp = (where, a, b, from, nameOf) => {
        if (Buffer.from(a.buffer, a.byteOffset + from, a.length - from).equals(Buffer.from(b.buffer, b.byteOffset + from, b.length - from))) return
        for (let i = from; i < a.length && out.length < max; i++) {
          if (a[i] !== b[i]) out.push({ where, off: i, name: nameOf(i), emu: a[i], js: b[i] })
        }
      }
      cmp('shared', emuShared, world.shared, 0x1000, symbolize)
      const stride = emuMem.rd16(at.PMASK) || 1
      cmp('PMASK', emuPmask, world.pmask, 0, (i) => `byte ${i.toString(16)} (row ${Math.floor(i / stride)}, x ${(i % stride) * 8}..${(i % stride) * 8 + 7})`)
      const segName = { [animSeg]: 'anim', [mapSeg]: 'map', [blockSeg]: 'blocker' }
      for (const s of farSegs) cmp(`${segName[s]} seg ${s.toString(16)}`, emuFar[s], world.far[s], 0, (i) => `+${i.toString(16)}`)
      return out
    },
    /** '' or a readable description of the first differences */
    memDiff() {
      return h.diffs().map((d) => `${d.where} ${d.name} [${d.off.toString(16)}]: emu=${d.emu.toString(16)} js=${d.js.toString(16)}`).join('; ')
    },
    /** ext-call sequences of both sides, stripped of their side tag */
    calls() {
      const fmt = (r) => r.slice(1).map((v) => (typeof v === 'number' ? v.toString(16) : String(v))).join(',')
      return { emu: oracle.log.filter((r) => r[0] === 'emu').map(fmt), js: oracle.log.filter((r) => r[0] === 'js').map(fmt) }
    },
  }
  cached = h
  // VGA.RKO's terrain edits (PutBOBInBack, TakeBOBFromBack, PutPixelInBack) run for real on both
  // sides: sprite banks, tile graphics, VRAM/ports and their invariants (tools/test/game/vga/harness.js)
  attachVga(h)
  return h
}
