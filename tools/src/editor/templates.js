/**
 * New-level templates: an empty map, or a starter (a floor, an entrance, an exit and a few
 * skills - playable at once), on any tribe and map size. DOM-free.
 */
import { createEmptyLevel, setCell, fullScrollMax, CELL_W, CELL_H } from '../lib/levelmodel.js'
import { MAP_SIZES } from '../lib/level.js'
import { objectFrames } from '../ui/levelview.js'

/** a tile that fills its whole 16x8 cell (else the fullest one) */
export function solidTile(style) {
  let best = 0
  let bestN = -1
  style.tiles.forEach((t, i) => {
    if (!i) return
    const n = t.pixels.reduce((a, v) => a + (v ? 1 : 0), 0)
    if (n > bestN) { best = i; bestN = n }
  })
  return best
}

/** the first style object of a type */
export const firstObjectOfType = (style, type) => style.objects.findIndex((o) => o.type === type)

const snap = (v, s) => Math.round(v / s) * s

/**
 * @param {object} style  parsed style
 * @param {{style: number, sizeCode: number, name?: string, template: 'empty'|'starter'}} o
 */
export function newLevel(style, { style: tribe, sizeCode, name = 'New level', template = 'starter' }) {
  const level = createEmptyLevel({ style: tribe, sizeCode, name, minutes: 5 })
  if (template === 'empty') return level
  const s = MAP_SIZES[sizeCode]
  const max = fullScrollMax(sizeCode)
  const floorRow = s.rows - 3
  const tile = solidTile(style)
  for (let col = 1; col < s.cols - 1; col++) for (let row = floorRow; row < s.rows; row++) setCell(level, col, row, { tile })
  // the start view: bottom-left, where the floor is
  level.xScreenStart = 0
  level.yScreenStart = max.y
  const view = { x: 16, y: max.y + 16, w: 320, h: 160 }
  const floorY = floorRow * CELL_H
  const place = (type, cx, bottom) => {
    const id = firstObjectOfType(style, type)
    if (id < 0) return
    const of = objectFrames(style, style.objects[id], 1, { visibleOnly: true })
    const x = snap(cx - of.width / 2 - (of.x0 ?? 0), CELL_W)
    const y = snap(bottom - of.height - (of.y0 ?? 0), CELL_H)
    const slot = level.objects.findIndex((o) => o.objectId === 0xffff)
    level.objects[slot] = { objectId: id, x, y, extendHorizontal: 0, extendVertical: 0 }
  }
  place(2, view.x + 72, Math.max(view.y + 48, floorY - 56))
  place(3, view.x + Math.min(view.w, s.width - 48) - 72, floorY)
  level.skills = [
    { skillId: 19, amount: 10 }, // builder
    { skillId: 20, amount: 10 }, // basher
    { skillId: 17, amount: 10 }, // digger
    { skillId: 51, amount: 5 }, // blocker
    ...Array.from({ length: 4 }, () => ({ skillId: 0, amount: 0 })),
  ]
  level.releaseRate = 10
  level.killableForGold = 10
  return level
}
