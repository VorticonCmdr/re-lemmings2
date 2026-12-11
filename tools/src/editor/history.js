/**
 * The editor's undo/redo: a stack of changes, each the before/after values of what one user
 * action touched (cells, object slots, header fields, or the whole level for a resize). DOM-free.
 *
 *   const hist = new History(doc)          // doc.level is the level being edited
 *   hist.begin('Stamp'); hist.setCell(i, cell); ...; hist.commit()   // one drag = one step
 *   hist.run('Rename', () => hist.setField('name', 'X'), { coalesce: 'name' })
 *   hist.undo() / hist.redo() / hist.goto(n)  -> the change applied (for redrawing), or null
 *
 * Values are stored by reference: callers replace cells, objects and fields with new values and
 * never mutate a stored one in place (cells come from makeCell, objects and skills are copied).
 * Consecutive commits with the same `coalesce` key within COALESCE_MS merge into one step
 * (typing a name, nudging with the arrow keys).
 */
export const COALESCE_MS = 1500

export function emptyChange(label = '', coalesce = null) {
  return { label, coalesce, time: 0, cells: new Map(), objects: new Map(), fields: new Map(), level: null }
}

export const isEmptyChange = (c) => !c.cells.size && !c.objects.size && !c.fields.size && !c.level

const sameValue = (a, b) => a === b || (a && b && typeof a === 'object' && JSON.stringify(a) === JSON.stringify(b))

/** applies a change to doc (dir 'redo' = after values, 'undo' = before values) */
export function applyChange(doc, change, dir) {
  const k = dir === 'undo' ? 0 : 1
  if (change.level && dir === 'redo') doc.level = change.level[1]
  const { level } = doc
  const cells = [...change.cells]
  const objects = [...change.objects]
  const fields = [...change.fields]
  if (dir === 'undo') { cells.reverse(); objects.reverse(); fields.reverse() }
  for (const [i, v] of cells) level.terrain[i] = v[k]
  for (const [i, v] of objects) level.objects[i] = v[k]
  for (const [key, v] of fields) level[key] = v[k]
  if (change.level && dir === 'undo') doc.level = change.level[0]
}

/** merges b (later) into a: a's before values, b's after values; drops entries that end unchanged */
export function mergeChanges(a, b) {
  const out = emptyChange(a.label, a.coalesce)
  out.time = b.time
  for (const key of ['cells', 'objects', 'fields']) {
    for (const [i, v] of a[key]) out[key].set(i, [v[0], v[1]])
    for (const [i, v] of b[key]) {
      const prev = out[key].get(i)
      out[key].set(i, [prev ? prev[0] : v[0], v[1]])
    }
    for (const [i, v] of out[key]) if (sameValue(v[0], v[1]) && !a.level && !b.level) out[key].delete(i)
  }
  if (a.level || b.level) out.level = [a.level ? a.level[0] : b.level[0], b.level ? b.level[1] : a.level[1]]
  return out
}

export class History {
  /** @param {{level: object}} doc  @param {{limit?: number, now?: () => number}} [o] */
  constructor(doc, { limit = 5000, now = () => Date.now() } = {}) {
    this.doc = doc
    this.past = []
    this.future = []
    this.tx = null
    this.depth = 0
    this.limit = limit
    this.now = now
    /** bumped on every change to the level (commit, undo, redo): autosave / dirty tracking */
    this.version = 0
    this.listeners = new Set()
  }

  /** fn(change, kind: 'commit' | 'undo' | 'redo' | 'cancel') */
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  emit(change, kind) { this.version++; for (const fn of this.listeners) fn(change, kind) }

  get canUndo() { return this.past.length > 0 }
  get canRedo() { return this.future.length > 0 }
  get inTransaction() { return !!this.tx }

  /** starts a step (nested begins join the open one) */
  begin(label, { coalesce = null } = {}) {
    if (this.depth++ === 0) this.tx = emptyChange(label, coalesce)
    return this.tx
  }

