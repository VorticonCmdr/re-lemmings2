/**
 * A small DOM kit shared by the inspector (ui/app.js) and the port's page (game/shell.js):
 * an element builder, icons, toasts, popovers, modals, a searchable keyboard-driven list, and a
 * pan/zoom viewport for pixel art. No dependencies; styles in theme.css.
 */

/** h('div.cls#id', {attrs, on: {click}}, ...children) */
export function h(tag, attrs, ...children) {
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) {
    if (attrs != null) children.unshift(attrs)
    attrs = {}
  }
  const [, name = 'div', rest = ''] = tag.match(/^([a-z0-9-]*)(.*)$/i)
  const el = document.createElement(name || 'div')
  for (const part of rest.match(/[.#][^.#]+/g) ?? []) {
    if (part[0] === '.') el.classList.add(part.slice(1))
    else el.id = part.slice(1)
  }
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn)
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
    else if (k === 'class') el.className += ` ${v}`
    else if (k === 'html') el.innerHTML = v
    else if (k in el && typeof v !== 'string') el[k] = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  append(el, children)
  return el
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue
    el.append(c instanceof Node ? c : document.createTextNode(String(c)))
  }
}

export const $ = (sel, root = document) => root.querySelector(sel)
export const clear = (el) => { el.replaceChildren(); return el }
export const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
export const hex = (n, w = 2) => n.toString(16).toUpperCase().padStart(w, '0')

/** true when keyboard input should go to the focused element (text fields, selects) */
export const isTyping = (t = document.activeElement) => !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) && !(t.type === 'range' || t.type === 'checkbox')

// ---------------------------------------------------------------------------------------------
// icons (24x24 stroke icons, currentColor)
// ---------------------------------------------------------------------------------------------

const P = {
  tiles: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  sprite: '<path d="M8 3h8v3h3v5h-2v3h2v4h-3v3h-3v-3h-2v3H8v-3H5v-4h2v-3H5V6h3z"/>',
  map: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z"/><path d="M9 4v14M15 6v14"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
  code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  play: '<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none"/>',
  restart: '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>',
  prev: '<path d="M19 20 9 12l10-8z" fill="currentColor"/><path d="M5 19V5"/>',
  next: '<path d="m5 4 10 8-10 8z" fill="currentColor"/><path d="M19 5v14"/>',
  zoomIn: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/>',
  zoomOut: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M8 11h6"/>',
  fit: '<path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4"/>',
  grid: '<path d="M3 9h18M3 15h18M9 3v18M15 3v18"/><rect x="3" y="3" width="18" height="18" rx="2"/>',
  checker: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 12h18M12 3v18" /><path d="M3 3h9v9H3zM12 12h9v9h-9z" fill="currentColor" opacity=".35" stroke="none"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
  reset: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 0 1 4.9.7c0 1.7-2.4 2.3-2.4 3.8M12 17h.01"/>',
  volume: '<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor" opacity=".2"/><path d="M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>',
  mute: '<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor" opacity=".2"/><path d="M11 5 6 9H3v6h3l5 4zM16 9l5 6M21 9l-5 6"/>',
  fullscreen: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  exitFullscreen: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/>',
  settings: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  display: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  gamepad: '<rect x="2" y="7" width="20" height="11" rx="5"/><path d="M7 11v3M5.5 12.5h3M15 12h.01M18 13h.01"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  speed: '<path d="M4 18 11 12 4 6zM13 18l7-6-7-6z" fill="currentColor" opacity=".25"/><path d="M4 18 11 12 4 6zM13 18l7-6-7-6z"/>',
  loop: '<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>',
  wave: '<path d="M2 12h2l2-6 3 12 3-14 3 16 3-10 2 4h2"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  pencil: '<path d="M4 20h4L19 9a2.83 2.83 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  stamp: '<path d="M9 14V9.5A3 3 0 1 1 15 9.5V14"/><path d="M5 14h14a1 1 0 0 1 1 1v2H4v-2a1 1 0 0 1 1-1zM6 20h12"/>',
  eraser: '<path d="m7 21-4.3-4.3a1 1 0 0 1 0-1.4l9.6-9.6a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L13 21"/><path d="M22 21H7M5 11l9 9"/>',
  fill: '<path d="m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2a2 2 0 0 0 2.8 0z"/><path d="M5 2l5 5M2 13h15"/><path d="M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4z"/>',
  select: '<path d="M5 3h2M11 3h2M17 3h2M3 5v2M3 11v2M3 17v2M21 5v2M21 11v2M5 21h2M11 21h2M3 3v0M21 3v0M3 21v0"/><path d="m13 13 7 2.5-3 1.5-1.5 3z" fill="currentColor"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx="1.5" fill="currentColor" fill-opacity=".25"/>',
  eyedropper: '<path d="m2 22 1-1h3l9-9M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3z"/>',
  hand: '<path d="M18 11V6a2 2 0 0 0-4 0v0M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.4l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15"/>',
  object: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l4 2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>',
  save: '<path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v5h8M7 21v-7h10v7"/>',
  upload: '<path d="M12 20V9M7 14l5-5 5 5M5 4h14"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  error: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>',
  grip: '<path d="M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01" stroke-width="3"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  duplicate: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2M14 11v6M11 14h6"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  steel: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 15 15 3M9 21 21 9M3 9l6-6M15 21l6-6"/>',
  swap: '<path d="M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7"/>',
  crosshair: '<circle cx="12" cy="12" r="9"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
  home: '<path d="m3 11 9-8 9 8M5 9v11h5v-6h4v6h5V9"/>',
}

