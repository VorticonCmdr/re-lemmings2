/**
 * GAL runtime (src/game/gal/runtime.js) against the original: every script, run through the real
 * `gal` export in the emulator (GAL + BOBS256 + LOAD + VGA + L2's TimerISR/SetVBInterrupt/named
 * calls) and through the JS session with the same scripted mouse/keyboard input, compared at
 * every timer tick (memory, VRAM, VGA registers, port log) - see runtime-harness.js.
 *
 * Default: the scripts L2.RKO calls (with L2's own register values) for TICKS ticks each.
 * GAL_RT_LONG=1: all 26 scripts, LONG_TICKS ticks, three input seeds each (seed 3 with MonoFlag set).
 * Named calls: every script that calls an L2 public by name, once more with the frontend's
 * transcriptions (frontend/publics.js) and Sound Blaster effects (digitized FanFare/IntroPlayFX);
 * in every case the CX after each GalOp_CallNamed is compared too.
 * GAL_RT_PNG=<dir>: PNGs of the JS screen every 50 ticks.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createPair, runBoth, diffMem, diffHw, png } from './runtime-harness.js'
import { makeRng } from './harness.js'
import { vgaToRgba } from '../../../src/game/vga/image.js'
import { SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { GAME_ROOT } from '../../testutil.js'

const LONG = !!process.env.GAL_RT_LONG
const PNG_DIR = process.env.GAL_RT_PNG
const TICKS = 70
const LONG_TICKS = 1500
const GAL_DATA = 0x7545 // L2.RKO's GALData (shared): the context block every L2 call site passes

/** [script index, BX background, CX flags, DX GfxIff] - L2.RKO's gal() call sites */
const L2_CALLS = {
  menu: [0x0d, 7, 3, 0x0a], joystick: [0x11, 5, 3, 0x0b], intro: [2, 3, 0x83, 2], waking: [3, 2, 0x83, 3],
  dayvill: [4, 1, 0x83, 4], talisman: [5, 0, 0x83, 4], catast: [6, 0, 0x83, 4], middle: [7, 2, 0x83, 5],
  talis2: [9, 4, 0x83, 4], endscene: [8, 2, 0x83, 6], save: [0x13, 5, 3, 0x0e], load: [0x12, 5, 3, 0x0e],
  practice: [0x10, 5, 3, 0x0d], prefs: [0x0e, 5, 3, 0x0b], award: [0x0f, 8, 3, 0x0c],
  end1: [0x14, 9, 3, 0x0f], end2: [0x15, 0x0a, 3, 0x0f], end3: [0x16, 0x0b, 3, 0x0f], end4: [0x17, 0x0c, 3, 0x0f], end5: [0x18, 0x0d, 3, 0x0f],
  tough: [0x1a, 5, 3, 0x10], medals: [0x0c, 5, 3, 9], map: [0x0b, 6, 3, 8], info: [0x0a, 5, 3, 7],
}
/** parameter-block words the L2 call sites set (LevelSelectScreen @0xE02-0xE0F: tribe, level, max level) */
const CTX = {
  info: [[0, 0], [2, 0], [4, 9]],
  // LevelResultsScreen @0xCA1-0xCD2: TotalHome, last-level flag, lemmings available, LemmsToLose
  medals: [[0, 50], [2, 0], [4, 60], [6, 10]],
}
/** not called by L2: LOGO.GAL (its logo.iff is not shipped) and END0.GAL */
const OTHER = { logo: [1, 4, 0x83, 1], end0: [0x19, 9, 3, 0x0f] }

/** scripted input: mouse glides between random targets, clicks, keys; Escape late in long runs */
function makeInput(seed, ticks) {
  const r = makeRng(seed)
  let x = 320; let y = 100; let tx = 320; let ty = 100; let buttons = 0
  const plan = []
  for (let n = 0; n < ticks; n++) {
    if (r.chance(0.04)) { tx = r.int(640); ty = r.int(400) }
    x += Math.sign(tx - x) * Math.min(Math.abs(tx - x), 12); y += Math.sign(ty - y) * Math.min(Math.abs(ty - y), 8)
    buttons = r.chance(0.05) ? r.pick([1, 1, 2]) : r.chance(0.6) ? buttons : 0
    const keys = []
    if (r.chance(0.04)) { const k = r.pick([0x1c, 0x39, 0x1e, 0x30, 0x10, 0x11, 0x02, 0x0e, 0x48, 0x50, 0x4b, 0x4d, 0x1c]); keys.push(k, k | 0x80) }
    if (n === Math.floor(ticks * 0.8) && seed % 2) keys.push(0x01, 0x81)
    plan.push({ mouse: { x, y, buttons }, keys })
  }
  return (n) => plan[n]
}

// instruction coverage of GAL's runtime part (asm/GAL.asm ;@ markers, 0x39E-0x441 and 0xFF6-0x2443)
const hit = new Set()
function galInsns() {
  const asm = readFileSync(join(GAME_ROOT, '..', 'asm', 'GAL.asm'), 'utf8')
  const out = []
  for (const line of asm.split('\n')) {
    const m = /^\s+(?!db |dw |dd )\S.*;@([0-9a-f]+)\s*$/.exec(line)
    if (m) { const o = parseInt(m[1], 16); if ((o >= 0x39e && o < 0x442) || (o >= 0x1000 && o < 0x2444)) out.push(o) }
  }
  return out
}
const summary = []

