import { gscmDecompress } from '../lib/gscm.js'
import { parseForm } from '../lib/iff.js'
import { parseStyle } from '../lib/style.js'
import { parseLevel } from '../lib/level.js'
import { parseVlemms } from '../lib/vlemms.js'
import { parsePointer, parsePanel, parseIcons } from '../lib/raw.js'
import { readIffPalette, EXTERNAL_PALETTES } from '../lib/palette.js'
import { planarToLinear } from '../lib/planar.js'
import { parseGal } from '../lib/gal.js'
import { renderDriverTune, renderDriverSfx, renderSbSample, TUNE_NAMES, TUNE_COUNT, SFX_COUNT as ADLIB_SFX_COUNT } from '../game/platform/audioOffline.js'
import { readSampleBank } from '../game/platform/audioEngine.js'
import { renderSong as renderBeepSong, renderSfx as renderBeepSfx } from '../lib/beepPlayer.js'
import { constants as beepConstants, INTRO as BEEP_INTRO } from '../lib/beepDriver.js'
import { renderSong as renderTandySong } from '../lib/tandyPlayer.js'
import { constants as tandyConstants, INTRO as TANDY_INTRO } from '../lib/tandyDriver.js'
import { simulateSong as simulateRolandSong, constants as rolandConstants, INTRO as ROLAND_INTRO } from '../lib/rolandDriver.js'
import { buildStandardMidiFile } from '../lib/midiFile.js'
import { parseVocBank, pcm8ToFloat32 } from '../lib/voc.js'
import { decodeAnm, ASSUMED_WIDTH as ANM_ASSUMED_WIDTH } from '../lib/anm.js'
import { drawIndexed, drawOpaqueIndexed, hexDump } from './canvas.js'
import {
  STYLE_FILES,
  STYLE_NAMES,
  STYLE_FILES_BY_INDEX,
  LEVEL_FILES,
  ALL_IFFS,
  ALL_SCREENS,
  ALL_SCRIPTS,
  VLEMMS_URL,
  POINTER_URL,
  PANEL_URL,
  ICONS_URL,
  PRACTICE_IFF_URL,
  ADLIB_BIN_URL,
  SBLAST_VOC_URL,
  BEEP_BIN_URL,
  TANDY_BIN_URL,
  ROLAND_BIN_URL,
  INTROAD_BIN_URL,
  INTROBP_BIN_URL,
  INTROTY_BIN_URL,
  INTRORL_BIN_URL,
  fetchBytes,
  loadManifest,
} from './manifest.js'
import { mountGameFilesControl, gameSourceInfo } from './gamesource.js'

const sidebar = document.getElementById('sidebar')
const canvas = document.getElementById('canvas')
const ctx = canvas.getContext('2d')
const statusEl = document.getElementById('status')
const infoBody = document.getElementById('info-body')
const canvasArea = document.getElementById('canvas-area')
const scriptListing = document.getElementById('script-listing')

const cache = new Map()
async function cached(key, loader) {
  if (!cache.has(key)) cache.set(key, await loader())
  return cache.get(key)
}

function setStatus(text) {
  statusEl.textContent = text ?? ''
}

function setInfo(html) {
  infoBody.innerHTML = html
}

function fieldsHtml(pairs) {
  return pairs.map(([k, v]) => `<div class="field"><span class="k">${escapeHtml(k)}</span><span>${escapeHtml(String(v))}</span></div>`).join('')
}

function escapeHtml(s) {
  return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])
}

function resizeCanvas(w, h) {
  canvas.width = w
  canvas.height = h
}

/** A simple grid layout helper: places items left-to-right, wrapping at a fixed pixel width, tracks each cell's rect for hit-testing. */
class GridLayout {
  constructor(cellW, cellH, cols, pad = 2) {
    this.cellW = cellW
    this.cellH = cellH
    this.cols = cols
    this.pad = pad
    this.rects = []
  }
  place(i) {
    const col = i % this.cols
    const row = Math.floor(i / this.cols)
    const x = col * (this.cellW + this.pad)
    const y = row * (this.cellH + this.pad)
    this.rects[i] = { x, y }
    return { x, y }
  }
  totalSize(count) {
    const rows = Math.ceil(count / this.cols)
    return { width: this.cols * (this.cellW + this.pad), height: rows * (this.cellH + this.pad) }
  }
  hitTest(px, py) {
    for (let i = 0; i < this.rects.length; i++) {
      const r = this.rects[i]
      if (r && px >= r.x && px < r.x + this.cellW && py >= r.y && py < r.y + this.cellH) return i
    }
    return -1
  }
}

let currentHitTest = null // (px, py) => index, plus a describe(index) callback
function bindCanvasEvents(hitTest, describe) {
  currentHitTest = { hitTest, describe }
}

canvas.addEventListener('mousemove', (e) => {
  if (!currentHitTest) return
  const rect = canvas.getBoundingClientRect()
  const px = e.clientX - rect.left
  const py = e.clientY - rect.top
  const idx = currentHitTest.hitTest(px, py)
  setStatus(idx >= 0 ? currentHitTest.describe(idx, false) : '')
})
canvas.addEventListener('click', (e) => {
  if (!currentHitTest) return
  const rect = canvas.getBoundingClientRect()
  const px = e.clientX - rect.left
  const py = e.clientY - rect.top
  const idx = currentHitTest.hitTest(px, py)
  if (idx >= 0) setInfo(currentHitTest.describe(idx, true))
})

// ---------------------------------------------------------------------------
// Styles tab
// ---------------------------------------------------------------------------

async function loadStyle(fileEntry) {
  return cached(`style:${fileEntry.path}`, async () => parseStyle(await fetchBytes(fileEntry.url)))
}

async function initStylesTab() {
  sidebar.innerHTML = `
    <label>Style</label>
    <select id="style-select"></select>
    <label>View</label>
    <select id="style-view">
      <option value="tiles">Tiles</option>
      <option value="special">Special sprites</option>
      <option value="objects">Objects</option>
      <option value="preview">Preview strip</option>
    </select>
    <label>Zoom</label>
    <input type="range" id="style-zoom" min="1" max="6" value="3" />
    <label>Palette</label>
    <div class="swatch-row" id="palette-swatches"></div>
  `
  const select = document.getElementById('style-select')
  select.innerHTML = STYLE_FILES.map((f, i) => `<option value="${i}">${f.path}</option>`).join('')
  const viewSelect = document.getElementById('style-view')
  const zoom = document.getElementById('style-zoom')

  const render = async () => {
    const file = STYLE_FILES[Number(select.value)]
    setStatus(`loading ${file.path}...`)
    const style = await loadStyle(file)
    setStatus('')
    renderPaletteSwatches(style.palette)
    const view = viewSelect.value
    const scale = Number(zoom.value)
    if (view === 'tiles') renderTileGrid(style, scale)
    else if (view === 'special') renderSpecialSpriteGrid(style, scale)
    else if (view === 'objects') renderObjects(style, scale)
    else if (view === 'preview') renderPreviewStrip(style, scale)
  }

  select.onchange = render
  viewSelect.onchange = render
  zoom.oninput = render
  await render()
}

