/**
 * The editor's tools. Each: { id, label, key, icon, hint, cursor, down(ed, p, e), move(ed, p, e,
 * dragging), up(ed, p, e), cancel(ed), overlay(ed, ctx, t) } with p = {x, y, col, row} (map
 * pixels / cells). One drag = one History step; cancel() (Esc, a second finger) rolls it back.
 */
import { stampCells, fillRectCells, clearRectCells, cellRect, floodRegion, fillRegionCells, extractPattern, objectsInRect, EMPTY_CELL, patternRect } from './ops.js'
import { isEmptyObject, CELL_W, CELL_H, OBJECT_TYPES } from '../lib/levelmodel.js'
import { tileIsBlank } from './assets.js'
import { drawPattern } from './render.js'
import { viewRect } from '../lib/levelmodel.js'

const snapX = (v) => Math.round(v / CELL_W) * CELL_W
const snapY = (v) => Math.round(v / CELL_H) * CELL_H

/** where a pattern lands for the cursor cell: centred on it */
export const patternOrigin = (pattern, p) => ({ col: p.col - Math.floor((pattern.w - 1) / 2), row: p.row - Math.floor((pattern.h - 1) / 2) })

/** the cells between two cells (Bresenham), both ends included */
function cellLine(a, b) {
  const out = []
  let { col: x0, row: y0 } = a
  const { col: x1, row: y1 } = b
  const dx = Math.abs(x1 - x0)
  const dy = -Math.abs(y1 - y0)
  const sx = x0 < x1 ? 1 : -1
  const sy = y0 < y1 ? 1 : -1
  let err = dx + dy
  for (let n = 0; n < 4096; n++) {
    out.push({ col: x0, row: y0 })
    if (x0 === x1 && y0 === y1) break
    const e2 = 2 * err
    if (e2 >= dy) { err += dy; x0 += sx }
    if (e2 <= dx) { err += dx; y0 += sy }
  }
  return out
}

/** the region key for flood fill: blank tiles are all "empty" */
const regionKey = (style) => (c) => (tileIsBlank(style, c.tile) ? 'empty' : `${c.tile}:${c.background ? 1 : 0}:${c.steel ? 1 : 0}`)

/** paint override for palette brushes; copied patterns keep their own layer bits */
const paintOf = (ed) => (ed.brush?.raw ? null : ed.paint)

function needBrush(ed) {
  if (ed.brush) return true
  ed.emit('need-brush')
  return false
}

/** eyedropper: the cell's tile becomes the brush, its layer the paint mode */
function pickAt(ed, p) {
  if (ed.layers.objects) {
    const slot = ed.renderer.objectAt(p.x, p.y)
    if (slot >= 0) { ed.setObjectBrush(ed.level.objects[slot].objectId); return 'object' }
  }
  if (!ed.inMap(p)) return null
  const c = ed.level.terrain[p.row * ed.level.cols + p.col]
  if (tileIsBlank(ed.style, c.tile)) { ed.setTool('erase'); return 'erase' }
  ed.setPaint({ background: c.background, steel: c.steel && !c.background })
  ed.setBrush({ kind: 'tile', id: c.tile, label: `Tile ${c.tile}`, pattern: { w: 1, h: 1, cells: [{ flags: 0, word1: c.tile }] } })
  ed.emit('picked', c.tile)
  return 'tile'
}

// ------------------------------------------------------------------------------------- stamp

