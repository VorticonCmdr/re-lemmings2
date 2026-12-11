/**
 * Where the inspector and the port get the game's files from (browser only).
 *
 *  1. Files the user loaded: the original game as a ZIP, a folder (chosen or dropped) or loose
 *     files. They are kept in IndexedDB (database 'l2-game-files'), so they survive a reload and
 *     both pages (same origin) see them. While a loaded set exists, it is used alone.
 *  2. Otherwise the repository's game/ folder, as the dev server serves it (import.meta.glob;
 *     empty when game/ is absent, e.g. in a fresh clone or a deployed build).
 *
 * On top of either: per-file overrides (edited files, e.g. a level saved by the level editor:
 * setOverride('LEVELS/LEVEL010.DAT', bytes)). Every read here (readGameFile, hasGameFile,
 * gamePaths, storeSource) sees the override first; an override of a path the game lacks adds the
 * file. Overrides are kept in the same IndexedDB store (keys 'override:<lower-case path>'), apply
 * to whichever set is in use, survive loading / forgetting a set, and are shared live between
 * open pages (BroadcastChannel 'l2-game-files'; onOverridesChange(fn) to follow them).
 *
 * Paths are game-relative ('STYLES/CLASSIC.DAT'); lookups are case-insensitive.
 */
import { readZip, isZip } from '../lib/zip.js'
import { collectGameFiles, gameKey, layerFiles } from '../lib/gamefiles.js'
import { h, icon, popover, toast, brandMark } from './kit.js'

export { gameKey }

