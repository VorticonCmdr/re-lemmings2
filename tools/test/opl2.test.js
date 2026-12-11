import { describe, it, expect } from 'vitest'
import { OPL2 } from '../src/lib/opl2.js'

function rms(samples) {
  let sum = 0
  for (const s of samples) sum += s * s
  return Math.sqrt(sum / samples.length)
}

function noteOnCleanTone(opl2, { fnum = 500, block = 4, waveform = 0 } = {}) {
  opl2.writeReg(0x20, 0x01) // modulator: no AM/VIB, mult=1 (MULT_TABLE[0] is 0.5, not 1 - nibble 1 is the true unity multiplier)
  opl2.writeReg(0x40, 0x00) // modulator: max level (loud) - irrelevant, algorithm 1 ignores it half
  opl2.writeReg(0x60, 0xf0) // modulator: instant attack, slow decay
  opl2.writeReg(0x80, 0x0f) // modulator: sustain full, slow release
  opl2.writeReg(0xe0, waveform)
  opl2.writeReg(0x23, 0x01) // carrier: mult=1
  opl2.writeReg(0x43, 0x00) // carrier: max level (loudest, level 0 = 0dB atten)
  opl2.writeReg(0x63, 0xf0) // carrier: instant attack
  opl2.writeReg(0x83, 0x0f) // carrier: sustain full
  opl2.writeReg(0xe3, waveform)
  opl2.writeReg(0xc0, 0x01) // algorithm 1 (additive), no feedback
  opl2.writeReg(0xa0, fnum & 0xff)
  opl2.writeReg(0xb0, 0x20 | (block << 2) | (fnum >> 8))
}

describe('OPL2', () => {
  it('is silent with nothing keyed on', () => {
    const opl2 = new OPL2(48000)
    const samples = opl2.render(1000)
    expect(rms(samples)).toBe(0)
  })

  it('produces energy once a channel is keyed on with a nonzero fnum', () => {
    const opl2 = new OPL2(48000)
    noteOnCleanTone(opl2)
    const samples = opl2.render(4000)
    expect(rms(samples)).toBeGreaterThan(0)
  })

  it('never produces NaN or Infinity', () => {
    const opl2 = new OPL2(48000)
    noteOnCleanTone(opl2)
    const samples = opl2.render(8000)
    for (const s of samples) {
      expect(Number.isFinite(s)).toBe(true)
    }
  })

  it('decays toward silence after key-off', () => {
    const opl2 = new OPL2(48000)
    noteOnCleanTone(opl2, { fnum: 500, block: 4 })
    opl2.render(2000) // let the attack settle
    opl2.writeReg(0xb0, (0x04 << 2) | (500 >> 8)) // key off (clear bit 5), keep fnum/block
    opl2.writeReg(0x60, 0x00) // fast-ish decay isn't set; force fast release instead
    opl2.writeReg(0x80, 0x0f) // release nibble 15 = fastest
    opl2.writeReg(0x63, 0x00)
    opl2.writeReg(0x83, 0x0f)
    const early = rms(opl2.render(500))
    const late = rms(opl2.render(20000))
    expect(late).toBeLessThan(early)
  })

  it('produces roughly the expected fundamental frequency for a clean sine tone', () => {
    const sampleRate = 48000
    const opl2 = new OPL2(sampleRate)
    const fnum = 500
    const block = 4
    noteOnCleanTone(opl2, { fnum, block, waveform: 0 })
    opl2.render(2000) // skip the brief attack ramp
    const samples = opl2.render(8000)

    let crossings = 0
    for (let i = 1; i < samples.length; i++) {
      if (samples[i - 1] <= 0 && samples[i] > 0) crossings++
    }
    const measuredFreq = (crossings * sampleRate) / samples.length
    const expectedFreq = (49716 * fnum) / Math.pow(2, 20 - block)
    // Loose tolerance: this checks the frequency formula and phase accumulation are in the right
    // ballpark, not exact-cycle-accurate zero-crossing counting.
    expect(measuredFreq).toBeGreaterThan(expectedFreq * 0.8)
    expect(measuredFreq).toBeLessThan(expectedFreq * 1.2)
  })

  it('ignores unmapped/global register addresses without throwing', () => {
    const opl2 = new OPL2()
    expect(() => {
      opl2.writeReg(0x01, 0x20)
      opl2.writeReg(0x08, 0x00)
      opl2.writeReg(0xbd, 0xc0)
      opl2.writeReg(0x06, 0xff) // operator-register gap
    }).not.toThrow()
  })
})
