// The debug overlays' model (src/game/debug/model.js) on real levels run headlessly
// (src/game/playcore.js): PMASK decode = TestTerrainBit, the displayed view origin found from
// the CRTC start address = the alignment that best matches PMASK against the displayed image
// (also while scrolling), lemming and trigger readouts.
import { describe, it, expect } from 'vitest'
import { readAsset } from '../testutil.js'
import { readGameFile } from './l2/harness.js'
import { createPlaySession } from '../../src/game/playcore.js'
import { TestTerrainBit } from '../../src/game/lemmings/primitives.js'
import {
  pmaskInfo, pmaskSolid, decodePmask, viewOrigin, mapInfo, lemmings, scanCells, groupTriggers,
  triggerRect, stateName, PLAYFIELD_H, VIEW_DX, VIEW_DY,
} from '../../src/game/debug/model.js'

const session = (level) => createPlaySession({ readModule: (n) => readAsset(`${n}.RKO`), readFile: readGameFile, level })
const frame = (s, x, y, buttons = 0) => s.frame({ mouse: { x: x + 0x18, y: y + 8, buttons }, keys: [], ticks: 4 })

/**
 * The alignment (ox, oy) within +-r of (cx, cy) whose PMASK best matches the displayed
 * playfield (phi coefficient of "solid" vs "not the most common colour"): an independent
 * measurement from the pixels.
 */
function measureOrigin(s, cx, cy, r = 12) {
  const { m } = s
  const info = pmaskInfo(m)
  const img = s.image().data
  const cnt = new Map()
  for (let i = 0; i < 320 * PLAYFIELD_H; i++) { const k = (img[i * 4] << 16) | (img[i * 4 + 1] << 8) | img[i * 4 + 2]; cnt.set(k, (cnt.get(k) ?? 0) + 1) }
  const bg = [...cnt].sort((a, b) => b[1] - a[1])[0][0]
  const fg = new Uint8Array(320 * PLAYFIELD_H)
  for (let i = 0; i < fg.length; i++) fg[i] = ((img[i * 4] << 16) | (img[i * 4 + 1] << 8) | img[i * 4 + 2]) !== bg ? 1 : 0
  const solid = decodePmask(m, info)
  let best = null
  for (let ox = cx - r; ox <= cx + r; ox++) {
    for (let oy = cy - r; oy <= cy + r; oy++) {
      let a = 0, b = 0, c = 0, d = 0
      for (let sy = 0; sy < PLAYFIELD_H; sy += 2) {
        const y = sy + oy
        if (y < 0 || y >= info.height) continue
        for (let sx = 0; sx < 320; sx += 2) {
          const x = sx + ox
          if (x < 0 || x >= info.width) continue
          const p = solid[y * info.width + x]
          const q = fg[sy * 320 + sx]
          if (p && q) a++; else if (p) b++; else if (q) c++; else d++
        }
      }
      const phi = (a * d - b * c) / Math.sqrt((a + b) * (c + d) * (a + c) * (b + d) || 1)
      if (!best || phi > best.phi) best = { ox, oy, phi }
    }
  }
  return best
}