export function icon(name, cls = '') {
  const span = document.createElement('span')
  span.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="${cls}">${P[name] ?? ''}</svg>`
  return span.firstChild
}

/** the brand mark: a pixel lemming (green hair, blue robe) */
export function brandMark(size = 22) {
  const rows = [
    '..GGG...',
    '.GGGGG..',
    '..GSS...',
    '..SSS...',
    '..BBB...',
    '.BBBBS..',
    '.SBBB...',
    '..BBB...',
    '..B.B...',
    '.SS.SS..',
  ]
  const col = { G: '#5fd35f', S: '#f4c7a1', B: '#5876ff' }
  let r = ''
  rows.forEach((row, y) => [...row].forEach((c, x) => { if (col[c]) r += `<rect x="${x + 1}" y="${y}" width="1" height="1" fill="${col[c]}"/>` }))
  const span = document.createElement('span')
  span.innerHTML = `<svg class="brand-mark" viewBox="0 0 10 10" width="${size}" height="${size}" shape-rendering="crispEdges" aria-hidden="true">${r}</svg>`
  return span.firstChild
}

// ---------------------------------------------------------------------------------------------
// toasts, popovers, modals
// ---------------------------------------------------------------------------------------------

let toastBox = null
/** toast('Saved', {error, action: {label, run}, timeout}) */
export function toast(message, { error = false, action, timeout = error ? 7000 : 3200 } = {}) {
  toastBox ??= document.body.appendChild(h('div.toasts', { role: 'status', 'aria-live': 'polite' }))
  const el = h('div.toast', { class: error ? 'error' : '' }, h('span', message))
  if (action) el.append(h('button.btn.sm', { on: { click: () => { action.run(); el.remove() } } }, action.label))
  toastBox.append(el)
  if (timeout) setTimeout(() => el.remove(), timeout)
  return el
}

let openPop = null
/** a popover below/above `anchor`; returns {el, close}. Closes on outside click / Escape. */
export function popover(anchor, content, { align = 'end', onClose } = {}) {
  if (openPop) { const same = openPop.anchor === anchor; openPop.close(); if (same) return null }
  const el = h('div.popover', { role: 'dialog' }, content)
  document.body.append(el)
  const place = () => {
    const r = anchor.getBoundingClientRect()
    const w = el.offsetWidth
    const hgt = el.offsetHeight
    let left = align === 'end' ? r.right - w : align === 'center' ? r.left + r.width / 2 - w / 2 : r.left
    left = Math.max(8, Math.min(left, innerWidth - w - 8))
    let top = r.bottom + 6
    if (top + hgt > innerHeight - 8) top = Math.max(8, r.top - hgt - 6)
    el.style.left = `${left}px`
    el.style.top = `${top}px`
  }
  place()
  const onDown = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) close() }
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); anchor.focus?.() } }
  const close = () => {
    el.remove()
    document.removeEventListener('pointerdown', onDown, true)
    document.removeEventListener('keydown', onKey, true)
    removeEventListener('resize', close)
    if (openPop?.el === el) openPop = null
    onClose?.()
  }
  setTimeout(() => document.addEventListener('pointerdown', onDown, true))
  document.addEventListener('keydown', onKey, true)
  addEventListener('resize', close)
  openPop = { el, close, anchor }
  el.querySelector('button, input, select')?.focus({ preventScroll: true })
  return openPop
}

/** a modal dialog; returns {el, body, close} */
export function modal(title, body, { narrow = false, onClose, headExtra } = {}) {
  const prevFocus = document.activeElement
  const box = h('div.modal', { class: narrow ? 'narrow' : '', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div.modal-head', h('h2', title), headExtra, h('div.spacer'), h('button.btn.ghost.icon', { title: 'Close (Esc)', 'aria-label': 'Close', on: { click: () => close() } }, icon('close'))),
    h('div.modal-body', body))
  const back = h('div.modal-backdrop', { on: { pointerdown: (e) => { if (e.target === back) close() } } }, box)
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() } }
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); onClose?.(); prevFocus?.focus?.({ preventScroll: true }) }
  document.addEventListener('keydown', onKey, true)
  document.body.append(back)
  return { el: box, body: box.querySelector('.modal-body'), close }
}

/** a yes/no dialog; resolves true when confirmed */
export function confirmDialog(title, text, { ok = 'OK', cancel = 'Cancel', danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false
    const finish = (v) => { if (done) return; done = true; m.close(); resolve(v) }
    const okBtn = h('button.btn', { class: danger ? 'danger' : 'primary', on: { click: () => finish(true) } }, ok)
    const m = modal(title, h('div', h('p', { style: { margin: '0 0 18px', color: 'var(--text-2)' } }, text),
      h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end' } }, h('button.btn', { on: { click: () => finish(false) } }, cancel), okBtn)), { narrow: true, onClose: () => { if (!done) { done = true; resolve(false) } } })
    okBtn.focus()
  })
}

/** a keyboard-shortcut reference: groups [[title, [[keys, what], ...]], ...] */
export function shortcutsTable(groups) {
  return h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '18px 28px' } },
    groups.map(([title, rows]) => h('div',
      h('div.menu-label', { style: { padding: '0 0 6px' } }, title),
      rows.map(([keys, what]) => h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '14px', padding: '5px 0', borderBottom: '1px solid var(--border)' } },
        h('span', { style: { color: 'var(--text-2)' } }, what),
        h('span', { style: { display: 'flex', gap: '3px', flex: 'none' } }, keys.split(' ').map((k) => (k === '/' || k === 'or' ? h('span.muted', { style: { padding: '0 2px' } }, k) : h('kbd', k)))))))))
}

export function downloadBlob(data, filename, type = 'application/octet-stream') {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }))
  const a = h('a', { href: url, download: filename })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function copyText(text, what = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(what) } catch { toast('Copy failed', { error: true }) }
}

// ---------------------------------------------------------------------------------------------
// ListBox: a filterable, keyboard-driven list (sidebar)
// ---------------------------------------------------------------------------------------------

/**
 * items: [{id, label, sub?, meta?, group?, swatch?: css color(s), keywords?}]
 * new ListBox({ placeholder, onSelect(id, item), searchable })
 */
export class ListBox {
  constructor({ placeholder = 'Filter', onSelect = () => {}, searchable = true, emptyText = 'Nothing matches' } = {}) {
    this.onSelect = onSelect
    this.items = []
    this.selected = null
    this.query = ''
    this.emptyText = emptyText
    this.el = h('div.listbox')
    if (searchable) {
      this.input = h('input.input', { type: 'search', placeholder, spellcheck: false, 'aria-label': placeholder })
      this.input.addEventListener('input', () => { this.query = this.input.value.trim().toLowerCase(); this.render() })
      this.input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter') { e.preventDefault(); this.move(e.key === 'ArrowUp' ? -1 : e.key === 'Enter' ? 0 : 1) }
        if (e.key === 'Escape' && this.input.value) { e.stopPropagation(); this.input.value = ''; this.query = ''; this.render() }
      })
      this.el.append(h('div.search.listbox-search', icon('search'), this.input, h('kbd', '/')))
    }
    this.list = h('div.listbox-items', { role: 'listbox', tabindex: 0 })
    this.list.addEventListener('keydown', (e) => this.onKey(e))
    this.el.append(this.list)
  }

  setItems(items, selected = this.selected) {
    this.items = items
    this.selected = selected
    this.render()
  }

  visible() {
    if (!this.query) return this.items
    const q = this.query.split(/\s+/)
    return this.items.filter((it) => {
      const hay = `${it.label} ${it.sub ?? ''} ${it.meta ?? ''} ${it.group ?? ''} ${it.keywords ?? ''}`.toLowerCase()
      return q.every((w) => hay.includes(w))
    })
  }

  render() {
    const vis = this.visible()
    this.rows = new Map()
    const frag = document.createDocumentFragment()
    let group
    for (const it of vis) {
      if (it.group && it.group !== group) { group = it.group; frag.append(h('div.listbox-group', group)) }
      const row = h('div.listbox-item', { role: 'option', 'aria-selected': String(it.id === this.selected), title: it.title ?? '' },
        it.swatch ? h('span.listbox-swatch', { style: { background: it.swatch } }) : null,
        it.lead != null ? h('span.listbox-lead', it.lead) : null,
        h('span.listbox-label', h('span', it.label), it.sub ? h('small', it.sub) : null),
        it.meta != null ? h('span.listbox-meta', it.meta) : null)
      row.addEventListener('click', () => this.select(it.id, true))
      this.rows.set(it.id, row)
      frag.append(row)
    }
    if (!vis.length) frag.append(h('div.listbox-empty', this.emptyText))
    this.list.replaceChildren(frag)
    this.reveal()
  }

  reveal() {
    const row = this.rows?.get(this.selected)
    if (row) row.scrollIntoView({ block: 'nearest' })
  }

  select(id, notify = true) {
    if (this.selected === id && !notify) return
    this.rows?.get(this.selected)?.setAttribute('aria-selected', 'false')
    this.selected = id
    const row = this.rows?.get(id)
    row?.setAttribute('aria-selected', 'true')
    this.reveal()
    if (notify) this.onSelect(id, this.items.find((i) => i.id === id))
  }

  /** moves the selection by `d` visible rows (0: the first visible if none selected) */
  move(d) {
    const vis = this.visible()
    if (!vis.length) return
    let i = vis.findIndex((x) => x.id === this.selected)
    if (i < 0) i = 0
    else i = Math.max(0, Math.min(vis.length - 1, i + d))
    if (vis[i].id !== this.selected || d === 0) this.select(vis[i].id, true)
  }

  onKey(e) {
    const page = Math.max(1, Math.floor(this.list.clientHeight / 34))
    const map = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -1e9, End: 1e9 }
    if (e.key in map) { e.preventDefault(); this.move(map[e.key]) }
  }

  focusSearch() { this.input?.focus(); this.input?.select() }
}

// ---------------------------------------------------------------------------------------------
// Viewport: pan / zoom view of a pixel-art "scene" canvas, with hover / selection boxes
// ---------------------------------------------------------------------------------------------

const ZOOMS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32]

let checkerTile = null
function checkerPattern(ctx, size) {
  checkerTile ??= (() => {
    const c = new OffscreenCanvas(16, 16)
    const g = c.getContext('2d')
    const cs = getComputedStyle(document.documentElement)
    g.fillStyle = cs.getPropertyValue('--checker-a').trim() || '#1b1d23'
    g.fillRect(0, 0, 16, 16)
    g.fillStyle = cs.getPropertyValue('--checker-b').trim() || '#23262e'
    g.fillRect(0, 0, 8, 8)
    g.fillRect(8, 8, 8, 8)
    return c
  })()
  const p = ctx.createPattern(checkerTile, 'repeat')
  p.setTransform(new DOMMatrix().scale(size / 16))
  return p
}

/**
 * new Viewport(container, { onHover(hit|null), onSelect(hit|null), onZoom(z) })
 *   .setScene({ canvas, hit(x, y) -> {rect:[x,y,w,h], status, ...}|null, overlay(ctx, t), grid: [w, h], fit,
 *               tool?: {down, move, up, cancel?, leave?, cursor} (see bind), freePan?: px kept in view, dragPans? })
 *   .redraw()  .zoomBy(+1|-1)  .fit()  .setZoom(z)  .reveal(rect)
 */
export class Viewport {
  constructor(container, { onHover = () => {}, onSelect = () => {}, onZoom = () => {} } = {}) {
    this.el = container
    this.canvas = h('canvas.viewport-canvas', { tabindex: -1 })
    this.el.append(this.canvas)
    this.ctx = this.canvas.getContext('2d')
    this.onHover = onHover
    this.onSelect = onSelect
    this.onZoom = onZoom
    this.scene = null
    this.zoom = 1
    this.ox = 0
    this.oy = 0
    this.hover = null
    this.selection = null
    this.checker = true
    this.showGrid = false
    this.dpr = 1
    new ResizeObserver(() => this.resize()).observe(this.el)
    this.bind()
  }

  get vw() { return this.el.clientWidth }
  get vh() { return this.el.clientHeight }

  resize() {
    const dpr = devicePixelRatio || 1
    this.dpr = dpr
    this.canvas.width = Math.max(1, Math.round(this.vw * dpr))
    this.canvas.height = Math.max(1, Math.round(this.vh * dpr))
    this.canvas.style.width = `${this.vw}px`
    this.canvas.style.height = `${this.vh}px`
    if (this.scene && !this.placed) this.fit()
    else this.clamp()
    this.redraw()
  }

  /** fit: 'width' | 'all' | number (zoom) ; keepView keeps zoom and position (same-size scene) */
  setScene(scene, { keepView = false } = {}) {
    const prev = this.scene
    this.scene = scene
    this.hover = null
    if (!keepView || !prev || prev.canvas.width !== scene.canvas.width || prev.canvas.height !== scene.canvas.height) {
      this.selection = null
      this.placed = false
      if (this.vw > 0) this.fit()
    }
    this.redraw()
  }

  clear() { this.scene = null; this.selection = null; this.hover = null; this.redraw() }

  fit(mode = this.scene?.fit ?? 'all') {
    if (!this.scene || this.vw <= 0) return
    const { width: cw, height: ch } = this.scene.canvas
    const pad = 24
    const padL = this.scene.padLeft ?? pad
    const zw = (this.vw - pad - padL) / cw
    const zh = (this.vh - pad * 2) / ch
    let z = typeof mode === 'number' ? mode : mode === 'width' ? zw : Math.min(zw, zh)
    if (typeof mode !== 'number') {
      const cap = this.scene.maxFit ?? 8
      z = z >= 1 ? Math.min(cap, Math.floor(z)) : Math.max(0.1, z)
    }
    this.zoom = z
    this.ox = Math.round(padL + (this.vw - pad - padL - cw * z) / 2)
    this.oy = Math.round(ch * z > this.vh - pad * 2 ? pad : (this.vh - ch * z) / 2)
    this.placed = true
    this.clamp()
    this.onZoom(this.zoom)
    this.redraw()
  }

  setZoom(z, ax = this.vw / 2, ay = this.vh / 2) {
    z = Math.max(ZOOMS[0], Math.min(ZOOMS[ZOOMS.length - 1], z))
    if (!this.scene) return
    this.ox = ax - ((ax - this.ox) * z) / this.zoom
    this.oy = ay - ((ay - this.oy) * z) / this.zoom
    this.zoom = z
    this.clamp()
    this.onZoom(z)
    this.redraw()
  }

  zoomBy(dir, ax, ay) {
    const i = ZOOMS.findIndex((s) => s >= this.zoom - 1e-6)
    const cur = i < 0 ? ZOOMS.length - 1 : i
    const exact = Math.abs(ZOOMS[cur] - this.zoom) < 1e-6
    const next = dir > 0 ? ZOOMS[Math.min(ZOOMS.length - 1, exact ? cur + 1 : cur)] : ZOOMS[Math.max(0, cur - 1)]
    this.setZoom(next, ax, ay)
  }

  clamp() {
    if (!this.scene) return
    const cw = this.scene.canvas.width * this.zoom
    const ch = this.scene.canvas.height * this.zoom
    const keep = this.scene.freePan
    if (keep) {
      // free panning: at least `keep` pixels of the scene stay in view
      this.ox = Math.min(this.vw - keep, Math.max(keep - cw, this.ox))
      this.oy = Math.min(this.vh - keep, Math.max(keep - ch, this.oy))
      return
    }
    const m = 40
    if (cw <= this.vw - m) this.ox = Math.round((this.vw - cw) / 2)
    else this.ox = Math.min(m, Math.max(this.vw - cw - m, this.ox))
    if (ch <= this.vh - m) this.oy = Math.max(Math.min(this.oy, this.vh - ch - 16), 16)
    else this.oy = Math.min(m, Math.max(this.vh - ch - m, this.oy))
  }

  /** scrolls so that a scene rect is visible */
  reveal([x, y, w, hgt]) {
    const sx = this.ox + x * this.zoom
    const sy = this.oy + y * this.zoom
    const sw = w * this.zoom
    const sh = hgt * this.zoom
    if (sx < 0 || sx + sw > this.vw) this.ox -= sx + sw / 2 - this.vw / 2
    if (sy < 0 || sy + sh > this.vh) this.oy -= sy + sh / 2 - this.vh / 2
    this.clamp()
    this.redraw()
  }

  toScene(cx, cy) {
    return [(cx - this.ox) / this.zoom, (cy - this.oy) / this.zoom]
  }

  redraw() {
    if (this.raf) return
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint() })
  }

  paint() {
    const { ctx, dpr } = this
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    if (!this.scene) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const { canvas } = this.scene
    const z = this.zoom
    const x = this.ox
    const y = this.oy
    const w = canvas.width * z
    const hh = canvas.height * z
    ctx.imageSmoothingEnabled = z < 1
    ctx.imageSmoothingQuality = 'high'
    ctx.fillStyle = this.checker && !this.scene.opaque ? checkerPattern(ctx, Math.max(8, Math.min(16, 8 * z))) : '#000'
    if (this.scene.background && !(this.checker && !this.scene.opaque)) ctx.fillStyle = this.scene.background
    ctx.fillRect(x, y, w, hh)
    ctx.drawImage(canvas, x, y, w, hh)
    if (this.showGrid && this.scene.grid && z >= 2) {
      const [gw, gh] = this.scene.grid
      ctx.strokeStyle = 'rgba(255,255,255,0.09)'
      ctx.lineWidth = 1
      ctx.beginPath()
      for (let gx = 0; gx <= canvas.width; gx += gw) { const px = Math.round(x + gx * z) + 0.5; ctx.moveTo(px, y); ctx.lineTo(px, y + hh) }
      for (let gy = 0; gy <= canvas.height; gy += gh) { const py = Math.round(y + gy * z) + 0.5; ctx.moveTo(x, py); ctx.lineTo(x + w, py) }
      ctx.stroke()
    }
    const t = { x: (sx) => x + sx * z, y: (sy) => y + sy * z, z }
    this.scene.overlay?.(ctx, t)
    if (this.selection?.rect) this.box(this.selection.rect, 'sel')
    if (this.hover?.rect && this.hover.rect !== this.selection?.rect) this.box(this.hover.rect, 'hover')
  }

  box([bx, by, bw, bh], kind) {
    const { ctx } = this
    const x = Math.round(this.ox + bx * this.zoom) + 0.5
    const y = Math.round(this.oy + by * this.zoom) + 0.5
    const w = Math.round(bw * this.zoom)
    const hh = Math.round(bh * this.zoom)
    ctx.lineWidth = 1
    if (kind === 'sel') {
      ctx.strokeStyle = 'rgba(0,0,0,0.8)'
      ctx.strokeRect(x - 2, y - 2, w + 4, hh + 4)
      ctx.strokeStyle = '#7ddc8a'
      ctx.lineWidth = 2
      ctx.strokeRect(x - 1, y - 1, w + 2, hh + 2)
    } else {
      ctx.strokeStyle = 'rgba(0,0,0,0.7)'
      ctx.strokeRect(x - 1, y - 1, w + 2, hh + 2)
      ctx.strokeStyle = 'rgba(255,255,255,0.9)'
      ctx.strokeRect(x, y, w, hh)
    }
  }

  hitAt(e) {
    if (!this.scene?.hit) return null
    const r = this.canvas.getBoundingClientRect()
    const [sx, sy] = this.toScene(e.clientX - r.left, e.clientY - r.top)
    if (sx < 0 || sy < 0 || sx >= this.scene.canvas.width || sy >= this.scene.canvas.height) return null
    return this.scene.hit(Math.floor(sx), Math.floor(sy)) ?? null
  }

  setHover(hit) {
    const same = hit?.rect && this.hover?.rect && hit.rect.join() === this.hover.rect.join()
    this.hover = hit
    if (!same) { this.onHover(hit); this.redraw() }
  }

  select(hit, notify = true) {
    this.selection = hit
    if (notify) this.onSelect(hit)
    this.redraw()
  }

  /** the canvas cursor: a pan hand while Space is held or a pan runs, else the scene tool's */
  updateCursor(sx, sy) {
    const t = this.scene?.tool
    let cur = ''
    if (this.panning) cur = 'grabbing'
    else if (this.spaceHeld && t) cur = 'grab'
    else if (t?.cursor) cur = typeof t.cursor === 'function' ? (sx === undefined ? '' : t.cursor(sx, sy)) : t.cursor
    if (cur !== this.canvas.style.cursor) this.canvas.style.cursor = cur
  }

  /**
   * Pointer handling. Without a scene tool: drag pans (after a few pixels), a click selects the
   * hit. With `scene.tool = {down(sx, sy, e), move(sx, sy, e), up(sx, sy, e), cancel?(), leave?(),
   * cursor}` (scene coordinates, fractional): the left button goes to the tool (move also while
   * hovering, e.buttons === 0); pan stays on the middle button, Space + drag, the wheel, two
   * fingers (pinch zooms) and `scene.dragPans`. A second finger cancels a running tool stroke.
   */
  bind() {
    const c = this.canvas
    const pointers = new Map()
    let drag = null
    let pinch = null
    this.spaceHeld = false
    this.panning = false
    const local = (e) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] }
    const scenePos = (e) => { const [x, y] = local(e); return this.toScene(x, y) }
    const tool = () => this.scene?.tool
    const setPanning = (on) => { this.panning = on; this.el.classList.toggle('panning', on); this.updateCursor() }
    const pinchState = () => {
      const [a, b] = [...pointers.values()]
      const r = c.getBoundingClientRect()
      return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top }
    }
    addEventListener('keydown', (e) => {
      if (e.code !== 'Space' || !tool() || isTyping(e.target) || e.metaKey || e.ctrlKey) return
      if (document.querySelector('.modal-backdrop')) return
      e.preventDefault()
      if (!this.spaceHeld) { this.spaceHeld = true; this.el.classList.add('pan-mode'); this.updateCursor() }
    })
    const spaceUp = () => { if (this.spaceHeld) { this.spaceHeld = false; this.el.classList.remove('pan-mode'); this.updateCursor() } }
    addEventListener('keyup', (e) => { if (e.code === 'Space') spaceUp() })
    addEventListener('blur', spaceUp)

    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.button !== 1) return
      if (e.button === 1) e.preventDefault()
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      c.setPointerCapture(e.pointerId)
      c.focus({ preventScroll: true })
      if (pointers.size === 2) {
        if (drag?.kind === 'tool') tool()?.cancel?.()
        drag = null
        const p = pinchState()
        pinch = { ...p, zoom: this.zoom, sx: (p.mx - this.ox) / this.zoom, sy: (p.my - this.oy) / this.zoom }
        setPanning(false)
        return
      }
      if (pointers.size > 2) return
      const t = tool()
      const pan = e.button === 1 || this.spaceHeld || !t || !!this.scene?.dragPans
      if (t && !pan) {
        drag = { kind: 'tool', id: e.pointerId }
        const [sx, sy] = scenePos(e)
        t.down(sx, sy, e)
        this.updateCursor(sx, sy)
        return
      }
      // with a tool (or the middle button) the pan starts at once; without, after 4 px (else it is a click)
      const now = !!t || e.button === 1
      drag = { kind: 'pan', id: e.pointerId, x: e.clientX, y: e.clientY, ox: this.ox, oy: this.oy, moved: now }
      if (now) setPanning(true)
    })
    c.addEventListener('pointermove', (e) => {
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pinch) {
        if (pointers.size < 2) return
        const p = pinchState()
        const z = Math.max(ZOOMS[0], Math.min(ZOOMS[ZOOMS.length - 1], pinch.zoom * (p.d / pinch.d)))
        this.zoom = z
        this.ox = p.mx - pinch.sx * z
        this.oy = p.my - pinch.sy * z
        this.clamp()
        this.onZoom(z)
        this.redraw()
        return
      }
      if (drag?.kind === 'tool') {
        if (e.pointerId !== drag.id) return
        const [sx, sy] = scenePos(e)
        tool()?.move(sx, sy, e)
        return
      }
      if (drag?.kind === 'pan') {
        if (e.pointerId !== drag.id) return
        const dx = e.clientX - drag.x
        const dy = e.clientY - drag.y
        if (!drag.moved && Math.hypot(dx, dy) > 4) { drag.moved = true; setPanning(true) }
        if (drag.moved) { this.ox = drag.ox + dx; this.oy = drag.oy + dy; this.clamp(); this.redraw() }
        return
      }
      const t = tool()
      if (t) { const [sx, sy] = scenePos(e); t.move(sx, sy, e); this.updateCursor(sx, sy) }
      this.setHover(this.hitAt(e))
    })
    const end = (e) => {
      pointers.delete(e.pointerId)
      if (pinch) { if (pointers.size < 2) pinch = null; return }
      if (!drag || e.pointerId !== drag.id) return
      const d = drag
      drag = null
      if (d.kind === 'tool') {
        const t = tool()
        const [sx, sy] = scenePos(e)
        if (e.type === 'pointercancel') t?.cancel?.()
        else t?.up(sx, sy, e)
        this.updateCursor(sx, sy)
        return
      }
      setPanning(false)
      if (!d.moved && e.type === 'pointerup' && !tool()) {
        const hit = this.hitAt(e)
        if (hit) this.select(hit)
      }
    }
    c.addEventListener('pointerup', end)
    c.addEventListener('pointercancel', end)
    c.addEventListener('pointerleave', () => { if (!drag && !pinch) { this.setHover(null); tool()?.leave?.() } })
    c.addEventListener('wheel', (e) => {
      if (!this.scene) return
      e.preventDefault()
      const r = c.getBoundingClientRect()
      if (e.ctrlKey || e.metaKey) {
        // trackpad pinch arrives as ctrl+wheel with small deltas: zoom continuously
        const z = this.zoom * Math.exp(-e.deltaY * (Math.abs(e.deltaY) < 50 ? 0.01 : 0.0025))
        this.setZoom(z, e.clientX - r.left, e.clientY - r.top)
      } else {
        const k = e.deltaMode === 1 ? 16 : 1
        this.ox -= (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * k
        this.oy -= (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * k
        this.clamp()
        this.redraw()
        this.setHover(this.hitAt(e))
      }
      const t = tool()
      if (t && !drag) { const [sx, sy] = scenePos(e); t.move(sx, sy, e) }
    }, { passive: false })
  }
}

/** an offscreen scene canvas of size w x h (a real canvas: drawImage / toBlob both work) */
export function sceneCanvas(w, hgt) {
  const c = document.createElement('canvas')
  c.width = Math.max(1, w)
  c.height = Math.max(1, hgt)
  return c
}

/** palette-indexed pixels -> RGBA ImageData (index 0 transparent unless `opaque`) */
export function indexedToImageData(pixels, w, hgt, palette, { opaque = false, transparent = 0 } = {}) {
  const img = new ImageData(Math.max(1, w), Math.max(1, hgt))
  const d = img.data
  for (let i = 0; i < w * hgt; i++) {
    const idx = pixels[i]
    if (!opaque && idx === transparent) continue
    const c = palette[idx] ?? [255, 0, 255]
    const o = i * 4
    d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 255
  }
  return img
}

/** draws indexed pixels at (x, y) of a 2D context (1:1) */
export function putIndexed(ctx, pixels, w, hgt, palette, x, y, opts) {
  if (w <= 0 || hgt <= 0) return
  const img = indexedToImageData(pixels, w, hgt, palette, opts)
  if (opts?.opaque) { ctx.putImageData(img, x, y); return }
  // putImageData ignores compositing: go through a temporary canvas to keep what's below
  const t = new OffscreenCanvas(w, hgt)
  t.getContext('2d').putImageData(img, 0, 0)
  ctx.drawImage(t, x, y)
}

/** 16-bit PCM WAV bytes from float samples */
export function encodeWav(samples, sampleRate) {
  const n = samples.length
  const buf = new ArrayBuffer(44 + n * 2)
  const v = new DataView(buf)
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ')
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  str(36, 'data'); v.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true)
  return new Uint8Array(buf)
}