function renderPaletteSwatches(palette) {
  const el = document.getElementById('palette-swatches')
  if (!el) return
  el.innerHTML = palette
    .map((c, i) => `<div class="swatch" title="#${i}: rgb(${c.join(',')})" style="background: rgb(${c.join(',')})"></div>`)
    .join('')
}

function renderTileGrid(style, scale) {
  const grid = new GridLayout(16 * scale, 8 * scale, 20)
  const { width, height } = grid.totalSize(style.tiles.length)
  resizeCanvas(width, height)
  ctx.clearRect(0, 0, width, height)
  style.tiles.forEach((tile, i) => {
    const { x, y } = grid.place(i)
    drawIndexed(ctx, tile.pixels, tile.width, tile.height, style.palette, x, y, scale)
  })
  bindCanvasEvents(
    (px, py) => grid.hitTest(px, py),
    (i, click) => {
      if (!click) return `tile #${i}`
      return `<div class="field"><span class="k">tile</span><span>#${i}</span></div><pre>${hexDump(style.tiles[i].pixels, 16)}</pre>`
    }
  )
}

function renderSpecialSpriteGrid(style, scale) {
  if (style.specialSprites.length === 0) {
    resizeCanvas(1, 1)
    ctx.clearRect(0, 0, 1, 1)
    bindCanvasEvents(() => -1, () => '')
    setInfo('<div class="status">No special sprites in this style.</div>')
    return
  }
  const cellW = Math.max(...style.specialSprites.map((s) => s.width)) * scale
  const cellH = Math.max(...style.specialSprites.map((s) => s.height)) * scale
  const grid = new GridLayout(cellW, cellH, 8)
  const { width, height } = grid.totalSize(style.specialSprites.length)
  resizeCanvas(width, height)
  ctx.clearRect(0, 0, width, height)
  style.specialSprites.forEach((sprite, i) => {
    const { x, y } = grid.place(i)
    drawIndexed(ctx, sprite.pixels, sprite.width, sprite.height, style.palette, x, y, scale)
  })
  bindCanvasEvents(
    (px, py) => grid.hitTest(px, py),
    (i, click) => {
      const s = style.specialSprites[i]
      if (!click) return `special sprite #${i} (${s.width}x${s.height})`
      return `<div class="field"><span class="k">special sprite</span><span>#${i}</span></div><div class="field"><span class="k">size</span><span>${s.width}x${s.height}</span></div><pre>${hexDump(s.pixels, s.width)}</pre>`
    }
  )
}

function renderObjects(style, scale) {
  // One row per object, one column per subentry's first resolved animation frame.
  const rows = style.objects.map((obj) =>
    obj.subentries.map((sub) => {
      try {
        return style.resolveObjectGraphics(sub)
      } catch {
        return null
      }
    })
  )
  const frameOf = (anim) => {
    if (!anim) return null
    if (anim.kind === 'tile') {
      const tiles = anim.frames[0]
      const w = anim.tilesWide * 16
      const h = anim.tilesHigh * 8
      const pixels = new Uint8Array(w * h)
      tiles.forEach((tile, i) => {
        const tx = (i % anim.tilesWide) * 16
        const ty = Math.floor(i / anim.tilesWide) * 8
        for (let y = 0; y < 8; y++)
          for (let x = 0; x < 16; x++) pixels[(ty + y) * w + (tx + x)] = tile.pixels[y * 16 + x]
      })
      return { width: w, height: h, pixels }
    }
    const f = anim.frames[0]
    return { width: f.sprite.width, height: f.sprite.height, pixels: f.sprite.pixels }
  }

  const cellW = 64 * scale
  const cellH = 48 * scale
  const maxCols = Math.max(...rows.map((r) => r.length), 1)
  resizeCanvas(maxCols * cellW, rows.length * cellH)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.font = '10px monospace'

  const cellIndex = []
  rows.forEach((row, r) => {
    row.forEach((anim, c) => {
      const frame = frameOf(anim)
      const x = c * cellW
      const y = r * cellH
      if (frame && frame.width > 0 && frame.height > 0) {
        const s = Math.min(scale, (cellW - 4) / frame.width, (cellH - 14) / frame.height)
        drawIndexed(ctx, frame.pixels, frame.width, frame.height, style.palette, x + 2, y + 2, Math.max(1, s))
      }
      cellIndex.push({ x, y, w: cellW, h: cellH, objIndex: r, subIndex: c })
    })
    ctx.fillStyle = '#8888a0'
    ctx.fillText(`obj #${r} type=${style.objects[r].type}`, 2, r * cellH + cellH - 3)
  })

  bindCanvasEvents(
    (px, py) => cellIndex.findIndex((c) => px >= c.x && px < c.x + c.w && py >= c.y && py < c.y + c.h),
    (i, click) => {
      const { objIndex, subIndex } = cellIndex[i]
      const obj = style.objects[objIndex]
      const sub = obj.subentries[subIndex]
      const anim = rows[objIndex][subIndex]
      if (!click) return `object #${objIndex} (type ${obj.type}) subentry #${subIndex}`
      return (
        `<div class="field"><span class="k">object</span><span>#${objIndex}</span></div>` +
        fieldsHtml([
          ['type', obj.type],
          ['soundEffectId', obj.soundEffectId],
          ['subentries', obj.subentries.length],
        ]) +
        `<h2 style="margin-top:10px">Subentry #${subIndex}</h2>` +
        fieldsHtml(Object.entries(sub)) +
        `<h2 style="margin-top:10px">Resolved graphics</h2>` +
        fieldsHtml([
          ['kind', anim?.kind ?? 'error'],
          ['frames', anim?.frames.length ?? 0],
        ])
      )
    }
  )
}

function renderPreviewStrip(style, scale) {
  const n = style.previewSprites.length
  resizeCanvas(n * 2 * scale, 1 * scale)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  const pixels = new Uint8Array(n * 2)
  style.previewSprites.forEach((pair, i) => {
    pixels[i * 2] = pair[0]
    pixels[i * 2 + 1] = pair[1]
  })
  drawIndexed(ctx, pixels, n * 2, 1, style.palette, 0, 0, scale)
  bindCanvasEvents(
    (px) => Math.floor(px / (2 * scale)),
    (i, click) => (click ? `<div class="field"><span class="k">preview sprite</span><span>#${i}</span></div>` : `preview #${i}`)
  )
}

