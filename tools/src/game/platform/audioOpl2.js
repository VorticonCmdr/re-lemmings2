/**
 * A YM3812 (OPL2) core at the chip's own sample rate (3.579545 MHz / 72 = 49716 Hz), for the
 * game's AdLib output. DOM-free; runs in the AudioWorklet (platform/audioWorklet.js) and under
 * Node (tests, WAV rendering).
 *
 * The structure follows Nuked-OPL3 (Nuke.YKT's cycle-accurate YMF262 model) reduced to OPL2
 * mode: 9 two-operator channels, log-sin / exp ROMs (the same 256-entry tables
 * lemmings-1-docs/SOUND_FORMAT_ADLIB.md §11.1 lists), the envelope generator with its global
 * timer (KSR-scaled 6-bit rates, exponential attack, linear decay/release in 0.1875 dB steps),
 * KSL, tremolo (1 / 4.8 dB, reg BDh bit 7) and vibrato (7 / 14 cents, bit 6), feedback, AM/FM
 * connection, 4 waveforms gated by the OPL2 waveform-select enable (reg 01h bit 5), and the
 * note-select bit (reg 08h bit 6) for the key-scale number. Not modelled: rhythm mode (reg BDh
 * bit 5 - the game's drivers write BDh = 40h, rhythm off), the CSM mode and the two timers'
 * status (only the drivers' AH=0 detection reads them; platform/audioDriver.js answers that).
 *
 * Usage: `write(reg, val)`, then `generate()` per chip sample (returns the signed mix, about
 * +-4084 per channel) or `render(out, n, gain)` into a Float32Array.
 */

export const OPL2_RATE = 3579545 / 72

const LOGSIN = Uint16Array.from([
  2137, 1731, 1543, 1419, 1326, 1252, 1190, 1137, 1091, 1050, 1013, 979, 949, 920, 894, 869,
  846, 825, 804, 785, 767, 749, 732, 717, 701, 687, 672, 659, 646, 633, 621, 609,
  598, 587, 576, 566, 556, 546, 536, 527, 518, 509, 501, 492, 484, 476, 468, 461,
  453, 446, 439, 432, 425, 418, 411, 405, 399, 392, 386, 380, 375, 369, 363, 358,
  352, 347, 341, 336, 331, 326, 321, 316, 311, 307, 302, 297, 293, 289, 284, 280,
  276, 271, 267, 263, 259, 255, 251, 248, 244, 240, 236, 233, 229, 226, 222, 219,
  215, 212, 209, 205, 202, 199, 196, 193, 190, 187, 184, 181, 178, 175, 172, 169,
  167, 164, 161, 159, 156, 153, 151, 148, 146, 143, 141, 138, 136, 134, 131, 129,
  127, 125, 122, 120, 118, 116, 114, 112, 110, 108, 106, 104, 102, 100, 98, 96,
  94, 92, 91, 89, 87, 85, 83, 82, 80, 78, 77, 75, 74, 72, 70, 69,
  67, 66, 64, 63, 62, 60, 59, 57, 56, 55, 53, 52, 51, 49, 48, 47,
  46, 45, 43, 42, 41, 40, 39, 38, 37, 36, 35, 34, 33, 32, 31, 30,
  29, 28, 27, 26, 25, 24, 23, 23, 22, 21, 20, 20, 19, 18, 17, 17,
  16, 15, 15, 14, 13, 13, 12, 12, 11, 10, 10, 9, 9, 8, 8, 7,
  7, 7, 6, 6, 5, 5, 5, 4, 4, 4, 3, 3, 3, 2, 2, 2,
  2, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0,
])

