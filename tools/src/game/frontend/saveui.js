/**
 * The save slots and the tribe map for the title-screen game's page (browser.js): the start card's
 * lower half and the dock's Saves dialog. Shows the 8 slots of the SAVE.DAT kept in this browser
 * (saveslots.js), the game's own tribe map for one slot (tribemap.js, rendered by the real
 * frontend code) with the 12 tribes' medals, and export / import / delete.
 *
 * Styles: one injected <style> (theme.css variables).
 */
import { h, icon, toast, confirmDialog, downloadBlob } from '../../ui/kit.js'
import { TRIBES, TRIBE_COLORS } from '../../ui/names.js'
import { summarizeSave, mostAdvancedSlot, slotProgress, validateSaveDat, makeBundle, parseBundle, levelNumber, MEDALS, SAVE_SIZE } from './saveslots.js'
import { renderTribeMap, tribeAt, tribeCentroids } from './tribemap.js'

const CSS = `
.l2-saves { display: grid; grid-template-columns: minmax(0, 1.04fr) minmax(300px, 1fr); gap: 22px; text-align: left; position: relative; }
.l2-saves.compact { grid-template-columns: 1fr; }
.l2-saves h3 { margin: 0; font-size: 11px; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase; color: var(--text-3); }
.l2-col-head { display: flex; align-items: center; gap: 10px; min-height: 28px; margin-bottom: 10px; }
.l2-col-head .spacer { flex: 1; }
.l2-col-head select { height: 28px; max-width: 220px; padding: 0 8px; border-radius: 7px; background: var(--bg-sunk); color: var(--text); border: 1px solid var(--border); font: inherit; font-size: 12.5px; }
.l2-map { position: relative; width: 100%; aspect-ratio: 320 / 200; border-radius: 10px; overflow: hidden; background: #000; box-shadow: 0 0 0 1px var(--border-strong), 0 12px 30px rgba(0,0,0,.45); }
.l2-map canvas { position: absolute; inset: 0; width: 100%; height: 100%; image-rendering: pixelated; display: block; }
.l2-map canvas.hl { pointer-events: none; transition: opacity .12s; }
.l2-map .l2-map-msg { position: absolute; inset: 0; display: grid; place-items: center; color: var(--text-3); font-size: 12.5px; }
.l2-mark { position: absolute; transform: translate(-50%, -50%); display: flex; align-items: center; gap: 4px; height: 18px; padding: 0 6px 0 4px; border-radius: 9px; background: rgba(10, 11, 14, .8); box-shadow: 0 0 0 1px color-mix(in srgb, var(--tc) 70%, transparent); color: #fff; font-size: 10.5px; font-weight: 650; font-variant-numeric: tabular-nums; pointer-events: none; transition: opacity .12s; }
.l2-mark.none { opacity: .55; }
.l2-mark .pip { width: 8px; height: 8px; }
.l2-map:hover .l2-mark { opacity: .25; }
.l2-map { container-type: inline-size; }
@container (max-width: 440px) { .l2-mark { display: none; } }
.l2-tribes { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 5px; margin-top: 10px; }
.l2-tribe { padding: 5px 8px 6px; border-radius: 8px; background: var(--surface-2); border: 1px solid var(--border); cursor: default; min-width: 0; }
.l2-tribe.on, .l2-tribe:hover { border-color: var(--tc); background: color-mix(in srgb, var(--tc) 10%, var(--surface-2)); }
.l2-tribe-top { display: flex; align-items: center; gap: 6px; font-size: 12px; margin-bottom: 4px; }
.l2-tribe-top b { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0; }
.l2-tribe-top span { color: var(--text-3); font-variant-numeric: tabular-nums; font-size: 11px; }
.l2-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--tc); flex: none; box-shadow: 0 0 0 2px color-mix(in srgb, var(--tc) 25%, transparent); }
.l2-pips { display: flex; gap: 3px; }
.pip { width: 8px; height: 8px; border-radius: 50%; flex: none; background: transparent; box-shadow: inset 0 0 0 1.5px var(--border-strong); }
.pip.gold { background: #f2c94c; box-shadow: none; }
.pip.silver { background: #cfd6e0; box-shadow: none; }
.pip.bronze { background: #cd8a52; box-shadow: none; }
.pip.done { box-shadow: inset 0 0 0 1.5px var(--accent); }
.l2-slots { display: flex; flex-direction: column; gap: 5px; }
.l2-slot { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; align-items: center; gap: 10px; width: 100%; padding: 8px 10px; border-radius: 9px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text); font: inherit; text-align: left; cursor: pointer; }
.l2-slot:hover { background: var(--surface-3); }
.l2-slot[aria-pressed='true'] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, var(--surface-2)); }
.l2-slot.empty { opacity: .5; cursor: default; background: transparent; border-style: dashed; }
.l2-slot.empty:hover { background: transparent; }
.l2-slot-n { color: var(--text-3); font-variant-numeric: tabular-nums; font-size: 12px; text-align: center; }
.l2-slot-name { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; }
.l2-slot-name b { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.l2-slot-name .chip { flex: none; }
.l2-slot-bar { display: grid; grid-template-columns: repeat(12, 1fr); gap: 2px; margin-top: 6px; height: 5px; }
.l2-slot-bar i { display: block; border-radius: 2px; background: var(--surface-3); overflow: hidden; position: relative; }
.l2-slot-bar i::after { content: ''; position: absolute; inset: 0 auto 0 0; width: var(--p); background: var(--tc); }
.l2-slot-stats { display: flex; flex-direction: column; align-items: flex-end; gap: 3px; font-size: 11.5px; color: var(--text-2); font-variant-numeric: tabular-nums; white-space: nowrap; }
.l2-slot-medals { display: flex; gap: 8px; align-items: center; }
.l2-slot-medals span { display: inline-flex; gap: 4px; align-items: center; }
.l2-slot-medals .pip { width: 8px; height: 8px; }
.l2-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
.l2-actions .spacer { flex: 1; }
.l2-actions .btn.danger:hover { color: var(--danger); border-color: var(--danger); background: var(--danger-soft); }
.l2-hint { margin-top: 10px; font-size: 11.5px; color: var(--text-3); }
.l2-saves.dragging::after { content: 'Drop a SAVE.DAT or a backup (.json) to import'; position: absolute; inset: -8px; display: grid; place-items: center; border: 2px dashed var(--accent); border-radius: 14px; background: rgba(12, 22, 14, .9); color: var(--text); font-weight: 600; font-size: 15px; z-index: 5; }
.l2-tip { position: fixed; z-index: 400; width: 300px; padding: 10px 12px 8px; border-radius: 10px; background: var(--surface); border: 1px solid var(--border-strong); box-shadow: var(--shadow); pointer-events: none; font-size: 12px; animation: fade .1s; }
.l2-tip-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; font-size: 13px; }
.l2-tip-head span { margin-left: auto; color: var(--text-3); font-size: 11.5px; }
.l2-tip ol { list-style: none; margin: 0; padding: 0; }
.l2-tip li { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto 12px; gap: 8px; align-items: center; padding: 3px 0; border-top: 1px solid var(--border); }
.l2-tip li em { font-style: normal; color: var(--text-3); font-variant-numeric: tabular-nums; }
.l2-tip li b { font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.l2-tip li.todo b { color: var(--text-3); }
.l2-tip li small { color: var(--text-3); font-variant-numeric: tabular-nums; font-size: 11px; }
@media (max-width: 860px) { .l2-saves { grid-template-columns: 1fr; } }
@media (max-width: 520px) { .l2-tribes { grid-template-columns: repeat(2, minmax(0, 1fr)); } .l2-slot-stats .l2-slot-medals { display: none; } }
`
let styled = false
function injectStyles() {
  if (styled) return
  styled = true
  document.head.append(h('style', { id: 'l2-saves-css' }, CSS))
}