const BUNDLED = new Map(
  Object.entries(import.meta.glob('/game/**/*', { query: '?url', import: 'default', eager: true }))
    .filter(([p]) => !/\/\.DS_Store$/.test(p))
    .map(([p, url]) => {
      const path = p.replace(/^\/game\//, '')
      return [gameKey(path), { path, url }]
    }),
)

const DB = 'l2-game-files'
const STORE = 'sets'
const KEY = 'current'
const OVR = 'override:'
const ovrRange = () => IDBKeyRange.bound(OVR, `${OVR}\uffff`)

/** lower-case key -> { path, bytes } of the loaded set, or null */
let loaded = null
let loadedInfo = null
let ready = null
/** lower-case key -> { path, bytes, savedAt } */
let overrides = new Map()
/** bumped on every change of the overrides (cache keys) */
let ovrVersion = 0
/** the active set with the overrides on top (rebuilt lazily) */
let layered = null
const listeners = new Set()
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('l2-game-files') : null

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/** IndexedDB exists (not under Node: then everything lives in memory for this page only) */
const hasDb = () => typeof indexedDB !== 'undefined'

async function dbOp(mode, fn) {
  if (!hasDb()) return undefined
  const db = await openDb()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const req = fn(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(req?.result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

function setLoaded(record) {
  layered = null
  if (!record) { loaded = null; loadedInfo = null; return }
  loaded = new Map(record.files.map((f) => [gameKey(f.path), f]))
  loadedInfo = { name: record.name, count: record.files.length, missing: record.missing ?? [], loadedAt: record.loadedAt }
}

function setOverrides(records) {
  overrides = new Map(records.map((r) => [gameKey(r.path), r]))
  layered = null
  ovrVersion++
  for (const fn of listeners) { try { fn() } catch (err) { console.error(err) } }
}

/** the stored overrides */
const readOverrides = () => dbOp('readonly', (s) => s.getAll(ovrRange()))

/** reads the stored set and overrides (once); call before anything else */
export function initGameSource() {
  ready ??= (async () => {
    if (!hasDb()) return
    try {
      const db = await openDb()
      try {
        const [rec, ovr] = await new Promise((resolve, reject) => {
          const tx = db.transaction(STORE, 'readonly')
          const a = tx.objectStore(STORE).get(KEY)
          const b = tx.objectStore(STORE).getAll(ovrRange())
          tx.oncomplete = () => resolve([a.result, b.result])
          tx.onerror = () => reject(tx.error)
        })
        setLoaded(rec)
        setOverrides(ovr ?? [])
      } finally { db.close() }
    } catch (err) { console.warn('game files: IndexedDB unavailable', err) }
    // another page changed the overrides: re-read them
    if (channel) channel.onmessage = (e) => { if (e.data === 'overrides') readOverrides().then((r) => setOverrides(r ?? []), () => {}) }
  })()
  return ready
}

const active = () => (layered ??= layerFiles(loaded ?? BUNDLED, overrides))

// ------------------------------------------------------------------ overrides

/**
 * Replaces one game file (game-relative path, e.g. 'LEVELS/LEVEL010.DAT') for every reader, in
 * this page and (after a reload or via onOverridesChange) the others; stored in IndexedDB.
 */
export async function setOverride(path, bytes) {
  await initGameSource()
  const rec = { path: path.replace(/\\/g, '/').replace(/^\/+/, ''), bytes: new Uint8Array(bytes), savedAt: Date.now() }
  try { await dbOp('readwrite', (s) => s.put(rec, OVR + gameKey(path))) } catch (err) { console.warn('game files: override kept for this page only (IndexedDB unavailable)', err) }
  const next = new Map(overrides)
  next.set(gameKey(path), rec)
  setOverrides([...next.values()])
  channel?.postMessage('overrides')
}

/** removes one override (the original file returns) */
export async function clearOverride(path) {
  await initGameSource()
  try { await dbOp('readwrite', (s) => s.delete(OVR + gameKey(path))) } catch { /* nothing stored */ }
  const next = new Map(overrides)
  next.delete(gameKey(path))
  setOverrides([...next.values()])
  channel?.postMessage('overrides')
}

/** removes every override */
export async function clearOverrides() {
  await initGameSource()
  try { await dbOp('readwrite', (s) => s.delete(ovrRange())) } catch { /* nothing stored */ }
  setOverrides([])
  channel?.postMessage('overrides')
}

/** [{path, size, savedAt}], sorted by path */
export function listOverrides() {
  return [...overrides.values()].map((o) => ({ path: o.path, size: o.bytes.length, savedAt: o.savedAt })).sort((a, b) => a.path.localeCompare(b.path))
}

/** the override's bytes (a copy), or null when the file is not overridden */
export function getOverride(path) {
  const o = overrides.get(gameKey(path))
  return o ? o.bytes.slice() : null
}

/** when the file was overridden (ms since 1970), or 0 - for cache keys */
export const overrideStamp = (path) => overrides.get(gameKey(path))?.savedAt ?? 0

/** a number that changes whenever the overrides change (cache keys) */
export const overridesVersion = () => ovrVersion

/** calls `fn()` after every change of the overrides (also from other pages); returns an unsubscribe function */
export function onOverridesChange(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** { kind: 'loaded' | 'bundled' | 'none', count, name?, missing?, overrides } (overrides: the number of edited files) */
export function gameSourceInfo() {
  const n = overrides.size
  if (loaded) return { kind: 'loaded', ...loadedInfo, overrides: n }
  return BUNDLED.size ? { kind: 'bundled', count: BUNDLED.size, name: 'game/ folder', missing: [], overrides: n } : { kind: 'none', count: 0, missing: [], overrides: n }
}

/** every available game-relative path (original spelling), sorted */
export function gamePaths() {
  return [...active().values()].map((f) => f.path).sort((a, b) => a.localeCompare(b))
}

export const hasGameFile = (path) => active().has(gameKey(path))

/** the file's bytes (a fresh copy), or null if the game has no such file */
export async function readGameFile(path) {
  const f = active().get(gameKey(path))
  if (!f) return null
  if (f.bytes) return f.bytes.slice()
  const res = await fetch(f.url)
  if (!res.ok) throw new Error(`fetch ${f.url}: ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

/** a game file as loaded or bundled, ignoring overrides (the editor's "original" level, patched-game exports) */
export async function readOriginalGameFile(path) {
  const f = (loaded ?? BUNDLED).get(gameKey(path))
  if (!f) return null
  if (f.bytes) return f.bytes.slice()
  const res = await fetch(f.url)
  if (!res.ok) throw new Error(`fetch ${f.url}: ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

/**
 * For platform/files.js (fetchInto / runWithFiles): `urlOf(key)` and `fetchFn(url)` that read
 * through this source.
 */
export const storeSource = {
  urlOf: (k) => (hasGameFile(k) ? k : null),
  fetchFn: async (k) => {
    const b = await readGameFile(k)
    return b ? new Response(b) : new Response(null, { status: 404 })
  },
}

/**
 * Loads the game from user-supplied files: one ZIP, or many files with their folder paths
 * (`webkitRelativePath`, or `relPath` set by the drop handler). Keeps the result in IndexedDB.
 * @param {File[]} fileList
 * @returns {Promise<{count: number, root: string|null, missing: string[]}>}
 */
export async function loadGameFiles(fileList) {
  const files = [...fileList]
  let entries = []
  let name
  for (const f of files) {
    const bytes = new Uint8Array(await f.arrayBuffer())
    if (/\.zip$/i.test(f.name) || isZip(bytes)) {
      for (const e of await readZip(bytes)) entries.push(e)
      name ??= f.name
    } else {
      const rel = f.relPath || f.webkitRelativePath || f.name
      entries.push({ path: rel, bytes })
      name ??= rel.includes('/') ? `folder ${rel.slice(0, rel.indexOf('/'))}/` : `${files.length} files`
    }
  }
  const { files: game, root, missing } = collectGameFiles(entries)
  entries = null
  if (!game.length) throw new Error('no files found')
  const record = { name, files: game, missing, loadedAt: Date.now() }
  try { await dbOp('readwrite', (s) => s.put(record, KEY)) } catch (err) { console.warn('game files: not stored (IndexedDB unavailable)', err) }
  setLoaded(record)
  return { count: game.length, root, missing }
}

/** forgets the loaded set: back to the game/ folder */
export async function clearGameFiles() {
  try { await dbOp('readwrite', (s) => s.delete(KEY)) } catch { /* nothing stored */ }
  setLoaded(null)
}

/** files of a dropped folder tree (DataTransferItem.webkitGetAsEntry), each with `relPath` */
async function droppedFiles(dataTransfer) {
  const out = []
  const walk = async (entry, prefix) => {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej))
      file.relPath = prefix + entry.name
      out.push(file)
    } else if (entry.isDirectory) {
      const reader = entry.createReader()
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej))
        if (!batch.length) break
        for (const e of batch) await walk(e, `${prefix}${entry.name}/`)
      }
    }
  }
  const items = [...(dataTransfer.items ?? [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean)
  if (items.length) for (const e of items) await walk(e, '')
  else out.push(...dataTransfer.files)
  return out
}

/** loads user files with feedback; true when the set changed */
async function loadWithFeedback(files) {
  if (!files.length) return false
  const t = toast('Reading game files\u2026', { timeout: 0 })
  try {
    const r = await loadGameFiles(files)
    t.remove()
    if (r.missing.length && !confirm(`Loaded ${r.count} files, but these are missing:\n${r.missing.join('\n')}\n\nUse them anyway?`)) { await clearGameFiles(); return false }
    return true
  } catch (err) {
    t.remove()
    toast(`Could not load the game: ${err.message}`, { error: true })
    return false
  }
}

function filePickers(onLoaded) {
  const inZip = h('input', { type: 'file', accept: '.zip,.ZIP,*/*', multiple: true, hidden: true })
  const inDir = h('input', { type: 'file', webkitdirectory: true, multiple: true, hidden: true })
  inZip.onchange = async () => { if (await loadWithFeedback([...inZip.files])) onLoaded() }
  inDir.onchange = async () => { if (await loadWithFeedback([...inDir.files])) onLoaded() }
  document.body.append(inZip, inDir)
  return { zip: () => inZip.click(), dir: () => inDir.click() }
}

let dropBound = false
/** dropping a ZIP or the game folder anywhere on the page loads it (with a full-page hint while dragging) */
function bindDrop(onLoaded) {
  if (dropBound) return
  dropBound = true
  let overlay = null
  let depth = 0
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files')
  const hide = () => { overlay?.remove(); overlay = null; depth = 0 }
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return
    depth++
    overlay ??= document.body.appendChild(h('div.drop-overlay', h('div', 'Drop to load Lemmings 2', h('small', 'a ZIP of the game, or its installed folder - kept in this browser only'))))
  })
  window.addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) hide() })
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault() })
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    hide()
    if (await loadWithFeedback(await droppedFiles(e.dataTransfer))) onLoaded()
  })
}

