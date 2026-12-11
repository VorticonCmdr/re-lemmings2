/**
 * Renders `tandyDriver.js`'s decoded event schedule to PCM: a small
 * software SN76489-compatible PSG (3 square-wave tone channels + 1 noise
 * channel), driven by the same raw command-byte stream the real chip at
 * port `0xC0` would receive (see `tandyDriver.js`'s header for the register
 * format). Volume is fixed at maximum for every note (the driver's real
 * per-instrument envelope table wasn't traced this session), so this
 * renders correct pitches and rhythm but without the original's volume
 * shaping.
 */

import { simulateSong } from './tandyDriver.js'

const TANDY_CLOCK_HZ = 3579545

class SN76489 {
  constructor() {
    this.tonePeriod = [0, 0, 0]
    this.toneAttenuation = [15, 15, 15]
    this.noiseMode = 0
    this.noiseAttenuation = 15
    this.tonePhase = [0, 0, 0]
    this.lastLatchedChannel = 0
    this.lastLatchedIsVolume = false
    this.lfsr = 0x4000
    this.noisePhase = 0
    this.noiseOut = 1
  }

  writeByte(byte) {
    if (byte & 0x80) {
      const channel = (byte >> 5) & 0x3
      const isVolume = !!(byte & 0x10)
      const data = byte & 0xf
      this.lastLatchedChannel = channel
      this.lastLatchedIsVolume = isVolume
      if (channel === 3) {
        if (isVolume) this.noiseAttenuation = data
        else {
          this.noiseMode = data & 0x7
          this.lfsr = 0x4000
        }
      } else {
        if (isVolume) this.toneAttenuation[channel] = data
        else this.tonePeriod[channel] = (this.tonePeriod[channel] & 0x3f0) | data
      }
    } else {
      // "data" follow-up byte: only meaningful after a tone-frequency latch (6 more bits)
      if (this.lastLatchedChannel !== 3 && !this.lastLatchedIsVolume) {
        const channel = this.lastLatchedChannel
        this.tonePeriod[channel] = (this.tonePeriod[channel] & 0xf) | ((byte & 0x3f) << 4)
      }
    }
  }

  render(n, sampleRate) {
    const out = new Float32Array(n)
    const dt = 1 / sampleRate
    // SN76489 divides its input clock by 32 internally for tone generation.
    const noiseTapRates = [TANDY_CLOCK_HZ / 512, TANDY_CLOCK_HZ / 1024, TANDY_CLOCK_HZ / 2048, null]
    for (let i = 0; i < n; i++) {
      let sample = 0
      for (let c = 0; c < 3; c++) {
        if (this.toneAttenuation[c] >= 15 || this.tonePeriod[c] === 0) continue
        const freq = TANDY_CLOCK_HZ / (32 * this.tonePeriod[c])
        this.tonePhase[c] = (this.tonePhase[c] + freq * dt) % 1
        const level = (15 - this.toneAttenuation[c]) / 15
        sample += (this.tonePhase[c] < 0.5 ? 1 : -1) * level * 0.2
      }
      if (this.noiseAttenuation < 15) {
        const rateSel = this.noiseMode & 0x3
        const noiseFreq = rateSel === 3 ? TANDY_CLOCK_HZ / (32 * (this.tonePeriod[2] || 1)) : noiseTapRates[rateSel]
        this.noisePhase += noiseFreq * dt
        while (this.noisePhase >= 1) {
          this.noisePhase -= 1
          const feedback = this.noiseMode & 0x4 ? ((this.lfsr & 1) ^ ((this.lfsr >> 1) & 1)) : this.lfsr & 1
          this.lfsr = (this.lfsr >> 1) | (feedback << 14)
          this.noiseOut = this.lfsr & 1 ? 1 : -1
        }
        const level = (15 - this.noiseAttenuation) / 15
        sample += this.noiseOut * level * 0.15
      }
      out[i] = sample
    }
    return out
  }
}

function renderSchedule(schedule, { sampleRate = 44100, tailSeconds = 0.3 } = {}) {
  const chip = new SN76489()
  const totalSeconds = schedule.durationSeconds + tailSeconds
  const totalSamples = Math.max(1, Math.ceil(totalSeconds * sampleRate))
  const out = new Float32Array(totalSamples)

  const events = schedule.events
  let ei = 0
  let sampleCursor = 0
  while (sampleCursor < totalSamples) {
    const nextEventSample = ei < events.length ? Math.min(totalSamples, Math.round(events[ei].time * sampleRate)) : totalSamples
    const chunk = Math.max(0, nextEventSample - sampleCursor)
    if (chunk > 0) {
      out.set(chip.render(chunk, sampleRate), sampleCursor)
      sampleCursor += chunk
    }
    while (ei < events.length && Math.round(events[ei].time * sampleRate) <= sampleCursor) {
      chip.writeByte(events[ei].byte)
      ei++
    }
  }
  return out
}

/** @returns {{samples:Float32Array, sampleRate:number, schedule:object}} */
export function renderSong(bytes, songIndex, opts = {}) {
  const schedule = simulateSong(bytes, songIndex, opts)
  const sampleRate = opts.sampleRate ?? 44100
  return { samples: renderSchedule(schedule, opts), sampleRate, schedule }
}
