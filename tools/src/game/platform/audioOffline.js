/**
 * Offline rendering of the game sound through the same path the port plays it (DOM-free): the
 * original AdLib driver code runs in the x86 interpreter (audioDriver.js), its OPL2 writes go
 * tick by tick to the new OPL2 core (audioRenderer.js / audioOpl2.js). Used by the inspector's
 * Music tab, and usable under Node for WAV dumps.
 *
 * The calls are the ones L2.RKO makes: AH=0 (detect + chip init, LoadSoundDrivers), then AH=2
 * AL = tune (PlayTune) or AH=0Eh AL = effect id (PlayFX / IntroPlayFX), then AH=3 once per timer
 * tick at 70.086 Hz (SoundDriverTick). Sound Blaster samples: what SBLAST.BIN plays for a sample
 * index (audioEngine.js `readSampleBank`: the VOC file's first block only, at its own rate).
 */
import { EmulatedAdlibDriver } from './audioDriver.js'
import { AudioRenderer, TIMER_HZ } from './audioRenderer.js'
import { OPL2_RATE } from './audioOpl2.js'
import { sbRate } from './audioEngine.js'

const TRIBES = ['Beach', 'Cavelems', 'Circus', 'Classic', 'Egyptian', 'Highland', 'Medieval', 'Outdoor', 'Polar', 'Shadow', 'Space', 'Sports']

/**
 * What each ADLIB.BIN tune number is used for (PlayTune callers): 0-11 the tribe tunes
 * (PROCESS's StyleHatchTuneTable, 0x171: style 0 Classic -> 3, Beach -> 0, Cavelems -> 1,
 * Circus -> 2, the rest in style order), 0Ch the ending, 0Dh the title, 0Eh-11h the fanfares
 * (FanFare 0xC76: index 0/1/2/3 -> tune 0Eh/11h/10h/0Fh).
 */
export const TUNE_NAMES = [
  ...TRIBES.map((t) => `${t} tribe`),
  'Ending', 'Title',
  'Fanfare 0', 'Fanfare 3', 'Fanfare 2', 'Fanfare 1',
]

/** ADLIB.BIN AH=2 accepts AL < 12h, AH=0Eh AL < 3Dh */
export const TUNE_COUNT = 0x12
export const SFX_COUNT = 0x3d

function newDriver(bin) {
  const d = new EmulatedAdlibDriver(bin)
  const init = d.call(0x0000)
  if ((init.ax & 0xff) !== 0xff) throw new Error('driver AH=0: no chip detected')
  return { d, w: init.writes.slice() }
}

function renderTicks(ticks, sampleRate) {
  const r = new AudioRenderer({ sampleRate })
  for (const t of ticks) r.push(t)
  const n = Math.ceil(ticks.length * (sampleRate / TIMER_HZ))
  return r.render(new Float32Array(n))
}

/**
 * Runs AH=3 ticks after `first` (the writes of the calls before the first tick: AH=0 and the
 * load / trigger call). As in the game (audioEngine.js), a tick is closed by its AH=3 and carries
 * the writes made since the previous one, its own included. `more()` decides whether to go on.
 */
function runTicks(d, first, more) {
  const ticks = []
  let pending = first
  let writes = 0
  while (more(ticks.length)) {
    const t = { w: pending.concat(d.call(0x0300).writes) }
    writes += t.w.length / 2
    ticks.push(t)
    pending = []
  }
  return { ticks, writes }
}

/**
 * Plays tune `tune` on an AdLib driver (ADLIB.BIN, or INTROAD.BIN with tune 0) for `seconds`.
 * Returns { samples: Float32Array, sampleRate, ticks, writes, tempo }.
 */
export function renderDriverTune(bin, tune, { seconds = 30, sampleRate = OPL2_RATE } = {}) {
  const { d, w } = newDriver(bin)
  const load = d.call(0x0200 | (tune & 0xff))
  const count = Math.round(seconds * TIMER_HZ)
  const { ticks, writes } = runTicks(d, w.concat(load.writes), (n) => n < count)
  return { samples: renderTicks(ticks, sampleRate), sampleRate, ticks: count, writes, tempo: d.peek(0x3a) }
}

/**
 * Plays effect `id` (the driver's SFX table, AH=0Eh) until the driver's SFX channel goes quiet
 * (its active flag, driver byte 38h, clears), then `tail` seconds more for the release (the
 * timer keeps calling AH=3, as in the game).
 * Returns { samples, sampleRate, ticks, writes, active: ticks the effect ran }.
 */
export function renderDriverSfx(bin, id, { maxSeconds = 8, tail = 0.4, sampleRate = OPL2_RATE } = {}) {
  const { d, w } = newDriver(bin)
  const trig = d.call(0x0e00 | (id & 0xff))
  const max = Math.round(maxSeconds * TIMER_HZ)
  const tailTicks = Math.round(tail * TIMER_HZ)
  let active = 0
  let left = tailTicks
  const { ticks, writes } = runTicks(d, w.concat(trig.writes), (n) => {
    if (n >= max) return false
    if (d.peek(0x38) !== 0) { active++; return true }
    return left-- > 0
  })
  return { samples: renderTicks(ticks, sampleRate), sampleRate, ticks: ticks.length, writes, active }
}

/**
 * A digitized effect as SBLAST.BIN plays it: `block` from readSampleBank (the VOC file's first
 * block), at the given DSP time constant (0 = the block's own, as the game passes for every
 * sample but the panel clicks). Returns { samples, sampleRate } at the sample's own rate.
 */
export function renderSbSample(block, timeConstant = 0) {
  const tc = timeConstant || block.timeConstant
  const pcm = block.pcm
  const samples = new Float32Array(pcm.length)
  for (let i = 0; i < pcm.length; i++) samples[i] = (pcm[i] - 128) / 128
  return { samples, sampleRate: Math.round(sbRate(tc)), timeConstant: tc }
}
