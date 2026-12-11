/**
 * The registers GalOp_CallNamed (GAL 0x7B6) is left with: CheckPublic's and the called L2
 * routine's CX (gal/README.md "CX").
 *
 * - CheckPublic: L2.EXE itself booted in the emulator (InitKernel, autorun.rko, BOOT.RKB ->
 *   EDITOR.RKB's eight binds through the real console, stopped at `call coldstart`), then the
 *   real CheckPublic against runtime.js's model: CF, CX, the record's far address.
 * - The six publics the scripts call, called directly with a random CX on entry: the original L2
 *   routine (emulator) vs the frontend's transcription (frontend/publics.js, frontend/sound.js ->
 *   l2/sound.js) on identical memory - the CX each leaves (a transcription that reports none
 *   leaves the entry CX), the whole memory, the DAC, the driver calls. Covers every CX-writing
 *   path: the digitized trigger (staged / not staged, Sound Blaster bank in EMS), GetMemPointer
 *   failing, the music/intro-driver and tune paths, IniSoundFX = 0, GetInput's states,
 *   CreateSmallMap's success and both ParseIFF failures, SetJoyValue's Esc and buttons A/B.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Cpu, CpuError } from '../../../src/lib/x86/emu.js'
import { SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { parseMz } from '../../../src/lib/mz.js'
import { GAME_ROOT } from '../../testutil.js'
import { CheckPublic, SCRIPT_PUBLICS, SCRIPT_PUBLIC_CX, PUBLICS_COUNT, PUBLICS_SEG } from '../../../src/game/gal/runtime.js'
import { CreateSmallMap, FanFare, GetInput, SetSensitivity, SetJoyValue } from '../../../src/game/frontend/publics.js'
import { IntroPlayFX } from '../../../src/game/frontend/sound.js'
import { createPair, frontendFe, diffMem } from './runtime-harness.js'
import { makeRng } from './harness.js'

class Stop extends Error {}

/** L2.EXE from its MZ entry point up to BOOT.RKB's `call coldstart` (Cmd_Call 0x546) */
function bootKernel() {
  const names = new Map(readdirSync(GAME_ROOT).map((f) => [f.toLowerCase(), f]))
  const mz = parseMz(readFileSync(join(GAME_ROOT, 'L2.EXE')))
  const cpu = new Cpu()
  const PSP = 0x0100
  const LOAD = PSP + 0x10
  cpu.load(LOAD, 0, mz.image)
  for (const r of mz.relocs) { const s = LOAD + r.segment; cpu.write16(s, r.offset, cpu.read16(s, r.offset) + LOAD) }
  cpu.write16(PSP, 0, 0x20cd)
  let freeSeg = 0x3000
  const files = new Map()
  const cstr = (s, o) => { let t = ''; for (let k = 0; k < 128; k++) { const c = cpu.read8(s, o + k); if (!c) break; t += String.fromCharCode(c) } return t }
  cpu.onInt = (n, c) => {
    if (n !== 0x21) return false
    switch (c.ah) {
      case 0x4a: case 0x49: c.cf = 0; return true
      case 0x48: c.ax = freeSeg; freeSeg += c.bx; c.cf = 0; return true
      case 0x3d: {
        const f = names.get(cstr(c.ds, c.dx).toLowerCase())
        if (!f) { c.ax = 2; c.cf = 1; return true }
        let h = 5
        while (files.has(h)) h++
        files.set(h, { d: readFileSync(join(GAME_ROOT, f)), p: 0 })
        c.ax = h; c.cf = 0; return true
      }
      case 0x3f: {
        const f = files.get(c.bx)
        const k = Math.max(0, Math.min(c.cx, f.d.length - f.p))
        for (let i = 0; i < k; i++) cpu.write8(c.ds, c.dx + i, f.d[f.p + i])
        f.p += k; c.ax = k; c.cf = 0; return true
      }
      case 0x42: {
        const f = files.get(c.bx)
        f.p = [0, f.p, f.d.length][c.al] + (((c.cx << 16) | c.dx) >>> 0)
        c.dx = f.p >>> 16; c.ax = f.p & 0xffff; c.cf = 0; return true
      }
      case 0x3e: files.delete(c.bx); c.cf = 0; return true
      case 0x40: c.ax = c.cx; c.cf = 0; return true
      case 0x02: case 0x09: return true
      case 0x35: c.es = cpu.read16(0, c.al * 4 + 2); c.bx = cpu.read16(0, c.al * 4); return true
      case 0x25: cpu.write16(0, c.al * 4, c.dx); cpu.write16(0, c.al * 4 + 2, c.ds); return true
      default: throw new CpuError(`INT 21h AH=${c.ah.toString(16)}`)
    }
  }
  // CallPublic (0x13D4) of "autorun": AUTORUN.RKO's AutoRun (vectors, video mode) is not needed
  cpu.addTrap(LOAD, 0x13d4, (c) => {
    if (cstr(c.ds, c.si).toLowerCase() !== 'autorun') throw new Error(`CallPublic ${cstr(c.ds, c.si)}`)
    c.cf = 0
  })
  cpu.addTrap(LOAD, 0x546, () => { throw new Stop() }, 'none')
  cpu.set({ cs: LOAD + mz.header.e_cs, ip: mz.header.e_ip, ss: LOAD + mz.header.e_ss, sp: mz.header.e_sp, ds: PSP, es: PSP })
  try { cpu.run({ maxSteps: 200_000_000 }) } catch (e) { if (!(e instanceof Stop)) throw e }
  return { cpu, LOAD, kds: LOAD + 0x1ee }
}