const stamp = {
  id: 'stamp', label: 'Stamp', key: 'B', icon: 'stamp',
  hint: 'Click or drag to place the brush · Alt-click picks a tile · Shift-click draws a line',
  cursor: (ed) => (ed.altDown ? 'copy' : 'crosshair'),
  down(ed, p, e) {
    if (e.altKey) { pickAt(ed, p); return }
    if (!needBrush(ed)) return
    ed.hist.begin(`Stamp ${ed.brush.label ?? ''}`.trim())
    const pat = ed.brush.pattern
    const o = patternOrigin(pat, p)
    if (e.shiftKey && this.last) for (const q of strideLine(this.last, o, pat)) this.put(ed, q)
    else this.put(ed, o)
    this.start = o
    this.active = true
  },
  /** multi-cell brushes tile the drag in whole-brush steps, a 1x1 brush paints every cell it crosses */
  move(ed, p, e, dragging) {
    if (!dragging || !this.active) return
    const pat = ed.brush.pattern
    const o = patternOrigin(pat, p)
    const q = { col: this.start.col + Math.round((o.col - this.start.col) / pat.w) * pat.w, row: this.start.row + Math.round((o.row - this.start.row) / pat.h) * pat.h }
    if (this.last && q.col === this.last.col && q.row === this.last.row) return
    for (const c of strideLine(this.last ?? q, q, pat)) this.put(ed, c)
  },
  put(ed, o) {
    ed.writeCells(stampCells(ed.level, ed.brush.pattern, o.col, o.row, paintOf(ed)))
    if (ed.brush.pattern.objects?.length) {
      for (const ob of ed.brush.pattern.objects) {
        const slot = ed.level.objects.findIndex(isEmptyObject)
        if (slot < 0) { ed.emit('objects-full'); break }
        ed.hist.setObject(slot, { ...ob, x: ob.x + o.col * CELL_W, y: ob.y + o.row * CELL_H })
      }
    }
    this.last = o
  },
  up(ed) { if (this.active) { this.active = false; ed.hist.commit() } },
  cancel(ed) { if (this.active) { this.active = false; this.last = null; ed.hist.cancel() } },
  overlay(ed, ctx, t) {
    if (!ed.hover || !ed.brush || ed.pointerDown) return
    const pat = ed.brush.pattern
    const o = patternOrigin(pat, ed.hover)
    ed.ghostAt(ctx, t, pat, o.col, o.row, paintOf(ed))
    if (pat.objects?.length) ed.renderer.drawObjects(ctx, t, ed.tick, pat.objects.map((ob) => ({ ...ob, x: ob.x + o.col * CELL_W, y: ob.y + o.row * CELL_H })), 0.7)
  },
}

/** brush positions from a to b in steps of the brush size */
function strideLine(a, b, pat) {
  if (pat.w === 1 && pat.h === 1) return cellLine(a, b)
  const out = []
  const n = Math.max(Math.abs(b.col - a.col) / pat.w, Math.abs(b.row - a.row) / pat.h)
  for (let i = 1; i <= n; i++) {
    const col = a.col + Math.round(((b.col - a.col) * i) / n / pat.w) * pat.w
    const row = a.row + Math.round(((b.row - a.row) * i) / n / pat.h) * pat.h
    const last = out[out.length - 1]
    if (!last || last.col !== col || last.row !== row) out.push({ col, row })
  }
  if (!out.length) out.push(b)
  return out
}

// ------------------------------------------------------------------------------------- erase

const erase = {
  id: 'erase', label: 'Erase', key: 'E', icon: 'eraser',
  hint: 'Drag to clear cells · [ and ] change the size',
  cursor: 'crosshair',
  rect(ed, p) {
    const n = ed.eraseSize
    const c0 = p.col - Math.floor((n - 1) / 2)
    const r0 = p.row - Math.floor((n - 1) / 2)
    return { c0, r0, c1: c0 + n - 1, r1: r0 + n - 1, w: n, h: n }
  },
  down(ed, p) {
    ed.hist.begin('Erase')
    this.active = true
    this.last = p
    ed.writeCells(clearRectCells(ed.level, this.rect(ed, p)))
  },
  move(ed, p, e, dragging) {
    if (!dragging || !this.active) return
    for (const c of cellLine(this.last, p)) ed.writeCells(clearRectCells(ed.level, this.rect(ed, c)))
    this.last = p
  },
  up(ed) { if (this.active) { this.active = false; ed.hist.commit() } },
  cancel(ed) { if (this.active) { this.active = false; ed.hist.cancel() } },
  overlay(ed, ctx, t) {
    if (!ed.hover) return
    const r = this.rect(ed, ed.hover)
    ctx.save()
    ctx.fillStyle = 'rgba(255,123,123,0.16)'
    ctx.strokeStyle = '#ff7b7b'
    ctx.lineWidth = 1.5
    const x = Math.round(t.x(r.c0 * CELL_W)) + 0.5
    const y = Math.round(t.y(r.r0 * CELL_H)) + 0.5
    ctx.fillRect(x, y, r.w * CELL_W * t.z, r.h * CELL_H * t.z)
    ctx.strokeRect(x, y, Math.round(r.w * CELL_W * t.z), Math.round(r.h * CELL_H * t.z))
    ctx.restore()
  },
}

