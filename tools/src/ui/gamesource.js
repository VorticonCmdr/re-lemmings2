/**
 * Where the inspector and the port get the game's files from (browser only).
 *
 *  1. Files the user loaded: the original game as a ZIP, a folder (chosen or dropped) or loose
 *     files. They are kept in IndexedDB (database 'l2-game-files'), so they survive a reload and
 *     both pages (same origin) see them. While a loaded set exists, it is used alone.
 *  2. Otherwise the repository's game/ folder, as the dev server serves it (import.meta.glob;
 *     empty when game/ is absent, e.g. in a fresh clone or a deployed build).
 *
 * Paths are game-relative ('STYLES/CLASSIC.DAT'); lookups are case-insensitive.
 */
import { readZip, isZip } from '../lib/zip.js'
import { collectGameFiles, gameKey } from '../lib/gamefiles.js'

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

/** lower-case key -> { path, bytes } of the loaded set, or null */
let loaded = null
let loadedInfo = null
let ready = null

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function dbOp(mode, fn) {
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
  if (!record) { loaded = null; loadedInfo = null; return }
  loaded = new Map(record.files.map((f) => [gameKey(f.path), f]))
  loadedInfo = { name: record.name, count: record.files.length, missing: record.missing ?? [], loadedAt: record.loadedAt }
}

/** reads the stored set (once); call before anything else */
export function initGameSource() {
  ready ??= (async () => {
    try { setLoaded(await dbOp('readonly', (s) => s.get(KEY))) } catch (err) { console.warn('game files: IndexedDB unavailable', err) }
  })()
  return ready
}

const active = () => loaded ?? BUNDLED

/** { kind: 'loaded' | 'bundled' | 'none', count, name?, missing? } */
export function gameSourceInfo() {
  if (loaded) return { kind: 'loaded', ...loadedInfo }
  return BUNDLED.size ? { kind: 'bundled', count: BUNDLED.size, name: 'game/ folder', missing: [] } : { kind: 'none', count: 0, missing: [] }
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

/**
 * A small control: which files are in use, buttons to load a ZIP / files or a folder, a reset
 * button, and dropping a ZIP or folder anywhere on the page. `onChange()` runs after the set
 * changed (the pages reload themselves).
 */
export function mountGameFilesControl(container, { onChange = () => location.reload() } = {}) {
  const box = document.createElement('span')
  box.className = 'gamefiles'
  box.style.cssText = 'display:inline-flex;gap:6px;align-items:center;margin-left:auto;font-size:12px'
  box.innerHTML = `
    <span class="gamefiles-status" style="color:var(--dim)"></span>
    <button type="button" data-act="zip" title="The original game as a ZIP archive, or its files">Load game&hellip;</button>
    <button type="button" data-act="dir" title="The installed game's directory">Folder&hellip;</button>
    <button type="button" data-act="clear" title="Forget the loaded files and use the game/ folder">Reset</button>
    <input type="file" data-in="zip" accept=".zip,.ZIP,*/*" multiple hidden />
    <input type="file" data-in="dir" webkitdirectory multiple hidden />`
  container.appendChild(box)
  const status = box.querySelector('.gamefiles-status')
  const btnClear = box.querySelector('[data-act=clear]')
  const inZip = box.querySelector('[data-in=zip]')
  const inDir = box.querySelector('[data-in=dir]')
  const show = () => {
    const info = gameSourceInfo()
    btnClear.hidden = info.kind !== 'loaded'
    status.textContent = info.kind === 'loaded'
      ? `Game files: ${info.name} (${info.count})${info.missing.length ? ` - missing ${info.missing.length}` : ''}`
      : info.kind === 'bundled' ? `Game files: game/ folder (${info.count})` : 'No game files - load the original game'
    status.title = info.missing?.length ? `Missing: ${info.missing.join(', ')}` : 'Drop a ZIP or the game folder anywhere on the page'
    status.style.color = info.kind === 'none' || info.missing?.length ? '#ff8080' : ''
  }
  const load = async (files) => {
    if (!files.length) return
    status.textContent = 'loading game files...'
    try {
      const r = await loadGameFiles(files)
      if (r.missing.length && !confirm(`Loaded ${r.count} files, but these are missing:\n${r.missing.join('\n')}\n\nUse them anyway?`)) { await clearGameFiles(); show(); return }
      onChange()
    } catch (err) {
      status.textContent = `could not load: ${err.message}`
      status.style.color = '#ff8080'
    }
  }
  box.querySelector('[data-act=zip]').onclick = () => inZip.click()
  box.querySelector('[data-act=dir]').onclick = () => inDir.click()
  btnClear.onclick = async () => { await clearGameFiles(); onChange() }
  inZip.onchange = () => load([...inZip.files])
  inDir.onchange = () => load([...inDir.files])
  window.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types ?? [])].includes('Files')) e.preventDefault() })
  window.addEventListener('drop', async (e) => {
    if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return
    e.preventDefault()
    load(await droppedFiles(e.dataTransfer))
  })
  show()
  return { refresh: show }
}
