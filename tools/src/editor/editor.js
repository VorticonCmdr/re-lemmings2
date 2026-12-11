/**
 * The editor workspace's core: the open document, its History, the map canvas (Viewport +
 * LevelRenderer), the current tool / brush / selection, autosave and validation. The panels
 * (palette.js, panel.js) and the chrome (workspace.js) listen to its events:
 *   'level'    the level changed (any edit, undo, redo)
 *   'style'    a new style was loaded (tribe changed)
 *   'tool' 'brush' 'paint' 'selection' 'hover' 'layers' 'problems' 'deep' 'saved' 'zoom'
 */
import { Viewport, toast } from '../ui/kit.js'
import { serializeLevel } from '../lib/level.js'
import { validateLevel, isEmptyObject, viewRect, playableRect, fullScrollMax, CELL_W, CELL_H, OBJECT_TYPES } from '../lib/levelmodel.js'
import { History } from './history.js'
import { LevelRenderer, drawPattern, drawSteel, drawGrid, shadeOutside, drawFrame } from './render.js'
import { loadStyle, tileIsBlank } from './assets.js'
import { makeRecord, putDoc, backup, clearBackup } from './docstore.js'
import { DeepCheck } from './deepcheck.js'
import { TOOLS } from './tools.js'
import { slotLabel } from './slots.js'
import { refreshTestOverride } from './exporter.js'

