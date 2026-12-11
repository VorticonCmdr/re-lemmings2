/**
 * The editor's level drawing. The terrain lives in one map-sized canvas that is updated cell
 * by cell (a 16x8 putImageData per changed cell), with a parallel solid-mask canvas; objects,
 * guides and tool feedback are drawn every paint in screen space by `drawOverlay` (crisp at any
 * zoom, animated objects for free). Objects are placed piece by piece where the game puts them
 * (ui/levelview.js objectPieces), repeat counts included.
 */
import { sceneCanvas } from '../ui/kit.js'
import { objectPieces, pieceIsInvisible } from '../ui/levelview.js'
import { isEmptyObject, VIEW_W, VIEW_H, viewRect, playableRect } from '../lib/levelmodel.js'
import { tileImages, tileIsBlank } from './assets.js'

const MASK_RGB = [255, 84, 84]

export class LevelRenderer {
  constructor() {
    this.canvas = sceneCanvas(1, 1)
    this.mask = sceneCanvas(1, 1)
    this.ctx = this.canvas.getContext('2d')
    this.mctx = this.mask.getContext('2d')
    this.layers = { bg: true, fg: true }
    this.graphics = new Map()
    this.boxes = new Map()
    this.blankCell = new ImageData(16, 8)
  }

  /** a new level and/or style: everything redrawn */
  setLevel(level, style) {
    if (style !== this.style) { this.graphics.clear(); this.maskImages = null }
    this.level = level
    this.style = style
    this.boxes.clear()
    const W = level.cols * 16
    const H = level.rows * 8
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W; this.canvas.height = H
      this.mask.width = W; this.mask.height = H
    }
    this.redrawAll()
  }

  get width() { return this.canvas.width }
  get height() { return this.canvas.height }

  maskImage(id) {
    if (!this.maskImages) this.maskImages = new Map()
    let img = this.maskImages.get(id)
    if (!img) {
      img = new ImageData(16, 8)
      const px = this.style.tiles[id]?.pixels
      if (px) for (let i = 0; i < 128; i++) if (px[i]) { img.data[i * 4] = MASK_RGB[0]; img.data[i * 4 + 1] = MASK_RGB[1]; img.data[i * 4 + 2] = MASK_RGB[2]; img.data[i * 4 + 3] = 255 }
      this.maskImages.set(id, img)
    }
    return img
  }

  drawCell(i) {
    const { level, style } = this
    const col = i % level.cols
    const row = (i - col) / level.cols
    if (row >= level.rows) return
    const c = level.terrain[i]
    const imgs = tileImages(style)
    const visible = c.background ? this.layers.bg : this.layers.fg
    const img = visible ? imgs[c.tile] : null
    this.ctx.putImageData(img ?? this.blankCell, col * 16, row * 8)
    this.mctx.putImageData(!c.background && style.tiles[c.tile] ? this.maskImage(c.tile) : this.blankCell, col * 16, row * 8)
  }

  redrawCells(indices) { for (const i of indices) this.drawCell(i) }

  redrawAll() {
    const n = this.level.cols * this.level.rows
    for (let i = 0; i < n; i++) this.drawCell(i)
  }

  setLayers(layers) {
    const changed = layers.bg !== this.layers.bg || layers.fg !== this.layers.fg
    this.layers = { ...layers }
    if (changed && this.level) this.redrawAll()
  }

  // ------------------------------------------------------------------------------------ objects

  /** the frames of one object subentry's picture: [{canvas, dx, dy}] (cached per style) */
  pieceGraphic(objectId, subIndex) {
    const key = `${objectId}:${subIndex}`
    let g = this.graphics.get(key)
    if (g) return g
    const sub = this.style.objects[objectId]?.subentries[subIndex]
    g = { frames: [] }
    if (sub && !pieceIsInvisible(sub)) {
      let anim = null
      try { anim = this.style.resolveObjectGraphics(sub) } catch { anim = null }
      if (anim) {
        g.frames = anim.frames.map((f) => {
          if (anim.kind === 'tile') {
            const c = sceneCanvas(anim.tilesWide * 16, anim.tilesHigh * 8)
            const cx = c.getContext('2d')
            const imgs = tileImages(this.style)
            f.forEach((tile, i) => {
              if (!tile) return
              const id = this.style.tiles.indexOf(tile)
              if (id < 0 || tileIsBlank(this.style, id)) return
              const t = sceneCanvas(16, 8)
              t.getContext('2d').putImageData(imgs[id], 0, 0)
              cx.drawImage(t, (i % anim.tilesWide) * 16, Math.floor(i / anim.tilesWide) * 8)
            })
            return { canvas: c, dx: 0, dy: 0 }
          }
          const s = f.sprite
          const c = sceneCanvas(s.width, s.height)
          const img = new ImageData(Math.max(1, s.width), Math.max(1, s.height))
          for (let i = 0; i < s.width * s.height; i++) {
            const v = s.pixels[i]
            if (!v) continue
            const col = this.style.palette[v] ?? [255, 0, 255]
            img.data[i * 4] = col[0]; img.data[i * 4 + 1] = col[1]; img.data[i * 4 + 2] = col[2]; img.data[i * 4 + 3] = 255
          }
          c.getContext('2d').putImageData(img, 0, 0)
          return { canvas: c, dx: f.xOffset, dy: f.yOffset }
        })
      }
    }
    this.graphics.set(key, g)
    return g
  }

  /** where the pieces of a placement are drawn: [{x, y, canvas, frames, n}] */
  placementPieces(o) {
    const def = this.style.objects[o.objectId]
    if (!def) return []
    return objectPieces(def, o).map((p) => ({ ...p, g: this.pieceGraphic(o.objectId, p.index), type: def.type }))
  }

  /** the bounding box of a placement in map pixels [x, y, w, h] (a 16x8 marker if it draws nothing) */
  objectBox(o) {
    const key = `${o.objectId}:${o.x}:${o.y}:${o.extendHorizontal}:${o.extendVertical}`
    const hit = this.boxes.get(key)
    if (hit) return hit
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity
    for (const p of this.placementPieces(o)) {
      const f = p.g.frames[0]
      if (!f) continue
      const fx = p.x + f.dx
      const fy = p.y + f.dy
      x0 = Math.min(x0, fx); y0 = Math.min(y0, fy); x1 = Math.max(x1, fx + f.canvas.width); y1 = Math.max(y1, fy + f.canvas.height)
    }
    const box = x0 === Infinity ? [o.x, o.y, 16, 8] : [x0, y0, x1 - x0, y1 - y0]
    if (this.boxes.size > 2000) this.boxes.clear()
    this.boxes.set(key, box)
    return box
  }

  /** the topmost object slot at a map pixel, or -1 */
  objectAt(x, y, level = this.level) {
    for (let i = level.objects.length - 1; i >= 0; i--) {
      const o = level.objects[i]
      if (isEmptyObject(o)) continue
      const [bx, by, bw, bh] = this.objectBox(o)
      if (x >= bx && y >= by && x < bx + bw && y < by + bh) return i
    }
    return -1
  }

  /** draws placements (all, or `list`) at animation tick `tick`; alpha for ghosts */
  drawObjects(ctx, t, tick, list = this.level.objects, alpha = 1) {
    ctx.save()
    ctx.imageSmoothingEnabled = false
    ctx.globalAlpha = alpha
    for (const o of list) {
      if (isEmptyObject(o)) continue
      for (const p of this.placementPieces(o)) {
        const n = p.g.frames.length
        if (!n) continue
        // the game stamps water pieces with successive frames (PieceFrameMode, type 6)
        const f = p.g.frames[(tick + (p.type === 6 ? p.n + 1 : 0)) % n]
        ctx.drawImage(f.canvas, t.x(p.x + f.dx), t.y(p.y + f.dy), f.canvas.width * t.z, f.canvas.height * t.z)
      }
    }
    ctx.restore()
  }
}