// ---------------------------------------------------------------------------
// Sprites tab (VLEMMS, IFF files, pointer/icons/panel)
// ---------------------------------------------------------------------------

async function initSpritesTab() {
  sidebar.innerHTML = `
    <label>Source</label>
    <select id="sprite-source">
      <option value="vlemms">VLEMMS.DAT (lemming animations)</option>
      <option value="iff">IFF file</option>
      <option value="pointer">POINTER.DAT (cursors)</option>
      <option value="icons">ICONS.DAT</option>
      <option value="panel">PANEL.DAT</option>
    </select>
    <div id="sprite-sub"></div>
    <label>Zoom</label>
    <input type="range" id="sprite-zoom" min="1" max="8" value="4" />
  `
  const source = document.getElementById('sprite-source')
  const sub = document.getElementById('sprite-sub')
  const zoom = document.getElementById('sprite-zoom')

  const render = async () => {
    const scale = Number(zoom.value)
    setStatus('loading...')
    try {
      if (source.value === 'vlemms') await renderVlemms(sub, scale, render)
      else if (source.value === 'iff') await renderIffSprites(sub, scale, render)
      else if (source.value === 'pointer') await renderRawFrames(await cached('pointer', () => fetchBytes(POINTER_URL).then(parsePointer)), await practicePalette(0x80), scale)
      else if (source.value === 'icons') await renderRawFrames(await cached('icons', () => fetchBytes(ICONS_URL).then(parseIcons)), await practicePalette(0x80), scale)
      else if (source.value === 'panel') {
        const panel = await cached('panel', () => fetchBytes(PANEL_URL).then(parsePanel))
        await renderRawFrames([panel.large, panel.medium, panel.wide, ...panel.small, ...panel.rleFrames], await practicePalette(0x80), scale)
      }
      setStatus('')
    } catch (err) {
      setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
      setStatus('error')
    }
  }
  source.onchange = () => {
    sub.innerHTML = ''
    render()
  }
  zoom.oninput = render
  await render()
}

async function practicePalette(diff) {
  const bytes = gscmDecompress(await fetchBytes(PRACTICE_IFF_URL))
  const form = parseForm(bytes)
  const palette = readIffPalette(form.sections, 1)
  if (!diff) return palette
  // shift so index i in the raw (diff-offset) space maps to palette[i]
  const shifted = new Array(256).fill([0, 0, 0])
  for (let i = diff; i < diff + palette.length; i++) shifted[i] = palette[i - diff]
  return shifted
}

async function renderRawFrames(frames, palette, scale) {
  const cellW = Math.max(...frames.map((f) => f.width)) * scale + 4
  const cellH = Math.max(...frames.map((f) => f.height)) * scale + 4
  const grid = new GridLayout(cellW, cellH, 10)
  const { width, height } = grid.totalSize(frames.length)
  resizeCanvas(width, height)
  ctx.clearRect(0, 0, width, height)
  frames.forEach((f, i) => {
    const { x, y } = grid.place(i)
    drawIndexed(ctx, f.pixels, f.width, f.height, palette, x, y, scale)
  })
  bindCanvasEvents(
    (px, py) => grid.hitTest(px, py),
    (i, click) => {
      const f = frames[i]
      if (!click) return `frame #${i} (${f.width}x${f.height})`
      return `<div class="field"><span class="k">frame</span><span>#${i}</span></div><div class="field"><span class="k">size</span><span>${f.width}x${f.height}</span></div><pre>${hexDump(f.pixels, f.width)}</pre>`
    }
  )
}

async function renderVlemms(sub, scale, rerender) {
  const animations = await cached('vlemms', () => fetchBytes(VLEMMS_URL).then(parseVlemms))
  // The source dropdown may have been switched away while this (possibly slow, first-load) fetch
  // was in flight - bail out rather than clobbering whatever the newer render already set up.
  if (document.getElementById('sprite-source')?.value !== 'vlemms') return
  if (!sub.querySelector('#vlemms-anim')) {
    sub.innerHTML = `
      <label>Animation</label>
      <select id="vlemms-anim">${animations.map((a, i) => `<option value="${i}">${a.tag} (${a.frames.length} frames)</option>`).join('')}</select>
      <label>Palette from style</label>
      <select id="vlemms-style">${STYLE_FILES.map((f, i) => `<option value="${i}">${STYLE_NAMES[i]}</option>`).join('')}</select>
    `
    sub.querySelector('#vlemms-anim').onchange = rerender
    sub.querySelector('#vlemms-style').onchange = rerender
  }
  const animIndex = Number(sub.querySelector('#vlemms-anim').value)
  const styleIndex = Number(sub.querySelector('#vlemms-style').value)
  const style = await loadStyle(STYLE_FILES[styleIndex])
  await renderRawFrames(animations[animIndex].frames, style.palette, scale)
}

async function renderIffSprites(sub, scale, rerender) {
  if (!sub.querySelector('#iff-file')) {
    sub.innerHTML = `<label>File</label><select id="iff-file">${ALL_IFFS.map((f, i) => `<option value="${i}">${f.path}</option>`).join('')}</select>`
    sub.querySelector('#iff-file').onchange = rerender
  }
  const fileIndex = Number(sub.querySelector('#iff-file').value)
  const file = ALL_IFFS[fileIndex]
  const { sprites, palette } = await cached(`iff:${file.path}`, async () => {
    const bytes = gscmDecompress(await fetchBytes(file.url))
    const form = parseForm(bytes)
    const { parseL2SSEntries, resolveLayerOffsets, decodeSprite } = await import('../lib/l2ss.js')
    const section = form.sections.get('L2SS')
    const { entries } = parseL2SSEntries(section)
    const sprites = entries.map((entry, i) => {
      const offsets = resolveLayerOffsets(entry, i, 'self')
      return { width: entry.width, height: entry.height, pixels: decodeSprite(section, offsets, entry.width, entry.height) }
    })
    const palette = readIffPalette(form.sections, 1)
    return { sprites, palette }
  })
  // Same race guard as renderVlemms - this fetch can also be slow on first load.
  if (document.getElementById('sprite-source')?.value !== 'iff') return
  await renderRawFrames(sprites, palette, scale)
}

// ---------------------------------------------------------------------------
// Levels tab
// ---------------------------------------------------------------------------

