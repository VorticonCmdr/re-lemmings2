/**
 * One level, playable (tools/game/index.html?level=N): the original in-level loop (playcore.js ->
 * l2/mainloop.js runFrame with the full JS VGA) paced like the original, inside the player shell
 * (shell.js: scaling, input, dock, pause). Without ?level the page runs the whole game from the
 * title screen instead (frontend/browser.js).
 *
 * Timing: the timer ISR runs once per display frame (the PIT is calibrated to the retrace, 70.086
 * Hz); MainLoop runs its body once at least 4 ticks have passed (17.5 frames/s). Here real time
 * (times the shell's speed setting) is converted to timer ticks with an accumulator, and every 4
 * accrued ticks run one runFrame (as many as the speed asks for, within a time budget per display
 * frame).
 *
 * Time controls (the game is deterministic, see replay.js / savestate.js): every frame's input
 * is recorded in a timeline with a snapshot about every second, so the level can be rewound,
 * stepped, saved and loaded, replayed and shared as a link. One dock button (the clock) opens
 * the timeline / save states / replay popover. Hotkeys (rebindable, ids in brackets):
 *   F9 quick save [quicksave]            F10 quick load [quickload]
 *   Backspace (hold) rewind [rewind]     Tab (hold) fast forward x6 [fastforward]
 *   . step one frame (enters frame-step mode) [framestep]   , one frame back [framestepback]
 *   Space / Enter in frame-step mode: resume [stepresume]
 * (F1-F8, Z, X, Space, P, Enter, Esc, S, Del are the game's; Space / Enter are taken only while
 * stepping.)
 *
 * URL parameters (tools/game/index.html?level=N&...):
 *   level=N        the level (LEVELS\LEVELnnn.DAT)
 *   autostart      skip the level card (sound needs a click on the page before it can play)
 *   replay=CODE    watch a replay (replay.js replayToCode; the level comes from the replay); the
 *                  player's input is ignored until "Take over"; a replay that ends before the
 *                  level does hands over to the player
 *   frame=N        run N frames before showing anything (headless; with replay= its input, else
 *                  none) - for bug reports and "link to this moment"
 *   skill=S        select a skill at the start: its name ("builder", "magno-booter") or id; it is
 *                  pressed as the panel slot's F key in the first frame (so it is in the replay)
 *   x=PX, y=PY     start scrolled to view x / y (pixels from the top-left; x in 16-pixel steps,
 *                  playcore.js setStartScroll); kept in replays
 *   speed=1|2|4    game speed (the dock setting)
 *   paused=1       start in frame-step mode (the screen stays visible)
 *   test=1         test play from the level editor: the editor stores the edited level as an
 *                  override (ui/gamesource.js setOverride('LEVELS/LEVELnnn.DAT', bytes)), which
 *                  every read here sees, then opens ?level=N&test=1. A compact "Play test" card
 *                  (its click lets the page make sound), a "Testing your level" chip in the dock
 *                  (Back to editor / Restart), and the level-over card offers Play again / Back to
 *                  editor. A new save of the level in the editor (another page) is picked up by
 *                  the next start. Picking another level leaves test mode.
 */
import { createPlaySession, setStartScroll, TIMER_HZ, MIN_TICKS } from './playcore.js'
import { createFileStore, fetchInto, runWithFiles } from './platform/files.js'
import { storeSource, onOverridesChange, readGameFile } from '../ui/gamesource.js'
import { createGameSound, getAudioContext, soundFiles, soundPoke } from './platform/sound.js'
import { levelMouse } from './frontend/index.js'
import { h, icon, toast, popover, copyText, downloadBlob } from '../ui/kit.js'
import { TRIBE_COLORS, SKILL_NAMES, skillName } from '../ui/names.js'
import { loadingCard } from './shell.js'
import { listLevels, openLevelPicker, levelThumbnail } from './picker.js'
import { encodeSnapshot, decodeSnapshot, deflate, inflate, stateStore } from './savestate.js'
import { createTimeline, InputLog, encodeReplay, decodeReplay, replayToCode, replayFromCode, replayToFile, replayFromFile } from './replay.js'

// game files come from ui/gamesource.js (loaded by the user, else the repository's game/ folder;
// main.js initialises it), by lower-case game-relative path
const { urlOf, fetchFn } = storeSource
const MODULES = ['AUTORUN', 'VGA', 'TEXT', 'LOAD', 'PROCESS', 'L2', 'BOBS256', 'GAL'].map((n) => `${n.toLowerCase()}.rko`)

