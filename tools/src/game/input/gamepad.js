/**
 * Gamepad controls for the player (shell.js), polled every animation frame (standard mapping):
 *   left stick / d-pad  cursor (dead zone, curve, acceleration while held; the screen edge scrolls)
 *   A  left button          B  right button
 *   LB / RB  previous / next skill (the game's Z / X)
 *   X  fan (Space)          Y  the game's pause (P)
 *   RT held  fast forward (the page's speed x4)
 *   Back / Select  the game's Esc        Start  pause / resume the page
 * The mapping and the stick maths are DOM-free (stickVelocity, buttonEdges) for the tests.
 */
import { toast } from '../../ui/kit.js'

/** standard-mapping button indices */
export const BTN = Object.freeze({ A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 })

/** buttons that send a game key: index -> scan code */
export const KEY_BUTTONS = Object.freeze({ [BTN.LB]: 0x2c, [BTN.RB]: 0x2d, [BTN.X]: 0x39, [BTN.Y]: 0x19, [BTN.BACK]: 0x01 })

export const DEADZONE = 0.18
/** cursor speed at full deflection, screen pixels per second, and the acceleration on top */
export const SPEED = 150
export const ACCEL_MAX = 2.2
export const ACCEL_TIME = 0.9

/**
 * Stick (and d-pad) -> cursor velocity in screen pixels per second.
 * @param {number} ax  -1..1
 * @param {number} ay  -1..1
 * @param {number} held  seconds the cursor has been moving (acceleration)
 */
export function stickVelocity(ax, ay, held = 0) {
  const mag = Math.hypot(ax, ay)
  if (mag < DEADZONE) return { vx: 0, vy: 0 }
  const m = Math.min(1, (mag - DEADZONE) / (1 - DEADZONE))
  const curve = m * m // fine control near the centre
  const accel = 1 + (ACCEL_MAX - 1) * Math.min(1, held / ACCEL_TIME) * m
  const k = (SPEED * curve * accel) / mag
  return { vx: ax * k, vy: ay * k }
}

/** pressed state arrays -> {down: [indices newly pressed], up: [indices released]} */
export function buttonEdges(prev, cur) {
  const down = []
  const up = []
  const n = Math.max(prev.length, cur.length)
  for (let i = 0; i < n; i++) {
    const a = !!prev[i]
    const b = !!cur[i]
    if (b && !a) down.push(i)
    else if (a && !b) up.push(i)
  }
  return { down, up }
}

const pressedOf = (gp) => gp.buttons.map((b, i) => (i === BTN.LT || i === BTN.RT ? b.value > 0.5 || b.pressed : b.pressed))

/**
 * @param {object} player  shell.js createPlayer()
 * @param {object} [o]
 * @param {() => Gamepad[]} [o.getGamepads]
 * @returns {() => void} detach
 */
export function attachGamepad(player, { getGamepads = () => navigator.getGamepads?.() ?? [] } = {}) {
  const input = player.input
  let prev = []
  let held = 0
  let last = 0
  let raf = 0
  let ff = false
  const keysDown = new Set() // scan codes sent as make
  let buttonsDown = 0
  // sub-pixel cursor position (the player keeps integers for mouse input)
  let cx = null
  let cy = null

  function releaseAll() {
    for (const sc of keysDown) input.key(sc, false)
    keysDown.clear()
    if (buttonsDown) input.release(buttonsDown)
    buttonsDown = 0
    if (ff) { player.holdSpeed(0); ff = false }
  }

  function poll(now) {
    raf = requestAnimationFrame(poll)
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0
    last = now
    const pads = [...(getGamepads() ?? [])].filter((g) => g && g.connected !== false)
    const gp = pads.find((g) => g.mapping === 'standard') ?? pads[0]
    if (!gp) { if (prev.length) { releaseAll(); prev = [] } return }
    const cur = pressedOf(gp)
    const { down, up } = buttonEdges(prev, cur)
    prev = cur

    if (down.includes(BTN.START) && player.running) player.setPaused(!player.paused)
    if (!input.active) { releaseAll(); held = 0; cx = null; return }

    // cursor
    let ax = gp.axes[0] ?? 0
    let ay = gp.axes[1] ?? 0
    if (cur[BTN.LEFT]) ax = -1
    if (cur[BTN.RIGHT]) ax = 1
    if (cur[BTN.UP]) ay = -1
    if (cur[BTN.DOWN]) ay = 1
    const { vx, vy } = stickVelocity(ax, ay, held)
    if (vx || vy) {
      held += dt
      const m = input.mouse
      if (cx === null || Math.abs(cx - m.x) >= 1 || Math.abs(cy - m.y) >= 1) { cx = m.x; cy = m.y } // the mouse moved it meanwhile
      cx = Math.max(0, Math.min(320, cx + vx * dt))
      cy = Math.max(0, Math.min(200, cy + vy * dt))
      input.moveTo(Math.round(cx), Math.round(cy))
    } else held = 0

    // buttons
    for (const i of down) {
      if (i === BTN.A) { input.press(1); buttonsDown |= 1 }
      else if (i === BTN.B) { input.press(2); buttonsDown |= 2 }
      else if (i === BTN.RT) { player.holdSpeed(4); ff = true }
      else if (KEY_BUTTONS[i] !== undefined) { input.key(KEY_BUTTONS[i], true); keysDown.add(KEY_BUTTONS[i]) }
    }
    for (const i of up) {
      if (i === BTN.A) { input.release(1); buttonsDown &= ~1 }
      else if (i === BTN.B) { input.release(2); buttonsDown &= ~2 }
      else if (i === BTN.RT && ff) { player.holdSpeed(0); ff = false }
      else if (KEY_BUTTONS[i] !== undefined && keysDown.has(KEY_BUTTONS[i])) { input.key(KEY_BUTTONS[i], false); keysDown.delete(KEY_BUTTONS[i]) }
    }
  }
  raf = requestAnimationFrame(poll)

  const onConnect = (e) => toast(`Gamepad connected: ${shortName(e.gamepad?.id)}`)
  const onDisconnect = (e) => { toast(`Gamepad disconnected: ${shortName(e.gamepad?.id)}`); releaseAll(); prev = [] }
  addEventListener('gamepadconnected', onConnect)
  addEventListener('gamepaddisconnected', onDisconnect)

  const S = ' '
  player.addHelpSection(['Gamepad', [
    [`Left${S}stick / D-pad`, 'Move the cursor (push to an edge to scroll)'],
    ['A', 'Click (left button)'],
    ['B', 'Right button'],
    ['LB / RB', 'Previous / next skill'],
    ['X', 'Fan'],
    ['Y', 'Pause (the game\'s own)'],
    ['RT', 'Hold: fast forward'],
    ['Back', 'Restart the level (Esc)'],
    ['Start', 'Pause / resume the page'],
  ]])

  return () => {
    cancelAnimationFrame(raf)
    releaseAll()
    removeEventListener('gamepadconnected', onConnect)
    removeEventListener('gamepaddisconnected', onDisconnect)
  }
}

const shortName = (id = 'gamepad') => id.replace(/\s*\(.*?Vendor.*?\)\s*/i, ' ').replace(/\s+/g, ' ').trim() || 'gamepad'
