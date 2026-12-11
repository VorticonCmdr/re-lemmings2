/**
 * The editor's documents ("My levels"): IndexedDB database 'l2-editor-docs', store 'docs'.
 * A record keeps the level as the exact file bytes (serializeLevel, 8648 bytes) - so what is
 * stored is what would be exported - plus a little metadata and a thumbnail:
 *   { id, name, style, sizeCode, slot, origin: {kind: 'new'|'shipped'|'import', slot?, file?},
 *     created, modified, bytes: Uint8Array, thumb: Blob|null }
 * A synchronous localStorage copy of the open document's bytes covers a crash or a tab closed
 * before the asynchronous write lands (`backup` / `takeBackup`).
 */
import { parseLevel, serializeLevel } from '../lib/level.js'

const DB = 'l2-editor-docs'
const STORE = 'docs'
const BACKUP_KEY = 'l2-editor-backup'

let dbp = null
function db() {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbp
}

async function op(mode, fn) {
  const d = await db()
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, mode)
    const req = fn(tx.objectStore(STORE))
    tx.oncomplete = () => resolve(req?.result)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

/** a record for a level (new or updated: pass the previous record as `base`) */
export function makeRecord(level, { base, slot, origin } = {}) {
  const now = Date.now()
  return {
    id: base?.id ?? newId(),
    name: (level.name ?? '').trim() || 'Untitled level',
    style: level.style,
    sizeCode: level.tileArrangementCode,
    slot: slot ?? base?.slot ?? 0,
    origin: origin ?? base?.origin ?? { kind: 'new' },
    created: base?.created ?? now,
    modified: now,
    bytes: serializeLevel(level),
    thumb: base?.thumb ?? null,
  }
}

export const levelOf = (record) => parseLevel(record.bytes)

export const listDocs = async () => ((await op('readonly', (s) => s.getAll())) ?? []).sort((a, b) => b.modified - a.modified)
export const getDoc = (id) => op('readonly', (s) => s.get(id))
export const putDoc = (record) => op('readwrite', (s) => s.put(record))
export const deleteDoc = (id) => op('readwrite', (s) => s.delete(id))

const toB64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s) }
const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))

/** keeps the open document's latest bytes in localStorage (synchronous: survives an abrupt close) */
export function backup(record) {
  try {
    const { bytes, thumb, ...meta } = record
    localStorage.setItem(BACKUP_KEY, JSON.stringify({ ...meta, b64: toB64(bytes) }))
  } catch { /* storage full or unavailable */ }
}

export function clearBackup(id) {
  try {
    const b = JSON.parse(localStorage.getItem(BACKUP_KEY) ?? 'null')
    if (!id || b?.id === id) localStorage.removeItem(BACKUP_KEY)
  } catch { /* ignore */ }
}

/** the backup when it is newer than what IndexedDB has (a write that did not land), else null */
export async function takeBackup() {
  let b
  try { b = JSON.parse(localStorage.getItem(BACKUP_KEY) ?? 'null') } catch { return null }
  if (!b?.id || !b.b64) return null
  const stored = await getDoc(b.id).catch(() => null)
  if (stored && stored.modified >= b.modified) return null
  const { b64, ...meta } = b
  const record = { ...meta, bytes: fromB64(b64), thumb: stored?.thumb ?? null }
  try { parseLevel(record.bytes) } catch { return null }
  await putDoc(record)
  return record
}
