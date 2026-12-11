/**
 * Touch controls for the player (shell.js), on the game screen:
 *  - tap: a left click where the finger was (the cursor moves there, the button goes down, and
 *    up again TAP_MS later, so that the game - which samples the mouse once per frame - sees it);
 *  - long press (LONG_MS without moving): the right button, held until the finger lifts;
 *  - one-finger drag (past MOVE_PX): moves the cursor, no click;
 *  - two-finger drag: scrolls. The game scrolls while the mouse sits on a screen edge (MoveScreen:
 *    cursor x = 0 / 320, y = 0 / 200 in screen pixels), 8 pixels per game frame; the drag's
 *    distance becomes a budget that each game frame spends by putting the cursor on the edge
 *    (input.onFrame), so the view follows the fingers. The cursor goes back afterwards.
 *
 * The gesture logic is DOM-free (createGestureTracker, scrollEdges) for the tests.
 */

export const TAP_MS = 70
export const LONG_MS = 450
export const MOVE_PX = 10
export const SCROLL_STEP = 8
export const SCROLL_MAX = 64

/**
 * Turns pointer events (ids, CSS-pixel positions, ms timestamps) into gestures.
 * @param {object} cb
 * @param {(p) => void} cb.move  cursor to p = {x, y} (CSS px relative to the screen)
 * @param {(p) => void} cb.tap
 * @param {(p) => void} cb.longPress  right button down
 * @param {() => void} cb.longPressEnd  right button up
 * @param {(dx: number, dy: number) => void} cb.scroll  two-finger drag, CSS px since the last call
 * @param {() => void} cb.scrollEnd
 * @param {(fn: () => void, ms: number) => any} [cb.setTimer]
 * @param {(t: any) => void} [cb.clearTimer]
 */
export function createGestureTracker(cb) {
  const setTimer = cb.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = cb.clearTimer ?? ((t) => clearTimeout(t))
  const pts = new Map() // id -> {x, y}
  let mode = 'idle' // idle | pending | drag | long | scroll | done
  let start = null
  let timer = null
  let mid = null
  const midpoint = () => { const a = [...pts.values()]; return { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 } }
  const cancelTimer = () => { if (timer !== null) { clearTimer(timer); timer = null } }
  return {
    get mode() { return mode },
    down(id, x, y) {
      pts.set(id, { x, y })
      if (pts.size === 1) {
        mode = 'pending'
        start = { x, y }
        cb.move?.({ x, y })
        cancelTimer()
        timer = setTimer(() => { timer = null; if (mode === 'pending') { mode = 'long'; cb.longPress?.(start) } }, LONG_MS)
      } else if (pts.size === 2) {
        cancelTimer()
        if (mode === 'long') cb.longPressEnd?.()
        mode = 'scroll'
        mid = midpoint()
      }
    },
    move(id, x, y) {
      const p = pts.get(id)
      if (!p) return
      p.x = x
      p.y = y
      if (mode === 'scroll' && pts.size >= 2) {
        const m = midpoint()
        cb.scroll?.(m.x - mid.x, m.y - mid.y)
        mid = m
      } else if (mode === 'pending' && Math.hypot(x - start.x, y - start.y) > MOVE_PX) {
        cancelTimer()
        mode = 'drag'
        cb.move?.({ x, y })
      } else if (mode === 'drag' || mode === 'long') {
        cb.move?.({ x, y })
      }
    },
    up(id, { cancel = false } = {}) {
      const p = pts.get(id)
      if (!p) return
      pts.delete(id)
      if (mode === 'pending') {
        cancelTimer()
        if (!cancel) cb.tap?.({ x: p.x, y: p.y })
        mode = pts.size ? 'done' : 'idle'
      } else if (mode === 'long') {
        cb.longPressEnd?.()
        mode = pts.size ? 'done' : 'idle'
      } else if (mode === 'scroll') {
        if (pts.size < 2) { cb.scrollEnd?.(); mode = pts.size ? 'done' : 'idle' } else mid = midpoint()
      } else if (!pts.size) mode = 'idle'
    },
    reset() {
      cancelTimer()
      if (mode === 'long') cb.longPressEnd?.()
      if (mode === 'scroll') cb.scrollEnd?.()
      pts.clear()
      mode = 'idle'
    },
  }
}

/**
 * One game frame of two-finger scrolling: budget {x, y} in screen pixels the view still has to
 * move (positive: right / down) -> the edge to hold the cursor at this frame ({x, y}: -1 / 0 / +1
 * per axis) and the budget left.
 */
