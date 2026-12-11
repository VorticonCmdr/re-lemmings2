/**
 * Level drawing shared by the inspector's Levels tab (ui/app.js) and the level editor
 * (editor/): objects as a level shows them, the whole level as an image, a cell's kind, and a
 * palette swatch grid. Plus `objectPieces`, where the game itself puts an object's pieces
 * (L2.RKO CreateObjectList with the placement's repeat counts), which the editor draws.
 */
import { Framebuffer } from '../game/engine/framebuffer.js'
import { h, sceneCanvas, hex, copyText } from './kit.js'

/**
 * An object as the game builds it: its pieces where L2.RKO BuildObjectInstance puts them
 * (`objectPieces`: relative positions and repeats, for `placement`'s repeat counts; default none),
 * every animation frame. Pieces the game draws nothing for (map-flag cells, graphics word 8000h)
 * are skipped unless `withInvisible`: their graphics index would show an unrelated picture.
 * Returns { frames, width, height, x0, y0 } with (x0, y0) the top-left relative to the object.
 */
export function objectFrames(style, obj, maxFrames = 64, { placement, withInvisible = false } = {}) {
  const parts = []
  const graphics = new Map()
  const pieces = objectPieces(obj, { x: 0, y: 0, extendHorizontal: placement?.extendHorizontal ?? 0, extendVertical: placement?.extendVertical ?? 0 })
  for (const piece of pieces) {
    const sub = piece.sub
    if (!withInvisible && pieceIsInvisible(sub)) continue
    if (!graphics.has(piece.index)) {
      let anim = null
      try { anim = style.resolveObjectGraphics(sub) } catch { /* unresolved: nothing drawn */ }
      graphics.set(piece.index, anim)
    }
    const anim = graphics.get(piece.index)
    if (!anim) continue
    const frames = anim.frames.map((f) => {
      if (anim.kind === 'tile') {
        const w = anim.tilesWide * 16
        const hh = anim.tilesHigh * 8
        const px = new Uint8Array(w * hh)
        f.forEach((tile, i) => {
          if (!tile) return
          const tx = (i % anim.tilesWide) * 16
          const ty = Math.floor(i / anim.tilesWide) * 8
          for (let y = 0; y < 8; y++) for (let x = 0; x < 16; x++) { const v = tile.pixels[y * 16 + x]; if (v) px[(ty + y) * w + tx + x] = v }
        })
        return { x: piece.x, y: piece.y, width: w, height: hh, pixels: px }
      }
      return { x: piece.x + f.xOffset, y: piece.y + f.yOffset, width: f.sprite.width, height: f.sprite.height, pixels: f.sprite.pixels }
    })
    if (frames.length) parts.push(frames)
  }
  if (!parts.length) return { frames: [], width: 0, height: 0, x0: 0, y0: 0 }
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity
  for (const p of parts) for (const f of p) { x0 = Math.min(x0, f.x); y0 = Math.min(y0, f.y); x1 = Math.max(x1, f.x + f.width); y1 = Math.max(y1, f.y + f.height) }
  const w = x1 - x0
  const hh = y1 - y0
  const n = Math.min(maxFrames, Math.max(...parts.map((p) => p.length)))
  const frames = []
  for (let t = 0; t < n; t++) {
    const px = new Uint8Array(w * hh)
    for (const p of parts) {
      const f = p[t % p.length]
      for (let y = 0; y < f.height; y++) for (let x = 0; x < f.width; x++) { const v = f.pixels[y * f.width + x]; if (v) px[(f.y - y0 + y) * w + (f.x - x0 + x)] = v }
    }
    frames.push({ width: w, height: hh, pixels: px })
  }
  return { frames, width: w, height: hh, x0, y0 }
}

const s16 = (v) => (v << 16) >> 16

/**
 * Where the game puts an object's pieces: L2.RKO BuildObjectInstance / EmitObjectRowRepeatX
 * (l2/objects.js), with the placement's repeat counts (extendHorizontal = ObjRepX,
 * extendVertical = ObjRepY: a repeating piece is emitted count + 1 times). A subentry's first
 * word: 1000h repeat down, 2000h repeat across, 4000h y relative to the previous piece, 8000h x
 * relative; its graphics word: 2000h a sprite (not stamped into the map), 8000h a single map cell
 * with no picture of its own.
 * @returns {Array<{sub, index: number, x: number, y: number, n: number}>} map pixel positions
 *   (`index` = subentry index, `n` = the piece's running number in the object)
 */
