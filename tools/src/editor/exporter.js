/**
 * Test play and export. A level file replaces a slot (LEVELS\LEVELnnn.DAT, nnn = tribe * 10 +
 * level; practice 904-910); the editor writes plain FORM files, which the original loads as is
 * (LOAD.RKO only decompresses files that start with "GSCM"; tools/test/game/l2/custom-level.test.js).
 *
 * Test play stores the level as an override of its slot (ui/gamesource.js setOverride, seen by
 * the port in any tab) and opens the port's single-level player with ?test=1.
 */
import { h, icon, modal, toast, downloadBlob, confirmDialog } from '../ui/kit.js'
import * as gamesource from '../ui/gamesource.js'
import { TRIBES, TRIBE_COLORS } from '../ui/names.js'
import { serializeLevel, parseLevel, LEVEL_FILE_SIZE } from '../lib/level.js'
import { validateLevel } from '../lib/levelmodel.js'
import { writeZip } from '../lib/zip.js'
import { listLevels, levelThumbnail } from '../game/picker.js'
import { slotPath, slotFile, slotLabel, slotParts, slotOf, isPracticeSlot, PRACTICE_SLOTS } from './slots.js'
import { listDocs, putDoc } from './docstore.js'
import { loadStyle } from './assets.js'

const OVR_KEY = 'l2-editor-test-overrides'
const readOvr = () => { try { return JSON.parse(localStorage.getItem(OVR_KEY) ?? '[]') } catch { return [] } }
const writeOvr = (v) => { try { localStorage.setItem(OVR_KEY, JSON.stringify(v)) } catch { /* ignore */ } }

const errorsOf = (level, style) => validateLevel(level, style).filter((p) => p.severity === 'error')

/** the slot the editor's test play wrote last (to keep it up to date and clean it up) */
export const testOverrides = () => readOvr()

/** test play: validate, write the override for the doc's slot, open the port */
export async function testPlay(ed) {
  const probs = ed.allProblems().filter((p) => p.severity === 'error')
  if (probs.length) {
    toast(`Fix ${probs.length === 1 ? 'the error' : `${probs.length} errors`} first: ${probs[0].message}`, { error: true, action: { label: 'Show', run: () => ed.emit('show-check') } })
    return
  }
  if (typeof gamesource.setOverride !== 'function') { toast('Test play needs the port’s level override support (ui/gamesource.js setOverride)', { error: true }); return }
  const slot = ed.slot
  const path = slotPath(slot)
  // the editor keeps one test override: the previous one (another slot) gets its original back
  for (const p of readOvr()) if (p !== path) await gamesource.clearOverride(p).catch(() => {})
  await gamesource.setOverride(path, serializeLevel(ed.level))
  writeOvr([path])
  ed.testSlot = slot
  const w = window.open(`/tools/game/index.html?level=${slot}&test=1`, 'l2-test-play')
  if (!w) toast('The browser blocked the new tab: allow pop-ups for this page', { error: true })
  else toast(`Testing in ${slotLabel(slot)}'s slot (${slotFile(slot)})`)
}

/** keeps a running test play current after an edit (the port picks the new bytes up) */
export async function refreshTestOverride(ed) {
  if (ed.testSlot == null || ed.testSlot !== ed.slot) return
  const path = slotPath(ed.slot)
  if (!readOvr().includes(path) || typeof gamesource.setOverride !== 'function') return
  if (errorsOf(ed.level, ed.style).length) return
  await gamesource.setOverride(path, serializeLevel(ed.level)).catch(() => {})
}

/** removes the editor's test overrides (the shipped levels come back) */
export async function restoreOriginals() {
  const list = typeof gamesource.listOverrides === 'function' ? gamesource.listOverrides() : []
  for (const o of list) await gamesource.clearOverride(o.path).catch(() => {})
  writeOvr([])
  return list.length
}

/** a slot picker: tribe + level 1-10, or practice; onChange(slot) */
export function slotPicker(initial, onChange) {
  let slot = initial
  const tribeSel = h('select.input', { 'aria-label': 'Tribe' }, TRIBES.map((t, i) => h('option', { value: i }, t)), h('option', { value: 'p' }, 'Practice'))
  const levels = h('div.seg.levels-seg')
  const el = h('div.slot-picker', tribeSel, levels)
  const render = () => {
    const prac = isPracticeSlot(slot)
    tribeSel.value = prac ? 'p' : String(slotParts(slot).tribe)
    const n = prac ? PRACTICE_SLOTS.length : 10
    levels.replaceChildren(...Array.from({ length: n }, (_, i) => {
      const s = prac ? PRACTICE_SLOTS[i] : slotOf(slotParts(slot).tribe, i + 1)
      return h('button', { type: 'button', 'aria-pressed': String(s === slot), title: slotLabel(s), on: { click: () => { slot = s; render(); onChange(slot) } } }, String(i + 1))
    }))
  }
  tribeSel.onchange = () => { slot = tribeSel.value === 'p' ? PRACTICE_SLOTS[0] : slotOf(Number(tribeSel.value), isPracticeSlot(slot) ? 1 : slotParts(slot).level); render(); onChange(slot) }
  render()
  el.set = (s) => { slot = s; render() }
  return el
}

