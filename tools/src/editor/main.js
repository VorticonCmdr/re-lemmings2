/**
 * The level editor's page (tools/editor/index.html): boot, game files, routing.
 *   #            start screen (My levels)
 *   #new         start screen with the New level dialog
 *   #doc/<id>    edit a document
 *   #edit/<n>    a new document from shipped level n (the inspector's "Edit" button)
 * Dropping .DAT files anywhere imports them (the page's game-files drop target still takes a
 * ZIP or the game folder).
 */
import { h, icon, toast, modal, shortcutsTable } from '../ui/kit.js'
import { initGameSource, gameSourceInfo, mountGameFilesControl, mountEmptyState } from '../ui/gamesource.js'
import { parseLevel } from '../lib/level.js'
import { getDoc, takeBackup } from './docstore.js'
import { loadStyle } from './assets.js'
import { mountStart, newLevelDialog, importFiles, createDoc } from './start.js'
import * as gamesource from '../ui/gamesource.js'
import { mountWorkspace, SHORTCUTS } from './workspace.js'

const shell = {
  appbar: document.getElementById('appbar'),
  main: document.getElementById('main'),
  statusbar: document.getElementById('statusbar'),
  filesSlot: h('div.files-slot'),
}
let ws = null
let start = null

const open = (id) => { location.hash = `#doc/${id}` }

async function route() {
  const e = /^#edit\/(\d{1,3})$/.exec(location.hash)
  if (e) {
    const n = Number(e[1])
    const path = `LEVELS/LEVEL${String(n).padStart(3, '0')}.DAT`
    try {
      const bytes = await (gamesource.readOriginalGameFile ?? gamesource.readGameFile)(path)
      if (!bytes) throw new Error(`${path} is not in the game files`)
      // replace: Back from the document goes to My levels, not to this link again
      await createDoc(parseLevel(bytes), { slot: n, origin: { kind: 'shipped', slot: n, file: path } }, (id) => { location.replace(`#doc/${id}`) })
    } catch (err) { toast(`Could not open level ${n}: ${err.message}`, { error: true }); location.replace('#') }
    return
  }
  const m = /^#doc\/(.+)$/.exec(location.hash)
  if (m) {
    if (ws?.editor.record.id === m[1]) return
    await openDoc(decodeURIComponent(m[1]))
    return
  }
  closeDoc()
  document.body.classList.remove('editing')
  document.title = 'Lemmings 2 level editor'
  const help = h('button.btn.ghost.icon', { title: 'Keyboard shortcuts (?)', 'aria-label': 'Keyboard shortcuts', on: { click: () => modal('Keyboard shortcuts', shortcutsTable(SHORTCUTS)) } }, icon('help'))
  shell.appbar._extra = [help, h('a.btn.ghost', { href: '/tools/index.html', title: 'The asset inspector' }, icon('search'), h('span.lbl', 'Inspector')), h('a.btn.ghost', { href: '/tools/game/index.html', title: 'Play the game in the port' }, icon('gamepad'), h('span.lbl', 'Play')), shell.filesSlot]
  start = mountStart(shell.main, { open, appbar: shell.appbar })
  shell.statusbar.replaceChildren(h('span', 'Levels are saved in this browser as you edit.'), h('div.right', h('span', 'Press ', h('kbd', '?'), ' for shortcuts')))
  if (location.hash === '#new') newLevelDialog(open)
}

function closeDoc() {
  if (!ws) return
  ws.dispose()
  ws = null
}

async function openDoc(id) {
  closeDoc()
  const loading = h('div.ws-loading', h('div.spinner'), h('span', 'Opening the level…'))
  shell.main.replaceChildren(loading)
  try {
    const record = await getDoc(id)
    if (!record) { toast('That level is not in this browser (any more)', { error: true }); location.hash = '#'; return }
    const level = parseLevel(record.bytes)
    const style = await loadStyle(level.style)
    document.body.classList.add('editing')
    ws = mountWorkspace(shell, record, level, style, { onHome: () => { location.hash = '#' } })
  } catch (err) {
    console.error(err)
    shell.main.replaceChildren(h('div.empty', h('div.empty-card', h('h2', 'This level could not be opened'), h('p', String(err.message ?? err)), h('div.actions', h('a.btn.primary', { href: '#' }, 'Back to My levels')))))
  }
}

/** .DAT drops import levels; anything else goes on to the game-files drop target */
function bindLevelDrop() {
  let overlay = null
  let depth = 0
  const isFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files')
  const hide = () => { overlay?.remove(); overlay = null; depth = 0 }
  addEventListener('dragenter', (e) => {
    if (!isFiles(e)) return
    e.stopImmediatePropagation()
    depth++
    overlay ??= document.body.appendChild(h('div.drop-overlay', h('div', 'Drop to import', h('small', 'LEVEL*.DAT files become new levels in My levels · a ZIP or the game folder loads the game'))))
  }, true)
  addEventListener('dragleave', (e) => { if (!isFiles(e)) return; e.stopImmediatePropagation(); if (--depth <= 0) hide() }, true)
  addEventListener('dragover', (e) => { if (isFiles(e)) e.preventDefault() }, true)
  addEventListener('drop', (e) => {
    if (!isFiles(e)) return
    hide()
    const items = [...(e.dataTransfer.items ?? [])].map((i) => i.webkitGetAsEntry?.())
    const files = [...e.dataTransfer.files]
    const allDat = files.length && files.every((f) => /\.dat$/i.test(f.name)) && !items.some((it) => it?.isDirectory)
    if (!allDat) return // a ZIP or a folder: the game-files handler loads it
    e.preventDefault()
    e.stopImmediatePropagation()
    importFiles(files, open)
  }, true)
}

async function boot() {
  await initGameSource()
  mountGameFilesControl(shell.filesSlot)
  if (gameSourceInfo().kind === 'none') {
    shell.appbar.replaceChildren(h('a.brand', { href: '#' }, h('span.brand-text', 'Lemmings 2 ', h('small', 'Level editor'))), h('div.spacer'), shell.filesSlot)
    shell.statusbar.hidden = true
    document.getElementById('app').classList.add('no-status')
    mountEmptyState(shell.main, { what: 'The level editor paints with the original tribes’ tiles and objects, and checks every level with the game’s own setup code - so it needs the original DOS game files.' })
    return
  }
  bindLevelDrop()
  const restored = await takeBackup().catch(() => null)
  if (restored) toast(`Recovered the latest changes to "${restored.name}"`)
  addEventListener('hashchange', route)
  await route()
}

boot().catch((err) => {
  console.error(err)
  shell.main.replaceChildren(h('div.empty', h('div.empty-card', h('h2', 'The editor could not start'), h('p', String(err.message ?? err)))))
})
