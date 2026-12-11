/**
 * Differential harness for tools/src/game/l2/mainloop.js: the ORIGINAL in-level loop in the
 * emulator vs runFrame on the JS-built level, frame by frame.
 *
 * Emulator side (`createOriginalLoop`): the setup harness (harness.js) up to InitProcess, then
 * StartNewGame's tail from the CALLF InitProcess (0x3A7) runs until MainLoop's head (0x3EA),
 * where a trap pauses it. A frame = KeyboardISR (via an `pushf / call far / retf` thunk, port 60h
 * answering the scan code) per key, TimerISR (same thunk) until MainLoop's waits pass, then the
 * body from 0x3FA until execution is back at 0x3EA (or MLOut returns to the far sentinel). INT
 * 33h fn 3 answers the injected mouse (input.js mouseInt33); the old INT 08h vector and the
 * music driver are iret traps (the driver logs AH/AL).
 *
 * VGA, two modes, the same on both sides:
 *  - 'oracle': the original VGA.RKO runs everywhere. JS side: `createVgaOracle(m)` = a second
 *    emulator CPU whose memory IS the JS machine's flat memory (same layout), so ctx.vga[name]
 *    runs the original routine in place. This checks the L2 transcriptions against real VGA
 *    behaviour (object animation, AddBOB frame advance, fades, fill pixels, panel bookkeeping).
 *  - 'stub': VGA routines without an l2/vga.js transcription are trapped on the emulator and
 *    replaced by STUB_MODELS on both sides (small deterministic models), call names logged.
 *
 * Bytes the JS side does not reproduce (stack state) are copied from the emulator before each
 * compare: pTopStack (L2+0Eh), the old INT 08h vector (L2+493Eh, harness-written), TimerISR's
 * saved SS:SP and private stack (L2+4958h..4B5Ah).
 */
import { bindModules, SHARED_SEG, KERNEL_SP } from '../../../src/lib/x86/bind.js'
import { createMachine, runSession, runStartNewGame, diffMemory, readGameFile, DRIVER_SEG } from './harness.js'
import { readAsset } from '../../testutil.js'
import { setupLevel } from '../../../src/game/l2/setup.js'
import { createFrameContext, enterMainLoop, runFrame, memoryOnlyVga, ML } from '../../../src/game/l2/mainloop.js'
import { mouseInt33 } from '../../../src/game/l2/input.js'
import { SC } from '../../../src/game/l2/scroll.js'
import { DRIVER_AL_SERVICES } from '../../../src/game/l2/sound.js'
import { trackCoverage } from './mainloop-coverage.js'

class StopAt extends Error {}

const THUNK_SEG = 0x0510
const L2_CODE = { TimerISR: 0x26b0, KeyboardISR: 0x2351, MainLoop: 0x3ea, MainLoopBody: 0x3fa, InitProcessCall: 0x3a7, RestartGame: 0x5d9 }
/** L2-chunk byte ranges not reproduced by the JS side */
export const NOT_REPRODUCED = [[0x000e, 2], [0x493e, 4], [0x4958, 0x4b5a - 0x4958]]

/** deterministic stand-ins for the other VGA routines (stub mode), over shared-segment accessors */
export const STUB_MODELS = {
  AnimateBlockObject: (a, r) => { const f = a.r16(r.di + 6) + 1; if (f >= 4) { a.w16(r.di + 6, 0); return { ax: 0, cf: 0 } } a.w16(r.di + 6, f); return { ax: f, cf: 1 } },
  AnimateBlockObjectDn: (a, r) => { const f = a.r16(r.di + 6); if (f === 0) return { ax: 0, cf: 0 }; a.w16(r.di + 6, f - 1); return { ax: f - 1, cf: 1 } },
  AddBOB: (a, r) => ({ ax: r.ax, bx: r.bx, cf: 0 }),
  DTGetVal: (a, r) => { const al = r.ax & 0xff; return { ax: (((al % 10) + 0x30) << 8) | ((Math.floor(al / 10) + 0x30) & 0xff) } },
  FadePalette: (a) => { a.w8(a.at.fFade, a.r8(a.at.fFade) & ~0x0d) },
}
STUB_MODELS.AnimateSpriteObject = STUB_MODELS.AnimateBlockObject
STUB_MODELS.AnimateSpriteObjectDn = STUB_MODELS.AnimateBlockObjectDn
/** VGA routines the loop reaches (L2 and PROCESS callers) */
export const LOOP_VGA = ['ReplaceBack', 'FadePalette', 'PrepareForDraw', 'DrawTopStrip', 'DrawBottomStrip', 'DrawLeftStrip', 'DrawRightStrip',
  'AnimateBlockObject', 'AnimateBlockObjectDn', 'AnimateSpriteObject', 'AnimateSpriteObjectDn', 'AddBOB', 'DrawABackBlock', 'DrawFillPixels',
  'DrawBOBs', 'DrawLemmings', 'DrawPanel', 'DTGetVal', 'SetScroll', 'CycleOutline', 'DrawCursor', 'MakeCursorFan', 'MakeCursorBox',
  'MakeCursorCross', 'DrawPointList', 'DrawExpPoints', 'PutPixelInBack', 'PutBOBInBack', 'TakeBOBFromBack', 'ClearVRAM']