const medalPip = (lv) => h('span.pip', { class: lv.medal >= 1 && lv.medal <= 3 ? MEDALS[lv.medal] : lv.saved > 0 ? 'done' : '' })
const medalWord = (lv) => (lv.medal >= 1 && lv.medal <= 3 ? `${MEDALS[lv.medal][0].toUpperCase()}${MEDALS[lv.medal].slice(1)}` : lv.saved > 0 ? 'Done' : '')
const tribeChip = (t) => h('span.chip', { style: `--tc: ${TRIBE_COLORS[t] ?? '#888'}` }, h('span.l2-dot'), TRIBES[t] ?? `Tribe ${t}`)

let tip = null
function showTip(e, el) {
  hideTip()
  tip = document.body.appendChild(h('div.l2-tip', el))
  moveTip(e)
}
function moveTip(e) {
  if (!tip) return
  const w = tip.offsetWidth
  const hh = tip.offsetHeight
  let x = e.clientX + 16
  let y = e.clientY + 14
  if (x + w > innerWidth - 8) x = e.clientX - w - 16
  if (y + hh > innerHeight - 8) y = Math.max(8, innerHeight - hh - 8)
  tip.style.left = `${Math.max(8, x)}px`
  tip.style.top = `${y}px`
}
function hideTip() { tip?.remove(); tip = null }

