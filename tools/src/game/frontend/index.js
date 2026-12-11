/**
 * The game from the title screen, stepped one displayed frame at a time (DOM-free; the browser
 * page and the tests drive it the same way):
 *
 *   const fe = createFrontend({ readModule, readFile, storage, gal })
 *   for (;;) { const r = fe.step(input); if (r.done) break }   // r.mode: 'gal' | 'level' | 'anim'
 *   fe.image()  -> {width, height, data}  (the VGA model, vga/image.js)
 *
 * ColdStart (flow.js) runs as a generator on one machine (l2/machine.js) that lives for the whole
 * session: the menus (.GAL scripts through `gal`), the level (l2/setup.js StartNewGame +
 * l2/mainloop.js runFrame with the full JS VGA, platform/vga.js) and back, the progress record,
 * SAVE.DAT, L2.INI.
 *
 * Input per step: { mouse: {x, y, buttons} in screen pixels (0..319, 0..199), keys: [scan codes,
 * make and break, as INT 09h delivers them], chars: [bytes for DOS console input (AH=6): ASCII,
 * or 0 followed by a scan code for extended keys], ticks }.
 *
 * `gal` (injected): `(fe) => function* (regs) -> {cf}`, one `yield` per displayed frame (the
 * value passed to next() is the step's input). The GAL runtime calls the L2 publics by name
 * through `fe.publics` (publics.js). Without one, `stubGal` answers every screen at once from a
 * script of answers (tests).
 */
import { createSetupMachine } from '../l2/machine.js'
import { StartNewGame } from '../l2/setup.js'
import { createLevelWorld } from '../l2/adapter.js'
import { createFrameContext, enterMainLoop, runFrame } from '../l2/mainloop.js'
import * as l2vga from '../l2/vga.js'
import { createJsVga, getMemPointerExt } from '../platform/vga.js'
import { vgaToRgba } from '../vga/image.js'
import { GALSetMode, SetLevelColours } from '../vga/palette.js'
import { ClearVRAM } from '../vga/background.js'
import { ColdStart } from './flow.js'
import { publics } from './publics.js'
import { memoryStorage } from './storage.js'
import { FE } from './layout.js'
import { formatIni, readPrefs } from './ini.js'
import { createDos } from '../gal/runtime.js'
import { runtimeGal } from './galbridge.js'

/**
 * The machine the port pretends to be. biosSum/bootSum: the fingerprint ColdStart compares with
 * L2.INI's Bios/Boot keys (the shipped L2.INI's values, so the game is not in restricted mode).
 * Retrace timing: PIT ticks of one retrace pulse / one active display at 70.086 Hz (VGA mode 13h:
 * 449 lines of which 2 are vertical sync), minus the measuring overhead. Vectors: the interrupt
 * vectors the game saves at start (a BIOS-like INT 08h/09h, a mouse driver at INT 33h).
 */
export const HW_DEFAULTS = Object.freeze({
  biosSum: 650,
  bootSum: 23087,
  retraceTicks: 0x004c,
  displayTicks: 0x4246,
  overheadTicks: 0x0008,
  vectors: { 0x08: { off: 0xfea5, seg: 0xf000 }, 0x09: { off: 0xe987, seg: 0xf000 }, 0x33: { off: 0x0010, seg: 0xc800 } },
})

/** level-time INPUT units from screen pixels (InitMouseRange's 30h..2B0h halved, cursor hot spot at -18h/-8) */
export const levelMouse = (mouse) => mouse && ({ x: Math.max(0, Math.min(320, mouse.x)) + 0x18, y: Math.max(0, Math.min(200, mouse.y)) + 8, buttons: mouse.buttons ?? 0 })