describe('CheckPublic: the real kernel vs runtime.js', () => {
  it('six script publics (any case), unknown and empty names: CF, CX, far address', () => {
    const { cpu, LOAD, kds } = bootKernel()
    expect(cpu.read16(kds, 0x1c0e), 'PublicsCount').toBe(PUBLICS_COUNT)
    const m = { mem: new Uint8Array(0x110000), codeSeg: { L2: 0 }, w16(s, o, v) { this.mem[(s << 4) + o] = v & 0xff; this.mem[(s << 4) + o + 1] = v >> 8 } }
    const rt = { m }
    const rng = makeRng(0x7b6)
    const names = [...Object.keys(SCRIPT_PUBLICS), 'FanFare', 'INTROPLAYFX', 'CreateSmallMap', 'nosuch', '', 'x', 'fanfar', 'fanfarex']
    for (const name of names) {
      for (let k = 0; k <= name.length; k++) { cpu.write8(0x90, 0x200 + k, k < name.length ? name.charCodeAt(k) : 0); m.mem[0x900 + 0x200 + k] = k < name.length ? name.charCodeAt(k) : 0 }
      cpu.set({ ds: 0x90, si: 0x200, cx: rng.int(0x10000), ax: rng.int(0x10000), bx: rng.int(0x10000), dx: rng.int(0x10000) })
      cpu.call(LOAD, 0x13fe, { far: true, maxSteps: 1_000_000 })
      const js = CheckPublic(rt, { ds: 0x90, si: 0x200 })
      expect(js.cf, `${name}: CF`).toBe(cpu.cf)
      expect(js.cx.toString(16), `${name}: CX`).toBe(cpu.cx.toString(16))
      if (!cpu.cf) {
        expect(cpu.read16(cpu.es, cpu.di).toString(16), `${name}: offset`).toBe(SCRIPT_PUBLICS[name.toLowerCase()].toString(16))
        expect(cpu.read8(cpu.es, cpu.di + 6), `${name}: module number (L2 = 6)`).toBe(6)
        expect(js.es).toBe(PUBLICS_SEG)
        expect(SCRIPT_PUBLIC_CX[name.toLowerCase()]).toBe(cpu.cx)
      }
    }
  })
})

/** the frontend's GALData block (L2 shared 0x35) */
const BLOCK = 0x35

