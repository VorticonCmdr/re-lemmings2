// Game sound: the driver-call contract of L2.RKO (l2/sound.js) against the original code, the
// original drivers run in the emulator (platform/audioDriver.js) mapped onto ADLIB.BIN's song /
// SFX tables, the Sound Blaster contract against SBLAST.BIN's own code, a scripted level's calls,
// and the incremental renderer (platform/audioRenderer.js, audioOpl2.js).
import { describe, it, expect } from 'vitest'
import { readAsset } from '../../testutil.js'
import { createMachine, readGameFile, SHARED_SEG } from '../l2/harness.js'
import { Cpu } from '../../../src/lib/x86/emu.js'
import { readSongTable, simulateSfx, constants as ADLIB } from '../../../src/lib/adlibDriver.js'
import { EmulatedAdlibDriver } from '../../../src/game/platform/audioDriver.js'
import { GameAudio, readSampleBank, sbBlock, sbRate } from '../../../src/game/platform/audioEngine.js'
import { AudioRenderer, TIMER_HZ } from '../../../src/game/platform/audioRenderer.js'
import { Opl2, OPL2_RATE } from '../../../src/game/platform/audioOpl2.js'
import { soundPoke } from '../../../src/game/platform/sound.js'
import { PlayFX, IntroPlayFX, FanFare, SND } from '../../../src/game/l2/sound.js'
import { createPlaySession } from '../../../src/game/playcore.js'
import { makeScript } from '../l2/mainloop-script.js'
import { L2V } from '../../../src/game/l2/layout.js'

const ADLIB_BIN = readAsset('MUSIC/ADLIB.BIN')
const VOC = readAsset('MUSIC/SBLAST.VOC')
const readModule = (n) => readAsset(`${n}.RKO`)

const FX_DRV_SEG = 0x0480 // trap for the FX driver entry, below the harness's music-driver stub

/** the original L2.RKO in the emulator with an FX driver "loaded": PlayFX / IntroPlayFX / FanFare calls logged at the FX entry */
function digitizedMachine({ staging }) {
  const h = createMachine()
  const { cpu, machine, l2 } = h
  const L = (o) => (l2 + o) & 0xffff
  const log = []
  cpu.addTrap(FX_DRV_SEG, 0, (c) => { log.push({ ah: c.ah, lin: (c.cx << 4) + c.bx, dx: c.dx }) }, 'iret')
  cpu.addTrap(0x0500, 0, (c) => { log.push({ music: true, ah: c.ah, al: c.al }) }, 'iret') // music driver (harness stub)
  cpu.write16(SHARED_SEG, L(SND.FxDriver), 0); cpu.write16(SHARED_SEG, L(SND.FxDriver + 2), FX_DRV_SEG)
  cpu.write16(SHARED_SEG, L(SND.IniSoundFX), 1)
  cpu.write16(SHARED_SEG, L(SND.IniMusic), 1)
  const bank = h.mem.alloc(0x100, 1) // the pointer is what matters (the staging copies compare whatever bytes follow)
  cpu.write16(SHARED_SEG, L(SND.FxHandle), bank.handle) // any non-zero handle
  cpu.write16(SHARED_SEG, L(0x5d46), bank.handle)
  for (let i = 0; i < 0x200; i++) cpu.write8(SHARED_SEG, L(0x5d4e + i), VOC[i])
  let stage = null
  if (staging) {
    stage = h.mem.alloc(0x6400, 2)
    cpu.write16(SHARED_SEG, L(0x5d36), stage.handle)
    cpu.write16(SHARED_SEG, L(0x5d38), 0); cpu.write16(SHARED_SEG, L(0x5d3a), stage.seg)
  } else cpu.write16(SHARED_SEG, L(0x5d36), 0xffff)
  const l2seg = machine.modules.L2.codeSeg
  // a JS machine view onto the same memory, for the transcription
  const m = {
    L,
    mem: cpu.mem,
    kmem: h.mem,
    s16: (off) => cpu.read16(SHARED_SEG, off),
    copy: (dseg, doff, sseg, soff, n) => { for (let i = 0; i < n; i++) cpu.write8(dseg, (doff + i) & 0xffff, cpu.read8(sseg, (soff + i) & 0xffff)) },
    cs8: (mod, off) => cpu.read8(machine.modules[mod].codeSeg, off),
    cs16: (mod, off) => cpu.read16(machine.modules[mod].codeSeg, off),
  }
  return { h, cpu, log, L, m, l2seg, bankLin: bank.seg << 4, stageLin: stage ? stage.seg << 4 : -1 }
}