const LAYERS_KEY = 'l2-editor-layers'
const PREFS_KEY = 'l2-editor-prefs'
export const DEFAULT_LAYERS = { bg: true, fg: true, objects: true, mask: false, steel: true, grid: true, view: true, limits: true, outside: true }
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export class Editor {
  /**
   * @param {HTMLElement} viewportEl
   * @param {object} record  docstore record
   * @param {object} level   parsed level
   * @param {object} style   parsed style of level.style
   */
  constructor(viewportEl, record, level, style) {
    this.listeners = new Map()
    this.record = record
    this.doc = { level }
    style.styleIndex = level.style
    this.style = style
    this.hist = new History(this.doc)
    this.renderer = new LevelRenderer()
    this.renderer.setLevel(level, style)
    this.layers = { ...DEFAULT_LAYERS, ...readJson(LAYERS_KEY, {}) }
    this.renderer.setLayers(this.layers)
    const prefs = readJson(PREFS_KEY, {})
    this.toolId = 'stamp'
    this.prevTool = 'stamp'
    this.paint = { background: false, steel: false }
    this.eraseSize = prefs.eraseSize ?? 1
    this.snap = true
    this.brush = null
    this.objectBrush = null
    this.selection = null
    this.objSel = -1
    this.hover = null
    this.hoverObj = -1
    this.highlightObj = -1
    this.tick = 0
    this.problems = []
    this.deep = { status: 'idle' }
    this.saveState = 'saved'

    this.vp = new Viewport(viewportEl, { onZoom: (z) => this.emit('zoom', z) })
    this.vp.showGrid = false
    this.vp.checker = false
    this.scene = {
      canvas: this.renderer.canvas,
      opaque: true,
      background: skyColour(style),
      fit: 'all',
      maxFit: 6,
      freePan: 96,
      padLeft: 72,
      tool: this.toolHook(),
      overlay: (ctx, t) => this.drawOverlay(ctx, t),
    }
    this.vp.setScene(this.scene)

    this.hist.onChange((change, kind) => this.changed(change, kind))
    this.deepCheck = new DeepCheck((r) => { this.deep = r; this.emit('deep', r); this.emit('problems', this.allProblems()) })
    this.validate()
    // documents made outside the editor (New, Open, Import, #edit) have no thumbnail yet
    if (!this.record.thumb) this.thumbTimer = setTimeout(() => this.updateThumb(), 600)
    this.deepCheck.request(serializeLevel(this.level), this.slot)
    this.startTicker()
  }

  get level() { return this.doc.level }
  get slot() { return this.record.slot ?? 0 }
  get tool() { return TOOLS[this.toolId] }

  on(ev, fn) { if (!this.listeners.has(ev)) this.listeners.set(ev, new Set()); this.listeners.get(ev).add(fn); return () => this.listeners.get(ev).delete(fn) }
  emit(ev, ...a) { for (const fn of this.listeners.get(ev) ?? []) fn(...a) }

  dispose() {
    this.disposed = true
    clearTimeout(this.saveTimer)
    clearTimeout(this.thumbTimer)
    this.deepCheck.dispose()
    this.flushSave()
  }

  // ------------------------------------------------------------------------------- changes

  /** writes cells inside the open History step and redraws them at once */
  writeCells(pairs) {
    for (const [i, cell] of pairs) {
      this.hist.setCell(i, cell)
      this.renderer.drawCell(i)
    }
    if (pairs.length) this.vp.redraw()
  }

  /** a one-step edit: run('Label', () => ...) */
  run(label, fn, opts) { return this.hist.run(label, fn, opts) }

  async changed(change, kind) {
    if (kind === 'undo' || kind === 'redo') this.floating = null
    if (change.level) {
      const lvl = this.level
      if (lvl.style !== this.style.styleIndex) await this.useStyle(lvl.style)
      this.renderer.setLevel(lvl, this.style)
      if (this.selection) this.selection = null
    } else if (kind !== 'commit') {
      // commit: the cells were drawn while editing; undo / redo / cancel: draw what changed back
      for (const i of change.cells.keys()) this.renderer.drawCell(i)
    }
    if (change.fields.has('style') && this.level.style !== this.style.styleIndex) {
      await this.useStyle(this.level.style)
      this.renderer.setLevel(this.level, this.style)
    }
    if (this.objSel >= 0 && isEmptyObject(this.level.objects[this.objSel])) this.selectObject(-1)
    this.vp.redraw()
    this.emit('level', change, kind)
    if (kind === 'cancel') return
    this.dirty()
  }

  async useStyle(index) {
    const style = await loadStyle(index)
    style.styleIndex = index
    this.style = style
    this.scene.background = skyColour(style)
    this.vp.redraw()
    this.brush = null
    this.objectBrush = null
    this.emit('style', style)
    this.emit('brush')
  }

  dirty() {
    this.saveState = 'saving'
    this.emit('saved', this.saveState)
    this.record = makeRecord(this.level, { base: this.record })
    backup(this.record)
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.flushSave(), 450)
    clearTimeout(this.thumbTimer)
    this.thumbTimer = setTimeout(() => this.updateThumb(), 2500)
    this.validate()
    this.deepCheck.request(this.record.bytes, this.slot)
  }

  async flushSave() {
    clearTimeout(this.saveTimer)
    if (this.saveState !== 'saving') return
    try {
      const rec = this.record
      await putDoc(rec)
      if (this.record === rec) clearBackup(rec.id) // the backup only covers writes that did not land
      this.saveError = null
      this.saveState = 'saved'
      refreshTestOverride(this)
    } catch (err) {
      this.saveError = err
      this.saveState = 'error'
      toast(`Could not save to this browser's storage: ${err.message}. A backup copy is kept.`, { error: true })
    }
    this.emit('saved', this.saveState)
  }

  /** document metadata change (slot): saved, not an undo step */
  setSlot(slot) {
    this.record = { ...this.record, slot, modified: Date.now() }
    this.saveState = 'saving'
    backup(this.record)
    this.flushSave()
    this.deepCheck.request(this.record.bytes, slot)
    this.emit('slot', slot)
  }

  async updateThumb() {
    if (this.disposed) return
    try {
      const blob = await levelThumbBlob(this.renderer, this.level)
      this.record = { ...this.record, thumb: blob }
      await putDoc(this.record)
    } catch { /* thumbnails are a nicety */ }
  }

  // ------------------------------------------------------------------------------ validation

  validate() {
    const out = validateLevel(this.level, this.style)
    this.level.objects.forEach((o, i) => {
      if (isEmptyObject(o)) return
      if (o.x % CELL_W || o.y % CELL_H) out.push({ severity: 'warning', code: 'grid', message: `Object slot ${i} is off the 16×8 grid (every shipped level places objects on it)`, object: i })
    })
    this.problems = out
    this.emit('problems', this.allProblems())
  }

  /** validateLevel's findings plus the game's own setup result */
  allProblems() {
    const out = [...this.problems]
    if (this.deep.status === 'error') out.unshift({ severity: this.deep.game ? 'error' : 'warning', code: 'game', message: this.deep.game ? `The game's setup fails: ${this.deep.message}` : this.deep.message })
    return out
  }

  // ------------------------------------------------------------------------------------ tools

  setTool(id) {
    if (!TOOLS[id] || id === this.toolId) return
    this.tool.cancel?.(this)
    if (this.toolId !== 'eyedropper') this.prevTool = this.toolId
    this.toolId = id
    this.scene.dragPans = id === 'hand'
    this.vp.updateCursor()
    this.vp.redraw()
    this.emit('tool', id)
  }

  /** the brush: a cell pattern from the palette, a stamp or the clipboard */
  setBrush(brush) {
    this.brush = brush
    if (brush && !['stamp', 'rect', 'fill'].includes(this.toolId)) this.setTool('stamp')
    this.vp.redraw()
    this.emit('brush', brush)
  }

  setObjectBrush(objectId) {
    this.objectBrush = objectId
    this.setTool('object')
    this.vp.redraw()
    this.emit('brush')
  }

  setPaint(patch) {
    this.paint = { ...this.paint, ...patch }
    if (this.paint.background) this.paint.steel = false
    this.vp.redraw()
    this.emit('paint', this.paint)
  }

  setEraseSize(n) {
    this.eraseSize = Math.max(1, Math.min(8, n))
    writeJson(PREFS_KEY, { ...readJson(PREFS_KEY, {}), eraseSize: this.eraseSize })
    this.vp.redraw()
    this.emit('paint', this.paint)
  }

  setLayers(patch) {
    this.layers = { ...this.layers, ...patch }
    writeJson(LAYERS_KEY, this.layers)
    this.renderer.setLayers(this.layers)
    this.vp.redraw()
    this.emit('layers', this.layers)
  }

  /** `floating`: pasted or duplicated content that moves without taking the map under it along */
  setSelection(rect, floating = null) {
    this.selection = rect
    this.floating = rect && floating ? { ...floating, rect } : null
    if (rect) this.objSel = -1
    this.vp.redraw()
    this.emit('selection')
  }

  selectObject(slot) {
    this.objSel = slot
    if (slot >= 0) this.selection = null
    this.vp.redraw()
    this.emit('selection')
  }

  /** scene coordinates -> {x, y, col, row, fx, fy} */
  point(sx, sy) {
    const x = Math.floor(sx)
    const y = Math.floor(sy)
    return { x, y, col: Math.floor(sx / CELL_W), row: Math.floor(sy / CELL_H), fx: sx, fy: sy }
  }

  inMap(p) { return p.col >= 0 && p.row >= 0 && p.col < this.level.cols && p.row < this.level.rows }

  toolHook() {
    const ed = this
    return {
      down(sx, sy, e) { ed.pointerDown = true; ed.tool.down?.(ed, ed.point(sx, sy), e) },
      move(sx, sy, e) {
        const p = ed.point(sx, sy)
        const prev = ed.hover
        ed.hover = p
        if (!prev || prev.x !== p.x || prev.y !== p.y) ed.emit('hover', p)
        ed.tool.move?.(ed, p, e, !!(e.buttons & 1) && ed.pointerDown)
        ed.vp.redraw()
      },
      up(sx, sy, e) { ed.pointerDown = false; ed.tool.up?.(ed, ed.point(sx, sy), e) },
      cancel() { ed.pointerDown = false; ed.tool.cancel?.(ed) },
      leave() { ed.hover = null; ed.emit('hover', null); ed.vp.redraw() },
      get cursor() { return (sx, sy) => (typeof ed.tool.cursor === 'function' ? ed.tool.cursor(ed, ed.point(sx, sy)) : ed.tool.cursor ?? 'crosshair') },
    }
  }

  // ---------------------------------------------------------------------------------- drawing

  startTicker() {
    let last = 0
    const loop = (now) => {
      if (this.disposed) return
      requestAnimationFrame(loop)
      if (now - last < 1000 / 12 || document.hidden) return
      last = now
      if (reducedMotion()) return
      this.tick++
      if (this.layers.objects && this.level.objects.some((o) => !isEmptyObject(o))) this.vp.redraw()
      this.emit('tick', this.tick)
    }
    requestAnimationFrame(loop)
  }

  drawOverlay(ctx, t) {
    const { level, layers } = this
    const vw = this.vp.vw
    const vh = this.vp.vh
    const W = level.cols * CELL_W
    const H = level.rows * CELL_H
    if (layers.mask) {
      ctx.save()
      ctx.globalAlpha = 0.55
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(this.renderer.mask, t.x(0), t.y(0), W * t.z, H * t.z)
      ctx.restore()
    }
    if (layers.grid) drawGrid(ctx, t, level, vw, vh)
    if (layers.objects) this.renderer.drawObjects(ctx, t, this.tick)
    if (layers.steel) drawSteel(ctx, t, level, vw, vh)
    if (layers.outside) shadeOutside(ctx, t, level, [16, 16, W - 32, H - 16], 'rgba(10,11,14,0.6)')
    if (layers.limits) {
      const r = playableRect(level)
      shadeOutside(ctx, t, level, [r.x, r.y, r.w, r.h], 'rgba(40,10,10,0.35)')
      drawFrame(ctx, t, [r.x, r.y, r.w, r.h], { color: 'rgba(242,197,98,0.85)', dash: [2, 3] })
    }
    if (layers.view) {
      const v = viewRect(level)
      drawFrame(ctx, t, [v.x, v.y, v.w, v.h], { color: '#79b0ff', label: 'Start view' })
    }
    // map border
    ctx.save()
    ctx.strokeStyle = 'rgba(255,255,255,0.18)'
    ctx.strokeRect(Math.round(t.x(0)) - 0.5, Math.round(t.y(0)) - 0.5, Math.round(W * t.z) + 1, Math.round(H * t.z) + 1)
    ctx.restore()
    // object hover / selection
    const box = (slot, color, width) => {
      const o = level.objects[slot]
      if (!o || isEmptyObject(o)) return
      const [x, y, w, hh] = this.renderer.objectBox(o)
      ctx.save()
      ctx.lineWidth = width
      ctx.strokeStyle = 'rgba(0,0,0,0.7)'
      ctx.strokeRect(Math.round(t.x(x)) - 1.5, Math.round(t.y(y)) - 1.5, Math.round(w * t.z) + 3, Math.round(hh * t.z) + 3)
      ctx.strokeStyle = color
      ctx.strokeRect(Math.round(t.x(x)) - 0.5, Math.round(t.y(y)) - 0.5, Math.round(w * t.z) + 1, Math.round(hh * t.z) + 1)
      ctx.restore()
    }
    if (this.highlightObj >= 0) box(this.highlightObj, '#79b0ff', 2)
    if (this.hoverObj >= 0 && this.hoverObj !== this.objSel) box(this.hoverObj, 'rgba(255,255,255,0.85)', 1)
    if (this.objSel >= 0) box(this.objSel, '#7ddc8a', 2)
    if (this.selection) drawSelection(ctx, t, this.selection, this.tick)
    this.tool.overlay?.(this, ctx, t)
  }

  /** the brush ghost at the hover cell (stamp-like tools) */
  ghostAt(ctx, t, pattern, col, row, paint) {
    drawPattern(ctx, t, this.style, pattern, col, row, { paint, alpha: 0.75 })
    ctx.save()
    ctx.strokeStyle = 'rgba(125,220,138,0.9)'
    ctx.lineWidth = 1
    ctx.setLineDash([4, 3])
    ctx.strokeRect(Math.round(t.x(col * CELL_W)) + 0.5, Math.round(t.y(row * CELL_H)) + 0.5, Math.round(pattern.w * CELL_W * t.z), Math.round(pattern.h * CELL_H * t.z))
    ctx.restore()
  }

  /** a cell's description for the status bar */
  describeCell(col, row) {
    const c = this.level.terrain[row * this.level.cols + col]
    if (!c) return ''
    if (tileIsBlank(this.style, c.tile)) return c.flags ? `empty (flags ${c.flags.toString(16)})` : 'empty'
    return `tile ${c.tile} · ${c.background ? 'background' : c.steel ? 'steel' : 'foreground'}`
  }

  /** an object slot's label */
  objectLabel(slot) {
    const o = this.level.objects[slot]
    const def = this.style.objects[o?.objectId]
    return def ? `${OBJECT_TYPES[def.type] ?? `Type ${def.type}`}` : `Object ${o?.objectId}`
  }

  /** scrolls the canvas to a map rect */
  reveal(rect) {
    this.vp.reveal(rect)
  }

  /** the scroll position whose 320x160 view is centred on the canvas centre (snapped and clamped) */
  viewAtCanvasCentre() {
    const [cx, cy] = this.vp.toScene(this.vp.vw / 2, this.vp.vh / 2)
    const max = fullScrollMax(this.level.tileArrangementCode)
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
    const x = clamp(Math.round((cx - 16 - 160) / 16) * 16, this.level.xScreenCutoff, Math.min(max.x, this.level.xScreenExtension))
    const y = clamp(Math.round((cy - 16 - 80) / 8) * 8, this.level.yScreenCutoff, Math.min(max.y, this.level.yScreenExtension))
    return { x, y }
  }

  slotName() { return slotLabel(this.slot) }
}