describe('the six named-call publics: original vs frontend transcription (CX, memory, DAC, drivers)', () => {
  const rng = makeRng(0xc0ffee)
  /**
   * one direct call on both sides; `setup(w16)` writes L2 shared words on both first. `skip`:
   * L2 shared offsets left out of the memory compare.
   */
  function call(pair, fe, name, js, { setup, words = {}, keys = [], joyPort, skip = [] } = {}) {
    const { cpu } = pair
    const m = pair.js.m
    const L = (o) => m.L(o)
    for (const [o, v] of Object.entries(words)) { cpu.write16(SHARED_SEG, L(BLOCK + Number(o)), v); m.ws16(L(BLOCK + Number(o)), v) }
    setup?.((o, v) => { cpu.write16(SHARED_SEG, L(o), v); m.ws16(L(o), v) })
    pair.emu.dos.keyQueue.push(...keys)
    pair.js.rt.dos.keyQueue.push(...keys)
    const cx = rng.int(0x10000)
    const si = L(BLOCK)
    if (joyPort) {
      let n = 0
      const seq = joyPort()
      cpu.onPortIn = (port) => ((port & 0xffff) === 0x201 ? seq[Math.min(n++, seq.length - 1)] : 0xff)
    }
    cpu.set({ ds: SHARED_SEG, es: SHARED_SEG, si, cx, ax: rng.int(0x10000), bx: rng.int(0x10000), dx: rng.int(0x10000), di: rng.int(0x10000) })
    cpu.call(m.codeSeg.L2, SCRIPT_PUBLICS[name], { maxSteps: 50_000_000 })
    const r = js(fe, { ds: SHARED_SEG, si, cx })
    const ctx = `${name} ${JSON.stringify(words)}`
    expect((r.cx ?? cx).toString(16), `${ctx}: CX`).toBe(cpu.cx.toString(16))
    for (const o of skip) pair.js.m.ws8(L(o), cpu.read8(SHARED_SEG, L(o)))
    expect(diffMem(pair), `${ctx}: memory`).toEqual([])
    expect(Buffer.from(pair.js.hw.dac).equals(Buffer.from(pair.emu.hw.dac)), `${ctx}: DAC`).toBe(true)
    expect(pair.js.driverLog.map(({ sample, ...d }) => d), `${ctx}: drivers`).toEqual(pair.emu.driverLog)
    return { cx: cpu.cx, entry: cx }
  }
  function fresh(opts) {
    const pair = createPair(opts)
    pair.session()
    pair.videoMode()
    return { pair, fe: frontendFe(pair.js.m, pair.js.rt) }
  }

  it('FanFare / IntroPlayFX: music and intro drivers, tunes, IniSoundFX = 0 (CX untouched)', () => {
    const { pair, fe } = fresh()
    const seen = new Set()
    for (const fx of [1, 0]) {
      for (const k of [0, 1, 2, 3]) {
        const r = call(pair, fe, 'fanfare', FanFare, { words: { 0: k }, setup: (w) => w(0x5bb7, fx) })
        seen.add(r.cx === r.entry)
      }
      for (const id of [0x36, 0x40, 0x4f, 0x10]) call(pair, fe, 'introplayfx', IntroPlayFX, { words: { 0: id }, setup: (w) => w(0x5bb7, fx) })
    }
    expect([...seen]).toEqual([true])
  })

  it('FanFare / IntroPlayFX: Sound Blaster - staged and direct triggers (CX = the sample segment), 4Fh, GetMemPointer failing', () => {
    const { pair, fe } = fresh({ sb: true })
    const cxs = new Set()
    for (const k of [0, 1, 2, 3]) cxs.add(call(pair, fe, 'fanfare', FanFare, { words: { 0: k } }).cx)
    for (let id = 0; id < 0x50; id += 3) cxs.add(call(pair, fe, 'introplayfx', IntroPlayFX, { words: { 0: id } }).cx)
    call(pair, fe, 'introplayfx', IntroPlayFX, { words: { 0: 0x4f } })
    expect(cxs.size, 'staging and bank (EMS frame) segments').toBeGreaterThan(1)
    // an offset past the EMS block: GetMemPointer fails (CF), no trigger, CX untouched
    const L = pair.js.m.L(0x5d4e + 4 * 0x40)
    const save = [pair.cpu.read16(SHARED_SEG, L), pair.cpu.read16(SHARED_SEG, L + 2)]
    const r = call(pair, fe, 'introplayfx', IntroPlayFX, { words: { 0: 0x40 }, setup: (w) => { w(0x5d4e + 4 * 0x40, 0); w(0x5d4e + 4 * 0x40 + 2, 0x7fff) } })
    expect(r.cx).toBe(r.entry)
    call(pair, fe, 'introplayfx', IntroPlayFX, { words: { 0: 0x40 }, setup: (w) => { w(0x5d4e + 4 * 0x40, save[0]); w(0x5d4e + 4 * 0x40 + 2, save[1]) } })
    // no staging buffer: the bank pointer itself
    call(pair, fe, 'fanfare', FanFare, { words: { 0: 1 }, setup: (w) => w(0x5d36, 0xffff) })
  })

  it('SetSensitivity: levels 0-2 and past the table', () => {
    const { pair, fe } = fresh()
    for (const lv of [0, 1, 2, 3, 7]) call(pair, fe, 'setsensitivity', SetSensitivity, { words: { 2: lv } })
  })

  it('GetInput: state 0 (CX = 0), state 1 keys (untouched), finished state', () => {
    const { pair, fe } = fresh()
    const step = (keys) => call(pair, fe, 'getinput', GetInput, { keys })
    call(pair, fe, 'getinput', GetInput, { words: { 0: 0x20, 2: 0 } })
    for (const k of [[], [0x41], [0x62], [8], [0, 0x4b], [0, 0x4d], [0, 0x53], [0x7f], [0x0d], [0x41]]) step(k)
    call(pair, fe, 'getinput', GetInput, { words: { 0: 0x20, 2: 0 }, keys: [0x1b] })
  })

  it('CreateSmallMap: success (CX = 0), level file missing / style file missing (CX = tens digit)', () => {
    const { pair, fe } = fresh()
    for (const [t, l] of [[3, 0], [3, 2], [7, 9], [0, 5], [12, 5], [11, 9], [0xffff, 10], [0, 1]]) {
      call(pair, fe, 'createsmallmap', CreateSmallMap, { words: { 0: t, 2: l } })
    }
  })

  it('SetJoyValue: Esc (CX = 3), button A / B (CX = the y count)', () => {
    const { pair, fe } = fresh()
    // (the transcription takes the joystick's answer from fe.joystick: button, axis counts and the
    // button bits ReadJoystickA/B read last)
    const run = (j, port) => { fe.joystick = () => j; return call(pair, fe, 'setjoyvalue', SetJoyValue, { joyPort: port }) }
    // Esc: DetectJoystick flushes the type-ahead (ReSetKInterrupt) before it polls, so the key
    // comes with the first AH=6 read after the flush
    const dos = pair.emu.dos
    const int21 = dos.int21
    let esc = false
    dos.int21 = (mem, r) => {
      if (r.ah === 6 && esc) { esc = false; return { zf: 0, al: 0x1b } }
      const out = int21(mem, r)
      if (r.ah === 0x0c) esc = true
      return out
    }
    expect(run({ cl: 3 }, () => [0xff]).cx).toBe(3)
    dos.int21 = int21
    // DetectJoystick's read: button A (bit 4 low); ReadJoystickA: 5 polls with the y bit (1) set; buttons
    expect(run({ cl: 0, bx: 2, cx: 5, buttons: 1 }, () => [0xec, 0xef, 0xef, 0xee, 0xee, 0xee, 0xec, 0xec]).cx).toBe(5)
    // button B (bits 6-7 low); ReadJoystickB: axis bits 2/3
    expect(run({ cl: 1, bx: 1, cx: 3, buttons: 3 }, () => [0x33, 0x3f, 0x3b, 0x3b, 0x33, 0x33]).cx).toBe(3)
  })
})
