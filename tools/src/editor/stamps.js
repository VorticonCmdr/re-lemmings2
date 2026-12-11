/**
 * "My stamps": selections saved for reuse, per tribe style (tile ids only mean something in
 * their own style), kept in localStorage 'l2-editor-stamps'. Recently used palette items per
 * style in 'l2-editor-recent'.
 */
const KEY = 'l2-editor-stamps'
const RECENT_KEY = 'l2-editor-recent'

const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k) ?? 'null') ?? d } catch { return d } }
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true } catch { return false } }

/** [{id, name, style, pattern, created}] */
export const listStamps = () => read(KEY, [])

export function saveStamp({ name, style, pattern }) {
  const all = listStamps()
  const s = { id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, name, style, pattern, created: Date.now() }
  all.unshift(s)
  if (!write(KEY, all)) throw new Error('Browser storage is full')
  return s
}

export function renameStamp(id, name) { write(KEY, listStamps().map((s) => (s.id === id ? { ...s, name } : s))) }
export function deleteStamp(id) { write(KEY, listStamps().filter((s) => s.id !== id)) }

/** recent palette picks of a style: [{kind: 'piece'|'tile', id}] newest first, at most 10 */
export const recent = (style) => read(RECENT_KEY, {})[style] ?? []

export function pushRecent(style, item) {
  const all = read(RECENT_KEY, {})
  const list = (all[style] ?? []).filter((r) => !(r.kind === item.kind && r.id === item.id))
  list.unshift(item)
  all[style] = list.slice(0, 10)
  write(RECENT_KEY, all)
}
