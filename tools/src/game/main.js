/**
 * Entry point of tools/game/index.html. Two modes (the `mode` URL parameter):
 *  - play (default): a real level, playable - play.js (the original in-level loop, l2/mainloop.js,
 *    with the full JS VGA);
 *  - static: the Phase 0 viewer below (docs/lemmings_2_html_port_plan.md §14): one real level's
 *    terrain + objects rendered pixel-faithfully to a canvas, static, no lemmings; drag to pan.
 *    Deliberately separate from tools/src/ui/app.js (the inspector) - see the plan's §4.
 */

import { parseLevel } from '../lib/level.js'
import { parseStyle } from '../lib/style.js'
import { LEVEL_FILES, STYLE_FILES_BY_INDEX, STYLE_NAMES, fetchBytes, loadManifest } from '../ui/manifest.js'
import { mountGameFilesControl, gameSourceInfo } from '../ui/gamesource.js'
import { buildTerrain } from './world/terrain.js'
import { drawLevelObjects } from './world/objects.js'

const mode = new URLSearchParams(location.search).get('mode') === 'static' ? 'static' : 'play'
document.getElementById('mode-select').value = mode
document.getElementById('mode-select').onchange = (e) => { location.search = e.target.value === 'static' ? '?mode=static' : '' }
document.getElementById('play-ui').hidden = mode !== 'play'
document.getElementById('static-ui').hidden = mode !== 'static'
// game files: loaded by the user (kept in this browser), else the repository's game/ folder
await loadManifest()
for (const header of document.querySelectorAll('#play-ui header, #static-ui header')) mountGameFilesControl(header)
if (gameSourceInfo().kind === 'none') {
  const msg = 'No game files. Load the original Lemmings 2: The Tribes (DOS) with "Load game..." (a ZIP or its files) or "Folder..." (the installed game directory), or drop the ZIP or folder onto this page. The files stay in this browser only.'
  for (const id of ['play-status', 'status']) { const el = document.getElementById(id); if (el) el.textContent = msg }
} else if (mode === 'play') import('./play.js').then((p) => p.startPlay())
else startStatic()

function startStatic() {
  const canvas = document.getElementById('canvas')
  const ctx = canvas.getContext('2d')
  const statusEl = document.getElementById('status')
  const infoEl = document.getElementById('info')
  const levelSelect = document.getElementById('level-select')
  const zoomSelect = document.getElementById('zoom-select')

  levelSelect.innerHTML = LEVEL_FILES.map((f, i) => `<option value="${i}">${f.path.replace('LEVELS/', '')}</option>`).join('')

  let camX = 0
  let camY = 0
  let terrain = null
  let scale = Number(zoomSelect.value)

  async function loadAndRender() {
    const file = LEVEL_FILES[Number(levelSelect.value)]
    statusEl.textContent = `loading ${file.path}...`
    infoEl.textContent = ''
    try {
      const level = parseLevel(await fetchBytes(file.url))
      const styleFile = STYLE_FILES_BY_INDEX[level.style]
      const style = parseStyle(await fetchBytes(styleFile.url))

      terrain = buildTerrain(level, style)
      const objectStats = drawLevelObjects(terrain.framebuffer, level, style)

      camX = 0
      camY = 0
      scale = Number(zoomSelect.value)
      render()

      const placedCount = level.objects.filter((o) => o.objectId !== 0xffff).length
      statusEl.textContent = `${file.path} - drag canvas to pan`
      infoEl.textContent =
        fieldsText([
          ['level', level.name || '(unnamed)'],
          ['style', STYLE_NAMES[level.style]],
          ['terrain size', `${terrain.width} x ${terrain.height} px (${terrain.tileCols}x${terrain.tileRows} tiles)`],
          ['objects placed', placedCount],
          ['object subentries drawn', objectStats.drawn],
          ['object subentries skipped', objectStats.skipped],
        ]) + (objectStats.errors.length ? `\n\nerrors:\n${objectStats.errors.slice(0, 20).join('\n')}` : '')
    } catch (err) {
      statusEl.textContent = 'error'
      infoEl.innerHTML = `<div class="error">${String(err.stack || err)}</div>`
      console.error(err)
    }
  }

  function fieldsText(pairs) {
    return pairs.map(([k, v]) => `${k}: ${v}`).join('\n')
  }

  function clampCamera() {
    const viewW = viewportWidth()
    const viewH = viewportHeight()
    camX = Math.max(0, Math.min(camX, Math.max(0, terrain.width - viewW)))
    camY = Math.max(0, Math.min(camY, Math.max(0, terrain.height - viewH)))
  }

  function viewportWidth() {
    return Math.min(terrain.width, 800)
  }

  function viewportHeight() {
    return Math.min(terrain.height, 500)
  }

  function render() {
    if (!terrain) return
    clampCamera()
    const viewW = viewportWidth()
    const viewH = viewportHeight()
    canvas.width = viewW
    canvas.height = viewH
    canvas.style.width = `${viewW * scale}px`
    canvas.style.height = `${viewH * scale}px`
    terrain.framebuffer.blit(ctx, camX, camY, viewW, viewH, scale)
  }

  let dragging = false
  let dragStartX = 0
  let dragStartY = 0
  let camStartX = 0
  let camStartY = 0

  canvas.addEventListener('mousedown', (e) => {
    dragging = true
    canvas.classList.add('dragging')
    dragStartX = e.clientX
    dragStartY = e.clientY
    camStartX = camX
    camStartY = camY
  })
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return
    camX = camStartX - (e.clientX - dragStartX) / scale
    camY = camStartY - (e.clientY - dragStartY) / scale
    render()
  })
  window.addEventListener('mouseup', () => {
    dragging = false
    canvas.classList.remove('dragging')
  })

  levelSelect.onchange = loadAndRender
  zoomSelect.onchange = () => {
    scale = Number(zoomSelect.value)
    render()
  }

  loadAndRender()
}