/** marching-ants cell selection */
function drawSelection(ctx, t, s, tick) {
  const x = Math.round(t.x(s.c0 * CELL_W)) + 0.5
  const y = Math.round(t.y(s.r0 * CELL_H)) + 0.5
  const w = Math.round(s.w * CELL_W * t.z)
  const hh = Math.round(s.h * CELL_H * t.z)
  ctx.save()
  ctx.fillStyle = 'rgba(125,220,138,0.08)'
  ctx.fillRect(x, y, w, hh)
  ctx.lineWidth = 1
  ctx.strokeStyle = '#000'
  ctx.strokeRect(x, y, w, hh)
  ctx.setLineDash([5, 4])
  ctx.lineDashOffset = -(tick % 9)
  ctx.strokeStyle = '#fff'
  ctx.strokeRect(x, y, w, hh)
  ctx.restore()
}

/** a PNG thumbnail of the level (terrain + objects), 320 px wide */
export async function levelThumbBlob(renderer, level, width = 320) {
  const W = level.cols * CELL_W
  const H = level.rows * CELL_H
  const z = width / W
  const c = document.createElement('canvas')
  c.width = width
  c.height = Math.max(1, Math.round(H * z))
  const g = c.getContext('2d')
  g.fillStyle = skyColour(renderer.style)
  g.fillRect(0, 0, c.width, c.height)
  g.imageSmoothingEnabled = true
  g.imageSmoothingQuality = 'high'
  g.drawImage(renderer.canvas, 0, 0, c.width, c.height)
  renderer.drawObjects(g, { x: (v) => v * z, y: (v) => v * z, z }, 0, level.objects)
  return new Promise((resolve) => c.toBlob(resolve, 'image/png'))
}

function readJson(k, d) { try { return JSON.parse(localStorage.getItem(k) ?? 'null') ?? d } catch { return d } }
function writeJson(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* ignore */ } }

/** palette index 0: what the game shows where no tile has a pixel (the level's sky) */
function skyColour(style) {
  const [r, g, b] = style?.palette?.[0] ?? [0, 0, 0]
  return `rgb(${r}, ${g}, ${b})`
}
