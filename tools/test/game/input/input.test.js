import { describe, it, expect } from 'vitest'
import { createKeyFilter, layoutEvidence, effectiveLayout, US_CHAR_SCAN, GAME_ACTIONS, rebind, loadKeyState } from '../../../src/game/input/keymap.js'
import { createGestureTracker, scrollEdges, LONG_MS, MOVE_PX } from '../../../src/game/input/touch.js'
import { stickVelocity, buttonEdges, DEADZONE, SPEED } from '../../../src/game/input/gamepad.js'
import { SCANCODES } from '../../../src/game/play.js'

const ev = (code, key, extra = {}) => ({ code, key, ...extra })

describe('keymap: keyboard layouts', () => {
  it('US layout goes by position', () => {
    const f = createKeyFilter({ scancodes: SCANCODES, layout: () => 'us' })
    expect(f(ev('KeyY', 'z'))).toBe(0x15) // position Y
    expect(f(ev('F1', 'F1'))).toBe(0x3b)
  })
  it('German layout: letters by the printed character (y/z swapped back)', () => {
    const f = createKeyFilter({ scancodes: SCANCODES, layout: () => 'char' })
    expect(f(ev('KeyY', 'z'))).toBe(0x2c) // prints z -> US Z
    expect(f(ev('KeyZ', 'y'))).toBe(0x15) // prints y -> US Y
    expect(f(ev('KeyY', 'Z', { shiftKey: true }))).toBe(0x2c)
    expect(f(ev('Slash', '-'))).toBe(0x0c) // German '-' sits where US '/' is
    expect(f(ev('Digit7', '/', { shiftKey: true }))).toBe(0x35) // Shift+7 = '/'
    expect(f(ev('Minus', 'ß'))).toBe(SCANCODES.Minus) // no US character: by position
    expect(f(ev('Enter', 'Enter'))).toBe(0x1c) // not a character key
    expect(f(ev('F3', 'F3'))).toBe(0x3d)
    expect(f(ev('Space', ' '))).toBe(0x39)
  })
  it('every US character maps to the key that types it on a US keyboard', () => {
    const f = createKeyFilter({ scancodes: SCANCODES, layout: () => 'char' })
    const codeOf = { a: 'KeyA', m: 'KeyM', 5: 'Digit5', ';': 'Semicolon', ',': 'Comma', '.': 'Period', '/': 'Slash', '=': 'Equal', '[': 'BracketLeft' }
    for (const [ch, code] of Object.entries(codeOf)) expect(US_CHAR_SCAN.get(ch)).toBe(SCANCODES[code])
    expect(f(ev('KeyQ', 'a'))).toBe(SCANCODES.KeyA) // AZERTY too
  })
  it('detects a non-US layout from a key event', () => {
    expect(layoutEvidence(ev('KeyY', 'z'))).toBe(true)
    expect(layoutEvidence(ev('KeyQ', 'a'))).toBe(true)
    expect(layoutEvidence(ev('KeyY', 'y'))).toBe(false)
    expect(layoutEvidence(ev('KeyY', 'Y'))).toBe(false)
    expect(layoutEvidence(ev('Digit1', '1'))).toBe(null)
    expect(layoutEvidence(ev('KeyY', 'z', { ctrlKey: true }))).toBe(null)
    expect(effectiveLayout('auto', true)).toBe('char')
    expect(effectiveLayout('auto', null)).toBe('us')
    expect(effectiveLayout('de', false)).toBe('char')
    expect(effectiveLayout('us', true)).toBe('us')
  })
})

describe('keymap: remapping', () => {
  it('a rebound key sends the action, others keep their own', () => {
    const f = createKeyFilter({ scancodes: SCANCODES, game: { fan: 'KeyF', skill1: 'Digit1' } })
    expect(f(ev('KeyF', 'f'))).toBe(0x39)
    expect(f(ev('Digit1', '1'))).toBe(0x3b)
    expect(f(ev('Space', ' '))).toBe(0x39) // the old key still is Space
    expect(f(ev('KeyG', 'g'))).toBe(SCANCODES.KeyG)
  })
  it('a swap works (explicit bindings win over positions)', () => {
    const f = createKeyFilter({ scancodes: SCANCODES, game: { prevSkill: 'KeyX', nextSkill: 'KeyZ' } })
    expect(f(ev('KeyX', 'x'))).toBe(0x2c)
    expect(f(ev('KeyZ', 'z'))).toBe(0x2d)
  })
  it('rebind takes the key from other actions and page hotkeys, defaults are not stored', () => {
    const state = { layout: 'auto', game: {}, page: {} }
    const hks = [{ id: 'step', label: 'Frame step', code: 'KeyN', defaultCode: 'KeyN' }]
    expect(rebind(state, 'game', 'fan', 'KeyX', hks)).toEqual(['Next skill'])
    expect(state.game).toEqual({ fan: 'KeyX', nextSkill: null })
    expect(rebind(state, 'game', 'pause', 'KeyN', hks)).toEqual(['Frame step'])
    expect(hks[0].code).toBe(null)
    expect(state.page).toEqual({ step: null })
    rebind(state, 'page', 'step', 'KeyN', hks)
    expect(hks[0].code).toBe('KeyN')
    expect(state.page).toEqual({}) // back to its default
    expect(state.game.pause).toBe(null)
    rebind(state, 'game', 'fan', 'Space', hks)
    expect('fan' in state.game).toBe(false)
  })
  it('loads defaults from bad storage', () => {
    const st = { getItem: () => '{nope' }
    expect(loadKeyState(st)).toEqual({ layout: 'auto', game: {}, page: {} })
    expect(loadKeyState({ getItem: () => JSON.stringify({ layout: 'de', game: { fan: 'KeyF' } }) })).toEqual({ layout: 'de', game: { fan: 'KeyF' }, page: {} })
  })
  it('the game actions are the keys of the controls sheet', () => {
    expect(GAME_ACTIONS.map((a) => SCANCODES[a.code])).toEqual(GAME_ACTIONS.map((a) => a.scan))
  })
})

