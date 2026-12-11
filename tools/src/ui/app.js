/**
 * The inspector (tools/index.html): browse every asset of the game - styles, sprites, levels,
 * screens, .GAL scripts, music - through the readers in src/lib/.
 *
 * Shell: app bar with tabs (1-6), a filterable list per tab (sidebar), a pan/zoom viewport
 * (kit.js Viewport) or a pane (scripts, music), a details panel, a status bar. The location
 * hash holds the state (#tab/item/view), so reloads and shared links land in the same place.
 */
import { gscmDecompress } from '../lib/gscm.js'
import { parseForm } from '../lib/iff.js'
import { parseStyle } from '../lib/style.js'
import { parseLevel } from '../lib/level.js'
import { parseVlemms } from '../lib/vlemms.js'
import { parsePointer, parsePanel, parseIcons } from '../lib/raw.js'
import { readIffPalette, EXTERNAL_PALETTES } from '../lib/palette.js'
import { planarToLinear } from '../lib/planar.js'
import { parseGal } from '../lib/gal.js'
import { renderDriverSfx, renderSbSample, TUNE_NAMES, TUNE_COUNT, SFX_COUNT as ADLIB_SFX_COUNT } from '../game/platform/audioOffline.js'
import { readSampleBank } from '../game/platform/audioEngine.js'
import { renderSong as renderBeepSong, renderSfx as renderBeepSfx } from '../lib/beepPlayer.js'
import { constants as beepConstants, INTRO as BEEP_INTRO } from '../lib/beepDriver.js'
import { renderSong as renderTandySong } from '../lib/tandyPlayer.js'
import { constants as tandyConstants, INTRO as TANDY_INTRO } from '../lib/tandyDriver.js'
import { simulateSong as simulateRolandSong, constants as rolandConstants, INTRO as ROLAND_INTRO } from '../lib/rolandDriver.js'
import { buildStandardMidiFile } from '../lib/midiFile.js'
import { parseVocBank, pcm8ToFloat32 } from '../lib/voc.js'
import { decodeAnmFrames } from '../lib/anm.js'
import { hexDump } from './canvas.js'
import {
  STYLE_FILES, STYLE_FILES_BY_INDEX, LEVEL_FILES, FRONTEND_IFFS, INTRODAT_IFFS, VSTYLE_IFF, FRONTEND_SCREENS, INTRODAT_BACKGROUNDS, ARK_ANM,
  FRONTEND_SCRIPTS, INTRODAT_SCRIPTS, VLEMMS_URL, POINTER_URL, PANEL_URL, ICONS_URL, PRACTICE_IFF_URL, ADLIB_BIN_URL, SBLAST_VOC_URL,
  BEEP_BIN_URL, TANDY_BIN_URL, ROLAND_BIN_URL, INTROAD_BIN_URL, INTROBP_BIN_URL, INTROTY_BIN_URL, INTRORL_BIN_URL, fetchBytes, loadManifest,
} from './manifest.js'
import { mountGameFilesControl, mountEmptyState, gameSourceInfo } from './gamesource.js'
import { h, $, clear, icon, brandMark, ListBox, Viewport, sceneCanvas, putIndexed, indexedToImageData, toast, modal, shortcutsTable, downloadBlob, copyText, encodeWav, hex, isTyping, popover } from './kit.js'
import { TRIBES, TRIBE_COLORS, skillName } from './names.js'
import { objectFrames, renderLevel, cellKind, paletteGrid } from './levelview.js'

// ---------------------------------------------------------------------------------------------
// shell
// ---------------------------------------------------------------------------------------------

/**
 * Tunes play once, up to where they loop (the simulators' `untilLoop`); 200 s caps a tune whose loop
 * they do not see (the longest AdLib tune runs 190 s before it loops).
 */
const TUNE_ONCE = { untilLoop: true, maxSeconds: 200, maxOuterTicks: 200 * 70 }

let musicWorker = null
let musicJob = 0
/** renderDriverTune in a worker: a whole tune is minutes of emulated driver ticks */
function renderTuneInWorker(bin, tune) {
  musicWorker ??= new Worker(new URL('./music.worker.js', import.meta.url), { type: 'module' })
  const id = ++musicJob
  return new Promise((resolve, reject) => {
    const on = (e) => {
      if (e.data.id !== id) return
      musicWorker.removeEventListener('message', on)
      if (e.data.error) reject(new Error(e.data.error)); else resolve(e.data.r)
    }
    musicWorker.addEventListener('message', on)
    musicWorker.postMessage({ id, bin, tune })
  })
}

const layout = $('#layout')
const sidebar = $('#sidebar')
const toolbar = $('#toolbar')
const vpEl = $('#viewport')
const pane = $('#pane')
const details = $('#details')
const statusbar = $('#statusbar')

const cache = new Map()
const cached = async (key, loader) => {
  if (!cache.has(key)) cache.set(key, loader())
  try { return await cache.get(key) } catch (err) { cache.delete(key); throw err }
}
const bytesOf = (path) => cached(`bytes:${path}`, () => fetchBytes(path))
const baseName = (p) => p.split('/').pop()
const dirName = (p) => p.split('/').slice(0, -1).join('/')

const statusHover = h('span.hover')
const statusSel = h('span')
const statusZoom = h('span')
const statusSize = h('span')
statusbar.append(statusHover, h('div.right', statusSel, statusSize, statusZoom, h('span', { style: { cursor: 'pointer' }, on: { click: () => showShortcuts() } }, h('kbd', '?'), ' Shortcuts')))

const ui = {
  token: 0,
  list: null,
  vp: null,
  ticker: null,
  status: (t) => { statusHover.textContent = t ?? '' },
  busyCount: 0,
  async busy(p) {
    this.busyCount++
    let bar = $('#loadbar')
    if (!bar) { bar = h('div.loadbar#loadbar'); $('#stage').append(bar) }
    try { return await p } finally { if (--this.busyCount === 0) bar.remove() }
  },
}

ui.vp = new Viewport(vpEl, {
  onHover: (hit) => ui.status(hit?.status ?? ''),
  onSelect: (hit) => { if (hit) current.tab.onSelect?.(hit) },
  onZoom: (z) => { statusZoom.textContent = `${Math.round(z * 100)}%`; const zl = $('#zoom-label'); if (zl) zl.textContent = `${Math.round(z * 100)}%` },
})
ui.vp.checker = localStorage.getItem('l2i-checker') !== '0'
ui.vp.showGrid = localStorage.getItem('l2i-grid') === '1'

/** a frame loop at `fps` (animations); one at a time, stopped on navigation */
function startTicker(fps, fn) {
  stopTicker()
  let last = performance.now()
  let acc = 0
  const t = { on: true }
  const loop = (now) => {
    if (!t.on) return
    acc += now - last
    last = now
    const step = 1000 / fps
    if (acc >= step) { acc %= step; fn() }
    requestAnimationFrame(loop)
  }
  requestAnimationFrame(loop)
  ui.ticker = t
}
function stopTicker() { if (ui.ticker) ui.ticker.on = false; ui.ticker = null }

// ---- details panel helpers

function setDetails(...nodes) {
  const flat = nodes.flat().filter(Boolean)
  details.replaceChildren(flat.length ? h('div.details-inner', flat) : h('div.details-empty', icon('info'), h('div', 'Click something to see its details')))
}

function card(title, body, actions) {
  return h('section.card', h('h3', title, actions ? h('span.actions', actions) : null), body)
}

function kv(pairs) {
  return h('dl.kv', pairs.filter(Boolean).flatMap(([k, v]) => [h('dt', k), h('dd', v instanceof Node ? v : String(v))]))
}

function errorBox(err) {
  console.error(err)
  return h('div.error-box', String(err?.message ?? err))
}

function hexCard(title, bytes, width = 16) {
  const text = hexDump(bytes, width)
  return card(title, h('details', h('summary', { style: { cursor: 'pointer', color: 'var(--text-2)', marginBottom: '6px' } }, `${bytes.length} bytes`), h('pre.hexdump', text)),
    h('button.btn.ghost.sm.icon', { title: 'Copy hex dump', on: { click: () => copyText(text, 'Hex dump copied') } }, icon('copy')))
}

/** a scaled pixel preview of one indexed image */
function pixelPreview(pixels, w, hgt, palette, { max = 300, opaque = false } = {}) {
  const c = sceneCanvas(w, hgt)
  putIndexed(c.getContext('2d'), pixels, w, hgt, palette, 0, 0, { opaque })
  const s = Math.max(1, Math.min(12, Math.floor(max / Math.max(w, hgt))))
  c.style.width = `${w * s}px`
  c.style.height = `${hgt * s}px`
  return h('div.preview-box', c)
}

/**
 * An animated preview: frames [{pixels, width, height, x?, y?}] in a common box; play/pause,
 * step, scrub, speed. Stops by itself when removed from the page.
 */
