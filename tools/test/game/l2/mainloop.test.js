// MainLoop differential tests: the original in-level loop (emulator) vs tools/src/game/l2/
// mainloop.js runFrame, all memory compared after every frame (see mainloop-harness.js).
// L2_MAINLOOP_LONG=1 runs the long sweeps (every style, thousands of frames, levels played to
// the end) and prints the instruction coverage of the transcribed L2 routines.
import { describe, it, expect } from 'vitest'
import { createPair } from './mainloop-harness.js'
import { makeScript, makeAimScript, backTargets } from './mainloop-script.js'
import { GetCollision } from '../../../src/game/lemmings/imports.js'
import { coverageReport } from './mainloop-coverage.js'
import { DRIVER_SEG } from './harness.js'
import { readAsset } from '../../testutil.js'
import { loadSampleBank, SND } from '../../../src/game/l2/sound.js'
import { DRIVER_AL_SERVICES } from '../../../src/game/l2/sound.js'

const LONG = !!process.env.L2_MAINLOOP_LONG
const lit = LONG ? it : it.skip

function run(p, script, frames, { stopAtExit = true } = {}) {
  const exits = []
  let f = 0
  for (; f < frames; f++) {
    const input = script(f, p.m)
    const r = p.frame(input)
    if (r.js.exit !== r.emu.exit) throw new Error(`frame ${f}: exit js ${r.js.exit} emu ${r.emu.exit}`)
    const d = p.diff()
    if (d.length) expect(d, `frame ${f} input ${JSON.stringify(input)}`).toEqual([])
    if (r.js.exit) { exits.push([f, r.js.exit]); if (r.js.exit === 'MLOut' && stopAtExit) { f++; break } }
  }
  // `sample` is the JS log's bank index for the audio engine (the emulator sees only CX:BX)
  expect(p.ctx.driverLog.map(({ sample, ...e }) => e)).toEqual(p.orig.driverLog)
  if (p.jsVgaLog.length || p.orig.vgaLog.length) expect(p.jsVgaLog).toEqual(p.orig.vgaLog)
  return { exits, frames: f }
}

const soundOn = {
  poke: (cpu, l2) => { cpu.write16(0x1000, (l2 + 0x5bb5) & 0xffff, 1); cpu.write16(0x1000, (l2 + 0x5bb7) & 0xffff, 1) },
  pokeJs: (m) => { m.ws16(m.L(0x5bb5), 1); m.ws16(m.L(0x5bb7), 1) },
}

/**
 * Sound Blaster: an FX driver (an iret trap logging AH and, for AH=0Eh, CX:BX/DX) and SBLAST.VOC's
 * bank (EMS) + staging buffer, loaded identically on both sides by loadSampleBank - so PlayFX takes
 * its digitized branch (GetMemPointer, CopySampleAndTriggerSB) on both.
 */
const VOC = readAsset('MUSIC/SBLAST.VOC')
const soundBlaster = {
  poke: (cpu, l2, h) => {
    soundOn.poke(cpu, l2)
    const S = 0x1000
    const L = (o) => (l2 + o) & 0xffff
    cpu.addTrap(DRIVER_SEG, 0x20, (c) => {
      const log = h.fxLog
      if (c.ah === 0x0e) log.push({ drv: 'fx', ah: 0x0e, dx: c.dx, cx: c.cx, bx: c.bx })
      else log.push(DRIVER_AL_SERVICES.has(c.ah) ? { drv: 'fx', ah: c.ah, al: c.al } : { drv: 'fx', ah: c.ah })
    }, 'iret')
    cpu.write16(S, L(SND.FxDriver), 0x20); cpu.write16(S, L(SND.FxDriver + 2), DRIVER_SEG)
    cpu.write16(S, L(SND.FxHandle), 1)
    loadSampleBank({ kmem: h.mem, mem: cpu.mem, L, ws8: (o, v) => cpu.write8(S, o, v), ws16: (o, v) => cpu.write16(S, o, v) }, VOC)
  },
  pokeJs: (m) => {
    soundOn.pokeJs(m)
    m.ws16(m.L(SND.FxDriver), 0x20); m.ws16(m.L(SND.FxDriver + 2), DRIVER_SEG)
    m.ws16(m.L(SND.FxHandle), 1)
    loadSampleBank(m, VOC)
  },
}

