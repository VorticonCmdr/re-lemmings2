/**
 * The start screen: new level, open a shipped level, import a .DAT, and My levels (every
 * document saved in this browser, with thumbnail, tribe, slot and when it changed).
 */
import { h, icon, modal, popover, toast, confirmDialog, brandMark, downloadBlob } from '../ui/kit.js'
import { TRIBES, TRIBE_COLORS } from '../ui/names.js'
import { MAP_SIZES, parseLevel, serializeLevel } from '../lib/level.js'
import { openLevelPicker } from '../game/picker.js'
import * as gamesource from '../ui/gamesource.js'
import { listDocs, putDoc, deleteDoc, makeRecord, getDoc, newId } from './docstore.js'
import { loadStyle } from './assets.js'
import { newLevel } from './templates.js'
import { sizeGlyph } from './panel.js'
import { slotLabel, slotFile, slotOfPath, isValidSlot } from './slots.js'
import { restoreOriginals } from './exporter.js'

const ago = (t) => {
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 45) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`
  return new Date(t).toLocaleDateString()
}

/** creates a document from a level and opens it */
export async function createDoc(level, { origin, slot }, open) {
  const rec = makeRecord(level, { slot, origin })
  await putDoc(rec)
  open(rec.id)
}

/** reads .DAT files into new documents */
export async function importFiles(files, open) {
  let last = null
  for (const f of files) {
    try {
      const level = parseLevel(new Uint8Array(await f.arrayBuffer()))
      const n = slotOfPath(f.name)
      const rec = makeRecord(level, { slot: isValidSlot(n) ? n : level.style * 10, origin: { kind: 'import', file: f.name } })
      await putDoc(rec)
      last = rec
      toast(`Imported ${f.name}: "${rec.name}"`)
    } catch (err) {
      toast(`${f.name} is not a level file the editor can read (${err.message})`, { error: true })
    }
  }
  if (last) open(last.id)
}

export function mountStart(main, { open, appbar }) {
  const grid = h('div.docs-grid')
  const banner = h('div.ovr-banner', { hidden: true })
  const fileIn = h('input', { type: 'file', accept: '.dat,.DAT', multiple: true, hidden: true })
  fileIn.onchange = () => importFiles([...fileIn.files], open)
  const hero = h('section.start-hero',
    h('div.start-hero-text', h('h1', 'Level editor'), h('p', 'Build levels for Lemmings 2: The Tribes that the original DOS game loads. Paint terrain with each tribe’s own tiles, place entrances, exits and traps, test-play in the browser port, and export LEVELnnn.DAT files.')),
    h('div.start-actions',
      h('button.btn.primary.lg', { on: { click: () => newLevelDialog(open) } }, icon('plus'), 'New level'),
      h('button.btn.lg', { on: { click: () => openShipped(open) } }, icon('map'), 'Open a shipped level'),
      h('button.btn.lg', { on: { click: () => fileIn.click() } }, icon('upload'), 'Import .DAT')))
  const head = h('div.docs-head', h('h2', 'My levels'), h('span.muted.docs-count'), h('div.spacer'), h('span.muted.docs-tip', 'Saved in this browser as you edit · drop .DAT files here to import'))
  main.replaceChildren(h('div.start', h('div.start-inner', hero, banner, head, grid, fileIn)))

  async function render() {
    const docs = await listDocs().catch(() => [])
    head.querySelector('.docs-count').textContent = docs.length ? `${docs.length}` : ''
    const ovr = typeof gamesource.listOverrides === 'function' ? gamesource.listOverrides() : []
    banner.hidden = !ovr.length
    banner.replaceChildren(icon('info'), h('span', `${ovr.map((o) => o.path.split('/').pop()).join(', ')} ${ovr.length > 1 ? 'are' : 'is'} replaced by a test play in this browser (the port and "Open a shipped level" see your version).`),
      h('button.btn.sm', { on: { click: async () => { const n = await restoreOriginals(); toast(`${n} original level${n === 1 ? '' : 's'} restored`); render() } } }, 'Restore originals'))
    if (!docs.length) {
      grid.replaceChildren(h('div.docs-empty', brandMark(56), h('b', 'No levels yet'), h('span', 'Start with a new level - the starter template gives you a floor, an entrance, an exit and four skills - or open one of the 124 shipped levels and change it.')))
      return
    }
    grid.replaceChildren(...docs.map((d) => docCard(d)))
  }

  function docCard(d) {
    const thumb = h('div.doc-thumb')
    if (d.thumb) { const img = h('img', { alt: '', src: URL.createObjectURL(d.thumb) }); img.onload = () => URL.revokeObjectURL(img.src); thumb.append(img) } else thumb.append(icon('map'))
    const more = h('button.btn.ghost.sm.icon.doc-more', { title: 'More', 'aria-label': `More actions for ${d.name}` }, icon('more'))
    more.onclick = (e) => {
      e.stopPropagation()
      popover(more, [
        h('button.menu-item', { on: { click: () => open(d.id) } }, icon('edit'), 'Open'),
        h('button.menu-item', { on: { click: () => rename(d) } }, icon('pencil'), 'Rename…'),
        h('button.menu-item', { on: { click: () => duplicate(d) } }, icon('duplicate'), 'Duplicate'),
        h('button.menu-item', { on: { click: () => downloadBlob(d.bytes, slotFile(d.slot)) } }, icon('download'), `Download ${slotFile(d.slot)}`),
        h('div.menu-sep'),
        h('button.menu-item.danger', { on: { click: () => remove(d) } }, icon('trash'), 'Delete…'),
      ])
    }
    return h('div.doc-card', { role: 'button', tabindex: 0, title: `Open "${d.name}"`, on: { click: () => open(d.id), keydown: (e) => { if (e.key === 'Enter') open(d.id); if (e.key === 'Delete') remove(d) } } },
      thumb,
      h('div.doc-meta',
        h('div.doc-name', h('b', d.name), more),
        h('div.doc-sub', h('span.dot', { style: { color: TRIBE_COLORS[d.style] } }), TRIBES[d.style], h('span', '·'), slotLabel(d.slot), h('span.doc-time', ago(d.modified)))))
  }

  async function rename(d) {
    const n = prompt('Level name (up to 24 characters)', d.name)
    if (!n?.trim()) return
    const level = parseLevel(d.bytes)
    level.name = n.trim().slice(0, 24)
    await putDoc(makeRecord(level, { base: d }))
    render()
  }
  async function duplicate(d) {
    const level = parseLevel(d.bytes)
    level.name = `${level.name.trim()} copy`.slice(0, 24)
    const rec = { ...makeRecord(level, { slot: d.slot, origin: d.origin }), id: newId(), thumb: d.thumb }
    await putDoc(rec)
    toast(`Duplicated "${d.name}"`)
    render()
  }
  async function remove(d) {
    if (!(await confirmDialog('Delete this level?', `"${d.name}" will be removed from this browser. This cannot be undone - download it first if you want to keep a copy.`, { ok: 'Delete', danger: true }))) return
    await deleteDoc(d.id)
    toast(`Deleted "${d.name}"`, {
      action: { label: 'Undo', run: async () => { await putDoc(d); render() } },
    })
    render()
  }

  appbar.replaceChildren(h('a.brand', { href: '#' }, brandMark(22), h('span.brand-text', 'Lemmings 2 ', h('small', 'Level editor'))), h('div.spacer'), ...appbar._extra)
  render()
  return { render }
}

async function openShipped(open) {
  await openLevelPicker({
    title: 'Open a shipped level',
    onPick: async (entry) => {
      try {
        const bytes = await (gamesource.readOriginalGameFile ?? gamesource.readGameFile)(entry.path)
        const level = parseLevel(bytes)
        await createDoc(level, { slot: entry.level, origin: { kind: 'shipped', slot: entry.level, file: entry.path } }, open)
      } catch (err) { toast(`Could not open ${entry.path}: ${err.message}`, { error: true }) }
    },
  })
}

/** the New level dialog: tribe, size, template, name */
export function newLevelDialog(open) {
  let tribe = Number(localStorage.getItem('l2-editor-new-tribe') ?? 0)
  let size = Number(localStorage.getItem('l2-editor-new-size') ?? 0)
  let template = localStorage.getItem('l2-editor-new-template') ?? 'starter'
  const name = h('input.input', { type: 'text', value: 'New level', maxlength: 24, spellcheck: false, 'aria-label': 'Name' })
  const tribes = h('div.tribe-grid')
  const sizes = h('div.size-opts.big')
  const temps = h('div.template-opts')
  const render = () => {
    tribes.replaceChildren(...TRIBES.map((t, i) => h('button.tribe-opt', { type: 'button', 'aria-pressed': String(i === tribe), style: { '--c': TRIBE_COLORS[i] }, on: { click: () => { tribe = i; render() } } }, h('span.dot', { style: { color: TRIBE_COLORS[i] } }), t)))
    sizes.replaceChildren(...MAP_SIZES.map((s, code) => h('button.size-opt', { type: 'button', 'aria-pressed': String(code === size), on: { click: () => { size = code; render() } } }, sizeGlyph(s, 48), h('b', `${s.cols - 2}×${s.rows - 2}`), h('span', `${s.width}×${s.height} px`))))
    temps.replaceChildren(...[
      ['starter', 'Starter', 'A floor, an entrance, an exit and four skills: playable at once.'],
      ['empty', 'Empty', 'A blank map. Add terrain, an entrance and an exit.'],
      ['shipped', 'Copy a shipped level', 'Start from one of the 124 levels of the game.'],
    ].map(([id, t, d]) => h('button.template-opt', { type: 'button', 'aria-pressed': String(id === template), on: { click: () => { template = id; render() } } }, h('b', t), h('span', d))))
  }
  const create = h('button.btn.primary.lg', { type: 'button' }, icon('plus'), 'Create level')
  const body = h('div.newlevel',
    h('section', h('div.menu-label', 'Template'), temps),
    h('section.nl-name', h('div.menu-label', 'Name'), name),
    h('section.nl-tribe', h('div.menu-label', 'Tribe (graphics)'), tribes),
    h('section.nl-size', h('div.menu-label', 'Map size (visible cells)'), sizes),
    h('div.export-foot', h('div.spacer'), h('button.btn.lg', { type: 'button', on: { click: () => m.close() } }, 'Cancel'), create))
  const m = modal('New level', body, { onClose: () => { if (location.hash === '#new') history.replaceState(null, '', '#') } })
  m.el.classList.add('newlevel-modal')
  render()
  name.select()
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') create.click() })
  create.onclick = async () => {
    localStorage.setItem('l2-editor-new-tribe', tribe)
    localStorage.setItem('l2-editor-new-size', size)
    localStorage.setItem('l2-editor-new-template', template)
    if (template === 'shipped') { m.close(); openShipped(open); return }
    create.disabled = true
    try {
      const style = await loadStyle(tribe)
      const level = newLevel(style, { style: tribe, sizeCode: size, name: (name.value.trim() || 'New level').slice(0, 24), template })
      m.close()
      await createDoc(level, { slot: level.style * 10, origin: { kind: 'new' } }, open)
    } catch (err) {
      create.disabled = false
      toast(`Could not create the level: ${err.message}`, { error: true })
    }
  }
}

export { getDoc, serializeLevel }