const regsIn = (c) => ({ ax: c.ax, bx: c.bx, cx: c.cx, dx: c.dx, si: c.si, di: c.di, bp: c.bp })

/**
 * The original loop in the emulator.
 * @param {object} o  level, lemmings, mode ('oracle'|'stub'), poke(cpu, l2) to adjust shared
 *   variables before the tail runs (applied to the JS side by the caller too)
 */
export function createOriginalLoop({ level, lemmings = 60, mode = 'oracle', poke, readFile } = {}) {
  const h = createMachine({ readFile })
  runSession(h)
  runStartNewGame(h, { level, lemmings })
  const { cpu, machine } = h
  const l2seg = machine.modules.L2.codeSeg
  const S = SHARED_SEG
  const L = (o) => (h.l2 + o) & 0xffff
  const vgaLog = []
  const driverLog = []
  let mouse = { x: 0xb8, y: 0x60, buttons: 0 }
  let scan = 0
  // hooks
  const prevInt = cpu.onInt
  cpu.onInt = (n, c) => {
    if (n === 0x33 && c.ax === 3) { const r = mouseInt33(mouse); c.cx = r.cx; c.dx = r.dx; c.bx = r.bx; return true }
    return prevInt(n, c)
  }
  cpu.onPortIn = (port) => (port === 0x60 ? scan : 0xffffffff)
  cpu.addTrap(DRIVER_SEG, 0, (c) => { driverLog.push(DRIVER_AL_SERVICES.has(c.ah) ? { drv: 'music', ah: c.ah, al: c.al } : { drv: 'music', ah: c.ah }) }, 'iret')
  cpu.addTrap(DRIVER_SEG, 0x10, () => {}, 'iret') // old INT 08h handler
  cpu.write16(S, L(0x493e), 0x10); cpu.write16(S, L(0x4940), DRIVER_SEG)
  const thunk = (off, target) => cpu.load(THUNK_SEG, off, Uint8Array.from([0x9c, 0x9a, target & 0xff, target >> 8, l2seg & 0xff, l2seg >> 8, 0xcb]))
  thunk(0, L2_CODE.TimerISR)
  thunk(0x10, L2_CODE.KeyboardISR)
  // VGA
  const dp = machine.sym('DrawPanel')
  cpu.traps.delete(cpu.lin(dp.seg, dp.off))
  if (mode === 'stub') {
    const acc = accessorsEmu(cpu, h)
    for (const name of LOOP_VGA) {
      const t = machine.sym(name)
      cpu.addTrap(t.seg, t.off, (c) => {
        vgaLog.push(name)
        const o = STUB_MODELS[name]?.(acc, regsIn(c))
        if (o) c.set(o)
      }, 'far')
    }
  }
  let restarted = false
  cpu.addTrap(l2seg, L2_CODE.RestartGame, (c) => { restarted = true; c.push(c.ds); c.ip = L2_CODE.RestartGame + 1 }, 'none')
  cpu.addTrap(l2seg, L2_CODE.MainLoop, () => { throw new StopAt() }, 'none')
  poke?.(cpu, h.l2, h)
  // StartNewGame's tail: CALLF InitProcess .. MainLoop
  cpu.set({ ds: S, es: S, ss: S, sp: KERNEL_SP })
  try { cpu.call(l2seg, L2_CODE.InitProcessCall, { maxSteps: 400_000_000 }); throw new Error('tail returned') } catch (e) { if (!(e instanceof StopAt)) throw e }
  trackCoverage(cpu, l2seg)
  const isr = (off) => cpu.call(THUNK_SEG, off, { maxSteps: 50_000_000 })
  return {
    h, cpu, vgaLog, driverLog,
    frame(input = {}) {
      if (input.mouse) mouse = { ...mouse, ...input.mouse }
      for (const k of input.keys ?? []) { scan = k; isr(0x10) }
      let ticks = 0
      const want = input.ticks ?? 4
      while (ticks < want || cpu.read16(S, L(ML.TimerTick)) < 4 || cpu.read16(S, L(SC.SwapFlag)) === 0xff) { isr(0); ticks++ }
      cpu.sr[1] = l2seg
      cpu.ip = L2_CODE.MainLoopBody
      cpu.stop = { cs: 0xf000, ip: 0xfff0, sp: KERNEL_SP }
      restarted = false
      try {
        cpu.run({ maxSteps: 400_000_000 })
        return { exit: 'MLOut', ticks }
      } catch (e) {
        if (!(e instanceof StopAt)) throw e
        return { exit: restarted ? 'restart' : null, ticks }
      } finally { cpu.stop = null }
    },
  }
}