describe('L2.RKO driver calls: transcription vs original', () => {
  for (const staging of [false, true]) {
    it(`PlayFX with the FX driver loaded (digitized path${staging ? ', staging buffer' : ''}): every FX number, every panel icon`, () => {
      const t = digitizedMachine({ staging })
      const table = new DataView(VOC.buffer, VOC.byteOffset, 0x200)
      const bank = readSampleBank(VOC)
      for (let icon = 0; icon < 12; icon++) {
        t.cpu.write16(SHARED_SEG, t.L(SND.SelectedIcon), icon)
        for (let fx = 0; fx < 58; fx++) {
          if (icon && fx !== 5) continue
          t.log.length = 0
          if (staging) t.cpu.mem.fill(0, t.stageLin, t.stageLin + 0x6400)
          t.h.call('PlayFX', { regs: { ax: fx } })
          const after = staging ? t.cpu.mem.slice(t.stageLin, t.stageLin + 0x6400) : null
          if (staging) t.cpu.mem.fill(0, t.stageLin, t.stageLin + 0x6400)
          const ctx = { m: t.m, driverLog: [] }
          PlayFX(ctx, fx)
          if (staging) expect(Buffer.from(t.cpu.mem.subarray(t.stageLin, t.stageLin + 0x6400)).equals(Buffer.from(after)), `FX ${fx} staging`).toBe(true)
          expect(t.log.length, `FX ${fx}`).toBe(1)
          expect(ctx.driverLog.length).toBe(1)
          const o = t.log[0]
          const j = ctx.driverLog[0]
          expect(o.ah).toBe(0x0e)
          expect(j).toMatchObject({ drv: 'fx', ah: 0x0e, dx: o.dx })
          // the pointer is the sample's VOC file in the bank, or the staging copy when it fits
          const off = table.getUint32(j.sample * 4, true)
          const size = table.getUint32(j.sample * 4 + 4, true) - off
          const staged = staging && size >= 0x2400 && size < 0x6400
          expect(o.lin, `FX ${fx} sample ${j.sample}`).toBe(staged ? t.stageLin : t.bankLin + off)
          expect((j.cx << 4) + j.bx).toBe(o.lin)
          expect(bank[j.sample].offset).toBe(off)
        }
      }
    })
  }

  it('IntroPlayFX and FanFare, with and without the FX driver', () => {
    const t = digitizedMachine({ staging: false })
    const l2 = t.h.machine.modules.L2
    const callWithSi = (name, word) => {
      t.cpu.write16(SHARED_SEG, 0xfe00, word)
      t.h.call(name, { regs: { si: 0xfe00 } })
    }
    for (const fxLoaded of [true, false]) {
      t.cpu.write16(SHARED_SEG, t.L(SND.FxHandle), fxLoaded ? 0x201 : 0)
      // intro driver entry -> a trap too
      t.cpu.write16(SHARED_SEG, t.L(SND.IntroDriver), 0x10); t.cpu.write16(SHARED_SEG, t.L(SND.IntroDriver + 2), FX_DRV_SEG)
      t.cpu.addTrap(FX_DRV_SEG, 0x10, (c) => { t.log.push({ intro: true, ah: c.ah, al: c.al }) }, 'iret')
      for (let id = 0x36; id <= 0x4f; id++) {
        t.log.length = 0
        callWithSi('IntroPlayFX', id)
        const ctx = { m: t.m, driverLog: [] }
        IntroPlayFX(ctx, id)
        if (!fxLoaded) expect(ctx.driverLog).toEqual(t.log.map((e) => ({ drv: 'intro', ah: e.ah, al: e.al })))
        else {
          expect(ctx.driverLog.length).toBe(t.log.length)
          if (t.log.length) {
            expect(t.log[0].lin).toBe(t.bankLin + new DataView(VOC.buffer, VOC.byteOffset).getUint32(id * 4, true))
            expect(ctx.driverLog[0]).toMatchObject({ drv: 'fx', ah: 0x0e, sample: id, dx: t.log[0].dx })
            expect((ctx.driverLog[0].cx << 4) + ctx.driverLog[0].bx).toBe(t.log[0].lin)
          }
        }
      }
      for (let i = 0; i < 4; i++) {
        t.log.length = 0
        callWithSi('FanFare', i)
        const ctx = { m: t.m, driverLog: [] }
        FanFare(ctx, i)
        expect(ctx.driverLog.length).toBe(1)
        if (fxLoaded) { expect(ctx.driverLog[0].dx).toBe(t.log[0].dx); expect((ctx.driverLog[0].cx << 4) + ctx.driverLog[0].bx).toBe(t.log[0].lin) }
        else expect(ctx.driverLog[0]).toEqual({ drv: 'music', ah: 2, al: t.log[0].al }) // a tune: 0Eh..11h
      }
    }
    expect(l2).toBeTruthy()
  })
})