/** a cache of rendered maps by progress bytes (the render runs the frontend: ~0.1 s) */
const mapCache = new Map()

/**
 * @param {object} o
 * @param {object} o.storage  localStorageStorage (read/write/remove)
 * @param {(name: string) => Uint8Array} o.readModule
 * @param {(dosPath: string) => Uint8Array|null} o.readFile
 * @param {(n: number) => string|null} o.levelName  level file number -> its name
 * @param {() => boolean} [o.running]  the game is running (imports take effect on its Load screen)
 * @param {() => void} [o.restart]  restart the game
 * @param {boolean} [o.compact]  one column
 * @returns {{el: HTMLElement, refresh(): void}}
 */
export function savesPanel({ storage, readModule, readFile, levelName, running = () => false, restart, compact = false }) {
  injectStyles()
  let summary = null
  let slot = null
  let hover = -1
  const mapCanvas = h('canvas', { width: 320, height: 200 })
  const hl = h('canvas.hl', { width: 320, height: 200, style: { opacity: 0 } })
  const msg = h('div.l2-map-msg', 'Drawing the map…')
  const marks = h('div', { style: { position: 'absolute', inset: 0, pointerEvents: 'none' } })
  const map = h('div.l2-map', { title: '' }, mapCanvas, hl, marks, msg)
  const select = h('select', { 'aria-label': 'Save slot shown on the map' })
  const slotSummary = h('span.muted', { style: { fontSize: '12px' } })
  const tribes = h('div.l2-tribes')
  const slotsList = h('div.l2-slots')
  const exportBtn = h('button.btn.sm', { title: 'Download SAVE.DAT in the original format (works in DOSBox too)', on: { click: exportDat } }, icon('download'), 'SAVE.DAT')
  const backupBtn = h('button.btn.sm', { title: 'Download a backup of SAVE.DAT and L2.INI (preferences) as one JSON file', on: { click: exportBundle } }, icon('download'), 'Backup (.json)')
  const fileInput = h('input', { type: 'file', accept: '.dat,.json,application/json,application/octet-stream', hidden: true, on: { change: () => { const f = fileInput.files[0]; fileInput.value = ''; if (f) importFile(f) } } })
  const importBtn = h('button.btn.sm', { title: 'Import a SAVE.DAT (from the original game or DOSBox) or a backup', on: { click: () => fileInput.click() } }, icon('folder'), 'Import…')
  const deleteBtn = h('button.btn.sm.danger', { title: 'Delete all save slots kept in this browser', on: { click: deleteAll } }, icon('reset'), 'Delete all')
  const el = h('div.l2-saves', { class: compact ? 'compact' : '', 'data-drop': '' },
    h('div.l2-map-col',
      h('div.l2-col-head', h('h3', 'Tribe map'), h('div.spacer'), slotSummary, select),
      map,
      tribes),
    h('div.l2-slots-col',
      h('div.l2-col-head', h('h3', 'Save slots'), h('div.spacer'), h('span.muted', { style: { fontSize: '12px' } }, 'kept in this browser')),
      slotsList,
      h('div.l2-actions', exportBtn, backupBtn, h('div.spacer'), importBtn, deleteBtn, fileInput),
      h('p.l2-hint', 'Save and load in the game\'s own Save / Load screens. Drop a SAVE.DAT here to import it.')))
  el.l2import = importFile
  bindDrop()

  // ---- map: the sectors of MAP.GAL's hit test, markers at their centres
  const sectors = new Uint8Array(320 * 200)
  for (let y = 0; y < 200; y++) for (let x = 0; x < 320; x++) sectors[y * 320 + x] = tribeAt(x, y)
  const centres = tribeCentroids()
  const mapXY = (e) => {
    const r = map.getBoundingClientRect()
    return [Math.floor(((e.clientX - r.left) / r.width) * 320), Math.floor(((e.clientY - r.top) / r.height) * 200)]
  }
  map.addEventListener('pointermove', (e) => {
    const [x, y] = mapXY(e)
    const t = x < 4 || y < 4 || x > 315 || y > 195 ? -1 : tribeAt(x, y)
    setHover(t > 11 ? -1 : t, e)
    moveTip(e)
  })
  map.addEventListener('pointerleave', () => setHover(-1))

  function setHover(t, e) {
    if (t === hover) return
    hover = t
    for (const c of tribes.children) c.classList.toggle('on', Number(c.dataset.t) === t)
    if (t < 0) { hl.style.opacity = 0; hideTip(); return }
    const g = hl.getContext('2d')
    const img = g.createImageData(320, 200)
    for (let i = 0; i < sectors.length; i++) if (sectors[i] !== t) img.data[i * 4 + 3] = 120
    g.putImageData(img, 0, 0)
    hl.style.opacity = 1
    if (e) showTip(e, tribeTip(t))
  }

  function tribeTip(t) {
    const s = summary.slots[slot ?? 0].tribes[t]
    return h('div',
      h('div.l2-tip-head', h('span.l2-dot', { style: `--tc: ${TRIBE_COLORS[t]}` }), h('b', `${TRIBES[t]} tribe`), h('span', `${s.done}/10 done`)),
      h('ol', s.levels.map((lv, i) => h('li', { class: lv.saved > 0 ? '' : 'todo' },
        h('em', i + 1), h('b', levelName(levelNumber(t, i)) ?? `Level ${levelNumber(t, i)}`),
        h('small', lv.saved > 0 ? `${lv.saved} saved${medalWord(lv) !== 'Done' ? ` · ${medalWord(lv)}` : ''}` : ''), medalPip(lv)))))
  }

  let renderGen = 0
  function drawMap() {
    const bytes = storage.read('save.dat')
    const progress = slot == null ? null : slotProgress(bytes, slot)
    const key = progress ? Array.from(progress).join(',') : 'none'
    const my = ++renderGen
    const paint = (img) => {
      if (my !== renderGen) return
      const g = mapCanvas.getContext('2d')
      g.putImageData(new ImageData(new Uint8ClampedArray(img.data), 320, 200), 0, 0)
      msg.hidden = true
    }
    if (mapCache.has(key)) { paint(mapCache.get(key)); return }
    msg.hidden = false
    msg.textContent = 'Drawing the map…'
    setTimeout(() => {
      if (my !== renderGen) return
      try {
        const img = renderTribeMap({ readModule, readFile, progress })
        mapCache.set(key, img)
        paint(img)
      } catch (err) {
        console.error(err)
        msg.hidden = false
        msg.textContent = 'The map could not be drawn.'
      }
    }, 30)
  }

  // ---- rows
  function renderTribes() {
    const s = summary.slots[slot ?? 0]
    tribes.replaceChildren(...s.tribes.map((tr, t) => {
      const cell = h('div.l2-tribe', { style: `--tc: ${TRIBE_COLORS[t]}`, 'data-t': t },
        h('div.l2-tribe-top', h('span.l2-dot'), h('b', TRIBES[t]), h('span', `${tr.done}/10`)),
        h('div.l2-pips', tr.levels.map(medalPip)))
      cell.addEventListener('pointerenter', (e) => setHover(t, e))
      cell.addEventListener('pointermove', moveTip)
      cell.addEventListener('pointerleave', () => setHover(-1))
      return cell
    }))
    marks.replaceChildren(...s.tribes.map((tr, t) => {
      const c = centres[t]
      const best = tr.levels.reduce((a, l) => Math.max(a, l.medal <= 3 ? l.medal : 0), 0)
      return h('div.l2-mark', { class: tr.done ? '' : 'none', style: `left: ${(c.x / 320) * 100}%; top: ${(c.y / 200) * 100}%; --tc: ${TRIBE_COLORS[t]}` },
        h('span.pip', { class: tr.lowest > 0 ? MEDALS[tr.lowest] : best ? 'done' : '' }), `${tr.done}`)
    }))
  }

  function renderSlots() {
    slotsList.replaceChildren(...summary.slots.map((s) => {
      const b = h('button.l2-slot', { class: s.empty ? 'empty' : '', 'aria-pressed': String(s.index === slot), disabled: s.empty, title: s.empty ? 'Empty slot' : `Show ${s.name} on the map` },
        h('span.l2-slot-n', s.index + 1),
        h('div', { style: { minWidth: 0 } },
          h('div.l2-slot-name', h('b', s.empty ? 'Empty slot' : s.name), s.empty ? null : tribeChip(s.currentTribe)),
          s.empty ? null : h('div.l2-slot-bar', s.tribes.map((t, i) => h('i', { title: `${TRIBES[i]}: ${t.done}/10 levels, ${t.gold} gold, ${t.silver} silver, ${t.bronze} bronze`, style: `--tc: ${TRIBE_COLORS[i]}; --p: ${t.done * 10}%` })))),
        s.empty ? h('span') : h('div.l2-slot-stats',
          h('div.l2-slot-medals', h('span', { title: 'gold' }, h('span.pip.gold'), s.gold), h('span', { title: 'silver' }, h('span.pip.silver'), s.silver), h('span', { title: 'bronze' }, h('span.pip.bronze'), s.bronze)),
          h('div', `${s.done}/120 levels · ${s.saved.toLocaleString('en')} saved`)))
      if (!s.empty) b.addEventListener('click', () => { slot = s.index; update(false) })
      return b
    }))
    select.replaceChildren(...summary.slots.filter((s) => !s.empty).map((s) => h('option', { value: s.index, selected: s.index === slot }, `${s.index + 1}. ${s.name}`)))
    if (!select.children.length) select.append(h('option', { value: '' }, 'No saved games'))
    select.disabled = slot == null
    const has = summary.exists
    exportBtn.disabled = !has
    deleteBtn.disabled = !has
    backupBtn.disabled = !has && !storage.read('l2.ini')
  }
  select.addEventListener('change', () => { if (select.value !== '') { slot = Number(select.value); update(false) } })

  function update(reload = true) {
    if (reload) {
      let bytes = storage.read('save.dat')
      try { summary = summarizeSave(bytes) } catch { bytes = null; summary = summarizeSave(null) }
      if (slot == null || summary.slots[slot]?.empty) slot = mostAdvancedSlot(summary)
    }
    renderSlots()
    renderTribes()
    drawMap()
  }

  // ---- export / import / delete
  function stamp() { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` }
  function exportDat() {
    const b = storage.read('save.dat')
    if (!b) return
    downloadBlob(b, 'SAVE.DAT')
    toast('SAVE.DAT downloaded - copy it into the game folder to use it in DOSBox')
  }
  function exportBundle() {
    downloadBlob(makeBundle({ 'save.dat': storage.read('save.dat'), 'l2.ini': storage.read('l2.ini') }), `lemmings2-saves-${stamp()}.json`, 'application/json')
    toast('Backup downloaded')
  }
  const usedCount = (sum) => sum.slots.filter((s) => !s.empty).length
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`
  function afterImport(what) {
    update()
    if (running()) toast(`${what} imported - it takes effect on the game's Load screen`, restart ? { action: { label: 'Restart game', run: restart }, timeout: 8000 } : {})
    else toast(`${what} imported`)
  }
  async function importFile(file) {
    let bytes
    try { bytes = new Uint8Array(await file.arrayBuffer()) } catch { toast('The file could not be read', { error: true }); return }
    const cur = summary.exists ? usedCount(summary) : 0
    if (/\.json$/i.test(file.name) || bytes[0] === 0x7b) {
      let files
      try { ({ files } = parseBundle(new TextDecoder().decode(bytes))) } catch (err) { toast(`${file.name}: ${err.message}`, { error: true }); return }
      if (!files['save.dat'] && !files['l2.ini']) { toast(`${file.name}: the backup holds no files`, { error: true }); return }
      const parts = [files['save.dat'] ? plural(usedCount(summarizeSave(files['save.dat'])), 'saved game') : null, files['l2.ini'] ? 'the preferences (L2.INI)' : null].filter(Boolean).join(' and ')
      if (!(await confirmDialog('Import this backup?', `It replaces what this browser keeps with ${parts}.${files['save.dat'] && cur ? ` Your ${cur} current saved game${cur === 1 ? '' : 's'} will be overwritten.` : ''}`, { ok: 'Import', danger: true }))) return
      if (files['save.dat']) storage.write('save.dat', files['save.dat'])
      if (files['l2.ini']) storage.write('l2.ini', files['l2.ini'])
      afterImport('Backup')
      return
    }
    const v = validateSaveDat(bytes)
    if (!v.ok) { toast(`${file.name}: ${v.error}`, { error: true }); return }
    const n = usedCount(v.summary)
    if (summary.exists && !(await confirmDialog('Replace your saves?', `${file.name} has ${n} saved game${n === 1 ? '' : 's'}. It replaces all 8 slots kept in this browser${cur ? ` (${cur} in use now)` : ''}. Export first if you want to keep them.`, { ok: 'Replace', danger: true }))) return
    storage.write('save.dat', bytes)
    afterImport('SAVE.DAT')
  }
  async function deleteAll() {
    if (!(await confirmDialog('Delete all saves?', 'This removes all 8 save slots kept in this browser. It cannot be undone - export a copy first if you might want them back.', { ok: 'Delete all', danger: true }))) return
    storage.remove('save.dat')
    update()
    toast(running() ? 'Saves deleted - the game\'s Load screen will show empty slots' : 'Saves deleted')
  }

  update()
  return { el, refresh: () => update(), importFile }
}

// ---- drag and drop of a SAVE.DAT onto a visible panel (before the page's game-files drop)
let dropBound = false
function bindDrop() {
  if (dropBound) return
  dropBound = true
  const panel = () => document.querySelector('.modal .l2-saves[data-drop]') ?? document.querySelector('.l2-saves[data-drop]')
  /** one file that could be a save (a ZIP or a folder goes to the page's own drop handler) */
  const candidate = (dt) => {
    const items = [...(dt?.items ?? [])]
    if (items.length !== 1 || items[0].kind !== 'file') return false
    return !/zip/.test(items[0].type)
  }
  let depth = 0
  const clear = () => { depth = 0; for (const p of document.querySelectorAll('.l2-saves.dragging')) p.classList.remove('dragging') }
  window.addEventListener('dragenter', (e) => {
    const p = panel()
    if (!p || !candidate(e.dataTransfer)) return
    e.stopImmediatePropagation()
    depth++
    p.classList.add('dragging')
  }, true)
  window.addEventListener('dragleave', (e) => {
    if (!panel() || !candidate(e.dataTransfer)) return
    e.stopImmediatePropagation()
    if (--depth <= 0) clear()
  }, true)
  window.addEventListener('dragover', (e) => { if (panel() && candidate(e.dataTransfer)) { e.preventDefault(); e.stopImmediatePropagation() } }, true)
  window.addEventListener('drop', (e) => {
    const p = panel()
    if (!p || !candidate(e.dataTransfer)) return
    const entry = e.dataTransfer.items[0].webkitGetAsEntry?.()
    if (entry?.isDirectory) { clear(); return } // a folder: the game files
    const f = e.dataTransfer.files[0]
    if (!f || !(f.size === SAVE_SIZE || /\.(dat|json)$/i.test(f.name))) { clear(); return }
    e.preventDefault()
    e.stopImmediatePropagation()
    clear()
    p.l2import(f)
  }, true)
}
