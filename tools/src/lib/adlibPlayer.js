/**
 * Glue between `adlibDriver.js` (decodes `MUSIC/ADLIB.BIN` song/SFX data into
 * a time-ordered register-write schedule) and `opl2.js` (a software OPL2
 * that turns register writes into PCM). Renders an entire song or SFX to a
 * plain `Float32Array` of mono samples up front - no real-time audio API
 * dependency, so this is directly unit-testable, and the caller wraps the
 * result in a Web Audio `AudioBuffer` for playback (see the Music tab in
 * `tools/src/ui/app.js`).
 */

import { OPL2 } from './opl2.js'
import { simulateSong, simulateSfx } from './adlibDriver.js'

/**
 * @param {{events:{time:number,reg:number,val:number}[], durationSeconds:number}} schedule
 * @param {{sampleRate?:number, tailSeconds?:number}} [opts]
 * @returns {Float32Array}
 */
function renderSchedule(schedule, { sampleRate = 49716, tailSeconds = 1.5 } = {}) {
  const opl2 = new OPL2(sampleRate)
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
      out.set(opl2.render(chunk), sampleCursor)
      sampleCursor += chunk
    }
    while (ei < events.length && Math.round(events[ei].time * sampleRate) <= sampleCursor) {
      opl2.writeReg(events[ei].reg, events[ei].val)
      ei++
    }
  }
  return out
}

/**
 * Renders song `songIndex` from a decompressed `ADLIB.BIN` byte array to PCM.
 * @param {Uint8Array} bytes
 * @param {number} songIndex
 * @param {object} [opts] forwarded to `simulateSong` (e.g. `outerTickHz`, `maxSeconds`) and `renderSchedule` (`sampleRate`, `tailSeconds`)
 * @returns {{samples:Float32Array, sampleRate:number, schedule:object}}
 */
export function renderSong(bytes, songIndex, opts = {}) {
  const schedule = simulateSong(bytes, songIndex, opts)
  const sampleRate = opts.sampleRate ?? 49716
  const samples = renderSchedule(schedule, opts)
  return { samples, sampleRate, schedule }
}

/**
 * Renders SFX `index` from a decompressed `ADLIB.BIN` byte array to PCM.
 * @param {Uint8Array} bytes
 * @param {number} index
 * @param {object} [opts]
 * @returns {{samples:Float32Array, sampleRate:number, schedule:object}}
 */
export function renderSfx(bytes, index, opts = {}) {
  const schedule = simulateSfx(bytes, index, opts)
  const sampleRate = opts.sampleRate ?? 49716
  const samples = renderSchedule(schedule, { ...opts, tailSeconds: opts.tailSeconds ?? 1 })
  return { samples, sampleRate, schedule }
}