async function initLevelsTab() {
  sidebar.innerHTML = `
    <label>Level</label>
    <select id="level-select">${LEVEL_FILES.map((f, i) => `<option value="${i}">${f.path.replace('LEVELS/', '')}</option>`).join('')}</select>
    <label>Zoom</label>
    <input type="range" id="level-zoom" min="1" max="4" value="1" />
  `
  const select = document.getElementById('level-select')
  const zoom = document.getElementById('level-zoom')

  const render = async () => {
    const file = LEVEL_FILES[Number(select.value)]
    setStatus(`loading ${file.path}...`)
    try {
      const level = await cached(`level:${file.path}`, async () => parseLevel(await fetchBytes(file.url)))
      const styleFile = STYLE_FILES_BY_INDEX[level.style]
      const style = await loadStyle(styleFile)
      setStatus('')
      renderLevelTerrain(level, style, Number(zoom.value))
      setInfo(
        fieldsHtml([
          ['name', level.name],
          ['style', `${STYLE_NAMES[level.style]}`],
          ['tilesPerLine', level.tilesPerLine],
          ['terrainStride', level.terrainStride],
          ['time', `${level.timeMinutes}:${String(level.timeSeconds).padStart(2, '0')}`],
          ['releaseRate', level.releaseRate],
          ['killableForGold', level.killableForGold],
        ]) +
          `<h2 style="margin-top:10px">Skills</h2>` +
          fieldsHtml(level.skills.map((s, i) => [`skill ${i} (id ${s.skillId})`, s.amount])) +
          `<h2 style="margin-top:10px">Objects</h2>` +
          fieldsHtml(
            level.objects
              .filter((o) => o.objectId !== 0xffff)
              .map((o, i) => [`#${i} id ${o.objectId}`, `(${o.x}, ${o.y})`])
          )
      )
    } catch (err) {
      setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
      setStatus('error')
    }
  }
  select.onchange = render
  zoom.oninput = render
  await render()
}

function renderLevelTerrain(level, style, scale) {
  const w = level.terrainStride
  const h = Math.floor(1971 / w)
  const imgW = w * 16
  const imgH = h * 8
  const pixels = new Uint8Array(imgW * imgH)

  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      const entry = level.terrain[row * w + col]
      const validFg = !entry.background && entry.rawModifier === 0x0000
      const validBg = entry.background && entry.rawModifier === 0x4000
      if (!validFg && !validBg) continue
      const tile = style.tiles[entry.pieceId]
      if (!tile) continue
      const tx = col * 16
      const ty = row * 8
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 16; x++) {
          const v = tile.pixels[y * 16 + x]
          if (v !== 0) pixels[(ty + y) * imgW + (tx + x)] = v
        }
      }
    }
  }

  resizeCanvas(imgW * scale, imgH * scale)
  ctx.fillStyle = '#101014'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  drawIndexed(ctx, pixels, imgW, imgH, style.palette, 0, 0, scale)

  bindCanvasEvents(
    (px, py) => {
      const col = Math.floor(px / (16 * scale))
      const row = Math.floor(py / (8 * scale))
      if (col < 0 || col >= w || row < 0 || row >= h) return -1
      return row * w + col
    },
    (i, click) => {
      const entry = level.terrain[i]
      if (!click) return `tile (${i % w}, ${Math.floor(i / w)}) piece #${entry.pieceId}`
      return fieldsHtml([
        ['grid pos', `(${i % w}, ${Math.floor(i / w)})`],
        ['pieceId', entry.pieceId],
        ['background', entry.background],
        ['rawModifier', '0x' + entry.rawModifier.toString(16)],
      ])
    }
  )
}

// ---------------------------------------------------------------------------
// Screens tab
// ---------------------------------------------------------------------------

async function initScreensTab() {
  sidebar.innerHTML = `
    <label>Screen</label>
    <select id="screen-select">${ALL_SCREENS.map((f, i) => `<option value="${i}">${f.path}</option>`).join('')}</select>
    <label>Zoom</label>
    <input type="range" id="screen-zoom" min="1" max="3" value="1" />
  `
  const select = document.getElementById('screen-select')
  const zoom = document.getElementById('screen-zoom')

  const render = async () => {
    const file = ALL_SCREENS[Number(select.value)]
    setStatus(`loading ${file.path}...`)
    try {
      if (file.path === 'ARK.ANM') {
        const bytes = await fetchBytes(file.url)
        const { palette, pixels, width, height } = decodeAnm(bytes, ANM_ASSUMED_WIDTH)
        const scaledPalette = palette.map(([r, g, b]) => [r * 4, g * 4, b * 4])
        setStatus('')
        resizeCanvas(width * Number(zoom.value), height * Number(zoom.value))
        drawOpaqueIndexed(ctx, pixels, width, height, scaledPalette, 0, 0, Number(zoom.value))
        bindCanvasEvents(
          () => -1,
          () => ''
        )
        setInfo(
          fieldsHtml([
            ['file', file.path],
            ['size', `${width}x${height}, key frame of 100 (1 key + 99 delta frames)`],
            ['format', 'confirmed from VGA.RKO DO_THE_ANIM (the ending animation player)'],
          ]) +
            `<div class="field" style="display:block; padding-top:8px; color: var(--dim)">Palette is 256 x 6-bit RGB, used as-is; frames are 4 Mode-X planes x 16000 bytes each. Picture content occupies the left 160 columns. See tools/src/lib/anm.js and docs/lemmings_2_anm_format_notes.md.</div>`
        )
        return
      }
      const paletteEntry = EXTERNAL_PALETTES[file.path]
      const bytes = gscmDecompress(await fetchBytes(file.url))
      const pixels = planarToLinear(bytes, 320, 200)
      let palette
      if (paletteEntry) {
        const sourceForm = parseForm(gscmDecompress(await fetchBytes(resolveAssetUrl(paletteEntry.source))))
        palette = readIffPalette(sourceForm.sections, paletteEntry.paletteId)
        if (paletteEntry.indexDiff) {
          const shifted = new Array(256).fill([0, 0, 0])
          for (let i = paletteEntry.indexDiff; i < paletteEntry.indexDiff + palette.length; i++) shifted[i] = palette[i - paletteEntry.indexDiff]
          palette = shifted
        }
      } else {
        palette = new Array(256).fill([0, 0, 0])
      }
      setStatus('')
      resizeCanvas(320 * Number(zoom.value), 200 * Number(zoom.value))
      drawOpaqueIndexed(ctx, pixels, 320, 200, palette, 0, 0, Number(zoom.value))
      bindCanvasEvents(
        () => -1,
        () => ''
      )
      setInfo(fieldsHtml([['file', file.path], ['palette source', paletteEntry?.source ?? '(none found - showing black)']]))
    } catch (err) {
      setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
      setStatus('error')
    }
  }
  select.onchange = render
  zoom.oninput = render
  await render()
}

/** a game file given relative to the game directory (as EXTERNAL_PALETTES names them), for fetchBytes */
function resolveAssetUrl(gamePath) {
  return gamePath
}

