/**
 * The player around the game screen (tools/game/index.html), shared by the title-screen game
 * (frontend/browser.js) and the single-level mode (play.js):
 *
 *  - the 320x200 screen scaled to the window: fit or integer steps, 4:3 (as a CRT showed mode
 *    13h) or square pixels, sharp (integer upscale + bilinear), pixelated or smooth filtering,
 *    optional scanlines;
 *  - input: pointer -> the game's mouse (window-wide, so pushing past the screen edge reaches the
 *    edge-scroll position; optional pointer lock), keys -> PC scan codes whenever the game is
 *    running and the page is not using them (no click on the screen needed);
 *  - a dock: pause / restart, what is running, counters, volume, sound card, display options,
 *    screenshot, fullscreen, an info drawer, the keyboard reference;
 *  - port-level pause (button, or when the tab goes to the background), overlays.
 *
 * DOM only; the game loop stays in the callers.
 */
import { h, icon, toast, popover, modal, shortcutsTable, downloadBlob, isTyping } from '../ui/kit.js'

const KEY = 'l2-port-settings'
export const DEFAULT_SETTINGS = Object.freeze({
  scale: 'fit', // 'fit' | 'integer'
  aspect: '4:3', // '4:3' | '16:10'
  filter: 'sharp', // 'sharp' | 'pixel' | 'smooth'
  scanlines: false,
  speed: 1,
  volume: 0.8,
  muted: false,
  card: 'adlib', // 'none' | 'adlib' | 'sblast'
  music: true,
  fx: true,
  pauseInBackground: true,
  lockMouse: false,
})

export function loadSettings() {
  let s = {}
  try { s = JSON.parse(localStorage.getItem(KEY) ?? '{}') } catch { /* defaults */ }
  if (!localStorage.getItem(KEY)) {
    // the earlier pages kept only the sound choice
    try { const old = JSON.parse(localStorage.getItem('l2-sound') ?? '{}'); if (old.card) s.card = old.card; if (old.music !== undefined) s.music = old.music; if (old.fx !== undefined) s.fx = old.fx } catch { /* none */ }
  }
  return { ...DEFAULT_SETTINGS, ...s }
}

const SOUND_LABELS = { none: 'No sound', adlib: 'AdLib', sblast: 'Sound Blaster' }

/**
 * @param {HTMLElement} container
 * @param {object} o
 * @param {'game'|'level'} o.mode
 * @param {() => void} [o.onRestart]
 * @param {(key: string, settings: object) => void} [o.onSettings]  after a setting changed
 * @param {Array} [o.helpExtra]  more rows for the keyboard reference
 */
