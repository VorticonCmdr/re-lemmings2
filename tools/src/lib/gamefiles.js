/**
 * Picks the game's files out of whatever the user supplied (DOM-free): a ZIP of the game, a
 * dropped or chosen folder, or loose files. The game directory is where L2.EXE (or, failing
 * that, L2.RKO / VLEMMS.DAT) lies; everything under it is kept with paths relative to it, so
 * 'Lemm2/STYLES/CLASSIC.DAT' in a ZIP becomes 'STYLES/CLASSIC.DAT'. Lookups are by lower-case
 * key (the game opens files in DOS style, case-insensitive).
 */

/** files the port needs; the inspector shows what it finds */
export const REQUIRED_FILES = [
  'AUTORUN.RKO', 'TEXT.RKO', 'BOBS256.RKO', 'LOAD.RKO', 'GAL.RKO', 'VGA.RKO', 'PROCESS.RKO', 'L2.RKO',
  'L2.INI', 'VLEMMS.DAT', 'PANEL.DAT', 'ICONS.DAT', 'POINTER.DAT', 'FONT.DAT', 'INTERN.DAT', 'MASKS.DAT',
  'STYLES/CLASSIC.DAT', 'LEVELS/LEVEL000.DAT', 'FRONTEND/SCRIPTS/MENU.GAL',
]

const MARKERS = ['l2.exe', 'l2.rko', 'vlemms.dat']

export const gameKey = (p) => p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()

const baseName = (p) => p.slice(p.lastIndexOf('/') + 1)
const dirName = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '')

/** junk that archivers and file managers add */
const isJunk = (p) => /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i.test(p)

/**
 * @param {{path: string, bytes: Uint8Array}[]} entries
 * @returns {{files: {path: string, bytes: Uint8Array}[], root: string|null, missing: string[]}}
 *   `root`: the game directory inside the input ('' = top level, null = not found: then all
 *   entries are kept as given); `missing`: REQUIRED_FILES not among `files`
 */
export function collectGameFiles(entries) {
  const list = entries
    .map((e) => ({ path: e.path.replace(/\\/g, '/').replace(/^\/+/, ''), bytes: e.bytes }))
    .filter((e) => !isJunk(e.path))
  let root = null
  for (const marker of MARKERS) {
    // the shallowest match: a ZIP may also contain backups deeper down
    const hits = list.filter((e) => baseName(e.path).toLowerCase() === marker).sort((a, b) => a.path.split('/').length - b.path.split('/').length)
    if (hits.length) { root = dirName(hits[0].path); break }
  }
  const files = (root === null ? list : list.filter((e) => e.path.startsWith(root)).map((e) => ({ path: e.path.slice(root.length), bytes: e.bytes })))
  const have = new Set(files.map((f) => gameKey(f.path)))
  const missing = REQUIRED_FILES.filter((f) => !have.has(gameKey(f)))
  return { files, root, missing }
}

/**
 * The game's files with per-file overrides on top (edited files, e.g. a level from the editor):
 * `base` and `overrides` are Maps gameKey -> {path, ...}. An override replaces the base entry
 * (keeping the base's spelling of the path) or adds a file the base lacks. Returns `base` itself
 * when there are no overrides.
 * @param {Map<string, {path: string}>} base
 * @param {Map<string, {path: string, bytes: Uint8Array}>} overrides
 * @returns {Map<string, {path: string, bytes?: Uint8Array, url?: string, override?: boolean}>}
 */
export function layerFiles(base, overrides) {
  if (!overrides?.size) return base
  const out = new Map(base)
  for (const [k, o] of overrides) out.set(k, { ...o, path: base.get(k)?.path ?? o.path, override: true })
  return out
}
