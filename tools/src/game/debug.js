/**
 * Live debug overlays over the running level, drawn through the player's painter hook
 * (shell.js addPainter: screen pixels, 320x200):
 *  - Solid terrain: PMASK, the 1bpp bitmap TestTerrainBit reads (the authoritative collision),
 *    as a tint; steel cells (map flag 1000h) hatched; attractor zones (2000h) outlined.
 *  - Triggers: every trigger area in the map cells (exit / water / ice, object triggers by
 *    collision class), labelled.
 *  - Lemmings: the cursor hit box, the feet point, state name and facing.
 *  - HUD: tick, MAP scroll and displayed origin, cursor in level coordinates, counters.
 * The model (what is read from memory, and how level coordinates map to the screen) is
 * debug/model.js. Toggles persist in localStorage 'l2-port-debug'; Backquote (`) toggles the
 * overlay while a level runs.
 *
 *   const detach = attachDebugOverlay(player, () => machineOrNull)
 */
import { h, popover } from '../ui/kit.js'
import {
  PLAYFIELD_H, pmaskInfo, pmaskBytes, mapInfo, viewOrigin, scanCells, cellsKey, groupTriggers,
  lemmings, counters, abilityNames, DYING_STATES,
} from './debug/model.js'

const KEY = 'l2-port-debug'
const DEFAULTS = { on: false, tint: 'magenta', terrain: true, steel: true, triggers: true, lemmings: true, labels: true, hud: false }
const OPTIONS = [
  ['terrain', 'Solid terrain (PMASK)', 'The collision bitmap the lemmings test, tinted'],
  ['steel', 'Steel and attractor cells', 'Map cells flagged undiggable (hatched) or attractor zone (outlined)'],
  ['triggers', 'Trigger areas', 'Exits, water, ice and object triggers from the map cells'],
  ['lemmings', 'Lemming boxes', 'Cursor hit box and feet of every lemming'],
  ['labels', 'Lemming states', 'State name and facing above each lemming'],
  ['hud', 'HUD', 'Tick, scroll, cursor position, counters'],
]

/** tints of solid pixels (pick one that contrasts with the tribe's colours) */
const TINTS = { magenta: [255, 48, 200, 110], green: [40, 255, 90, 110], cyan: [40, 220, 255, 120] }
const COLORS = {
  Exit: '#3ee07a', Water: '#3aa0ff', Ice: '#9ff3ff', terrain: '#c0ff60',
  2: '#ffb020', 5: '#ffb020', 6: '#ff4040', 7: '#ff4040', 8: '#d080ff', 9: '#ff8a3a', 10: '#ffe14a', 11: '#ffb020', 12: '#40e0d0',
  object: '#ffffff',
}
const triggerColor = (g) => (g.kind === 'terrain' ? COLORS[g.name] ?? COLORS.terrain : COLORS[g.cls] ?? COLORS.object)

const ICON_BUG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="7" width="10" height="13" rx="5"/><path d="M9.5 7a2.5 2.5 0 0 1 5 0M12 11v9M3 13h4M17 13h4M4 7l3 2M20 7l-3 2M4 19l3-2M20 19l-3-2"/></svg>'

function load() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return { ...DEFAULTS } }
}

/**
 * @param {object} player  shell.js createPlayer() api
 * @param {() => object|null} getMachine  the running level's machine (l2/machine.js), or null (menus)
 * @returns {() => void} detach
 */
