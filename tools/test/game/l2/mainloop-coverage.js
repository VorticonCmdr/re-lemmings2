/**
 * Instruction coverage of the transcribed L2.RKO routines, from the emulator's decode cache of
 * every original-loop machine created in this process (an instruction is in the cache once it
 * has executed). Instruction offsets per routine come from asm/L2.asm (`;@xxxx` markers).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GAME_ROOT } from '../../testutil.js'

/** routine name -> [first, end) code offsets (asm/L2.asm labels) */
export const ROUTINES = {
  MainLoop: [0x3ea, 0x43c], GameTickDispatch: [0x463, 0x5a0], MLOut: [0x5a0, 0x5d9], RestartGame: [0x5d9, 0x642],
  VBCallbackSwapScroll: [0x642, 0x650], VBCallbackInputFX: [0x650, 0x694], LevelTimerTick: [0x694, 0x6da],
  KeyboardISR: [0x2351, 0x23a6], TimerISR: [0x26b0, 0x2765], GetInputButtons: [0x28d6, 0x2940], GetCoords: [0x2940, 0x29ff],
  Hotkeys: [0x2e00, 0x2eb9], UpdatePanelAndIconClicks: [0x2eb9, 0x2f65], SelectPanelIcon: [0x2f65, 0x2fba], ShowIconName: [0x2fba, 0x300f],
  CheckIcons: [0x334f, 0x3399], ProcessFillParticles: [0x33a9, 0x33f8], StepFillParticle: [0x33fc, 0x345e], FillParticleHandlers: [0x35e4, 0x3613],
  GetFillNeighbourMask: [0x3613, 0x3687], SwapBuffers: [0x375c, 0x37df], DrawStrips: [0x37df, 0x3834], MoveScreen: [0x38b6, 0x38f5],
  ScrollUpStep: [0x38f5, 0x39c2], ScrollDownStep: [0x39c2, 0x3a72], ScrollLeftStep: [0x3a72, 0x3ade], ScrollRightStep: [0x3ade, 0x3b4b],
  CheckBackCollision: [0x3b4c, 0x3b97], CheckBackCollisionHandlers: [0x3bb5, 0x3c77], DrawChainSegments: [0x3e0d, 0x3e4e],
  ScanBlockRecordsAndQueueFX: [0x3e4e, 0x3e89], ObjectTickHandlers: [0x3ea7, 0x3fda], TickAnimate: [0x3fe6, 0x4015], TickFillEmitter: [0x4015, 0x4128],
  AnimateObject: [0x4128, 0x4166], AnimateObjectReverse: [0x4166, 0x41a4], SoundDriverTick: [0x47bc, 0x47d4], PlayTune: [0x47d4, 0x47e3],
  PlayFX: [0x47e3, 0x486b], EnableSoundDrivers: [0x48eb, 0x4901], StopMusic: [0x4901, 0x4909],
}

const machines = []
export function trackCoverage(cpu, l2seg) { machines.push({ cpu, l2seg }) }

let insnOffsets = null
function offsets() {
  if (insnOffsets) return insnOffsets
  const asm = readFileSync(join(GAME_ROOT, '..', 'asm', 'L2.asm'), 'utf8')
  insnOffsets = []
  for (const line of asm.split('\n')) {
    const m = /^\s+(?!db |dw |dd )\S.*;@([0-9a-f]+)\s*$/.exec(line)
    if (m) insnOffsets.push(parseInt(m[1], 16))
  }
  return insnOffsets
}

export function coverageReport() {
  const hit = new Set()
  for (const { cpu, l2seg } of machines) for (const k of cpu.cache.keys()) if (Math.floor(k / 0x10000) === l2seg) hit.add(k & 0xffff)
  const rows = []
  for (const [name, [a, b]] of Object.entries(ROUTINES)) {
    const all = offsets().filter((o) => o >= a && o < b)
    const missed = all.filter((o) => !hit.has(o))
    rows.push(`${name.padEnd(28)} ${String(all.length - missed.length).padStart(4)}/${String(all.length).padEnd(4)} ${missed.length ? 'missed: ' + missed.map((o) => o.toString(16)).join(' ') : ''}`)
  }
  return rows.join('\n')
}
