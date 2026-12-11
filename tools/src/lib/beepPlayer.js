/**
 * Renders `beepDriver.js`'s decoded event schedule to PCM: a single
 * PIT-driven square wave, exactly what real PC-speaker hardware produces
 * (binary on/off at the speaker gate, no volume/envelope control - see
 * `beepDriver.js`'s header for the port `0x43`/`0x42`/`0x61` sequence this
 * approximates). Much simpler than `opl2.js`: one oscillator, no FM, no
 * envelope - just a 50%-duty square wave that changes frequency or falls
 * silent at each scheduled event.
 */

import { simulateSong, simulateSfx } from './beepDriver.js'

function renderSchedule(schedule, { sampleRate = 44100, tailSeconds = 0.3 } = {}) {
  const totalSeconds = schedule.durationSeconds + tailSeconds
  const totalSamples = Math.max(1, Math.ceil(totalSeconds * sampleRate))
  const out = new Float32Array(totalSamples)

  const events = schedule.events
  let ei = 0
  let currentFreq = null
  let phase = 0
  const dt = 1 / sampleRate

  for (let i = 0; i < totalSamples; i++) {
    const t = i * dt
    while (ei < events.length && events[ei].time <= t) {
      currentFreq = events[ei].freq
      ei++
    }
    if (currentFreq) {
      phase += currentFreq * dt
      phase -= Math.floor(phase)
      out[i] = phase < 0.5 ? 0.25 : -0.25 // modest amplitude - a real speaker's square wave is harsh at full scale
    }
  }
  return out
}

/** @returns {{samples:Float32Array, sampleRate:number, schedule:object}} */
export function renderSong(bytes, songIndex = 0, opts = {}) {
  const schedule = simulateSong(bytes, songIndex, opts)
  const sampleRate = opts.sampleRate ?? 44100
  return { samples: renderSchedule(schedule, opts), sampleRate, schedule }
}

/** @returns {{samples:Float32Array, sampleRate:number, schedule:object}} */
export function renderSfx(bytes, index, opts = {}) {
  const schedule = simulateSfx(bytes, index, opts)
  const sampleRate = opts.sampleRate ?? 44100
  return { samples: renderSchedule(schedule, { ...opts, tailSeconds: opts.tailSeconds ?? 0.05 }), sampleRate, schedule }
}
