/**
 * The game thread's half of the game sound (DOM-free): turns the driver calls the transcribed
 * L2.RKO code logs in `ctx.driverLog` (l2/sound.js) into timer ticks for the renderer
 * (audioRenderer.js) by running the original drivers.
 *
 *   drv 'music' -> MUSIC/ADLIB.BIN in the emulator (audioDriver.js): AH=2 load tune, 3 tick,
 *                  4 stop all, 6 enable, 0Eh trigger SFX, ... exactly as the game calls it;
 *   drv 'intro' -> MUSIC/INTROAD.BIN the same way (the intro sequences' driver, LoadIntroDriver);
 *   drv 'fx'    -> MUSIC/SBLAST.BIN's AH=0Eh (digitized effects). The game passes CX:BX = the
 *                  sample's VOC file in the SBLAST.VOC bank and DX; l2/sound.js logs the sample
 *                  index (`sample`) and `dx`. What SBLAST.BIN does with them (traced from its code,
 *                  0x0136-0x01BF and the DMA-end IRQ 0x02AC-0x03EF): stop the sample playing (DSP
 *                  D0h), take the VOC's FIRST block only (block = file + header size [+14h]; PCM
 *                  length = low word of the block length - 2), DSP time constant = DL, or the
 *                  block's own when DL = 0, play it DH times (the IRQ replays the block while the
 *                  count [5F6h] has not reached 0; the game always passes DH = 1). Sample rate =
 *                  1000000 / (256 - time constant).
 *
 * Every AH=3 (music or intro) closes a tick: the OPL2 writes and SB triggers since the previous
 * AH=3, plus the tick's own writes, go to `sink(tick)`.
 */
import { EmulatedAdlibDriver } from './audioDriver.js'

/** the digitized bank as L2.RKO loads it: offset table = SBLAST.VOC's first 200h bytes, bank = the rest */
export function readSampleBank(voc) {
  const dv = new DataView(voc.buffer, voc.byteOffset, voc.byteLength)
  const bank = voc.subarray(0x200)
  const samples = []
  for (let i = 0; i < 0x80; i++) {
    const off = dv.getUint32(i * 4, true)
    if (i && !off) break
    samples.push(sbBlock(bank, off))
  }
  return samples
}

/** what SBLAST.BIN plays for a VOC file at `off` in the bank: its first block */
export function sbBlock(bank, off) {
  const si = off + (bank[off + 0x14] | (bank[off + 0x15] << 8))
  const len = ((bank[si + 1] | (bank[si + 2] << 8)) - 2) & 0xffff
  return { offset: off, timeConstant: bank[si + 4], codec: bank[si + 5], pcm: bank.subarray(si + 6, si + 6 + len) }
}

export const sbRate = (tc) => 1000000 / (256 - tc)

export class GameAudio {
  /**
   * @param {object} o
   * @param {Uint8Array} [o.adlib]  MUSIC/ADLIB.BIN (music driver; absent = no music driver)
   * @param {Uint8Array} [o.intro]  MUSIC/INTROAD.BIN
   * @param {Uint8Array} [o.voc]  MUSIC/SBLAST.VOC (digitized effects; absent = 'fx' entries ignored)
   * @param {(tick: {w: number[], sb?: object[]}) => void} o.sink
   */
  constructor({ adlib, intro, voc, sink }) {
    this.sink = sink
    this.adlibBytes = adlib
    this.introBytes = intro
    this.music = adlib ? new EmulatedAdlibDriver(adlib) : null
    this.intro = null
    this.bank = voc ? readSampleBank(voc) : null
    this.w = []
    this.sb = []
    this.errors = []
    this.ticks = 0
    /** every handled call, for tests: {drv, ah, al?, sample?, writes} */
    this.trace = null
    // LoadSoundDrivers: AH=0 (detect + chip init) on the music driver
    if (this.music) this.#call(this.music, 'music', 0)
  }

  /** PCM per sample index, for the renderer */
  get samplePcm() { return this.bank ? this.bank.map((b) => b.pcm) : [] }

  #call(drv, name, ax, regs) {
    const r = drv.call(ax, regs)
    for (let i = 0; i < r.writes.length; i++) this.w.push(r.writes[i])
    this.trace?.push({ drv: name, ah: ax >> 8, al: ax & 0xff, writes: r.writes.slice() })
    return r
  }

  #flush() {
    const t = { w: this.w }
    if (this.sb.length) t.sb = this.sb
    this.w = []
    this.sb = []
    this.ticks++
    this.sink(t)
  }

  /** handles every entry of the driver log and empties it */
  consume(log) {
    for (const e of log) {
      try {
        if (e.drv === 'music') {
          if (this.music) this.#call(this.music, 'music', (e.ah << 8) | (e.al ?? 0))
          if (e.ah === 3) this.#flush()
        } else if (e.drv === 'intro') {
          if (!this.intro && this.introBytes) {
            this.intro = new EmulatedAdlibDriver(this.introBytes)
            if (e.ah !== 0) this.#call(this.intro, 'intro', 0)
          }
          if (this.intro) this.#call(this.intro, 'intro', (e.ah << 8) | (e.al ?? 0))
          if (e.ah === 3) this.#flush()
        } else if (e.drv === 'fx') {
          if (!this.bank) continue
          if (e.ah === 0x0e) {
            const b = this.bank[e.sample]
            const dx = e.dx ?? 0x100
            const tc = (dx & 0xff) || b?.timeConstant
            this.trace?.push({ drv: 'fx', ah: 0x0e, sample: e.sample, dx })
            if (b && b.codec === 0) this.sb.push({ s: e.sample, rate: sbRate(tc), repeat: Math.max(1, dx >> 8) })
          } else if (e.ah === 4 || e.ah === 15 || e.ah === 1) this.sb.push({ stop: true })
        }
      } catch (err) {
        this.errors.push(`${e.drv} AH=${e.ah.toString(16)}: ${err.message}`)
      }
    }
    log.length = 0
  }
}