/**
 * The game-files control for an app bar: a status pill (which files are in use) opening a menu to
 * load a ZIP / files or a folder, or reset; dropping a ZIP or folder anywhere on the page loads it.
 * `onChange()` runs after the set changed (default: reload the page).
 */
export function mountGameFilesControl(container, { onChange = () => location.reload() } = {}) {
  const pick = filePickers(onChange)
  bindDrop(onChange)
  const label = h('span')
  const pill = h('button.files-pill', { type: 'button', 'aria-haspopup': 'dialog' }, h('span.dot'), label, icon('chevron'))
  pill.querySelector('svg').style.cssText = 'width:13px;height:13px;flex:none'
  const show = () => {
    const info = gameSourceInfo()
    pill.classList.toggle('bad', info.kind === 'none')
    pill.classList.toggle('warn', !!info.missing?.length)
    label.textContent = (info.kind === 'loaded' ? `${info.name} \u00b7 ${info.count} files` : info.kind === 'bundled' ? `game/ folder \u00b7 ${info.count} files` : 'No game loaded')
      + (info.overrides ? ` \u00b7 ${info.overrides} edited` : '')
    pill.title = info.missing?.length ? `Missing: ${info.missing.join(', ')}` : 'Game files in use - click to change'
  }
  pill.onclick = () => {
    const info = gameSourceInfo()
    const when = info.loadedAt ? new Date(info.loadedAt).toLocaleString() : null
    popover(pill, [
      h('div.menu-label', 'Game files'),
      h('div', { style: { padding: '0 10px 8px', color: 'var(--text-2)', fontSize: '12px', maxWidth: '300px' } },
        info.kind === 'loaded' ? `Using "${info.name}" (${info.count} files), loaded ${when}. Stored in this browser only.`
          : info.kind === 'bundled' ? `Using the repository's game/ folder (${info.count} files) from the dev server.`
            : 'No game files yet. Load the original Lemmings 2: The Tribes (DOS).',
        info.missing?.length ? h('div', { style: { color: 'var(--warn)', marginTop: '6px' } }, `Missing: ${info.missing.join(', ')}`) : null),
      h('button.menu-item', { on: { click: pick.zip } }, icon('archive'), 'Load ZIP or files\u2026'),
      h('button.menu-item', { on: { click: pick.dir } }, icon('folder'), 'Choose game folder\u2026'),
      info.overrides ? [h('div.menu-sep'),
        h('div.menu-label', `${info.overrides} edited file${info.overrides === 1 ? '' : 's'}`),
        h('div', { style: { padding: '0 10px 6px', color: 'var(--text-2)', fontSize: '12px', maxWidth: '300px' } },
          'Used instead of the originals (e.g. levels saved by the level editor): ',
          h('span', { style: { fontFamily: 'var(--mono, monospace)' } }, listOverrides().map((o) => o.path).slice(0, 6).join(', ') + (info.overrides > 6 ? ', \u2026' : ''))),
        h('button.menu-item.danger', { on: { click: async () => { if (confirm(`Discard ${info.overrides} edited file${info.overrides === 1 ? '' : 's'}? The original files are used again.`)) { await clearOverrides(); onChange() } } } }, icon('reset'), 'Discard edits')] : null,
      info.kind === 'loaded' ? [h('div.menu-sep'), h('button.menu-item.danger', { on: { click: async () => { await clearGameFiles(); onChange() } } }, icon('reset'), 'Forget loaded files', h('span.hint', info.kind === 'loaded' && BUNDLED.size ? 'use game/' : ''))] : null,
      h('div.menu-sep'),
      h('div', { style: { padding: '2px 10px 4px', color: 'var(--text-3)', fontSize: '11.5px' } }, 'Tip: drop a ZIP or the folder anywhere on the page.'),
    ])
  }
  container.appendChild(pill)
  show()
  onOverridesChange(show)
  return { refresh: show, pickZip: pick.zip, pickDir: pick.dir }
}

/**
 * The full-page "no game files" state: what is needed, two big buttons, the drop hint.
 * @param {HTMLElement} container
 * @param {{title?: string, what?: string}} [o]
 */
export function mountEmptyState(container, { title = 'Load Lemmings 2: The Tribes', what = 'This page needs the original DOS game files.', onChange = () => location.reload() } = {}) {
  const pick = filePickers(onChange)
  bindDrop(onChange)
  const art = brandMark(76)
  art.classList.add('empty-art')
  container.replaceChildren(h('div.empty', h('div.empty-card',
    art,
    h('h2', title),
    h('p', what),
    h('p', 'Psygnosis, 1993. The released ZIP works as is, or the installed game folder.'),
    h('div.actions',
      h('button.btn.primary.lg', { on: { click: pick.zip } }, icon('archive'), 'Load ZIP\u2026'),
      h('button.btn.lg', { on: { click: pick.dir } }, icon('folder'), 'Choose folder\u2026')),
    h('div.empty-drop', '\u2026or drop the ZIP or the game folder anywhere on this page'),
    h('p.fine', { style: { marginTop: '14px' } }, 'The files never leave your computer: they are kept in this browser (IndexedDB) and shared by the inspector and the port.'))))
}