/**
 * @param {object} o
 * @param {(name: string) => Uint8Array} o.readModule
 * @param {(dosPath: string) => Uint8Array|null} o.readFile  the game files (read-only)
 * @param {object} [o.storage]  writable files (storage.js; default: in memory)
 * @param {(fe) => (regs) => Generator} [o.gal]  GAL.RKO's gal (default: the JS GAL runtime,
 *   galbridge.js; tests: stubGal)
 * @param {object} [o.hw]  HW_DEFAULTS overrides
 * @param {(drv, {name, bytes}) => number} [o.driverInit]  AH a sound driver's init call returns
 * @param {boolean} [o.persistPrefs]  port extension: write L2.INI to storage after the
 *   preferences screen (the original never writes it)
 * @param {(fe, regs) => Generator} [o.doTheAnim]  DO_THE_ANIM (default: none)
 * @param {boolean|object} [o.ems]  EMS for the kernel's type-1 requests (KernelMemory.enableEms
 *   options): what LoadSoundDrivers needs to load SBLAST.VOC's sample bank (Sound Blaster effects)
 */
export function createFrontend({ readModule, readFile, storage = memoryStorage(), gal, hw = {}, driverInit, persistPrefs = false, doTheAnim, ems } = {}) {
  const dosRead = (p) => storage.read(p) ?? readFile(p)
  const m = createSetupMachine({ readModule, readFile: dosRead })
  if (ems) m.kmem.enableEms({ mem: m.mem, ...(ems === true ? {} : ems) })
  m.w16(0x40, 0x63, 0x3d4) // BIOS data area: the CRTC port of a colour VGA (GAL's ReadCRTPortInfo)
  const H = { ...HW_DEFAULTS, ...hw, vectors: { ...HW_DEFAULTS.vectors, ...(hw.vectors ?? {}) } }
  const ivt = new Map(Object.entries(H.vectors).map(([n, v]) => [Number(n), { ...v }]))
  const jv = createJsVga(m)
  const ext = { GetMemPointer: getMemPointerExt(m) }
  let world = null
  const W = (fn) => (regs = {}) => fn(world, regs)
  const setWorld = (w) => { world = w; jv.setWorld(w) }
  setWorld(createLevelWorld(m, { ext }))

  const mouseState = { x: 160, y: 100, buttons: 0 }
  // DOS as GAL's runtime models it, with the frontend's vector table and console key queue
  const dos = createDos(dosRead)
  dos.vectors = ivt
  const dosKeys = dos.keyQueue
  const fe = {
    m,
    dos,
    hw: H,
    vgaHw: jv.hw,
    storage,
    driverLog: [],
    events: [],
    int33Log: [],
    input: {},
    mouse: mouseState,
    level: null,
    readFile: dosRead,
    fileExists: (p) => dosRead(p) !== null,
    writeFile: (p, bytes) => { storage.write(p, bytes); fe.events.push(`write ${p}`) },
    getVector: (n) => ({ ...(ivt.get(n) ?? { off: 0, seg: 0 }) }),
    setVector: (n, v) => { ivt.set(n, { off: v.off & 0xffff, seg: v.seg & 0xffff }) },
    int33: (r) => {
      fe.int33Log.push({ ...r })
      if (r.ax === 0) return { ax: 0xffff, bx: 2 }
      if (r.ax === 3) return { cx: mouseState.x * 2, dx: mouseState.y * 2, bx: mouseState.buttons }
      return {}
    },
    dosKey: () => (dosKeys.length ? dosKeys.shift() : null),
    flushDosKeys: () => { dosKeys.length = 0 },
    queueKeys: (bytes) => { for (const c of bytes) dosKeys.push(c & 0xff) },
    driverInit,
    print: (t) => fe.events.push(`print ${t}`),
    vga: {
      InitVGA: () => l2vga.InitVGA(m),
      ClearVRAM: W(ClearVRAM),
      GALSetMode: W(GALSetMode),
      SetLevelColours: W(SetLevelColours),
      SetVGACols: ({ cx, bytes }) => {
        // the original passes a stack buffer (SS:SI); the model takes the bytes directly
        const n = ((cx & 0xff) || 0x100) * 3
        jv.hw.out(0x3c8, (cx >> 8) & 0xff, 1)
        for (let i = 0; i < n; i++) jv.hw.out(0x3c9, bytes[i] ?? 0, 1)
      },
    },
    publics: null,
    playLevel,
    doTheAnim: doTheAnim ? (regs) => doTheAnim(fe, regs) : null,
  }
  fe.publics = publics(fe)
  fe.gal = (gal ?? runtimeGal())(fe)

  function* playLevel() {
    const L = m.L
    const level = m.s8(L(FE.LevelNum)) * 100 + m.s8(L(FE.LevelNum + 1)) * 10 + m.s8(L(FE.LevelNum + 2))
    setWorld(createLevelWorld(m, { ext }))
    StartNewGame(m, {
      level,
      lemmings: m.s16(L(FE.LemmingsAvailable)),
      practice: m.s16(L(FE.PracticeFlag)) === 0xff,
      vga: jv.vga,
    })
    const ctx = createFrameContext(m, { vga: jv.vga, ext })
    ctx.driverLog = fe.driverLog
    setWorld(ctx.w)
    enterMainLoop(ctx)
    fe.level = ctx
    fe.events.push(`level ${level}`)
    try {
      for (;;) {
        const input = yield { mode: 'level', level }
        const r = runFrame(ctx, { mouse: levelMouse(input?.mouse), keys: input?.keys ?? [], ticks: input?.ticks ?? 4 })
        if (r.exit === 'MLOut') break
      }
    } finally {
      fe.level = null
    }
    fe.events.push(`MLOut ${m.s16(m.at.TotalHome)}`)
  }

  const gen = ColdStart(fe)
  let done = false
  let started = false
  let last = { mode: 'boot' }
  return {
    fe,
    m,
    get done() { return done },
    get mode() { return last.mode },
    /** one displayed frame with `input` */
    step(input = {}) {
      if (done) return { done: true, mode: 'exit' }
      if (input.mouse) Object.assign(mouseState, input.mouse)
      for (const c of input.chars ?? []) dosKeys.push(c & 0xff)
      fe.input = input
      const ev0 = fe.events.length
      const r = started ? gen.next(input) : gen.next()
      started = true
      if (r.done) { done = true; last = { mode: 'exit' }; return { done: true, mode: 'exit' } }
      last = r.value ?? { mode: 'frame' }
      if (persistPrefs && fe.events.slice(ev0).includes('prefs')) {
        storage.write('l2.ini', formatIni(readPrefs(m)))
        fe.events.push('write l2.ini')
      }
      return { done: false, ...last }
    },
    image: () => vgaToRgba(jv.hw),
    prefs: () => readPrefs(m),
  }
}

/**
 * A gal that runs no script: each call takes `frames` frames, then writes the next matching answer
 * into the parameter block and returns its CF. answers: [{script?, words: {offset: value},
 * bytes?: {offset: [..]}, cf?, frames?, call?(fe, regs)}] consumed in order (`script` = gal's AX,
 * checked when given). No answer left: CF (Escape).
 */
export function stubGal(answers = [], { log = [] } = {}) {
  return (fe) => function* (regs) {
    log.push({ ...regs })
    const a = answers.shift()
    if (!a) return { cf: 1 }
    if (a.script !== undefined && a.script !== regs.ax) throw new Error(`stubGal: expected script ${a.script}, got ${regs.ax}`)
    for (let i = 0; i < (a.frames ?? 1); i++) yield { mode: 'gal', script: regs.ax }
    const { m } = fe
    a.call?.(fe, regs)
    for (const [o, v] of Object.entries(a.words ?? {})) m.w16(regs.es, (regs.di + Number(o)) & 0xffff, v)
    for (const [o, bs] of Object.entries(a.bytes ?? {})) bs.forEach((b, i) => m.w8(regs.es, (regs.di + Number(o) + i) & 0xffff, b))
    return { cf: a.cf ? 1 : 0 }
  }
}