function animPreview(frames, palette, { fps = 12, max = 300, autoplay = true, label = 'frame' } = {}) {
  if (!frames.length) return h('div.muted', 'No frames')
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity
  for (const f of frames) { const fx = f.x ?? 0; const fy = f.y ?? 0; x0 = Math.min(x0, fx); y0 = Math.min(y0, fy); x1 = Math.max(x1, fx + f.width); y1 = Math.max(y1, fy + f.height) }
  const w = Math.max(1, x1 - x0)
  const hgt = Math.max(1, y1 - y0)
  const c = sceneCanvas(w, hgt)
  const g = c.getContext('2d')
  const s = Math.max(1, Math.min(12, Math.floor(max / Math.max(w, hgt))))
  c.style.width = `${w * s}px`
  c.style.height = `${hgt * s}px`
  const rendered = frames.map((f) => { const t = sceneCanvas(f.width, f.height); if (f.width && f.height) t.getContext('2d').putImageData(indexedToImageData(f.pixels, f.width, f.height, palette), 0, 0); return t })
  let i = 0
  let playing = autoplay && frames.length > 1
  const counter = h('span.frame')
  const scrub = h('input', { type: 'range', min: 0, max: frames.length - 1, value: 0, 'aria-label': 'Frame' })
  const draw = () => {
    g.clearRect(0, 0, w, hgt)
    const f = frames[i]
    g.drawImage(rendered[i], (f.x ?? 0) - x0, (f.y ?? 0) - y0)
    counter.textContent = `${i + 1} / ${frames.length}`
    scrub.value = i
  }
  const playBtn = h('button.btn.sm.icon', { title: 'Play / pause (Space)' })
  const setPlaying = (p) => { playing = p && frames.length > 1; playBtn.replaceChildren(icon(playing ? 'pause' : 'play')) }
  playBtn.onclick = () => setPlaying(!playing)
  scrub.oninput = () => { setPlaying(false); i = Number(scrub.value); draw() }
  const speed = h('select.input', { style: { height: '26px', fontSize: '12px', padding: '0 22px 0 8px', backgroundPosition: 'calc(100% - 11px) 10px, calc(100% - 7px) 10px' }, title: 'Frames per second' },
    [4, 8, 12, 17.5, 25, 35].map((v) => h('option', { value: v, selected: v === fps }, `${v} fps`)))
  speed.onchange = () => { fps = Number(speed.value) }
  const step = (d) => () => { setPlaying(false); i = (i + d + frames.length) % frames.length; draw() }
  setPlaying(playing)
  draw()
  const box = h('div', h('div.preview-box', c),
    frames.length > 1 ? h('div.anim-controls', playBtn, h('button.btn.sm.icon', { title: 'Previous frame', on: { click: step(-1) } }, icon('prev')), h('button.btn.sm.icon', { title: 'Next frame', on: { click: step(1) } }, icon('next')), scrub, counter, speed) : null)
  box.dataset.anim = '1'
  box.toggle = () => setPlaying(!playing)
  let last = performance.now()
  let acc = 0
  let waited = 0
  const loop = (now) => {
    if (!box.isConnected) {
      // not on the page yet (built before being inserted): wait a little, then give up
      if (waited++ < 30) requestAnimationFrame(loop)
      return
    }
    waited = 1e9
    if (playing) {
      acc += now - last
      const stepMs = 1000 / fps
      if (acc >= stepMs) { acc %= stepMs; i = (i + 1) % frames.length; draw() }
    } else acc = 0
    last = now
    requestAnimationFrame(loop)
  }
  requestAnimationFrame(loop)
  return box
}

// ---- frame packing into one scene

/** shelf-packs boxes [{width, height}] into rows of at most maxW; returns positions and size */
function pack(boxes, { maxW = 520, gap = 6, pad = 0 } = {}) {
  const pos = []
  let x = pad; let y = pad; let rowH = 0; let width = 0
  for (const b of boxes) {
    const bw = Math.max(1, b.width); const bh = Math.max(1, b.height)
    if (x > pad && x + bw > maxW) { x = pad; y += rowH + gap; rowH = 0 }
    pos.push([x, y])
    x += bw + gap
    rowH = Math.max(rowH, bh)
    width = Math.max(width, x - gap)
  }
  return { pos, width: width + pad, height: y + rowH + pad }
}

/** a scene of indexed frames, packed; hit -> frame index */
function framesScene(frames, palette, { maxW, gap = 6, label = 'frame', describe } = {}) {
  const width = maxW ?? Math.max(240, Math.min(720, Math.ceil(Math.sqrt(frames.reduce((n, f) => n + (f.width + gap) * (f.height + gap), 0)) * 1.4)))
  const { pos, width: W, height: H } = pack(frames, { maxW: Math.max(width, ...frames.map((f) => f.width)), gap })
  const c = sceneCanvas(W, H)
  const g = c.getContext('2d')
  frames.forEach((f, i) => { if (f.width && f.height) putIndexed(g, f.pixels, f.width, f.height, palette, pos[i][0], pos[i][1]) })
  const rects = frames.map((f, i) => [pos[i][0], pos[i][1], Math.max(1, f.width), Math.max(1, f.height)])
  return {
    canvas: c,
    rects,
    hit(x, y) {
      const i = rects.findIndex(([rx, ry, rw, rh]) => x >= rx && y >= ry && x < rx + rw && y < ry + rh)
      if (i < 0) return null
      return { index: i, rect: rects[i], status: describe ? describe(i) : `${label} ${i}  ·  ${frames[i].width}×${frames[i].height}` }
    },
  }
}

// ---------------------------------------------------------------------------------------------
// router: #tab/item/view
// ---------------------------------------------------------------------------------------------

const current = { tab: null, route: {} }