export function scrollEdges(budget, step = SCROLL_STEP) {
  const axis = (v) => (v >= step / 2 ? [1, v - step] : v <= -step / 2 ? [-1, v + step] : [0, v])
  const [ex, bx] = axis(budget.x)
  const [ey, by] = axis(budget.y)
  return { edge: { x: ex, y: ey }, budget: { x: bx, y: by } }
}

/**
 * @param {object} player  shell.js createPlayer()
 * @returns {() => void} detach
 */
export function attachTouch(player) {
  const canvas = player.canvas
  const input = player.input
  input.claimTouch(true)
  const toGame = (p) => {
    const r = canvas.getBoundingClientRect()
    return { x: Math.round((p.x / r.width) * 320), y: Math.round((p.y / r.height) * 200) }
  }
  const budget = { x: 0, y: 0 }
  let scrolling = false
  let home = null // the cursor before scrolling
  let rightDown = 0
  const tracker = createGestureTracker({
    move: (p) => { if (!scrolling) { const g = toGame(p); input.moveTo(g.x, g.y) } },
    tap: (p) => {
      const g = toGame(p)
      input.moveTo(g.x, g.y)
      input.press(1)
      setTimeout(() => input.release(1), TAP_MS)
    },
    longPress: () => {
      input.press(2)
      rightDown = performance.now()
      navigator.vibrate?.(12)
    },
    longPressEnd: () => {
      const left = TAP_MS - (performance.now() - rightDown)
      if (left > 0) setTimeout(() => input.release(2), left)
      else input.release(2)
    },
    scroll: (dx, dy) => {
      if (!scrolling) { scrolling = true; const m = input.mouse; home = { x: m.x, y: m.y } }
      const r = canvas.getBoundingClientRect()
      // the view follows the fingers: dragging right shows what is on the left
      budget.x = Math.max(-SCROLL_MAX, Math.min(SCROLL_MAX, budget.x - (dx / r.width) * 320))
      budget.y = Math.max(-SCROLL_MAX, Math.min(SCROLL_MAX, budget.y - (dy / r.height) * 200))
    },
    scrollEnd: () => { budget.x = 0; budget.y = 0 },
  })
  const offFrame = input.onFrame(() => {
    if (!scrolling) return
    const { edge, budget: left } = scrollEdges(budget)
    budget.x = left.x
    budget.y = left.y
    input.moveTo(edge.x < 0 ? 0 : edge.x > 0 ? 320 : home.x, edge.y < 0 ? 0 : edge.y > 0 ? 200 : home.y)
    if (!edge.x && !edge.y && tracker.mode !== 'scroll') { scrolling = false; input.moveTo(home.x, home.y); home = null }
  })

  const local = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] }
  const onDown = (e) => {
    if (e.pointerType !== 'touch') return
    e.preventDefault()
    if (!input.active) return
    canvas.setPointerCapture?.(e.pointerId)
    tracker.down(e.pointerId, ...local(e))
  }
  const onMove = (e) => { if (e.pointerType === 'touch') tracker.move(e.pointerId, ...local(e)) }
  const onUp = (e) => { if (e.pointerType === 'touch') tracker.up(e.pointerId, { cancel: !input.active }) }
  const onCancel = (e) => { if (e.pointerType === 'touch') tracker.up(e.pointerId, { cancel: true }) }
  const noTouchDefault = (e) => e.preventDefault()
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerup', onUp)
  canvas.addEventListener('pointercancel', onCancel)
  canvas.addEventListener('touchstart', noTouchDefault, { passive: false }) // no iOS double-tap zoom / callout
  canvas.addEventListener('touchmove', noTouchDefault, { passive: false })

  if (navigator.maxTouchPoints > 0) player.addHelpSection(['Touch', [
    ['Tap', 'Click (choose a skill, use it on a lemming)'],
    ['Hold', 'Right button (hold about half a second)'],
    ['Drag', 'Move the cursor without clicking'],
    ['Two fingers', 'Drag to scroll the level'],
  ]])

  return () => {
    tracker.reset()
    offFrame()
    input.claimTouch(false)
    canvas.removeEventListener('pointerdown', onDown)
    canvas.removeEventListener('pointermove', onMove)
    canvas.removeEventListener('pointerup', onUp)
    canvas.removeEventListener('pointercancel', onCancel)
    canvas.removeEventListener('touchstart', noTouchDefault)
    canvas.removeEventListener('touchmove', noTouchDefault)
  }
}
