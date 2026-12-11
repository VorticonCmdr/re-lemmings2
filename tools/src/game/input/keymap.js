/**
 * Key remapping and keyboard layouts for the player (shell.js).
 *
 * The game reads PC scan codes (set 1) of a US keyboard: its text entry (the save-slot name,
 * SAVE.GAL's 'getinput') turns them into characters through its own US ScanToAscii table (the
 * BIOS keyboard model in gal/runtime.js biosKey). A German keyboard sends the same codes by
 * position, so 'z' would come out as 'y'. With a non-US layout (setting 'de', or 'auto' when the
 * browser reveals one), character keys are therefore mapped by the character they print
 * (KeyboardEvent.key) to the US scan code producing that character; other keys (F-keys, arrows,
 * Enter, ...) go by position (KeyboardEvent.code).
 *
 * Remapping: each game action (a scan code the game reacts to) can get another key. A rebound key
 * sends the action's scan code; keys not rebound keep their own. Page hotkeys registered through
 * the player's addHotkey are rebound by changing their `code`, kept under their `id`.
 *
 * Stored in localStorage 'l2-port-keys': {layout, game: {actionId: code|null}, page: {hotkeyId: code|null}}.
 */
import { h, icon, modal, toast } from '../../ui/kit.js'

export const STORAGE_KEY = 'l2-port-keys'

/** the game's actions: id, label, default key (KeyboardEvent.code), scan code it sends */
export const GAME_ACTIONS = Object.freeze([
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ id: `skill${n}`, label: `Skill ${n}`, code: `F${n}`, scan: 0x3a + n })),
  { id: 'prevSkill', label: 'Previous skill', code: 'KeyZ', scan: 0x2c },
  { id: 'nextSkill', label: 'Next skill', code: 'KeyX', scan: 0x2d },
  { id: 'fan', label: 'Fan (blow lemmings)', code: 'Space', scan: 0x39 },
  { id: 'pause', label: 'Pause (the game\'s own)', code: 'KeyP', scan: 0x19 },
  { id: 'ff', label: 'Fast forward', code: 'Enter', scan: 0x1c },
  { id: 'restart', label: 'Restart the level', code: 'Escape', scan: 0x01 },
  { id: 'edge', label: 'Toggle edge scrolling', code: 'KeyS', scan: 0x1f },
])

/** US keyboard: printed character -> scan code (unshifted and shifted characters) */
export const US_CHAR_SCAN = (() => {
  const m = new Map()
  const rows = [
    ['1234567890-=', '!@#$%^&*()_+', 0x02],
    ['qwertyuiop[]', 'QWERTYUIOP{}', 0x10],
    ['asdfghjkl;\'`', 'ASDFGHJKL:"~', 0x1e],
  ]
  for (const [lo, hi, base] of rows) for (let i = 0; i < lo.length; i++) { m.set(lo[i], base + i); m.set(hi[i], base + i) }
  m.set('\\', 0x2b); m.set('|', 0x2b)
  const z = 'zxcvbnm,./'
  const Z = 'ZXCVBNM<>?'
  for (let i = 0; i < z.length; i++) { m.set(z[i], 0x2c + i); m.set(Z[i], 0x2c + i) }
  m.set(' ', 0x39)
  return m
})()

/** the codes of character keys (the ones a layout moves around) */
export const isCharCode = (code) => /^(Key[A-Z]|Digit\d|Minus|Equal|BracketLeft|BracketRight|Semicolon|Quote|Backquote|Backslash|IntlBackslash|Comma|Period|Slash)$/.test(code)

/** US layout: code -> printed character (lower case) */
const US_CODE_CHAR = (() => {
  const m = new Map()
  for (const c of 'abcdefghijklmnopqrstuvwxyz') m.set(`Key${c.toUpperCase()}`, c)
  for (const d of '0123456789') m.set(`Digit${d}`, d)
  Object.entries({ Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: '\'', Backquote: '`', Backslash: '\\', Comma: ',', Period: '.', Slash: '/' }).forEach(([k, v]) => m.set(k, v))
  return m
})()

