/**
 * The audio thread's half of the game sound (DOM-free: runs inside the AudioWorklet, in the
 * ScriptProcessor fallback, and under Node for tests / WAV rendering).
 *
 * Input is a queue of timer ticks, one per call of the drivers' AH=3 service (the game's timer
 * ISR, 70.086 Hz - SoundDriverTick, asm/L2.asm 0x47BC). Each tick carries the OPL2 register
 * writes the drivers made since the previous tick (`w`: flat [reg, val, ...]) and the Sound
 * Blaster triggers (`sb`: [{ s: sample index, rate, repeat } | { stop: true }]). At the start of a
 * tick its SB triggers start and its writes go to the OPL2 core one per chip sample (20.1 us): the
 * drivers' write primitive (ADLIB.BIN 0x05D8) waits on PIT channel 2 after the index and after
 * the data byte, about one sample per register on the real machine. That spacing matters: the
 * tracker retriggers a note with key-off then key-on in the same tick (B0h without, then with
 * bit 5), and the chip's envelope only restarts the attack if it saw the key-off for at least a
 * sample. Then the rest of the 1/70.086 s tick is rendered.
 *
 * Real-time pacing (`realtime: true`): the game produces ticks in bursts (one runFrame = 4+
 * ticks), so a small jitter buffer is kept: playback of the queue starts once `startTicks` are
 * waiting; on an underrun the chip keeps sounding without new writes and the buffer refills to
 * half of that. While the queue is above the target (`startTicks` + 6) ticks play 6% shorter,
 * while it is nearly empty 6% longer (a slight tempo drift instead of a jump); only beyond
 * `maxTicks` (the game ran far ahead, e.g. after a stall) are ticks applied back to back.
 *
 * Sound Blaster model (MUSIC/SBLAST.BIN AH=0Eh, see audioEngine.js): one voice; a trigger stops
 * the sample playing (DSP D0h) and starts the new one; 8-bit unsigned PCM at `rate` Hz played
 * `repeat` times, linearly interpolated to the output rate.
 */
import { Opl2, OPL2_RATE } from './audioOpl2.js'

export const TIMER_HZ = 25175000 / (800 * 449)

export class AudioRenderer {
  /**
   * @param {object} [o]
   * @param {number} [o.sampleRate]  output rate (default: the OPL2's own 49716 Hz - no resampling)
   * @param {boolean} [o.realtime]  jitter-buffer the queue (default false: apply ticks as soon as queued)
   * @param {number} [o.oplGain] [o.sbGain]  mix levels
   */
  constructor({ sampleRate = OPL2_RATE, realtime = false, startTicks = 6, maxTicks = 24, oplGain = 1.4, sbGain = 0.55 } = {}) {
    this.sampleRate = sampleRate
    this.realtime = realtime
    this.startTicks = startTicks
    this.maxTicks = maxTicks
    this.oplGain = oplGain
    this.sbGain = sbGain
    this.samples = [] // index -> Uint8Array (unsigned 8-bit PCM)
    this.samplesPerTick = sampleRate / TIMER_HZ
    this.reset()
  }

  reset() {
    this.opl = new Opl2()
    this.queue = []
    this.qHead = 0
    this.started = !this.realtime
    this.waitFor = this.startTicks
    this.tickLeft = 0
    this.oplAcc = 0
    this.oplPrev = 0
    this.oplCur = 0
    this.voice = null
    this.pw = [] // pending OPL2 writes [reg, val, ...] and the next one's index
    this.pi = 0
    this.stats = { ticks: 0, underruns: 0, skipped: 0, samples: 0 }
  }

  /** @param {Uint8Array[]} samples  index -> PCM (8-bit unsigned) */
  setSamples(samples) { this.samples = samples }

  push(tick) { this.queue.push(tick) }

  get queued() { return this.queue.length - this.qHead }

  #take() {
    const t = this.queue[this.qHead++]
    if (this.qHead > 256) { this.queue = this.queue.slice(this.qHead); this.qHead = 0 }
    return t
  }

  #apply(t) {
    const w = t.w
    if (w && w.length) {
      this.pw = this.pi >= this.pw.length ? w : this.pw.slice(this.pi).concat(w)
      this.pi = 0
    }
    if (t.sb) {
      for (const e of t.sb) {
        if (e.stop) { this.voice = null; continue }
        const pcm = this.samples[e.s]
        if (!pcm || !pcm.length) { this.voice = null; continue }
        this.voice = { pcm, pos: 0, step: e.rate / this.sampleRate, repeat: e.repeat ?? 1 }
      }
    }
    this.stats.ticks++
  }

  #tickStart() {
    if (!this.started) {
      if (this.queued >= this.waitFor) this.started = true
      else return
    }
    if (!this.queued) {
      if (this.realtime) { this.started = false; this.stats.underruns++; this.waitFor = Math.max(2, this.startTicks >> 1) }
      return
    }
    this.#apply(this.#take())
    if (this.realtime) {
      while (this.queued > this.maxTicks) { this.#apply(this.#take()); this.stats.skipped++ }
    }
  }

  /** one OPL2 sample, after the next pending register write (one write per sample: see the header) */
  #chipSample() {
    if (this.pi < this.pw.length) { this.opl.write(this.pw[this.pi], this.pw[this.pi + 1]); this.pi += 2 }
    return this.opl.generate()
  }

  /** fills `out` (Float32Array) from `offset` with `n` samples */
  render(out, n = out.length, offset = 0) {
    const opl = this.opl
    const native = this.sampleRate === OPL2_RATE
    const oplK = this.oplGain / 32768
    const step = OPL2_RATE / this.sampleRate
    for (let i = 0; i < n; i++) {
      if (this.tickLeft <= 0) {
        this.#tickStart()
        // realtime: drift towards the buffer target by playing ticks 6% shorter / longer
        let len = this.samplesPerTick
        if (this.realtime && this.started) {
          if (this.queued > this.startTicks + 6) len *= 0.94
          else if (this.queued < 2) len *= 1.06
        }
        this.tickLeft += len
      }
      this.tickLeft--
      let s
      if (native) s = this.#chipSample()
      else {
        this.oplAcc += step
        while (this.oplAcc >= 1) { this.oplPrev = this.oplCur; this.oplCur = this.#chipSample(); this.oplAcc -= 1 }
        s = this.oplPrev + (this.oplCur - this.oplPrev) * this.oplAcc
      }
      let v = s * oplK
      const vo = this.voice
      if (vo) {
        const p = vo.pos
        const k = p | 0
        const a = vo.pcm[k]
        const b = k + 1 < vo.pcm.length ? vo.pcm[k + 1] : 128
        v += ((a + (b - a) * (p - k)) - 128) * (this.sbGain / 128)
        vo.pos += vo.step
        if (vo.pos >= vo.pcm.length) {
          if (--vo.repeat > 0) vo.pos = 0
          else this.voice = null
        }
      }
      out[offset + i] = v > 1 ? 1 : v < -1 ? -1 : v
    }
    this.stats.samples += n
    return out
  }
}
