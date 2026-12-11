/**
 * Game files for the l2 setup outside node: an in-memory store with the synchronous
 * `readFile(dosPath)` / `readModule(name)` interface l2/machine.js takes, filled by fetching.
 *
 * The setup reads files synchronously, so they must be in the store before it runs. Rather than a
 * hand-kept list, `runWithFiles` runs the setup, and when it fails because files were missing
 * (each miss is recorded), fetches exactly those and runs it again.
 *
 * Paths: the game spells them in DOS style ('styles\\classic.dat', case-insensitive); the
 * store keys are lower-case with '/' separators, relative to the game directory.
 */

export const normPath = (p) => p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()

export function createFileStore() {
  const files = new Map()
  const missing = new Set()
  const read = (path) => {
    const k = normPath(path)
    const b = files.get(k)
    if (!b) missing.add(k)
    return b ?? null
  }
  return {
    files,
    missing,
    add(path, bytes) { files.set(normPath(path), bytes) },
    has: (path) => files.has(normPath(path)),
    readFile: read,
    readModule(name) {
      const b = read(`${name}.rko`)
      if (!b) throw new Error(`module ${name}.RKO not loaded`)
      return b
    },
  }
}

/**
 * Fetches files into the store. `urlOf(normPath)` gives the URL of a game file (or null when the
 * game has no such file - the setup then sees null, as the original sees a failed open).
 */
export async function fetchInto(store, paths, urlOf, fetchFn = fetch) {
  await Promise.all(paths.map(async (p) => {
    const k = normPath(p)
    if (store.files.has(k)) return
    const url = urlOf(k)
    if (!url) return
    const res = await fetchFn(url)
    if (!res.ok) throw new Error(`fetch ${url}: ${res.status}`)
    store.add(k, new Uint8Array(await res.arrayBuffer()))
  }))
}

/**
 * Runs `fn()` (which reads through the store); while it fails having recorded misses that can be
 * fetched, fetches them and retries. Returns fn's result; rethrows other failures.
 */
export async function runWithFiles(store, fn, urlOf, { fetchFn = fetch, maxRounds = 32 } = {}) {
  for (let round = 0; ; round++) {
    store.missing.clear()
    try {
      return fn()
    } catch (err) {
      const want = [...store.missing].filter((k) => urlOf(k))
      if (!want.length || round >= maxRounds) throw err
      await fetchInto(store, want, urlOf, fetchFn)
    }
  }
}
