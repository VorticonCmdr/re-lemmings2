/**
 * What the debug overlays read from a running level, DOM-free (tools/test/game/debug.test.js).
 * Everything comes from the machine `m` (l2/machine.js createSetupMachine): the original's own
 * memory layout, so the overlays show what the game itself tests, not a re-derivation.
 *
 *  - PMASK (PROCESS shared +2): +0 row stride in bytes, +2 height, +6 bitmap segment; bit
 *    (80h >> (x & 7)) of byte stride*y + x/8 = solid (TestTerrainBit, PROCESS 0xD2B).
 *  - MAP cells (MAP.mapSeg, row table at MAP+10h): one 4-byte cell per 16x8 px, both words
 *    big-endian. Word 0: 1000h steel, 2000h attractor zone, 0FC0h trigger index (object:
 *    CollIndex entry; terrain class: 0 exit, 1 water, 2 ice), 30h trigger size, bits 0..3 the
 *    trigger point. Word 1: 1800h class (0800h object trigger, 1000h terrain trigger).
 *    CheckLemmingTerrainTriggers / TestTriggerSubcell (PROCESS 0x3EF, 0x823).
 *  - The view: the displayed screen's map origin comes from the CRTC start address the last
 *    SetScroll programmed (ScreenYTable[0]) and its pel panning (VGA 43C2h), not from MAP: while
 *    scrolling, the page on screen lags MAP by up to a step and is panned in between.
 */
import { L, LEMMING_SIZE } from '../lemmings/record.js'
import { SKILL_NAMES } from '../../ui/names.js'
import { L2V } from '../l2/layout.js'

const s16 = (v) => (v << 16) >> 16
const swap = (v) => ((v & 0xff) << 8) | ((v >> 8) & 0xff)

/** the playfield: screen rows 0..159 (ScreenYTable has 0A0h rows; the panel below) */
export const PLAYFIELD_H = 160
/** map x/y of screen pixel (0, 0) with MAP = (0, 0) and no panning (CRTC start + 608h, ClipSpriteToView's +10h) */
export const VIEW_DX = 48
export const VIEW_DY = 16

/** internal lemming states 52..138 (PROCESS LemmStateDispatchTable, asm/PROCESS.asm 0x29A) */
const INTERNAL = {
  52: 'No-op', 53: 'Attracted', 64: 'Faller', 65: 'Flung', 66: 'Stunned', 78: 'No-op', 79: 'On chain',
  92: 'Launched →', 93: 'Drowning', 94: 'Dying', 95: 'Dying', 107: 'Rising', 108: 'Pause', 109: 'Ice turn',
  110: 'Launched ←', 111: 'Ice slide', 123: 'Skill end', 124: 'Skill end', 125: 'Skill end', 127: 'Dying',
  129: 'Teleport', 130: 'Switch', 131: 'Hop', 132: 'Hanging', 133: 'Ceiling bump', 134: 'Hop (air)',
  135: 'Skier (air)', 136: 'Roller (air)', 137: 'Trapped', 138: 'Dying',
}
for (let s = 67; s <= 77; s++) INTERNAL[s] = 'Attracted'
for (let s = 80; s <= 91; s++) INTERNAL[s] = 'Exiting'

/** a lemming state's display name (skill states 0..51 are the skill names, L2.RKO's table) */
export function stateName(state) {
  if (state < SKILL_NAMES.length) return SKILL_NAMES[state]
  return INTERNAL[state] ?? `State ${state}`
}
/** states that end with the lemming gone (drown, death animations, traps) */
export const DYING_STATES = new Set([93, 94, 95, 127, 137, 138])

/** PMASK geometry: {stride (bytes), width, height (px), seg} */
export function pmaskInfo(m) {
  const stride = m.s16(m.at.PMASK)
  const height = m.s16(m.at.PMASK + 2)
  return { stride, width: stride * 8, height, seg: m.s16(m.at.PMASK + 6) }
}

/** PMASK bit at map (x, y), as TestTerrainBit reads it (16-bit offset wrap) */
export function pmaskSolid(m, x, y, info = pmaskInfo(m)) {
  return (m.r8(info.seg, (info.stride * y + (x >>> 3)) & 0xffff) & (0x80 >> (x & 7))) !== 0
}

/** the PMASK bitmap bytes (stride * height; a view into m.mem when it doesn't wrap) */
export function pmaskBytes(m, info = pmaskInfo(m)) {
  const n = info.stride * info.height
  const base = info.seg << 4
  if (n <= 0x10000) return m.mem.subarray(base, base + n)
  const out = new Uint8Array(n)
  for (let i = 0; i < n; i++) out[i] = m.mem[base + (i & 0xffff)]
  return out
}

/** the whole PMASK as one byte per pixel (1 = solid), width x height */
export function decodePmask(m, info = pmaskInfo(m)) {
  const bytes = pmaskBytes(m, info)
  const out = new Uint8Array(info.width * info.height)
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]
    if (!b) continue
    const o = i * 8
    for (let k = 0; k < 8; k++) if (b & (0x80 >> k)) out[o + k] = 1
  }
  return out
}