/** the exp ROM already shifted left by one (4084 .. 2048) */
const EXP = Uint16Array.from([
  4084, 4074, 4062, 4052, 4040, 4030, 4020, 4008, 3998, 3986, 3976, 3966, 3954, 3944, 3932, 3922,
  3912, 3902, 3890, 3880, 3870, 3860, 3848, 3838, 3828, 3818, 3808, 3796, 3786, 3776, 3766, 3756,
  3746, 3736, 3726, 3716, 3706, 3696, 3686, 3676, 3666, 3656, 3646, 3636, 3626, 3616, 3606, 3596,
  3588, 3578, 3568, 3558, 3548, 3538, 3530, 3520, 3510, 3500, 3492, 3482, 3472, 3464, 3454, 3444,
  3434, 3426, 3416, 3408, 3398, 3388, 3380, 3370, 3362, 3352, 3344, 3334, 3326, 3316, 3308, 3298,
  3290, 3280, 3272, 3262, 3254, 3246, 3236, 3228, 3218, 3210, 3202, 3192, 3184, 3176, 3168, 3158,
  3150, 3142, 3132, 3124, 3116, 3108, 3100, 3090, 3082, 3074, 3066, 3058, 3050, 3040, 3032, 3024,
  3016, 3008, 3000, 2992, 2984, 2976, 2968, 2960, 2952, 2944, 2936, 2928, 2920, 2912, 2904, 2896,
  2888, 2880, 2872, 2866, 2858, 2850, 2842, 2834, 2826, 2818, 2812, 2804, 2796, 2788, 2782, 2774,
  2766, 2758, 2752, 2744, 2736, 2728, 2722, 2714, 2706, 2700, 2692, 2684, 2678, 2670, 2664, 2656,
  2648, 2642, 2634, 2628, 2620, 2614, 2606, 2600, 2592, 2584, 2578, 2572, 2564, 2558, 2550, 2544,
  2536, 2530, 2522, 2516, 2510, 2502, 2496, 2488, 2482, 2476, 2468, 2462, 2456, 2448, 2442, 2436,
  2428, 2422, 2416, 2410, 2402, 2396, 2390, 2384, 2376, 2370, 2364, 2358, 2352, 2344, 2338, 2332,
  2326, 2320, 2314, 2308, 2300, 2294, 2288, 2282, 2276, 2270, 2264, 2258, 2252, 2246, 2240, 2234,
  2228, 2222, 2216, 2210, 2204, 2198, 2192, 2186, 2180, 2174, 2168, 2162, 2156, 2150, 2144, 2138,
  2132, 2128, 2122, 2116, 2110, 2104, 2098, 2092, 2088, 2082, 2076, 2070, 2064, 2060, 2054, 2048,
])

const KSL_ROM = [0, 32, 40, 45, 48, 51, 53, 55, 56, 58, 59, 60, 61, 62, 63, 64]
const KSL_SHIFT = [8, 1, 2, 0]
const MULT = [1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 20, 24, 24, 30, 30]
const EG_INCSTEP = [[0, 0, 0, 0], [1, 0, 0, 0], [1, 0, 1, 0], [1, 1, 1, 0]]
/** register operator offset (0-1Fh) -> physical slot (0-17), -1 = gap */
const OP_SLOT = [0, 1, 2, 3, 4, 5, -1, -1, 6, 7, 8, 9, 10, 11, -1, -1, 12, 13, 14, 15, 16, 17, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1]
/** physical slot -> channel */
const SLOT_CH = [0, 1, 2, 0, 1, 2, 3, 4, 5, 3, 4, 5, 6, 7, 8, 6, 7, 8]
/** channel -> physical slot of its first operator (the second is +3) */
const CH_SLOT = [0, 1, 2, 6, 7, 8, 12, 13, 14]

const EG_ATTACK = 0
const EG_DECAY = 1
const EG_SUSTAIN = 2
const EG_RELEASE = 3

function calcExp(level) {
  if (level > 0x1fff) level = 0x1fff
  return EXP[level & 0xff] >> (level >> 8)
}

/** the four OPL2 waveforms in the log domain; `phase` 10 bits, `env` the 9-bit attenuation */
function waveOut(wf, phase, env) {
  phase &= 0x3ff
  const e = env << 3
  switch (wf) {
    case 0: {
      const out = phase & 0x100 ? LOGSIN[(phase & 0xff) ^ 0xff] : LOGSIN[phase & 0xff]
      const v = calcExp(out + e)
      return phase & 0x200 ? ~v : v
    }
    case 1: {
      if (phase & 0x200) return 0 // calcExp(0x1000 + e) is 0
      return calcExp((phase & 0x100 ? LOGSIN[(phase & 0xff) ^ 0xff] : LOGSIN[phase & 0xff]) + e)
    }
    case 2:
      return calcExp((phase & 0x100 ? LOGSIN[(phase & 0xff) ^ 0xff] : LOGSIN[phase & 0xff]) + e)
    default:
      if (phase & 0x100) return 0
      return calcExp(LOGSIN[phase & 0xff] + e)
  }
}