/** draws a cell-pattern ghost (stamp preview) */
export function drawPattern(ctx, t, style, pattern, col, row, { alpha = 0.7, paint } = {}) {
  const imgs = tileImages(style)
  ctx.save()
  ctx.imageSmoothingEnabled = false
  ctx.globalAlpha = alpha
  const tmp = drawPattern.tmp ??= sceneCanvas(16, 8)
  const tctx = tmp.getContext('2d')
  for (let y = 0; y < pattern.h; y++) {
    for (let x = 0; x < pattern.w; x++) {
      const pc = pattern.cells[y * pattern.w + x]
      if (!pc) continue
      const img = imgs[pc.word1 & 0x3ff]
      if (!img) continue
      tctx.putImageData(img, 0, 0)
      const sx = t.x((col + x) * 16)
      const sy = t.y((row + y) * 8)
      ctx.drawImage(tmp, sx, sy, 16 * t.z, 8 * t.z)
      const bg = paint ? paint.background : (pc.flags & 0x4000)
      if (bg) { ctx.fillStyle = 'rgba(17,18,22,0.35)'; ctx.fillRect(sx, sy, 16 * t.z, 8 * t.z) }
    }
  }
  ctx.restore()
}

/** a diagonal hatch over steel cells (visible part of the map only) */
export function drawSteel(ctx, t, level, vw, vh) {
  const c0 = Math.max(0, Math.floor(-t.x(0) / (16 * t.z)))
  const r0 = Math.max(0, Math.floor(-t.y(0) / (8 * t.z)))
  const c1 = Math.min(level.cols - 1, Math.ceil((vw - t.x(0)) / (16 * t.z)))
  const r1 = Math.min(level.rows - 1, Math.ceil((vh - t.y(0)) / (8 * t.z)))
  ctx.save()
  ctx.beginPath()
  let any = false
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const cell = level.terrain[r * level.cols + c]
      if (!cell.steel || cell.background) continue
      any = true
      ctx.rect(t.x(c * 16), t.y(r * 8), 16 * t.z, 8 * t.z)
    }
  }
  if (any) {
    ctx.clip()
    ctx.strokeStyle = 'rgba(190, 205, 230, 0.75)'
    ctx.lineWidth = Math.max(1, t.z * 0.6)
    ctx.beginPath()
    const step = Math.max(4, 4 * t.z)
    const x0 = t.x(c0 * 16)
    const y0 = t.y(r0 * 8)
    const x1 = t.x((c1 + 1) * 16)
    const y1 = t.y((r1 + 1) * 8)
    for (let d = x0 - (y1 - y0); d < x1; d += step) { ctx.moveTo(d, y1); ctx.lineTo(d + (y1 - y0), y0) }
    ctx.stroke()
  }
  ctx.restore()
}

