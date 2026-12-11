/**
 * The editing screen: app bar (name, undo/redo, history, problems, Test play, Export), the
 * palette, the canvas with its tool rail and options bar, the right panel and the status bar,
 * plus every keyboard shortcut.
 */
import { h, icon, popover, modal, shortcutsTable, toast, isTyping, brandMark } from '../ui/kit.js'
import { TRIBES, TRIBE_COLORS } from '../ui/names.js'
import { NAME_SIZE } from '../lib/level.js'
import { isEmptyObject, OBJECT_TYPES } from '../lib/levelmodel.js'
import { Editor } from './editor.js'
import { TOOLS, TOOL_ORDER } from './tools.js'
import { mountPalette } from './palette.js'
import { mountPanel, revealProblem, saveSelectionAsStamp } from './panel.js'
import { copySelection, cutSelection, deleteSelection, paste, nudge, selectAll } from './commands.js'
import { testPlay, openExport } from './exporter.js'
import { slotLabel } from './slots.js'

const mod = navigator.platform?.startsWith('Mac') || /Mac/.test(navigator.userAgent) ? '⌘' : 'Ctrl'
const SIDE_KEY = 'l2-editor-sides'

export const SHORTCUTS = [
  ['Tools', [['V', 'Select / move'], ['B', 'Stamp'], ['E', 'Erase'], ['R', 'Rectangle'], ['G', 'Fill'], ['I', 'Pick tile (or Alt-click)'], ['O', 'Object'], ['H', 'Pan tool'], ['Space', 'Hold to pan']]],
  ['Paint', [['X', 'Foreground / background'], ['S', 'Steel on / off'], ['[ / ]', 'Eraser size'], ['Shift click', 'Stamp a line'], ['Alt drag', 'Rectangle / fill: clear']]],
  ['Edit', [[`${mod} Z`, 'Undo'], [`${mod} Shift Z`, 'Redo'], [`${mod} C / ${mod} X`, 'Copy / cut'], [`${mod} V`, 'Paste at the pointer'], [`${mod} D`, 'Duplicate object'], [`${mod} A`, 'Select all'], ['Del', 'Delete selection / object'], ['← ↑ → ↓', 'Nudge (Shift: 4 cells)'], ['Esc', 'Cancel / deselect']]],
  ['View & level', [['+ / −', 'Zoom'], ['0', 'Fit the map'], ['1', 'Actual size'], ['Shift G', 'Grid'], ['L', 'Layers'], ['T', 'Test play'], [`${mod} E`, 'Export'], [`${mod} S`, 'Save now'], ['\u2215', 'Filter the palette'], ['?', 'This sheet']]],
]

/**
 * Mounts the workspace for a document. Returns {editor, dispose}.
 * @param {{appbar, main, statusbar}} shell  the page's regions
 */