/** "replaces: <shipped level>" for a slot */
async function replacedInfo(slot) {
  const levels = await listLevels().catch(() => [])
  const e = levels.find((l) => l.level === slot)
  if (!e) return h('div.replaces.none', icon('info'), h('span', 'No shipped level uses this slot.'))
  const thumb = h('div.replaces-thumb')
  levelThumbnail(e, 200).then((c) => { const k = document.createElement('canvas'); k.width = c.width; k.height = c.height; k.getContext('2d').drawImage(c, 0, 0); thumb.replaceChildren(k) }).catch(() => {})
  return h('div.replaces', thumb, h('div', h('small', 'Replaces in the game'), h('b', e.name), h('span', `${slotFile(slot)} · ${e.tribe} · ${e.time}`)))
}

/** the export dialog */
export async function openExport(ed) {
  let mode = 'file'
  const docs = (await listDocs()).filter((d) => d.id !== ed.record.id)
  const picked = new Set()
  const replaces = h('div')
  const showReplaces = async () => replaces.replaceChildren(await replacedInfo(ed.slot))
  const picker = slotPicker(ed.slot, (s) => { ed.setSlot(s); showReplaces(); renderList(); update() })
  showReplaces()

  const modeBtn = (id, ic, title, text) => h('button.export-mode', { type: 'button', 'data-mode': id, on: { click: () => { mode = id; update() } } }, icon(ic), h('div', h('b', title), h('span', text)))
  const modes = h('div.export-modes',
    modeBtn('file', 'file', 'Level file', 'One LEVELnnn.DAT to copy into the game’s LEVELS folder.'),
    modeBtn('pack', 'archive', 'Level pack (ZIP)', 'Several of My levels, each in its slot, under LEVELS/.'),
    modeBtn('game', 'gamepad', 'Patched game (ZIP)', 'The whole loaded game with your level(s) in place, ready for DOSBox.'))

  const list = h('div.export-list')
  function renderList() {
    const rows = [{ rec: ed.record, current: true }, ...docs.map((rec) => ({ rec }))]
    const slots = new Map()
    for (const r of rows) if (r.current || picked.has(r.rec.id)) slots.set(r.rec.slot, (slots.get(r.rec.slot) ?? 0) + 1)
    list.replaceChildren(h('div.menu-label', 'Levels to include'), ...rows.map(({ rec, current }) => {
      const cb = h('input', { type: 'checkbox', checked: current || picked.has(rec.id), disabled: current })
      cb.onchange = () => { if (cb.checked) picked.add(rec.id); else picked.delete(rec.id); renderList(); update() }
      const clash = (current || picked.has(rec.id)) && slots.get(rec.slot) > 1
      return h('label.export-row', { class: clash ? 'clash' : '' }, cb, h('span.dot', { style: { color: TRIBE_COLORS[rec.style] } }), h('span.export-name', current ? ed.level.name || 'Untitled' : rec.name, current ? h('small', ' (this level)') : null),
        h('span.export-slot', { title: clash ? 'Two levels in the same slot' : '' }, clash ? icon('alert') : null, `${slotLabel(rec.slot)} · ${slotFile(rec.slot)}`))
    }))
  }
  renderList()

  const notes = h('div.export-notes',
    h('p', icon('info'), h('span', 'In the DOS game the level preview uses the tribe’s own art, and the lemmings you start with come from the save (60 for a tribe’s first level, then whoever survived) - not from the file.')),
    h('p.practice-note', icon('info'), h('span', 'Practice slots ignore the level’s skills (the practice screen sets its own).')))
  const status = h('div.export-status')
  const go = h('button.btn.primary.lg', { type: 'button' }, icon('download'), 'Export')
  const overrides = h('div.export-ovr')
  const body = h('div.export',
    h('section', h('div.menu-label', 'Slot in the game'), picker, replaces),
    h('section', h('div.menu-label', 'What to export'), modes, list, overrides),
    notes,
    h('div.export-foot', status, h('div.spacer'), h('button.btn.lg', { type: 'button', on: { click: () => m.close() } }, 'Cancel'), go))
  const m = modal('Export level', body, { narrow: false })
  m.el.classList.add('export-modal')

  function chosen() {
    return [{ rec: ed.record, level: ed.level, current: true }, ...docs.filter((d) => picked.has(d.id)).map((rec) => ({ rec, level: parseLevel(rec.bytes) }))]
  }

  async function check() {
    const items = mode === 'file' ? chosen().slice(0, 1) : chosen()
    const out = []
    const slots = new Map()
    for (const it of items) {
      const style = await loadStyle(it.level.style).catch(() => null)
      const errs = it.current ? ed.allProblems().filter((p) => p.severity === 'error') : errorsOf(it.level, style)
      if (errs.length) out.push(`${it.current ? 'This level' : `"${it.rec.name}"`}: ${errs[0].message}${errs.length > 1 ? ` (+${errs.length - 1} more)` : ''}`)
      if (slots.has(it.rec.slot)) out.push(`Two levels for ${slotLabel(it.rec.slot)}: "${slots.get(it.rec.slot)}" and "${it.rec.name}"`)
      slots.set(it.rec.slot, it.rec.name)
    }
    return out
  }

  async function update() {
    for (const b of modes.children) b.setAttribute('aria-pressed', String(b.dataset.mode === mode))
    list.hidden = mode === 'file'
    notes.querySelector('.practice-note').hidden = !isPracticeSlot(ed.slot)
    go.replaceChildren(icon('download'), mode === 'file' ? `Download ${slotFile(ed.slot)}` : mode === 'pack' ? 'Download level pack' : 'Download patched game')
    const ovr = typeof gamesource.listOverrides === 'function' ? gamesource.listOverrides() : []
    overrides.hidden = mode !== 'game' || !ovr.length
    overrides.replaceChildren(h('span', icon('alert'), `The game files in this browser have ${ovr.length} test-play replacement${ovr.length > 1 ? 's' : ''} (${ovr.map((o) => o.path.split('/').pop()).join(', ')}); they go into the ZIP too, unless replaced above.`),
      h('button.btn.sm', { type: 'button', on: { click: async () => { const n = await restoreOriginals(); toast(`${n} original file${n === 1 ? '' : 's'} restored`); update() } } }, 'Restore originals'))
    const problems = await check()
    status.replaceChildren(...(problems.length ? [h('span.bad', icon('error'), problems[0]), problems.length > 1 ? h('small', ` +${problems.length - 1} more`) : null] : [h('span.ok', icon('check'), mode === 'file' ? `${LEVEL_FILE_SIZE} bytes, plain FORM/L2LV` : 'Ready')]))
    go.disabled = problems.length > 0
  }
  update()

  go.onclick = async () => {
    go.disabled = true
    const t = toast('Preparing the download…', { timeout: 0 })
    try {
      if (mode === 'file') {
        downloadBlob(serializeLevel(ed.level), slotFile(ed.slot))
      } else {
        const levels = chosen().map((it) => ({ path: slotPath(it.rec.slot), bytes: serializeLevel(it.level) }))
        if (mode === 'pack') {
          const zip = await writeZip(levels)
          downloadBlob(zip, `${safeName(ed.level.name)}-levels.zip`, 'application/zip')
        } else {
          const zip = await patchedGame(levels)
          downloadBlob(zip, `Lemmings2-${safeName(ed.level.name)}.zip`, 'application/zip')
        }
      }
      ed.record = { ...ed.record, exported: Date.now() }
      putDoc(ed.record).catch(() => {})
      t.remove()
      toast(mode === 'file' ? `Saved ${slotFile(ed.slot)}: copy it into the game’s LEVELS folder` : 'Download ready')
      m.close()
    } catch (err) {
      t.remove()
      toast(`Export failed: ${err.message}`, { error: true })
      go.disabled = false
    }
  }
}

/** every game file (as the game source has them, overrides included) with the levels in place, under L2/ */
async function patchedGame(levels) {
  const paths = gamesource.gamePaths()
  if (!paths.length) throw new Error('no game files loaded')
  const byKey = new Map(levels.map((l) => [l.path.toLowerCase(), l]))
  const entries = []
  for (const p of paths) {
    const k = p.toLowerCase()
    const lv = byKey.get(k)
    if (lv) { entries.push({ path: `L2/${p}`, bytes: lv.bytes }); byKey.delete(k); continue }
    const b = await (gamesource.readOriginalGameFile ?? gamesource.readGameFile)(p)
    if (b) entries.push({ path: `L2/${p}`, bytes: b })
  }
  for (const lv of byKey.values()) entries.push({ path: `L2/${lv.path}`, bytes: lv.bytes })
  return writeZip(entries)
}

const safeName = (s) => (s || 'level').trim().replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'level'

export { confirmDialog }
