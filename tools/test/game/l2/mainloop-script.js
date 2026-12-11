/**
 * Seeded scripted input for the MainLoop differential runs: clicks on lemmings (with whatever
 * skill is selected), panel icon clicks (skills, pause, nuke, fan, fast forward), hotkeys, edge
 * scrolling, the fan wheel, right clicks, slow frames (extra timer ticks), and optional fixed
 * events (nuke double click, Esc restart). Targets are picked from the JS side's memory (both
 * sides get the same input objects).
 */
import { SCAN, INPUT_CODE } from '../../../src/game/l2/input.js'

export function rng32(seed) {
  let s = seed >>> 0 || 1
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 0x100000000 }
}

const KEYS = [SCAN.F1, SCAN.F2, SCAN.F3, SCAN.F4, SCAN.F5, SCAN.F6, SCAN.F7, SCAN.F8, SCAN.P, SCAN.ENTER, SCAN.SPACE, SCAN.Z, SCAN.X, SCAN.S, SCAN.DEL]

/** centre of panel icon i, as a mouse position (CheckIcons tests position + 8) */
export function iconPos(m, i) {
  const r = (o) => m.cs16('L2', INPUT_CODE.PanelIconRects + 8 * i + o)
  return { x: r(0) + (r(4) >> 1) - 8, y: r(2) + (r(6) >> 1) - 8 }
}

/**
 * @param {number} seed
 * @param {object} o  nukeAt: frame of the first NUKE click (second one 3 frames later);
 *   escAt: frame of an Esc (restart); keys: allow hotkeys (default true)
 * @returns {(f: number, m: object) => object} input for frame f
 */
export function makeScript(seed, { nukeAt = -1, escAt = -1, keys = true, activity = 1 } = {}) {
  const rnd = rng32(seed)
  const pick = (n) => Math.floor(rnd() * n)
  const queue = []
  let pos = { x: 0xb8, y: 0x60 }
  const move = (p, buttons = 0, extra = {}) => { pos = { x: p.x, y: p.y }; queue.push({ mouse: { ...pos, buttons }, ...extra }) }
  const click = (p, b = 1) => { move(p, b); move(p, 0) }
  return (f, m) => {
    if (f === nukeAt) { click(iconPos(m, 9)); queue.push({}); click(iconPos(m, 9)) }
    if (f === escAt) queue.push({ keys: [SCAN.ESC] })
    if (!queue.length && rnd() < activity) {
      const a = rnd()
      if (a < 0.35) {
        // a live lemming under the cursor (world = screen + MAP + (18h, 8))
        const n = m.s16(m.at.TotalReleased)
        if (n) {
          const si = m.at.Lemmings + 0x42 * pick(n)
          const x = m.s16(si) - ((m.s16(m.at.MAP) << 16) >> 16) - 0x18 + pick(9) - 2
          const y = ((m.s16(si + 2) << 16) >> 16) - ((m.s16(m.at.MAP + 2) << 16) >> 16) - 8 - pick(14)
          click({ x, y })
        }
      } else if (a < 0.5) click(iconPos(m, pick(12)))
      else if (a < 0.58 && keys) queue.push({ keys: [KEYS[pick(KEYS.length)]] })
      else if (a < 0.66) {
        // edge scroll for a few frames
        const e = pick(4)
        const p = [{ x: 0x18, y: pos.y }, { x: 0x158, y: pos.y }, { x: pos.x, y: 8 }, { x: pos.x, y: 0xd0 }][e]
        for (let i = 0, k = 2 + pick(8); i < k; i++) move(p)
      } else if (a < 0.7) {
        // fan: select and hold the left button, then release
        click(iconPos(m, 10))
        const p = { x: 0x30 + pick(0x100), y: 0x20 + pick(0x80) }
        for (let i = 0, k = 3 + pick(20); i < k; i++) move(p, 1)
        move(p, 0)
      } else if (a < 0.74) click({ x: 0x18 + pick(0x140), y: 8 + pick(0xa8) }, 2)
      else if (a < 0.8) move({ x: 0x18 + pick(0x141), y: 8 + pick(0xc9) }, 0, { ticks: 4 + pick(3) })
      else if (a < 0.85) {
        // hold the left button somewhere in the playfield (CheckBackCollision: sliders, chains)
        const p = { x: 0x18 + pick(0x140), y: 8 + pick(0xa8) }
        for (let i = 0, k = 2 + pick(10); i < k; i++) move(p, 1)
        move(p, 0)
      }
    }
    return queue.shift() ?? {}
  }
}

/**
 * World positions whose collision cell selects a CheckBackCollision handler (slider, chain):
 * [{x, y, handler}] - one per distinct CollIndex entry, from GetCollision on a 4-pixel grid.
 */
export function backTargets(ctx, getCollision) {
  const { m } = ctx
  const found = new Map()
  const w = m.s16(m.at.MAP + 4), h = m.s16(m.at.MAP + 6) // pixWidth / pixHeight
  for (let y = 0; y < h; y += 4) for (let x = 0; x < w; x += 4) {
    const r = getCollision(ctx.w, { cx: x, dx: y })
    if ((r.ax & 0x1800) !== 0x1800 || (r.bx & 0x30)) continue
    const e = ((r.bx >> 4) & 0xfc) + m.L(0x3cd1)
    const handler = m.cs16('L2', 0x3b97 + 2 * m.s16(e + 2))
    if (handler !== 0x3bcc && !found.has(e)) found.set(e, { x, y, handler })
  }
  return [...found.values()]
}

/**
 * Scroll to each target in turn (edge scrolling) and hold / click the left button on it; between
 * targets, panel clicks select a skill (CheckBackCollision only runs with a skill icon < 8).
 */
export function makeAimScript(targets, { hold = 30, seed = 5 } = {}) {
  const rnd = rng32(seed)
  let t = 0, held = 0, phase = 0
  return (f, m) => {
    if (t >= targets.length) t = 0
    const tg = targets[t]
    if (phase === 0) { phase = 1; return { mouse: { ...iconPos(m, Math.floor(rnd() * 8)), buttons: 1 } } }
    if (phase === 1) { phase = 2; return { mouse: { ...iconPos(m, 0), buttons: 0 } } }
    const sgn = (v) => (v << 16) >> 16
    const sx = tg.x - sgn(m.s16(m.at.MAP)) - 0x18, sy = tg.y - sgn(m.s16(m.at.MAP + 2)) - 8
    const cx = Math.min(0x158, Math.max(0x18, sx)), cy = Math.min(0xd0, Math.max(8, sy))
    if (sx !== cx || sy !== cy || cy >= 0xb0) {
      // off screen (or under the panel): push against the edge to scroll
      return { mouse: { x: sx < 0x18 ? 0x18 : sx > 0x158 ? 0x158 : cx, y: sy < 8 ? 8 : sy >= 0xb0 ? 0xd0 : cy, buttons: 0 } }
    }
    held++
    const buttons = held % 7 === 0 ? 0 : 1 // repeated presses too (ChainRelease wants a new press)
    if (held >= hold) { held = 0; t++; phase = 0 }
    return { mouse: { x: cx, y: cy, buttons } }
  }
}