export function createPlayer(container, { mode = 'game', onRestart, onSettings } = {}) {
  const settings = loadSettings()
  const save = () => localStorage.setItem(KEY, JSON.stringify(settings))

  // ---- DOM
  const canvas = h('canvas', { width: 320, height: 200, tabindex: 0, 'aria-label': 'Game screen' })
  const ctx = canvas.getContext('2d', { alpha: false })
  const scan = h('div.scanlines')
  // drawings over the game (debug overlays): same pixel size as `canvas`, cleared every paint
  const fx = h('canvas.fx', { width: 320, height: 200, 'aria-hidden': 'true' })
  const fxCtx = fx.getContext('2d')
  const painters = new Set()
  const screen = h('div.screen', canvas, fx, scan)
  const stage = h('div.stage', screen)
  const drawer = h('aside.drawer', { hidden: localStorage.getItem('l2-port-drawer') !== '1' })
  const playerMain = h('div.player-main', stage, drawer)
  const nowTitle = h('b', 'Lemmings 2')
  const nowSub = h('span', '')
  const counters = h('div.counter')
  const btn = (name, title, onClick) => {
    const b = h('button.btn.ghost.icon', { title, 'aria-label': title }, icon(name))
    b.addEventListener('click', (e) => { onClick(e, b); if (e.detail) b.blur() })
    return b
  }
  const pauseBtn = btn('pause', 'Pause', () => setPaused(!state.paused, 'user'))
  const restartBtn = btn('restart', mode === 'level' ? 'Restart level' : 'Restart game', () => api.onRestart?.())
  const muteBtn = btn(settings.muted ? 'mute' : 'volume', 'Mute', () => { settings.muted = !settings.muted; applyVolume(); save() })
  const vol = h('input.vol', { type: 'range', min: 0, max: 1, step: 0.01, value: settings.volume, 'aria-label': 'Volume' })
  vol.addEventListener('input', () => { settings.volume = Number(vol.value); settings.muted = false; applyVolume(); save() })
  vol.addEventListener('change', () => vol.blur())
  const soundBtn = h('button.btn.ghost', { title: 'Sound card' }, icon('music'), h('span', SOUND_LABELS[settings.card]))
  soundBtn.addEventListener('click', (e) => { soundMenu(soundBtn); if (e.detail) soundBtn.blur() })
  const displayBtn = btn('display', 'Display & speed', (e, b) => displayMenu(b))
  const shotBtn = btn('camera', 'Screenshot', () => screenshot())
  const fsBtn = btn('fullscreen', 'Fullscreen (F11)', () => toggleFullscreen())
  const infoBtn = btn('info', 'Info panel', () => { drawer.hidden = !drawer.hidden; localStorage.setItem('l2-port-drawer', drawer.hidden ? '0' : '1'); infoBtn.classList.toggle('on', !drawer.hidden); layout() })
  infoBtn.classList.toggle('on', !drawer.hidden)
  const helpBtn = btn('help', 'Controls', () => showHelp())
  // compact (phones, narrow windows): the items marked .opt move into the "more" popover
  const moreBtn = btn('more', 'More', (e, b) => moreMenu(b))
  moreBtn.replaceChildren(moreIcon())
  moreBtn.classList.add('more-btn')
  vol.classList.add('opt')
  soundBtn.classList.add('opt')
  for (const b of [displayBtn, shotBtn, infoBtn, helpBtn]) b.classList.add('opt')
  const dock = h('div.dock',
    h('div.grp', pauseBtn, restartBtn),
    h('div.now', nowTitle, nowSub),
    h('div.spacer'),
    counters,
    h('div.grp', muteBtn, vol),
    h('div.vsep.opt'),
    soundBtn,
    h('div.grp', displayBtn, shotBtn, fsBtn),
    h('div.vsep.opt'),
    h('div.grp', infoBtn, helpBtn, moreBtn))
  const extraGrp = h('div.grp.opt.extra')
  const extraSep = h('div.vsep.opt', { hidden: true })
  dock.insertBefore(extraSep, counters)
  dock.insertBefore(extraGrp, extraSep)
  // portrait phones: a hint to turn the device (CSS decides when it shows)
  const rotateHint = h('div.rotate-hint', { hidden: sessionStorage.getItem('l2-rotate-hint') === '0' },
    h('span.rot-icon', icon('display')), h('span', 'Turn your device sideways for a bigger picture'),
    h('button.btn.ghost.icon.sm', { title: 'Dismiss', 'aria-label': 'Dismiss', on: { click: () => { rotateHint.hidden = true; sessionStorage.setItem('l2-rotate-hint', '0') } } }, icon('close')))
  stage.append(rotateHint)
  const root = h('div.player', playerMain, dock)
  container.replaceChildren(root)
  const app = document.getElementById('app')
  const displayItems = []
  let pop = null // the dock popover that is open (display / more)

  // ---- state
  const state = { running: false, paused: false, pauseReason: null, overlay: null, audioCtx: null, sound: null, last: null }
  const mouse = { x: 160, y: 100, buttons: 0, pressed: 0 }
  let keys = []

  // ---- layout / presentation
  const src = new OffscreenCanvas(320, 200)
  const srcCtx = src.getContext('2d')
  const img = new ImageData(320, 200)
  const COMPACT_W = 880
  let compact = null
  function layout() {
    const c = root.clientWidth > 0 && root.clientWidth < COMPACT_W
    if (c !== compact) { compact = c; root.classList.toggle('compact', c) }
    const pad = compact ? 4 : 16
    const w = stage.clientWidth - pad * 2
    const hh = stage.clientHeight - pad * 2
    if (w <= 0 || hh <= 0) return
    const baseH = settings.aspect === '4:3' ? 240 : 200
    let dw
    let dh
    if (settings.scale === 'integer') {
      const k = Math.max(1, Math.floor(Math.min(w / 320, hh / baseH)))
      dw = 320 * k
      dh = baseH * k
    } else {
      const ar = 320 / baseH
      dw = Math.min(w, hh * ar)
      dh = dw / ar
    }
    dw = Math.round(dw)
    dh = Math.round(dh)
    screen.style.width = `${dw}px`
    screen.style.height = `${dh}px`
    screen.style.setProperty('--line', `${dh / 200}px`)
    scan.hidden = !settings.scanlines
    const dpr = devicePixelRatio || 1
    const k = settings.filter === 'sharp' ? Math.max(1, Math.min(8, Math.ceil((dh * dpr) / 200))) : 1
    if (canvas.width !== 320 * k) { canvas.width = 320 * k; canvas.height = 200 * k }
    const fk = Math.max(1, Math.min(8, Math.ceil((dh * dpr) / 200)))
    if (fx.width !== 320 * fk) { fx.width = 320 * fk; fx.height = 200 * fk }
    canvas.className = settings.filter
    paint()
  }
  new ResizeObserver(layout).observe(stage)
  addEventListener('resize', layout)

  function paintFx() {
    fxCtx.setTransform(1, 0, 0, 1, 0, 0)
    fxCtx.clearRect(0, 0, fx.width, fx.height)
    if (!painters.size) return
    const k = fx.width / 320
    for (const fn of painters) { fxCtx.save(); fxCtx.setTransform(k, 0, 0, k, 0, 0); try { fn(fxCtx, k) } catch (err) { console.error(err) } fxCtx.restore() }
  }
  function paint() {
    paintFx()
    if (!state.last) return
    img.data.set(state.last)
    if (canvas.width === 320) { ctx.putImageData(img, 0, 0); return }
    srcCtx.putImageData(img, 0, 0)
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height)
  }

  /** shows a frame: {data} or a Uint8ClampedArray of 320*200*4 */
  function present(frame) {
    state.last = frame.data ?? frame
    paint()
  }

  // ---- input
  const active = () => state.running && !state.paused && !state.overlay && !document.querySelector('.modal-backdrop, .popover')
  const toScreen = (e) => {
    const r = canvas.getBoundingClientRect()
    if (document.pointerLockElement === canvas) {
      mouse.x = Math.max(0, Math.min(320, mouse.x + (e.movementX * 320) / r.width))
      mouse.y = Math.max(0, Math.min(200, mouse.y + (e.movementY * 200) / r.height))
      return
    }
    mouse.x = Math.min(320, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * 320)))
    mouse.y = Math.min(200, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * 200)))
  }
  const btnBit = (b) => (b === 0 ? 1 : b === 2 ? 2 : 0)
  // touch.js handles touch pointers itself (taps, long presses, two-finger scrolling)
  let touchClaimed = false
  const ignored = (e) => touchClaimed && e.pointerType === 'touch'
  // window-wide, so that pushing past the screen edge reaches the edge (edge scrolling)
  addEventListener('pointermove', (e) => { if (!ignored(e) && state.running && !state.overlay && (e.target === canvas || !e.target.closest?.('.dock, .drawer, .appbar, .popover, .modal-backdrop'))) toScreen(e) })
  canvas.addEventListener('pointerdown', (e) => {
    if (ignored(e) || !active()) return
    e.preventDefault()
    if (settings.lockMouse && document.pointerLockElement !== canvas) canvas.requestPointerLock?.()
    toScreen(e)
    const b = btnBit(e.button)
    mouse.buttons |= b
    mouse.pressed |= b // a click shorter than a game frame still reaches the game
  })
  addEventListener('pointerup', (e) => { if (!ignored(e)) mouse.buttons &= ~btnBit(e.button) })
  canvas.addEventListener('contextmenu', (e) => e.preventDefault())

  let scancodes = {}
  /** KeyboardEvent -> scan code (keymap.js may replace it: remapping, keyboard layouts) */
  let keyFilter = (e) => scancodes[e.code]
  /**
   * page hotkeys, checked before the game's keys: {id?, code, label, keyLabel?, down(e), up(e), when?()}.
   * `id` (optional, stable) lets keymap.js keep a rebinding; `defaultCode` is set to the first code.
   */
  const hotkeys = []
  const hotkeyListeners = new Set()
  /** KeyboardEvent.code -> what the key is called (keymap.js knows the keyboard layout) */
  let keyLabel = (code) => code.replace(/^Key|^Digit/, '').replace(/^Arrow/, '').replace('Escape', 'Esc')
  const hotkeyFor = (e) => hotkeys.find((k) => k.code === e.code && (!k.when || k.when()))
  const ownsKey = (e) => {
    if (!active() || e.metaKey || e.ctrlKey || e.altKey) return false
    if (isTyping(e.target)) return false
    if (e.target !== document.body && e.target !== canvas && e.target.closest?.('.dock, .drawer, .appbar') && document.activeElement === e.target && e.target.matches(':focus-visible')) return false
    return keyFilter(e) !== undefined
  }
  const heldHotkeys = new Map()
  addEventListener('keydown', (e) => {
    if (e.code === 'F11' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); toggleFullscreen(); return }
    const hk = !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target) && state.running && !document.querySelector('.modal-backdrop, .popover') ? hotkeyFor(e) : null
    if (hk) {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) { heldHotkeys.set(e.code, hk); hk.down?.(e) }
      return
    }
    if (!ownsKey(e)) return
    e.preventDefault()
    e.stopPropagation()
    if (!e.repeat) keys.push(keyFilter(e))
  }, true)
  addEventListener('keyup', (e) => {
    const hk = heldHotkeys.get(e.code)
    if (hk) { heldHotkeys.delete(e.code); e.preventDefault(); hk.up?.(e); return }
    const sc = keyFilter(e)
    if (!state.running || sc === undefined || isTyping(e.target)) return
    if (active()) e.preventDefault()
    keys.push(sc | 0x80) // always: no key stays held in the game
  }, true)
  addEventListener('blur', () => { for (const hk of heldHotkeys.values()) hk.up?.(); heldHotkeys.clear() })
  let holdSpeed = 0
  let steps = 0

  let chars = []
  const frameHooks = new Set()
  /** the input since the last call: {mouse: {x, y, buttons}, keys, chars} (screen pixels) */
  function takeInput() {
    for (const fn of frameHooks) { try { fn() } catch (err) { console.error(err) } }
    const r = { mouse: { x: mouse.x, y: mouse.y, buttons: mouse.buttons | mouse.pressed }, keys, chars }
    mouse.pressed = 0
    keys = []
    chars = []
    return r
  }

  // ---- pause / background
  function setPaused(p, reason = 'user') {
    if (!state.running && p) return
    if (state.paused === p) return
    state.paused = p
    state.pauseReason = p ? reason : null
    pauseBtn.replaceChildren(icon(p ? 'play' : 'pause'))
    pauseBtn.title = p ? 'Resume' : 'Pause'
    screen.classList.toggle('playing', state.running && !p)
    if (p) {
      mouse.buttons = 0
      if (document.pointerLockElement) document.exitPointerLock()
      state.audioCtx?.suspend()
      overlay(h('div.ov-card',
        h('button.big-play', { title: 'Resume', 'aria-label': 'Resume', on: { click: () => setPaused(false) } }, icon('play')),
        h('h2', 'Paused'),
        h('p', reason === 'background' ? 'The game paused while the page was in the background.' : 'The game is frozen; nothing moves until you resume.'),
        h('p.fine', 'Click or press Space to continue')), { pause: true })
    } else {
      if (state.overlay?.pause) overlay(null)
      state.audioCtx?.resume()
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && settings.pauseInBackground && state.running && !state.paused) setPaused(true, 'background')
    else if (document.hidden) state.audioCtx?.suspend()
    else if (state.running && !state.paused) state.audioCtx?.resume()
  })
  addEventListener('blur', () => { mouse.buttons = 0 })

  // ---- overlay
  function overlay(content, { pause = false, onKey } = {}) {
    state.overlay?.el.remove()
    state.overlay = null
    if (!content) { screen.classList.toggle('playing', state.running && !state.paused); return }
    const el = h('div.overlay', content)
    if (pause) el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('.ov-card') && !e.target.closest('button')) setPaused(false) })
    stage.append(el)
    state.overlay = { el, pause, onKey }
    screen.classList.remove('playing')
  }
  addEventListener('keydown', (e) => {
    const ov = state.overlay
    if (!ov || document.querySelector('.modal-backdrop, .popover') || isTyping(e.target)) return
    if (ov.pause && (e.key === ' ' || e.key === 'Enter' || e.key === 'Escape')) { e.preventDefault(); setPaused(false) }
    else ov.onKey?.(e)
  })

  // ---- sound
  function applyVolume() {
    muteBtn.replaceChildren(icon(settings.muted || settings.volume === 0 ? 'mute' : 'volume'))
    muteBtn.title = settings.muted ? 'Unmute' : 'Mute'
    vol.value = settings.muted ? 0 : settings.volume
    state.sound?.setVolume?.(settings.muted ? 0 : settings.volume)
  }
  function setAudio(audioCtx, sound) {
    state.audioCtx = audioCtx
    state.sound = sound
    applyVolume()
  }

  function soundMenu(anchor) {
    const radio = (id) => {
      const b = h('button.menu-item', { role: 'menuitemradio', 'aria-checked': String(settings.card === id) },
        h('span', { style: { width: '16px', display: 'grid', placeItems: 'center', color: 'var(--accent)' } }, settings.card === id ? '●' : ''), SOUND_LABELS[id],
        h('span.hint', id === 'adlib' ? 'music + synth effects' : id === 'sblast' ? 'music + sampled effects' : ''))
      b.onclick = () => { pop?.close(); if (settings.card === id) return; settings.card = id; save(); soundBtn.querySelector('span').textContent = SOUND_LABELS[id]; api.onSettings?.('card', settings) }
      return b
    }
    const toggle = (key, label) => {
      const cb = h('input', { type: 'checkbox', checked: settings[key] })
      cb.onchange = () => { settings[key] = cb.checked; save(); api.onSettings?.(key, settings) }
      return h('label.menu-item', cb, label)
    }
    const pop = popover(anchor, [
      h('div.menu-label', 'Sound card'),
      radio('adlib'), radio('sblast'), radio('none'),
      mode === 'level' ? [h('div.menu-sep'), toggle('music', 'Music'), toggle('fx', 'Sound effects')] : null,
      h('div.menu-sep'),
      h('div', { style: { padding: '4px 10px 6px', color: 'var(--text-3)', fontSize: '11.5px', maxWidth: '270px' } }, mode === 'level' ? 'A change restarts the level.' : 'As in the original\'s setup: a new card takes effect when the game restarts. Music and effects can be switched in the game\'s own Prefs screen.'),
    ], { align: 'end' })
  }

  function displayMenu(anchor) {
    const seg = (key, opts) => h('div.seg', opts.map(([v, label]) => {
      const b = h('button', { 'aria-pressed': String(settings[key] === v) }, label)
      b.onclick = () => { settings[key] = v; save(); for (const x of b.parentNode.children) x.setAttribute('aria-pressed', String(x === b)); layout(); api.onSettings?.(key, settings) }
      return b
    }))
    const check = (key, label, hint) => {
      const cb = h('input', { type: 'checkbox', checked: settings[key] })
      cb.onchange = () => { settings[key] = cb.checked; save(); layout(); api.onSettings?.(key, settings) }
      return h('label.menu-item', { title: hint ?? '' }, cb, label)
    }
    pop = popover(anchor, h('div', { style: { minWidth: 'min(300px, calc(100vw - 32px))' } },
      h('div.menu-label', 'Display'),
      h('div.form-row', h('span', 'Size'), seg('scale', [['fit', 'Fit window'], ['integer', 'Integer']])),
      h('div.form-row', h('span', 'Pixels'), seg('aspect', [['4:3', '4:3 (CRT)'], ['16:10', 'Square']])),
      h('div.form-row', h('span', 'Filter'), seg('filter', [['sharp', 'Sharp'], ['pixel', 'Pixel'], ['smooth', 'Smooth']])),
      check('scanlines', 'Scanlines'),
      h('div.menu-sep'),
      h('div.menu-label', 'Play'),
      h('div.form-row', h('span', 'Game speed'), seg('speed', [[1, '1×'], [2, '2×'], [4, '4×'], [8, '8×']])),
      check('pauseInBackground', 'Pause when the tab is hidden'),
      check('lockMouse', 'Capture the mouse (pointer lock)', 'The pointer stays in the game: better edge scrolling. Esc releases it.'),
      displayItems.length ? [h('div.menu-sep'), displayItems.map(menuItem)] : null), { align: 'end' })
  }
  /** {label, icon?, hint?, run()} -> a popover menu button (closes the open popover first) */
  function menuItem(it) {
    const b = h('button.menu-item', it.icon ? icon(it.icon) : null, it.label, it.hint ? h('span.hint', it.hint) : null)
    b.onclick = () => { pop?.close(); pop = null; it.run() }
    return b
  }

  // the "more" popover (compact layout): what the dock had no room for
  function moreMenu(anchor) {
    const shortLandscape = matchMedia('(max-height: 500px) and (orientation: landscape)').matches
    const extras = h('div.more-extra')
    const moved = [...extraGrp.children]
    extras.append(...moved)
    const v = h('input.vol', { type: 'range', min: 0, max: 1, step: 0.01, value: settings.muted ? 0 : settings.volume, 'aria-label': 'Volume', style: { width: '100%' } })
    v.addEventListener('input', () => { settings.volume = Number(v.value); settings.muted = false; applyVolume(); save() })
    const items = [
      { label: 'Sound card', icon: 'music', hint: SOUND_LABELS[settings.card], run: () => soundMenu(anchor) },
      { label: 'Display & speed', icon: 'display', run: () => displayMenu(anchor) },
      ...displayItems,
      { label: 'Screenshot', icon: 'camera', run: () => screenshot() },
      { label: drawer.hidden ? 'Show info panel' : 'Hide info panel', icon: 'info', run: () => infoBtn.click() },
      { label: 'Controls', icon: 'help', run: () => showHelp() },
    ]
    // the app bar is hidden on short landscape screens: its links live here then
    const page = shortLandscape ? [...document.querySelectorAll('#modes a, #appbar-right a')].map((a) => {
      const c = a.cloneNode(true)
      c.className = 'menu-item'
      return c
    }) : []
    if (shortLandscape && window.l2pick) page.unshift(menuItem({ label: 'Choose a level', icon: 'list', run: () => window.l2pick() }))
    if (shortLandscape && window.l2viewPick) page.unshift(menuItem({ label: 'Choose a level', icon: 'list', run: () => window.l2viewPick() }))
    pop = popover(anchor, h('div.more-menu',
      h('div.form-row', icon(settings.muted ? 'mute' : 'volume'), v),
      moved.length ? extras : null,
      h('div.menu-sep'),
      items.map(menuItem),
      page.length ? [h('div.menu-sep'), h('div.menu-label', 'Page'), page] : null), {
      align: 'end',
      onClose: () => extraGrp.append(...extras.children),
    })
  }

  // ---- fullscreen, idle dock
  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen()
    else app.requestFullscreen?.().catch(() => toast('Fullscreen is not available here', { error: true }))
  }
  let idleTimer = 0
  const wake = () => {
    app.classList.remove('idle')
    clearTimeout(idleTimer)
    if (document.fullscreenElement) idleTimer = setTimeout(() => { if (state.running && !state.paused && !document.querySelector('.popover')) app.classList.add('idle') }, 2200)
  }
  document.addEventListener('fullscreenchange', () => {
    const fs = !!document.fullscreenElement
    app.classList.toggle('fs', fs)
    fsBtn.replaceChildren(icon(fs ? 'exitFullscreen' : 'fullscreen'))
    fsBtn.title = fs ? 'Exit fullscreen (F11)' : 'Fullscreen (F11)'
    wake()
    requestAnimationFrame(layout)
  })
  addEventListener('pointermove', wake)

  // ---- screenshot
  function screenshot() {
    if (!state.last) return
    const k = 4
    const hh = settings.aspect === '4:3' ? 240 * k : 200 * k
    const c = h('canvas', { width: 320 * k, height: hh })
    const g = c.getContext('2d')
    img.data.set(state.last)
    srcCtx.putImageData(img, 0, 0)
    g.imageSmoothingEnabled = settings.aspect === '4:3'
    // 4:3: integer-scale first, then the vertical 1.2 stretch with filtering (even rows)
    const t = new OffscreenCanvas(320 * k, 200 * k)
    const tg = t.getContext('2d')
    tg.imageSmoothingEnabled = false
    tg.drawImage(src, 0, 0, 320 * k, 200 * k)
    g.drawImage(t, 0, 0, 320 * k, hh)
    const d = new Date()
    const p2 = (n) => String(n).padStart(2, '0')
    const name = `lemmings2-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.png`
    c.toBlob((b) => { downloadBlob(b, name); toast(`Screenshot saved: ${name}`) })
  }

  // ---- help
  const helpSections = []
  /** the game's keys as the controls sheet shows them (keymap.js updates them after a rebinding) */
  const gameKeys = { skills: 'F1 … F8', prevNext: 'Z / X', fan: 'Space', pause: 'P', ff: 'Enter', restart: 'Esc', edge: 'S' }
  const hotkeyLabel = (k) => (k.keyLabel && (k.defaultCode === undefined || k.code === k.defaultCode) ? k.keyLabel : k.code ? keyLabel(k.code) : '–')
  function showHelp() {
    const g = gameKeys
    modal('Controls', shortcutsTable([
      ['In a level', [['Click', 'Choose a skill on the panel, then click a lemming'], [g.skills, 'Select skill 1 … 8'], [g.prevNext, 'Previous / next skill'], [g.fan, 'Fan (blow lemmings)'], [g.pause, 'Pause (the game\'s own)'], [g.ff, 'Fast forward'], [g.restart, 'Restart the level'], [g.edge, 'Toggle edge scrolling']]],
      ['Mouse', [['Edge', 'Push the pointer against a screen edge to scroll'], ['Click Click', 'Nuke: click the nuke icon twice'], ['Right-click', 'The right button, as in the game']]],
      ['This page', [['F11', 'Fullscreen'], ['Space', 'Resume when paused'], ['Esc', 'Close a menu or dialog'], ...hotkeys.filter((k) => k.label).map((k) => [hotkeyLabel(k), k.label])]],
      ...helpSections.filter((s) => s[1]?.length),
    ]), {})
  }

  // ---- info drawer
  function info(sections) {
    if (drawer.hidden) return
    drawer.replaceChildren(...sections.filter(Boolean).map(([title, body]) => h('section', h('h3', title), body)))
  }

  applyVolume()
  layout()

  const api = {
    onRestart,
    onSettings,
    settings,
    canvas,
    stage,
    present,
    takeInput,
    overlay,
    setAudio,
    setPaused,
    info,
    get infoOpen() { return !drawer.hidden },
    get paused() { return state.paused },
    /** the game is running (setRunning) */
    get running() { return state.running },
    /** the compact (phone / narrow window) dock is in use */
    get compact() { return !!compact },
    /** game speed multiplier: the setting, or a held fast-forward (holdSpeed) */
    get speed() { return holdSpeed || Number(settings.speed) || 1 },
    // ---- extension points (input/*.js, debug.js, replays)
    /** a held fast-forward: `speed` returns `mult` until holdSpeed(0) */
    holdSpeed(mult) { holdSpeed = mult || 0; app.classList.toggle('ff', !!holdSpeed) },
    /** frame step while paused: requestStep() queues one game frame; the loop calls consumeStep() */
    requestStep(n = 1) { steps += n },
    consumeStep() { if (steps > 0) { steps--; return true } return false },
    /** a page hotkey (before the game's keys): {code, label?, keyLabel?, down?(e), up?(e), when?()} -> remove() */
    addHotkey(hk) {
      hk.defaultCode ??= hk.code
      hotkeys.push(hk)
      for (const fn of hotkeyListeners) fn(hk)
      return () => { const i = hotkeys.indexOf(hk); if (i >= 0) hotkeys.splice(i, 1) }
    },
    /** the registered page hotkeys (live objects: a rebinding changes `code`) */
    get hotkeys() { return [...hotkeys] },
    /** fn(hk) for every hotkey, now and when added later -> remove() */
    onHotkeyAdded(fn) { hotkeyListeners.add(fn); for (const hk of hotkeys) fn(hk); return () => hotkeyListeners.delete(fn) },
    /** KeyboardEvent.code -> display name (layout-aware labels from keymap.js) */
    keyLabel: (code) => keyLabel(code),
    setKeyLabeler(fn) { keyLabel = fn ?? keyLabel },
    /** the game keys' labels in the controls sheet: {skills, prevNext, fan, pause, ff, restart, edge} */
    setGameKeyLabels(labels) { Object.assign(gameKeys, labels) },
    /** an entry for the display popover (and the compact "more" menu): {label, icon?, hint?, run()} */
    addDisplayItem(it) { displayItems.push(it); return () => { const i = displayItems.indexOf(it); if (i >= 0) displayItems.splice(i, 1) } },
    /** replaces KeyboardEvent -> scan code (default: the scancode table by e.code) */
    setKeyFilter(fn) { keyFilter = fn ?? ((e) => scancodes[e.code]) },
    get scancodes() { return scancodes },
    /** more sections for the controls sheet: [title, rows] */
    addHelpSection(section) { helpSections.push(section) },
    /** a button (or group) in the dock, before the counters */
    addDockItem(el) { extraGrp.append(el); extraSep.hidden = false; return el },
    /** a draw callback over the game in screen pixels (0..320 x 0..200): fn(ctx2d, scale) -> remove() */
    addPainter(fn) { painters.add(fn); paintFx(); return () => { painters.delete(fn); paintFx() } },
    repaint: () => paintFx(),
    /** input from other devices (touch, gamepad): screen pixels / button bits 1 = left, 2 = right */
    input: {
      get mouse() { return { x: mouse.x, y: mouse.y, buttons: mouse.buttons } },
      moveTo(x, y) { mouse.x = Math.max(0, Math.min(320, x)); mouse.y = Math.max(0, Math.min(200, y)) },
      press(bits) { mouse.buttons |= bits; mouse.pressed |= bits },
      release(bits) { mouse.buttons &= ~bits },
      key(scancode, down = true) { keys.push(down ? scancode : scancode | 0x80) },
      chars(bytes) { for (const c of bytes) chars.push(c & 0xff) },
      get active() { return active() },
      /** touch.js takes over touch pointers: the shell's own pointer handlers ignore them */
      claimTouch(on = true) { touchClaimed = on },
      /** fn() at the start of every takeInput (once per game frame), before the input is read -> remove() */
      onFrame(fn) { frameHooks.add(fn); return () => frameHooks.delete(fn) },
    },
    root,
    dock,
    /** the game is running (input goes to it) */
    setRunning(r) { state.running = r; if (!r) setPaused(false); screen.classList.toggle('playing', r && !state.paused && !state.overlay); if (!r && document.pointerLockElement) document.exitPointerLock() },
    setScancodes(map) { scancodes = map },
    /** changes a setting from outside the dock (kept, labels refreshed) */
    setSetting(key, value) { settings[key] = value; save(); soundBtn.querySelector('span').textContent = SOUND_LABELS[settings.card]; applyVolume(); layout() },
    setNow(title, sub = '') { nowTitle.textContent = title; nowSub.textContent = sub },
    setCounters(pairs) { counters.replaceChildren(...(pairs ?? []).map(([k, v]) => h('span', k, ' ', h('b', v)))) },
    screenshot,
    toggleFullscreen,
    showHelp,
    layout,
  }
  return api
}

function moreIcon() {
  const span = document.createElement('span')
  span.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="none" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>'
  return span.firstChild
}

/** a centred loading indicator in the stage */
export function loadingCard(text) {
  return h('div.ov-card', { style: { background: 'transparent', border: 0, boxShadow: 'none' } }, h('div.spinner', { style: { margin: '0 auto' } }), h('p', { style: { marginTop: '14px' } }, text))
}