class Slot {
  constructor(ch) {
    this.ch = ch
    this.out = 0
    this.prout = 0
    this.fbmod = 0
    this.egRout = 0x1ff
    this.egOut = 0x1ff
    this.egGen = EG_RELEASE
    this.egKsl = 0
    this.am = 0
    this.vib = 0
    this.egt = 0
    this.ksr = 0
    this.mult = 0
    this.ksl = 0
    this.tl = 0
    this.ar = 0
    this.dr = 0
    this.sl = 0
    this.rr = 0
    this.wf = 0
    this.key = 0
    this.pgReset = 0
    this.pgPhase = 0
    this.pgOut = 0
  }

  updateKsl() {
    const c = this.ch
    const k = (KSL_ROM[c.fnum >> 6] << 2) - ((8 - c.block) << 5)
    this.egKsl = k < 0 ? 0 : k
  }
}

export class Opl2 {
  constructor() {
    this.channels = Array.from({ length: 9 }, () => ({ fnum: 0, block: 0, fb: 0, con: 0, ksv: 0, s: null }))
    this.slots = Array.from({ length: 18 }, (_, i) => new Slot(this.channels[SLOT_CH[i]]))
    this.channels.forEach((c, i) => { c.s = [this.slots[CH_SLOT[i]], this.slots[CH_SLOT[i] + 3]] })
    this.wse = 0
    this.nts = 0
    this.tremoloShift = 4
    this.vibShift = 1
    this.tremolo = 0
    this.tremoloPos = 0
    this.vibPos = 0
    this.timer = 0
    this.egTimer = 0
    this.egTimerRem = 0
    this.egState = 0
    this.egAdd = 0
    /** the last value written to each register (debugging / tests) */
    this.regs = new Uint8Array(256)
  }

  write(reg, v) {
    reg &= 0xff
    v &= 0xff
    this.regs[reg] = v
    const hi = reg & 0xe0
    if (hi === 0x20 || hi === 0x40 || hi === 0x60 || hi === 0x80 || hi === 0xe0) {
      const n = OP_SLOT[reg & 0x1f]
      if (n < 0) return
      const s = this.slots[n]
      switch (hi) {
        case 0x20:
          s.am = v >> 7; s.vib = (v >> 6) & 1; s.egt = (v >> 5) & 1; s.ksr = (v >> 4) & 1; s.mult = v & 15
          return
        case 0x40:
          s.ksl = v >> 6; s.tl = v & 0x3f; s.updateKsl()
          return
        case 0x60:
          s.ar = v >> 4; s.dr = v & 15
          return
        case 0x80:
          s.sl = v >> 4; if (s.sl === 15) s.sl = 0x1f
          s.rr = v & 15
          return
        default:
          s.wf = v & 3
          return
      }
    }
    if (reg === 0x01) { this.wse = (v >> 5) & 1; return }
    if (reg === 0x08) { this.nts = (v >> 6) & 1; return }
    if (reg === 0xbd) { this.tremoloShift = v & 0x80 ? 2 : 4; this.vibShift = v & 0x40 ? 0 : 1; return }
    const ci = reg & 0x0f
    if (ci > 8) return
    const c = this.channels[ci]
    if (hi === 0xa0 && reg < 0xb0) {
      c.fnum = (c.fnum & 0x300) | v
      this.#chFreq(c)
    } else if (hi === 0xa0) { // B0-B8
      c.fnum = (c.fnum & 0xff) | ((v & 3) << 8)
      c.block = (v >> 2) & 7
      this.#chFreq(c)
      const k = (v >> 5) & 1
      c.s[0].key = k
      c.s[1].key = k
    } else if (hi === 0xc0) {
      c.fb = (v >> 1) & 7
      c.con = v & 1
    }
  }