// -------------------------------------------------------------------------------- rectangle

const rect = {
  id: 'rect', label: 'Rectangle', key: 'R', icon: 'rect',
  hint: 'Drag a rectangle to fill it with the brush · Alt-drag clears it',
  cursor: 'crosshair',
  down(ed, p, e) {
    if (!e.altKey && !needBrush(ed)) return
    this.a = p
    this.b = p
    this.clear = e.altKey
    this.active = true
  },
  move(ed, p, e, dragging) { if (dragging && this.active) this.b = p },
  up(ed, p) {
    if (!this.active) return
    this.active = false
    this.b = p
    const r = cellRect(ed.level, this.a, this.b)
    if (r.w <= 0 || r.h <= 0) return
    ed.run(this.clear ? 'Clear rectangle' : `Fill rectangle ${r.w}×${r.h}`, () => {
      ed.writeCells(this.clear ? clearRectCells(ed.level, r) : fillRectCells(ed.level, r, ed.brush.pattern, paintOf(ed)))
    })
  },
  cancel() { this.active = false },
  overlay(ed, ctx, t) {
    const live = this.active
    if (!live && !ed.hover) return
    const r = live ? cellRect(ed.level, this.a, this.b) : cellRect(ed.level, ed.hover, ed.hover)
    if (r.w <= 0 || r.h <= 0) return
    if (live && !this.clear && ed.brush) {
      const pairs = fillRectCells({ ...ed.level, terrain: ed.level.terrain.map(() => EMPTY_CELL) }, r, ed.brush.pattern, paintOf(ed))
      const cols = ed.level.cols
      for (const [i, cell] of pairs) drawPattern(ctx, t, ed.style, { w: 1, h: 1, cells: [{ flags: cell.flags, word1: cell.word1 }] }, i % cols, Math.floor(i / cols), { alpha: 0.7 })
    }
    ctx.save()
    ctx.strokeStyle = this.clear && live ? '#ff7b7b' : '#7ddc8a'
    ctx.fillStyle = this.clear && live ? 'rgba(255,123,123,0.15)' : 'rgba(125,220,138,0.08)'
    ctx.lineWidth = 1.5
    const x = Math.round(t.x(r.c0 * CELL_W)) + 0.5
    const y = Math.round(t.y(r.r0 * CELL_H)) + 0.5
    ctx.fillRect(x, y, r.w * CELL_W * t.z, r.h * CELL_H * t.z)
    ctx.strokeRect(x, y, Math.round(r.w * CELL_W * t.z), Math.round(r.h * CELL_H * t.z))
    if (live) {
      const label = `${r.w} × ${r.h}`
      ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif'
      const tw = ctx.measureText(label).width + 10
      ctx.fillStyle = 'rgba(11,12,15,0.85)'
      ctx.fillRect(x, y + Math.round(r.h * CELL_H * t.z) + 4, tw, 17)
      ctx.fillStyle = '#e7e9ee'
      ctx.fillText(label, x + 5, y + Math.round(r.h * CELL_H * t.z) + 16)
    }
    ctx.restore()
  },
}