export function mountWorkspace(shell, record, level, style, { onHome }) {
  const ws = h('div.ws')
  const palEl = h('aside.ws-pal', { 'aria-label': 'Palette' })
  const panelEl = h('aside.ws-panel', { 'aria-label': 'Level properties' })
  const vpEl = h('div.viewport.ed-viewport')
  const rail = h('div.rail', { role: 'toolbar', 'aria-label': 'Tools', 'aria-orientation': 'vertical' })
  const optbar = h('div.optbar')
  const stage = h('section.ws-stage', optbar, h('div.ws-canvas', rail, vpEl))
  ws.append(palEl, stage, panelEl)
  shell.main.replaceChildren(ws)
  const sides = JSON.parse(localStorage.getItem(SIDE_KEY) ?? '{}')
  const narrow = matchMedia('(max-width: 1100px)')
  if (sides.pal === false) ws.classList.add('no-pal')
  if (sides.panel === false || narrow.matches) ws.classList.add('no-panel')

  const ed = new Editor(vpEl, record, level, style)
  window.l2editor = ed // for the console (and scripted checks)
  const palette = mountPalette(palEl, ed)
  const panel = mountPanel(panelEl, ed)

  // ---------------------------------------------------------------------------- app bar
  const nameIn = h('input.doc-name', { type: 'text', maxlength: NAME_SIZE, spellcheck: false, 'aria-label': 'Level name', title: 'Level name (as the game shows it)' })
  nameIn.addEventListener('input', () => ed.run('Rename level', () => ed.hist.setField('name', nameIn.value), { coalesce: 'name' }))
  nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { nameIn.blur(); vpEl.querySelector('canvas').focus() } })
  nameIn.addEventListener('blur', () => ed.hist.seal())
  const tribeChip = h('span.chip.tribe-chip')
  const saveEl = h('span.save-state', { 'aria-live': 'polite' })
  const undoBtn = h('button.btn.ghost.icon', { title: `Undo (${mod}+Z)`, 'aria-label': 'Undo', on: { click: () => ed.hist.undo() } }, icon('undo'))
  const redoBtn = h('button.btn.ghost.icon', { title: `Redo (${mod}+Shift+Z)`, 'aria-label': 'Redo', on: { click: () => ed.hist.redo() } }, icon('redo'))
  const histBtn = h('button.btn.ghost.icon', { title: 'History', 'aria-label': 'History' }, icon('history'))
  histBtn.onclick = () => openHistory(histBtn, ed)
  const probBtn = h('button.prob-chip', { title: 'Problems' })
  probBtn.onclick = () => openProblems(probBtn, ed, () => { showPanel(true); panel.show('check') })
  const testBtn = h('button.btn', { title: 'Play this level in the port (T)', on: { click: () => testPlay(ed) } }, icon('play'), h('span.lbl', 'Test play'))
  const exportBtn = h('button.btn.primary', { title: `Export (${mod}+E)`, on: { click: () => openExport(ed) } }, icon('download'), h('span.lbl', 'Export'))
  const palToggle = h('button.btn.ghost.icon', { title: 'Palette ([)', 'aria-label': 'Toggle palette', on: { click: () => showPal() } }, icon('sidebar'))
  const panelToggle = h('button.btn.ghost.icon', { title: 'Properties (])', 'aria-label': 'Toggle properties', on: { click: () => showPanel() } }, icon('panel'))
  const help = h('button.btn.ghost.icon', { title: 'Keyboard shortcuts (?)', 'aria-label': 'Keyboard shortcuts', on: { click: showShortcuts } }, icon('help'))
  const home = h('a.brand', { href: '#', title: 'My levels', on: { click: (e) => { e.preventDefault(); onHome() } } }, brandMark(22), h('span.brand-text', 'Level editor'))
  shell.appbar.replaceChildren(home, h('div.sep'),
    h('div.doc-title', nameIn, tribeChip, saveEl),
    h('div.spacer'),
    h('div.group', undoBtn, redoBtn, histBtn),
    h('div.sep'),
    probBtn, testBtn, exportBtn,
    h('div.sep'),
    palToggle, panelToggle, help, shell.filesSlot)

  function updateBar() {
    const l = ed.level
    if (document.activeElement !== nameIn) nameIn.value = l.name ?? ''
    nameIn.style.width = `${Math.max(8, Math.min(26, (l.name ?? '').length + 1))}ch`
    tribeChip.replaceChildren(h('span.dot', { style: { color: TRIBE_COLORS[l.style] } }), TRIBES[l.style], h('span.muted', `· ${slotLabel(ed.slot)}`))
    tribeChip.title = `Tribe ${TRIBES[l.style]}; exports to ${slotLabel(ed.slot)}`
    undoBtn.disabled = !ed.hist.canUndo
    redoBtn.disabled = !ed.hist.canRedo
    const last = ed.hist.past[ed.hist.past.length - 1]
    const next = ed.hist.future[ed.hist.future.length - 1]
    undoBtn.title = last ? `Undo ${last.label} (${mod}+Z)` : 'Nothing to undo'
    redoBtn.title = next ? `Redo ${next.label} (${mod}+Shift+Z)` : 'Nothing to redo'
    document.title = `${(l.name || 'Untitled').trim()} · Lemmings 2 level editor`
  }
  function updateSave(state = ed.saveState) {
    saveEl.className = `save-state ${state}`
    saveEl.replaceChildren(state === 'error' ? icon('alert') : icon('check'), state === 'saving' ? 'Saving…' : state === 'error' ? 'Not saved' : 'Saved')
    saveEl.title = state === 'error' ? 'This browser refused the save; a backup copy is kept' : 'Saved in this browser (My levels)'
  }
  function updateProblems() {
    const p = ed.allProblems()
    const errs = p.filter((x) => x.severity === 'error').length
    const running = ed.deep.status === 'running'
    probBtn.className = `prob-chip ${errs ? 'bad' : p.length ? 'warn' : 'ok'}`
    probBtn.replaceChildren(icon(errs ? 'error' : p.length ? 'alert' : 'check'), errs ? `${errs} error${errs > 1 ? 's' : ''}` : p.length ? `${p.length} warning${p.length > 1 ? 's' : ''}` : running ? 'Checking…' : 'Ready')
    testBtn.disabled = false
  }

  // ------------------------------------------------------------------------- tool rail
  const railBtns = new Map()
  for (const id of TOOL_ORDER) {
    const t = TOOLS[id]
    const b = h('button.rail-btn', { type: 'button', title: `${t.label} (${t.key})`, 'aria-label': t.label, 'aria-pressed': 'false', on: { click: () => ed.setTool(id) } }, icon(t.icon), h('kbd', t.key))
    railBtns.set(id, b)
    rail.append(b)
    if (id === 'select' || id === 'eyedropper') rail.append(h('div.rail-sep'))
  }
  const updateRail = () => { for (const [id, b] of railBtns) b.setAttribute('aria-pressed', String(id === ed.toolId)) }

  // ------------------------------------------------------------------------- options bar
  const zoomLbl = h('button.zoom-label', { type: 'button', title: 'Zoom: click to fit (0)', on: { click: () => ed.vp.fit() } })
  const layersBtn = h('button.btn.ghost', { title: 'Layers (L)' }, icon('layers'), h('span.lbl', 'Layers'))
  layersBtn.onclick = () => openLayers(layersBtn, ed)
  const opts = h('div.opt-tool')
  const zoomGroup = h('div.group',
    h('button.btn.ghost.icon', { title: 'Zoom out (−)', 'aria-label': 'Zoom out', on: { click: () => ed.vp.zoomBy(-1) } }, icon('zoomOut')), zoomLbl,
    h('button.btn.ghost.icon', { title: 'Zoom in (+)', 'aria-label': 'Zoom in', on: { click: () => ed.vp.zoomBy(1) } }, icon('zoomIn')),
    h('button.btn.ghost.icon', { title: 'Fit the map (0)', 'aria-label': 'Fit', on: { click: () => ed.vp.fit() } }, icon('fit')))
  optbar.append(opts, h('div.spacer'), layersBtn, h('div.sep'), zoomGroup)

  function updateOpts() {
    const t = ed.tool
    const parts = [h('span.opt-name', icon(t.icon), t.label)]
    const paintSeg = () => {
      const seg = h('div.seg', { role: 'group', 'aria-label': 'Paint layer' },
        h('button', { type: 'button', 'aria-pressed': String(!ed.paint.background), title: 'Foreground: solid terrain (X toggles)', on: { click: () => ed.setPaint({ background: false }) } }, 'Foreground'),
        h('button', { type: 'button', 'aria-pressed': String(!!ed.paint.background), title: 'Background: drawn, not solid (X toggles)', on: { click: () => ed.setPaint({ background: true }) } }, 'Background'))
      const steel = h('button.btn.ghost.sm', { type: 'button', 'aria-pressed': String(!!ed.paint.steel), disabled: ed.paint.background, title: 'Steel: solid and undiggable (S)', on: { click: () => ed.setPaint({ steel: !ed.paint.steel }) } }, icon('steel'), 'Steel')
      return [seg, steel]
    }
    const brushChip = () => {
      if (!ed.brush) return h('span.opt-hint', 'Pick a piece or tile in the palette')
      return h('span.chip.brush-chip', { title: ed.brush.raw ? 'Copied cells keep their own layers' : '' }, ed.brush.label ?? 'brush', ed.brush.pattern.w * ed.brush.pattern.h > 1 ? h('span.muted', `${ed.brush.pattern.w}×${ed.brush.pattern.h}`) : null)
    }
    if (['stamp', 'rect', 'fill'].includes(t.id)) parts.push(brushChip(), ...(ed.brush?.raw ? [h('span.opt-hint', 'keeps its layers')] : paintSeg()))
    if (t.id === 'erase') {
      parts.push(h('span.opt-label', 'Size'), h('div.seg', [1, 2, 3, 4, 6, 8].map((n) => h('button', { type: 'button', 'aria-pressed': String(ed.eraseSize === n), on: { click: () => ed.setEraseSize(n) } }, `${n}`))))
    }
    if (t.id === 'object' || t.id === 'select') {
      const snap = h('label.opt-check', { title: 'Snap objects to the 16×8 grid (hold Shift to place freely)' }, h('input', { type: 'checkbox', checked: ed.snap, on: { change: (e) => { ed.snap = e.target.checked } } }), 'Snap to grid')
      parts.push(snap)
      if (t.id === 'object') parts.push(ed.objectBrush != null ? h('span.chip.brush-chip', `${OBJ_NAME(ed)} #${ed.objectBrush}`) : h('span.opt-hint', 'Pick an object in the palette'))
    }
    opts.replaceChildren(...parts)
    hintEl.textContent = t.hint
  }
  const OBJ_NAME = (e) => OBJECT_TYPES[e.style.objects[e.objectBrush]?.type] ?? 'Object'

  // ------------------------------------------------------------------------- status bar
  const posEl = h('span.st-pos')
  const cellEl = h('span.st-cell')
  const objEl = h('span')
  const hintEl = h('span.st-hint')
  const zoomEl = h('span')
  shell.statusbar.replaceChildren(posEl, cellEl, h('div.right', objEl, zoomEl, hintEl))
  function updateStatus(p = ed.hover) {
    if (!p || !ed.inMap(p)) { posEl.textContent = '—'; cellEl.textContent = '' }
    else {
      posEl.textContent = `cell ${p.col}, ${p.row} · px ${p.x}, ${p.y}`
      const slot = ed.layers.objects ? ed.renderer.objectAt(p.x, p.y) : -1
      cellEl.textContent = slot >= 0 ? `${ed.objectLabel(slot)} (slot ${slot})` : ed.describeCell(p.col, p.row)
    }
    const n = ed.level.objects.filter((o) => !isEmptyObject(o)).length
    objEl.textContent = `${n}/64 objects`
  }

  // --------------------------------------------------------------------------- panels
  function showPal(on = ws.classList.contains('no-pal')) {
    ws.classList.toggle('no-pal', !on)
    localStorage.setItem(SIDE_KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(SIDE_KEY) ?? '{}'), pal: on }))
    palToggle.setAttribute('aria-pressed', String(on))
  }
  function showPanel(on = ws.classList.contains('no-panel')) {
    ws.classList.toggle('no-panel', !on)
    if (!narrow.matches) localStorage.setItem(SIDE_KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(SIDE_KEY) ?? '{}'), panel: on }))
    panelToggle.setAttribute('aria-pressed', String(on))
  }
  palToggle.setAttribute('aria-pressed', String(!ws.classList.contains('no-pal')))
  panelToggle.setAttribute('aria-pressed', String(!ws.classList.contains('no-panel')))

  // ---------------------------------------------------------------------------- events
  ed.on('level', () => { updateBar(); updateStatus() })
  ed.on('style', () => { updateBar(); updateOpts() })
  ed.on('saved', updateSave)
  ed.on('problems', updateProblems)
  ed.on('deep', updateProblems)
  ed.on('tool', () => { updateRail(); updateOpts() })
  ed.on('brush', updateOpts)
  ed.on('paint', updateOpts)
  ed.on('slot', updateBar)
  ed.on('hover', updateStatus)
  ed.on('zoom', (z) => { const t = `${Math.round(z * 100)}%`; zoomLbl.textContent = t; zoomEl.textContent = `zoom ${t}` })
  ed.on('objects-full', () => toast('All 64 object slots are in use', { error: true }))
  ed.on('show-check', () => { showPanel(true); panel.show('check') })
  ed.on('focus-name', () => { showPanel(true); panel.focusName() })
  ed.on('need-brush', () => { if (ws.classList.contains('no-pal')) showPal(true); toast('Pick a piece or a tile in the palette first') })
  ed.on('need-object', () => { if (ws.classList.contains('no-pal')) showPal(true) })
  updateBar(); updateSave(); updateProblems(); updateRail(); updateOpts(); updateStatus()
  zoomLbl.textContent = `${Math.round(ed.vp.zoom * 100)}%`

  // ---------------------------------------------------------------------------- keyboard
  const onKey = (e) => {
    if (e.defaultPrevented) return
    if (document.querySelector('.modal-backdrop')) return
    const k = e.key
    const cmd = e.metaKey || e.ctrlKey
    const typing = isTyping(e.target)
    if (cmd && (k === 'z' || k === 'Z')) { if (typing && e.target !== nameIn) return; e.preventDefault(); if (e.shiftKey) ed.hist.redo(); else ed.hist.undo(); return }
    if (cmd && (k === 'y' || k === 'Y')) { if (typing) return; e.preventDefault(); ed.hist.redo(); return }
    if (cmd && (k === 's' || k === 'S')) { e.preventDefault(); ed.flushSave().then(() => toast('Saved in this browser')); return }
    if (cmd && (k === 'e' || k === 'E')) { e.preventDefault(); openExport(ed); return }
    if (typing) return
    if (cmd) {
      if (k === 'c' || k === 'C') { if (copySelection(ed)) e.preventDefault(); return }
      if (k === 'x' || k === 'X') { e.preventDefault(); cutSelection(ed); return }
      if (k === 'v' || k === 'V') { e.preventDefault(); paste(ed); return }
      if (k === 'a' || k === 'A') { e.preventDefault(); selectAll(ed); return }
      if (k === 'd' || k === 'D') { e.preventDefault(); if (ed.objSel >= 0) { copySelection(ed); paste(ed) } else if (ed.selection) { const s = ed.selection; copySelection(ed); ed.hover = null; paste(ed); ed.setSelection(s) } return }
      return
    }
    if (e.altKey && k !== 'Alt') return
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    if (arrows[k]) { const [dc, dr] = arrows[k]; const n = e.shiftKey ? 4 : 1; if (nudge(ed, dc * n, dr * n)) e.preventDefault(); return }
    if (k === 'Escape') {
      if (ed.pointerDown) { ed.tool.cancel?.(ed); ed.pointerDown = false; return }
      if (ed.selection || ed.objSel >= 0) { ed.setSelection(null); ed.selectObject(-1); return }
      return
    }
    if (k === 'Delete' || k === 'Backspace') { if (deleteSelection(ed)) e.preventDefault(); return }
    if (k === '?') { e.preventDefault(); showShortcuts(); return }
    if (k === '/') { e.preventDefault(); if (ws.classList.contains('no-pal')) showPal(true); palette.focusSearch(); return }
    if (k === '[') { showPal(); return }
    if (k === ']') { showPanel(); return }
    if (k === '+' || k === '=') { ed.vp.zoomBy(1); return }
    if (k === '-' || k === '_') { ed.vp.zoomBy(-1); return }
    if (k === '0') { ed.vp.fit(); return }
    if (k === '1') { ed.vp.setZoom(1); return }
    if (e.shiftKey && (k === 'G' || k === 'g')) { ed.setLayers({ grid: !ed.layers.grid }); toast(ed.layers.grid ? 'Grid on' : 'Grid off'); return }
    const lower = k.toLowerCase()
    if (lower === 'l') { openLayers(layersBtn, ed); return }
    if (lower === 't') { testPlay(ed); return }
    if (lower === 'x') { ed.setPaint({ background: !ed.paint.background }); toast(ed.paint.background ? 'Painting background (not solid)' : 'Painting foreground (solid)'); return }
    if (lower === 's') { if (ed.paint.background) ed.setPaint({ background: false }); ed.setPaint({ steel: !ed.paint.steel }); toast(ed.paint.steel ? 'Steel on: undiggable' : 'Steel off'); return }
    const tool = TOOL_ORDER.find((id) => TOOLS[id].key.toLowerCase() === lower)
    if (tool) { ed.setTool(tool); return }
  }
  const onBracket = (e) => {
    if (isTyping(e.target) || e.metaKey || e.ctrlKey) return
    if (ed.toolId === 'erase' && (e.key === '[' || e.key === ']')) { e.stopImmediatePropagation(); ed.setEraseSize(ed.eraseSize + (e.key === ']' ? 1 : -1)) }
  }
  const onAlt = (e) => { if (e.key === 'Alt') { ed.altDown = e.type === 'keydown'; ed.vp.updateCursor() } }
  document.addEventListener('keydown', onBracket, true)
  document.addEventListener('keydown', onKey)
  document.addEventListener('keydown', onAlt)
  document.addEventListener('keyup', onAlt)
  const onUnload = (e) => {
    ed.flushSave()
    if (ed.saveState === 'error') { e.preventDefault(); e.returnValue = '' }
  }
  addEventListener('beforeunload', onUnload)
  const onNarrow = () => { if (narrow.matches) ws.classList.add('no-panel'); panelToggle.setAttribute('aria-pressed', String(!ws.classList.contains('no-panel'))) }
  narrow.addEventListener('change', onNarrow)

  function showShortcuts() { modal('Keyboard shortcuts', shortcutsTable(SHORTCUTS)) }

  return {
    editor: ed,
    dispose() {
      ed.dispose()
      document.removeEventListener('keydown', onBracket, true)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('keydown', onAlt)
      document.removeEventListener('keyup', onAlt)
      removeEventListener('beforeunload', onUnload)
      narrow.removeEventListener('change', onNarrow)
    },
  }
}