describe('ADLIB.BIN in the emulator', () => {
  it('AH=0 detects the chip and initialises it; AH=2 selects the song-table entry AL', () => {
    const d = new EmulatedAdlibDriver(ADLIB_BIN)
    const r = d.call(0)
    expect(r.ax & 0xff).toBe(0xff)
    expect(d.peek(0x3d)).toBe(0xff)
    const init = new Map(); for (let i = 0; i < r.writes.length; i += 2) init.set(r.writes[i], r.writes[i + 1])
    expect(init.get(0x01)).toBe(0x20) // waveform select on
    expect(init.get(0xbd)).toBe(0x40) // vibrato depth 14 cents, tremolo 1 dB, no rhythm
    const songs = readSongTable(ADLIB_BIN)
    for (let n = 0; n < ADLIB.SONG_COUNT; n++) {
      d.call(0x0200 | n)
      expect(d.peek(0x3a), `song ${n} tempo`).toBe(songs[n].tempo)
      // per-channel state (12 bytes each from 63Ch): loop anchors = the song table's channel anchors
      songs[n].channels.forEach((c, ch) => expect(d.peek(0x63c + 12 * ch) | (d.peek(0x63d + 12 * ch) << 8)).toBe(c.anchorAddr))
    }
  })

  it('AH=0Eh plays SFX-table record AL on channel 8 (the register data simulateSfx decodes); AH=3 runs its envelope', () => {
    const d = new EmulatedAdlibDriver(ADLIB_BIN)
    d.call(0)
    for (let n = 0; n < ADLIB.SFX_COUNT; n++) {
      const w = d.call(0x0e00 | n).writes
      const pairs = []; for (let i = 0; i < w.length; i += 2) pairs.push([w[i], w[i + 1]])
      const want = simulateSfx(ADLIB_BIN, n).events.slice(1).map((e) => [e.reg, e.val])
      expect(want.length).toBe(13)
      expect(pairs.slice(1), `SFX ${n}`).toEqual(want)
      expect(d.peek(0x38)).not.toBe(0) // channel A active
      d.call(0x0f00) // stop SFX
    }
    // the per-tick service: a long effect keeps writing channel-8 registers on AH=3
    d.call(0x0e0b)
    let tickWrites = 0
    for (let i = 0; i < 20; i++) { const w = d.call(0x0300).writes; for (let k = 0; k < w.length; k += 2) if ((w[k] & 0xf) === 8 || w[k] === 0x55 || w[k] === 0x52) tickWrites++ }
    expect(tickWrites).toBeGreaterThan(0)
    expect(d.call(0x0e00 | ADLIB.SFX_COUNT).writes.length).toBe(0) // AL >= 3Dh ignored
  })
})