// ------------------------------------------------------------------------------- flood fill

const fill = {
  id: 'fill', label: 'Fill', key: 'G', icon: 'fill',
  hint: 'Click to fill the connected area with the brush · Alt-click clears it',
  cursor: 'crosshair',
  region(ed, p) {
    if (!ed.inMap(p)) return []
    const key = `${p.col},${p.row},${ed.hist.version}`
    if (this.cacheKey !== key) { this.cacheKey = key; this.cache = floodRegion(ed.level, p.col, p.row, regionKey(ed.style)) }
    return this.cache
  },
  down(ed, p, e) {
    if (!ed.inMap(p)) return
    if (!e.altKey && !needBrush(ed)) return
    const cells = this.region(ed, p)
    ed.run(e.altKey ? 'Clear area' : `Fill ${cells.length} cells`, () => {
      ed.writeCells(e.altKey ? cells.map((i) => [i, EMPTY_CELL]).filter(([i]) => ed.level.terrain[i] !== EMPTY_CELL) : fillRegionCells(ed.level, cells, ed.brush.pattern, paintOf(ed), p.col, p.row))
    })
  },
  overlay(ed, ctx, t) {
    if (!ed.hover || ed.pointerDown) return
    const cells = this.region(ed, ed.hover)
    if (cells.length > 2500) return
    const cols = ed.level.cols
    ctx.save()
    ctx.fillStyle = 'rgba(125,220,138,0.18)'
    for (const i of cells) { const c = i % cols; const r = (i - c) / cols; ctx.fillRect(t.x(c * CELL_W), t.y(r * CELL_H), CELL_W * t.z, CELL_H * t.z) }
    ctx.restore()
  },
}

// ------------------------------------------------------------------------------ eyedropper

const eyedropper = {
  id: 'eyedropper', label: 'Pick', key: 'I', icon: 'eyedropper',
  hint: 'Click a cell to use its tile and layer, or an object to place more of it',
  cursor: 'copy',
  down(ed, p) {
    const r = pickAt(ed, p)
    if (r === 'tile') ed.setTool(ed.prevTool === 'eyedropper' || ed.prevTool === 'erase' || ed.prevTool === 'select' || ed.prevTool === 'object' || ed.prevTool === 'hand' ? 'stamp' : ed.prevTool)
  },
}

// ------------------------------------------------------------------- select / move / objects

/** object drag shared by the select and object tools */
function startObjectDrag(ed, slot, p, e) {
  const o = ed.level.objects[slot]
  ed.selectObject(slot)
  const dup = e.altKey
  ed.hist.begin(dup ? 'Duplicate object' : 'Move object')
  let target = slot
  if (dup) {
    target = ed.level.objects.findIndex(isEmptyObject)
    if (target < 0) { ed.hist.cancel(); ed.emit('objects-full'); return null }
    ed.hist.setObject(target, { ...o })
    ed.selectObject(target)
  }
  return { slot: target, start: p, ox: o.x, oy: o.y, moved: false }
}

