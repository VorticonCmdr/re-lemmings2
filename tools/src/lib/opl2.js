/**
 * Self-contained, dependency-free software OPL2 (Yamaha YM3812) synthesizer:
 * a register-writable chip model that renders directly to PCM samples. This
 * implements the approximate ("proven correct by listening", not
 * hardware-bit-exact) synthesis model documented in
 * `../../../lemmings-1-docs/SOUND_FORMAT_ADLIB.md` §10 - a from-scratch,
 * independently-validated write-up of the same chip this game's own
 * `MUSIC/ADLIB.BIN` driver targets (see `adlibDriver.js`). Hardware-exact
 * envelope timing and the log-sin/exp synthesis core that §11 of that same
 * doc extracted from a third-party reimplementation are a documented,
 * not-yet-taken step up in fidelity - see that section for the six lookup
 * tables and what would need to change here to use them.
 *
 * Usage: `writeReg(addr, val)` for every register write (see `adlibDriver.js`
 * for how a decoded song/SFX becomes a stream of these), then `render(n)` to
 * pull PCM samples advancing the chip's internal clock by `n` samples.
 * Interleaving writes and render calls (write, render a few samples, write
 * again, ...) is how a real player drives this - `adlibPlayer.js` does
 * exactly that.
 */

const MULT_TABLE = [0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 15, 15]

const TWO_PI = Math.PI * 2

// OPL2's own internal clock-derived constant (3579545 Hz / 72) that the F-Number/Block -> Hz
// formula uses - fixed by the chip, independent of whatever sample rate we choose to render at.
const OPL2_FREQ_CONSTANT = 49716

function attackSeconds(nibble) {
  return nibble === 0 ? Infinity : 6 / Math.pow(1.62, nibble)
}

function decayReleaseSeconds(nibble) {
  return nibble === 0 ? Infinity : 18 / Math.pow(1.62, nibble)
}

function waveform(argRadians, type) {
  let a = argRadians % TWO_PI
  if (a < 0) a += TWO_PI
  const s = Math.sin(a)
  switch (type) {
    case 1:
      return a < Math.PI ? s : 0
    case 2:
      return Math.abs(s)
    case 3:
      return a < Math.PI ? Math.abs(s) : 0
    default:
      return s
  }
}

class Operator {
  constructor() {
    this.mult = 1
    this.am = false
    this.vib = false
    this.egt = false
    this.waveformType = 0
    this.attackN = 0
    this.decayN = 0
    this.sustainN = 0
    this.releaseN = 0
    this.totalLevel = 0x3f
    this.on = false
    this.state = 'off' // off | attack | decay | sustain | release
    this.env = 0
    this.phase = 0
    this.prevOut1 = 0
    this.prevOut2 = 0
  }

  writeAmVibEgtKsrMult(v) {
    this.am = !!(v & 0x80)
    this.vib = !!(v & 0x40)
    this.egt = !!(v & 0x20)
    this.mult = MULT_TABLE[v & 0xf]
  }

  writeAttackDecay(v) {
    this.attackN = v >> 4
    this.decayN = v & 0xf
  }

  writeSustainRelease(v) {
    this.sustainN = v >> 4
    this.releaseN = v & 0xf
  }

  writeKslTotalLevel(v) {
    this.totalLevel = v & 0x3f
  }

  writeWaveform(v) {
    this.waveformType = v & 0x3
  }

  keyOn() {
    if (!this.on) this.state = 'attack'
    this.on = true
  }

  keyOff() {
    this.on = false
    if (this.state !== 'off') this.state = 'release'
  }

  step(dt) {
    switch (this.state) {
      case 'attack': {
        const t = attackSeconds(this.attackN)
        if (t === Infinity) break
        this.env += dt / t
        if (this.env >= 1) {
          this.env = 1
          this.state = 'decay'
        }
        break
      }
      case 'decay': {
        const sustainLevel = 1 - this.sustainN / 15
        const t = decayReleaseSeconds(this.decayN)
        if (t === Infinity) break
        this.env -= dt / t
        if (this.env <= sustainLevel) {
          this.env = sustainLevel
          this.state = this.egt ? 'sustain' : 'release'
        }
        break
      }
      case 'sustain':
        break
      case 'release': {
        const t = decayReleaseSeconds(this.releaseN)
        if (t === Infinity) break
        this.env -= dt / t
        if (this.env <= 0) {
          this.env = 0
          this.state = 'off'
        }
        break
      }
      default:
        this.env = 0
    }
  }

  attenuation() {
    return this.env * Math.pow(10, -(this.totalLevel * 0.75) / 20)
  }
}

/** Register offset (0-31, the raw low bits of an operator register) -> {channel, slot}. Gaps (6,7,14,15,22-31) are invalid. */
const OP_OFFSET_TO_CHANNEL = (() => {
  const table = new Array(32).fill(null)
  const musicMap = [
    [0, 0, 0],
    [1, 1, 0],
    [2, 2, 0],
    [3, 0, 1],
    [4, 1, 1],
    [5, 2, 1],
    [8, 3, 0],
    [9, 4, 0],
    [10, 5, 0],
    [11, 3, 1],
    [12, 4, 1],
    [13, 5, 1],
    [16, 6, 0],
    [17, 7, 0],
    [18, 8, 0],
    [19, 6, 1],
    [20, 7, 1],
    [21, 8, 1],
  ]
  for (const [offset, channel, slot] of musicMap) table[offset] = { channel, slot }
  return table
})()