// ---------------------------------------------------------------------------
// Scripts tab (.GAL bytecode disassembly)
// ---------------------------------------------------------------------------

async function initScriptsTab() {
  sidebar.innerHTML = `
    <label>Script</label>
    <select id="script-select">${ALL_SCRIPTS.map((f, i) => `<option value="${i}">${f.path}</option>`).join('')}</select>
  `
  const select = document.getElementById('script-select')

  const render = async () => {
    const file = ALL_SCRIPTS[Number(select.value)]
    setStatus(`loading ${file.path}...`)
    try {
      const bytes = await cached(`gal:${file.path}`, () => fetchBytes(file.url))
      const gal = parseGal(bytes)
      setStatus('')
      renderGalListing(gal, bytes, file)
    } catch (err) {
      setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
      setStatus('error')
    }
  }
  select.onchange = render
  await render()
}

function hexBytes(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ')
}

/** Row-listing preview only - a CallNamed instruction's inline name can make `raw` arbitrarily long. */
function hexBytesPreview(bytes, max = 6) {
  const hex = hexBytes(bytes.slice(0, max))
  return bytes.length > max ? hex + ' …' : hex
}

function renderGalListing(gal, bytes, file) {
  const rows = []
  const targets = new Set([...gal.jumpTargets, ...gal.spawnEntries])
  const items = [
    ...gal.instructions.map((insn, idx) => ({ offset: insn.offset, insn, idx })),
    ...gal.data.map((d) => ({ offset: d.start, data: d })),
  ].sort((x, y) => x.offset - y.offset)
  for (const item of items) {
    if (item.data) {
      const { start, end } = item.data
      rows.push(
        `<div class="gal-trailing">0x${start.toString(16).padStart(4, '0')}  data / unreached (${end - start} bytes) - ${hexBytesPreview(bytes.subarray(start, end), 16)}</div>`
      )
      continue
    }
    const { insn, idx } = item
    const label = targets.has(insn.offset) ? '▸ ' : ''
    rows.push(
      `<div class="gal-row" data-idx="${idx}">` +
        `<span class="gal-offset">${label}0x${insn.offset.toString(16).padStart(4, '0')}</span>` +
        `<span class="gal-hex">${hexBytesPreview(insn.raw)}</span>` +
        `<span class="gal-text">${escapeHtml(insn.text)}</span>` +
        `</div>`
    )
  }
  scriptListing.innerHTML = rows.join('')

  scriptListing.querySelectorAll('.gal-row').forEach((el) => {
    const insn = gal.instructions[Number(el.dataset.idx)]
    el.addEventListener('mouseenter', () => setStatus(`0x${insn.offset.toString(16)}  level ${insn.level}  ${insn.handler}`))
    el.addEventListener('click', () => {
      setInfo(
        fieldsHtml([
          ['offset', `0x${insn.offset.toString(16)}`],
          ['length', `${insn.length} bytes`],
          ['level', insn.level],
          ['handler', insn.handler],
        ]) +
          `<h2 style="margin-top:10px">Raw bytes</h2><pre>${hexBytes(insn.raw)}</pre>` +
          `<h2 style="margin-top:10px">Operands</h2><pre>${escapeHtml(JSON.stringify(insn.operands, null, 2))}</pre>`
      )
    })
  })

  const calls = gal.instructions.filter((i) => i.mnemonic === 'CallNamed').map((i) => i.operands.name)
  setInfo(
    fieldsHtml([
      ['file', file.path],
      ['header (unused by the VM)', gal.header.map((w) => (w === null ? '-' : '0x' + w.toString(16))).join(', ')],
      ['reachable instructions', gal.instructions.length],
      ['data / unreached bytes', gal.data.reduce((n, d) => n + d.end - d.start, 0)],
      ['spawn entries', gal.spawnEntries.map((o) => '0x' + o.toString(16)).join(', ') || '-'],
      ['named calls', [...new Set(calls)].join(', ') || '-'],
      ['problems', gal.problems.join('; ') || 'none'],
    ])
  )
}

// ---------------------------------------------------------------------------
// Music tab. AdLib (ADLIB.BIN / INTROAD.BIN): the original driver code run in the x86
// interpreter into the port's OPL2 core (src/game/platform/audioOffline.js) - the same path the
// game port plays. Sound Blaster: SBLAST.VOC as SBLAST.BIN plays it. PC speaker / Tandy / MT-32:
// the decoders in src/lib/.
// ---------------------------------------------------------------------------

let audioCtx = null
let currentSource = null
let playingKind = null // 'song' | 'sfx' | null

function stopPlayback() {
  if (currentSource) {
    try {
      currentSource.onended = null
      currentSource.stop()
    } catch {
      // already stopped/ended - fine
    }
    currentSource.disconnect()
    currentSource = null
  }
  playingKind = null
  setStatus('')
  updatePlayButtons()
}

function updatePlayButtons() {
  document.getElementById('music-play-song')?.classList.toggle('playing', playingKind === 'song')
  document.getElementById('music-play-sfx')?.classList.toggle('playing', playingKind === 'sfx')
  document.getElementById('music-play-voc')?.classList.toggle('playing', playingKind === 'voc' || playingKind === 'vocfile')
  document.getElementById('music-play-introsfx')?.classList.toggle('playing', playingKind === 'introsfx')
  document.getElementById('music-play-beepsfx')?.classList.toggle('playing', playingKind === 'beepsfx')
  document.getElementById('music-play-beepsong')?.classList.toggle('playing', playingKind === 'beepsong')
  document.getElementById('music-play-tandy')?.classList.toggle('playing', playingKind === 'tandy')
  document.getElementById('music-play-introad')?.classList.toggle('playing', playingKind === 'introad')
  document.getElementById('music-play-introbp')?.classList.toggle('playing', playingKind === 'introbp')
  document.getElementById('music-play-introty')?.classList.toggle('playing', playingKind === 'introty')
}

function playBuffer(samples, sampleRate, kind, label) {
  stopPlayback()
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)()
  const buffer = audioCtx.createBuffer(1, samples.length, sampleRate)
  buffer.copyToChannel(samples, 0)
  const source = audioCtx.createBufferSource()
  source.buffer = buffer
  source.connect(audioCtx.destination)
  source.onended = () => {
    if (currentSource === source) {
      currentSource = null
      playingKind = null
      setStatus('')
      updatePlayButtons()
    }
  }
  source.start()
  currentSource = source
  playingKind = kind
  const caveats = {
    voc: 'exact digitized PCM playback, as SBLAST.BIN plays it',
    vocfile: 'exact digitized PCM playback (whole VOC file - the game plays only its first block)',
    beepsfx: 'PC-speaker square-wave synth (simplified SFX envelope)',
    beepsong: 'PC-speaker square-wave synth',
    introbp: 'PC-speaker square-wave synth',
    tandy: 'Tandy PSG synth (fixed volume - real per-note envelope not modeled)',
    introty: 'Tandy PSG synth (fixed volume - real per-note envelope not modeled)',
  }
  const caveat = caveats[kind] ?? 'original AdLib driver code in the emulator, port OPL2 core'
  setStatus(`Playing ${label} (${buffer.duration.toFixed(2)}s) - ${caveat}`)
  updatePlayButtons()
}

