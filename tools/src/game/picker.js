/**
 * The level list of the port's page and its visual picker: every LEVELS/*.DAT with its name,
 * tribe and time, grouped by tribe, filterable, with a rendered thumbnail of each level
 * (world/terrain.js + world/objects.js, drawn when the card scrolls into view).
 */
import { parseLevel } from '../lib/level.js'
import { parseStyle } from '../lib/style.js'
import { gamePaths, gameKey, readGameFile, overridesVersion, overrideStamp } from '../ui/gamesource.js'
import { h, icon, modal } from '../ui/kit.js'
import { TRIBES, TRIBE_COLORS, skillName } from '../ui/names.js'
import { buildTerrain } from './world/terrain.js'
import { drawLevelObjects } from './world/objects.js'

const STYLE_FILES = ['CLASSIC', 'BEACH', 'CAVEMAN', 'CIRCUS', 'EGYPTIAN', 'HIGHLAND', 'MEDIEVAL', 'OUTDOOR', 'POLAR', 'SHADOW', 'SPACE', 'SPORTS']

let levelsPromise = null
let levelsVersion = -1
/**
 * [{level, path, name, style, tribe, time, skills, parsed, stamp}] sorted by tribe, then number.
 * Memoised until the game files' overrides change (gamesource.js: an edited level is listed with
 * its new contents; `stamp` = when it was overridden, 0 for an original).
 */
export function listLevels() {
  if (levelsVersion !== overridesVersion()) { levelsPromise = null; levelsVersion = overridesVersion() }
  levelsPromise ??= (async () => {
    const paths = gamePaths().filter((p) => /^levels\/level\d+\.dat$/.test(gameKey(p)))
    const out = await Promise.all(paths.map(async (path) => {
      const level = Number(path.match(/(\d+)\.dat$/i)[1])
      try {
        const l = parseLevel(await readGameFile(path))
        return { level, path, name: l.name.trim() || `Level ${level}`, style: l.style, tribe: TRIBES[l.style] ?? '?', time: `${l.timeMinutes}:${String(l.timeSeconds).padStart(2, '0')}`, skills: l.skills.filter((s) => s.amount > 0), parsed: l, stamp: overrideStamp(path) }
      } catch {
        return { level, path, name: `Level ${level}`, style: 99, tribe: '?', time: '', skills: [], stamp: overrideStamp(path) }
      }
    }))
    return out.sort((a, b) => a.style - b.style || a.level - b.level)
  })()
  return levelsPromise
}

const styleCache = new Map()
function loadStyle(i) {
  const path = `STYLES/${STYLE_FILES[i]}.DAT`
  const key = `${i}:${overrideStamp(path)}`
  if (!styleCache.has(key)) styleCache.set(key, readGameFile(path).then((b) => parseStyle(b)))
  return styleCache.get(key)
}

const thumbCache = new Map()
/** forgets the memoised level list, styles and thumbnails (they also follow overrides by themselves) */
export function resetLevelCache() {
  levelsPromise = null
  styleCache.clear()
  thumbCache.clear()
}

/** a canvas with the whole level drawn, downscaled to `width` (cached per level contents) */
export function levelThumbnail(entry, width = 360) {
  const key = `${entry.level}:${width}:${entry.stamp ?? 0}:${overrideStamp(`STYLES/${STYLE_FILES[entry.style] ?? ''}.DAT`)}`
  if (!thumbCache.has(key)) {
    thumbCache.set(key, (async () => {
      const style = await loadStyle(entry.style)
      const t = buildTerrain(entry.parsed, style)
      drawLevelObjects(t.framebuffer, entry.parsed, style)
      const full = new OffscreenCanvas(t.width, t.height)
      const img = t.framebuffer.toImageData(0, 0, t.width, t.height)
      full.getContext('2d').putImageData(new ImageData(img.data, t.width, t.height), 0, 0)
      const hgt = Math.max(1, Math.round((t.height / t.width) * width))
      const c = document.createElement('canvas')
      c.width = width
      c.height = hgt
      const g = c.getContext('2d')
      g.imageSmoothingQuality = 'high'
      g.drawImage(full, 0, 0, width, hgt)
      return c
    })())
  }
  return thumbCache.get(key)
}