/** SBLAST.BIN in the emulator with a minimal DSP / DMA model: what it programs for a trigger */
function sblastTrigger(bin, ptrLin, dx) {
  const cpu = new Cpu({})
  const dsp = []
  const dma = []
  cpu.onPortOut = (port, v) => { if (port === 0x22c) dsp.push(v & 0xff); else if (port < 0x10 || port === 0x83) dma.push([port, v & 0xff]) }
  cpu.onPortIn = (port) => (port === 0x22c ? 0 : 0xff)
  cpu.load(0x2000, 0, bin)
  cpu.load(0x3000, 0, VOC.subarray(0x200)) // the bank at 3000:0 ... (linear 30000h)
  cpu.write8(0x2000, 0x5e2, 0xff) // detected
  cpu.write8(0x2000, 6, 1) // DMA channel 1
  cpu.load(0x1000, 0, Uint8Array.from([0x9c, 0x9a, 0, 0, 0x00, 0x20, 0xcb]))
  cpu.set({ ss: 0x9000, sp: 0xfff0 })
  const lin = 0x30000 + ptrLin
  cpu.call(0x1000, 0, { far: true, regs: { ax: 0x0e00, cx: lin >> 4, bx: lin & 15, dx }, maxSteps: 100000 })
  return { dsp, dma }
}

describe('SBLAST.BIN AH=0Eh (digitized effects)', () => {
  it('plays the first block of the VOC file at CX:BX: time constant DL or the block\'s, length = block length - 2, once', () => {
    const bin = readAsset('MUSIC/SBLAST.BIN')
    const bank = readSampleBank(VOC)
    expect(bank.length).toBe(80)
    for (let s = 0; s < 0x4f; s++) {
      for (const dx of [0x100, 0x1a0]) {
        const b = bank[s]
        const { dsp } = sblastTrigger(bin, b.offset, dx)
        const tc = (dx & 0xff) || b.timeConstant
        // DSP 40h (time constant) tc, 14h (8-bit single-cycle DMA) length-1 (first DMA part)
        expect(dsp.slice(0, 3), `sample ${s}`).toEqual([0x40, tc, 0x14])
        const len1 = (dsp[3] | (dsp[4] << 8)) + 1
        expect(len1).toBeLessThanOrEqual(b.pcm.length)
        expect(b.codec).toBe(0)
        expect(sbBlock(VOC.subarray(0x200), b.offset).pcm.length).toBe(b.pcm.length)
      }
    }
    expect(Math.round(sbRate(0x88))).toBe(8333)
  })
})

/** a scripted level with sound: the log, plus every call the drivers saw */
function playLevel(level, card, frames, opts = {}) {
  const s = createPlaySession({ readModule, readFile: readGameFile, level, poke: soundPoke(card, { voc: VOC }) })
  const ticks = []
  const audio = new GameAudio({ adlib: ADLIB_BIN, voc: card === 'sblast' ? VOC : undefined, sink: (t) => ticks.push(t) })
  audio.trace = []
  const log = []
  const script = makeScript(level, { nukeAt: opts.nukeAt ?? -1 })
  let consumeMs = 0
  for (let f = 0; f < frames; f++) {
    const r = s.frame(script(f, s.m))
    // the frame's last digitized trigger: the bytes at its CX:BX now (a later trigger remaps / restages)
    const last = s.ctx.driverLog.findLast((e) => e.drv === 'fx' && e.ah === 0x0e)
    if (last) last.head = s.m.mem.slice((last.cx << 4) + last.bx, (last.cx << 4) + last.bx + 0x1a)
    log.push(...s.ctx.driverLog)
    const t0 = performance.now()
    audio.consume(s.ctx.driverLog)
    consumeMs = Math.max(consumeMs, performance.now() - t0)
    if (r.exit === 'MLOut') break
  }
  return { s, log, ticks, audio, consumeMs }
}

const fxNumberOf = (s, id) => { for (let fx = 0; fx < 58; fx++) if (s.m.cs16('L2', SND.FXTranslateTable + 2 * fx) === id) return fx; return -1 }