/** the cell grid (16x8; every 2nd line stronger: 32x16) */
export function drawGrid(ctx, t, level, vw, vh) {
  if (t.z < 1.5) return
  const W = level.cols * 16
  const H = level.rows * 8
  ctx.save()
  ctx.lineWidth = 1
  const xs = Math.max(0, Math.floor(-t.x(0) / (16 * t.z)))
  const xe = Math.min(level.cols, Math.ceil((vw - t.x(0)) / (16 * t.z)))
  const ys = Math.max(0, Math.floor(-t.y(0) / (8 * t.z)))
  const ye = Math.min(level.rows, Math.ceil((vh - t.y(0)) / (8 * t.z)))
  for (const strong of [false, true]) {
    ctx.beginPath()
    ctx.strokeStyle = strong ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.07)'
    for (let c = xs; c <= xe; c++) { if ((c % 4 === 0) !== strong) continue; const x = Math.round(t.x(c * 16)) + 0.5; ctx.moveTo(x, t.y(0)); ctx.lineTo(x, t.y(H)) }
    for (let r = ys; r <= ye; r++) { if ((r % 4 === 0) !== strong) continue; const y = Math.round(t.y(r * 8)) + 0.5; ctx.moveTo(t.x(0), y); ctx.lineTo(t.x(W), y) }
    ctx.stroke()
  }
  ctx.restore()
}

/** shading outside a rect (map pixels), inside the map */
export function shadeOutside(ctx, t, level, [x, y, w, hh], fill) {
  const W = level.cols * 16
  const H = level.rows * 8
  ctx.save()
  ctx.fillStyle = fill
  ctx.beginPath()
  ctx.rect(t.x(0), t.y(0), W * t.z, H * t.z)
  ctx.rect(t.x(x + w), t.y(y), -w * t.z, hh * t.z)
  ctx.fill('evenodd')
  ctx.restore()
}

/** the map margins the game never shows: column 0, the last column and rows 0-1 */
export function hiddenMargins(level) {
  return { left: 16, right: 16, top: 16, bottom: 0, inner: [16, 16, level.cols * 16 - 32, level.rows * 8 - 16] }
}

/** a dashed labelled rectangle (start view etc.) */
export function drawFrame(ctx, t, [x, y, w, hh], { color, label, dash = [6, 4], fill } = {}) {
  const sx = Math.round(t.x(x)) + 0.5
  const sy = Math.round(t.y(y)) + 0.5
  const sw = Math.round(w * t.z)
  const sh = Math.round(hh * t.z)
  ctx.save()
  if (fill) { ctx.fillStyle = fill; ctx.fillRect(sx, sy, sw, sh) }
  ctx.setLineDash(dash)
  ctx.lineWidth = 1.5
  ctx.strokeStyle = 'rgba(0,0,0,0.6)'
  ctx.strokeRect(sx + 1, sy + 1, sw, sh)
  ctx.strokeStyle = color
  ctx.strokeRect(sx, sy, sw, sh)
  ctx.setLineDash([])
  if (label) {
    ctx.font = '600 11px ui-sans-serif, -apple-system, system-ui, sans-serif'
    const tw = ctx.measureText(label).width + 10
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.roundRect?.(sx, sy - 18, tw, 16, 4)
    if (!ctx.roundRect) ctx.rect(sx, sy - 18, tw, 16)
    ctx.fill()
    ctx.fillStyle = '#0b0c0f'
    ctx.fillText(label, sx + 5, sy - 6)
  }
  ctx.restore()
}

export { VIEW_W, VIEW_H, viewRect, playableRect }