/** KeyboardEvent.code -> PC make code (set 1); the game's hotkeys are F1-F8, Z, X, Space, P, Enter, Esc, S, Del */
export const SCANCODES = {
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

/** game frames per second (MainLoop's body every 4 timer ticks) */
const FPS = TIMER_HZ / MIN_TICKS
/** rewind: game frames per second shown backwards */
const REWIND_FPS = FPS * 2.5
/** hold-to-fast-forward multiplier */
const FF_SPEED = 6
/** autosave every this many frames of live play (~30 s) */
const AUTOSAVE_FRAMES = Math.round(FPS * 30)
const SLOTS = [['quick', 'Quick save'], ['1', 'Slot 1'], ['2', 'Slot 2'], ['3', 'Slot 3'], ['auto', 'Autosave']]

/** m:ss of game time for a frame count */
export const gameTime = (frames) => { const s = Math.floor(frames / FPS); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }

/** a skill named in a URL ("builder", "Magno-Booter", "19") -> skill id, or -1 */
export function parseSkill(v) {
  if (v === null || v === undefined || v === '') return -1
  if (/^\d+$/.test(v)) return Number(v) < SKILL_NAMES.length ? Number(v) : -1
  const norm = (s) => s.toLowerCase().replace(/[^a-z]/g, '')
  return SKILL_NAMES.findIndex((n) => norm(n) === norm(v))
}

const ago = (t) => {
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return new Date(t).toLocaleDateString()
}

// the clock-with-arrow icon of the time-controls button (not in kit.js)
function historyIcon() {
  const span = document.createElement('span')
  span.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 2.64-6.36L3 8.3"/><path d="M3 3.5v4.8h4.8"/><path d="M12 7.5V12l3 2"/></svg>'
  return span.firstChild
}
function rewindIcon() {
  const span = document.createElement('span')
  span.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="none" aria-hidden="true"><path d="M11 6v12l-8-6zM21 6v12l-8-6z"/></svg>'
  return span.firstChild
}
function stepIcon(back = false) {
  const span = document.createElement('span')
  span.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="${back ? 'transform:scaleX(-1)' : ''}"><path d="M6 5v14l10-7z" fill="currentColor" stroke="none"/><path d="M19 5v14"/></svg>`
  return span.firstChild
}

const STYLE = `
.tl-pop { width: 360px; max-width: calc(100vw - 24px); }
.tl-pop .menu-label { display: flex; align-items: center; gap: 8px; }
.tl-pop .menu-label .r { margin-left: auto; font-weight: 500; text-transform: none; letter-spacing: 0; color: var(--text-3); font-variant-numeric: tabular-nums; }
.tl-scrub { padding: 2px 10px 6px; }
.tl-scrub input[type=range] { width: 100%; accent-color: var(--accent); margin: 4px 0; }
.tl-scrub .ticks { display: flex; justify-content: space-between; color: var(--text-3); font-size: 11px; font-variant-numeric: tabular-nums; }
.tl-btns { display: flex; gap: 4px; padding: 0 8px 6px; flex-wrap: wrap; }
.tl-btns .btn { flex: 1 1 auto; justify-content: center; }
.tl-slot { display: grid; grid-template-columns: 64px 1fr auto; gap: 10px; align-items: center; padding: 5px 8px; border-radius: 8px; }
.tl-slot:hover { background: var(--hover); }
.tl-slot .thumb { width: 64px; height: 40px; border-radius: 5px; background: var(--bg-sunk); border: 1px solid var(--border); object-fit: cover; image-rendering: pixelated; display: block; }
.tl-slot .thumb.empty { display: grid; place-items: center; color: var(--text-3); font-size: 10px; }
.tl-slot b { display: block; font-size: 12.5px; }
.tl-slot span { color: var(--text-3); font-size: 11.5px; font-variant-numeric: tabular-nums; }
.tl-slot .acts { display: flex; gap: 4px; }
.tl-status { display: flex; align-items: center; gap: 8px; padding: 2px 10px 8px; color: var(--text-2); font-size: 12px; }
.tl-chip { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 4px 0 10px; border-radius: 14px; font-size: 11.5px; font-weight: 650; font-variant-numeric: tabular-nums; white-space: nowrap; }
.tl-chip.step { background: var(--surface-3); color: var(--text); }
.tl-chip.replay { background: var(--info-soft); color: var(--info); }
.tl-chip.rewind { background: var(--accent-soft); color: var(--accent); padding-right: 10px; }
.tl-chip .btn.sm { height: 22px; border-radius: 11px; }
.tl-chip svg { width: 13px; height: 13px; }
.tl-chip.test { background: var(--accent-soft); color: var(--accent); }
`

/** where "Back to editor" goes when the editor did not open this page */
const EDITOR_URL = '/tools/editor/index.html'

export async function startPlay({ player, level: wanted }) {
  player.setScancodes(SCANCODES)
  if (!document.getElementById('tl-style')) document.head.append(h('style#tl-style', STYLE))
  player.overlay(loadingCard('Loading levels…'))
  const params = new URLSearchParams(location.search)
  // the deep link (consumed by the first start)
  let link = {
    replay: params.get('replay'),
    frame: params.has('frame') ? Math.max(0, Number(params.get('frame')) | 0) : 0,
    skill: parseSkill(params.get('skill')),
    skillAsked: params.get('skill'),
    x: params.get('x'),
    y: params.get('y'),
    paused: params.get('paused') === '1' || params.get('paused') === 'true',
  }
  let testMode = params.get('test') === '1' || params.get('test') === 'true'
  const speedParam = Number(params.get('speed'))
  if ([1, 2, 4].includes(speedParam)) player.setSetting('speed', speedParam)
  let linkReplay = null
  if (link.replay) {
    try { linkReplay = await replayFromCode(link.replay); wanted = linkReplay.level } catch (err) { console.error(err); toast(`The replay in the link could not be read: ${err.message}`, { error: true }); link.replay = null }
  }

  const store = createFileStore()
  let levels = await listLevels()
  await fetchInto(store, [...levels.map((l) => l.path), ...MODULES], urlOf, fetchFn)
  // numeric order for "next level"
  let byNumber = [...levels].sort((a, b) => a.level - b.level)
  let entry = levels.find((l) => l.level === wanted) ?? byNumber[0]

  // an override changed (e.g. the editor saved the level again, in its own page): the list and
  // the store follow; the running level keeps going, the next start uses the new file
  onOverridesChange(async () => {
    const old = new Map(levels.map((l) => [l.path, l.stamp]))
    const now = await listLevels()
    if (now === levels) return
    for (const l of now) {
      if (old.get(l.path) === l.stamp) continue
      const b = await readGameFile(l.path)
      if (b) store.add(l.path, b)
    }
    levels = now
    byNumber = [...levels].sort((a, b) => a.level - b.level)
    const fresh = levels.find((l) => l.level === entry.level)
    if (fresh && fresh !== entry) {
      const changed = fresh.stamp !== entry.stamp
      entry = fresh
      if (!running) setLevel(entry)
      if (changed && testMode) toast(running ? 'The level was saved again in the editor: Restart to play the new version' : 'Level updated from the editor')
    }
  })

  let session = null
  let tl = null
  let sound = null
  let audioCtx = null
  let running = false
  let acc = 0
  let last = 0
  let gen = 0
  let fps = 0
  let fpsFrames = 0
  let fpsT = 0
  let workMs = 0
  // time controls
  let mode = 'live' // 'live' | 'replay'
  let startScroll = null // {x, y} given to setStartScroll, or null
  let stepMode = false
  let rewinding = false
  let rewAcc = 0
  let quiet = false // re-simulating: no sound
  let pendingKeys = [] // pressed in the next live frame (deep-link skill)
  let tune = null // the last music "load tune" call (to restart the music after rewinding out of the level end)
  let musicStopped = false
  let tuneSent = false // the tune has reached the sound card (not only a silent re-simulation)
  let lastAutosave = 0
  let saving = false
  let over = false // the level-over card is up

  function setLevel(e) {
    entry = e
    history.replaceState(null, '', `?level=${e.level}${testMode ? '&test=1' : ''}`)
    document.title = `${testMode ? 'Test: ' : ''}${e.name} · Lemmings 2`
    player.setNow(e.name, `${e.tribe} tribe · level ${String(e.level).padStart(3, '0')} · ${e.time}`)
  }

  /** after each simulated frame: sound, or nothing while re-simulating */
  function onFrame() {
    const log = session.ctx.driverLog
    for (const e of log) {
      if (e.drv !== 'music') continue
      if (e.ah === 2) { tune = e; musicStopped = false; if (!quiet) tuneSent = true } else if (e.ah === 4 || e.ah === 6) musicStopped = true
    }
    if (sound && !quiet) sound.consume(log)
    else log.length = 0
  }

  /** runs fn with the sound muted (re-simulation); the music resumes if a rewind left the level end */
  function silently(fn) {
    quiet = true
    try { return fn() } finally {
      quiet = false
      // the music was stopped by the level end, or started during a silent run (deep link frame=)
      if (tune && (musicStopped || !tuneSent) && !tl.ended && sound) { sound.consume([tune]); musicStopped = false; tuneSent = true }
    }
  }

  /**
   * Sets up the level. `o.replay`: {log, scroll} to watch; `o.scroll`: start scroll; `o.frame`:
   * frames to run before showing; `o.keys`: scan codes for the first live frame.
   */
  async function start(o = {}) {
    stop()
    const myGen = ++gen
    over = false
    setLevel(entry) // the title follows a level saved again in the editor
    player.overlay(loadingCard(`Setting up ${entry.name}…`))
    const { card, music, fx } = player.settings
    try {
      sound?.close()
      sound = null
      if (card !== 'none') {
        // the AudioContext must be created / resumed inside the click
        audioCtx ??= getAudioContext()
        const resumed = audioCtx.resume()
        await fetchInto(store, soundFiles(card), urlOf, fetchFn)
        await resumed
      }
      const s = await runWithFiles(store, () => createPlaySession({
        readModule: store.readModule,
        readFile: store.readFile,
        level: entry.level,
        // what LoadIniFile / LoadSoundDrivers leave behind for this card (they are not run)
        poke: soundPoke(card, { music, fx, voc: store.files.get('music/sblast.voc') }),
      }), urlOf, { fetchFn })
      if (myGen !== gen) return
      session = s
      const scroll = o.replay ? o.replay.scroll : o.scroll
      startScroll = scroll ? setStartScroll(s, scroll) : null
      mode = o.replay ? 'replay' : 'live'
      tune = null
      musicStopped = false
      tuneSent = false
      tl = createTimeline(s, { log: o.replay ? o.replay.log.slice() : new InputLog(), onFrame })
      pendingKeys = o.keys ?? []
      lastAutosave = 0
      if (card !== 'none') sound = await createGameSound({ audioCtx, card, file: (k) => store.files.get(k) })
      if (myGen !== gen) return
      if (o.frame) {
        silently(() => {
          if (mode === 'replay') tl.seek(Math.min(o.frame, tl.length))
          else for (let f = 0; f < o.frame && !tl.ended; f++) liveStep({ mouse: null, keys: [] })
        })
      }
    } catch (err) {
      console.error(err)
      player.overlay(h('div.ov-card', h('h2', 'This level could not start'), h('p', err.message), h('div.actions', h('button.btn', { on: { click: pick } }, icon('list'), 'Choose another level'))))
      return
    }
    window.l2play = { session, level: entry.level, sound, audioCtx, get timeline() { return tl }, get mode() { return mode }, get stepMode() { return stepMode }, controls } // for debugging / scripted browser tests
    player.setAudio(audioCtx, sound)
    player.overlay(null)
    player.present(session.image())
    setStepMode(!!o.paused)
    if (tl.ended) { finish(); return }
    if (mode === 'replay' && tl.frame >= tl.length) takeOver(true)
    resume()
    refreshChip()
  }

  function resume() {
    player.setRunning(true)
    running = true
    acc = 0
    last = performance.now()
    fpsT = last
    requestAnimationFrame(loop)
  }

  function stop() {
    running = false
    rewinding = false
    player.setRunning(false)
    sound?.stop()
  }

  /** one live frame from shell input (`inp`: takeInput's result) */
  function liveStep(inp) {
    const keys = pendingKeys.length ? [...pendingKeys, ...inp.keys] : inp.keys
    pendingKeys = []
    return tl.step({ mouse: inp.mouse ? levelMouse(inp.mouse) : undefined, keys, ticks: MIN_TICKS })
  }

  /** one game frame of the loop (live or replay); false when the loop must stop */
  function runOne() {
    const t0 = performance.now()
    const inp = player.takeInput()
    let r
    try {
      if (mode === 'replay') {
        r = tl.replayStep()
        if (!r) { takeOver(true); return true }
      } else r = liveStep(inp)
    } catch (err) {
      console.error(err)
      stop()
      player.present(session.image())
      player.overlay(h('div.ov-card', h('h2', 'The level stopped'), h('p', `${err.constructor.name}: ${err.message}`), h('div.actions', h('button.btn.primary', { on: { click: () => start() } }, icon('restart'), 'Retry'))))
      return false
    }
    workMs = workMs * 0.9 + (performance.now() - t0) * 0.1
    fpsFrames++
    if (r.exit === 'MLOut') { player.present(session.image()); finish(); return false }
    if (mode === 'live' && tl.frame - lastAutosave >= AUTOSAVE_FRAMES) { lastAutosave = tl.frame; saveState('auto', { silent: true }) }
    return true
  }

  function loop(now) {
    if (!running) return
    const dt = Math.min(250, now - last)
    last = now
    if (rewinding) {
      player.takeInput() // nothing reaches the game while rewinding
      rewAcc += (dt / 1000) * REWIND_FPS * (player.speed > 2 ? 2 : 1)
      const n = Math.floor(rewAcc)
      rewAcc -= n
      if (n > 0) {
        if (tl.frame <= tl.earliest) { rewinding = false; refreshChip(); toast('Start of the rewind history') }
        else { silently(() => tl.seek(tl.frame - n)); player.present(session.image()); refreshChip() }
      }
      tick(now)
      requestAnimationFrame(loop)
      return
    }
    if (player.paused || stepMode) {
      if (player.consumeStep()) {
        if (!runOne()) return
        player.present(session.image())
        refreshChip()
      }
      requestAnimationFrame(loop)
      return
    }
    const speed = player.speed
    acc += (dt / 1000) * TIMER_HZ * speed
    if (acc > 3 * MIN_TICKS * speed) acc = 3 * MIN_TICKS * speed // tab in the background / long stall: don't try to catch up
    // the original's body runs every 4 ticks when it is fast enough (TimerTick reset at its start,
    // later ticks count towards the next frame): one runFrame per 4 accrued ticks, the remainder
    // kept; as many as the speed asks for, within ~20 ms of work per display frame
    let ran = 0
    const t0 = performance.now()
    while (acc >= MIN_TICKS && !stepMode && !rewinding) {
      if (!runOne()) return
      acc = Math.max(0, acc - MIN_TICKS)
      ran++
      if (performance.now() - t0 > 20) { acc = 0; break }
    }
    if (ran) { player.present(session.image()); if (mode === 'replay') refreshChip() }
    tick(now)
    requestAnimationFrame(loop)
  }

  /** counters, info drawer (twice a second) */
  function tick(now) {
    if (now - fpsT < 500) return
    fps = (fpsFrames * 1000) / (now - fpsT)
    fpsFrames = 0
    fpsT = now
    const st = session.stats()
    player.setCounters([['Out', st.out], ['Saved', `${st.home}/${st.lemmings}`], ['Time', st.time]])
    if (player.infoOpen) {
      const budget = 1000 / FPS
      player.info([
        ['Level', h('dl.kv', h('dt', 'name'), h('dd', entry.name), h('dt', 'tribe'), h('dd', entry.tribe), h('dt', 'released'), h('dd', st.released), h('dt', 'saved'), h('dd', `${st.home} of ${st.lemmings}`), h('dt', 'time left'), h('dd', st.time))],
        ['Skills', h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px' } }, entry.skills.map((sk) => h('span.chip', `${skillName(sk.skillId)} ${sk.amount}`)))],
        ['Timeline', h('dl.kv', h('dt', 'frame'), h('dd', `${tl.frame} (${gameTime(tl.frame)})`), h('dt', 'mode'), h('dd', mode === 'replay' ? 'watching a replay' : 'recording'), h('dt', 'rewind to'), h('dd', gameTime(tl.earliest)), h('dt', 'checkpoints'), h('dd', tl.checkpoints.length))],
        ['Performance', h('div', h('dl.kv', h('dt', 'game frames / s'), h('dd', `${fps.toFixed(1)} (original ${FPS.toFixed(1)})`), h('dt', 'JS per frame'), h('dd', `${workMs.toFixed(2)} ms`)),
          h('div.meter', h('i', { style: { width: `${Math.min(100, (workMs / budget) * 100)}%` } })), h('div.muted', { style: { fontSize: '11px', marginTop: '4px' } }, `of the ${budget.toFixed(0)} ms frame budget`))],
        sound?.errors.length ? ['Sound errors', h('div.events', sound.errors.slice(-3).join('\n'))] : null,
      ])
    }
  }

  // ------------------------------------------------------------------ level over

  function finish() {
    stop()
    over = true
    refreshChip()
    const st = session.stats()
    const next = byNumber[byNumber.indexOf(entry) + 1]
    const pct = st.lemmings ? Math.round((st.home / st.lemmings) * 100) : 0
    const goNext = () => { setLevel(next); start() }
    if (testMode) {
      player.overlay(h('div.ov-card',
        h('div.chip', { class: pct > 0 ? 'ok' : '' }, mode === 'replay' ? 'Replay over' : 'Test over'),
        h('h2', entry.name),
        h('div.stats',
          h('div.stat', { class: st.home > 0 ? 'good' : '' }, h('b', `${st.home}`), h('span', `saved of ${st.lemmings}`)),
          h('div.stat', h('b', `${st.released}`), h('span', 'released')),
          h('div.stat', h('b', st.time), h('span', 'time left'))),
        h('div.actions',
          h('button.btn.primary.lg', { on: { click: () => start() } }, icon('restart'), 'Play again'),
          h('button.btn.lg', { on: { click: backToEditor } }, icon('prev'), 'Back to editor')),
        h('div.actions', { style: { marginTop: '10px' } },
          h('button.btn', { on: { click: () => watchReplay() } }, icon('play'), 'Watch replay'),
          h('button.btn', { on: { click: () => rewindBy(5) } }, rewindIcon(), 'Rewind 5 s'))), { onKey: (e) => { if (e.key === 'Enter') start() } })
      return
    }
    player.overlay(h('div.ov-card',
      h('div.chip', { class: pct > 0 ? 'ok' : '' }, mode === 'replay' ? 'Replay over' : 'Level over'),
      h('h2', entry.name),
      h('div.stats',
        h('div.stat', { class: st.home > 0 ? 'good' : '' }, h('b', `${st.home}`), h('span', `saved of ${st.lemmings}`)),
        h('div.stat', h('b', `${st.released}`), h('span', 'released')),
        h('div.stat', h('b', st.time), h('span', 'time left'))),
      h('div.actions',
        h('button.btn.lg', { on: { click: () => start() } }, icon('restart'), 'Retry'),
        next ? h('button.btn.primary.lg', { on: { click: goNext } }, icon('next'), 'Next level') : null,
        h('button.btn.lg', { on: { click: pick } }, icon('list'), 'Levels')),
      h('div.actions', { style: { marginTop: '10px' } },
        h('button.btn', { on: { click: () => watchReplay() } }, icon('play'), 'Watch replay'),
        h('button.btn', { on: { click: () => rewindBy(5) } }, rewindIcon(), 'Rewind 5 s'),
        h('button.btn', { on: { click: () => copyReplayLink() } }, icon('link'), 'Copy replay link')),
      next ? h('p.fine', `Next: ${next.name} (${next.tribe})`) : null), { onKey: (e) => { if (e.key === 'Enter' && next) goNext() } })
  }

  /** back from the level-over card (or anywhere) by `sec` seconds of game time, frozen in step mode */
  function rewindBy(sec) {
    if (!tl) return
    silently(() => tl.seek(tl.frame - Math.round(sec * FPS)))
    player.overlay(null)
    player.present(session.image())
    over = false
    setStepMode(true)
    if (!running) resume()
    refreshChip()
  }

  // ------------------------------------------------------------------ step mode / rewind / speed

  function setStepMode(on) {
    stepMode = on
    if (on) { acc = 0; if (player.paused) player.setPaused(false) }
    refreshChip()
  }

  function stepFrames(n) {
    if (!session || over) return
    if (!stepMode) setStepMode(true)
    if (n > 0) player.requestStep(n)
    else { silently(() => tl.seek(tl.frame + n)); player.present(session.image()); refreshChip() }
  }

  /** replay -> live from the current frame */
  function takeOver(auto = false) {
    if (mode !== 'replay') return
    mode = 'live'
    lastAutosave = tl.frame
    refreshChip()
    if (auto) toast(tl.frame ? `Replay ended at ${gameTime(tl.frame)}: you have control` : 'You have control')
    else toast(`You took over at ${gameTime(tl.frame)}`)
  }

  // ------------------------------------------------------------------ save states

  async function thumbOf(img) {
    const c = new OffscreenCanvas(320, 200)
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), 320, 200), 0, 0)
    const t = new OffscreenCanvas(160, 100)
    const g = t.getContext('2d')
    g.imageSmoothingEnabled = true
    g.drawImage(c, 0, 0, 160, 100)
    return t.convertToBlob({ type: 'image/png' })
  }

  async function saveState(slot, { silent = false } = {}) {
    if (!session || tl.ended) { if (!silent) toast('The level is over: nothing to save', { error: true }); return }
    if (saving) return
    saving = true
    try {
      const snap = tl.snapshot()
      const frame = tl.frame
      const replay = encodeReplay({ level: entry.level, log: tl.log, frames: frame, scroll: startScroll })
      const stats = session.stats()
      const img = session.image()
      const [state, thumb] = await Promise.all([deflate(encodeSnapshot(snap)), thumbOf(img)])
      await stateStore.put({ level: entry.level, slot, savedAt: Date.now(), frame, stats, thumb, state, replay, scroll: startScroll })
      if (!silent) toast(`Saved: ${SLOTS.find(([k]) => k === slot)?.[1] ?? slot} at ${gameTime(frame)}`)
      refreshPop()
    } catch (err) {
      console.error(err)
      if (!silent) toast(`Could not save: ${err.message}`, { error: true })
    } finally { saving = false }
  }

  async function loadState(slot) {
    if (!session) return
    let rec
    try { rec = await stateStore.get(entry.level, slot) } catch (err) { toast(`Could not read the save states: ${err.message}`, { error: true }); return }
    if (!rec) { toast(`${SLOTS.find(([k]) => k === slot)?.[1] ?? slot} is empty`); return }
    try {
      const snap = decodeSnapshot(await inflate(rec.state))
      const { log, scroll } = decodeReplay(rec.replay)
      const sameStart = JSON.stringify(scroll ?? null) === JSON.stringify(startScroll ?? null)
      tl.load(snap, rec.frame, log, { keepStart: sameStart })
      startScroll = scroll ?? null
      mode = 'live'
      lastAutosave = rec.frame
      sound?.stop()
      if (tune && sound) sound.consume([tune])
      player.overlay(null)
      player.present(session.image())
      if (over || !running) { over = false; resume() }
      refreshChip()
      refreshPop()
      toast(`Loaded: ${SLOTS.find(([k]) => k === slot)?.[1] ?? slot} (${gameTime(rec.frame)})`)
    } catch (err) {
      console.error(err)
      toast(`Could not load this state: ${err.message}`, { error: true })
    }
  }

  // ------------------------------------------------------------------ replays and links

  const levelUrl = (q) => `${location.origin}${location.pathname}?${q}`
  async function replayCode(frames = tl.length) {
    return replayToCode({ level: entry.level, log: tl.log, frames: Math.min(frames, tl.length), scroll: startScroll })
  }
  async function copyReplayLink() {
    if (!tl?.length) { toast('Nothing recorded yet', { error: true }); return }
    copyText(levelUrl(`level=${entry.level}&replay=${await replayCode()}`), 'Replay link copied')
  }
  async function copyMomentLink() {
    if (!tl) return
    const f = tl.frame
    const q = f ? `level=${entry.level}&replay=${await replayCode(f)}&frame=${f}&paused=1` : `level=${entry.level}&paused=1${startScroll ? `&x=${startScroll.x}&y=${startScroll.y}` : ''}`
    copyText(levelUrl(q), `Link to ${gameTime(f)} copied`)
  }
  async function downloadReplay() {
    if (!tl?.length) { toast('Nothing recorded yet', { error: true }); return }
    const bytes = await replayToFile({ level: entry.level, log: tl.log, scroll: startScroll })
    const safe = entry.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()
    downloadBlob(bytes, `lemmings2-${String(entry.level).padStart(3, '0')}-${safe}.l2r`)
  }
  function watchReplay(rep) {
    const replay = rep ?? { log: tl.log.slice(), scroll: startScroll }
    if (!replay.log.length) { toast('Nothing recorded yet', { error: true }); return }
    start({ replay })
  }
  async function openReplayBytes(bytes, name = 'replay') {
    try {
      const rep = await replayFromFile(bytes)
      const e = levels.find((l) => l.level === rep.level)
      if (!e) throw new Error(`level ${rep.level} is not in this game`)
      setLevel(e)
      toast(`Watching ${name}: ${e.name}, ${gameTime(rep.log.length)}`)
      watchReplay(rep)
    } catch (err) {
      console.error(err)
      toast(`Not a replay this page can play: ${err.message}`, { error: true })
    }
  }
  function pickReplayFile() {
    const inp = h('input', { type: 'file', accept: '.l2r,application/octet-stream', style: { display: 'none' } })
    inp.onchange = async () => { const f = inp.files?.[0]; inp.remove(); if (f) openReplayBytes(new Uint8Array(await f.arrayBuffer()), f.name) }
    document.body.append(inp)
    inp.click()
  }
  // a dropped .l2r file plays (before the game-files drop handler, which takes ZIPs / folders)
  window.addEventListener('drop', async (e) => {
    const files = [...(e.dataTransfer?.files ?? [])]
    if (files.length !== 1 || !/\.l2r$/i.test(files[0].name)) return
    e.preventDefault()
    e.stopImmediatePropagation()
    // the game-files handler's "drop to load" hint: end its drag
    for (let i = 0; i < 8 && document.querySelector('.drop-overlay'); i++) {
      const dt = new DataTransfer()
      dt.items.add(new File([''], 'x'))
      window.dispatchEvent(new DragEvent('dragleave', { dataTransfer: dt }))
    }
    document.querySelector('.drop-overlay')?.remove()
    openReplayBytes(new Uint8Array(await files[0].arrayBuffer()), files[0].name)
  }, true)

  // ------------------------------------------------------------------ dock: time controls

  const histBtn = h('button.btn.ghost.icon', { title: 'Time controls: rewind, save states, replays', 'aria-label': 'Time controls' }, historyIcon())
  const chip = h('div.tl-chip', { hidden: true })
  player.addDockItem(h('div.grp', histBtn, chip))

  // ------------------------------------------------------------------ test play (?test=1)

  const testChip = h('div.tl-chip.test', { hidden: !testMode, title: 'This level comes from the level editor' },
    icon('bolt'), 'Testing your level',
    h('button.btn.sm', { title: 'Back to the level editor', on: { click: (e) => { e.currentTarget.blur(); backToEditor() } } }, 'Back to editor'),
    h('button.btn.sm', { title: 'Restart the level', on: { click: (e) => { e.currentTarget.blur(); if (session) start() } } }, icon('restart'), 'Restart'))
  player.addDockItem(testChip)

  /** closes this page when the editor opened it (the editor is still there), else goes to the editor */
  function backToEditor() {
    const opener = (() => { try { return window.opener && !window.opener.closed ? window.opener : null } catch { return null } })()
    if (opener) {
      try { opener.focus() } catch { /* another origin */ }
      window.close()
      // scripts may close only pages they opened: if this one stays, navigate instead
      setTimeout(() => { if (!window.closed) location.href = EDITOR_URL }, 200)
    } else location.href = EDITOR_URL
  }

  function leaveTestMode() {
    if (!testMode) return
    testMode = false
    testChip.hidden = true
  }
  let pop = null
  let popTimer = 0
  histBtn.addEventListener('click', (e) => { openPop(); if (e.detail) histBtn.blur() })

  function refreshChip() {
    if (!tl) { chip.hidden = true; return }
    const btn = (label, title, fn, ic) => h('button.btn.sm', { title, on: { click: (e) => { fn(); e.currentTarget.blur() } } }, ic ?? null, label)
    if (rewinding) {
      chip.className = 'tl-chip rewind'
      chip.replaceChildren(rewindIcon(), `Rewinding · ${gameTime(tl.frame)}`)
    } else if (stepMode && !over) {
      chip.className = 'tl-chip step'
      chip.replaceChildren(`Frame ${tl.frame} · ${gameTime(tl.frame)}`,
        h('button.btn.sm.ghost.icon', { title: `One frame back (${keyName(hkBack)})`, on: { click: () => stepFrames(-1) } }, stepIcon(true)),
        h('button.btn.sm.ghost.icon', { title: `One frame (${keyName(hkStep)})`, on: { click: () => stepFrames(1) } }, stepIcon()),
        btn('Resume', 'Leave frame-step mode (Space)', () => setStepMode(false), icon('play')))
    } else if (mode === 'replay' && !over) {
      chip.className = 'tl-chip replay'
      chip.replaceChildren(icon('play'), `Replay ${gameTime(tl.frame)} / ${gameTime(tl.length)}`, btn('Take over', 'Play on from here yourself', () => takeOver()))
    } else { chip.hidden = true; return }
    chip.hidden = false
  }

  function slotRow(slot, label, rec) {
    const thumb = rec?.thumb ? h('img.thumb', { src: URL.createObjectURL(rec.thumb), alt: '' }) : h('div.thumb.empty', '—')
    if (rec?.thumb) thumb.onload = () => URL.revokeObjectURL(thumb.src)
    const canSave = slot !== 'auto' && session && !tl.ended
    const hk = slot === 'quick' ? ` (${keyName(hkSave)} / ${keyName(hkLoad)})` : ''
    return h('div.tl-slot',
      thumb,
      h('div', h('b', label), h('span', rec ? `${gameTime(rec.frame)} · ${rec.stats?.home ?? 0} saved · ${ago(rec.savedAt)}` : 'Empty')),
      h('div.acts',
        slot !== 'auto' ? h('button.btn.sm', { title: `Save here${hk}`, disabled: !canSave, on: { click: () => saveState(slot) } }, 'Save') : null,
        h('button.btn.sm', { title: `Load${hk}`, disabled: !rec, on: { click: () => { loadState(slot) } } }, 'Load')))
  }

  function openPop() {
    if (!tl) return
    const slotsBox = h('div', SLOTS.map(([k, label]) => slotRow(k, label, null)))
    const timeR = h('span.r')
    const range = h('input', { type: 'range', min: 0, max: 1, step: 1, value: 0, 'aria-label': 'Timeline' })
    const ticks = h('div.ticks', h('span'), h('span'))
    const status = h('div.tl-status')
    let scrubbing = false
    range.addEventListener('input', () => {
      scrubbing = true
      if (!stepMode) setStepMode(true)
      silently(() => tl.seek(Number(range.value)))
      player.present(session.image())
      if (over) { over = false; player.overlay(null); resume() }
      refreshChip()
      update()
    })
    range.addEventListener('change', () => { scrubbing = false; range.blur() })
    const ctl = (ic, title, fn) => h('button.btn.sm', { title, on: { click: (e) => { fn(); e.currentTarget.blur(); update() } } }, ic)
    const btns = h('div.tl-btns',
      ctl(icon('prev'), 'To the earliest rewind point', () => { setStepMode(true); silently(() => tl.seek(tl.earliest)); player.present(session.image()); refreshChip() }),
      ctl(rewindIcon(), 'Back 5 seconds', () => rewindBy(5)),
      ctl(stepIcon(true), 'One frame back', () => stepFrames(-1)),
      ctl(stepIcon(), 'One frame forward', () => stepFrames(1)),
      ctl(icon('play'), 'Resume', () => { setStepMode(false); pop?.close() }))
    const replayBox = h('div')
    function update() {
      if (!tl) return
      const max = Math.max(tl.length, tl.frame, 1)
      range.min = tl.earliest
      range.max = max
      if (!scrubbing) range.value = tl.frame
      timeR.textContent = `${gameTime(tl.frame)} / ${gameTime(max)} · frame ${tl.frame}`
      ticks.children[0].textContent = gameTime(tl.earliest)
      ticks.children[1].textContent = gameTime(max)
      status.replaceChildren(...[
        h('span.chip', { class: mode === 'replay' ? 'info' : 'ok' }, mode === 'replay' ? 'Watching replay' : 'Recording'),
        h('span', mode === 'replay' ? `${gameTime(tl.length)} of input` : `${gameTime(tl.frame)} of input recorded`),
        mode === 'replay' && !over ? h('button.btn.sm', { style: { marginLeft: 'auto' }, on: { click: () => { takeOver(); update() } } }, 'Take over') : null].filter(Boolean))
    }
    replayBox.append(
      status,
      menuItem('play', 'Watch the replay from the start', () => { pop?.close(); watchReplay() }),
      menuItem('link', 'Copy replay link', () => copyReplayLink()),
      menuItem('target', 'Copy link to this moment', () => copyMomentLink(), 'frame-exact'),
      menuItem('download', 'Download replay (.l2r)', () => downloadReplay()),
      menuItem('folder', 'Open a replay file…', () => { pop?.close(); pickReplayFile() }, 'or drop it here'))
    const content = h('div.tl-pop',
      h('div.menu-label', 'Timeline', timeR),
      h('div.tl-scrub', range, ticks),
      btns,
      h('div.menu-sep'),
      h('div.menu-label', 'Save states', h('span.r', `level ${String(entry.level).padStart(3, '0')}`)),
      slotsBox,
      h('div.menu-sep'),
      h('div.menu-label', 'Replay'),
      replayBox)
    clearInterval(popTimer)
    pop = popover(histBtn, content, { align: 'end', onClose: () => { clearInterval(popTimer); pop = null } })
    if (!pop) return
    pop.refreshSlots = async () => {
      try {
        const recs = await stateStore.list(entry.level)
        const by = new Map(recs.map((r) => [r.slot, r]))
        slotsBox.replaceChildren(...SLOTS.map(([k, label]) => slotRow(k, label, by.get(k))))
      } catch (err) { slotsBox.replaceChildren(h('div.tl-status', `Save states are not available here (${err.message})`)) }
    }
    pop.refreshSlots()
    update()
    popTimer = setInterval(update, 250)
  }
  function refreshPop() { pop?.refreshSlots?.() }
  function menuItem(ic, label, run, hint) {
    const b = h('button.menu-item', ic === 'target' ? icon('target') : icon(ic), label, hint ? h('span.hint', hint) : null)
    b.onclick = () => run()
    return b
  }

  // ------------------------------------------------------------------ hotkeys

  const keyName = (hk) => player.keyLabel?.(hk.code) ?? hk.keyLabel ?? hk.code
  const can = () => !!session && running
  // (the objects stay ours: a remapping changes `code` on them, keyName follows)
  const hkSave = { id: 'quicksave', code: 'F9', keyLabel: 'F9', label: 'Quick save', when: can, down: () => saveState('quick') }
  const hkLoad = { id: 'quickload', code: 'F10', keyLabel: 'F10', label: 'Quick load', when: () => !!session, down: () => loadState('quick') }
  const hkRewind = { id: 'rewind', code: 'Backspace', keyLabel: 'Backspace', label: 'Rewind (hold)', when: can, down: () => { if (tl && !over) { rewinding = true; rewAcc = 0; refreshChip() } }, up: () => { if (rewinding) { rewinding = false; acc = 0; refreshChip() } } }
  const hkFast = { id: 'fastforward', code: 'Tab', keyLabel: 'Tab', label: `Fast forward ×${FF_SPEED} (hold)`, when: can, down: () => { player.holdSpeed(FF_SPEED); if (stepMode) setStepMode(false) }, up: () => player.holdSpeed(0) }
  const hkStep = { id: 'framestep', code: 'Period', keyLabel: '.', label: 'Step one frame (Shift: 10)', when: can, down: (e) => stepFrames(e?.shiftKey ? 10 : 1) }
  const hkBack = { id: 'framestepback', code: 'Comma', keyLabel: ',', label: 'One frame back (Shift: 10)', when: can, down: (e) => stepFrames(e?.shiftKey ? -10 : -1) }
  const hkResume = { id: 'stepresume', code: 'Space', keyLabel: 'Space', label: 'Resume from frame-step mode', when: () => can() && stepMode, down: () => setStepMode(false) }
  const hkResume2 = { id: 'stepresume2', code: 'Enter', keyLabel: 'Enter', when: () => can() && stepMode, down: () => setStepMode(false) }
  for (const hk of [hkSave, hkLoad, hkRewind, hkFast, hkStep, hkBack, hkResume, hkResume2]) player.addHotkey(hk)

  const controls = { saveState, loadState, rewindBy, stepFrames, takeOver, setStepMode, copyMomentLink, copyReplayLink, watchReplay, replayCode, openReplayBytes, get startScroll() { return startScroll } }

  function pick() {
    openLevelPicker({ current: entry.level, onPick: (e) => { if (e.level !== entry.level) leaveTestMode(); setLevel(e); start() } })
  }

  player.onRestart = () => { if (session) start() }
  player.onSettings = (key) => {
    if ((key === 'card' || key === 'music' || key === 'fx') && running) {
      // keep the moment: the new session continues from a snapshot of this one
      const snap = tl.snapshot()
      const at = tl.frame
      const log = tl.log.slice(at)
      const wasMode = mode
      const keepScroll = startScroll
      toast('Sound changed')
      start({ scroll: keepScroll, paused: stepMode }).then(() => {
        if (!session || session.level !== snap.level) return
        tl.load(snap, at, log, { keepStart: true })
        startScroll = keepScroll
        if (wasMode === 'replay') takeOver(true)
        player.present(session.image())
        refreshChip()
      })
    }
  }
  window.l2pick = pick

  setLevel(entry)
  // the deep link: what the first start does
  const firstStart = () => {
    const o = { frame: link.frame, paused: link.paused }
    if (linkReplay) o.replay = { log: linkReplay.log, scroll: linkReplay.scroll }
    else {
      if (link.x !== null || link.y !== null) o.scroll = { x: link.x ?? undefined, y: link.y ?? undefined }
      if (link.skill >= 0) o.keys = skillKeys(link.skill)
    }
    link = { frame: 0, paused: false, skill: -1, x: null, y: null }
    linkReplay = null
    return start(o)
  }
  /** the F key of the panel slot holding skill `id` (level file order; empty when the level lacks it) */
  function skillKeys(id) {
    const slot = entry.skills.findIndex((sk) => sk.skillId === id && sk.amount > 0)
    if (slot < 0 || slot > 7) { toast(`${skillName(id)} is not a skill of this level`, { error: true }); return [] }
    return [0x3b + slot]
  }
  if (link.skillAsked && link.skill < 0) toast(`Unknown skill "${link.skillAsked}"`, { error: true })

  if (params.has('autostart')) { firstStart(); return }
  if (testMode) {
    // compact: the editor just showed the level; the click is what lets the page make sound
    player.overlay(h('div.ov-card', { style: { maxWidth: '420px' } },
      h('div.chip.ok', 'Play test'),
      h('h2', entry.name),
      h('p', `${entry.tribe} tribe \u00b7 level ${String(entry.level).padStart(3, '0')} \u00b7 ${entry.time}`),
      h('div.actions',
        h('button.btn.primary.lg', { on: { click: firstStart } }, icon('play'), 'Play test'),
        h('button.btn.lg', { on: { click: backToEditor } }, icon('prev'), 'Back to editor')),
      h('p.fine', 'Enter to start')), { onKey: (e) => { if (e.key === 'Enter') { e.preventDefault(); firstStart() } } })
    return
  }
  // the level card: what you are about to play, and the click that lets the page make sound
  const thumb = h('div', { style: { margin: '0 auto 6px', borderRadius: '10px', overflow: 'hidden', background: '#000', maxWidth: '420px' } })
  levelThumbnail(entry, 420).then((c) => { const copy = h('canvas', { width: c.width, height: c.height, style: { width: '100%', display: 'block' } }); copy.getContext('2d').drawImage(c, 0, 0); thumb.replaceChildren(copy) }).catch(() => {})
  const isReplay = !!linkReplay
  const chips = [h('span.chip', h('span.dot', { style: { color: TRIBE_COLORS[entry.style] } }), `${entry.tribe} tribe`), h('span.chip', `Level ${String(entry.level).padStart(3, '0')}`), h('span.chip', `${entry.time}`)]
  if (isReplay) chips.push(h('span.chip.info', `Replay · ${gameTime(linkReplay.log.length)}`))
  if (link.frame) chips.push(h('span.chip', `from ${gameTime(link.frame)}`))
  player.overlay(h('div.ov-card', { style: { maxWidth: '520px' } },
    thumb,
    h('div', { style: { display: 'flex', gap: '6px', justifyContent: 'center', margin: '12px 0 2px', flexWrap: 'wrap' } }, chips),
    h('h2', entry.name),
    h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px', justifyContent: 'center', margin: '10px 0 0' } }, entry.skills.map((sk) => h('span.chip.info', `${skillName(sk.skillId)} ${sk.amount}`))),
    h('div.actions',
      h('button.btn.primary.lg', { on: { click: firstStart } }, icon('play'), isReplay ? (link.frame ? 'Continue from here' : 'Watch replay') : 'Play level'),
      isReplay ? h('button.btn.lg', { on: { click: () => { linkReplay = null; link = { frame: 0, paused: false, skill: -1, x: null, y: null }; start() } } }, icon('restart'), 'Play it yourself') : h('button.btn.lg', { on: { click: pick } }, icon('list'), 'Other level')),
    h('p.fine', 'Enter to start · controls under ? in the dock')), { onKey: (e) => { if (e.key === 'Enter') { e.preventDefault(); firstStart() } } })
}
