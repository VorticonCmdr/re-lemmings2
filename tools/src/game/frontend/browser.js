/**
 * The whole game in the browser from the title screen (tools/game/index.html without ?level=N):
 * frontend/index.js createFrontend - L2.RKO's ColdStart, the .GAL menus through the JS GAL
 * runtime, the levels through l2/mainloop.js - stepped in real time inside the player shell
 * (../shell.js: scaling, input, dock, pause). SAVE.DAT (and L2.INI, written after the
 * preferences screen - a port extension) persist in localStorage.
 *
 * Pacing: the timer ISR ticks at the retrace rate (TIMER_HZ); a menu step is one tick (GAL waits
 * for every vertical blank), a level step is MainLoop's 4 ticks. The shell's speed setting
 * multiplies real time (up to 8x; holding Tab in a level fast-forwards at 6x). Frame-step mode
 * (Comma / Period in a level) freezes the loop without the shell's pause card; Period advances one
 * game step (4 ticks).
 */
import { TIMER_HZ, MIN_TICKS } from '../playcore.js'
import { createFileStore, fetchInto } from '../platform/files.js'
import { gamePaths, gameKey, storeSource } from '../../ui/gamesource.js'
import { createGameSound, getAudioContext } from '../platform/sound.js'
import { parseLevel } from '../../lib/level.js'
import { h, icon, toast, confirmDialog, modal } from '../../ui/kit.js'
import { TRIBES } from '../../ui/names.js'
import { loadingCard } from '../shell.js'
import { createFrontend } from './index.js'
import { localStorageStorage } from './storage.js'
import { formatIni, readPrefs } from './ini.js'
import { savesPanel } from './saveui.js'

// every game file (4 MB; from ui/gamesource.js - loaded by the user, else the game/ folder): the
// frontend opens files synchronously from many places
const GAME_FILE = /\.(rko|dat|iff|gal|bin|voc|anm|ini)$/

/** the sound card choice as L2.INI keys (merged into the stored / shipped L2.INI at start) */
const SOUND_INI = {
  none: { SoundName: '', IntroName: '', FXName: '' },
  adlib: { SoundName: 'music\\adlib.bin', IntroName: 'music\\introad.bin', FXName: '' },
  // AdLib music + digitized effects: LoadSoundDrivers loads SBLAST.BIN and SBLAST.VOC's bank (EMS)
  sblast: { SoundName: 'music\\adlib.bin', IntroName: 'music\\introad.bin', FXName: 'music\\sblast.bin' },
}
const CARDS = [['adlib', 'AdLib'], ['sblast', 'Sound Blaster'], ['none', 'No sound']]

const MODE_NAMES = { gal: 'Menus', level: 'In a level', anim: 'Animation' }

