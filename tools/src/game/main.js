/**
 * Entry point of tools/game/index.html. Three modes (URL parameters):
 *  - the game (default): the whole game from the title screen (frontend/browser.js);
 *  - ?level=N: one level, playable (play.js), with a visual level picker;
 *  - ?mode=static: the Phase 0 viewer (docs/lemmings_2_html_port_plan.md §14): one level's
 *    terrain + objects rendered pixel-faithfully, static, no lemmings; drag to pan, wheel / pinch
 *    to zoom. Deliberately separate from tools/src/ui/app.js (the inspector) - see the plan's §4.
 * The player chrome (scaling, input, dock, pause) is shell.js.
 */
import { loadManifest } from '../ui/manifest.js'
import { mountGameFilesControl, mountEmptyState, gameSourceInfo } from '../ui/gamesource.js'
import { h, icon, brandMark, Viewport, toast } from '../ui/kit.js'
import { createPlayer } from './shell.js'
import { attachTouch } from './input/touch.js'
import { attachGamepad } from './input/gamepad.js'
import { attachKeymap } from './input/keymap.js'
import { listLevels, openLevelPicker } from './picker.js'
import { buildTerrain } from './world/terrain.js'
import { drawLevelObjects } from './world/objects.js'
import { parseStyle } from '../lib/style.js'
import { readGameFile } from '../ui/gamesource.js'

const params = new URLSearchParams(location.search)
const mode = params.get('mode') === 'static' ? 'static' : params.has('level') ? 'level' : 'game'
const main = document.getElementById('main')

// ---- app bar
document.getElementById('brand-mark').replaceWith(brandMark(22))
const modes = document.getElementById('modes')
const modeLink = (id, label, ic, href) => h('a', { href, 'aria-current': mode === id ? 'page' : null, title: label }, icon(ic), label)
const levelHref = `?level=${params.get('level') ?? localStorage.getItem('l2-port-last-level') ?? 0}`
modes.append(
  modeLink('game', 'Game', 'gamepad', '?'),
  modeLink('level', 'Single level', 'map', levelHref),
  modeLink('static', 'Level viewer', 'image', '?mode=static'))
const right = document.getElementById('appbar-right')
right.append(h('a.btn.ghost', { href: '/tools/editor/index.html', title: 'Open the level editor' }, icon('pencil'), 'Editor'), h('a.btn.ghost', { href: '/tools/index.html', title: 'Open the asset inspector' }, icon('search'), 'Inspector'))

await loadManifest()
if (mode !== 'game' && gameSourceInfo().kind !== 'none') {
  const pickBtn = h('button.btn', { title: 'Choose a level' }, icon('list'), 'Levels')
  pickBtn.onclick = () => (mode === 'level' ? window.l2pick?.() : window.l2viewPick?.())
  right.prepend(pickBtn)
}
mountGameFilesControl(right)

if (gameSourceInfo().kind === 'none') {
  modes.hidden = true
  mountEmptyState(main, { what: 'The port runs the original game code, transcribed to JavaScript, on the original game data. Load your copy to play.' })
} else if (mode === 'static') {
  startStatic()
} else {
  const player = createPlayer(main, { mode: mode === 'level' ? 'level' : 'game' })
  // other input devices and key remapping (each returns a detach function)
  attachKeymap(player)
  attachTouch(player)
  attachGamepad(player)
  window.l2player = player // scripted browser tests
  // live debug overlays (terrain, lemming states, triggers) over the running level
  import('./debug.js').then(({ attachDebugOverlay }) => attachDebugOverlay(player, mode === 'level'
    ? () => window.l2play?.session?.m ?? null
    : () => (window.l2game?.fe.level ? window.l2game.fe.m : null)))
  if (mode === 'level') {
    const n = Number(params.get('level'))
    localStorage.setItem('l2-port-last-level', String(n))
    const { startPlay } = await import('./play.js')
    startPlay({ player, level: n }).catch(fail(player))
  } else {
    const [{ startFrontend }, { SCANCODES }] = await Promise.all([import('./frontend/browser.js'), import('./play.js')])
    startFrontend({ scancodes: SCANCODES, player }).catch(fail(player))
  }
}

