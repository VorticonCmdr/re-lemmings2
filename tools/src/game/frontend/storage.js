/**
 * Writable files for the frontend (SAVE.DAT, and L2.INI as a port extension) as an injectable
 * provider: `{ read(name) -> Uint8Array|null, write(name, bytes), has(name) }`, names lower-case
 * DOS paths ('save.dat'). The frontend's DOS layer looks here first and falls back to the game
 * files (read-only).
 */

const key = (n) => String(n).replace(/\\/g, '/').toLowerCase()

/** node / tests: a Map */
export function memoryStorage(initial = {}) {
  const files = new Map(Object.entries(initial).map(([k, v]) => [key(k), v]))
  return {
    files,
    read: (n) => files.get(key(n)) ?? null,
    write: (n, b) => { files.set(key(n), Uint8Array.from(b)) },
    has: (n) => files.has(key(n)),
  }
}

/** browser: localStorage, base64 per file under `prefix + name` */
export function localStorageStorage(ls = globalThis.localStorage, prefix = 'lemmings2:file:') {
  const enc = (b) => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s) }
  const dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
  return {
    read: (n) => { const s = ls.getItem(prefix + key(n)); return s === null ? null : dec(s) },
    write: (n, b) => { ls.setItem(prefix + key(n), enc(b)) },
    has: (n) => ls.getItem(prefix + key(n)) !== null,
    remove: (n) => ls.removeItem(prefix + key(n)),
  }
}