function downloadBlob(bytes, filename, mimeType) {
  const blob = new Blob([bytes], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

/** Downsampled min/max waveform, drawn on the shared canvas (reused from the other tabs). */
function drawWaveform(samples) {
  const w = Math.max(200, Math.min(1000, (canvasArea.clientWidth || 800) - 24))
  const h = 160
  resizeCanvas(w, h)
  ctx.fillStyle = '#101014'
  ctx.fillRect(0, 0, w, h)
  ctx.strokeStyle = '#6fc3ff'
  ctx.beginPath()
  const mid = h / 2
  const samplesPerPx = samples.length / w
  for (let x = 0; x < w; x++) {
    const start = Math.floor(x * samplesPerPx)
    const end = Math.max(start + 1, Math.floor((x + 1) * samplesPerPx))
    let min = Infinity
    let max = -Infinity
    for (let i = start; i < end && i < samples.length; i++) {
      const v = samples[i]
      if (v < min) min = v
      if (v > max) max = v
    }
    if (min > max) continue
    ctx.moveTo(x + 0.5, mid - max * mid)
    ctx.lineTo(x + 0.5, mid - min * mid)
  }
  ctx.stroke()
  bindCanvasEvents(
    () => -1,
    () => ''
  )
}

/** AdLib effect ids named by the game's code (PlayFX's table at L2 0x4877 maps FX numbers to these) */
const SFX_LABELS = { 0x0a: '(hatch)', 0x0b: '(explosion)', 0x2d: '(oh no)' }
/** INTROAD.BIN's AH=0Eh accepts AL < 19h (the intro scripts' ids 36h-4Eh) */
const INTRO_SFX_COUNT = 0x19
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0')

async function initMusicTab() {
  sidebar.innerHTML = `
    <label>AdLib tune (ADLIB.BIN, original driver)</label>
    <select id="music-song-select">${Array.from({ length: TUNE_COUNT }, (_, i) => `<option value="${i}">${hex2(i)}h ${TUNE_NAMES[i]}</option>`).join('')}</select>
    <button id="music-play-song">&#9658; Play tune</button>
    <button id="music-play-introad">&#9658; Play intro tune (INTROAD.BIN)</button>
    <label>AdLib effect (ADLIB.BIN AH=0Eh)</label>
    <select id="music-sfx-select">${Array.from({ length: ADLIB_SFX_COUNT }, (_, i) => `<option value="${i}">Effect ${hex2(i)}h${SFX_LABELS[i] ? ' ' + SFX_LABELS[i] : ''}</option>`).join('')}</select>
    <button id="music-play-sfx">&#9658; Play effect</button>
    <label>Intro effect (INTROAD.BIN AH=0Eh)</label>
    <select id="music-introsfx-select">${Array.from({ length: INTRO_SFX_COUNT }, (_, i) => `<option value="${i}">Effect ${hex2(i)}h (script id ${hex2(i + 0x36)}h)</option>`).join('')}</select>
    <button id="music-play-introsfx">&#9658; Play intro effect</button>
    <label>Sound Blaster sample (SBLAST.VOC)</label>
    <select id="music-voc-select"></select>
    <label style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="music-voc-whole"> whole VOC file (the game plays only the first block)</label>
    <button id="music-play-voc">&#9658; Play sample</button>
    <label>PC speaker (BEEP.BIN, ${beepConstants.SFX_COUNT} SFX, 1 song)</label>
    <select id="music-beepsfx-select">${Array.from({ length: beepConstants.SFX_COUNT }, (_, i) => `<option value="${i}">SFX #${i}</option>`).join('')}</select>
    <button id="music-play-beepsfx">&#9658; Play speaker SFX</button>
    <button id="music-play-beepsong">&#9658; Play speaker song</button>
    <button id="music-play-introbp">&#9658; Play intro tune (INTROBP.BIN)</button>
    <label>Tandy PSG (TANDY.BIN, ${tandyConstants.SONG_COUNT} songs)</label>
    <select id="music-tandy-select">${Array.from({ length: tandyConstants.SONG_COUNT }, (_, i) => `<option value="${i}">Song #${i}</option>`).join('')}</select>
    <button id="music-play-tandy">&#9658; Play Tandy song</button>
    <button id="music-play-introty">&#9658; Play intro tune (INTROTY.BIN)</button>
    <label>Roland MT-32 (ROLAND.BIN, ${rolandConstants.SONG_COUNT} songs)</label>
    <select id="music-roland-select">${Array.from({ length: rolandConstants.SONG_COUNT }, (_, i) => `<option value="${i}">Song #${i}</option>`).join('')}</select>
    <button id="music-export-roland">&#8681; Export .mid</button>
    <button id="music-export-introrl">&#8681; Export intro .mid (INTRORL.BIN)</button>
    <button id="music-stop">&#9632; Stop</button>
  `
  const songSelect = document.getElementById('music-song-select')
  const sfxSelect = document.getElementById('music-sfx-select')
  const vocSelect = document.getElementById('music-voc-select')
  const vocWhole = document.getElementById('music-voc-whole')
  const introSfxSelect = document.getElementById('music-introsfx-select')
  const playIntroSfxBtn = document.getElementById('music-play-introsfx')
  const beepSfxSelect = document.getElementById('music-beepsfx-select')
  const tandySelect = document.getElementById('music-tandy-select')
  const rolandSelect = document.getElementById('music-roland-select')
  const playSongBtn = document.getElementById('music-play-song')
  const playSfxBtn = document.getElementById('music-play-sfx')
  const playVocBtn = document.getElementById('music-play-voc')
  const playBeepSfxBtn = document.getElementById('music-play-beepsfx')
  const playBeepSongBtn = document.getElementById('music-play-beepsong')
  const playTandyBtn = document.getElementById('music-play-tandy')
  const exportRolandBtn = document.getElementById('music-export-roland')
  const playIntroAdBtn = document.getElementById('music-play-introad')
  const playIntroBpBtn = document.getElementById('music-play-introbp')
  const playIntroTyBtn = document.getElementById('music-play-introty')
  const exportIntroRlBtn = document.getElementById('music-export-introrl')
  const stopBtn = document.getElementById('music-stop')

  setStatus('loading MUSIC/ADLIB.BIN...')
  const bytes = await cached('adlib-bin', () => fetchBytes(ADLIB_BIN_URL))
  setStatus('loading MUSIC/SBLAST.VOC...')
  const vocBytes = await cached('sblast-voc-bytes', () => fetchBytes(SBLAST_VOC_URL))
  const vocBank = await cached('sblast-voc', async () => parseVocBank(vocBytes))
  const sbBank = await cached('sblast-sb-bank', async () => readSampleBank(vocBytes))
  vocSelect.innerHTML = vocBank.entries
    .map((e, i) => `<option value="${i}">Sample ${hex2(i)}h (${e.sampleRate}Hz${e.blocks.filter((b) => b.type === 1).length > 1 ? ', several blocks' : ''})</option>`)
    .join('')
  const loadIntroAd = () => cached('introad-bin', () => fetchBytes(INTROAD_BIN_URL))
  setStatus('loading MUSIC/BEEP.BIN...')
  const beepBytes = await cached('beep-bin', () => fetchBytes(BEEP_BIN_URL))
  setStatus('loading MUSIC/TANDY.BIN...')
  const tandyBytes = await cached('tandy-bin', () => fetchBytes(TANDY_BIN_URL))
  setStatus('loading MUSIC/ROLAND.BIN...')
  const rolandBytes = await cached('roland-bin', () => fetchBytes(ROLAND_BIN_URL))
  setStatus('')

  playSongBtn.onclick = () => {
    const idx = Number(songSelect.value)
    setStatus(`rendering tune ${hex2(idx)}h...`)
    // Let the "rendering..." status paint before the synchronous render blocks the main thread.
    requestAnimationFrame(() => {
      try {
        const r = renderDriverTune(bytes, idx, { seconds: 30 })
        drawWaveform(r.samples)
        playBuffer(r.samples, r.sampleRate, 'song', `tune ${hex2(idx)}h (${TUNE_NAMES[idx]})`)
        setInfo(
          fieldsHtml([
            ['tune', `${hex2(idx)}h`],
            ['used for', TUNE_NAMES[idx]],
            ['driver calls', `AH=0, AH=2 AL=${hex2(idx)}h, then AH=3 x ${r.ticks} (70.086 Hz)`],
            ['tempo (driver byte 3Ah)', r.tempo],
            ['rendered', '30s (the tunes loop)'],
            ['OPL2 register writes', r.writes],
          ])
        )
      } catch (err) {
        setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
        setStatus('error')
      }
    })
  }

  playSfxBtn.onclick = () => {
    const idx = Number(sfxSelect.value)
    try {
      const r = renderDriverSfx(bytes, idx)
      drawWaveform(r.samples)
      playBuffer(r.samples, r.sampleRate, 'sfx', `effect ${hex2(idx)}h`)
      setInfo(
        fieldsHtml([
          ['effect', `${hex2(idx)}h ${SFX_LABELS[idx] ?? ''}`],
          ['driver calls', `AH=0, AH=0Eh AL=${hex2(idx)}h, then AH=3 per tick`],
          ['active ticks', `${r.active} (${(r.active / 70.086).toFixed(2)}s, until driver byte 38h clears)`],
          ['OPL2 register writes', r.writes],
        ])
      )
    } catch (err) {
      setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
      setStatus('error')
    }
  }

  playVocBtn.onclick = () => {
    const idx = Number(vocSelect.value)
    try {
      const entry = vocBank.entries[idx]
      const block = sbBank[idx]
      const whole = vocWhole.checked
      const sb = !whole && block && block.codec === 0 ? renderSbSample(block) : null
      const samples = sb ? sb.samples : pcm8ToFloat32(entry.pcm)
      const rate = sb ? sb.sampleRate : entry.sampleRate
      drawWaveform(samples)
      playBuffer(samples, rate, sb ? 'voc' : 'vocfile', `sample ${hex2(idx)}h`)
      setInfo(
        fieldsHtml([
          ['sample', `${hex2(idx)}h`],
          ['played', sb ? 'first block only, as SBLAST.BIN AH=0Eh plays it' : 'whole VOC file'],
          ['first block', block ? `${block.pcm.length} bytes, time constant ${block.timeConstant} (${Math.round(1000000 / (256 - block.timeConstant))}Hz)` : '-'],
          ['sampleRate', `${rate}Hz`],
          ['sound-data blocks', entry.blocks.filter((b) => b.type === 1).length],
          ['silence gaps', entry.blocks.filter((b) => b.type === 3).length],
          ['pcm bytes', entry.pcm.length],
        ])
      )
    } catch (err) {
      setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
      setStatus('error')
    }
  }

  playBeepSfxBtn.onclick = () => {
    const idx = Number(beepSfxSelect.value)
    try {
      const { samples, sampleRate, schedule } = renderBeepSfx(beepBytes, idx)
      drawWaveform(samples)
      playBuffer(samples, sampleRate, 'beepsfx', `PC speaker SFX #${idx}`)
      setInfo(
        fieldsHtml([
          ['sfx', idx],
          ['reloadPitch (PIT divisor)', schedule.sfx.reloadPitch],
          ['duration', `${schedule.durationSeconds.toFixed(2)}s`],
        ])
      )
    } catch (err) {
      setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
      setStatus('error')
    }
  }

  playBeepSongBtn.onclick = () => {
    setStatus('rendering PC speaker song...')
    requestAnimationFrame(() => {
      try {
        const { samples, sampleRate, schedule } = renderBeepSong(beepBytes, 0, { maxSeconds: 30 })
        drawWaveform(samples)
        playBuffer(samples, sampleRate, 'beepsong', 'PC speaker song')
        setInfo(
          fieldsHtml([
            ['tempo', schedule.tempo],
            ['duration', `${schedule.durationSeconds.toFixed(2)}s`],
            ['events', schedule.events.length],
          ])
        )
      } catch (err) {
        setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
        setStatus('error')
      }
    })
  }

  playTandyBtn.onclick = () => {
    const idx = Number(tandySelect.value)
    setStatus(`rendering Tandy song #${idx}...`)
    requestAnimationFrame(() => {
      try {
        const { samples, sampleRate, schedule } = renderTandySong(tandyBytes, idx, { maxSeconds: 30 })
        drawWaveform(samples)
        playBuffer(samples, sampleRate, 'tandy', `Tandy song #${idx}`)
        setInfo(
          fieldsHtml([
            ['song', idx],
            ['tempo', schedule.tempo],
            ['duration', `${schedule.durationSeconds.toFixed(2)}s`],
            ['register writes', schedule.events.length],
          ])
        )
      } catch (err) {
        setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
        setStatus('error')
      }
    })
  }

  exportRolandBtn.onclick = () => {
    const idx = Number(rolandSelect.value)
    try {
      const { events, tempo, durationSeconds } = simulateRolandSong(rolandBytes, idx, { maxSeconds: 60 })
      const midiBytes = buildStandardMidiFile(events)
      downloadBlob(midiBytes, `roland-song-${idx}.mid`, 'audio/midi')
      setInfo(
        fieldsHtml([
          ['song', idx],
          ['tempo', tempo],
          ['duration', `${durationSeconds.toFixed(2)}s`],
          ['MIDI events', events.length],
          ['file size', `${midiBytes.length} bytes`],
        ])
      )
      setStatus(`Exported roland-song-${idx}.mid - decoded MT-32 note/CC/program-change stream, not synthesized (this driver targets real MT-32 hardware/SysEx patches; playback quality depends on the MIDI player's own instrument set)`)
    } catch (err) {
      setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
      setStatus('error')
    }
  }

  // The 4 INTRO*.BIN files are the same drivers/code as ADLIB.BIN/BEEP.BIN/TANDY.BIN/ROLAND.BIN, just
  // repacked with a single song and a relocated song table (and, for INTROTY.BIN, a relocated pitch
  // table) to fit the much smaller intro-sequence file - see docs/lemmings_2_audio_driver_notes.md.

  playIntroAdBtn.onclick = async () => {
    try {
      setStatus('loading MUSIC/INTROAD.BIN...')
      const introBytes = await loadIntroAd()
      const r = renderDriverTune(introBytes, 0, { seconds: 20 })
      drawWaveform(r.samples)
      playBuffer(r.samples, r.sampleRate, 'introad', 'INTROAD.BIN intro tune')
      setInfo(fieldsHtml([['driver calls', `AH=0, AH=2 AL=0, then AH=3 x ${r.ticks}`], ['tempo (driver byte 3Ah)', r.tempo], ['OPL2 register writes', r.writes]]))
    } catch (err) {
      setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
      setStatus('error')
    }
  }

  playIntroSfxBtn.onclick = async () => {
    const idx = Number(introSfxSelect.value)
    try {
      setStatus('loading MUSIC/INTROAD.BIN...')
      const introBytes = await loadIntroAd()
      const r = renderDriverSfx(introBytes, idx)
      drawWaveform(r.samples)
      playBuffer(r.samples, r.sampleRate, 'introsfx', `intro effect ${hex2(idx)}h`)
      setInfo(
        fieldsHtml([
          ['effect', `${hex2(idx)}h (IntroPlayFX id ${hex2(idx + 0x36)}h)`],
          ['driver calls', `AH=0, AH=0Eh AL=${hex2(idx)}h, then AH=3 per tick`],
          ['active ticks', `${r.active} (${(r.active / 70.086).toFixed(2)}s)`],
          ['OPL2 register writes', r.writes],
        ])
      )
    } catch (err) {
      setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
      setStatus('error')
    }
  }

  playIntroBpBtn.onclick = async () => {
    try {
      setStatus('loading MUSIC/INTROBP.BIN...')
      const introBytes = await cached('introbp-bin', () => fetchBytes(INTROBP_BIN_URL))
      const { samples, sampleRate, schedule } = renderBeepSong(introBytes, 0, { ...BEEP_INTRO, maxSeconds: 20 })
      drawWaveform(samples)
      playBuffer(samples, sampleRate, 'introbp', 'INTROBP.BIN intro tune')
      setInfo(fieldsHtml([['tempo', schedule.tempo], ['duration', `${schedule.durationSeconds.toFixed(2)}s`], ['events', schedule.events.length]]))
    } catch (err) {
      setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
      setStatus('error')
    }
  }

  playIntroTyBtn.onclick = async () => {
    try {
      setStatus('loading MUSIC/INTROTY.BIN...')
      const introBytes = await cached('introty-bin', () => fetchBytes(INTROTY_BIN_URL))
      const { samples, sampleRate, schedule } = renderTandySong(introBytes, 0, { ...TANDY_INTRO, maxSeconds: 20 })
      drawWaveform(samples)
      playBuffer(samples, sampleRate, 'introty', 'INTROTY.BIN intro tune')
      setInfo(fieldsHtml([['tempo', schedule.tempo], ['duration', `${schedule.durationSeconds.toFixed(2)}s`], ['register writes', schedule.events.length]]))
    } catch (err) {
      setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
      setStatus('error')
    }
  }

  exportIntroRlBtn.onclick = async () => {
    try {
      setStatus('loading MUSIC/INTRORL.BIN...')
      const introBytes = await cached('introrl-bin', () => fetchBytes(INTRORL_BIN_URL))
      const { events, tempo, durationSeconds } = simulateRolandSong(introBytes, 0, { ...ROLAND_INTRO, maxSeconds: 60 })
      const midiBytes = buildStandardMidiFile(events)
      downloadBlob(midiBytes, 'introrl-tune.mid', 'audio/midi')
      setInfo(fieldsHtml([['tempo', tempo], ['duration', `${durationSeconds.toFixed(2)}s`], ['MIDI events', events.length], ['file size', `${midiBytes.length} bytes`]]))
      setStatus('Exported introrl-tune.mid')
    } catch (err) {
      setInfo(`<div class="error">${escapeHtml(String(err.stack || err))}</div>`)
      setStatus('error')
    }
  }

  stopBtn.onclick = stopPlayback

  updatePlayButtons()
}

