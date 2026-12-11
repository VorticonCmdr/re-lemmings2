/**
 * Browser sound for the game: the original drivers run in the emulator on the game thread
 * (audioEngine.js), the OPL2 synthesis and the Sound Blaster voice run in an AudioWorklet
 * (audioWorklet.js -> audioRenderer.js), tick by tick as the game's timer ISR calls AH=3.
 * Nothing is pre-rendered, so starting a tune costs one driver call (microseconds), not a render.
 *
 * Sound cards, as the original's INSTALL.EXE offers them and L2.INI stores them (SoundName /
 * FXName; the card's IRQ / DMA / address go to SoundWord1/2):
 *   'none'   No Sound      - no driver (Music / SoundFX have no effect)
 *   'adlib'  Adlib         - SoundName = music\adlib.bin: music and synthesized effects on the
 *                            OPL2 (effects: ADLIB.BIN AH=0Eh, its SFX channel on OPL2 channel 8)
 *   'sblast' Sound Blaster - music\adlib.bin for music (the card's OPL2) + FXName =
 *                            music\sblast.bin: digitized effects from music\sblast.voc
 * plus L2.INI's Music (IniMusic: PlayTune only when 1) and SoundFX (IniSoundFX: PlayFX only when
 * non-zero) switches. ('PC Internal Speaker' / 'Roland' / 'Tandy' are not offered here.)
 * The play session does not run LoadIniFile / LoadSoundDrivers, so `soundPoke` sets what they
 * would leave behind: IniMusic, IniSoundFX and, for 'sblast', a non-zero FX driver handle
 * [5D2Ch] (PlayFX's / EnableSoundDrivers' "FX driver loaded" test) plus the SBLAST.VOC sample
 * bank and staging buffer (l2/sound.js loadSampleBank - PlayFX's digitized trigger resolves the
 * sample in it; without `voc` every digitized trigger fails its GetMemPointer and stays silent).
 * The title-screen game (frontend/browser.js) runs the real LoadSoundDrivers instead, with
 * L2.INI's FXName = music\sblast.bin and EMS for the bank.
 *
 * Fallback without AudioWorklet: a ScriptProcessorNode running the same renderer on the main
 * thread (its cost is ~1 ms per 4096 samples).
 */
import { GameAudio } from './audioEngine.js'
import { AudioRenderer } from './audioRenderer.js'
import { OPL2_RATE } from './audioOpl2.js'
import { SND, loadSampleBank } from '../l2/sound.js'
// bundled with its imports (a plain new URL() inlines the worklet without audioRenderer.js in a build)
import workletUrl from './audioWorklet.js?worker&url'

export const SOUND_CARDS = Object.freeze({ none: 'No Sound', adlib: 'Adlib', sblast: 'Sound Blaster' })

/** files each card needs (lower-case game paths) */
export function soundFiles(card) {
  if (card === 'adlib') return ['music/adlib.bin', 'music/introad.bin']
  if (card === 'sblast') return ['music/adlib.bin', 'music/introad.bin', 'music/sblast.voc']
  return []
}

/** the L2.INI / LoadSoundDrivers state for a card: `(m) => void` on the play session's machine */
export function soundPoke(card, { music = true, fx = true, voc } = {}) {
  return (m) => {
    const on = card !== 'none'
    m.ws16(m.L(SND.IniMusic), on && music ? 1 : 0)
    m.ws16(m.L(SND.IniSoundFX), on && fx ? 1 : 0)
    m.ws16(m.L(SND.FxHandle), card === 'sblast' ? 1 : 0)
    if (card === 'sblast' && voc) loadSampleBank(m, voc)
  }
}

let sharedCtx = null
/** one AudioContext for the page, at the OPL2's own rate when the browser allows it */
export function getAudioContext() {
  if (sharedCtx) return sharedCtx
  try { sharedCtx = new AudioContext({ sampleRate: OPL2_RATE, latencyHint: 'interactive' }) } catch { sharedCtx = new AudioContext({ latencyHint: 'interactive' }) }
  return sharedCtx
}

/**
 * @param {object} o
 * @param {AudioContext} o.audioCtx
 * @param {string} o.card  'adlib' | 'sblast'
 * @param {(path: string) => Uint8Array|undefined} o.file  lower-case game path -> bytes
 * @param {number} [o.volume]
 */
export async function createGameSound({ audioCtx, card, file, volume = 0.8 }) {
  const out = audioCtx.createGain()
  out.gain.value = volume
  out.connect(audioCtx.destination)
  let node
  let post
  let local = null
  const errors = []
  if (audioCtx.audioWorklet) {
    await audioCtx.audioWorklet.addModule(workletUrl)
    node = new AudioWorkletNode(audioCtx, 'l2-audio', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] })
    node.port.onmessage = (e) => { if (e.data?.error) errors.push(e.data.error) }
    post = (msg) => node.port.postMessage(msg)
  } else {
    local = new AudioRenderer({ sampleRate: audioCtx.sampleRate, realtime: true, startTicks: 20 })
    node = audioCtx.createScriptProcessor(4096, 0, 1)
    node.onaudioprocess = (e) => local.render(e.outputBuffer.getChannelData(0))
    post = (msg) => {
      if (msg.ticks) for (const t of msg.ticks) local.push(t)
      else if (msg.samples) local.setSamples(msg.samples)
      else if (msg.reset) local.reset()
    }
  }
  node.connect(out)
  let batch = []
  const engine = new GameAudio({
    adlib: file('music/adlib.bin'),
    intro: file('music/introad.bin'),
    voc: card === 'sblast' ? file('music/sblast.voc') : undefined,
    sink: (t) => batch.push(t),
  })
  if (engine.bank) post({ samples: engine.samplePcm.map((p) => p.slice()) })
  const flush = () => { if (batch.length) { post({ ticks: batch }); batch = [] } }
  flush() // AH=0's chip init
  return {
    engine,
    node,
    /** the audio thread's counters (ticks applied, underruns, skipped, queued), when it runs in a worklet */
    stats: () => new Promise((res) => {
      if (local) { res({ ...local.stats, queued: local.queued }); return }
      const h = (e) => { if (e.data?.stats) { node.port.removeEventListener('message', h); res(e.data.stats) } }
      node.port.addEventListener('message', h)
      post({ stats: true })
    }),
    get errors() { return [...engine.errors, ...errors] },
    /** handles and empties the driver log (call after every runFrame) */
    consume(log) {
      engine.consume(log)
      flush()
    },
    /** output volume, 0..1 (the page's volume slider / mute) */
    setVolume(v) { out.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), audioCtx.currentTime, 0.015) },
    /** silence now (level over / new level): drops queued ticks and resets the chip */
    stop() { batch = []; post({ reset: true }) },
    close() { try { node.disconnect(); out.disconnect() } catch { /* already gone */ } },
  }
}