function runCase(name, [ax, bx, cx, dx], seed, ticks, extra = {}) {
  const regs = { ax, bx, cx, dx, es: SHARED_SEG, di: GAL_DATA }
  const input = makeInput(seed, ticks + 1)
  // JOYSTICK.GAL's 'setjoyvalue' waits for a joystick button (or Esc, which cannot arrive during
  // the call): button A held, axes timed out
  const opts = { mono: seed === 3 ? 1 : 0, joy: name === 'joystick' ? 0xec : 0xff, ...extra }
  const pair = createPair(opts)
  pair.session()
  pair.videoMode()
  const onJsTick = PNG_DIR ? (n) => { if (n % 50 === 0) writeFileSync(join(PNG_DIR, `${name}-${seed}-${n}.png`), png(vgaToRgba(pair.js.hw))) } : undefined
  const ctx = CTX[name]
  const r = runBoth(pair, regs, { maxTicks: ticks, input, onJsTick, ctx })
  for (const k of pair.cpu.cache.keys()) if (Math.floor(k / 0x10000) === pair.galSeg) hit.add(k & 0xffff)
  let detail = ''
  if (r.firstMismatch >= 0) {
    const p2 = createPair(opts)
    p2.session()
    p2.videoMode()
    runBoth(p2, regs, { maxTicks: r.firstMismatch, input, ctx })
    detail = [...diffMem(p2), ...diffHw(p2.emu.hw, p2.js.hw)].join('\n')
  }
  expect(r.firstMismatch, `${name} seed ${seed}: first mismatch at tick ${r.firstMismatch}\n${detail}`).toBe(-1)
  // GalOpFFF_SetTextColour's leftover CX, as the JS VM tracks it (no replay)
  expect(r.jsTextColourCX.map((v) => v.toString(16)), `${name} seed ${seed}: SetTextColour CX`).toEqual(r.emuTextColourCX.map((v) => v.toString(16)))
  // the CX after every named call (CheckPublic's, or the callee's leftover)
  expect(r.jsCallNamedCX.map((v) => v.toString(16)), `${name} seed ${seed}: CallNamed CX`).toEqual(r.emuCallNamedCX.map((v) => v.toString(16)))
  expect(r.jsEnd).toBe(r.emuEnd)
  expect(r.jsCf).toBe(r.emuCf)
  // (the JS FX log also names the bank's sample index)
  expect(pair.js.driverLog.map(({ sample, ...d }) => d)).toEqual(pair.emu.driverLog)
  summary.push(`${name}/${seed}${extra.fePublics ? ' (frontend publics, SB)' : ''}: ${r.ticks} ticks, ${r.emuEnd === 'stopped' ? 'still running' : r.emuCf ? 'Escape' : 'ended'}, ${pair.emu.driverLog.length} driver calls, ${r.emuCallNamedCX.length} named calls (CX ${[...new Set(r.emuCallNamedCX.map((v) => v.toString(16)))].join(' ')})`)
  return r
}

/** the scripts that call L2 publics by name (SCRIPT_PUBLICS), with what they call */
/** [public, ticks: past the first calls with seed 1's input] */
const NAMED = {
  award: ['fanfare', 600], medals: ['fanfare', 200], info: ['createsmallmap', 300], save: ['getinput', 420], prefs: ['setsensitivity', 900],
  joystick: ['setjoyvalue', 320], intro: ['introplayfx', 460], waking: ['introplayfx', 300], dayvill: ['introplayfx', 300], talisman: ['introplayfx', 300],
  catast: ['introplayfx', 300], middle: ['introplayfx', 300], talis2: ['introplayfx', 300], endscene: ['introplayfx', 300],
}

describe('GAL runtime vs the original gal(), compared every tick', () => {
  const cases = LONG ? { ...L2_CALLS, ...OTHER } : L2_CALLS
  for (const [name, c] of Object.entries(cases)) {
    for (const seed of LONG ? [1, 2, 3] : [1]) {
      it(`${name} (seed ${seed})`, () => runCase(name, c, seed, LONG ? LONG_TICKS : TICKS), LONG ? 600_000 : 30_000)
    }
  }
  for (const [name, [pub, ticks]] of Object.entries(NAMED)) {
    it(`${name}: '${pub}' through the frontend's publics, Sound Blaster FX (seed 1)`, () => {
      const r = runCase(name, L2_CALLS[name], 1, LONG ? LONG_TICKS : ticks, { fePublics: true, sb: true })
      expect(r.emuCallNamedCX.length, `${name}: named calls made`).toBeGreaterThan(0)
    }, LONG ? 600_000 : 60_000)
  }
  afterAll(() => {
    const all = galInsns()
    const missed = all.filter((o) => !hit.has(o))
    console.log(`${summary.join('\n')}\nGAL runtime instructions executed: ${all.length - missed.length}/${all.length}; missed: ${missed.map((o) => o.toString(16)).join(' ')}`)
  })
})