export async function startFrontend({ scancodes, player }) {
  player.setScancodes(scancodes)
  player.setNow('Lemmings 2: The Tribes', 'Loading the game files…')
  player.overlay(loadingCard('Loading the game files…'))

  const store = createFileStore()
  await fetchInto(store, gamePaths().map(gameKey).filter((k) => GAME_FILE.test(k)), storeSource.urlOf, storeSource.fetchFn)
  const storage = localStorageStorage()
  const levelName = new Map()
  const nameOf = (n) => {
    if (!levelName.has(n)) {
      let v = null
      try { const l = parseLevel(store.files.get(`levels/level${String(n).padStart(3, '0')}.dat`)); v = { name: l.name.trim(), tribe: TRIBES[l.style] } } catch { /* unknown */ }
      levelName.set(n, v)
    }
    return levelName.get(n)
  }

  let fe = null
  let sound = null
  let audioCtx = null
  let running = false
  let acc = 0
  let last = 0
  let gen = 0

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
    setStepMode(false)
    player.setRunning(false)
    const myGen = ++gen
    sound?.stop(); sound?.close(); sound = null
    const card = player.settings.card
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
      fe = createFrontend({ readModule: store.readModule, readFile: store.readFile, storage: view, persistPrefs: true, ems: card === 'sblast' })
      window.l2game = { f: fe, fe: fe.fe } // debugging / scripted browser tests
    } catch (err) {
      console.error(err)
      failed(`The game could not start: ${err.message}`)
      return
    }
    if (myGen !== gen) return
    player.setAudio(audioCtx, sound)
    player.overlay(null)
    player.setRunning(true)
    running = true
    acc = 0
    last = performance.now()
    lastMode = ''
    requestAnimationFrame(loop)
  }

  function failed(msg) {
    running = false
    player.setRunning(false)
    player.overlay(h('div.ov-card', h('h2', 'Something went wrong'), h('p', msg), h('div.actions', h('button.btn.primary', { on: { click: start } }, icon('restart'), 'Start again'))))
  }

  let lastMode = ''
  let fpsT = 0
  let frames = 0
  let fps = 0
  let workMs = 0
  function loop(now) {
    if (!running) return
    if (player.paused || frozen()) {
      last = now
      acc = 0
      if (stepMode && fe.mode !== 'level') setStepMode(false) // the level ended
      if (!(stepMode && player.consumeStep())) { requestAnimationFrame(loop); return }
      acc = fe.mode === 'level' ? MIN_TICKS : 1 // exactly one step
    }
    const speed = player.speed
    acc += ((now - last) / 1000) * TIMER_HZ * speed
    last = now
    // at most ~3 display frames of catch-up, and a time budget so 8x stays responsive
    const cap = Math.max(12, 3 * MIN_TICKS * speed)
    if (acc > cap) acc = cap
    let ran = 0
    for (;;) {
      const need = fe.mode === 'level' ? MIN_TICKS : 1
      if (acc < need || ran >= 8 * speed || (ran && performance.now() - now > 14)) break
      const input = { ...player.takeInput(), ticks: MIN_TICKS }
      let r
      const t0 = performance.now()
      try {
        r = fe.step(input)
      } catch (err) {
        console.error(err)
        player.present(fe.image())
        failed(`${err.constructor.name}: ${err.message}`)
        return
      }
      workMs = workMs * 0.95 + (performance.now() - t0) * 0.05
      acc -= need
      if (stepMode) acc = 0
      ran++
      frames++
      if (sound) sound.consume(fe.fe.driverLog)
      fe.fe.driverLog.length = 0
      if (r.done) {
        running = false
        player.setRunning(false)
        player.present(fe.image())
        player.setNow('Lemmings 2: The Tribes', 'The game has exited')
        player.overlay(h('div.ov-card', h('h2', 'Thanks for playing'), h('p', 'The game has exited (Exit on the title screen).'), h('div.actions', h('button.btn.primary.lg', { on: { click: start } }, icon('play'), 'Play again'))))
        return
      }
    }
    if (ran) player.present(fe.image())
    const lv = fe.mode === 'level' ? fe.fe.level?.level : null
    const mode = `${fe.mode}:${lv ?? ''}`
    if (mode !== lastMode) {
      lastMode = mode
      if (lv != null) { const n = nameOf(lv); player.setNow(n?.name ?? `Level ${lv}`, `${n?.tribe ?? ''} tribe · level ${String(lv).padStart(3, '0')}`) } else player.setNow('Lemmings 2: The Tribes', MODE_NAMES[fe.mode] ?? fe.mode)
    }
    if (now - fpsT >= 1000) {
      fps = (frames * 1000) / (now - fpsT || 1)
      frames = 0
      fpsT = now
      if (player.infoOpen) {
        player.info([
          ['Running', h('dl.kv', h('dt', 'mode'), h('dd', stepMode ? `${MODE_NAMES[fe.mode] ?? fe.mode} (frame step)` : MODE_NAMES[fe.mode] ?? fe.mode), h('dt', 'steps / s'), h('dd', fps.toFixed(1)), h('dt', 'JS per step'), h('dd', `${workMs.toFixed(2)} ms`), h('dt', 'speed'), h('dd', `${speed}×`), h('dt', 'sound'), h('dd', CARDS.find((c) => c[0] === player.settings.card)?.[1] ?? '-'))],
          ['Recent events', h('div.events', fe.fe.events.filter((e) => !e.startsWith('print')).slice(-12).join('\n') || '-')],
          sound?.errors.length ? ['Sound errors', h('div.events', sound.errors.slice(-4).join('\n'))] : null,
          ['About', h('p.muted', { style: { margin: 0, fontSize: '12px' } }, 'The original game code (L2.RKO ColdStart, the .GAL menus, PROCESS.RKO, VGA.RKO) transcribed to JavaScript and verified against the original machine code. Saves are kept in this browser.')],
        ])
      }
    }
    requestAnimationFrame(loop)
  }

  // ---- frame step, fast forward (page hotkeys, in a level only: the menus use the keyboard for names)
  let stepMode = false
  let savesOpen = false
  const frozen = () => stepMode || savesOpen
  const inLevel = () => running && fe?.mode === 'level'
  const stepBadge = h('div.l2-stepbadge', { hidden: true, role: 'status' },
    h('b', 'Frame step'), h('span', h('kbd', '.'), ' next step'), h('span', h('kbd', 'Space'), ' resume'))
  player.stage.append(stepBadge)
  function setStepMode(on) {
    stepMode = on
    stepBadge.hidden = !on
    if (on) player.holdSpeed(0)
  }
  // the same keys and ids as the single-level page (play.js), so remapping carries over
  player.addHotkey({ id: 'fastforward', code: 'Tab', keyLabel: 'Tab', label: 'Fast forward ×6 while held (in a level)', when: inLevel, down: () => { if (!stepMode) player.holdSpeed(6) }, up: () => player.holdSpeed(0) })
  player.addHotkey({ id: 'framestep', code: 'Period', keyLabel: '.', label: 'Step one frame (enters frame-step mode)', when: inLevel, down: () => { if (!stepMode) setStepMode(true); else player.requestStep() } })
  player.addHotkey({ id: 'stepresume', code: 'Space', keyLabel: 'Space', label: 'Resume from frame-step mode', when: () => inLevel() && stepMode, down: () => setStepMode(false) })
  player.addHotkey({ id: 'stepresume2', code: 'Enter', when: () => inLevel() && stepMode, down: () => setStepMode(false) })

  // ---- saves: the dock's Saves dialog (the start card shows the same panel)
  const panelOpts = {
    storage,
    readModule: store.readModule,
    readFile: store.readFile,
    levelName: (n) => nameOf(n)?.name ?? null,
    running: () => running,
    restart: () => start(),
  }
  function showSaves() {
    savesOpen = true
    const p = savesPanel(panelOpts)
    const m = modal('Saves & tribe map', p.el, { onClose: () => { savesOpen = false; last = performance.now() } })
    m.el.style.width = 'min(1120px, 100%)'
  }
  player.addDockItem(h('button.btn.ghost', { title: 'Saves & tribe map', on: { click: (e) => { showSaves(); if (e.detail) e.currentTarget.blur() } } }, icon('archive'), h('span', 'Saves')))

  player.onRestart = async () => {
    if (running && !(await confirmDialog('Restart the game?', 'You go back to the title screen. Progress since your last save is lost.', { ok: 'Restart' }))) return
    start()
  }
  player.onSettings = (key) => {
    if (key === 'card' && running) toast(`${CARDS.find((c) => c[0] === player.settings.card)?.[1]} takes effect when the game restarts`, { action: { label: 'Restart now', run: () => player.onRestart() } })
  }

  // the start screen: the sound card choice, and the click that lets the page make sound
  const autostart = new URLSearchParams(location.search).has('autostart')
  if (autostart) { start(); return }
  const seg = h('div.seg', CARDS.map(([id, label]) => {
    const b = h('button', { 'aria-pressed': String(player.settings.card === id) }, label)
    b.onclick = () => { player.setSetting('card', id); for (const x of seg.children) x.setAttribute('aria-pressed', String(x === b)) }
    return b
  }))
  const go = () => { player.overlay(loadingCard('Starting…')); start() }
  player.setNow('Lemmings 2: The Tribes', 'Ready')
  const panel = savesPanel(panelOpts)
  player.overlay(h('div.ov-card.l2-start',
    h('div.l2-start-head',
      h('button.big-play', { title: 'Start the game', 'aria-label': 'Start the game', on: { click: go } }, icon('play')),
      h('div.l2-start-title',
        h('h2', 'Lemmings 2: The Tribes'),
        h('p', 'The original 1993 game, running from its title screen.'),
        h('p.fine', 'Press Enter to start · controls under ', h('b', '?'), ' in the dock')),
      h('div.l2-start-sound', h('span.muted', 'Sound'), seg)),
    panel.el), { onKey: (e) => { if (e.key === 'Enter' && !e.target.closest?.('button, select, a, input')) { e.preventDefault(); go() } } })
}