  record(map, key, before, after) {
    if (!this.tx) throw new Error('History: no open step (call begin first)')
    const prev = map.get(key)
    map.set(key, [prev ? prev[0] : before, after])
  }

  setCell(i, cell) {
    const { terrain } = this.doc.level
    if (terrain[i] === cell) return
    this.record(this.tx.cells, i, terrain[i], cell)
    terrain[i] = cell
  }

  setObject(slot, obj) {
    const { objects } = this.doc.level
    this.record(this.tx.objects, slot, objects[slot], obj)
    objects[slot] = obj
  }

  setField(key, value) {
    const level = this.doc.level
    if (sameValue(level[key], value)) return
    this.record(this.tx.fields, key, level[key], value)
    level[key] = value
  }

  /** replaces the whole level (resize, style change); only cell/field edits after it may share the step */
  setLevel(level) {
    if (!this.tx) throw new Error('History: no open step')
    if (this.tx.cells.size || this.tx.objects.size || this.tx.fields.size) throw new Error('History: setLevel must come first in a step')
    this.tx.level = [this.tx.level ? this.tx.level[0] : this.doc.level, level]
    this.doc.level = level
  }

  /** ends the step; returns it (or null when nothing changed) */
  commit() {
    if (!this.tx) return null
    if (--this.depth > 0) return null
    const change = this.tx
    this.tx = null
    for (const key of ['cells', 'objects', 'fields']) for (const [i, v] of change[key]) if (sameValue(v[0], v[1])) change[key].delete(i)
    if (isEmptyChange(change)) return null
    change.time = this.now()
    const last = this.past[this.past.length - 1]
    if (change.coalesce && last && last.coalesce === change.coalesce && change.time - last.time < COALESCE_MS && !this.future.length) {
      const merged = mergeChanges(last, change)
      if (isEmptyChange(merged)) this.past.pop()
      else this.past[this.past.length - 1] = merged
    } else {
      this.past.push(change)
      if (this.past.length > this.limit) this.past.shift()
    }
    this.future = []
    this.emit(change, 'commit')
    return change
  }

  /** abandons the open step, restoring what it changed */
  cancel() {
    if (!this.tx) return null
    const change = this.tx
    this.tx = null
    this.depth = 0
    applyChange(this.doc, change, 'undo')
    if (!isEmptyChange(change)) this.emit(change, 'cancel')
    return change
  }

  /** begin + fn() + commit (cancel on a throw) */
  run(label, fn, opts) {
    this.begin(label, opts)
    try { fn() } catch (err) { this.cancel(); throw err }
    return this.commit()
  }

  /** no later step merges into the last one (e.g. after the user pauses typing) */
  seal() { const last = this.past[this.past.length - 1]; if (last) last.coalesce = null }

  undo() {
    if (this.tx) this.cancel()
    const change = this.past.pop()
    if (!change) return null
    applyChange(this.doc, change, 'undo')
    this.future.push(change)
    this.emit(change, 'undo')
    return change
  }

  redo() {
    if (this.tx) this.cancel()
    const change = this.future.pop()
    if (!change) return null
    applyChange(this.doc, change, 'redo')
    this.past.push(change)
    this.emit(change, 'redo')
    return change
  }

  /** moves to the state after `n` steps (0 = the start); returns the changes applied */
  goto(n) {
    const out = []
    while (this.past.length > n && this.past.length) out.push(this.undo())
    while (this.past.length < n && this.future.length) out.push(this.redo())
    return out
  }

  /** labels: [{label, time, done}] oldest first (done = part of the current state) */
  entries() {
    return [
      ...this.past.map((c) => ({ label: c.label, time: c.time, done: true })),
      ...[...this.future].reverse().map((c) => ({ label: c.label, time: c.time, done: false })),
    ]
  }

  clear() { this.past = []; this.future = []; this.tx = null; this.depth = 0 }
}