describe('debug overlay model', () => {
  it('decodes PMASK exactly as TestTerrainBit reads it', () => {
    const s = session(10)
    for (let i = 0; i < 3; i++) frame(s, 160, 80)
    const { m } = s
    const info = pmaskInfo(m)
    expect(info.width).toBe(mapInfo(m).width)
    expect(info.height).toBe(mapInfo(m).height)
    const bits = decodePmask(m, info)
    const pmask = m.segment(info.seg)
    const w = { at: m.at, rd16: (o) => m.s16(o), pmask }
    let solid = 0
    for (let y = 0; y < info.height; y += 3) {
      for (let x = 0; x < info.width; x += 1) {
        const t = TestTerrainBit(w, x, y).al !== 0
        expect(bits[y * info.width + x] === 1).toBe(t)
        expect(pmaskSolid(m, x, y, info)).toBe(t)
        solid += t
      }
    }
    expect(solid).toBeGreaterThan(1000)
  })

  for (const level of [10, 0, 50]) {
    it(`level ${level}: the view origin matches the displayed image, idle and while scrolling`, () => {
      const s = session(level)
      const checks = []
      const check = (tag) => {
        const v = viewOrigin(s.m)
        const meas = measureOrigin(s, v.ox, v.oy)
        checks.push({ tag, v, meas })
      }
      const run = (x, y, n, tag) => { for (let i = 0; i < n; i++) { frame(s, x, y); check(`${tag}${i}`) } }
      run(160, 80, 2, 'idle')
      run(320, 80, 6, 'right')
      run(160, 80, 2, 'idle')
      run(160, 200, 6, 'down')
      run(160, 80, 2, 'idle')
      run(0, 80, 6, 'left')
      run(160, 0, 6, 'up')
      run(160, 80, 2, 'idle')
      const strong = checks.filter((c) => c.meas.phi > 0.5)
      if (process.env.DEBUG_VIEW) console.log(level, checks.map((c) => `${c.tag}:${c.meas.ox - c.v.ox},${c.meas.oy - c.v.oy}@${c.meas.phi.toFixed(2)}`).join(" "))
      expect(strong.length).toBeGreaterThan(checks.length * 0.8)
      for (const c of strong) {
        expect(c.meas.ox, `${c.tag} x`).toBe(c.v.ox)
        expect(c.meas.oy, `${c.tag} y`).toBe(c.v.oy)
      }
      // idle: the plain MAP + (48, 16)
      const mp = mapInfo(s.m)
      expect(viewOrigin(s.m)).toEqual({ ox: mp.scrollX + VIEW_DX, oy: mp.scrollY + VIEW_DY })
    })
  }

  it('lists the released lemmings with names and boxes', () => {
    const s = session(10)
    for (let i = 0; i < 120; i++) frame(s, 160, 80)
    const ls = lemmings(s.m)
    expect(ls.length).toBeGreaterThan(0)
    for (const l of ls) {
      expect(typeof l.name).toBe('string')
      expect([1, -1]).toContain(l.dir)
      expect(l.box.w).toBeGreaterThan(0)
      expect(l.box.x).toBeLessThanOrEqual(l.x)
    }
    expect(stateName(0)).toBe('Walker')
    expect(stateName(64)).toBe('Faller')
    expect(stateName(85)).toBe('Exiting')
  })

  it('finds the exit and object triggers of real levels', () => {
    for (const level of [10, 0, 50, 100]) {
      const s = session(level)
      frame(s, 160, 80)
      const { triggers, steel } = scanCells(s.m)
      const groups = groupTriggers(triggers)
      expect(groups.some((g) => g.kind === 'terrain' && g.name === 'Exit'), `level ${level} exit`).toBe(true)
      for (const t of triggers) {
        expect(t.w).toBeGreaterThan(0)
        expect(t.w).toBeLessThanOrEqual(16)
        expect(t.h).toBeLessThanOrEqual(8)
      }
      expect(Array.isArray(steel)).toBe(true)
    }
  })

  it('trigger sub-cell areas follow TestTriggerSubcell', () => {
    expect(triggerRect(0, 0, 2, 3)).toEqual({ x: 32, y: 24, w: 16, h: 8 })
    // size 1 at point (x = 1:111b = 15, y = 2): exact pixel
    expect(triggerRect(0x10 | 1 | (2 << 1), 0xe000, 0, 0)).toEqual({ x: 15, y: 2, w: 1, h: 1 })
    // size 3 (+-4) at (5, 3), clipped to the cell
    expect(triggerRect(0x30 | (3 << 1), 5 << 13, 1, 1)).toEqual({ x: 16 + 1, y: 8 + 0, w: 9, h: 8 })
  })
})