function moveObjectDrag(ed, d, p, e) {
  const dx = p.x - d.start.x
  const dy = p.y - d.start.y
  if (!d.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return
  d.moved = true
  const free = e.shiftKey || !ed.snap
  const x = free ? d.ox + dx : snapX(d.ox + dx)
  const y = free ? d.oy + dy : snapY(d.oy + dy)
  const o = ed.level.objects[d.slot]
  if (o.x !== x || o.y !== y) { ed.hist.setObject(d.slot, { ...o, x, y }); ed.emit('level-live') }
}

/** repeat handles (extendHorizontal / extendVertical) of a selected object */
export function repeatAxes(def) {
  const subs = def?.subentries ?? []
  return { x: subs.some((s) => s.bitfield1 & 0x20), y: subs.some((s) => s.bitfield1 & 0x10) }
}

function handlesOf(ed, slot) {
  const o = ed.level.objects[slot]
  if (!o || isEmptyObject(o)) return []
  const def = ed.style.objects[o.objectId]
  const ax = repeatAxes(def)
  const [x, y, w, hh] = ed.renderer.objectBox(o)
  const out = []
  if (ax.x) out.push({ axis: 'x', x: x + w, y: y + hh / 2 })
  if (ax.y) out.push({ axis: 'y', x: x + w / 2, y: y + hh })
  return out
}

function handleAt(ed, p, t) {
  if (ed.objSel < 0) return null
  const z = ed.vp.zoom
  for (const hd of handlesOf(ed, ed.objSel)) if (Math.abs(p.fx - hd.x) * z < 8 && Math.abs(p.fy - hd.y) * z < 8) return hd
  return null
}

function drawHandles(ed, ctx, t) {
  if (ed.objSel < 0) return
  for (const hd of handlesOf(ed, ed.objSel)) {
    const x = Math.round(t.x(hd.x))
    const y = Math.round(t.y(hd.y))
    ctx.save()
    ctx.fillStyle = '#7ddc8a'
    ctx.strokeStyle = '#0b1a0e'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    if (hd.axis === 'x') { ctx.moveTo(x - 1, y - 7); ctx.lineTo(x + 7, y); ctx.lineTo(x - 1, y + 7) } else { ctx.moveTo(x - 7, y - 1); ctx.lineTo(x, y + 7); ctx.lineTo(x + 7, y - 1) }
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    ctx.restore()
  }
}

function startHandleDrag(ed, hd, p) {
  const o = ed.level.objects[ed.objSel]
  const key = hd.axis === 'x' ? 'extendHorizontal' : 'extendVertical'
  const box0 = ed.renderer.objectBox({ ...o, [key]: 0 })
  const box1 = ed.renderer.objectBox({ ...o, [key]: 1 })
  const unit = hd.axis === 'x' ? Math.max(1, box1[2] - box0[2]) : Math.max(1, box1[3] - box0[3])
  ed.hist.begin(hd.axis === 'x' ? 'Repeat across' : 'Repeat down')
  return { handle: hd, key, start: p, n0: o[key] & 0x7fff, unit, slot: ed.objSel }
}

function moveHandleDrag(ed, d, p) {
  const delta = d.handle.axis === 'x' ? p.fx - d.start.fx : p.fy - d.start.fy
  const n = Math.max(0, Math.min(99, d.n0 + Math.round(delta / d.unit)))
  const o = ed.level.objects[d.slot]
  if (o[d.key] !== n) { ed.hist.setObject(d.slot, { ...o, [d.key]: n }); ed.emit('level-live') }
}

/** the start-view frame's label tab / border, for dragging it */
function onViewFrame(ed, p) {
  if (!ed.layers.view) return false
  const v = viewRect(ed.level)
  const z = ed.vp.zoom
  const tol = 6 / z
  const inLabel = p.fx >= v.x && p.fx <= v.x + 80 / z && p.fy >= v.y - 18 / z && p.fy <= v.y
  const nearX = (p.fx > v.x - tol && p.fx < v.x + tol) || (p.fx > v.x + v.w - tol && p.fx < v.x + v.w + tol)
  const nearY = (p.fy > v.y - tol && p.fy < v.y + tol) || (p.fy > v.y + v.h - tol && p.fy < v.y + v.h + tol)
  const inX = p.fx > v.x - tol && p.fx < v.x + v.w + tol
  const inY = p.fy > v.y - tol && p.fy < v.y + v.h + tol
  return inLabel || (nearX && inY) || (nearY && inX)
}

function moveView(ed, d, p) {
  const L = ed.level
  const x = Math.max(L.xScreenCutoff, Math.min(L.xScreenExtension, snapX(d.x0 + p.fx - d.start.fx)))
  const y = Math.max(L.yScreenCutoff, Math.min(L.yScreenExtension, snapY(d.y0 + p.fy - d.start.fy)))
  ed.hist.setField('xScreenStart', x)
  ed.hist.setField('yScreenStart', y)
  ed.emit('level-live')
}

const select = {
  id: 'select', label: 'Select', key: 'V', icon: 'select',
  hint: 'Drag to select cells · drag a selection or object to move it (Alt duplicates, Shift off-grid) · arrows nudge',
  cursor(ed, p) {
    if (this.drag?.kind === 'move' || this.drag?.kind === 'object' || this.drag?.kind === 'view') return 'grabbing'
    if (handleAt(ed, p)) return 'ew-resize'
    if (onViewFrame(ed, p)) return 'move'
    if (ed.layers.objects && ed.renderer.objectAt(p.x, p.y) >= 0) return 'move'
    if (ed.selection && inRect(ed.selection, p)) return 'move'
    return 'crosshair'
  },
  down(ed, p, e) {
    const hd = handleAt(ed, p)
    if (hd) { this.drag = { kind: 'handle', ...startHandleDrag(ed, hd, p) }; return }
    if (onViewFrame(ed, p)) {
      ed.hist.begin('Move start view')
      this.drag = { kind: 'view', start: p, x0: ed.level.xScreenStart, y0: ed.level.yScreenStart }
      return
    }
    const slot = ed.layers.objects ? ed.renderer.objectAt(p.x, p.y) : -1
    if (ed.selection && inRect(ed.selection, p)) {
      const pattern = extractPattern(ed.level, ed.selection)
      this.drag = { kind: 'move', start: p, sel: ed.selection, pattern, dup: e.altKey, dc: 0, dr: 0 }
      return
    }
    if (slot >= 0) { const d = startObjectDrag(ed, slot, p, e); if (d) this.drag = { kind: 'object', ...d }; return }
    this.drag = { kind: 'marquee', a: p, b: p }
    ed.selectObject(-1)
    ed.setSelection(null)
  },
  move(ed, p, e, dragging) {
    const d = this.drag
    if (!d) { ed.hoverObj = ed.layers.objects ? ed.renderer.objectAt(p.x, p.y) : -1; return }
    if (!dragging) return
    if (d.kind === 'marquee') { d.b = p; ed.setSelection(cellRect(ed.level, d.a, d.b)) }
    else if (d.kind === 'move') { d.dc = p.col - d.start.col; d.dr = p.row - d.start.row; ed.emit('hover', p) }
    else if (d.kind === 'object') moveObjectDrag(ed, d, p, e)
    else if (d.kind === 'handle') moveHandleDrag(ed, d, p)
    else if (d.kind === 'view') moveView(ed, d, p)
  },
  up(ed, p) {
    const d = this.drag
    this.drag = null
    if (!d) return
    if (d.kind === 'marquee') {
      if (d.a.col === d.b.col && d.a.row === d.b.row && Math.abs(d.a.x - p.x) < 3 && Math.abs(d.a.y - p.y) < 3) ed.setSelection(null)
      return
    }
    if (d.kind === 'move') {
      if (d.dc || d.dr) moveSelection(ed, d.sel, d.pattern, d.dc, d.dr, d.dup)
      return
    }
    ed.hist.commit()
  },
  cancel(ed) {
    const d = this.drag
    this.drag = null
    if (d && (d.kind === 'object' || d.kind === 'handle' || d.kind === 'view')) ed.hist.cancel()
  },
  overlay(ed, ctx, t) {
    const d = this.drag
    if (d?.kind === 'move' && (d.dc || d.dr)) {
      const col = d.sel.c0 + d.dc
      const row = d.sel.r0 + d.dr
      if (!d.dup) { ctx.save(); ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(t.x(d.sel.c0 * CELL_W), t.y(d.sel.r0 * CELL_H), d.sel.w * CELL_W * t.z, d.sel.h * CELL_H * t.z); ctx.restore() }
      drawPattern(ctx, t, ed.style, d.pattern, col, row, { alpha: 0.9 })
      ed.renderer.drawObjects(ctx, t, ed.tick, d.pattern.objects.map((ob) => ({ ...ob, x: ob.x + col * CELL_W, y: ob.y + row * CELL_H })), 0.9)
      ctx.save()
      ctx.setLineDash([5, 4])
      ctx.strokeStyle = '#fff'
      ctx.strokeRect(Math.round(t.x(col * CELL_W)) + 0.5, Math.round(t.y(row * CELL_H)) + 0.5, Math.round(d.sel.w * CELL_W * t.z), Math.round(d.sel.h * CELL_H * t.z))
      ctx.restore()
    }
    drawHandles(ed, ctx, t)
  },
}

const inRect = (r, p) => p.col >= r.c0 && p.col <= r.c1 && p.row >= r.r0 && p.row <= r.r1

/** moves (or duplicates) the selected cells and the objects in them by (dc, dr) cells: one step */
export function moveSelection(ed, sel, pattern, dc, dr, dup = false, label) {
  const L = ed.level
  const fl = ed.floating?.rect === sel && !dup ? ed.floating : null
  if (fl) pattern = fl.pattern
  const at = { c0: sel.c0 + dc, r0: sel.r0 + dr }
  let floating = null
  ed.run(label ?? (dup ? 'Duplicate selection' : 'Move selection'), () => {
    if (fl) {
      // put back what the floating content covered, then cover the new place
      ed.writeCells([...fl.under])
      fl.slots.forEach((slot) => {
        const o = L.objects[slot]
        if (!isEmptyObject(o)) ed.hist.setObject(slot, { ...o, x: o.x + dc * CELL_W, y: o.y + dr * CELL_H })
      })
      floating = { pattern, slots: fl.slots, under: underCells(L, pattern, at.c0, at.r0) }
      ed.writeCells(stampCells(L, pattern, at.c0, at.r0, null))
      return
    }
    if (!dup) {
      ed.writeCells(clearRectCells(L, sel))
      for (const i of objectsInRect(L, sel)) ed.hist.setObject(i, { objectId: 0xffff, x: 0, y: 0, extendHorizontal: 0, extendVertical: 0 })
    }
    const under = dup ? underCells(L, pattern, at.c0, at.r0) : null
    ed.writeCells(stampCells(L, pattern, at.c0, at.r0, null))
    const slots = []
    for (const ob of pattern.objects ?? []) {
      const slot = L.objects.findIndex(isEmptyObject)
      if (slot < 0) { ed.emit('objects-full'); break }
      ed.hist.setObject(slot, { ...ob, x: ob.x + at.c0 * CELL_W, y: ob.y + at.r0 * CELL_H })
      slots.push(slot)
    }
    if (dup) floating = { pattern, slots, under }
  }, label === 'Nudge' ? { coalesce: 'nudge' } : undefined)
  let rect = cellRect(L, { col: at.c0, row: at.r0 }, { col: sel.c1 + dc, row: sel.r1 + dr })
  if (rect.w !== sel.w || rect.h !== sel.h) rect = patternRect(pattern, at.c0, at.r0)
  ed.setSelection(rect, floating)
}

/** the map cells a pattern placed at (col, row) would cover: [[index, cell]] (to put them back) */
export function underCells(L, pattern, col, row) {
  const out = []
  for (let y = 0; y < pattern.h; y++) {
    for (let x = 0; x < pattern.w; x++) {
      if (!pattern.cells[y * pattern.w + x]) continue
      const c = col + x
      const r = row + y
      if (c < 0 || r < 0 || c >= L.cols || r >= L.rows) continue
      const i = r * L.cols + c
      out.push([i, L.terrain[i]])
    }
  }
  return out
}

// ---------------------------------------------------------------------------------- object

const object = {
  id: 'object', label: 'Object', key: 'O', icon: 'object',
  hint: 'Click to place the chosen object (snaps to the grid, Shift places freely) · drag objects to move them',
  cursor(ed, p) {
    if (this.drag) return 'grabbing'
    if (handleAt(ed, p)) return 'ew-resize'
    if (ed.renderer.objectAt(p.x, p.y) >= 0) return 'move'
    return ed.objectBrush != null ? 'copy' : 'default'
  },
  /** where a new object goes for the cursor: its picture centred on it, snapped */
  placeAt(ed, p, e) {
    const o = { objectId: ed.objectBrush, x: 0, y: 0, extendHorizontal: 0, extendVertical: 0 }
    const [bx, by, bw, bh] = ed.renderer.objectBox(o)
    const x = p.x - bx - Math.floor(bw / 2)
    const y = p.y - by - Math.floor(bh / 2)
    const free = e?.shiftKey || !ed.snap
    return { ...o, x: free ? x : snapX(x), y: free ? y : snapY(y) }
  },
  down(ed, p, e) {
    const hd = handleAt(ed, p)
    if (hd) { this.drag = { kind: 'handle', ...startHandleDrag(ed, hd, p) }; return }
    const slot = ed.renderer.objectAt(p.x, p.y)
    if (slot >= 0) { const d = startObjectDrag(ed, slot, p, e); if (d) this.drag = { kind: 'object', ...d }; return }
    if (ed.objectBrush == null) { ed.selectObject(-1); ed.emit('need-object'); return }
    ed.hist.begin(`Add ${OBJECT_TYPES[ed.style.objects[ed.objectBrush]?.type] ?? 'object'}`)
    const o = this.placeAt(ed, p, e)
    const s = ed.level.objects.findIndex(isEmptyObject)
    if (s < 0) { ed.hist.cancel(); ed.emit('objects-full'); return }
    ed.hist.setObject(s, o)
    ed.selectObject(s)
    this.drag = { kind: 'object', slot: s, start: p, ox: o.x, oy: o.y, moved: false }
  },
  move(ed, p, e, dragging) {
    const d = this.drag
    if (!d) { ed.hoverObj = ed.renderer.objectAt(p.x, p.y); ed.shiftDown = e.shiftKey; return }
    if (!dragging) return
    if (d.kind === 'handle') moveHandleDrag(ed, d, p)
    else moveObjectDrag(ed, d, p, e)
  },
  up(ed) { if (this.drag) { this.drag = null; ed.hist.commit() } },
  cancel(ed) { if (this.drag) { this.drag = null; ed.hist.cancel() } },
  overlay(ed, ctx, t) {
    drawHandles(ed, ctx, t)
    if (this.drag || !ed.hover || ed.objectBrush == null) return
    if (ed.hoverObj >= 0) return
    const o = this.placeAt(ed, ed.hover, { shiftKey: ed.shiftDown })
    ed.renderer.drawObjects(ctx, t, ed.tick, [o], 0.75)
    const [x, y, w, hh] = ed.renderer.objectBox(o)
    ctx.save()
    ctx.setLineDash([4, 3])
    ctx.strokeStyle = 'rgba(125,220,138,0.9)'
    ctx.strokeRect(Math.round(t.x(x)) + 0.5, Math.round(t.y(y)) + 0.5, Math.round(w * t.z), Math.round(hh * t.z))
    ctx.restore()
  },
}

// ------------------------------------------------------------------------------------- hand

const hand = {
  id: 'hand', label: 'Pan', key: 'H', icon: 'hand',
  hint: 'Drag to pan · also Space-drag, the middle button, the wheel or two fingers',
  cursor: 'grab',
}

export const TOOLS = { select, stamp, erase, rect, fill, eyedropper, object, hand }
export const TOOL_ORDER = ['select', 'stamp', 'erase', 'rect', 'fill', 'eyedropper', 'object', 'hand']