/** draws a thumbnail into `box` once it is (nearly) visible */
const io = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue
    io.unobserve(e.target)
    const entry = e.target._entry
    levelThumbnail(entry).then((c) => {
      const copy = document.createElement('canvas')
      copy.width = c.width
      copy.height = c.height
      copy.getContext('2d').drawImage(c, 0, 0)
      e.target.replaceChildren(copy)
    }).catch(() => { e.target.textContent = '' })
  }
}, { rootMargin: '200px' }) : null

/**
 * Opens the picker. `onPick(entry)`; `current` = the level number to highlight.
 */
export async function openLevelPicker({ current, onPick, title = 'Choose a level' } = {}) {
  const levels = await listLevels()
  const search = h('input.input', { type: 'search', placeholder: 'Search by name or number', spellcheck: false })
  let tribe = null
  const filterBtns = h('div.tribe-filter')
  const body = h('div')
  const tools = h('div.picker-tools', h('div.search', icon('search'), search), filterBtns)
  const content = h('div', tools, body)
  const m = modal(title, content, { headExtra: h('span.chip', `${levels.length} levels`) })
  m.el.style.width = 'min(1180px, 100%)'
  const tribesPresent = [...new Set(levels.map((l) => l.style))].filter((s) => s < 12)
  const allBtn = h('button', { 'aria-pressed': 'true' }, 'All')
  allBtn.onclick = () => { tribe = null; render() }
  filterBtns.append(allBtn, ...tribesPresent.map((s) => {
    const b = h('button', { 'aria-pressed': 'false', 'data-s': s }, h('span.dot', { style: { color: TRIBE_COLORS[s] } }), TRIBES[s])
    b.onclick = () => { tribe = tribe === s ? null : s; render() }
    return b
  }))
  const card = (l) => {
    const thumb = h('div.thumb')
    thumb._entry = l
    io?.observe(thumb)
    const b = h('button.lv', { class: l.level === current ? 'current' : '', title: `${l.name}\n${l.tribe} · ${l.time}\nSkills: ${l.skills.map((s) => `${skillName(s.skillId)} ${s.amount}`).join(', ')}` },
      thumb, h('div.meta', h('b', l.name), h('span', `${String(l.level).padStart(3, '0')} · ${l.time}`)))
    b.onclick = () => { m.close(); onPick(l) }
    return b
  }
  function render() {
    for (const b of filterBtns.children) b.setAttribute('aria-pressed', String(b === allBtn ? tribe === null : Number(b.dataset.s) === tribe))
    const q = search.value.trim().toLowerCase()
    const vis = levels.filter((l) => (tribe === null || l.style === tribe) && (!q || `${l.name} ${l.level} ${String(l.level).padStart(3, '0')} ${l.tribe}`.toLowerCase().includes(q)))
    const groups = new Map()
    for (const l of vis) { if (!groups.has(l.style)) groups.set(l.style, []); groups.get(l.style).push(l) }
    body.replaceChildren(...[...groups].map(([s, ls]) => h('section.tribe-sec',
      h('h4', h('span.dot', { style: { color: TRIBE_COLORS[s] ?? '#888' } }), TRIBES[s] ?? 'Other', h('span.muted', { style: { fontWeight: 500 } }, `· ${ls.length}`)),
      h('div.level-grid', ls.map(card)))))
    if (!vis.length) body.append(h('div.muted', { style: { padding: '40px', textAlign: 'center' } }, 'No level matches'))
  }
  search.addEventListener('input', render)
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') body.querySelector('.lv')?.click() })
  render()
  // keyboard: arrows move between cards
  body.addEventListener('keydown', (e) => {
    const cards = [...body.querySelectorAll('.lv')]
    const i = cards.indexOf(document.activeElement)
    if (i < 0) return
    const cols = Math.max(1, Math.round(body.querySelector('.level-grid').clientWidth / (cards[0].offsetWidth + 10)))
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key]
    if (d) { e.preventDefault(); cards[Math.max(0, Math.min(cards.length - 1, i + d))]?.focus() }
  })
  requestAnimationFrame(() => {
    const cur = body.querySelector('.lv.current')
    if (cur) { cur.scrollIntoView({ block: 'center' }); cur.focus({ preventScroll: true }) } else search.focus()
  })
}
