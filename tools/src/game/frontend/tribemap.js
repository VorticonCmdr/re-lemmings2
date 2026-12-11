/**
 * The game's own tribe map (MAP.GAL over FRONTEND/SCREENS/MAP.DAT) for a given progress record,
 * rendered headless by the real frontend code - DOM-free, for the start card's picture:
 *
 *   renderTribeMap({ readModule, readFile, progress }) -> {width: 320, height: 200, data}
 *
 * ColdStart runs with a `gal` that answers the first main menu with MAP (after copying `progress`
 * into the game's progress memory, as the Load screen would) and runs MAP.GAL itself through the
 * JS GAL runtime (galbridge.js), so the talisman pieces sit where the game puts them: each piece
 * flies from its tribe's land towards the Ark and stops at 5 x (levels left) of its 65 steps
 * (MAP.GAL 0x40E.., TribeMapScreen's levels-left words). The pointer rests on the Ark.
 *
 * `tribeAt(x, y)` is MAP.GAL's own hit test (0x162..0x312): the Ark box 137..175 x 88..110 (12),
 * else the angle around (156, 100) picks one of 12 sectors (slope thresholds per quadrant).
 */
import { createFrontend } from './index.js'
import { memoryStorage } from './storage.js'
import { runtimeGal } from './galbridge.js'
import { FE, GAL_SCRIPT, MENU } from './layout.js'

/** the Ark: the centre of MAP.GAL's hit test, and where the pointer rests */
export const ARK = Object.freeze({ x: 156, y: 100, box: [137, 88, 175, 110] })

/** the playable area MAP.GAL confines the pointer to (SetMouseBox) */
export const MAP_MOUSE_BOX = Object.freeze([65, 30, 290, 176])

/**
 * MAP.GAL's hit test: screen pixel -> tribe index 0..11, 12 = the Ark (trophy screen).
 * Integer arithmetic as the script does it (Mul / Div truncating towards zero).
 */
export function tribeAt(x, y) {
  const [x0, y0, x1, y1] = ARK.box
  if (x >= x0 && x <= x1 && y >= y0 && y <= y1) return 12
  let dx = x - ARK.x
  let dy = y - ARK.y
  const ratio = () => Math.trunc((dy * 100) / dx)
  if (dx >= 0 && dy >= 0) {
    if (dx === 0) return 4
    const r = ratio()
    return r < 47 ? 0 : r < 130 ? 6 : 4
  }
  if (dx >= 0) { // dy < 0
    dy = -dy
    if (dx === 0) return 8
    const r = ratio()
    return r < 57 ? 3 : r < 130 ? 5 : 8
  }
  if (dy < 0) {
    dx = -dx; dy = -dy
    const r = ratio()
    return r < 57 ? 9 : r < 170 ? 2 : 10
  }
  dx = -dx
  const r = ratio()
  return r < 47 ? 11 : r < 130 ? 1 : 7
}

/** a label anchor per tribe: the mean of its sector's pixels inside the pointer box (for markers) */
export function tribeCentroids() {
  const sum = Array.from({ length: 13 }, () => [0, 0, 0])
  const [x0, y0, x1, y1] = MAP_MOUSE_BOX
  for (let y = y0; y <= y1; y += 2) for (let x = x0; x <= x1; x += 2) { const t = tribeAt(x, y); sum[t][0] += x; sum[t][1] += y; sum[t][2]++ }
  return sum.map(([sx, sy, n]) => ({ x: Math.round(sx / n), y: Math.round(sy / n) }))
}

/**
 * @param {object} o
 * @param {(name: string) => Uint8Array} o.readModule
 * @param {(dosPath: string) => Uint8Array|null} o.readFile
 * @param {Uint8Array} [o.progress]  a SAVE.DAT slot's 0x1E2 bytes (default: nothing played)
 * @param {number} [o.frames]  frames of MAP.GAL to run (the pieces have settled by ~550)
 * @returns {{width: number, height: number, data: Uint8ClampedArray}}
 */
export function renderTribeMap({ readModule, readFile, progress, frames = 600 }) {
  const real = runtimeGal()
  const gal = (fe) => {
    const run = real(fe)
    return function* (regs) {
      if (regs.ax === GAL_SCRIPT.menu) {
        if (progress) for (let i = 0; i < 0x1e2 && i < progress.length; i++) fe.m.w8(fe.m.S, fe.m.L(FE.Progress) + i, progress[i])
        fe.m.w16(regs.es, regs.di, MENU.Map)
        return { cf: 0 }
      }
      if (regs.ax === GAL_SCRIPT.map) return yield* run(regs)
      throw new Error(`renderTribeMap: unexpected script ${regs.ax}`)
    }
  }
  const f = createFrontend({ readModule, readFile, storage: memoryStorage(), gal })
  const input = { mouse: { x: ARK.x, y: ARK.y, buttons: 0 }, keys: [] }
  let n = 0
  for (let i = 0; i < frames + 50; i++) {
    const r = f.step(input)
    if (r.done) break
    if (r.mode === 'gal' && r.script === GAL_SCRIPT.map) n++
    if (n >= frames) break
  }
  return f.image()
}