describe('MainLoop: original vs runFrame', () => {
  it('LEVEL010 (Beach), Sound Blaster: digitized PlayFX (EMS bank) in the running loop', { timeout: 60000 }, () => {
    const p = createPair({ level: 10, ...soundBlaster })
    // the FX trap logs into the emulator's driver log, in call order with the music driver
    p.orig.h.fxLog = p.orig.driverLog
    expect(p.diff()).toEqual([])
    run(p, makeScript(10, { nukeAt: 200 }), 450)
    const fx = p.ctx.driverLog.filter((d) => d.drv === 'fx' && d.ah === 0x0e)
    expect(fx.length).toBeGreaterThan(5)
    // this script's effects are all under 2400h bytes: played from the EMS frame, not staged (staging: audio.test.js, frontend publics.test.js)
    expect(fx.every((d) => d.cx === p.m.kmem.ems.frameSeg)).toBe(true)
    expect(Buffer.from(p.m.mem.subarray(0xe0000, 0xf0000)).equals(Buffer.from(p.orig.cpu.mem.subarray(0xe0000, 0xf0000))), 'EMS frame').toBe(true)
  })

  it('LEVEL005 (Classic): scripted play, nuke, played until MLOut (oracle VGA, sound on)', { timeout: 60000 }, () => {
    const p = createPair({ level: 5, ...soundOn })
    expect(p.diff()).toEqual([])
    const { exits } = run(p, makeScript(1, { nukeAt: 300 }), 1200)
    expect(exits.at(-1)[1]).toBe('MLOut')
    expect(p.ctx.driverLog.some((d) => d.ah === 0x0e)).toBe(true)
  })

  it('LEVEL047 (Egyptian): Esc restart, then play on (oracle VGA)', { timeout: 60000 }, () => {
    const p = createPair({ level: 47 })
    const { exits } = run(p, makeScript(7, { escAt: 120 }), 400)
    expect(exits.map((e) => e[1])).toContain('restart')
  })

  it('LEVEL063 (Medieval): stub VGA, call logs equal', { timeout: 60000 }, () => {
    const p = createPair({ level: 63, mode: 'stub' })
    run(p, makeScript(3), 300)
    expect(p.jsVgaLog.length).toBeGreaterThan(1000)
  })

  it('CheckBackCollision: sliders (LEVEL030), linked sliders (LEVEL062), chains (LEVEL013) held/clicked', { timeout: 60000 }, () => {
    for (const level of [30, 62, 13]) {
      const p = createPair({ level })
      const targets = backTargets(p.ctx, GetCollision)
      expect(targets.length, `LEVEL${level}`).toBeGreaterThan(0)
      run(p, makeAimScript(targets), 250)
    }
  })

  const sweep = []
  for (let style = 0; style < 12; style++) {
    const level = style * 10 + (style * 3) % 10
    lit(`long: LEVEL${String(level).padStart(3, '0')} (style ${style}): 2500 frames of scripted play, nuke, until MLOut`, { timeout: 1800000 }, () => {
      const p = createPair({ level, ...(style % 2 ? soundOn : {}) })
      const { exits, frames } = run(p, makeScript(100 + style, { nukeAt: 1800, escAt: style % 3 === 0 ? 400 : -1, activity: 0.6 }), 2500)
      sweep.push({ level, frames, exits: exits.map((e) => e.join(':')).join(' '), released: p.m.s16(p.m.at.TotalReleased) })
      expect(exits.at(-1)?.[1]).toBe('MLOut')
    })
  }
  for (const level of [0, 12, 34, 56, 78, 91, 103, 115]) {
    lit(`long: LEVEL${String(level).padStart(3, '0')} played to its natural end (fast forward, no nuke)`, { timeout: 1800000 }, () => {
      const p = createPair({ level })
      const base = makeScript(level, { activity: 0.15, keys: false })
      const script = (f, m) => (f === 5 ? { keys: [0x1c] } : base(f, m))
      const { exits, frames } = run(p, script, 8000)
      const time = String.fromCharCode(...[0, 1, 2].map((i) => p.m.s8(p.m.L(0x2835 + i))))
      sweep.push({ level, frames, exits: exits.map((e) => e.join(':')).join(' '), released: p.m.s16(p.m.at.TotalReleased), time })
      expect(exits.at(-1)?.[1]).toBe('MLOut')
    })
  }
  // levels holding every object tick handler type (TickFillEmitter 0x4015 is in no level)
  for (const level of [20, 30, 62, 65, 107, 114]) {
    lit(`long: LEVEL${String(level).padStart(3, '0')} object tick handlers, 1500 frames`, { timeout: 1800000 }, () => {
      const p = createPair({ level })
      const targets = backTargets(p.ctx, GetCollision)
      const rnd = makeScript(level + 1, { activity: 0.5 })
      const aim = targets.length ? makeAimScript(targets) : null
      const { exits, frames } = run(p, (f, m) => (aim && Math.floor(f / 200) % 2 ? aim(f, m) : rnd(f, m)), 1500)
      sweep.push({ level, frames, exits: exits.map((e) => e.join(':')).join(' '), released: p.m.s16(p.m.at.TotalReleased) })
    })
  }
  lit('long: summary and instruction coverage', () => {
    console.table(sweep)
    console.log(coverageReport())
  })
})
