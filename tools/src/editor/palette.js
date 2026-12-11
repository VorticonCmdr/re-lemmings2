/**
 * The left palette: the style's pieces (L2BE presets: ready-made multi-tile stamps), every tile
 * (drag on the sheet to take a block), the objects (animated, grouped) and My stamps. Picking an
 * item sets the editor's brush (or object brush) and switches to a tool that uses it.
 */
import { h, icon, popover, toast, confirmDialog, clear } from '../ui/kit.js'
import { OBJECT_TYPES } from '../lib/levelmodel.js'
import { objectFrames } from '../ui/levelview.js'
import { patternFromTiles } from './ops.js'
import { tileImages, tileIsBlank } from './assets.js'
import { listStamps, renameStamp, deleteStamp, recent, pushRecent } from './stamps.js'

const TABS = [['pieces', 'Pieces'], ['tiles', 'Tiles'], ['objects', 'Objects'], ['stamps', 'My stamps']]
const TAB_KEY = 'l2-editor-palette-tab'

/** a canvas with a cell pattern drawn 1:1 (CSS scales it) */
export function patternCanvas(style, pattern) {
  const c = document.createElement('canvas')
  c.width = Math.max(1, pattern.w * 16)
  c.height = Math.max(1, pattern.h * 8)
  const g = c.getContext('2d')
  const imgs = tileImages(style)
  const tmp = document.createElement('canvas')
  tmp.width = 16; tmp.height = 8
  const tg = tmp.getContext('2d')
  pattern.cells.forEach((pc, i) => {
    if (!pc) return
    const img = imgs[pc.word1 & 0x3ff]
    if (!img) return
    tg.putImageData(img, 0, 0)
    g.drawImage(tmp, (i % pattern.w) * 16, Math.floor(i / pattern.w) * 8)
  })
  return c
}

/** a canvas showing frame `n` of objectFrames */
function frameCanvas(style, of, n, c = document.createElement('canvas')) {
  const f = of.frames[n % Math.max(1, of.frames.length)]
  if (!f) { c.width = 1; c.height = 1; return c }
  if (c.width !== f.width || c.height !== f.height) { c.width = f.width; c.height = f.height }
  const g = c.getContext('2d')
  const img = g.createImageData(f.width, f.height)
  for (let i = 0; i < f.width * f.height; i++) {
    const v = f.pixels[i]
    if (!v) continue
    const col = style.palette[v] ?? [255, 0, 255]
    img.data[i * 4] = col[0]; img.data[i * 4 + 1] = col[1]; img.data[i * 4 + 2] = col[2]; img.data[i * 4 + 3] = 255
  }
  g.putImageData(img, 0, 0)
  return c
}

/** fits a pixel-art canvas into a box with an integer (or fractional, when large) scale */
function fitCanvas(c, maxW, maxH, maxScale = 3) {
  const s = Math.min(maxScale, maxW / c.width, maxH / c.height)
  const k = s >= 1 ? Math.floor(s) : s
  c.style.width = `${Math.max(1, Math.round(c.width * k))}px`
  c.style.height = `${Math.max(1, Math.round(c.height * k))}px`
  return c
}

export const objectGroup = (type) => (type === 2 ? 'Entrances' : type === 3 ? 'Exits' : [9, 10, 11].includes(type) ? 'Traps' : [6, 8].includes(type) ? 'Water & ice' : 'Other')
const GROUP_ORDER = ['Entrances', 'Exits', 'Traps', 'Water & ice', 'Other']

