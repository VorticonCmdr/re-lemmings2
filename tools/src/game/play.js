/**
 * Playable level in the browser (tools/game/index.html, default mode): a level picker over all
 * LEVELS/*.DAT, then the original in-level loop (playcore.js -> l2/mainloop.js runFrame with the
 * full JS VGA) paced like the original, the canvas mouse and keyboard mapped to what the INT 33h
 * driver and INT 09h deliver, and the VGA model shown each frame (vga/image.js vgaToRgba).
 *
 * Timing: the timer ISR runs once per display frame (the PIT is calibrated to the retrace, 70.086
 * Hz); MainLoop runs its body once at least 4 ticks have passed (17.5 frames/s). Here real time
 * is converted to timer ticks with an accumulator, and every 4 accrued ticks run one runFrame.
 */
import { parseLevel } from '../lib/level.js'
import { STYLE_NAMES } from '../ui/manifest.js'
import { createPlaySession, TIMER_HZ, MIN_TICKS } from './playcore.js'
import { createFileStore, fetchInto, runWithFiles } from './platform/files.js'
import { createGameSound, getAudioContext, soundFiles, soundPoke } from './platform/sound.js'

// every game file the setup may open, by lower-case game-relative path
const URLS = new Map(
  Object.entries({
    ...import.meta.glob('/game/*.{RKO,DAT}', { query: '?url', import: 'default', eager: true }),
    ...import.meta.glob('/game/LEVELS/*.DAT', { query: '?url', import: 'default', eager: true }),
    ...import.meta.glob('/game/STYLES/*.DAT', { query: '?url', import: 'default', eager: true }),
    ...import.meta.glob('/game/MUSIC/{ADLIB.BIN,INTROAD.BIN,SBLAST.VOC}', { query: '?url', import: 'default', eager: true }),
  }).map(([p, url]) => [p.replace(/^\/game\//, '').toLowerCase(), url]),
)
const urlOf = (k) => URLS.get(k) ?? null
const LEVELS = [...URLS.keys()].filter((k) => /^levels\/level\d+\.dat$/.test(k)).sort()
const MODULES = ['AUTORUN', 'VGA', 'TEXT', 'LOAD', 'PROCESS', 'L2', 'BOBS256', 'GAL'].map((n) => `${n.toLowerCase()}.rko`)

/** KeyboardEvent.code -> PC make code (set 1); the game's hotkeys are F1-F8, Z, X, Space, P, Enter, Esc, S, Del */
const SCANCODES = {
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07, Digit7: 0x08, Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b,
  Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e, Tab: 0x0f,
  KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16, KeyI: 0x17, KeyO: 0x18, KeyP: 0x19,
  BracketLeft: 0x1a, BracketRight: 0x1b, Enter: 0x1c, NumpadEnter: 0x1c,
  KeyA: 0x1e, KeyS: 0x1f, KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23, KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26,
  Semicolon: 0x27, Quote: 0x28, Backquote: 0x29, Backslash: 0x2b,
  KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e, KeyV: 0x2f, KeyB: 0x30, KeyN: 0x31, KeyM: 0x32, Comma: 0x33, Period: 0x34, Slash: 0x35,
  Space: 0x39,
  F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e, F5: 0x3f, F6: 0x40, F7: 0x41, F8: 0x42, F9: 0x43, F10: 0x44,
  Home: 0x47, ArrowUp: 0x48, PageUp: 0x49, ArrowLeft: 0x4b, ArrowRight: 0x4d, End: 0x4f, ArrowDown: 0x50, PageDown: 0x51, Insert: 0x52, Delete: 0x53,
}

const $ = (id) => document.getElementById(id)

export async function startPlay() {
  // without ?level=N (or ?autostart): the whole game from the title screen (frontend/browser.js)
  const params = new URLSearchParams(location.search)
  if (!params.has('level') && !params.has('autostart')) {
    const { startFrontend } = await import('./frontend/browser.js')
    return startFrontend({ scancodes: SCANCODES })
  }
  const canvas = $('play-canvas')
  const g = canvas.getContext('2d')
  const statusEl = $('play-status')
  const infoEl = $('play-info')
  const select = $('play-level')
  const startBtn = $('play-start')
  const cardSel = $('play-card')
  const musicBox = $('play-music')
  const fxBox = $('play-fx')
  // sound settings (L2.INI's sound card / Music / SoundFX), kept across visits
  const saved = JSON.parse(localStorage.getItem('l2-sound') ?? '{}')
  if (saved.card) cardSel.value = saved.card
  if (saved.music !== undefined) musicBox.checked = saved.music
  if (saved.fx !== undefined) fxBox.checked = saved.fx
  const saveSound = () => localStorage.setItem('l2-sound', JSON.stringify({ card: cardSel.value, music: musicBox.checked, fx: fxBox.checked }))
  for (const el of [cardSel, musicBox, fxBox]) el.addEventListener('change', saveSound)
  const overlay = $('play-overlay')
  const store = createFileStore()
  const setStatus = (t, err = false) => { statusEl.textContent = t; statusEl.classList.toggle('error', err) }

  // ---- level list (names from the level files)
  setStatus('loading level list...')
  await fetchInto(store, [...LEVELS, ...MODULES], urlOf)
  const entries = LEVELS.map((k) => {
    const level = Number(k.match(/(\d+)\.dat$/)[1])
    let name = '?'
    let style = '?'
    try { const l = parseLevel(store.files.get(k)); name = l.name.trim(); style = STYLE_NAMES[l.style] ?? l.style } catch { /* listed anyway */ }
    return { level, name, style }
  })
  select.innerHTML = entries.map((e) => `<option value="${e.level}">${String(e.level).padStart(3, '0')} ${escapeHtml(e.name)} (${e.style})</option>`).join('')
  const want = Number(new URLSearchParams(location.search).get('level'))
  if (entries.some((e) => e.level === want)) select.value = String(want)
  setStatus('pick a level and press Start')

  // ---- state
  let session = null
  let sound = null
  let audioCtx = null
  let acc = 0
  let last = 0
  let running = false
  let fpsFrames = 0
  let fpsT = 0
  let fps = 0
  let workMs = 0
  const img = new ImageData(320, 200)
  const mouse = { x: 0xb8, y: 0x60, buttons: 0, pressed: 0 }
  let keys = []

  const draw = () => {
    img.data.set(session.image().data)
    g.putImageData(img, 0, 0)
  }

  async function start() {
    stop()
    overlay.hidden = true
    const level = Number(select.value)
    history.replaceState(null, '', `?level=${level}`)
    setStatus(`setting up level ${level}...`)
    try {
      const card = cardSel.value
      sound?.close()
      sound = null
      if (card !== 'none') {
        // the AudioContext must be created / resumed inside the click
        audioCtx ??= getAudioContext()
        const resumed = audioCtx.resume()
        await fetchInto(store, soundFiles(card), urlOf)
        await resumed
      }
      session = await runWithFiles(store, () => createPlaySession({
        readModule: store.readModule,
        readFile: store.readFile,
        level,
        // what LoadIniFile / LoadSoundDrivers leave behind for this card (they are not run)
        poke: soundPoke(card, { music: musicBox.checked, fx: fxBox.checked, voc: store.files.get('music/sblast.voc') }),
      }), urlOf)
      if (card !== 'none') sound = await createGameSound({ audioCtx, card, file: (k) => store.files.get(k) })
    } catch (err) {
      setStatus(`setup failed: ${err.message}`, true)
      console.error(err)
      return
    }
    window.l2play = { session, level, sound, audioCtx } // for debugging / scripted browser tests
    const e = entries.find((x) => x.level === level)
    setStatus(`LEVEL${String(level).padStart(3, '0')} ${e?.name ?? ''} (${e?.style ?? ''})`)
    draw()
    running = true
    acc = 0
    last = performance.now()
    fpsT = last
    canvas.focus()
    requestAnimationFrame(loop)
  }

  function stop() {
    running = false
    sound?.stop()
  }

  function finish(s) {
    stop()
    const st = s.stats()
    overlay.innerHTML = `<div><b>Level over</b><br>saved ${st.home} of ${st.lemmings} (released ${st.released})<br>time left ${st.time}<br><br><button id="play-again">Play again</button> <button id="play-pick">Choose level</button></div>`
    overlay.hidden = false
    $('play-again').onclick = start
    $('play-pick').onclick = () => { overlay.hidden = true; select.focus() }
  }

  function loop(now) {
    if (!running) return
    const s = session
    acc += ((now - last) / 1000) * TIMER_HZ
    last = now
    if (acc > 3 * MIN_TICKS) acc = 3 * MIN_TICKS // tab in the background / long stall: don't try to catch up
    // the original's body runs every 4 ticks when it is fast enough (TimerTick reset at its start,
    // later ticks count towards the next frame): one runFrame per 4 accrued ticks, the remainder
    // kept; at most two per display frame
    let ran = 0
    while (acc >= MIN_TICKS && ran < 2) {
      const t0 = performance.now()
      const input = { mouse: { x: mouse.x, y: mouse.y, buttons: mouse.buttons | mouse.pressed }, keys, ticks: MIN_TICKS }
      mouse.pressed = 0
      keys = []
      let r
      try {
        r = s.frame(input)
      } catch (err) {
        running = false
        setStatus(`stopped: ${err.constructor.name}: ${err.message}`, true)
        console.error(err)
        draw()
        return
      }
      acc = Math.max(0, acc - r.ticks)
      ran++
      if (sound) sound.consume(s.ctx.driverLog)
      else s.ctx.driverLog.length = 0
      workMs = workMs * 0.9 + (performance.now() - t0) * 0.1
      fpsFrames++
      if (r.exit === 'MLOut') { draw(); finish(s); return }
    }
    if (ran) draw()
    if (now - fpsT >= 1000) {
      fps = (fpsFrames * 1000) / (now - fpsT)
      fpsFrames = 0
      fpsT = now
      const st = s.stats()
      infoEl.textContent = [
        `game frames/s: ${fps.toFixed(1)} (original: ${(TIMER_HZ / MIN_TICKS).toFixed(1)})`,
        `JS per frame: ${workMs.toFixed(2)} ms`,
        `released ${st.released}  saved ${st.home}  of ${st.lemmings}`,
        `time ${st.time}`,
        sound?.errors.length ? `sound errors: ${sound.errors.slice(-3).join('; ')}` : '',
      ].filter(Boolean).join('\n')
    }
    requestAnimationFrame(loop)
  }

  // ---- input: canvas pixels -> INPUT units. The driver's range (InitMouseRange) is x 18h..158h,
  // y 8..0D0h: 321 x 201 positions for the 320 x 200 screen, the cursor's hot spot at screen
  // (x - 18h, y - 8). The extra last position is the edge MoveScreen scrolls at (cursor == 158h /
  // 0D0h), reached with the pointer at or beyond the canvas's right / bottom border.
  const toInput = (e) => {
    const r = canvas.getBoundingClientRect()
    const sx = Math.min(320, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * 320)))
    const sy = Math.min(200, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * 200)))
    mouse.x = sx + 0x18
    mouse.y = sy + 8
  }
  // tracked window-wide so that pushing past the canvas edge reaches the edge (edge scrolling)
  window.addEventListener('mousemove', (e) => { if (running) toInput(e) })
  canvas.addEventListener('mousedown', (e) => {
    e.preventDefault()
    canvas.focus()
    toInput(e)
    const b = e.button === 0 ? 1 : e.button === 2 ? 2 : 0
    mouse.buttons |= b
    mouse.pressed |= b // a click shorter than a game frame still reaches the game
  })
  window.addEventListener('mouseup', (e) => { mouse.buttons &= ~(e.button === 0 ? 1 : e.button === 2 ? 2 : 0) })
  canvas.addEventListener('contextmenu', (e) => e.preventDefault())
  canvas.addEventListener('keydown', (e) => {
    const sc = SCANCODES[e.code]
    if (sc === undefined || !running) return
    e.preventDefault()
    keys.push(sc)
  })
  canvas.addEventListener('keyup', (e) => { const sc = SCANCODES[e.code]; if (sc !== undefined && running) { e.preventDefault(); keys.push(sc | 0x80) } })

  // the timer ISR stops with the page: let the sound stop too instead of holding its last notes
  document.addEventListener('visibilitychange', () => {
    if (!audioCtx) return
    if (document.hidden) audioCtx.suspend()
    else if (running) audioCtx.resume()
  })

  startBtn.onclick = start
  select.ondblclick = start
  if (new URLSearchParams(location.search).has('autostart')) start()
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
}