  #chFreq(c) {
    c.ksv = (c.block << 1) | ((c.fnum >> (9 - this.nts)) & 1)
    c.s[0].updateKsl()
    c.s[1].updateKsl()
  }

  #envelope(s) {
    let out = s.egRout + (s.tl << 2) + (s.egKsl >> KSL_SHIFT[s.ksl]) + (s.am ? this.tremolo : 0)
    s.egOut = out > 0x1ff ? 0x1ff : out
    let reset = 0
    let regRate = 0
    if (s.key && s.egGen === EG_RELEASE) { reset = 1; regRate = s.ar } else {
      switch (s.egGen) {
        case EG_ATTACK: regRate = s.ar; break
        case EG_DECAY: regRate = s.dr; break
        case EG_SUSTAIN: if (!s.egt) regRate = s.rr; break
        default: regRate = s.rr
      }
    }
    s.pgReset = reset
    const ks = s.ch.ksv >> ((s.ksr ^ 1) << 1)
    const rate = ks + (regRate << 2)
    let rateHi = rate >> 2
    const rateLo = rate & 3
    if (rateHi & 0x10) rateHi = 0x0f
    const egShift = rateHi + this.egAdd
    let shift = 0
    if (regRate !== 0) {
      if (rateHi < 12) {
        if (this.egState) {
          if (egShift === 12) shift = 1
          else if (egShift === 13) shift = (rateLo >> 1) & 1
          else if (egShift === 14) shift = rateLo & 1
        }
      } else {
        shift = (rateHi & 3) + EG_INCSTEP[rateLo][this.timer & 3]
        if (shift & 4) shift = 3
        if (!shift) shift = this.egState
      }
    }
    let egRout = s.egRout
    let egInc = 0
    if (reset && rateHi === 0x0f) egRout = 0
    const egOff = (s.egRout & 0x1f8) === 0x1f8
    if (s.egGen !== EG_ATTACK && !reset && egOff) egRout = 0x1ff
    switch (s.egGen) {
      case EG_ATTACK:
        if (!s.egRout) s.egGen = EG_DECAY
        else if (s.key && shift > 0 && rateHi !== 0x0f) egInc = (~s.egRout) >> (4 - shift)
        break
      case EG_DECAY:
        if ((s.egRout >> 4) === s.sl) s.egGen = EG_SUSTAIN
        else if (!egOff && !reset && shift > 0) egInc = 1 << (shift - 1)
        break
      default:
        if (!egOff && !reset && shift > 0) egInc = 1 << (shift - 1)
    }
    s.egRout = (egRout + egInc) & 0x1ff
    if (reset) s.egGen = EG_ATTACK
    if (!s.key) s.egGen = EG_RELEASE
  }

  #phase(s) {
    let fnum = s.ch.fnum
    if (s.vib) {
      let range = (fnum >> 7) & 7
      const vp = this.vibPos
      if (!(vp & 3)) range = 0
      else if (vp & 1) range >>= 1
      range >>= this.vibShift
      if (vp & 4) range = -range
      fnum += range
    }
    const base = (fnum << s.ch.block) >> 1
    s.pgOut = (s.pgPhase >> 9) & 0x3ff
    if (s.pgReset) s.pgPhase = 0
    s.pgPhase = (s.pgPhase + ((base * MULT[s.mult]) >> 1)) & 0x7ffff
  }

  /** one chip sample: every slot in physical order, then the timers; returns the summed output */
  generate() {
    const slots = this.slots
    const wse = this.wse
    for (let i = 0; i < 18; i++) {
      const s = slots[i]
      const c = s.ch
      s.fbmod = c.fb ? (s.prout + s.out) >> (9 - c.fb) : 0
      s.prout = s.out
      this.#envelope(s)
      this.#phase(s)
      const first = c.s[0] === s
      const mod = first ? s.fbmod : c.con ? 0 : c.s[0].out
      s.out = waveOut(wse ? s.wf : 0, s.pgOut + mod, s.egOut)
    }
    let mix = 0
    for (let i = 0; i < 9; i++) {
      const c = this.channels[i]
      mix += c.con ? c.s[0].out + c.s[1].out : c.s[1].out
    }
    // global timers (after the slots, as in Nuked-OPL3)
    if ((this.timer & 0x3f) === 0x3f) this.tremoloPos = (this.tremoloPos + 1) % 210
    this.tremolo = (this.tremoloPos < 105 ? this.tremoloPos : 210 - this.tremoloPos) >> this.tremoloShift
    if ((this.timer & 0x3ff) === 0x3ff) this.vibPos = (this.vibPos + 1) & 7
    this.timer = (this.timer + 1) & 0xffff
    this.egAdd = 0
    if (this.egTimer) {
      let shift = 0
      while (shift < 13 && Math.floor(this.egTimer / 2 ** shift) % 2 === 0) shift++
      this.egAdd = shift > 12 ? 0 : shift + 1
    }
    if (this.egTimerRem || this.egState) {
      if (this.egTimer === 0xfffffffff) { this.egTimer = 0; this.egTimerRem = 1 } else { this.egTimer++; this.egTimerRem = 0 }
    }
    this.egState ^= 1
    return mix
  }

  /** `n` chip samples into `out` (from `offset`), scaled by `gain / 32768` */
  render(out, n, gain = 1, offset = 0) {
    const k = gain / 32768
    for (let i = 0; i < n; i++) out[offset + i] = this.generate() * k
    return out
  }
}