export class OPL2 {
  constructor(sampleRate = 49716) {
    this.sampleRate = sampleRate
    this.channels = Array.from({ length: 9 }, () => ({
      op: [new Operator(), new Operator()], // slot 0 = modulator ("op1"), slot 1 = carrier ("op2")
      fnum: 0,
      block: 0,
      keyOn: false,
      feedback: 0,
      algorithm: 0,
    }))
    this.tremoloPhase = 0
    this.vibratoPhase = 0
  }

  writeReg(addr, val) {
    if (addr >= 0x20 && addr <= 0x35) return this._opWrite(addr - 0x20, (o) => o.writeAmVibEgtKsrMult(val))
    if (addr >= 0x40 && addr <= 0x55) return this._opWrite(addr - 0x40, (o) => o.writeKslTotalLevel(val))
    if (addr >= 0x60 && addr <= 0x75) return this._opWrite(addr - 0x60, (o) => o.writeAttackDecay(val))
    if (addr >= 0x80 && addr <= 0x95) return this._opWrite(addr - 0x80, (o) => o.writeSustainRelease(val))
    if (addr >= 0xe0 && addr <= 0xf5) return this._opWrite(addr - 0xe0, (o) => o.writeWaveform(val))
    if (addr >= 0xa0 && addr <= 0xa8) {
      const c = this.channels[addr - 0xa0]
      c.fnum = (c.fnum & 0x300) | val
      return
    }
    if (addr >= 0xb0 && addr <= 0xb8) {
      const c = this.channels[addr - 0xb0]
      c.fnum = (c.fnum & 0xff) | ((val & 0x3) << 8)
      c.block = (val >> 2) & 0x7
      const keyOn = !!(val & 0x20)
      if (keyOn && !c.keyOn) {
        c.op[0].keyOn()
        c.op[1].keyOn()
      } else if (!keyOn && c.keyOn) {
        c.op[0].keyOff()
        c.op[1].keyOff()
      }
      c.keyOn = keyOn
      return
    }
    if (addr >= 0xc0 && addr <= 0xc8) {
      const c = this.channels[addr - 0xc0]
      c.feedback = (val >> 1) & 0x7
      c.algorithm = val & 0x1
      return
    }
    // 0x01 (waveform-select enable), 0x08 (CSM/NOTE-SEL), 0xBD (tremolo/vibrato depth, rhythm) -
    // this model always behaves as if 0x01=0x20 and 0xBD=0xC0 (deep LFO, non-rhythm, all 4
    // waveforms enabled), matching every driver init sequence traced in this project so far.
  }

  _opWrite(offset, fn) {
    const slot = OP_OFFSET_TO_CHANNEL[offset]
    if (!slot) return
    fn(this.channels[slot.channel].op[slot.slot])
  }

  /** Renders `n` samples, advancing the chip's internal state. @returns {Float32Array} */
  render(n) {
    const out = new Float32Array(n)
    const dt = 1 / this.sampleRate
    for (let i = 0; i < n; i++) {
      this.tremoloPhase = (this.tremoloPhase + dt * 3.7) % 1
      this.vibratoPhase = (this.vibratoPhase + dt * 6.1) % 1
      const tremoloGain = Math.pow(10, (Math.sin(TWO_PI * this.tremoloPhase) * 4.8) / 20)
      const vibratoRatio = Math.pow(2, (Math.sin(TWO_PI * this.vibratoPhase) * 14) / 1200)
      let sample = 0
      for (const c of this.channels) sample += this._renderChannel(c, dt, tremoloGain, vibratoRatio)
      out[i] = sample
    }
    return out
  }

  _renderChannel(c, dt, tremoloGain, vibratoRatio) {
    const [mod, car] = c.op
    if (mod.state === 'off' && car.state === 'off' && !c.keyOn) return 0
    mod.step(dt)
    car.step(dt)

    const baseFreq = (OPL2_FREQ_CONSTANT * c.fnum) / Math.pow(2, 20 - c.block)
    let modFreq = baseFreq * mod.mult
    let carFreq = baseFreq * car.mult
    if (mod.vib) modFreq *= vibratoRatio
    if (car.vib) carFreq *= vibratoRatio

    const fb = c.feedback
    const fbMod = fb > 0 ? ((mod.prevOut1 + mod.prevOut2) * Math.PI) / (1 << (7 - fb)) : 0
    let modOut = waveform(mod.phase * TWO_PI + fbMod, mod.waveformType) * mod.attenuation()
    if (mod.am) modOut *= tremoloGain
    mod.prevOut2 = mod.prevOut1
    mod.prevOut1 = modOut
    mod.phase = (mod.phase + modFreq * dt) % 1

    let carOut
    if (c.algorithm === 0) {
      const carArg = car.phase * TWO_PI + modOut * Math.PI
      carOut = waveform(carArg, car.waveformType) * car.attenuation()
      if (car.am) carOut *= tremoloGain
    } else {
      let carWave = waveform(car.phase * TWO_PI, car.waveformType) * car.attenuation()
      if (car.am) carWave *= tremoloGain
      carOut = modOut * 0.5 + carWave * 0.5
    }
    car.phase = (car.phase + carFreq * dt) % 1

    return carOut * 0.15 // per-channel headroom so 9 summed channels don't clip
  }
}