describe('touch gestures', () => {
  const make = () => {
    const log = []
    let timers = []
    const t = createGestureTracker({
      move: (p) => log.push(['move', p.x, p.y]),
      tap: (p) => log.push(['tap', p.x, p.y]),
      longPress: () => log.push(['long']),
      longPressEnd: () => log.push(['longEnd']),
      scroll: (dx, dy) => log.push(['scroll', dx, dy]),
      scrollEnd: () => log.push(['scrollEnd']),
      setTimer: (fn, ms) => { const o = { fn, ms }; timers.push(o); return o },
      clearTimer: (o) => { timers = timers.filter((x) => x !== o) },
    })
    return { t, log, fire: () => { const ts = timers; timers = []; ts.forEach((o) => o.fn()) }, timers: () => timers }
  }
  it('tap', () => {
    const { t, log, timers } = make()
    t.down(1, 50, 60)
    expect(timers()[0].ms).toBe(LONG_MS)
    t.move(1, 53, 62) // jitter below the threshold
    t.up(1)
    expect(log).toEqual([['move', 50, 60], ['tap', 53, 62]])
    expect(timers()).toEqual([])
    expect(t.mode).toBe('idle')
  })
  it('long press = right button until the finger lifts', () => {
    const { t, log, fire } = make()
    t.down(1, 10, 10)
    fire()
    t.up(1)
    expect(log).toEqual([['move', 10, 10], ['long'], ['longEnd']])
  })
  it('drag moves without clicking', () => {
    const { t, log, timers } = make()
    t.down(1, 10, 10)
    t.move(1, 10 + MOVE_PX + 1, 10)
    t.move(1, 40, 20)
    t.up(1)
    expect(log).toEqual([['move', 10, 10], ['move', 21, 10], ['move', 40, 20]])
    expect(timers()).toEqual([])
  })
  it('two fingers scroll, no tap', () => {
    const { t, log } = make()
    t.down(1, 10, 10)
    t.down(2, 30, 10)
    t.move(1, 20, 10)
    t.move(2, 40, 14)
    t.up(1)
    t.move(2, 90, 90) // the remaining finger does nothing
    t.up(2)
    expect(log).toEqual([['move', 10, 10], ['scroll', 5, 0], ['scroll', 5, 2], ['scrollEnd']])
  })
  it('cancel gives no tap', () => {
    const { t, log } = make()
    t.down(1, 10, 10)
    t.up(1, { cancel: true })
    expect(log).toEqual([['move', 10, 10]])
  })
  it('scroll budget -> edges, 8 pixels per frame', () => {
    expect(scrollEdges({ x: 20, y: -3 })).toEqual({ edge: { x: 1, y: 0 }, budget: { x: 12, y: -3 } })
    expect(scrollEdges({ x: -5, y: -9 })).toEqual({ edge: { x: -1, y: -1 }, budget: { x: 3, y: -1 } })
    expect(scrollEdges({ x: 3, y: 0 }).edge).toEqual({ x: 0, y: 0 })
  })
})

describe('gamepad', () => {
  it('dead zone, curve, acceleration', () => {
    expect(stickVelocity(DEADZONE * 0.9, 0)).toEqual({ vx: 0, vy: 0 })
    expect(stickVelocity(1, 0).vx).toBeCloseTo(SPEED)
    expect(stickVelocity(-1, 0).vx).toBeCloseTo(-SPEED)
    expect(stickVelocity(0.5, 0).vx).toBeLessThan(SPEED * 0.3) // fine near the centre
    expect(stickVelocity(1, 0, 5).vx).toBeGreaterThan(SPEED * 2)
    const d = stickVelocity(0.7, 0.7)
    expect(d.vx).toBeCloseTo(d.vy)
  })
  it('button edges', () => {
    expect(buttonEdges([], [true, false, true])).toEqual({ down: [0, 2], up: [] })
    expect(buttonEdges([true, true], [true, false])).toEqual({ down: [], up: [1] })
  })
})
