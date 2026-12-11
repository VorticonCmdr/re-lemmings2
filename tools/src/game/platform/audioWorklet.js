/**
 * AudioWorklet processor 'l2-audio': the game sound's audio thread (see sound.js). Messages:
 *   { samples: Uint8Array[] }  the digitized bank (index -> 8-bit unsigned PCM)
 *   { ticks: [{ w, sb }] }     timer ticks from the game thread (audioEngine.js)
 *   { reset: true }            drop the queue, fresh chip
 * `sampleRate` is the AudioWorkletGlobalScope's (the context's) rate.
 */
import { AudioRenderer } from './audioRenderer.js'

class L2AudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.r = new AudioRenderer({ sampleRate, realtime: true })
    this.port.onmessage = (e) => {
      const d = e.data
      try {
        if (d.ticks) for (const t of d.ticks) this.r.push(t)
        else if (d.samples) this.r.setSamples(d.samples)
        else if (d.reset) this.r.reset()
        else if (d.stats) this.port.postMessage({ stats: { ...this.r.stats, queued: this.r.queued } })
      } catch (err) {
        this.port.postMessage({ error: String(err?.message ?? err) })
      }
    }
  }

  process(inputs, outputs) {
    const ch = outputs[0]
    this.r.render(ch[0], ch[0].length)
    for (let i = 1; i < ch.length; i++) ch[i].set(ch[0])
    return true
  }
}

registerProcessor('l2-audio', L2AudioProcessor)