export function objectPieces(def, placement) {
  const out = []
  const repX = placement.extendHorizontal & 0xffff
  const repY = placement.extendVertical & 0xffff
  let objX = 0
  let objY = 0
  const emit = (sub, index, cx, dy) => {
    objX = s16(cx)
    objY = s16(dy)
    out.push({ sub, index, x: s16(cx + placement.x), y: s16(dy + placement.y), n: out.length })
  }
  const rowRepeatX = (sub, index, bx, cx, dy) => {
    if (!(bx & 0x2000)) {
      if (bx & 0x8000) cx = s16(cx + objX)
      emit(sub, index, cx, dy)
      return
    }
    let di = objX
    let bp = repX
    let guard = 0
    do {
      if (bx & 0x8000) di = s16(di + cx)
      emit(sub, index, di, dy)
      bp = (bp - 1) & 0xffff
    } while (!(bp & 0x8000) && ++guard < 512)
  }
  def.subentries.forEach((sub, index) => {
    const bx = (sub.interactionType | (sub.bitfield1 << 8)) & 0xffff
    const cx = sub.x
    let dy = sub.y
    if (!(bx & 0x1000)) {
      if (bx & 0x4000) dy = s16(dy + objY)
      rowRepeatX(sub, index, bx, cx, dy)
    } else {
      let bp = repY
      let di = objY
      let guard = 0
      do {
        const keepX = objX
        rowRepeatX(sub, index, bx, cx, di)
        objX = keepX
        if (bx & 0x4000) di = s16(di + dy)
        bp = (bp - 1) & 0xffff
      } while (!(bp & 0x8000) && ++guard < 512)
      objY = di
    }
  })
  return out
}

/** true when a subentry draws nothing of its own (a map-flag cell: graphics word 8000h) */
export const pieceIsInvisible = (sub) => (sub.bitfield3 & 0x80) !== 0

/**
 * The level as an image, with object boxes for hit-testing.
 * @param {object} layers  { bg, fg, objects, mask } (booleans)
 */
export function renderLevel(level, style, layers = { bg: true, fg: true, objects: true, mask: false }) {
  const cols = level.terrainStride
  const rows = level.rows ?? Math.floor(level.terrain.length / cols)
  const W = cols * 16
  const H = rows * 8
  const fb = new Framebuffer(W, H)
  fb.setPalette(style.palette)
  const mask = new Uint8Array(W * H)
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const e = level.terrain[row * cols + col]
      const fg = !e.background
      const bg = e.background
      if ((!fg || !layers.fg) && (!bg || !layers.bg)) continue
      const tile = style.tiles[e.tile]
      if (!tile) continue
      fb.stampPixels(tile.pixels, 16, 8, col * 16, row * 8)
      if (fg) for (let y = 0; y < 8; y++) for (let x = 0; x < 16; x++) if (tile.pixels[y * 16 + x]) mask[(row * 8 + y) * W + col * 16 + x] = 1
    }
  }
  const boxes = []
  level.objects.forEach((o, idx) => {
    if (o.objectId === 0xffff) return
    const obj = style.objects[o.objectId]
    if (!obj) return
    const of = objectFrames(style, obj, 1, { placement: o })
    if (!of.frames.length) return
    const x = o.x + of.x0
    const y = o.y + of.y0
    if (layers.objects) fb.stampPixels(of.frames[0].pixels, of.width, of.height, x, y)
    boxes.push({ idx, o, obj, rect: [x, y, of.width, of.height] })
  })
  const c = sceneCanvas(W, H)
  const img = fb.toImageData(0, 0, W, H)
  const id = new ImageData(img.data, W, H)
  if (layers.mask) for (let i = 0; i < W * H; i++) { const o = i * 4; if (mask[i]) { id.data[o] = id.data[o] * 0.35 + 255 * 0.65; id.data[o + 1] = id.data[o + 1] * 0.35 + 80 * 0.65; id.data[o + 2] = id.data[o + 2] * 0.35 + 80 * 0.65; id.data[o + 3] = 255 } }
  c.getContext('2d').putImageData(id, 0, 0)
  return { canvas: c, boxes, cols, rows, W, H }
}

/** 'foreground' | 'background' | 'steel' | 'empty' (no tile, or a tile without pixels) */
export function cellKind(e, style) {
  const tile = style.tiles[e.tile]
  if (!tile || !tile.pixels.some((v) => v)) return 'empty'
  return e.background ? 'background' : e.steel ? 'steel' : 'foreground'
}

/** a grid of colour swatches; click copies the colour (or calls onPick(i, rgb)) */
export function paletteGrid(palette, { used, onPick } = {}) {
  const grid = h('div.palette-grid')
  palette.forEach((c, i) => {
    if (!c) return
    const css = `rgb(${c[0]},${c[1]},${c[2]})`
    const hexc = `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`
    const sw = h('div', { style: { background: css }, title: `#${i} (0x${hex(i)})  ${hexc}${used && !used.has(i) ? '  (unused)' : ''}`, class: used && !used.has(i) ? 'unused' : '' })
    sw.addEventListener('click', () => (onPick ? onPick(i, c) : copyText(hexc, `Colour ${i}: ${hexc} copied`)))
    grid.append(sw)
  })
  return grid
}