/** German (QWERTZ) labels for the keys that differ from US, for display */
const DE_LABELS = { KeyY: 'Z', KeyZ: 'Y', Minus: 'ß', Equal: '´', BracketLeft: 'Ü', BracketRight: '+', Semicolon: 'Ö', Quote: 'Ä', Backquote: '^', Backslash: '#', Slash: '-', IntlBackslash: '<' }

/**
 * Is this keydown evidence of a non-US layout? A letter key printing a different letter
 * (QWERTZ: KeyY -> 'z', AZERTY: KeyQ -> 'a'), or a digit row printing a non-digit unshifted.
 * Returns true (non-US), false (US-like letter seen) or null (no evidence).
 */
export function layoutEvidence(e) {
  if (!e || typeof e.key !== 'string' || e.key.length !== 1 || e.ctrlKey || e.altKey || e.metaKey) return null
  const us = US_CODE_CHAR.get(e.code)
  if (!us || !/^Key/.test(e.code)) return null
  return e.key.toLowerCase() !== us
}

/** the layout that applies: 'us' or 'char' (by printed character) */
export function effectiveLayout(setting, detected) {
  if (setting === 'de') return 'char'
  if (setting === 'us') return 'us'
  return detected ? 'char' : 'us'
}

/**
 * A KeyboardEvent -> scan code function (undefined: the game does not get the key).
 * @param {object} o
 * @param {object} o.scancodes  code -> scan code (the player's table)
 * @param {object} [o.game]  actionId -> code | null (overrides of GAME_ACTIONS' defaults)
 * @param {() => 'us'|'char'} [o.layout]
 */
export function createKeyFilter({ scancodes, game = {}, layout = () => 'us' }) {
  const table = typeof scancodes === 'function' ? scancodes : () => scancodes
  // explicitly rebound keys -> the action's scan code
  const bound = new Map()
  // default keys whose action moved away and that some other action now uses: nothing to send of their own
  for (const a of GAME_ACTIONS) {
    if (!(a.id in game)) continue
    const c = game[a.id]
    if (c) bound.set(c, a.scan)
  }
  return (e) => {
    if (bound.has(e.code)) return bound.get(e.code)
    const t = table()
    if (layout() === 'char' && isCharCode(e.code) && typeof e.key === 'string' && e.key.length === 1) {
      const sc = US_CHAR_SCAN.get(e.key)
      if (sc !== undefined) return sc
    }
    return t[e.code]
  }
}

/** the code each action uses now */
export function actionCode(a, game) { return a.id in game ? game[a.id] : a.code }

/** binding `code` to action `id` frees it from any other action / hotkey: returns the ids that lost it */
export function rebind(state, kind, id, code, hotkeys = []) {
  const lost = []
  if (code) {
    for (const a of GAME_ACTIONS) {
      if ((kind !== 'game' || a.id !== id) && actionCode(a, state.game) === code) { state.game[a.id] = null; lost.push(a.label) }
    }
    for (const hk of hotkeys) {
      if ((kind !== 'page' || hotkeyKey(hk) !== id) && hk.code === code) { hk.code = null; if (hk.id) state.page[hk.id] = null; lost.push(hk.label ?? hk.id) }
    }
  }
  if (kind === 'game') {
    const a = GAME_ACTIONS.find((x) => x.id === id)
    if (a && code === a.code) delete state.game[id]
    else state.game[id] = code
  } else {
    const hk = hotkeys.find((x) => hotkeyKey(x) === id)
    if (hk) {
      hk.code = code
      if (hk.id) { if (code === hk.defaultCode) delete state.page[hk.id]; else state.page[hk.id] = code }
    }
  }
  return lost
}
const hotkeyKey = (hk) => hk.id ?? hk.label ?? hk.defaultCode

export function loadKeyState(storage = globalThis.localStorage) {
  let s = {}
  try { s = JSON.parse(storage?.getItem(STORAGE_KEY) ?? '{}') ?? {} } catch { /* defaults */ }
  return { layout: ['auto', 'us', 'de'].includes(s.layout) ? s.layout : 'auto', game: { ...(s.game ?? {}) }, page: { ...(s.page ?? {}) } }
}