describe('a scripted level with sound', () => {
  it('LEVEL005 (Classic), AdLib: hatch, tune, nuke - the calls and what ADLIB.BIN plays for them', { timeout: 120000 }, () => {
    const { s, log, ticks, audio, consumeMs } = playLevel(5, 'adlib', 700, { nukeAt: 250 })
    expect(audio.errors).toEqual([])
    const style = s.m.s16(s.m.L(L2V.CurrentStyle))
    expect(style).toBe(0)
    const tune = s.m.cs16('PROCESS', 0x171 + 2 * style) // StyleHatchTuneTable
    expect(tune).toBe(3)
    const calls = log.filter((e) => e.ah !== 3)
    // the hatch: FX 0Ch at the countdown, FX 8 as it opens, then the tribe's tune
    const sfx = (fx) => s.m.cs16('L2', SND.FXTranslateTable + 2 * fx)
    expect(calls).toContainEqual({ drv: 'music', ah: 0x0e, al: sfx(0x0c) })
    expect(calls).toContainEqual({ drv: 'music', ah: 0x0e, al: sfx(8) })
    expect(calls).toContainEqual({ drv: 'music', ah: 2, al: tune })
    const tuneAt = calls.findIndex((e) => e.ah === 2)
    expect(calls.findIndex((e) => e.al === sfx(8) && e.ah === 0x0e)).toBeLessThan(tuneAt)
    // the nuke: 'oh no' (FX 21h) and the explosions (FX 9) - lemming deaths
    expect(calls).toContainEqual({ drv: 'music', ah: 0x0e, al: sfx(0x21) })
    expect(calls).toContainEqual({ drv: 'music', ah: 0x0e, al: sfx(9) })
    expect(fxNumberOf(s, sfx(9))).toBe(9)
    // one tick per timer ISR call
    expect(ticks.length).toBe(log.filter((e) => e.ah === 3).length)
    // the driver played them: PlayTune loaded song 3 (tempo), each trigger wrote that SFX record's registers
    const t2 = audio.trace.find((c) => c.ah === 2)
    expect(t2.al).toBe(3)
    const explosion = audio.trace.find((c) => c.ah === 0x0e && c.al === sfx(9))
    const rd = simulateSfx(ADLIB_BIN, sfx(9)).events.slice(1).map((e) => [e.reg, e.val]).flat()
    expect(explosion.writes.slice(2)).toEqual(rd)
    // no frame's driver work is long (the first PlayTune included)
    expect(consumeMs).toBeLessThan(40)
  })

  it('LEVEL010 (Beach), Sound Blaster: digitized effects, AdLib tune of the Beach tribe', { timeout: 120000 }, () => {
    const { s, log, ticks, audio } = playLevel(10, 'sblast', 450, { nukeAt: 200 })
    expect(audio.errors).toEqual([])
    expect(s.m.s16(s.m.L(L2V.CurrentStyle))).toBe(1)
    const tune = s.m.cs16('PROCESS', 0x171 + 2)
    expect(tune).toBe(0)
    expect(log).toContainEqual({ drv: 'music', ah: 2, al: tune })
    expect(log.some((e) => e.drv === 'music' && e.ah === 0x0e)).toBe(false) // effects go to the FX driver
    const fx = log.filter((e) => e.drv === 'fx' && e.ah === 0x0e)
    expect(fx).toContainEqual(expect.objectContaining({ drv: 'fx', ah: 0x0e, sample: 0x0a, dx: 0x100 })) // FX 8, the hatch
    expect(fx).toContainEqual(expect.objectContaining({ drv: 'fx', ah: 0x0e, sample: 0x0b, dx: 0x100 })) // FX 9, an explosion
    // each trigger's CX:BX holds that sample's VOC file (in the EMS frame, or the staging copy)
    expect(fx.filter((e) => e.head).length).toBeGreaterThan(3)
    for (const e of fx.filter((x) => x.head)) expect(Buffer.from(e.head).equals(Buffer.from(VOC.subarray(0x200 + readSampleBank(VOC)[e.sample].offset).subarray(0, 0x1a))), `sample ${e.sample}`).toBe(true)
    const bank = readSampleBank(VOC)
    const sb = ticks.flatMap((t) => t.sb ?? [])
    expect(sb.length).toBe(fx.length)
    sb.forEach((e, i) => expect(e.rate).toBeCloseTo(sbRate((fx[i].dx & 0xff) || bank[fx[i].sample].timeConstant)))
  })
})