function accessorsEmu(cpu, h) {
  const S = SHARED_SEG
  return { at: atOf(h), r16: (o) => cpu.read16(S, o & 0xffff), w16: (o, v) => cpu.write16(S, o & 0xffff, v & 0xffff), r8: (o) => cpu.read8(S, o & 0xffff), w8: (o, v) => cpu.write8(S, o & 0xffff, v & 0xff) }
}
function accessorsJs(m) {
  return { at: m.at, r16: (o) => m.s16(o), w16: (o, v) => m.ws16(o, v), r8: (o) => m.s8(o), w8: (o, v) => m.ws8(o, v) }
}
let atCache = null
function atOf(h) {
  if (!atCache) atCache = { fFade: h.machine.sym('fFade').off }
  return atCache
}

/**
 * The original VGA.RKO run in place on the JS machine's memory (second emulator CPU over m.mem).
 * Returns a ctx.vga object: name -> (regs) => output registers.
 */
export function createVgaOracle(m, { log } = {}) {
  const mach = bindModules({ readModule: (n) => readAsset(`${n}.RKO`) })
  const cpu = mach.cpu
  cpu.mem = m.mem
  cpu.codeMark.fill(0)
  cpu.flushCache()
  m.kmem.install(mach)
  for (const n of ['L2', 'VGA', 'PROCESS']) if (mach.modules[n].codeSeg !== m.codeSeg[n]) throw new Error(`code segment mismatch ${n}`)
  cpu.onInt = (n) => n === 0x10 || n === 0x33
  return new Proxy({}, {
    get(_, name) {
      if (typeof name !== 'string') return undefined
      let t
      try { t = mach.sym(name) } catch { return undefined }
      if (t.module !== 'VGA') return undefined
      return (regs = {}) => {
        log?.push(name)
        cpu.set({ ax: 0, bx: 0, cx: 0, dx: 0, si: 0, di: 0, bp: 0, ...regs, ds: regs.ds ?? SHARED_SEG, es: SHARED_SEG, ss: SHARED_SEG, sp: KERNEL_SP })
        cpu.call(t.seg, t.off, { maxSteps: 100_000_000 })
        return cpu.regs()
      }
    },
    has(_, name) { try { return mach.sym(name).module === 'VGA' } catch { return false } },
  })
}

/** ctx.vga for stub mode: l2/vga.js transcriptions + STUB_MODELS (others no-ops), names logged */
export function createVgaStubs(m, log) {
  const real = memoryOnlyVga(m)
  const acc = accessorsJs(m)
  const v = { ...real }
  for (const name of LOOP_VGA) v[name] = (regs) => { log.push(name); return STUB_MODELS[name]?.(acc, regs) }
  return v
}

/**
 * Both sides of one level: { orig, ctx, frame(input) -> {exit, diff, drivers} }. `pokeJs(m)`
 * must mirror `poke` (shared-variable adjustments before the tail).
 */
export function createPair({ level, lemmings = 60, mode = 'oracle', poke, pokeJs, readFile = readGameFile } = {}) {
  const orig = createOriginalLoop({ level, lemmings, mode, poke, readFile })
  const m = setupLevel({ readModule: (n) => readAsset(`${n}.RKO`), readFile, level, lemmings })
  pokeJs?.(m)
  const jsVgaLog = []
  const vga = mode === 'oracle' ? createVgaOracle(m) : createVgaStubs(m, jsVgaLog)
  const ctx = createFrameContext(m, { vga })
  enterMainLoop(ctx)
  const sync = () => {
    const sb = SHARED_SEG << 4
    for (const [off, n] of NOT_REPRODUCED) {
      const a = sb + ((orig.h.l2 + off) & 0xffff)
      m.mem.set(orig.cpu.mem.subarray(a, a + n), a)
    }
  }
  sync()
  return {
    orig, ctx, m, jsVgaLog,
    diff(max = 8) { sync(); return diffMemory(orig.h, m.mem, max) },
    frame(input) {
      const a = orig.frame(input)
      const b = runFrame(ctx, input)
      return { emu: a, js: b }
    },
  }
}