function fail(player) {
  return (err) => {
    console.error(err)
    player.overlay(h('div.ov-card', h('h2', 'Something went wrong'), h('p', String(err.message ?? err))))
  }
}

// ---- static viewer
async function startStatic() {
  const area = h('div.viewer')
  const status = h('span.muted')
  const name = h('b', '')
  const zoomLbl = h('span.zoom-label', { style: { minWidth: '48px', textAlign: 'center', color: 'var(--text-2)', fontSize: '12px' } }, '')
  const dock = h('div.dock',
    h('div.now', name, status),
    h('div.spacer'),
    h('button.btn.ghost.icon', { title: 'Zoom out (−)', on: { click: () => vp.zoomBy(-1) } }, icon('zoomOut')),
    zoomLbl,
    h('button.btn.ghost.icon', { title: 'Zoom in (+)', on: { click: () => vp.zoomBy(1) } }, icon('zoomIn')),
    h('button.btn.ghost.icon', { title: 'Fit (0)', on: { click: () => vp.fit() } }, icon('fit')),
    h('div.vsep'),
    h('button.btn', { on: { click: () => pick() } }, icon('list'), 'Change level'))
  main.replaceChildren(h('div', { style: { display: 'grid', gridTemplateRows: '1fr auto', minHeight: 0 } }, area, dock))
  const vp = new Viewport(area, { onHover: (hit) => { status.textContent = hit?.status ?? info }, onZoom: (z) => { zoomLbl.textContent = `${Math.round(z * 100)}%` } })
  vp.checker = false
  let info = ''
  const levels = await listLevels()
  const styles = new Map()
  async function show(entry) {
    history.replaceState(null, '', `?mode=static&level=${entry.level}`)
    name.textContent = entry.name
    status.textContent = 'loading…'
    try {
      if (!styles.has(entry.style)) styles.set(entry.style, parseStyle(await readGameFile(`STYLES/${['CLASSIC', 'BEACH', 'CAVEMAN', 'CIRCUS', 'EGYPTIAN', 'HIGHLAND', 'MEDIEVAL', 'OUTDOOR', 'POLAR', 'SHADOW', 'SPACE', 'SPORTS'][entry.style]}.DAT`)))
      const style = styles.get(entry.style)
      const t = buildTerrain(entry.parsed, style)
      const stats = drawLevelObjects(t.framebuffer, entry.parsed, style)
      const c = h('canvas', { width: t.width, height: t.height })
      const img = t.framebuffer.toImageData(0, 0, t.width, t.height)
      c.getContext('2d').putImageData(new ImageData(img.data, t.width, t.height), 0, 0)
      info = `${entry.tribe} · ${t.width}×${t.height} px · ${stats.drawn} object parts${stats.errors.length ? ` · ${stats.errors.length} errors` : ''} · drag to pan, Ctrl/⌘ + wheel to zoom`
      status.textContent = info
      vp.setScene({ canvas: c, opaque: true, background: '#000', dragPans: true, fit: 'all', maxFit: 4, hit: (x, y) => ({ rect: [x & ~15, y & ~7, 16, 8], status: `pixel ${x}, ${y} · cell ${x >> 4}, ${y >> 3} · ${t.mask[y * t.width + x] ? 'solid' : 'air'}` }) })
      if (stats.errors.length) console.warn(stats.errors)
    } catch (err) {
      console.error(err)
      toast(`Could not render ${entry.name}: ${err.message}`, { error: true })
    }
  }
  function pick() { openLevelPicker({ current: current?.level, onPick: (e) => { current = e; show(e) } }) }
  window.l2viewPick = pick
  let current = levels.find((l) => l.level === Number(params.get('level'))) ?? [...levels].sort((a, b) => a.level - b.level)[0]
  document.addEventListener('keydown', (e) => {
    if (e.target.closest?.('input, select, textarea, .modal-backdrop')) return
    if (e.key === '+' || e.key === '=') vp.zoomBy(1)
    else if (e.key === '-') vp.zoomBy(-1)
    else if (e.key === '0') vp.fit()
  })
  show(current)
}