describe('renderer', () => {
  it('OPL2 core: a 440 Hz carrier (fnum 244h, block 4) at full level', () => {
    const o = new Opl2()
    for (const [r, v] of [[1, 0x20], [0x20, 1], [0x23, 1], [0x40, 0x3f], [0x43, 0], [0x60, 0xf0], [0x63, 0xf0], [0x83, 0x00], [0xc0, 1], [0xa0, 0x44], [0xb0, 0x32]]) o.write(r, v)
    const n = 49716
    let zc = 0
    let peak = 0
    let prev = 0
    for (let i = 0; i < n; i++) { const v = o.generate(); if (i > 1000) { if (prev < 0 && v >= 0) zc++; peak = Math.max(peak, Math.abs(v)) } prev = v }
    expect(zc * n / (n - 1000)).toBeCloseTo(0x244 * OPL2_RATE / 2 ** 16, -1)
    expect(peak).toBeGreaterThan(4000)
    // key off with release rate 0 on an EGT=0 voice: held; with RR 15 it dies within ~20 ms
    o.write(0x83, 0x0f); o.write(0xb0, 0x12)
    for (let i = 0; i < 1000; i++) o.generate()
    let tail = 0
    for (let i = 0; i < 1000; i++) tail = Math.max(tail, Math.abs(o.generate()))
    expect(tail).toBeLessThan(40) // only the silent modulator's -47 dB floor remains
  })

  it('renders incrementally: tick by tick as queued, the same output in 128-sample blocks as in one go', { timeout: 120000 }, () => {
    const { ticks } = playLevel(5, 'adlib', 160)
    const a = new AudioRenderer()
    const b = new AudioRenderer()
    for (const t of ticks) { a.push(t); b.push(t) }
    const n = Math.floor(a.samplesPerTick * ticks.length)
    const whole = a.render(new Float32Array(n))
    const parts = new Float32Array(n)
    for (let o = 0; o < n; o += 128) b.render(parts, Math.min(128, n - o), o)
    expect(parts).toEqual(whole)
    expect(a.stats.ticks).toBe(ticks.length)
    let peak = 0; let sq = 0
    for (const v of whole) { peak = Math.max(peak, Math.abs(v)); sq += v * v }
    expect(peak).toBeGreaterThan(0.05)
    expect(Math.sqrt(sq / n)).toBeGreaterThan(0.005)
    // a block costs well under its duration (128 samples = 2.6 ms of audio)
    const c = new AudioRenderer()
    for (const t of ticks) c.push(t)
    const t0 = performance.now()
    for (let i = 0; i < 200; i++) c.render(new Float32Array(128))
    expect((performance.now() - t0) / 200).toBeLessThan(2.6)
  })

  it('realtime mode: waits for the jitter buffer, holds on underrun, catches up when far behind', () => {
    const r = new AudioRenderer({ realtime: true, startTicks: 8, maxTicks: 20 })
    const spt = Math.ceil(r.samplesPerTick)
    for (let i = 0; i < 7; i++) r.push({ w: [] })
    r.render(new Float32Array(spt * 3))
    expect(r.stats.ticks).toBe(0)
    r.push({ w: [] })
    r.render(new Float32Array(spt * 3))
    expect(r.stats.ticks).toBe(3)
    for (let i = 0; i < 40; i++) r.push({ w: [] })
    r.render(new Float32Array(spt))
    expect(r.queued).toBeLessThanOrEqual(20)
    expect(TIMER_HZ).toBeCloseTo(70.086, 2)
  })
})