const START_CSS = `
.overlay:has(> .l2-start) { container-type: size; }
.ov-card.l2-start { box-sizing: border-box; width: min(1180px, calc(100cqw - 24px)); max-width: none; max-height: calc(100cqh - 24px); overflow: auto; padding: 18px 24px 20px; text-align: left; }
.l2-start-head { display: flex; align-items: center; gap: 18px; padding-bottom: 14px; margin-bottom: 14px; border-bottom: 1px solid var(--border); }
.l2-start-head .big-play { width: 56px; height: 56px; margin: 0 4px 0 6px; flex: none; }
.l2-start-head .big-play svg { width: 24px; height: 24px; }
.l2-start .l2-col-head { margin-bottom: 8px; }
.l2-start-title { flex: 1; min-width: 0; }
.l2-start-title h2 { margin: 0 0 3px; }
.l2-start-title p { margin: 0; }
.ov-card.l2-start .l2-start-title .fine { margin-top: 4px; }
.l2-start-sound { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; font-size: 11px; text-transform: uppercase; letter-spacing: .07em; font-weight: 700; }
.ov-card.l2-start .l2-start-sound .seg { margin-top: 0; }
.l2-stepbadge { position: absolute; top: 14px; left: 50%; transform: translateX(-50%); z-index: 2; display: flex; gap: 12px; align-items: center; padding: 6px 12px; border-radius: 999px; background: rgba(16, 18, 22, .86); border: 1px solid var(--border-strong); box-shadow: var(--shadow-s); font-size: 12px; color: var(--text-2); pointer-events: none; }
.l2-stepbadge b { color: var(--warn); font-weight: 650; }
.l2-stepbadge kbd { margin-right: 2px; }
@media (max-width: 700px) { .l2-start-head { flex-wrap: wrap; gap: 14px; } .l2-start-sound { align-items: flex-start; width: 100%; } .ov-card.l2-start { padding: 16px 14px; } }
`
if (typeof document !== 'undefined' && !document.getElementById('l2-start-css')) document.head.append(Object.assign(document.createElement('style'), { id: 'l2-start-css', textContent: START_CSS }))