function openLayers(anchor, ed) {
  const items = [
    ['Map', [['bg', 'Background tiles'], ['fg', 'Foreground tiles'], ['objects', 'Objects'], ['steel', 'Steel hatch'], ['mask', 'Solid terrain (collision)']]],
    ['Guides', [['grid', 'Cell grid', 'Shift G'], ['view', 'Start view (320×160)'], ['limits', 'Scroll limits'], ['outside', 'Edges the game never shows']]],
  ]
  popover(anchor, h('div.layers-pop', items.map(([title, rows]) => [h('div.menu-label', title), ...rows.map(([k, label, hint]) => {
    const cb = h('input', { type: 'checkbox', checked: ed.layers[k] })
    cb.onchange = () => ed.setLayers({ [k]: cb.checked })
    return h('label.menu-item', cb, label, hint ? h('span.hint', hint) : null)
  })])), { align: 'end' })
}

function openHistory(anchor, ed) {
  const entries = ed.hist.entries()
  const at = ed.hist.past.length
  const list = h('div.hist-list')
  const fmt = (t) => (t ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '')
  const rowFor = (label, n, done, time) => h('button.menu-item.hist-row', { class: `${done ? '' : 'undone'} ${n === at ? 'current' : ''}`, on: { click: () => { ed.hist.goto(n); pop?.close() } } },
    h('span.hist-dot'), h('span.hist-label', label), h('span.hint', fmt(time)))
  list.append(rowFor('Opened', 0, true, null))
  entries.forEach((e, i) => list.append(rowFor(e.label || 'Edit', i + 1, e.done, e.time)))
  const pop = popover(anchor, h('div.hist-pop', h('div.menu-label', `History · ${entries.length} step${entries.length === 1 ? '' : 's'}`), list, h('div.hist-foot', 'Click a step to go back to it. Unlimited undo while the level is open.')), { align: 'end' })
  requestAnimationFrame(() => list.querySelector('.current')?.scrollIntoView({ block: 'nearest' }))
}

function openProblems(anchor, ed, more) {
  const probs = ed.allProblems()
  const pop = popover(anchor, h('div.prob-pop',
    h('div.menu-label', probs.length ? `${probs.length} problem${probs.length > 1 ? 's' : ''}` : 'No problems'),
    probs.length ? probs.slice(0, 12).map((p) => h('button.menu-item.problem', { class: p.severity, on: { click: () => { pop?.close(); revealProblem(ed, p) } } }, icon(p.severity === 'error' ? 'error' : 'alert'), h('span', p.message)))
      : h('div.prob-ok', icon('check'), h('span', 'The level is valid, and the game’s own setup accepts it.')),
    h('div.menu-sep'),
    h('button.menu-item', { on: { click: () => { pop?.close(); more() } } }, icon('panel'), 'Open the Check panel', h('span.hint', 'with the game’s first frame'))), { align: 'end' })
}

export { saveSelectionAsStamp }