/** map geometry: pixel size, scroll (MAP = the logical view), cell grid */
export function mapInfo(m) {
  const M = m.at.MAP
  const rowBytes = m.s16(M + 8)
  return {
    scrollX: s16(m.s16(M)), scrollY: s16(m.s16(M + 2)),
    width: m.s16(M + 4), height: m.s16(M + 6),
    cols: rowBytes >> 2, rows: m.s16(M + 6) >> 3,
    seg: m.s16(M + 0x0c), rowTable: m.s16(M + 0x10),
  }
}

/**
 * Map coordinates of screen pixel (0, 0) as displayed: {ox, oy}; screen (sx, sy) shows map
 * (sx + ox, sy + oy). With the view at rest that is MAP + (48, 16). While scrolling, the page on
 * screen lags MAP: SetScroll (VGA 0x451C, called from the timer tick before the frame's
 * MoveScreen) programmed the CRTC start address from the previous snapshot, and pans in between
 * (start adjust 43C4h, row adjust 43C6h, pel pan 43C2h). So: the start address SetScroll would
 * compute from the current snapshot (SCREEN1: (xByte & 3) + rowOffset + page + 608h) against
 * the one it did program (ScreenYTable[0]); the difference in rows / 4-px columns, plus the pel
 * panning difference, is how far the displayed view is from MAP. Checked against the displayed
 * image while scrolling in all four directions (tools/test/game/debug.test.js).
 */
export function viewOrigin(m) {
  const mp = mapInfo(m)
  const S1 = m.at.SCREEN1
  const xb = m.s16(S1 + 2)
  const mf = m.s16(S1 + 0x20)
  let expected = (xb & 3) + m.s16(S1)
  if (mf & 1) expected += 0xa860 + (xb & 0xfffc)
  else if (mf & 0x40) expected += 0xc60 + (xb & 0xfffc)
  else expected += m.s16(S1 + 6)
  expected = (expected + 0x608) & 0xffff
  const delta = s16(m.s16(m.at.ScreenYTable) - expected)
  let dy = Math.round(delta / 0x60)
  let db = delta - dy * 0x60
  if (db > 0x30) { db -= 0x60; dy++ } else if (db < -0x30) { db += 0x60; dy-- }
  const panNow = mp.scrollX & 3
  const panShown = m.s16(m.V(0x43c2)) || panNow
  return { ox: mp.scrollX + VIEW_DX + db * 4 + panShown - panNow, oy: mp.scrollY + VIEW_DY + dy }
}

/** the cell words as GetCollision returns them: {w0: BX (flags), w1: AX} */
export function readCell(m, col, row, mp = mapInfo(m)) {
  const off = (m.s16((mp.rowTable + row * 2) & 0xffff) + col * 4) & 0xffff
  return { w0: swap(m.r16(mp.seg, off)), w1: swap(m.r16(mp.seg, off + 2)) }
}

/** the 4096-entry-ish cell grid as raw bytes, for change detection */
export function cellsKey(m, mp = mapInfo(m)) {
  let hsh = 0x811c9dc5
  for (let r = 0; r < mp.rows; r++) {
    const off = m.s16((mp.rowTable + r * 2) & 0xffff)
    const base = (mp.seg << 4)
    for (let i = 0; i < mp.cols * 4; i++) hsh = Math.imul(hsh ^ m.mem[base + ((off + i) & 0xffff)], 0x01000193)
  }
  return hsh >>> 0
}

/** collision classes of CollisionClassJumpTable (PROCESS 0x482), by CollIndex class word */
export const OBJECT_CLASS_NAMES = {
  2: 'Launcher →', 5: 'Launcher ←', 6: 'Trap', 7: 'Trap (multi)', 8: 'State change', 9: 'Impulse',
  10: 'Switch', 11: 'Re-launch', 12: 'Teleporter',
}
export const TERRAIN_CLASS_NAMES = { 0: 'Exit', 1: 'Water', 2: 'Ice' }

/**
 * The trigger area of a cell, in map pixels: the whole 16x8 cell (size 0) or a 1/5/9 px square
 * around the cell's point, clipped to the cell (TestTriggerSubcell compares x & 0Fh, y & 7).
 */
export function triggerRect(w0, w1, col, row) {
  const size = (w0 & 0x30) >> 4
  const x0 = col * 16
  const y0 = row * 8
  if (!size) return { x: x0, y: y0, w: 16, h: 8 }
  const px = (((w0 & 1) << 15) | (w1 >>> 1)) >>> 12 & 0xf
  const py = (w0 >>> 1) & 7
  const r = size === 1 ? 0 : size === 2 ? 2 : 4
  const ax = Math.max(0, px - r)
  const bx = Math.min(15, px + r)
  const ay = Math.max(0, py - r)
  const by = Math.min(7, py + r)
  return { x: x0 + ax, y: y0 + ay, w: bx - ax + 1, h: by - ay + 1 }
}

