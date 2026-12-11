/**
 * Clipboard and selection commands (copy, cut, paste, delete, nudge, select all). The
 * clipboard is a cell pattern kept in localStorage, so it works across documents and tabs;
 * patterns only make sense in the style they were copied from, which pasting checks.
 */
import { toast } from '../ui/kit.js'
import { isEmptyObject, emptyObject, CELL_W, CELL_H } from '../lib/levelmodel.js'
import { extractPattern, clearRectCells, objectsInRect, stampCells, patternRect, cellRect } from './ops.js'
import { moveSelection, underCells } from './tools.js'

const CLIP_KEY = 'l2-editor-clipboard'

export function readClipboard() { try { return JSON.parse(localStorage.getItem(CLIP_KEY) ?? 'null') } catch { return null } }
function writeClipboard(clip) { try { localStorage.setItem(CLIP_KEY, JSON.stringify(clip)) } catch { toast('Could not copy: browser storage is full', { error: true }) } }

export function copySelection(ed) {
  if (ed.objSel >= 0) {
    const o = ed.level.objects[ed.objSel]
    writeClipboard({ style: ed.style.styleIndex, pattern: { w: 1, h: 1, cells: [null], objects: [{ ...o, x: o.x % CELL_W, y: o.y % CELL_H }] }, objectAt: { x: o.x, y: o.y } })
    toast('Object copied')
    return true
  }
  if (!ed.selection) return false
  const pattern = extractPattern(ed.level, ed.selection)
  writeClipboard({ style: ed.style.styleIndex, pattern, at: { col: ed.selection.c0, row: ed.selection.r0 } })
  toast(`Copied ${ed.selection.w}×${ed.selection.h} cells${pattern.objects.length ? ` and ${pattern.objects.length} object${pattern.objects.length > 1 ? 's' : ''}` : ''}`)
  return true
}

export function deleteSelection(ed) {
  if (ed.objSel >= 0) {
    const slot = ed.objSel
    ed.run('Delete object', () => ed.hist.setObject(slot, emptyObject()))
    ed.selectObject(-1)
    return true
  }
  if (!ed.selection) return false
  const sel = ed.selection
  ed.run('Delete cells', () => {
    ed.writeCells(clearRectCells(ed.level, sel))
    for (const i of objectsInRect(ed.level, sel)) ed.hist.setObject(i, emptyObject())
  })
  return true
}

export function cutSelection(ed) {
  if (copySelection(ed)) deleteSelection(ed)
}

/** pastes at the hover cell (or where it was copied from, one cell over); the result is selected */
export function paste(ed) {
  const clip = readClipboard()
  if (!clip) { toast('Nothing to paste yet: select cells or an object and copy'); return }
  if (clip.style !== ed.style.styleIndex) toast('Pasted from another tribe: the tile numbers look different here')
  const pat = clip.pattern
  const L = ed.level
  if (clip.objectAt) {
    const ob = pat.objects[0]
    const free = L.objects.findIndex(isEmptyObject)
    if (free < 0) { toast('All 64 object slots are in use', { error: true }); return }
    const x = ed.hover ? Math.round((ed.hover.x - 8) / CELL_W) * CELL_W + ob.x : clip.objectAt.x + CELL_W
    const y = ed.hover ? Math.round((ed.hover.y - 4) / CELL_H) * CELL_H + ob.y : clip.objectAt.y
    ed.run('Paste object', () => ed.hist.setObject(free, { ...ob, x, y }))
    ed.selectObject(free)
    return
  }
  let col; let row
  if (ed.hover && ed.inMap(ed.hover)) { col = ed.hover.col - Math.floor((pat.w - 1) / 2); row = ed.hover.row - Math.floor((pat.h - 1) / 2) }
  else { col = (clip.at?.col ?? 0) + 1; row = (clip.at?.row ?? 0) + 1 }
  col = Math.max(0, Math.min(L.cols - pat.w, col))
  row = Math.max(0, Math.min(L.rows - pat.h, row))
  let floating = null
  ed.run('Paste', () => {
    const under = underCells(L, pat, col, row)
    ed.writeCells(stampCells(L, pat, col, row, null))
    const slots = []
    for (const ob of pat.objects ?? []) {
      const free = L.objects.findIndex(isEmptyObject)
      if (free < 0) { toast('Some objects were not pasted: all 64 slots are in use', { error: true }); break }
      ed.hist.setObject(free, { ...ob, x: ob.x + col * CELL_W, y: ob.y + row * CELL_H })
      slots.push(free)
    }
    floating = { pattern: pat, under, slots }
  })
  ed.setTool('select')
  ed.setSelection(patternRect(pat, col, row), floating)
}

/** arrow keys: the selected object by one cell (Shift: 4), or the cell selection */
export function nudge(ed, dc, dr) {
  if (ed.objSel >= 0) {
    const slot = ed.objSel
    const o = ed.level.objects[slot]
    ed.run('Nudge object', () => ed.hist.setObject(slot, { ...o, x: o.x + dc * CELL_W, y: o.y + dr * CELL_H }), { coalesce: `nudge-o${slot}` })
    ed.reveal(ed.renderer.objectBox(ed.level.objects[slot]))
    return true
  }
  if (ed.selection) {
    const s = ed.selection
    const c0 = Math.max(0, Math.min(ed.level.cols - s.w, s.c0 + dc))
    const r0 = Math.max(0, Math.min(ed.level.rows - s.h, s.r0 + dr))
    if (c0 === s.c0 && r0 === s.r0) return true
    moveSelection(ed, s, ed.floating?.pattern ?? extractPattern(ed.level, s), c0 - s.c0, r0 - s.r0, false, 'Nudge')
    return true
  }
  return false
}

export function selectAll(ed) {
  ed.setTool('select')
  ed.setSelection(cellRect(ed.level, { col: 0, row: 0 }, { col: ed.level.cols - 1, row: ed.level.rows - 1 }))
}