export function attachDebugOverlay(player, getMachine) {
  const opts = load()
  const save = () => localStorage.setItem(KEY, JSON.stringify(opts))
  const machine = () => { try { return getMachine() ?? null } catch { return null } }

  // ---- caches (per machine)
  let cm = null // machine the caches belong to
  let terrain = null // {info, prev: Uint8Array, img: ImageData, canvas, ctx}
  let cells = null // {key, groups, steel, attract}
  let cellsAge = 0
  let steelPattern = null

  function reset(m) {
    cm = m
    terrain = null
    cells = null
  }

  /** PMASK -> a level-sized canvas, updated byte by byte where PMASK changed */
  function updateTerrain(m) {
    const info = pmaskInfo(m)
    if (!info.width || !info.height || info.width > 4096 || info.height > 2048) return null
    if (!terrain || terrain.info.stride !== info.stride || terrain.info.height !== info.height || terrain.info.seg !== info.seg) {
      const canvas = new OffscreenCanvas(info.width, info.height)
      terrain = { info, prev: new Uint8Array(info.stride * info.height), img: new ImageData(info.width, info.height), canvas, ctx: canvas.getContext('2d'), full: true }
    }
    const t = terrain
    const bytes = pmaskBytes(m, info)
    const px = new Uint32Array(t.img.data.buffer)
    const [r, g, b, a] = TINTS[opts.tint] ?? TINTS.magenta
    const on = (a << 24) | (b << 16) | (g << 8) | r // little-endian RGBA
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1
    const stride = info.stride
    for (let i = 0; i < bytes.length; i++) {
      const v = bytes[i]
      if (v === t.prev[i] && !t.full) continue
      t.prev[i] = v
      const y = (i / stride) | 0
      const x = (i - y * stride) * 8
      const o = y * info.width + x
      for (let k = 0; k < 8; k++) px[o + k] = v & (0x80 >> k) ? on : 0
      if (x < x0) x0 = x
      if (x + 8 > x1) x1 = x + 8
      if (y < y0) y0 = y
      if (y + 1 > y1) y1 = y + 1
    }
    if (t.full) { t.full = false; t.ctx.putImageData(t.img, 0, 0) } else if (x1 > 0) t.ctx.putImageData(t.img, 0, 0, x0, y0, x1 - x0, y1 - y0)
    return t
  }

  /** trigger / steel / attractor cells, rescanned when the map cells change (checked every 8th paint) */
  function updateCells(m) {
    if (cells && ++cellsAge < 8) return cells
    cellsAge = 0
    const mp = mapInfo(m)
    const key = cellsKey(m, mp)
    if (cells?.key === key) return cells
    const { triggers, steel, attract } = scanCells(m, mp)
    cells = { key, groups: groupTriggers(triggers), steel, attract }
    return cells
  }

  function hatch(ctx, k) {
    if (steelPattern?.k === k) return steelPattern.p
    const n = Math.max(4, Math.round(4 * k))
    const c = new OffscreenCanvas(n, n)
    const g = c.getContext('2d')
    g.strokeStyle = 'rgba(200, 215, 235, 0.85)'
    g.lineWidth = Math.max(1, k * 0.5)
    g.beginPath(); g.moveTo(0, n); g.lineTo(n, 0); g.stroke()
    const p = ctx.createPattern(c, 'repeat')
    p.setTransform?.(new DOMMatrix().scale(1 / k))
    steelPattern = { k, p }
    return p
  }

  /** labels placed this paint (screen rects), so later ones step up instead of overlapping */
  let placed = []
  function label(ctx, text, x, y, color, k, { align = 'left', bg = 'rgba(0,0,0,0.6)' } = {}) {
    const fs = Math.max(4.5, 9 / k)
    ctx.font = `600 ${fs}px ui-monospace, Menlo, Consolas, monospace`
    const w = ctx.measureText(text).width
    const pad = fs * 0.25
    const bw = w + 2 * pad
    const bh = fs + pad
    let lx = align === 'center' ? x - w / 2 : x
    lx = Math.max(0, Math.min(320 - bw, lx))
    let ly = Math.max(0, Math.min(PLAYFIELD_H - bh, y))
    const hit = (yy) => placed.some((r) => lx < r.x + r.w && lx + bw > r.x && yy < r.y + r.h && yy + bh > r.y)
    let tries = 0
    while (hit(ly) && tries < 4) { ly -= bh; tries++ }
    if (ly < 0 || hit(ly)) return
    placed.push({ x: lx, y: ly, w: bw, h: bh })
    ctx.fillStyle = bg
    ctx.fillRect(lx, ly, bw, bh)
    ctx.fillStyle = color
    ctx.textBaseline = 'top'
    ctx.fillText(text, lx + pad, ly + pad * 0.6)
  }

  let lastLemmings = []
  let lastView = null
  function paint(ctx, k) {
    if (!opts.on) return
    const m = machine()
    if (!m) { if (cm) reset(null); return }
    if (m !== cm) reset(m)
    let view
    try { view = viewOrigin(m) } catch { return }
    lastView = view
    const { ox, oy } = view
    const hair = 1 / k
    placed = []
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, 320, PLAYFIELD_H)
    ctx.clip()
    ctx.translate(-ox, -oy) // level coordinates from here on

    if (opts.terrain) {
      const t = updateTerrain(m)
      if (t) {
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(t.canvas, 0, 0)
      }
    }
    const c = (opts.steel || opts.triggers) ? updateCells(m) : null
    const vis = (x, y, w, hh) => x + w > ox && x < ox + 320 && y + hh > oy && y < oy + PLAYFIELD_H
    if (opts.steel && c) {
      if (c.steel.length) {
        ctx.fillStyle = hatch(ctx, k)
        ctx.strokeStyle = 'rgba(200, 215, 235, 0.9)'
        ctx.lineWidth = hair
        ctx.beginPath()
        for (const s of c.steel) if (vis(s.x, s.y, 16, 8)) ctx.rect(s.x, s.y, 16, 8)
        ctx.fill()
        ctx.stroke()
      }
      if (c.attract.length) {
        ctx.strokeStyle = 'rgba(255, 120, 255, 0.9)'
        ctx.setLineDash([2, 2])
        ctx.lineWidth = hair
        ctx.beginPath()
        for (const s of c.attract) if (vis(s.x, s.y, 16, 8)) ctx.rect(s.x + hair / 2, s.y + hair / 2, 16 - hair, 8 - hair)
        ctx.stroke()
        ctx.setLineDash([])
      }
    }
    if (opts.triggers && c) {
      for (const g of c.groups) {
        if (!vis(g.x0, g.y0, g.x1 - g.x0, g.y1 - g.y0)) continue
        const col = triggerColor(g)
        ctx.fillStyle = col + '40'
        ctx.strokeStyle = col
        ctx.lineWidth = hair
        ctx.beginPath()
        for (const r of g.rects) ctx.rect(r.x, r.y, r.w, r.h)
        ctx.fill()
        ctx.beginPath()
        ctx.rect(g.x0 + hair / 2, g.y0 + hair / 2, g.x1 - g.x0 - hair, g.y1 - g.y0 - hair)
        // a point trigger (1 or a few pixels): a cross around it so it can be found
        for (const r of g.rects) {
          if (r.w > 3 || r.h > 3) continue
          const cx = r.x + r.w / 2
          const cy = r.y + r.h / 2
          ctx.moveTo(cx - 4, cy); ctx.lineTo(cx - 1.5, cy); ctx.moveTo(cx + 1.5, cy); ctx.lineTo(cx + 4, cy)
          ctx.moveTo(cx, cy - 4); ctx.lineTo(cx, cy - 1.5); ctx.moveTo(cx, cy + 1.5); ctx.lineTo(cx, cy + 4)
        }
        ctx.stroke()
      }
    }
    const ls = opts.lemmings || opts.labels ? lemmings(m) : []
    lastLemmings = ls
    if (opts.lemmings) {
      ctx.lineWidth = hair
      for (const l of ls) {
        if (!vis(l.box.x - 4, l.box.y - 4, l.box.w + 8, l.box.h + 8)) continue
        const col = DYING_STATES.has(l.state) ? '#ff5050' : l.state < 52 ? '#ffe14a' : '#5ee8ff'
        ctx.strokeStyle = col
        ctx.strokeRect(l.box.x + hair / 2, l.box.y + hair / 2, l.box.w - hair, l.box.h - hair)
        ctx.fillStyle = col
        ctx.fillRect(l.x, l.y, 1, 1) // the pixel TestTerrainBit probes under the feet
        ctx.fillRect(l.x + (l.dir > 0 ? 1 : -2), l.y - 1, 1, 1)
      }
    }
    ctx.restore()

    // labels in screen space (text stays upright, clipped to the playfield)
    if (opts.triggers && c) {
      for (const g of c.groups) {
        if (!vis(g.x0, g.y0, g.x1 - g.x0, g.y1 - g.y0)) continue
        label(ctx, g.name, g.x0 - ox, g.y0 - oy - Math.max(4.5, 9 / k) - 1, triggerColor(g), k)
      }
    }
    if (opts.labels) {
      for (const l of ls) {
        if (!vis(l.box.x, l.box.y - 8, l.box.w, l.box.h + 8)) continue
        const col = DYING_STATES.has(l.state) ? '#ff8080' : l.state < 52 ? '#ffe98a' : '#9ff3ff'
        label(ctx, `${l.dir > 0 ? '›' : '‹'}${l.name}`, l.x - ox, l.box.y - oy - Math.max(4.5, 9 / k) - 1, col, k, { align: 'center' })
      }
    }
    if (opts.hud) hud(ctx, k, m, view)
    if (listEl?.isConnected && ++listAge >= 6) { listAge = 0; renderNear(m) }
  }

  function cursorLevel(view) {
    const mo = player.input?.mouse
    if (!mo || !view) return null
    return { x: Math.floor(mo.x) + view.ox, y: Math.floor(mo.y) + view.oy, sy: mo.y }
  }

  function hud(ctx, k, m, view) {
    const n = counters(m)
    const mp = mapInfo(m)
    const cur = cursorLevel(view)
    const lines = [
      `tick ${n.tick}`,
      `scroll ${mp.scrollX},${mp.scrollY}  view ${view.ox},${view.oy}`,
      cur && cur.sy < PLAYFIELD_H ? `cursor ${cur.x},${cur.y}  game ${n.cursor.x},${n.cursor.y}` : `game cursor ${n.cursor.x},${n.cursor.y}`,
      `out ${n.out}  home ${n.home}  released ${n.released}/${n.total}`,
    ]
    const fs = Math.max(4.5, 9 / k)
    ctx.font = `600 ${fs}px ui-monospace, Menlo, Consolas, monospace`
    const w = Math.max(...lines.map((s) => ctx.measureText(s).width))
    const pad = fs * 0.4
    ctx.fillStyle = 'rgba(0,0,0,0.7)'
    ctx.fillRect(2, 2, w + 2 * pad, lines.length * fs * 1.15 + 2 * pad)
    ctx.fillStyle = '#e8ecf4'
    ctx.textBaseline = 'top'
    lines.forEach((s, i) => ctx.fillText(s, 2 + pad, 2 + pad + i * fs * 1.15))
  }

  // ---- dock button + popover
  let listEl = null
  let listAge = 0
  const btn = h('button.btn.ghost.icon', { title: 'Debug overlays (`)', 'aria-label': 'Debug overlays' })
  btn.innerHTML = ICON_BUG
  const sync = () => { btn.classList.toggle('on', opts.on); player.repaint?.() }
  btn.addEventListener('click', (e) => { menu(); if (e.detail) btn.blur() })

  function renderNear(m) {
    if (!listEl) return
    const cur = cursorLevel(lastView)
    if (!m || !cur) { listEl.replaceChildren(h('div.muted', 'No level running')); return }
    const near = lastLemmings
      .map((l) => ({ l, d: Math.hypot(Math.max(l.box.x - cur.x, 0, cur.x - (l.box.x + l.box.w)), Math.max(l.box.y - cur.y, 0, cur.y - (l.box.y + l.box.h))) }))
      .filter((e) => e.d <= 16)
      .sort((a, b) => a.d - b.d)
      .slice(0, 6)
    if (!near.length) { listEl.replaceChildren(h('div.muted', { style: { fontSize: '11.5px' } }, `No lemming near the cursor (${cur.x}, ${cur.y})`)); return }
    listEl.replaceChildren(...near.map(({ l }) => h('div', { style: { fontSize: '11.5px', fontFamily: 'ui-monospace, Menlo, monospace', padding: '2px 0' } },
      `#${l.index} ${l.name} (${l.state}) ${l.dir > 0 ? '→' : '←'} at ${l.x},${l.y}`,
      abilityNames(l.flags).length ? h('span.muted', ` · ${abilityNames(l.flags).join(', ')}`) : null)))
  }

  function menu() {
    const master = h('input', { type: 'checkbox', checked: opts.on })
    master.onchange = () => { opts.on = master.checked; save(); sync() }
    const items = OPTIONS.map(([key, text, hint]) => {
      const cb = h('input', { type: 'checkbox', checked: opts[key] })
      cb.onchange = () => { opts[key] = cb.checked; if (!opts.on && cb.checked) { opts.on = true; master.checked = true } save(); sync() }
      return h('label.menu-item', { title: hint }, cb, text)
    })
    const tint = h('div.seg', Object.keys(TINTS).map((name) => {
      const b = h('button', { 'aria-pressed': String(opts.tint === name), title: `${name} tint` }, name[0].toUpperCase() + name.slice(1))
      b.onclick = () => { opts.tint = name; terrain = null; save(); for (const x of b.parentNode.children) x.setAttribute('aria-pressed', String(x === b)); sync() }
      return b
    }))
    listEl = h('div', { style: { padding: '2px 10px 6px', maxWidth: '300px' } })
    renderNear(machine())
    popover(btn, h('div', { style: { minWidth: 'min(280px, calc(100vw - 32px))' } },
      h('div.menu-label', 'Debug overlays'),
      h('label.menu-item', master, 'Show overlays', h('span.hint', '` key')),
      h('div.menu-sep'),
      items,
      h('div.form-row', h('span', 'Terrain tint'), tint),
      h('div.menu-sep'),
      h('div.menu-label', 'Lemmings near the cursor'),
      listEl), { align: 'end', onClose: () => { listEl = null } })
  }

  player.addDockItem(btn)
  const removePainter = player.addPainter(paint)
  const removeHotkey = player.addHotkey?.({
    id: 'debug-overlay',
    code: 'Backquote',
    keyLabel: '`',
    label: 'Debug overlays on / off',
    when: () => !!machine(),
    down: () => { opts.on = !opts.on; save(); sync() },
  })
  player.addHelpSection?.(['Debug overlays', [
    ['`', 'Show / hide the overlays (dock: bug button for the layers)'],
    ['Tint', 'Solid terrain (PMASK, what the lemmings test; colour in the menu)'],
    ['Hatched', 'Steel cells; dashed: attractor zones'],
    ['Boxes', 'Triggers: green exit, blue water, cyan ice, orange launchers, red traps, turquoise teleporters, yellow switches'],
    ['Lemmings', 'Yellow: skill state, cyan: internal state, red: dying; dot = the feet pixel'],
  ]])
  sync()

  return () => {
    removePainter?.()
    removeHotkey?.()
    btn.remove()
    player.repaint?.()
  }
}