export function mountPalette(root, ed) {
  let tab = localStorage.getItem(TAB_KEY) ?? 'pieces'
  if (!TABS.some(([id]) => id === tab)) tab = 'pieces'
  const tabsEl = h('div.pal-tabs', { role: 'tablist' })
  const search = h('input.input', { type: 'search', placeholder: 'Filter', spellcheck: false, 'aria-label': 'Filter the palette' })
  const searchBox = h('div.search', icon('search'), search, h('kbd', '/'))
  const recentEl = h('div.pal-recent')
  const body = h('div.pal-body')
  root.replaceChildren(h('div.pal-head', tabsEl, searchBox), recentEl, body)
  let animated = []

  const renderTabs = () => {
    tabsEl.replaceChildren(...TABS.map(([id, label]) => h('button.pal-tab', { role: 'tab', 'aria-selected': String(id === tab), on: { click: () => { tab = id; localStorage.setItem(TAB_KEY, id); search.value = ''; render() } } }, label)))
  }

  const isCurrent = (kind, id) => ed.brush?.kind === kind && ed.brush?.id === id

  function usePiece(i) {
    const p = ed.style.presets[i]
    pushRecent(ed.style.styleIndex, { kind: 'piece', id: i })
    ed.setBrush({ kind: 'piece', id: i, label: `piece ${i + 1}`, pattern: patternFromTiles(p.tileIds, p.width, p.height) })
  }
  function useTile(id) {
    pushRecent(ed.style.styleIndex, { kind: 'tile', id })
    ed.setBrush({ kind: 'tile', id, label: `tile ${id}`, pattern: { w: 1, h: 1, cells: [{ flags: 0, word1: id }] } })
  }

  function pieceCard(i) {
    const p = ed.style.presets[i]
    const c = fitCanvas(patternCanvas(ed.style, patternFromTiles(p.tileIds, p.width, p.height)), 118, 84, 2)
    return h('button.pal-piece', { class: isCurrent('piece', i) ? 'on' : '', title: `Piece ${i + 1} · ${p.width}×${p.height} cells`, 'data-piece': i, on: { click: () => usePiece(i) } },
      c, h('span.pal-size', `${p.width}×${p.height}`))
  }

  function renderRecent() {
    if (tab !== 'pieces' && tab !== 'tiles') { recentEl.hidden = true; return }
    const items = recent(ed.style.styleIndex).filter((r) => (r.kind === 'piece' ? ed.style.presets[r.id] : ed.style.tiles[r.id]))
    recentEl.hidden = !items.length
    recentEl.replaceChildren(h('div.pal-label', 'Recently used'), h('div.pal-recent-row', items.slice(0, 8).map((r) => {
      const pat = r.kind === 'piece' ? (() => { const p = ed.style.presets[r.id]; return patternFromTiles(p.tileIds, p.width, p.height) })() : { w: 1, h: 1, cells: [{ flags: 0, word1: r.id }] }
      const c = fitCanvas(patternCanvas(ed.style, pat), 40, 26, 2)
      return h('button.pal-mini', { class: isCurrent(r.kind, r.id) ? 'on' : '', title: r.kind === 'piece' ? `Piece ${r.id + 1}` : `Tile ${r.id}`, on: { click: () => (r.kind === 'piece' ? usePiece(r.id) : useTile(r.id)) } }, c)
    })))
  }

  function renderPieces(q) {
    const items = ed.style.presets.map((p, i) => ({ p, i })).filter(({ p }) => p.tileIds.some((t) => t && !tileIsBlank(ed.style, t)))
    const vis = items.filter(({ p, i }) => !q || `${i + 1} #${i + 1} ${p.width}x${p.height} ${p.width}×${p.height}`.includes(q))
    body.replaceChildren(vis.length ? h('div.pal-grid', vis.map(({ i }) => pieceCard(i))) : h('div.pal-empty', 'No piece matches. Try a size like 3x2.'))
  }

  function renderTiles(q) {
    const style = ed.style
    const n = style.tiles.length
    const COLS = 8
    const rows = Math.ceil(n / COLS)
    const sheet = document.createElement('canvas')
    sheet.width = COLS * 16
    sheet.height = rows * 8
    const g = sheet.getContext('2d')
    const imgs = tileImages(style)
    for (let i = 0; i < n; i++) g.putImageData(imgs[i], (i % COLS) * 16, Math.floor(i / COLS) * 8)
    const mark = h('div.sheet-mark')
    const hoverMark = h('div.sheet-mark.hover')
    const wrap = h('div.sheet', sheet, hoverMark, mark)
    const qn = q ? Number(q.replace('#', '')) : NaN
    const cellOf = (e) => {
      const r = sheet.getBoundingClientRect()
      const cx = Math.floor(((e.clientX - r.left) / r.width) * COLS)
      const cy = Math.floor(((e.clientY - r.top) / r.height) * rows)
      return { cx: Math.max(0, Math.min(COLS - 1, cx)), cy: Math.max(0, Math.min(rows - 1, cy)) }
    }
    const place = (el, a, b) => {
      const c0 = Math.min(a.cx, b.cx); const c1 = Math.max(a.cx, b.cx); const r0 = Math.min(a.cy, b.cy); const r1 = Math.max(a.cy, b.cy)
      Object.assign(el.style, { left: `${(c0 / COLS) * 100}%`, top: `${(r0 / rows) * 100}%`, width: `${((c1 - c0 + 1) / COLS) * 100}%`, height: `${((r1 - r0 + 1) / rows) * 100}%`, display: 'block' })
      return { c0, c1, r0, r1 }
    }
    const showCurrent = () => {
      const b = ed.brush
      if (b?.kind === 'tile') { const id = b.id; place(mark, { cx: id % COLS, cy: Math.floor(id / COLS) }, { cx: id % COLS, cy: Math.floor(id / COLS) }) }
      else if (b?.kind === 'tiles') place(mark, b.sheetA, b.sheetB)
      else mark.style.display = 'none'
    }
    let drag = null
    sheet.addEventListener('pointerdown', (e) => { sheet.setPointerCapture(e.pointerId); drag = { a: cellOf(e) }; drag.b = drag.a; place(mark, drag.a, drag.b) })
    sheet.addEventListener('pointermove', (e) => {
      const c = cellOf(e)
      const id = c.cy * COLS + c.cx
      sheet.title = id < n ? `Tile ${id}${tileIsBlank(style, id) ? ' (empty)' : ''}` : ''
      if (drag) { drag.b = c; place(mark, drag.a, drag.b) } else place(hoverMark, c, c)
    })
    sheet.addEventListener('pointerleave', () => { hoverMark.style.display = 'none' })
    sheet.addEventListener('pointerup', () => {
      if (!drag) return
      const r = place(mark, drag.a, drag.b)
      const { a, b } = drag
      drag = null
      const w = r.c1 - r.c0 + 1
      const hh = r.r1 - r.r0 + 1
      if (w === 1 && hh === 1) { const id = r.r0 * COLS + r.c0; if (id < n) useTile(id); return }
      const ids = []
      for (let y = r.r0; y <= r.r1; y++) for (let x = r.c0; x <= r.c1; x++) { const id = y * COLS + x; ids.push(id < n ? id : 0) }
      ed.setBrush({ kind: 'tiles', id: `${r.c0},${r.r0},${w},${hh}`, label: `${w}×${hh} tiles`, pattern: patternFromTiles(ids, w, hh), sheetA: a, sheetB: b })
    })
    body.replaceChildren(h('div.pal-label', `${n} tiles · drag across the sheet to take a block`), wrap)
    showCurrent()
    if (Number.isInteger(qn) && qn >= 0 && qn < n) { place(mark, { cx: qn % COLS, cy: Math.floor(qn / COLS) }, { cx: qn % COLS, cy: Math.floor(qn / COLS) }); requestAnimationFrame(() => mark.scrollIntoView({ block: 'center' })) }
    else requestAnimationFrame(() => { if (mark.style.display === 'block') mark.scrollIntoView({ block: 'nearest' }) })
  }

  function renderObjects(q) {
    const style = ed.style
    const groups = new Map(GROUP_ORDER.map((g) => [g, []]))
    style.objects.forEach((def, id) => {
      const name = OBJECT_TYPES[def.type] ?? `Type ${def.type}`
      if (q && !`${name} ${objectGroup(def.type)} #${id} ${id}`.toLowerCase().includes(q)) return
      groups.get(objectGroup(def.type)).push({ def, id, name })
    })
    animated = []
    const out = []
    for (const [g, items] of groups) {
      if (!items.length) continue
      out.push(h('div.pal-label', g))
      out.push(h('div.pal-objs', items.map(({ def, id, name }) => {
        const of = objectFrames(style, def, 32, { visibleOnly: true })
        const c = fitCanvas(frameCanvas(style, of, 0), 96, 64, 2)
        animated.push({ c, of })
        return h('button.pal-obj', { class: ed.objectBrush === id ? 'on' : '', 'data-obj': id, title: `${name} · style object ${id}${of.frames.length > 1 ? ` · ${of.frames.length} frames` : ''}`, on: { click: () => ed.setObjectBrush(id) } },
          h('span.pal-obj-art', of.frames.length ? c : h('span.muted', 'no picture')), h('span.pal-obj-name', name), h('span.pal-obj-id', `#${id}`))
      })))
    }
    body.replaceChildren(...(out.length ? out : [h('div.pal-empty', 'No object matches')]))
  }

  function renderStamps(q) {
    const all = listStamps()
    const mine = all.filter((s) => s.style === ed.style.styleIndex && (!q || s.name.toLowerCase().includes(q)))
    const other = all.length - all.filter((s) => s.style === ed.style.styleIndex).length
    if (!mine.length) {
      body.replaceChildren(h('div.pal-empty',
        h('div', { style: { marginBottom: '6px', color: 'var(--text-2)' } }, q ? 'No stamp matches' : 'No stamps for this tribe yet'),
        q ? null : h('div', 'Select cells with ', h('kbd', 'V'), ', then choose ', h('b', 'Save as stamp'), ' in the panel on the right. Stamps keep tiles, layers and objects.'),
        other ? h('div', { style: { marginTop: '10px' } }, `${other} stamp${other > 1 ? 's' : ''} of other tribes hidden: tiles differ per tribe.`) : null))
      return
    }
    body.replaceChildren(h('div.pal-stamps', mine.map((s) => {
      const c = fitCanvas(patternCanvas(ed.style, s.pattern), 230, 70, 2)
      const more = h('button.btn.ghost.sm.icon', { title: 'Rename or delete', on: { click: (e) => {
        e.stopPropagation()
        popover(more, [
          h('button.menu-item', { on: { click: () => { const n = prompt('Stamp name', s.name); if (n?.trim()) { renameStamp(s.id, n.trim()); render() } } } }, icon('edit'), 'Rename…'),
          h('button.menu-item.danger', { on: { click: async () => { if (await confirmDialog('Delete stamp?', `"${s.name}" will be removed from My stamps.`, { ok: 'Delete', danger: true })) { deleteStamp(s.id); render() } } } }, icon('trash'), 'Delete'),
        ])
      } } }, icon('more'))
      return h('div.pal-stamp', { class: isCurrent('stamp', s.id) ? 'on' : '', role: 'button', tabindex: 0, title: `${s.name} · ${s.pattern.w}×${s.pattern.h}${s.pattern.objects?.length ? ` · ${s.pattern.objects.length} objects` : ''}`, on: {
        click: () => ed.setBrush({ kind: 'stamp', id: s.id, label: s.name, pattern: s.pattern, raw: true }),
        keydown: (e) => { if (e.key === 'Enter') e.currentTarget.click() },
      } }, h('div.pal-stamp-art', c), h('div.pal-stamp-meta', h('b', s.name), h('span', `${s.pattern.w}×${s.pattern.h}${s.pattern.objects?.length ? ` · ${s.pattern.objects.length} obj` : ''}`), more))
    })))
  }

  function render() {
    renderTabs()
    const q = search.value.trim().toLowerCase()
    search.placeholder = { pieces: 'Filter by size (3x2) or number', tiles: 'Jump to tile number', objects: 'Filter objects', stamps: 'Filter stamps' }[tab]
    renderRecent()
    if (tab !== 'objects') animated = []
    if (tab === 'pieces') renderPieces(q)
    else if (tab === 'tiles') renderTiles(q)
    else if (tab === 'objects') renderObjects(q)
    else renderStamps(q)
  }

  /** marks the current brush without rebuilding */
  function markCurrent() {
    for (const el of body.querySelectorAll('.pal-piece')) el.classList.toggle('on', isCurrent('piece', Number(el.dataset.piece)))
    for (const el of body.querySelectorAll('.pal-obj')) el.classList.toggle('on', ed.objectBrush === Number(el.dataset.obj))
    if (tab === 'tiles' || tab === 'stamps') render()
    else renderRecent()
  }

  search.addEventListener('input', render)
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { search.value = ''; render(); search.blur() }
    if (e.key === 'Enter') body.querySelector('button')?.click()
  })
  ed.on('style', render)
  ed.on('brush', markCurrent)
  ed.on('tick', (t) => { for (const a of animated) if (a.of.frames.length > 1 && a.c.isConnected) frameCanvas(ed.style, a.of, t, a.c) })
  ed.on('need-brush', () => { if (tab === 'objects') { tab = 'pieces'; render() } flash(body) })
  ed.on('need-object', () => { tab = 'objects'; localStorage.setItem(TAB_KEY, tab); render(); flash(body) })
  ed.on('stamps', () => { if (tab === 'stamps') render() })
  render()
  return {
    focusSearch() { search.focus(); search.select() },
    show(id) { tab = id; localStorage.setItem(TAB_KEY, id); render() },
    render,
  }
}

function flash(el) {
  el.classList.remove('flash')
  void el.offsetWidth
  el.classList.add('flash')
}

export { clear, toast }
