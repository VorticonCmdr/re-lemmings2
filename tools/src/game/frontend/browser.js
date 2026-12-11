/**
 * The whole game in the browser from the title screen (tools/game/index.html without ?level=N):
 * frontend/index.js createFrontend - L2.RKO's ColdStart, the .GAL menus through the JS GAL
 * runtime, the levels through l2/mainloop.js - stepped in real time, the canvas mouse and keyboard
 * mapped to the INT 33h driver / INT 09h, the VGA model shown after every step. SAVE.DAT (and
 * L2.INI, written after the preferences screen - a port extension) persist in localStorage.
 *
 * Pacing: the timer ISR ticks at the retrace rate (TIMER_HZ); a menu step is one tick (GAL waits
 * for every vertical blank), a level step is MainLoop's 4 ticks.
 */
import { TIMER_HZ, MIN_TICKS } from '../playcore.js'
import { createFileStore, fetchInto } from '../platform/files.js'
import { gamePaths, gameKey, storeSource } from '../../ui/gamesource.js'
import { createGameSound, getAudioContext } from '../platform/sound.js'
import { createFrontend } from './index.js'
import { localStorageStorage } from './storage.js'
import { formatIni, readPrefs } from './ini.js'

// every game file (4 MB; from ui/gamesource.js - loaded by the user, else the game/ folder): the
// frontend opens files synchronously from many places
const GAME_FILE = /\.(rko|dat|iff|gal|bin|voc|anm|ini)$/

const $ = (id) => document.getElementById(id)

/** the sound card choice as L2.INI keys (merged into the stored / shipped L2.INI at start) */
const SOUND_INI = {
  none: { SoundName: '', IntroName: '', FXName: '' },
  adlib: { SoundName: 'music\\adlib.bin', IntroName: 'music\\introad.bin', FXName: '' },
  // AdLib music + digitized effects: LoadSoundDrivers loads SBLAST.BIN and SBLAST.VOC's bank (EMS)
  sblast: { SoundName: 'music\\adlib.bin', IntroName: 'music\\introad.bin', FXName: 'music\\sblast.bin' },
}