/**
 * @param {object} player  shell.js createPlayer()
 * @returns {() => void} detach
 */
export function attachKeymap(player) {
  const state = loadKeyState()
  const save = () => localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  let detected = null // non-US layout seen
  let layoutMap = null
  navigator.keyboard?.getLayoutMap?.().then((m) => {
    layoutMap = m
    const y = m.get('KeyY')
    const q = m.get('KeyQ')
    if (y && q && detected === null) detected = y !== 'y' || q !== 'q'
    refreshLabels()
  }).catch(() => {})
  const onEvidence = (e) => {
    const ev = layoutEvidence(e)
    if (ev === true && !detected) { detected = true; refreshLabels() }
  }
  addEventListener('keydown', onEvidence, true)
  const layout = () => effectiveLayout(state.layout, detected)

  let filter = null
  const build = () => { filter = createKeyFilter({ scancodes: () => player.scancodes, game: state.game, layout }) }
  build()
  // the evidence is checked first, so that the very key revealing the layout is mapped right
  player.setKeyFilter((e) => { if (e.type === 'keydown') onEvidence(e); return filter(e) })

  /** what the key `code` is labelled on this keyboard */
  const label = (code) => {
    if (!code) return '–'
    const named = { Escape: 'Esc', Space: 'Space', Enter: 'Enter', Backspace: '⌫', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', ShiftLeft: 'Shift', ShiftRight: 'R-Shift', ControlLeft: 'Ctrl', NumpadEnter: 'Num Enter' }
    if (named[code]) return named[code]
    if (isCharCode(code)) {
      const ch = layoutMap?.get(code) ?? (layout() === 'char' && state.layout === 'de' ? DE_LABELS[code]?.toLowerCase() : null) ?? US_CODE_CHAR.get(code)
      if (ch) return ch.toUpperCase()
    }
    return code.replace(/^Key|^Digit/, '').replace(/^Numpad/, 'Num ')
  }
  player.setKeyLabeler(label)
  /** an action's key as printed: by character for a default character key in 'char' mode (that key is what sends it) */
  const actionLabel = (a) => {
    if (!(a.id in state.game) && layout() === 'char' && isCharCode(a.code)) return US_CODE_CHAR.get(a.code).toUpperCase()
    return label(actionCode(a, state.game))
  }

  function refreshLabels() {
    const c = (id) => actionLabel(GAME_ACTIONS.find((a) => a.id === id))
    const skills = GAME_ACTIONS.slice(0, 8).map((a) => actionCode(a, state.game))
    const defaultSkills = skills.every((code, i) => code === `F${i + 1}`)
    player.setGameKeyLabels({
      skills: defaultSkills ? 'F1 … F8' : skills.map(label).join(' '),
      prevNext: `${c('prevSkill')} / ${c('nextSkill')}`,
      fan: c('fan'), pause: c('pause'), ff: c('ff'), restart: c('restart'), edge: c('edge'),
    })
  }
  refreshLabels()

  // page hotkeys: restore kept bindings as they register
  const offHk = player.onHotkeyAdded((hk) => { if (hk.id && hk.id in state.page) hk.code = state.page[hk.id] })

  // ---- the Keys dialog
  function open() {
    let capturing = null // {kind, id, row}
    const body = h('div.keys-dialog')
    const layoutSeg = h('div.seg', [['auto', 'Automatic'], ['us', 'US (QWERTY)'], ['de', 'German (QWERTZ)']].map(([v, text]) => {
      const b = h('button', { 'aria-pressed': String(state.layout === v) }, text)
      b.onclick = () => { state.layout = v; save(); for (const x of layoutSeg.children) x.setAttribute('aria-pressed', String(x === b)); refreshLabels(); render() }
      return b
    }))
    const layoutNote = h('p.muted', { style: { margin: '6px 0 0', fontSize: '12px' } })
    const note = h('div.muted', { style: { minHeight: '18px', fontSize: '12px', margin: '8px 0 0' } })
    const list = h('div', { style: { display: 'grid', gridTemplateColumns: '1fr auto auto', gap: '2px 8px', alignItems: 'center' } })

    const row = (kind, id, text, code, isDefault, shown = code && label(code)) => {
      const keyBtn = h('button.btn.sm', { style: { minWidth: '92px', justifyContent: 'center' }, title: 'Click, then press a key' }, code ? h('kbd', shown) : h('span.muted', 'none'))
      keyBtn.classList.toggle('primary', capturing?.kind === kind && capturing?.id === id)
      if (capturing?.kind === kind && capturing?.id === id) keyBtn.replaceChildren('Press a key…')
      keyBtn.onclick = () => { capturing = capturing?.id === id && capturing?.kind === kind ? null : { kind, id }; note.textContent = capturing ? 'Press the new key (any key, Esc included). Click the button again to cancel.' : ''; render() }
      const clearBtn = h('button.btn.ghost.sm.icon', { title: isDefault ? 'Default' : 'Back to the default', 'aria-label': 'Reset', disabled: isDefault }, icon('restart'))
      clearBtn.onclick = () => {
        if (kind === 'game') delete state.game[id]
        else { const hk = player.hotkeys.find((x) => hotkeyKey(x) === id); if (hk) { hk.code = hk.defaultCode; if (hk.id) delete state.page[hk.id] } }
        commit()
      }
      list.append(h('span', { style: { padding: '5px 0' } }, text), keyBtn, clearBtn)
    }
    function render() {
      list.replaceChildren()
      list.append(h('div.menu-label', { style: { gridColumn: '1 / -1', padding: '4px 0' } }, 'Game'))
      for (const a of GAME_ACTIONS) row('game', a.id, a.label, actionCode(a, state.game), !(a.id in state.game), actionLabel(a))
      const hks = player.hotkeys.filter((hk) => hk.label)
      if (hks.length) {
        list.append(h('div.menu-label', { style: { gridColumn: '1 / -1', padding: '12px 0 4px' } }, 'This page'))
        for (const hk of hks) row('page', hotkeyKey(hk), hk.label + (hk.id ? '' : ' (not kept)'), hk.code, hk.code === hk.defaultCode)
      }
      const lay = layout()
      layoutNote.textContent = state.layout === 'auto'
        ? `Detected: ${lay === 'char' ? 'a non-US layout - letters and punctuation go by what is printed on the key' : 'US layout (or not known yet: it is detected as you type)'}.`
        : lay === 'char' ? 'Letters and punctuation go by what is printed on the key (y and z, symbols), as the game expects a US keyboard.' : 'Keys go by their position on a US keyboard.'
    }
    function commit() { save(); build(); refreshLabels(); render() }
    const onKey = (e) => {
      if (!capturing) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (e.repeat || /^(Shift|Control|Alt|Meta)/.test(e.code)) return
      const lost = rebind(state, capturing.kind, capturing.id, e.code, player.hotkeys)
      capturing = null
      note.textContent = lost.length ? `${label(e.code)} was taken from: ${lost.join(', ')}` : ''
      commit()
    }
    addEventListener('keydown', onKey, true)
    const resetAll = h('button.btn', { on: { click: () => {
      state.game = {}
      state.page = {}
      for (const hk of player.hotkeys) hk.code = hk.defaultCode
      note.textContent = 'All keys are back to their defaults.'
      commit()
    } } }, icon('restart'), 'Reset all to defaults')
    body.append(
      h('div.menu-label', { style: { padding: '0 0 6px' } }, 'Keyboard layout'), layoutSeg, layoutNote,
      h('div', { style: { height: '14px' } }),
      list, note,
      h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', marginTop: '14px', flexWrap: 'wrap' } },
        h('span.muted', { style: { fontSize: '12px' } }, 'Keys you do not rebind keep their own meaning (letters for typing names).'), resetAll))
    render()
    modal('Keys', body, { narrow: true, onClose: () => removeEventListener('keydown', onKey, true) })
  }
  const offItem = player.addDisplayItem({ label: 'Keys & layout…', icon: 'settings', run: open })
  player.openKeys = open

  return () => {
    removeEventListener('keydown', onEvidence, true)
    player.setKeyFilter(null)
    offHk()
    offItem()
    delete player.openKeys
  }
}