function parseHash() {
  const [tab, item, view] = location.hash.replace(/^#\/?/, '').split('/').map((s) => (s ? decodeURIComponent(s) : undefined))
  return { tab: TABS.find((t) => t.id === tab) ? tab : 'styles', item, view }
}

function hashOf(r) {
  return `#${[r.tab, r.item, r.view].filter((x) => x != null && x !== '').map(encodeURIComponent).join('/')}`
}

/** navigates (patching the current route); `push` adds a history entry */
function go(patch, { push = false } = {}) {
  const r = { ...current.route, ...patch }
  if (patch.tab && patch.tab !== current.route.tab) { r.item = patch.item; r.view = patch.view }
  const hsh = hashOf(r)
  if (hsh !== location.hash) history[push ? 'pushState' : 'replaceState'](null, '', hsh)
  apply(r)
}

let applying = Promise.resolve()
function apply(r) {
  applying = applying.then(() => applyNow(r)).catch((err) => { console.error(err); toast(String(err.message ?? err), { error: true }) })
  return applying
}

async function applyNow(r) {
  const tab = TABS.find((t) => t.id === r.tab) ?? TABS[0]
  if (current.tab !== tab) {
    current.tab?.leave?.()
    stopTicker()
    current.tab = tab
    current.route = { tab: tab.id }
    for (const b of $('#tabs').children) b.setAttribute('aria-selected', String(b.dataset.tab === tab.id))
    vpEl.hidden = tab.mode === 'pane'
    pane.hidden = tab.mode !== 'pane'
    ui.vp.clear()
    clear(pane)
    setDetails()
    ui.status('')
    statusSel.textContent = ''
    statusSize.textContent = ''
    statusZoom.textContent = ''
    document.title = `${tab.label} · Lemmings 2 Inspector`
    await tab.enter()
  }
  const item = r.item ?? tab.defaultItem?.()
  const route = { tab: tab.id, item, view: r.view ?? tab.defaultView?.(item) }
  const changed = route.item !== current.route.item || route.view !== current.route.view
  current.route = route
  if (hashOf(route) !== location.hash) history.replaceState(null, '', hashOf(route))
  ui.list?.select(route.item, false)
  if (changed || !current.shown) {
    current.shown = true
    stopTicker()
    const tk = ++ui.token
    try { await ui.busy(tab.show(route, tk)) } catch (err) { if (tk === ui.token) { setDetails(card('Error', errorBox(err))); ui.vp.clear() } }
  }
}
window.addEventListener('popstate', () => apply(parseHash()))

const stale = (tk) => tk !== ui.token

// ---- sidebar / toolbar builders

function mountSidebar(title, items, { placeholder = 'Filter', extra } = {}) {
  ui.list = new ListBox({ placeholder, onSelect: (id) => go({ item: id }) })
  const count = h('span.count', items.length ? String(items.length) : '')
  sidebar.replaceChildren(h('div.side-head', h('div.side-title', title, count), extra), ui.list.el)
  ui.list.setItems(items, current.route.item)
  ui.list.count = count
  return ui.list
}

function viewSeg(views, active) {
  return h('div.seg', { role: 'group' }, views.map(([id, label]) => h('button', { 'aria-pressed': String(id === active), on: { click: () => go({ view: id }) } }, label)))
}

function zoomControls() {
  const lbl = h('span.zoom-label#zoom-label', { title: 'Fit (0)', on: { click: () => ui.vp.fit() } }, `${Math.round(ui.vp.zoom * 100)}%`)
  const gridBtn = h('button.btn.ghost.icon', { title: 'Tile grid (G)', 'aria-pressed': String(ui.vp.showGrid), on: { click: () => toggleGrid(gridBtn) } }, icon('grid'))
  gridBtn.id = 'grid-btn'
  const chk = h('button.btn.ghost.icon.hide-narrow', { title: 'Transparency checkerboard', 'aria-pressed': String(ui.vp.checker), on: { click: () => { ui.vp.checker = !ui.vp.checker; chk.setAttribute('aria-pressed', String(ui.vp.checker)); localStorage.setItem('l2i-checker', ui.vp.checker ? '1' : '0'); ui.vp.redraw() } } }, icon('checker'))
  return h('div.group',
    gridBtn, chk,
    h('div.sep', { style: { width: '1px', height: '20px', background: 'var(--border)', margin: '0 6px' } }),
    h('button.btn.ghost.icon', { title: 'Zoom out (−)', on: { click: () => ui.vp.zoomBy(-1) } }, icon('zoomOut')),
    lbl,
    h('button.btn.ghost.icon', { title: 'Zoom in (+)', on: { click: () => ui.vp.zoomBy(1) } }, icon('zoomIn')),
    h('button.btn.ghost.icon', { title: 'Fit to view (0)', on: { click: () => ui.vp.fit() } }, icon('fit')),
    h('button.btn.ghost.icon.hide-narrow', { title: 'Save as PNG', on: { click: savePng } }, icon('download')))
}

function toggleGrid(btn = $('#grid-btn')) {
  ui.vp.showGrid = !ui.vp.showGrid
  btn?.setAttribute('aria-pressed', String(ui.vp.showGrid))
  localStorage.setItem('l2i-grid', ui.vp.showGrid ? '1' : '0')
  ui.vp.redraw()
}

function savePng() {
  const s = ui.vp.scene
  if (!s) return
  const name = `${(current.route.item ?? 'scene').replace(/[^\w.-]+/g, '_')}${current.route.view ? `-${current.route.view}` : ''}.png`
  s.canvas.toBlob((b) => { downloadBlob(b, name); toast(`Saved ${name}`) })
}

function setToolbar({ title, sub, center, extra, zoom = true } = {}) {
  toolbar.replaceChildren(...[
    h('div.title', h('b', title ?? ''), sub ? h('span', sub) : null),
    h('div.spacer'),
    center,
    extra,
    zoom ? zoomControls() : null,
    h('button.btn.ghost.icon', { title: 'Copy link to this view', on: { click: () => copyText(location.href, 'Link copied') } }, icon('link')),
  ].filter(Boolean))
}

function showScene(scene, { keepView = false, size } = {}) {
  ui.vp.setScene(scene, { keepView })
  statusSize.textContent = size ?? `${scene.canvas.width}×${scene.canvas.height}`
}

// ---------------------------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------------------------

const loadStyle = (path) => cached(`style:${path}`, async () => parseStyle(await bytesOf(path)))
const styleIndexOf = (path) => STYLE_FILES_BY_INDEX.findIndex((f) => f?.path === path)

const stylesTab = {
  id: 'styles', label: 'Styles', icon: 'tiles', mode: 'viewport',
  items() {
    return STYLE_FILES.map((f) => {
      const i = styleIndexOf(f.path)
      return { id: baseName(f.path), path: f.path, label: TRIBES[i] ?? baseName(f.path), sub: f.path, swatch: TRIBE_COLORS[i] ?? '#888', order: i < 0 ? 99 : i, lead: i >= 0 ? String(i).padStart(2, '0') : '' }
    }).sort((a, b) => a.order - b.order)
  },
  async enter() { mountSidebar('Tribe styles', this.items(), { placeholder: 'Filter styles' }) },
  defaultItem() { return this.items()[0]?.id },
  defaultView() { return 'tiles' },
  async show(r, tk) {
    const it = this.items().find((x) => x.id === r.item)
    if (!it) throw new Error(`no style ${r.item}`)
    const style = await loadStyle(it.path)
    if (stale(tk)) return
    this.style = style
    const views = [['tiles', `Tiles · ${style.tiles.length}`], ['objects', `Objects · ${style.objects.length}`], ['sprites', `Sprites · ${style.specialSprites.length}`], ['preview', 'Preview']]
    const animBtn = r.view === 'objects' ? h('button.btn.ghost', { title: 'Animate all objects (Space)', 'aria-pressed': 'false', id: 'anim-toggle' }, icon('play'), 'Animate') : null
    setToolbar({ title: it.label, sub: it.path, center: viewSeg(views, r.view), extra: animBtn })
    const summary = card(`${it.label} style`, kv([
      ['file', it.path], ['tiles (16×8)', style.tiles.length], ['objects', style.objects.length], ['special sprites', style.specialSprites.length], ['preview sprites', style.previewSprites.length],
    ]))
    const pal = card('Palette', paletteGrid(style.palette))
    this.base = [summary, pal]
    setDetails(this.base)
    const P = style.palette
    if (r.view === 'tiles') {
      const cols = 16
      const c = sceneCanvas(cols * 17 - 1, Math.ceil(style.tiles.length / cols) * 9 - 1)
      const g = c.getContext('2d')
      style.tiles.forEach((t, i) => putIndexed(g, t.pixels, 16, 8, P, (i % cols) * 17, Math.floor(i / cols) * 9))
      showScene({
        canvas: c, grid: [17, 9], fit: 'width',
        hit: (x, y) => { const i = Math.floor(y / 9) * cols + Math.floor(x / 17); if (i >= style.tiles.length || x % 17 === 16 || y % 9 === 8) return null; return { kind: 'tile', index: i, rect: [(i % cols) * 17, Math.floor(i / cols) * 9, 16, 8], status: `tile ${i} (0x${hex(i, 3)})` } },
      })
    } else if (r.view === 'sprites') {
      if (!style.specialSprites.length) { ui.vp.clear(); setDetails(this.base, card('Special sprites', h('div.muted', 'This style has no special sprites.'))); return }
      const sc = framesScene(style.specialSprites, P, { label: 'sprite' })
      showScene(sc)
    } else if (r.view === 'objects') {
      const objs = style.objects.map((o) => objectFrames(style, o))
      this.objs = objs
      const boxes = objs.map((o) => ({ width: Math.max(16, o.width), height: Math.max(8, o.height) + 12 }))
      const { pos, width, height } = pack(boxes, { maxW: 640, gap: 10, pad: 4 })
      const c = sceneCanvas(width, height)
      const g = c.getContext('2d')
      const imgs = objs.map((o) => o.frames.map((f) => { const t = sceneCanvas(f.width, f.height); t.getContext('2d').putImageData(indexedToImageData(f.pixels, f.width, f.height, P), 0, 0); return t }))
      let t = 0
      const paint = () => { g.clearRect(0, 0, width, height); imgs.forEach((fr, i) => { if (fr.length) g.drawImage(fr[t % fr.length], pos[i][0], pos[i][1] + 12) }) }
      paint()
      const rects = objs.map((o, i) => [pos[i][0], pos[i][1] + 12, Math.max(16, o.width), Math.max(8, o.height)])
      const scene = {
        canvas: c,
        hit: (x, y) => { const i = rects.findIndex(([rx, ry, rw, rh]) => x >= rx && y >= ry - 12 && x < rx + rw && y < ry + rh); return i < 0 ? null : { kind: 'object', index: i, rect: rects[i], status: `object ${i}  ·  type ${style.objects[i].type}  ·  ${objs[i].frames.length} frame${objs[i].frames.length === 1 ? '' : 's'}` } },
        overlay: (ctx, tr) => {
          if (tr.z < 1.5) return
          ctx.font = '600 10.5px ui-monospace, Menlo, monospace'
          ctx.fillStyle = 'rgba(169,174,187,0.85)'
          ctx.textBaseline = 'top'
          rects.forEach(([rx, ry], i) => ctx.fillText(`#${i}`, tr.x(rx), tr.y(ry - 12)))
        },
      }
      showScene(scene)
      const toggle = $('#anim-toggle')
      const setAnim = (on) => {
        toggle.setAttribute('aria-pressed', String(on))
        toggle.replaceChildren(icon(on ? 'pause' : 'play'), on ? 'Pause' : 'Animate')
        if (on) startTicker(12, () => { t++; paint(); ui.vp.redraw() })
        else stopTicker()
      }
      toggle.onclick = () => setAnim(toggle.getAttribute('aria-pressed') !== 'true')
      this.toggleAnim = () => toggle.click()
    } else {
      const n = style.previewSprites.length
      const cols = 64
      const px = new Uint8Array(cols * 2 * Math.ceil(n / cols))
      style.previewSprites.forEach((p, i) => { const o = Math.floor(i / cols) * cols * 2 + (i % cols) * 2; px[o] = p[0]; px[o + 1] = p[1] })
      const c = sceneCanvas(cols * 2, Math.ceil(n / cols))
      putIndexed(c.getContext('2d'), px, cols * 2, Math.ceil(n / cols), P, 0, 0)
      showScene({ canvas: c, maxFit: 32, grid: [2, 1], hit: (x, y) => { const i = y * cols + (x >> 1); return i < n ? { kind: 'preview', index: i, rect: [x & ~1, y, 2, 1], status: `preview sprite ${i}: colours ${style.previewSprites[i].join(', ')}` } : null } })
    }
  },
  onSelect(hit) {
    const s = this.style
    const P = s.palette
    statusSel.textContent = hit.status
    if (hit.kind === 'tile') {
      const t = s.tiles[hit.index]
      setDetails(card(`Tile ${hit.index}`, [pixelPreview(t.pixels, 16, 8, P), kv([['index', `${hit.index} (0x${hex(hit.index, 3)})`], ['size', '16×8'], ['colours used', new Set(t.pixels).size - (t.pixels.includes(0) ? 1 : 0)]])]), hexCard('Pixels', t.pixels, 16), this.base)
    } else if (hit.kind === 'object') {
      const o = s.objects[hit.index]
      const of = this.objs[hit.index]
      setDetails(card(`Object ${hit.index}`, [animPreview(of.frames, P, { fps: 12 }), kv([
        ['type', o.type], ['sound effect', o.soundEffectId], ['subentries', o.subentries.length], ['frames', of.frames.length], ['size', `${of.width}×${of.height}`],
      ])]), o.subentries.map((sub, i) => card(`Subentry ${i}`, kv(Object.entries(sub).map(([k, v]) => [k, typeof v === 'number' && k !== 'x' && k !== 'y' ? `${v} (0x${hex(v & 0xffff, 1)})` : v])))), this.base)
    } else if (hit.kind === 'preview') {
      setDetails(card(`Preview sprite ${hit.index}`, kv([['left colour', s.previewSprites[hit.index][0]], ['right colour', s.previewSprites[hit.index][1]]])), this.base)
    } else {
      const sp = s.specialSprites[hit.index]
      setDetails(card(`Special sprite ${hit.index}`, [pixelPreview(sp.pixels, sp.width, sp.height, P), kv([['index', hit.index], ['size', `${sp.width}×${sp.height}`]])]), hexCard('Pixels', sp.pixels, sp.width), this.base)
    }
  },
}

// ---------------------------------------------------------------------------------------------
// Sprites
// ---------------------------------------------------------------------------------------------

async function shiftedPracticePalette(diff = 0x80) {
  return cached(`practice-pal:${diff}`, async () => {
    const palette = readIffPalette(parseForm(gscmDecompress(await bytesOf(PRACTICE_IFF_URL))).sections, 1)
    const shifted = new Array(256).fill([0, 0, 0])
    for (let i = diff; i < diff + palette.length && i < 256; i++) shifted[i] = palette[i - diff]
    return shifted
  })
}

const loadVlemms = () => cached('vlemms', async () => parseVlemms(await bytesOf(VLEMMS_URL)))

async function loadIff(path) {
  return cached(`iff:${path}`, async () => {
    const form = parseForm(gscmDecompress(await bytesOf(path)))
    const { parseL2SSEntries, resolveLayerOffsets, decodeSprite } = await import('../lib/l2ss.js')
    const section = form.sections.get('L2SS')
    const { entries } = parseL2SSEntries(section)
    const sprites = entries.map((entry, i) => ({ width: entry.width, height: entry.height, pixels: decodeSprite(section, resolveLayerOffsets(entry, i, 'self'), entry.width, entry.height) }))
    return { sprites, palette: readIffPalette(form.sections, 1), sections: [...form.order] }
  })
}

const spritesTab = {
  id: 'sprites', label: 'Sprites', icon: 'sprite', mode: 'viewport',
  async enter() {
    const items = []
    try {
      const anims = await ui.busy(loadVlemms())
      anims.forEach((a, i) => items.push({ id: `lemmings/${a.tag}`, label: a.tag, sub: `${a.frames.length} frame${a.frames.length === 1 ? '' : 's'} · ${a.frames[0]?.width ?? 0}×${a.frames[0]?.height ?? 0}`, lead: hex(i), group: 'Lemming animations', keywords: 'vlemms lemming' }))
    } catch (err) { toast(`VLEMMS.DAT: ${err.message}`, { error: true }) }
    for (const [grp, list] of [['Frontend graphics', FRONTEND_IFFS], ['Intro graphics', INTRODAT_IFFS], ['Other', VSTYLE_IFF]]) for (const f of list) items.push({ id: `iff/${f.path}`, path: f.path, label: baseName(f.path), sub: dirName(f.path) || 'game root', group: grp, keywords: 'iff' })
    if (POINTER_URL) items.push({ id: 'raw/pointer', label: 'POINTER.DAT', sub: 'mouse cursors', group: 'Raw', keywords: 'cursor' })
    if (ICONS_URL) items.push({ id: 'raw/icons', label: 'ICONS.DAT', sub: 'skill icons', group: 'Raw' })
    if (PANEL_URL) items.push({ id: 'raw/panel', label: 'PANEL.DAT', sub: 'skill panel', group: 'Raw' })
    this.items = items
    mountSidebar('Sprites', items, { placeholder: 'Filter animations & files' })
  },
  defaultItem() { return this.items[0]?.id },
  defaultView(item) { return item?.startsWith('lemmings/') ? 'Classic' : undefined },
  async show(r, tk) {
    const it = this.items.find((x) => x.id === r.item)
    if (!it) throw new Error(`no sprite source ${r.item}`)
    let frames; let palette; let title = it.label; let sub = it.sub; let extra = null; const info = []
    if (r.item.startsWith('lemmings/')) {
      const anims = await loadVlemms()
      const a = anims.find((x) => `lemmings/${x.tag}` === r.item)
      const ti = Math.max(0, TRIBES.indexOf(r.view))
      const style = await loadStyle(STYLE_FILES_BY_INDEX[ti].path)
      if (stale(tk)) return
      frames = a.frames
      palette = style.palette
      title = `Lemming animation ${a.tag}`
      sub = `${frames.length} frames`
      const sel = h('select.input', { title: 'Palette from tribe style', style: { height: '28px' } }, TRIBES.map((t, i) => h('option', { value: t, selected: i === ti }, `${t} colours`)))
      sel.onchange = () => go({ view: sel.value })
      extra = sel
      info.push(card('Animation', [animPreview(frames, palette, { fps: 12 }), kv([['tag', a.tag], ['frames', frames.length], ['frame size', `${frames[0]?.width}×${frames[0]?.height}`], ['palette', `${TRIBES[ti]} style`]])]))
    } else if (r.item.startsWith('iff/')) {
      const d = await loadIff(it.path)
      if (stale(tk)) return
      frames = d.sprites
      palette = d.palette
      info.push(card('File', kv([['path', it.path], ['sprites', frames.length], ['sections', d.sections.join(' ')]])), card('Palette (id 1)', paletteGrid(palette)))
    } else {
      const which = r.item.slice(4)
      palette = await shiftedPracticePalette(0x80)
      if (which === 'pointer') frames = await cached('pointer', async () => parsePointer(await bytesOf(POINTER_URL)))
      else if (which === 'icons') frames = await cached('icons', async () => parseIcons(await bytesOf(ICONS_URL)))
      else { const p = await cached('panel', async () => parsePanel(await bytesOf(PANEL_URL))); frames = [p.large, p.medium, p.wide, ...p.small, ...p.rleFrames] }
      if (stale(tk)) return
      info.push(card('File', kv([['file', it.label], ['frames', frames.length], ['palette', 'PRACTICE.IFF id 1 at index 0x80']])))
    }
    this.frames = frames
    this.palette = palette
    this.info = info
    setToolbar({ title, sub, extra })
    setDetails(info)
    showScene(framesScene(frames, palette, { label: 'frame' }))
  },
  onSelect(hit) {
    const f = this.frames[hit.index]
    statusSel.textContent = hit.status
    setDetails(this.info[0], card(`Frame ${hit.index}`, [pixelPreview(f.pixels, f.width, f.height, this.palette), kv([['index', hit.index], ['size', `${f.width}×${f.height}`]])]), hexCard('Pixels', f.pixels, Math.min(32, f.width || 16)), this.info.slice(1))
  },
}

// ---------------------------------------------------------------------------------------------
// Levels
// ---------------------------------------------------------------------------------------------

const loadLevel = (path) => cached(`level:${path}`, async () => parseLevel(await bytesOf(path)))
const levelNo = (path) => Number(baseName(path).match(/\d+/)?.[0] ?? -1)

const LAYERS_KEY = 'l2i-layers'
const layers = { bg: true, fg: true, objects: true, boxes: false, mask: false, ...JSON.parse(localStorage.getItem(LAYERS_KEY) ?? '{}') }

const levelsTab = {
  id: 'levels', label: 'Levels', icon: 'map', mode: 'viewport',
  async enter() {
    const mk = (f, l) => {
      const n = levelNo(f.path)
      return { id: baseName(f.path), path: f.path, lead: String(n).padStart(3, '0'), label: l?.name.trim() || baseName(f.path), sub: l ? `${TRIBES[l.style]} · ${l.timeMinutes}:${String(l.timeSeconds).padStart(2, '0')}` : 'loading…', swatch: l ? TRIBE_COLORS[l.style] : 'var(--surface-3)', group: l ? TRIBES[l.style] : 'Levels', tribe: l?.style ?? 99, n, keywords: f.path }
    }
    this.items = LEVEL_FILES.map((f) => mk(f)).sort((a, b) => a.n - b.n)
    mountSidebar('Levels', this.items, { placeholder: 'Filter by name, number, tribe' })
    const list = ui.list
    ui.busy(Promise.all(LEVEL_FILES.map(async (f) => { try { return mk(f, await loadLevel(f.path)) } catch { return mk(f) } }))).then((items) => {
      this.items = items.sort((a, b) => a.tribe - b.tribe || a.n - b.n)
      if (ui.list === list) list.setItems(this.items)
    })
  },
  defaultItem() { return this.items[0]?.id },
  async show(r, tk) {
    const it = this.items.find((x) => x.id === r.item) ?? { id: r.item, path: `LEVELS/${r.item}` }
    const level = await loadLevel(it.path)
    const style = await loadStyle(STYLE_FILES_BY_INDEX[level.style].path)
    if (stale(tk)) return
    this.level = level
    this.style = style
    this.it = it
    const n = levelNo(it.path)
    const layersBtn = h('button.btn.ghost', { title: 'Layers' }, icon('layers'), 'Layers')
    layersBtn.onclick = () => popover(layersBtn, [
      h('div.menu-label', 'Layers'),
      ...[['bg', 'Background tiles'], ['fg', 'Foreground tiles'], ['objects', 'Objects'], ['boxes', 'Object outlines'], ['mask', 'Solid terrain (collision)']].map(([k, label]) => {
        const cb = h('input', { type: 'checkbox', checked: layers[k] })
        cb.onchange = () => { layers[k] = cb.checked; localStorage.setItem(LAYERS_KEY, JSON.stringify(layers)); this.paint(true) }
        return h('label.menu-item', cb, label)
      }),
    ], { align: 'end' })
    const play = h('a.btn.primary', { href: `game/index.html?level=${n}`, title: 'Play this level in the port' }, icon('play'), 'Play')
    const edit = h('a.btn', { href: `editor/index.html#edit/${n}`, title: 'Open a copy of this level in the level editor' }, icon('pencil'), 'Edit')
    setToolbar({ title: level.name.trim() || it.id, sub: `${it.id} · ${TRIBES[level.style]}`, extra: h('div.group', { style: { gap: '6px' } }, layersBtn, edit, play) })
    this.paint(false)
    this.baseDetails()
  },
  paint(keepView) {
    const { level, style } = this
    const R = renderLevel(level, style, layers)
    this.R = R
    const scene = {
      canvas: R.canvas, opaque: true, background: '#000', grid: [16, 8], fit: 'all', maxFit: 4, dragPans: false,
      hit: (x, y) => {
        if (layers.objects || layers.boxes) {
          for (let i = R.boxes.length - 1; i >= 0; i--) { const b = R.boxes[i]; const [bx, by, bw, bh] = b.rect; if (x >= bx && y >= by && x < bx + bw && y < by + bh) return { kind: 'object', box: b, rect: b.rect, status: `object slot ${b.idx}  ·  style object ${b.o.objectId} (type ${b.obj.type})  ·  at ${b.o.x}, ${b.o.y}` } }
        }
        const col = x >> 4
        const row = y >> 3
        const e = level.terrain[row * R.cols + col]
        if (!e) return null
        const kind = cellKind(e, style)
        return { kind: 'cell', col, row, entry: e, rect: [col * 16, row * 8, 16, 8], status: `cell ${col}, ${row}  ·  pixel ${x}, ${y}  ·  ${kind === 'empty' ? 'empty' : `tile ${e.tile} (${kind})`}` }
      },
      overlay: (ctx, t) => {
        if (!layers.boxes) return
        ctx.lineWidth = 1
        ctx.strokeStyle = 'rgba(121,176,255,0.9)'
        ctx.fillStyle = 'rgba(121,176,255,0.10)'
        for (const b of R.boxes) { const [bx, by, bw, bh] = b.rect; ctx.fillRect(t.x(bx), t.y(by), bw * t.z, bh * t.z); ctx.strokeRect(Math.round(t.x(bx)) + 0.5, Math.round(t.y(by)) + 0.5, Math.round(bw * t.z), Math.round(bh * t.z)) }
      },
    }
    showScene(scene, { keepView, size: `${R.W}×${R.H} px · ${R.cols}×${R.rows} cells` })
  },
  baseDetails(top) {
    const { level, it, R } = this
    const skills = level.skills.filter((s) => s.amount > 0)
    const objRows = R.boxes.map((b) => {
      const row = h('div.obj-row', h('span', `#${b.idx}`), h('span', `object ${b.o.objectId}`), h('span.muted', `type ${b.obj.type}`), h('span.mono', `${b.o.x}, ${b.o.y}`))
      row.onmouseenter = () => { ui.vp.hover = { rect: b.rect }; ui.vp.redraw() }
      row.onmouseleave = () => { ui.vp.hover = null; ui.vp.redraw() }
      row.onclick = () => { const hit = { kind: 'object', box: b, rect: b.rect, status: `object slot ${b.idx}` }; ui.vp.select(hit); ui.vp.reveal(b.rect) }
      return row
    })
    setDetails(top,
      card('Level', kv([
        ['name', level.name.trim()], ['file', it.path ?? it.id], ['tribe', h('span.chip', h('span.dot', { style: { color: TRIBE_COLORS[level.style] } }), TRIBES[level.style])],
        ['time', `${level.timeMinutes}:${String(level.timeSeconds).padStart(2, '0')}`], ['release rate', level.releaseRate], ['killable for gold', level.killableForGold],
        ['size', `${R.W}×${R.H} px`], ['start view', `${level.xScreenStart}, ${level.yScreenStart}`],
      ])),
      card(`Skills · ${skills.length}`, skills.length ? h('div.skill-grid', skills.map((s) => h('div.skill', { title: `skill id ${s.skillId}` }, h('span', skillName(s.skillId)), h('b', s.amount)))) : h('div.muted', 'No skills')),
      card(`Objects · ${R.boxes.length}`, objRows.length ? h('div', objRows) : h('div.muted', 'No objects')))
  },
  onSelect(hit) {
    statusSel.textContent = hit.status
    const P = this.style.palette
    if (hit.kind === 'object') {
      const { o, obj } = hit.box
      const of = objectFrames(this.style, obj, 64, { placement: o })
      this.baseDetails(card(`Object slot ${hit.box.idx}`, [animPreview(of.frames, P, { fps: 12 }), kv([['style object', o.objectId], ['type', obj.type], ['position', `${o.x}, ${o.y}`], ...Object.entries(o).filter(([k]) => !['objectId', 'x', 'y'].includes(k)).map(([k, v]) => [k, v])])]))
    } else {
      const e = hit.entry
      const tile = this.style.tiles[e.tile]
      const empty = cellKind(e, this.style) === 'empty'
      this.baseDetails(card(`Cell ${hit.col}, ${hit.row}`, [!empty && tile ? pixelPreview(tile.pixels, 16, 8, P, { max: 200 }) : null, kv([['tile', e.tile], ['layer', empty ? 'empty' : e.background ? 'background (not solid)' : e.steel ? 'steel (solid, not diggable)' : 'foreground (solid)'], ['cell words', `${hex(e.flags, 4)} ${hex(e.word1, 4)}`], ['pixel', `${hit.col * 16}, ${hit.row * 8}`]])]))
    }
  },
}

// ---------------------------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------------------------

async function screenPalette(path) {
  const e = EXTERNAL_PALETTES[path]
  if (!e) return { palette: new Array(256).fill([0, 0, 0]), source: null }
  let palette = readIffPalette(parseForm(gscmDecompress(await bytesOf(e.source))).sections, e.paletteId)
  if (e.indexDiff) {
    const shifted = new Array(256).fill([0, 0, 0])
    for (let i = e.indexDiff; i < e.indexDiff + palette.length && i < 256; i++) shifted[i] = palette[i - e.indexDiff]
    palette = shifted
  }
  return { palette, source: `${e.source} (palette ${e.paletteId}${e.indexDiff ? `, at index 0x${hex(e.indexDiff)}` : ''})` }
}

const screensTab = {
  id: 'screens', label: 'Screens', icon: 'image', mode: 'viewport',
  async enter() {
    const items = []
    for (const [grp, list] of [['Frontend screens', FRONTEND_SCREENS], ['Intro backgrounds', INTRODAT_BACKGROUNDS], ['Animation', ARK_ANM]]) for (const f of list) items.push({ id: f.path, label: baseName(f.path), sub: f.path === 'ARK.ANM' || /ARK\.ANM$/i.test(f.path) ? 'ending animation · 100 frames' : dirName(f.path), group: grp })
    this.items = items
    mountSidebar('Screens', items, { placeholder: 'Filter screens' })
  },
  defaultItem() { return this.items[0]?.id },
  async show(r, tk) {
    const path = r.item
    const scene = (pixels, palette) => {
      const c = sceneCanvas(320, 200)
      c.getContext('2d').putImageData(indexedToImageData(pixels, 320, 200, palette, { opaque: true }), 0, 0)
      return c
    }
    const pixelHit = (getPixels, palette) => (x, y) => { const i = getPixels()[y * 320 + x]; const c = palette[i] ?? [0, 0, 0]; return { kind: 'pixel', x, y, index: i, rect: [x, y, 1, 1], status: `pixel ${x}, ${y}  ·  colour ${i} (0x${hex(i)})  ·  rgb ${c.join(', ')}` } }
    if (/ARK\.ANM$/i.test(path)) {
      const anm = await cached('anm', async () => decodeAnmFrames(await bytesOf(path)))
      if (stale(tk)) return
      const palette = anm.palette.map(([r, g, b]) => [r * 4, g * 4, b * 4])
      let f = 0
      const c = scene(anm.frames[0], palette)
      const g = c.getContext('2d')
      const draw = () => { g.putImageData(indexedToImageData(anm.frames[f], 320, 200, palette, { opaque: true }), 0, 0); ui.vp.redraw(); counter.textContent = `${f + 1} / ${anm.frames.length}`; scrub.value = f }
      const counter = h('span.frame')
      const scrub = h('input', { type: 'range', min: 0, max: anm.frames.length - 1, value: 0 })
      const playBtn = h('button.btn.sm.icon', { title: 'Play / pause (Space)' })
      let playing = false
      const setPlay = (p) => { playing = p; playBtn.replaceChildren(icon(p ? 'pause' : 'play')); if (p) startTicker(15, () => { f = (f + 1) % anm.frames.length; draw() }); else stopTicker() }
      playBtn.onclick = () => setPlay(!playing)
      scrub.oninput = () => { setPlay(false); f = Number(scrub.value); draw() }
      this.toggleAnim = () => setPlay(!playing)
      setToolbar({ title: 'ARK.ANM', sub: 'ending animation (VGA.RKO DO_THE_ANIM)' })
      this.palette = palette
      this.base = [card('Animation', [h('div.anim-controls', { style: { marginTop: 0 } }, playBtn, scrub, counter), h('p.muted', { style: { margin: '10px 0 0', fontSize: '12px' } }, 'A 768-byte palette, 1 key frame + 99 delta frames, each 4 Mode-X planes of 16,000 bytes. The picture fills only the left 160 columns; see docs/lemmings_2_anm_format_notes.md.')]),
        card('File', kv([['bytes', anm.bytesConsumed], ['frames', anm.frames.length], ['opcodes', Object.entries(anm.opcodeCounts).map(([k, v]) => `${k} ${v}`).join(', ')]])), card('Palette', paletteGrid(palette))]
      setDetails(this.base)
      draw()
      showScene({ canvas: c, opaque: true, hit: pixelHit(() => anm.frames[f], palette) })
      setPlay(true)
      return
    }
    const pixels = planarToLinear(gscmDecompress(await bytesOf(path)), 320, 200)
    const { palette, source } = await screenPalette(path)
    if (stale(tk)) return
    const used = new Set(pixels)
    this.palette = palette
    setToolbar({ title: baseName(path), sub: dirName(path) })
    this.base = [card('Screen', kv([['file', path], ['size', '320×200, planar'], ['palette', source ?? 'none known - shown black'], ['colours used', used.size]])), card('Palette', paletteGrid(palette, { used }))]
    setDetails(this.base)
    showScene({ canvas: scene(pixels, palette), opaque: true, hit: pixelHit(() => pixels, palette) })
  },
  onSelect(hit) {
    statusSel.textContent = hit.status
    const c = this.palette[hit.index] ?? [0, 0, 0]
    const hexc = `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`
    setDetails(card(`Pixel ${hit.x}, ${hit.y}`, h('div', { style: { display: 'flex', gap: '12px', alignItems: 'center' } }, h('div', { style: { width: '44px', height: '44px', borderRadius: '8px', background: hexc, boxShadow: '0 0 0 1px var(--border-strong)' } }), kv([['colour index', `${hit.index} (0x${hex(hit.index)})`], ['rgb', c.join(', ')], ['hex', hexc]]))), this.base)
  },
}

// ---------------------------------------------------------------------------------------------
// Scripts (.GAL)
// ---------------------------------------------------------------------------------------------

const scriptsTab = {
  id: 'scripts', label: 'Scripts', icon: 'code', mode: 'pane',
  async enter() {
    const items = []
    for (const [grp, list] of [['Frontend', FRONTEND_SCRIPTS], ['Intro', INTRODAT_SCRIPTS]]) for (const f of list) items.push({ id: f.path, label: baseName(f.path), sub: dirName(f.path), group: grp })
    this.items = items
    mountSidebar('GAL scripts', items, { placeholder: 'Filter scripts' })
  },
  defaultItem() { return this.items[0]?.id },
  async show(r, tk) {
    const bytes = await bytesOf(r.item)
    if (stale(tk)) return
    const gal = parseGal(bytes)
    this.gal = gal
    const filter = h('input.input', { type: 'search', placeholder: 'Find in listing', style: { width: '220px' } })
    setToolbar({ title: baseName(r.item), sub: `${gal.instructions.length} instructions`, extra: h('div.search', icon('search'), filter), zoom: false })
    const targets = new Set([...gal.jumpTargets, ...gal.spawnEntries])
    const items = [...gal.instructions.map((insn, idx) => ({ offset: insn.offset, insn, idx })), ...gal.data.map((d) => ({ offset: d.start, data: d }))].sort((a, b) => a.offset - b.offset)
    const rowsByOffset = new Map()
    const listing = h('div.listing', h('div.gal-head', h('span', { style: { width: '5.5em' } }, 'Offset'), h('span', { style: { width: '15em' } }, 'Bytes'), h('span', 'Instruction')))
    const hx = (b) => Array.from(b.slice(0, 6), (v) => v.toString(16).padStart(2, '0')).join(' ') + (b.length > 6 ? ' …' : '')
    for (const it of items) {
      if (it.data) { listing.append(h('div.gal-data', `0x${hex(it.data.start, 4)}  data / unreached · ${it.data.end - it.data.start} bytes · ${hx(bytes.subarray(it.data.start, Math.min(it.data.end, it.data.start + 16)))}`)); continue }
      const { insn } = it
      const isT = targets.has(insn.offset)
      const txt = h('span.gal-txt')
      const m = insn.text.match(/^(\S+)(.*)$/)
      txt.append(h('span.op', m ? m[1] : insn.text))
      if (m && m[2]) {
        const tgt = insn.operands?.target
        if (tgt !== undefined) {
          const parts = m[2].split(/(0x[0-9a-fA-F]+|[0-9A-F]{4}h)/)
          for (const p of parts) txt.append(/^(0x[0-9a-fA-F]+|[0-9A-F]{4}h)$/.test(p) ? h('a', { title: 'Go to target', on: { click: (e) => { e.stopPropagation(); this.jump(tgt) } } }, p) : p)
        } else txt.append(m[2])
      }
      const row = h('div.gal-row', { class: `${isT ? 'label' : ''} ${insn.problem ? 'suspect' : ''}`, 'data-text': insn.text.toLowerCase() },
        h('span.gal-off', { class: isT ? 'target' : '' }, `${isT ? '▸ ' : ''}${hex(insn.offset, 4)}`), h('span.gal-hex', hx(insn.raw)), txt)
      row.onmouseenter = () => ui.status(`0x${hex(insn.offset, 4)}  ·  level ${insn.level}  ·  ${insn.handler}`)
      row.onclick = () => this.select(insn, row)
      rowsByOffset.set(insn.offset, row)
      listing.append(row)
    }
    this.rowsByOffset = rowsByOffset
    pane.replaceChildren(listing)
    pane.scrollTop = 0
    filter.oninput = () => {
      const q = filter.value.trim().toLowerCase()
      for (const row of rowsByOffset.values()) row.hidden = !!q && !row.dataset.text.includes(q) && !row.firstChild.textContent.toLowerCase().includes(q)
    }
    const calls = [...new Set(gal.instructions.filter((i) => i.mnemonic === 'CallNamed').map((i) => i.operands.name))]
    this.base = [card('Script', kv([
      ['file', r.item], ['size', `${bytes.length} bytes`], ['reachable instructions', gal.instructions.length],
      ['data / unreached', `${gal.data.reduce((n, d) => n + d.end - d.start, 0)} bytes`], ['jump targets', gal.jumpTargets.size ?? gal.jumpTargets.length],
      ['spawn entries', gal.spawnEntries.map((o) => `0x${hex(o, 4)}`).join(', ') || '-'], ['header (unused)', gal.header.map((w) => (w === null ? '-' : `0x${hex(w, 4)}`)).join(' ')],
      ['problems', gal.problems.join('; ') || 'none'],
    ])), calls.length ? card(`Named calls · ${calls.length}`, h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px' } }, calls.map((c) => h('span.chip.info', c)))) : null]
    setDetails(this.base)
  },
  jump(offset) {
    const row = this.rowsByOffset.get(offset)
    if (!row) { toast(`0x${hex(offset, 4)} is not an instruction`); return }
    row.hidden = false
    row.scrollIntoView({ block: 'center', behavior: 'smooth' })
    row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash')
    this.select(this.gal.instructions.find((i) => i.offset === offset), row)
  },
  select(insn, row) {
    pane.querySelector('.gal-row.sel')?.classList.remove('sel')
    row.classList.add('sel')
    statusSel.textContent = `0x${hex(insn.offset, 4)} ${insn.mnemonic ?? ''}`
    const hb = Array.from(insn.raw, (b) => b.toString(16).padStart(2, '0')).join(' ')
    setDetails(card(`Instruction 0x${hex(insn.offset, 4)}`, [kv([['text', h('span.mono', insn.text)], ['length', `${insn.length} bytes`], ['dispatch level', insn.level], ['handler', h('span.mono', insn.handler)],
      insn.operands?.target !== undefined ? ['target', h('a', { href: '#', on: { click: (e) => { e.preventDefault(); this.jump(insn.operands.target) } } }, `0x${hex(insn.operands.target, 4)}`)] : null]),
    h('pre.hexdump', { style: { marginTop: '10px' } }, hb), h('pre.hexdump', { style: { marginTop: '8px' } }, JSON.stringify(insn.operands, null, 2))]), this.base)
  },
}

// ---------------------------------------------------------------------------------------------
// Music
// ---------------------------------------------------------------------------------------------

const SFX_LABELS = { 0x0a: 'hatch', 0x0b: 'explosion', 0x2d: 'oh no' }
const INTRO_SFX_COUNT = 0x19

const audio = { ctx: null, src: null, buf: null, startedAt: 0, offset: 0, playing: false, loop: false, gain: null, volume: Number(localStorage.getItem('l2i-volume') ?? 0.8) }

function audioCtx() {
  if (!audio.ctx) {
    audio.ctx = new AudioContext()
    audio.gain = audio.ctx.createGain()
    audio.gain.gain.value = audio.volume
    audio.gain.connect(audio.ctx.destination)
  }
  return audio.ctx
}

function stopAudio() {
  if (audio.src) { try { audio.src.onended = null; audio.src.stop() } catch { /* ended */ } audio.src.disconnect(); audio.src = null }
  audio.playing = false
}

const musicTab = {
  id: 'music', label: 'Music', icon: 'music', mode: 'pane',
  async enter() {
    const items = []
    const add = (id, label, group, sub, keywords) => items.push({ id, label, group, sub, keywords })
    if (ADLIB_BIN_URL) {
      for (let i = 0; i < TUNE_COUNT; i++) add(`adlib-tune/${i}`, TUNE_NAMES[i], 'AdLib music', `tune ${hex(i)}h · ADLIB.BIN`, 'adlib opl2')
      if (INTROAD_BIN_URL) add('introad-tune/0', 'Intro', 'AdLib music', 'INTROAD.BIN', 'adlib intro')
      for (let i = 0; i < ADLIB_SFX_COUNT; i++) add(`adlib-sfx/${i}`, `Effect ${hex(i)}h${SFX_LABELS[i] ? ` · ${SFX_LABELS[i]}` : ''}`, 'AdLib effects', 'ADLIB.BIN AH=0Eh', 'adlib sfx')
      if (INTROAD_BIN_URL) for (let i = 0; i < INTRO_SFX_COUNT; i++) add(`introad-sfx/${i}`, `Intro effect ${hex(i)}h`, 'AdLib intro effects', `script id ${hex(i + 0x36)}h`, 'adlib sfx intro')
    }
    if (SBLAST_VOC_URL) {
      try {
        const vocBytes = await ui.busy(bytesOf(SBLAST_VOC_URL))
        const bank = await cached('voc-bank', async () => parseVocBank(vocBytes))
        bank.entries.forEach((e, i) => add(`voc/${i}`, `Sample ${hex(i)}h`, 'Sound Blaster samples', `${e.sampleRate} Hz · ${(e.pcm.length / e.sampleRate).toFixed(2)} s`, 'sb voc digitized'))
      } catch (err) { toast(`SBLAST.VOC: ${err.message}`, { error: true }) }
    }
    if (BEEP_BIN_URL) {
      add('beep-song/0', 'Song', 'PC speaker', 'BEEP.BIN', 'beep speaker')
      if (INTROBP_BIN_URL) add('introbp-tune/0', 'Intro', 'PC speaker', 'INTROBP.BIN', 'beep speaker')
      for (let i = 0; i < beepConstants.SFX_COUNT; i++) add(`beep-sfx/${i}`, `Effect ${i}`, 'PC speaker', 'BEEP.BIN', 'beep speaker sfx')
    }
    if (TANDY_BIN_URL) {
      for (let i = 0; i < tandyConstants.SONG_COUNT; i++) add(`tandy-song/${i}`, `Song ${i}`, 'Tandy PSG', 'TANDY.BIN', 'tandy psg sn76489')
      if (INTROTY_BIN_URL) add('introty-tune/0', 'Intro', 'Tandy PSG', 'INTROTY.BIN', 'tandy')
    }
    if (ROLAND_BIN_URL) {
      for (let i = 0; i < rolandConstants.SONG_COUNT; i++) add(`roland-song/${i}`, `Song ${i}`, 'Roland MT-32 (MIDI export)', 'ROLAND.BIN', 'roland mt32 midi')
      if (INTRORL_BIN_URL) add('introrl-tune/0', 'Intro', 'Roland MT-32 (MIDI export)', 'INTRORL.BIN', 'roland midi')
    }
    this.items = items
    mountSidebar('Music & sound', items, { placeholder: 'Filter tunes & effects' })
    this.renders = new Map()
  },
  leave() { stopAudio(); cancelAnimationFrame(this.raf) },
  defaultItem() { return this.items[0]?.id },

  /** renders a track: {samples, sampleRate, info: [[k, v]], caveat} or {midi, ...} */
  async render(id) {
    const [kind, n] = id.split('/')
    const i = Number(n)
    const T = (r, info, caveat) => ({ samples: r.samples, sampleRate: r.sampleRate, info, caveat })
    switch (kind) {
      case 'adlib-tune': { const r = await renderTuneInWorker(await bytesOf(ADLIB_BIN_URL), i); return T(r, [['used for', TUNE_NAMES[i]], ['driver calls', `AH=0, AH=2 AL=${hex(i)}h, then AH=3 × ${r.ticks}`], ['tempo', r.tempo], ['OPL2 writes', r.writes], ['rendered', r.loops ? 'once through, up to where it loops' : 'to its end']], 'The original ADLIB.BIN driver code running in the x86 emulator, into the port\'s OPL2 core.') }
      case 'introad-tune': { const r = await renderTuneInWorker(await bytesOf(INTROAD_BIN_URL), 0); return T(r, [['driver calls', `AH=0, AH=2 AL=0, then AH=3 × ${r.ticks}`], ['tempo', r.tempo], ['OPL2 writes', r.writes]], 'INTROAD.BIN: the AdLib driver repacked with the intro tune.') }
      case 'adlib-sfx': { const r = renderDriverSfx(await bytesOf(ADLIB_BIN_URL), i); return T(r, [['effect', `${hex(i)}h ${SFX_LABELS[i] ?? ''}`], ['driver calls', `AH=0, AH=0Eh AL=${hex(i)}h, then AH=3 per tick`], ['active ticks', `${r.active} (${(r.active / 70.086).toFixed(2)} s)`], ['OPL2 writes', r.writes]], 'A synthesized effect from ADLIB.BIN, played on the OPL2\'s SFX channel.') }
      case 'introad-sfx': { const r = renderDriverSfx(await bytesOf(INTROAD_BIN_URL), i); return T(r, [['effect', `${hex(i)}h (IntroPlayFX id ${hex(i + 0x36)}h)`], ['active ticks', `${r.active}`], ['OPL2 writes', r.writes]], 'An intro-sequence effect from INTROAD.BIN.') }
      case 'voc': {
        const vocBytes = await bytesOf(SBLAST_VOC_URL)
        const bank = await cached('voc-bank', async () => parseVocBank(vocBytes))
        const sb = await cached('sb-bank', async () => readSampleBank(vocBytes))
        const e = bank.entries[i]
        const block = sb[i]
        const r = block && block.codec === 0 ? renderSbSample(block) : { samples: pcm8ToFloat32(e.pcm), sampleRate: e.sampleRate }
        return T(r, [['first block', block ? `${block.pcm.length} bytes, time constant ${block.timeConstant}` : '-'], ['sound blocks', e.blocks.filter((b) => b.type === 1).length], ['silences', e.blocks.filter((b) => b.type === 3).length]], 'Exact digitized PCM from SBLAST.VOC, as SBLAST.BIN plays it (the first block).')
      }
      case 'beep-song': { const r = renderBeepSong(await bytesOf(BEEP_BIN_URL), 0, TUNE_ONCE); return T(r, [['tempo', r.schedule.tempo], ['events', r.schedule.events.length]], 'PC speaker square wave from BEEP.BIN\'s tracker.') }
      case 'introbp-tune': { const r = renderBeepSong(await bytesOf(INTROBP_BIN_URL), 0, { ...BEEP_INTRO, ...TUNE_ONCE }); return T(r, [['tempo', r.schedule.tempo]], 'INTROBP.BIN on the PC speaker.') }
      case 'beep-sfx': { const r = renderBeepSfx(await bytesOf(BEEP_BIN_URL), i); return T(r, [['PIT divisor', r.schedule.sfx.reloadPitch], ['duration', `${r.schedule.durationSeconds.toFixed(2)} s`]], 'PC speaker effect (simplified envelope).') }
      case 'tandy-song': { const r = renderTandySong(await bytesOf(TANDY_BIN_URL), i, TUNE_ONCE); return T(r, [['tempo', r.schedule.tempo], ['register writes', r.schedule.events.length]], 'Tandy 3-voice PSG (fixed volume: the per-note envelope is not modelled).') }
      case 'introty-tune': { const r = renderTandySong(await bytesOf(INTROTY_BIN_URL), 0, { ...TANDY_INTRO, ...TUNE_ONCE }); return T(r, [['tempo', r.schedule.tempo]], 'INTROTY.BIN on the Tandy PSG.') }
      case 'roland-song':
      case 'introrl-tune': {
        const intro = kind === 'introrl-tune'
        const { events, tempo, durationSeconds } = simulateRolandSong(await bytesOf(intro ? INTRORL_BIN_URL : ROLAND_BIN_URL), intro ? 0 : i, { ...(intro ? ROLAND_INTRO : {}), ...TUNE_ONCE })
        const midi = buildStandardMidiFile(events)
        return { midi, name: intro ? 'introrl-tune.mid' : `roland-song-${i}.mid`, info: [['tempo', tempo], ['duration', `${durationSeconds.toFixed(2)} s`], ['MIDI events', events.length], ['file size', `${midi.length} bytes`]], caveat: 'The MT-32 driver\'s note / controller / program stream as a Standard MIDI File. It needs a real MT-32 or an emulator for the intended sound.' }
      }
      default: throw new Error(`unknown track ${id}`)
    }
  },

  async show(r, tk) {
    stopAudio()
    const it = this.items.find((x) => x.id === r.item)
    if (!it) throw new Error(`no track ${r.item}`)
    setToolbar({ title: it.label, sub: it.group, zoom: false })
    const isMidi = /^(roland|introrl)/.test(r.item)
    const wave = h('div.wave', h('div.msg', h('div.spinner'), h('span', isMidi ? 'Decoding…' : 'Rendering…')))
    const playBtn = h('button.btn.primary.round', { title: 'Play / pause (Space)', disabled: true }, icon('play'))
    const time = h('span.time', '')
    const loopBtn = h('button.btn.ghost.icon', { title: 'Loop', 'aria-pressed': String(audio.loop) }, icon('loop'))
    const vol = h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: audio.volume, style: { width: '110px' }, 'aria-label': 'Volume' })
    const dl = h('button.btn', { disabled: true }, icon('download'), isMidi ? 'Download .mid' : 'Download WAV')
    const artIcon = /voc/.test(r.item) ? 'wave' : /sfx/.test(r.item) ? 'bolt' : 'music'
    const head = h('div.player-head', h('div.player-art', icon(artIcon)), h('div', h('div.chip', it.group), h('h2', it.label), h('p', it.sub ?? '')))
    const infoBox = h('div')
    pane.replaceChildren(h('div.player', head, wave, h('div.transport',
      h('button.btn.ghost.icon', { title: 'Previous (↑)', on: { click: () => ui.list.move(-1) } }, icon('prev')), playBtn,
      h('button.btn.ghost.icon', { title: 'Next (↓)', on: { click: () => ui.list.move(1) } }, icon('next')),
      time, h('div.spacer'), loopBtn, icon('volume'), vol, dl), infoBox))
    setDetails(card('Track', kv([['source', it.sub ?? ''], ['group', it.group]])))
    vol.oninput = () => { audio.volume = Number(vol.value); if (audio.gain) audio.gain.gain.value = audio.volume; localStorage.setItem('l2i-volume', String(audio.volume)) }
    loopBtn.onclick = () => { audio.loop = !audio.loop; loopBtn.setAttribute('aria-pressed', String(audio.loop)); if (audio.src) audio.src.loop = audio.loop }
    // let the spinner paint, and coalesce fast keyboard moves through the list
    await new Promise((res) => setTimeout(res, 120))
    if (stale(tk)) return
    let tr
    try {
      tr = this.renders.get(r.item) ?? await this.render(r.item)
      this.renders.set(r.item, tr)
    } catch (err) { wave.replaceChildren(h('div.msg', errorBox(err))); return }
    if (stale(tk)) return
    infoBox.replaceChildren(h('p.muted', { style: { margin: '0 0 12px' } }, tr.caveat))
    setDetails(card('Track', kv([['source', it.sub ?? ''], ...tr.info, tr.samples ? ['length', `${(tr.samples.length / tr.sampleRate).toFixed(2)} s`] : null, tr.samples ? ['sample rate', `${Math.round(tr.sampleRate)} Hz`] : null])))
    if (tr.midi) {
      wave.replaceChildren(h('div.msg', icon('music'), h('span', 'MIDI only: no in-browser MT-32 synth'), h('button.btn.primary', { on: { click: () => downloadBlob(tr.midi, tr.name, 'audio/midi') } }, icon('download'), `Download ${tr.name}`)))
      playBtn.disabled = true
      dl.disabled = false
      dl.onclick = () => downloadBlob(tr.midi, tr.name, 'audio/midi')
      return
    }
    const dur = tr.samples.length / tr.sampleRate
    const cv = h('canvas')
    wave.replaceChildren(cv)
    const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`
    const pos = () => (audio.playing ? Math.min(dur, audio.loop ? (audio.ctx.currentTime - audio.startedAt) % dur : audio.ctx.currentTime - audio.startedAt) : audio.offset)
    const drawWave = () => {
      const w = wave.clientWidth
      const hh = wave.clientHeight
      const dpr = devicePixelRatio || 1
      if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hh * dpr) }
      const g = cv.getContext('2d')
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, w, hh)
      const p = pos() / dur
      const mid = hh / 2
      const spp = tr.samples.length / w
      for (let x = 0; x < w; x++) {
        let mn = 1; let mx = -1
        const s0 = Math.floor(x * spp)
        const s1 = Math.max(s0 + 1, Math.floor((x + 1) * spp))
        for (let i = s0; i < s1 && i < tr.samples.length; i += Math.max(1, (s1 - s0) >> 6)) { const v = tr.samples[i]; if (v < mn) mn = v; if (v > mx) mx = v }
        if (mn > mx) continue
        g.fillStyle = x / w <= p ? '#7ddc8a' : '#3a3f4b'
        g.fillRect(x, mid - mx * mid * 0.92, 1, Math.max(1, (mx - mn) * mid * 0.92))
      }
      g.fillStyle = '#e7e9ee'
      g.fillRect(Math.round(p * w), 0, 1, hh)
      time.textContent = `${fmt(pos())} / ${fmt(dur)}`
    }
    const start = (offset) => {
      const ctx = audioCtx()
      ctx.resume()
      stopAudio()
      if (!audio.buf || audio.bufFor !== r.item) {
        audio.buf = ctx.createBuffer(1, tr.samples.length, tr.sampleRate)
        audio.buf.copyToChannel(tr.samples, 0)
        audio.bufFor = r.item
      }
      const src = ctx.createBufferSource()
      src.buffer = audio.buf
      src.loop = audio.loop
      src.connect(audio.gain)
      src.onended = () => { if (audio.src === src) { audio.src = null; audio.playing = false; audio.offset = 0; playBtn.replaceChildren(icon('play')); drawWave() } }
      src.start(0, offset)
      audio.src = src
      audio.startedAt = ctx.currentTime - offset
      audio.playing = true
      playBtn.replaceChildren(icon('pause'))
    }
    const pause = () => { audio.offset = pos(); stopAudio(); playBtn.replaceChildren(icon('play')); drawWave() }
    this.toggle = () => (audio.playing ? pause() : start(audio.offset >= dur ? 0 : audio.offset))
    playBtn.disabled = false
    playBtn.onclick = this.toggle
    wave.onclick = (e) => { const rr = wave.getBoundingClientRect(); const off = ((e.clientX - rr.left) / rr.width) * dur; audio.offset = off; start(off) }
    dl.disabled = false
    dl.onclick = () => downloadBlob(encodeWav(tr.samples, tr.sampleRate), `${it.label.replace(/[^\w]+/g, '-').toLowerCase()}.wav`, 'audio/wav')
    audio.offset = 0
    cancelAnimationFrame(this.raf)
    const tick = () => { if (!wave.isConnected) return; drawWave(); this.raf = requestAnimationFrame(tick) }
    tick()
    if (this.autoplay !== false) start(0)
  },
}

// ---------------------------------------------------------------------------------------------
// app bar, keyboard, start
// ---------------------------------------------------------------------------------------------

const TABS = [stylesTab, spritesTab, levelsTab, screensTab, scriptsTab, musicTab]

function showShortcuts() {
  modal('Keyboard shortcuts', shortcutsTable([
    ['Navigate', [['1 … 6', 'Switch tab'], ['↑ ↓', 'Previous / next item'], ['/', 'Filter the list'], ['[', 'Toggle the list'], [']', 'Toggle the details']]],
    ['View', [['+ / −', 'Zoom in / out'], ['0', 'Fit to view'], ['G', 'Tile grid'], ['Ctrl wheel', 'Zoom at the pointer'], ['Wheel', 'Pan'], ['Esc', 'Clear the selection']]],
    ['Play', [['Space', 'Play / pause (music, animations)'], ['?', 'This help']]],
  ]), { narrow: false })
}

function toggleSide(which) {
  layout.classList.toggle(which === 'side' ? 'no-side' : 'no-details')
  localStorage.setItem(`l2i-${which}`, layout.classList.contains(which === 'side' ? 'no-side' : 'no-details') ? '0' : '1')
}

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
  if (document.querySelector('.modal-backdrop')) return
  if (isTyping(e.target)) return
  const k = e.key
  const tabIdx = '123456'.indexOf(k)
  if (tabIdx >= 0 && TABS[tabIdx]) { e.preventDefault(); go({ tab: TABS[tabIdx].id }, { push: true }); return }
  if (k === '/') { e.preventDefault(); ui.list?.focusSearch(); return }
  if (k === '?') { e.preventDefault(); showShortcuts(); return }
  if (k === '[') { toggleSide('side'); return }
  if (k === ']') { toggleSide('details'); return }
  if ((k === 'ArrowDown' || k === 'ArrowUp' || k === 'PageDown' || k === 'PageUp') && ui.list && !e.target.closest?.('.listbox-items')) { e.preventDefault(); ui.list.onKey(e); return }
  if (k === ' ') {
    const tab = current.tab
    if (tab === musicTab && tab.toggle) { e.preventDefault(); tab.toggle(); return }
    const anim = details.querySelector('[data-anim]')
    if (tab.toggleAnim && (tab === screensTab || current.route.view === 'objects')) { e.preventDefault(); tab.toggleAnim(); return }
    if (anim) { e.preventDefault(); anim.toggle(); return }
    return
  }
  if (current.tab?.mode !== 'viewport' || !ui.vp.scene) return
  if (k === '+' || k === '=') { e.preventDefault(); ui.vp.zoomBy(1) }
  else if (k === '-' || k === '_') { e.preventDefault(); ui.vp.zoomBy(-1) }
  else if (k === '0') { e.preventDefault(); ui.vp.fit() }
  else if (k === 'g' || k === 'G') toggleGrid()
  else if (k === 'Escape') { ui.vp.select(null, false); statusSel.textContent = ''; current.tab.baseDetails ? current.tab.baseDetails() : setDetails(current.tab.base ?? current.tab.info ?? []) }
})

// app bar
$('#brand-mark').replaceWith(brandMark(22))
$('#brand').onclick = (e) => { e.preventDefault(); go({ tab: 'styles' }, { push: true }) }
const tabsEl = $('#tabs')
TABS.forEach((t, i) => tabsEl.append(h('button.tab', { role: 'tab', 'data-tab': t.id, 'aria-selected': 'false', title: `${t.label} (${i + 1})`, on: { click: () => go({ tab: t.id }, { push: true }) } }, icon(t.icon), t.label)))
const right = $('#appbar-right')
right.append(
  h('button.btn.ghost.icon', { title: 'Keyboard shortcuts (?)', on: { click: showShortcuts } }, icon('help')),
  h('a.btn.ghost', { href: 'editor/index.html', title: 'Open the level editor' }, icon('pencil'), 'Editor'),
  h('a.btn', { href: 'game/index.html', title: 'Open the port' }, icon('gamepad'), 'Play the game'))
if (localStorage.getItem('l2i-side') === '0') layout.classList.add('no-side')
if (localStorage.getItem('l2i-details') === '0') layout.classList.add('no-details')

await loadManifest()
mountGameFilesControl(right)
if (gameSourceInfo().kind === 'none') {
  tabsEl.hidden = true
  statusbar.hidden = true
  $('#app').style.gridTemplateRows = '48px 1fr'
  mountEmptyState(layout, { what: 'The inspector browses every asset of the original DOS game: tribe styles, lemming animations, all 124 levels, screens, scripts and music.' })
  layout.style.display = 'block'
} else {
  apply(parseHash())
}
