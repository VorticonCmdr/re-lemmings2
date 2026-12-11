/**
 * The save slots kept in this browser, as data (DOM-free; saveui.js shows them): summaries of
 * SAVE.DAT (lib/save.js), validation of a file to import, the JSON backup bundle, and a builder
 * for synthetic saves (tests, scripted browser checks).
 *
 * A level counts as done when its best saved count is non-zero - the test the game itself uses to
 * open the next level (CountReachableLevels 0xE5E). Level n of tribe t is LEVELS/LEVEL<10t+n>.DAT
 * (LevelSelectScreen: LevelNum = tribe*10 + level).
 */
import { parseSave, serializeSave, emptySave, SAVE_SIZE, SLOT_COUNT, EMPTY_NAME } from '../../lib/save.js'

export { SAVE_SIZE, SLOT_COUNT }

export const MEDALS = Object.freeze(['none', 'bronze', 'silver', 'gold'])
export const BUNDLE_FORMAT = 'lemmings2-port-saves'

/** level file number of (tribe, level) */
export const levelNumber = (tribe, level) => tribe * 10 + level

function summarizeTribe(levels) {
  const s = { levels, gold: 0, silver: 0, bronze: 0, done: 0, saved: 0, best: 0, lowest: 3 }
  for (const lv of levels) {
    const md = lv.medal > 3 ? 0 : lv.medal
    if (md === 3) s.gold++
    else if (md === 2) s.silver++
    else if (md === 1) s.bronze++
    if (lv.saved > 0) { s.done++; s.saved += lv.saved }
    if (md > s.best) s.best = md
    if (md < s.lowest) s.lowest = md
  }
  return s
}

/** one parsed slot -> {name, empty, currentTribe, tribes[12], done, saved, gold, silver, bronze} */
export function summarizeSlot(slot, index = 0) {
  const tribes = slot.tribes.map((t) => summarizeTribe(t.levels))
  const sum = (k) => tribes.reduce((a, t) => a + t[k], 0)
  const played = tribes.some((t) => t.levels.some((l) => l.saved !== 0 || l.medal !== 0))
  return {
    index,
    name: slot.name,
    empty: !played && (slot.name === EMPTY_NAME || slot.name === ''),
    currentTribe: slot.lastTribe,
    tribes,
    done: sum('done'),
    saved: sum('saved'),
    gold: sum('gold'),
    silver: sum('silver'),
    bronze: sum('bronze'),
  }
}

/** SAVE.DAT bytes (or null: no file yet) -> {slots: summaries} */
export function summarizeSave(bytes) {
  const save = bytes ? parseSave(bytes) : emptySave()
  return { exists: !!bytes, slots: save.slots.map(summarizeSlot) }
}

/** the slot furthest along (most levels done, then most medals, then lemmings saved); null when all are empty */
export function mostAdvancedSlot(summary) {
  let best = null
  for (const s of summary.slots) {
    if (s.empty) continue
    const score = [s.done, s.gold * 3 + s.silver * 2 + s.bronze, s.saved]
    const i = best ? score.findIndex((v, k) => v !== best.score[k]) : -1
    if (!best || (i >= 0 && score[i] > best.score[i])) best = { s, score }
  }
  return best ? best.s.index : null
}

/** the progress record of slot n (0x1E2 bytes, what the game copies into memory) */
export function slotProgress(bytes, n) {
  const o = 0xc8 + n * 0x1e2
  return bytes ? bytes.slice(o, o + 0x1e2) : null
}

/**
 * Is this a SAVE.DAT the game can read? -> {ok: true, summary} | {ok: false, error}
 * The game reads exactly 0xFD8 bytes; medal words above 3 or a tribe word above 11 mean the file is
 * something else.
 */
export function validateSaveDat(bytes) {
  if (!(bytes instanceof Uint8Array)) return { ok: false, error: 'Not a file' }
  if (bytes.length !== SAVE_SIZE) return { ok: false, error: `A SAVE.DAT is exactly ${SAVE_SIZE} bytes; this file has ${bytes.length}.` }
  const save = parseSave(bytes)
  for (const [i, slot] of save.slots.entries()) {
    if (slot.lastTribe > 11) return { ok: false, error: `Slot ${i + 1}: tribe ${slot.lastTribe} does not exist - not a Lemmings 2 save.` }
    for (const t of slot.tribes) for (const l of t.levels) if (l.medal > 3) return { ok: false, error: `Slot ${i + 1}: a medal value of ${l.medal} - not a Lemmings 2 save.` }
    for (let k = 0; k < 25; k++) { const c = slot.nameBytes[k]; if (!c) break; if (c < 0x20 || c > 0x7e) return { ok: false, error: `Slot ${i + 1}: the name has non-text bytes - not a Lemmings 2 save.` } }
  }
  return { ok: true, summary: summarizeSave(bytes) }
}

const b64 = (b) => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s) }
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

/** a JSON backup of this browser's game files: {format, version, created, files: {'save.dat': base64, 'l2.ini': base64}} */
export function makeBundle(files, created = new Date().toISOString()) {
  const out = {}
  for (const [k, v] of Object.entries(files)) if (v) out[k.toLowerCase()] = b64(v)
  return JSON.stringify({ format: BUNDLE_FORMAT, version: 1, created, files: out }, null, 2)
}

/** the inverse of makeBundle -> {files: {'save.dat'?: Uint8Array, 'l2.ini'?: Uint8Array}}; throws on a foreign file */
export function parseBundle(text) {
  let j
  try { j = JSON.parse(text) } catch { throw new Error('Not a JSON file') }
  if (j?.format !== BUNDLE_FORMAT || typeof j.files !== 'object') throw new Error('Not a Lemmings 2 saves backup')
  const files = {}
  for (const [k, v] of Object.entries(j.files)) {
    if (!/^(save\.dat|l2\.ini)$/.test(k)) continue
    files[k] = unb64(v)
  }
  if (files['save.dat']) { const v = validateSaveDat(files['save.dat']); if (!v.ok) throw new Error(v.error) }
  return { files, created: j.created }
}

/**
 * A synthetic SAVE.DAT: slots [{name, currentTribe?, levels: {[tribe]: [[saved, medal], ...]}}]
 * (missing slots stay '<Unsaved Position>').
 */
export function buildSaveDat(slots = []) {
  const save = emptySave()
  slots.forEach((spec, i) => {
    if (!spec) return
    const slot = save.slots[i]
    slot.name = spec.name ?? EMPTY_NAME
    slot.nameBytes = null
    slot.lastTribe = spec.currentTribe ?? 1
    for (const [t, levels] of Object.entries(spec.levels ?? {})) levels.forEach(([saved, medal], l) => { slot.tribes[t].levels[l] = { saved, medal } })
  })
  return serializeSave(save)
}