// ---------------------------------------------------------------------------
// Tab switching
// ---------------------------------------------------------------------------

const tabs = { styles: initStylesTab, sprites: initSpritesTab, levels: initLevelsTab, screens: initScreensTab, scripts: initScriptsTab, music: initMusicTab }

async function switchTab(name) {
  stopPlayback()
  document.querySelectorAll('.tab').forEach((el) => el.classList.toggle('active', el.dataset.tab === name))
  setInfo('')
  setStatus('')
  canvas.classList.toggle('hidden', name === 'scripts')
  scriptListing.classList.toggle('hidden', name !== 'scripts')
  bindCanvasEvents(
    () => -1,
    () => ''
  )
  await tabs[name]()
}

document.querySelectorAll('.tab').forEach((el) => {
  el.addEventListener('click', () => switchTab(el.dataset.tab))
})

await loadManifest()
mountGameFilesControl(document.querySelector('header'))
if (gameSourceInfo().kind === 'none') {
  setStatus('')
  setInfo(
    '<p>No game files. This inspector needs the original <b>Lemmings 2: The Tribes</b> (DOS).</p>' +
      '<p>Use <b>Load game&hellip;</b> (a ZIP of the game, or its files) or <b>Folder&hellip;</b> (the installed game directory) at the top right, or drop the ZIP or folder onto this page. The files stay in this browser only.</p>'
  )
} else switchTab('styles')
