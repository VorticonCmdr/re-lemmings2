// The inspector's offline renders (platform/audioOffline.js) against the game port's own sound
// path: the same driver calls fed through GameAudio (audioEngine.js) and the renderer must give
// the same samples. Plus the tune names against PROCESS's hatch-tune table.
import { describe, it, expect } from 'vitest'
import { readAsset } from '../../testutil.js'
import { parseRko } from '../../../src/lib/rko.js'
import { renderDriverTune, renderDriverSfx, renderSbSample, TUNE_NAMES, TUNE_COUNT } from '../../../src/game/platform/audioOffline.js'
import { GameAudio, readSampleBank, sbRate } from '../../../src/game/platform/audioEngine.js'
import { AudioRenderer, TIMER_HZ } from '../../../src/game/platform/audioRenderer.js'
import { OPL2_RATE } from '../../../src/game/platform/audioOpl2.js'

const ADLIB_BIN = readAsset('MUSIC/ADLIB.BIN')
const INTROAD_BIN = readAsset('MUSIC/INTROAD.BIN')
const VOC = readAsset('MUSIC/SBLAST.VOC')

/** the port's path: driver log -> GameAudio -> AudioRenderer */
function viaGameAudio(log, ticks) {
  const out = []
  const g = new GameAudio({ adlib: ADLIB_BIN, sink: (t) => out.push(t) })
  g.consume(log)
  for (let i = 1; i < ticks; i++) g.consume([{ drv: 'music', ah: 3 }])
  expect(g.errors).toEqual([])
  const r = new AudioRenderer()
  for (const t of out) r.push(t)
  return r.render(new Float32Array(Math.ceil(ticks * (OPL2_RATE / TIMER_HZ))))
}

/** index of the first differing sample, -1 if identical (expect().toEqual is slow on long arrays) */
function firstDiff(a, b) {
  if (a.length !== b.length) return -2
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i
  return -1
}

const rms = (s) => Math.sqrt(s.reduce((a, v) => a + v * v, 0) / s.length)

describe('audioOffline', () => {
  it('a tune renders sample for sample as the game port plays it', { timeout: 60000 }, () => {
    const r = renderDriverTune(ADLIB_BIN, 0x0d, { seconds: 3 })
    expect(firstDiff(r.samples, viaGameAudio([{ drv: 'music', ah: 2, al: 0x0d }, { drv: 'music', ah: 3 }], r.ticks))).toBe(-1)
    expect(rms(r.samples)).toBeGreaterThan(0.02)
  })

  it('an effect renders as the game port plays it, and ends when the driver says so', { timeout: 60000 }, () => {
    const r = renderDriverSfx(ADLIB_BIN, 0x0b)
    expect(r.active).toBeLessThan(r.ticks)
    expect(firstDiff(r.samples, viaGameAudio([{ drv: 'music', ah: 0x0e, al: 0x0b }, { drv: 'music', ah: 3 }], r.ticks))).toBe(-1)
    expect(rms(r.samples)).toBeGreaterThan(0.01)
  })

  it('every tune and effect id the drivers accept makes sound; INTROAD.BIN has one tune and 25 effects', { timeout: 120000 }, () => {
    for (let n = 0; n < TUNE_COUNT; n++) expect(renderDriverTune(ADLIB_BIN, n, { seconds: 1 }).writes, `tune ${n}`).toBeGreaterThan(20)
    expect(renderDriverTune(INTROAD_BIN, 0, { seconds: 1 }).writes).toBeGreaterThan(20)
    for (let n = 0; n < 0x19; n++) expect(renderDriverSfx(INTROAD_BIN, n, { tail: 0 }).active, `intro effect ${n}`).toBeGreaterThan(0)
    expect(renderDriverSfx(INTROAD_BIN, 0x19, { tail: 0 }).active).toBe(0) // AL >= 19h ignored
  })

  it('without a length a tune plays once, to where its pattern lists jump back; a fanfare to its end', { timeout: 60000 }, () => {
    const ending = renderDriverTune(ADLIB_BIN, 0x0c)
    expect(ending.loops).toBe(true)
    expect(ending.ticks / 70.086).toBeCloseTo(76.5, 0)
    // the next pass starts where this one ends: the same notes as the tune's start
    const start = renderDriverTune(ADLIB_BIN, 0x0c, { seconds: 1 }).ticks
    expect(ending.ticks).toBeGreaterThan(start)
    const fanfare = renderDriverTune(ADLIB_BIN, 0x0e)
    expect(fanfare.loops).toBe(false)
    expect(fanfare.ticks / 70.086).toBeGreaterThan(2)
    expect(fanfare.ticks / 70.086).toBeLessThan(5)
  })

  it('tune names follow PROCESS StyleHatchTuneTable (0x171)', () => {
    const code = parseRko(readAsset('PROCESS.RKO')).code
    const styles = ['Classic', 'Beach', 'Cavelems', 'Circus', 'Egyptian', 'Highland', 'Medieval', 'Outdoor', 'Polar', 'Shadow', 'Space', 'Sports']
    styles.forEach((s, i) => expect(TUNE_NAMES[code[0x171 + 2 * i] | (code[0x172 + 2 * i] << 8)]).toBe(`${s} tribe`))
  })

  it('a Sound Blaster sample is the first VOC block at its own rate', () => {
    const bank = readSampleBank(VOC)
    const s = renderSbSample(bank[0x0b])
    expect(s.samples.length).toBe(bank[0x0b].pcm.length)
    expect(s.sampleRate).toBe(Math.round(sbRate(bank[0x0b].timeConstant)))
  })
})