export async function startFrontend({ scancodes }) {
  const canvas = $('play-canvas')
  const g = canvas.getContext('2d')
  const statusEl = $('play-status')
  const infoEl = $('play-info')
  const cardSel = $('play-card')
  for (const id of ['play-level', 'play-start', 'play-music', 'play-fx']) { const el = $(id); if (el) (el.closest('label') ?? el).hidden = true }
  $('play-help').textContent = 'The game from its title screen (L2.RKO ColdStart, the .GAL menus, the levels).\nMouse: as in the game. Keys go to the game (click the screen first).\nIn a level: F1-F8 skills, P pause, Esc restart, nuke = the nuke icon twice.\nSaves are kept in this browser (localStorage).\n\nA single level directly: ?level=N'
  const setStatus = (t, err = false) => { statusEl.textContent = t; statusEl.classList.toggle('error', err) }
  const saved = JSON.parse(localStorage.getItem('l2-sound') ?? '{}')
  cardSel.value = saved.card === 'adlib' || saved.card === 'sblast' ? saved.card : 'none'

  setStatus('loading game files...')
  const store = createFileStore()
  await fetchInto(store, gamePaths().map(gameKey).filter((k) => GAME_FILE.test(k)), storeSource.urlOf, storeSource.fetchFn)
  const storage = localStorageStorage()

  let fe = null
  let sound = null
  let audioCtx = null
  let running = false
  let acc = 0
  let last = 0
  const img = new ImageData(320, 200)
  const mouse = { x: 160, y: 100, buttons: 0, pressed: 0 }
  let keys = []

  /** L2.INI for this start: the stored (or shipped) one with the sound card's keys */
  function iniFor(card) {
    const base = storage.read('l2.ini') ?? store.readFile('l2.ini')
    const tmp = createFrontend({ readModule: store.readModule, readFile: (p) => (p.toLowerCase() === 'l2.ini' ? base : store.readFile(p)), gal: () => function* () { return { cf: 1 } } })
    tmp.step() // runs the setup up to the first menu: LoadIniFile parsed the file
    const prefs = readPrefs(tmp.m)
    Object.assign(prefs, SOUND_INI[card] ?? SOUND_INI.none)
    if (card !== 'none') { if (prefs.Music === 0 || prefs.Music === -1) prefs.Music = 1; if (prefs.SoundFX === 0 || prefs.SoundFX === -1) prefs.SoundFX = 1 }
    return formatIni(prefs)
  }

  async function start() {
    running = false
    sound?.stop(); sound?.close(); sound = null
    const card = cardSel.value
    localStorage.setItem('l2-sound', JSON.stringify({ ...saved, card }))
    try {
      if (card !== 'none') {
        audioCtx ??= getAudioContext()
        await audioCtx.resume()
        sound = await createGameSound({ audioCtx, card, file: (k) => store.files.get(k) })
      }
      const ini = iniFor(card)
      const view = {
        read: (n) => (n.toLowerCase() === 'l2.ini' ? ini : storage.read(n)),
        write: (n, b) => storage.write(n, b),
        has: (n) => n.toLowerCase() === 'l2.ini' || storage.has(n),
      }
      const f = createFrontend({ readModule: store.readModule, readFile: store.readFile, storage: view, persistPrefs: true, ems: card === 'sblast' })
      fe = f
      window.l2game = { f, fe: f.fe } // debugging / scripted browser tests
    } catch (err) {
      setStatus(`start failed: ${err.message}`, true)
      console.error(err)
      return
    }
    setStatus('')
    running = true
    acc = 0
    last = performance.now()
    canvas.focus()
    requestAnimationFrame(loop)
  }

  const draw = () => { img.data.set(fe.image().data); g.putImageData(img, 0, 0) }

  let lastMode = ''
  function loop(now) {
    if (!running) return
    acc += ((now - last) / 1000) * TIMER_HZ
    last = now
    if (acc > 12) acc = 12
    let ran = 0
    for (;;) {
      const need = fe.mode === 'level' ? MIN_TICKS : 1
      if (acc < need || ran >= 8) break
      const input = { mouse: { x: mouse.x, y: mouse.y, buttons: mouse.buttons | mouse.pressed }, keys, ticks: MIN_TICKS }
      mouse.pressed = 0
      keys = []
      let r
      try {
        r = fe.step(input)
      } catch (err) {
        running = false
        setStatus(`stopped: ${err.constructor.name}: ${err.message}`, true)
        console.error(err)
        draw()
        return
      }
      acc -= need
      ran++
      if (sound) sound.consume(fe.fe.driverLog)
      fe.fe.driverLog.length = 0
      if (r.done) {
        running = false
        draw()
        setStatus('the game has exited (Exit) - press Start to run it again')
        return
      }
    }
    if (ran) draw()
    const mode = fe.mode === 'level' ? `level ${fe.fe.level?.level ?? ''}` : fe.mode
    if (mode !== lastMode) {
      lastMode = mode
      infoEl.textContent = `mode: ${fe.mode}${fe.mode === 'level' ? '' : ''}\n${fe.fe.events.filter((e) => !e.startsWith('print')).slice(-6).join('\n')}`
    }
    requestAnimationFrame(loop)
  }

  const toScreen = (e) => {
    const r = canvas.getBoundingClientRect()
    mouse.x = Math.min(320, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * 320)))
    mouse.y = Math.min(200, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * 200)))
  }
  window.addEventListener('mousemove', (e) => { if (running) toScreen(e) })
  canvas.addEventListener('mousedown', (e) => {
    e.preventDefault()
    canvas.focus()
    toScreen(e)
    const b = e.button === 0 ? 1 : e.button === 2 ? 2 : 0
    mouse.buttons |= b
    mouse.pressed |= b
  })
  window.addEventListener('mouseup', (e) => { mouse.buttons &= ~(e.button === 0 ? 1 : e.button === 2 ? 2 : 0) })
  canvas.addEventListener('contextmenu', (e) => e.preventDefault())
  canvas.addEventListener('keydown', (e) => {
    const sc = scancodes[e.code]
    if (sc === undefined || !running) return
    e.preventDefault()
    if (!e.repeat) keys.push(sc)
  })
  canvas.addEventListener('keyup', (e) => { const sc = scancodes[e.code]; if (sc !== undefined && running) { e.preventDefault(); keys.push(sc | 0x80) } })
  document.addEventListener('visibilitychange', () => {
    if (!audioCtx) return
    if (document.hidden) audioCtx.suspend()
    else if (running) audioCtx.resume()
  })

  const btn = $('play-start')
  const restart = document.createElement('button')
  restart.textContent = 'Start'
  btn.parentNode.insertBefore(restart, btn)
  restart.onclick = start
  cardSel.addEventListener('change', start)
  await start()
}