/**
 * Every trigger, steel and attractor cell of the map.
 * Returns {triggers: [{x,y,w,h, kind: 'object'|'terrain', cls, index, objType, name}],
 *          steel: [{x,y}], attract: [{x,y}]} (cells are 16x8).
 */
export function scanCells(m, mp = mapInfo(m)) {
  const triggers = []
  const steel = []
  const attract = []
  const coll = m.L(L2V.CollIndex) // 4-byte {LevelObj, class} entries (EmitObjectPiece)
  for (let row = 0; row < mp.rows; row++) {
    for (let col = 0; col < mp.cols; col++) {
      const { w0, w1 } = readCell(m, col, row, mp)
      if (w0 & 0x1000) steel.push({ x: col * 16, y: row * 8 })
      if (w0 & 0x2000) attract.push({ x: col * 16, y: row * 8 })
      const cls = w1 & 0x1800
      if (cls !== 0x0800 && cls !== 0x1000) continue
      const index = (w0 & 0x0fc0) >> 6
      const t = { ...triggerRect(w0, w1, col, row), index }
      if (cls === 0x1000) {
        t.kind = 'terrain'
        t.cls = index
        t.name = TERRAIN_CLASS_NAMES[index] ?? `Terrain ${index}`
      } else {
        const e = (coll + index * 4) & 0xffff
        t.kind = 'object'
        t.cls = m.s16(e + 2)
        const obj = m.s16(e)
        t.objType = obj ? m.s16(obj + 4) : -1
        t.name = OBJECT_CLASS_NAMES[t.cls] ?? `Object class ${t.cls}`
      }
      triggers.push(t)
    }
  }
  return { triggers, steel, attract }
}

/**
 * Groups trigger areas for drawing and labels: areas of the same kind and class (same name)
 * that touch (gap <= 2 px) form one group - a pool of water, a row of launcher cells, the two
 * halves of a trap. Returns [{kind, cls, name, index, objType, rects, x0, y0, x1, y1}].
 */
export function groupTriggers(triggers) {
  const n = triggers.length
  const parent = Array.from({ length: n }, (_, i) => i)
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i }
  const near = (a, b) => a.x <= b.x + b.w + 2 && b.x <= a.x + a.w + 2 && a.y <= b.y + b.h + 2 && b.y <= a.y + a.h + 2
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = triggers[i]
      const b = triggers[j]
      if (a.kind === b.kind && a.cls === b.cls && near(a, b)) parent[find(i)] = find(j)
    }
  }
  const groups = new Map()
  for (let i = 0; i < n; i++) {
    const t = triggers[i]
    const k = find(i)
    let g = groups.get(k)
    if (!g) groups.set(k, (g = { kind: t.kind, cls: t.cls, index: t.index, objType: t.objType, name: t.name, rects: [], x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }))
    g.rects.push(t)
    g.x0 = Math.min(g.x0, t.x); g.y0 = Math.min(g.y0, t.y)
    g.x1 = Math.max(g.x1, t.x + t.w); g.y1 = Math.max(g.y1, t.y + t.h)
  }
  return [...groups.values()]
}

/** ability bits (Lemming.flags) -> short names */
const ABILITIES = [[0x40, 'slider'], [0x80, 'skater'], [0x100, 'parachuter'], [0x200, 'rock climber'], [0x400, 'floater'], [0x800, 'fuse'], [0x1000, 'runner'], [0x2000, 'climber'], [0x4000, 'swimmer']]
export const abilityNames = (flags) => ABILITIES.filter(([b]) => flags & b).map(([, n]) => n)

/**
 * The live lemmings (first TotalReleased records, x != -1): position (feet), facing, state, the
 * cursor hit box FindLemmingsUnderCursor tests (x + hotX, y + hotY, boxW x boxH).
 */
export function lemmings(m) {
  const out = []
  const n = Math.min(100, m.s16(m.at.TotalReleased))
  for (let i = 0; i < n; i++) {
    const si = m.at.Lemmings + i * LEMMING_SIZE
    const x = m.s16(si + L.x)
    if (x === 0xffff) continue
    const r = (f) => s16(m.s16(si + f))
    const state = m.s16(si + L.state)
    out.push({
      index: i, x: s16(x), y: r(L.y), dir: r(L.dir), state, name: stateName(state), flags: m.s16(si + L.flags),
      box: { x: s16(x) + r(L.hotX), y: r(L.y) + r(L.hotY), w: r(L.boxW), h: r(L.boxH) },
    })
  }
  return out
}

/** counters for the HUD */
export function counters(m) {
  const rel = m.s16(m.at.TotalReleased)
  return {
    released: rel, out: rel - m.s16(m.at.TotalIn), home: m.s16(m.at.TotalHome), total: m.s16(m.at.TotalLemmings),
    tick: m.s16(m.L(0x4948)), // L2 TickCounter (l2/mainloop.js ML.TickCounter)
    cursor: { x: s16(m.s16(m.at.CURSOR + 4)), y: s16(m.s16(m.at.CURSOR + 6)) },
  }
}
