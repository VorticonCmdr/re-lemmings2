/**
 * One playable level, DOM-free: the browser page (play.js) and the headless test
 * (tools/test/game/playcore.test.js) share this glue.
 *
 *   const s = createPlaySession({ readModule, readFile, level })
 *   s.frame({ mouse, keys, ticks })  -> {exit, ticks}  (l2/mainloop.js runFrame)
 *   s.image()                        -> {width, height, data}  (what the monitor shows)
 *   s.snapshot(base?) / s.restore(snap)  the whole mutable state (savestate.js)
 *   setStartScroll(s, {x, y})        start the level at another scroll position (deep links)
 *
 * The level is set up by l2/setup.js with the full JS VGA (platform/vga.js) so the setup's
 * SetMode / DrawTheBack / ReplaceBack / DrawPanel also produce the screen; then the frame context
 * (l2/mainloop.js) with the same VGA, InitProcess .. MainLoop's head.
 */
import { setupLevel } from './l2/setup.js'
import { createLevelWorld } from './l2/adapter.js'
import { createFrameContext, enterMainLoop, runFrame, RestartGame, ML } from './l2/mainloop.js'
import { takeSnapshot, restoreSnapshot } from './savestate.js'
import { createJsVga, getMemPointerExt } from './platform/vga.js'
import { vgaToRgba } from './vga/image.js'

/** the timer ISR rate: the PIT is calibrated to the vertical retrace (InstallTimerISR) - VGA 320x200 at 70.086 Hz */
export const TIMER_HZ = 25175000 / (800 * 449)
/** MainLoop runs its body once TimerTick >= 4 */
export const MIN_TICKS = 4

/**
 * @param {object} o
 * @param {(name: string) => Uint8Array} o.readModule  `<name>.RKO` bytes
 * @param {(dosPath: string) => Uint8Array|null} o.readFile  game file by DOS path
 * @param {number} o.level  LEVELS\LEVELnnn.DAT number
 * @param {number} [o.lemmings]  lemmings available (default 60)
 * @param {object} [o.poke]  `(m) => void` adjustments of shared variables before the setup
 *   runs StartNewGame's tail (e.g. sound flags), applied after the setup
 */
export function createPlaySession({ readModule, readFile, level, lemmings = 60, poke }) {
  let jv
  const m = setupLevel({
    readModule,
    readFile,
    level,
    lemmings,
    vga: (mm) => {
      jv = createJsVga(mm)
      jv.setWorld(createLevelWorld(mm, { ext: { GetMemPointer: getMemPointerExt(mm) } }))
      return jv.vga
    },
  })
  const slotsBefore = m.kmem.slots.map((x) => x)
  poke?.(m)
  // kernel slots the poke took (the Sound Blaster bank / staging buffer): session state, see savestate.js
  const soundSlots = m.kmem.slots.map((x, i) => (x !== slotsBefore[i] ? i : -1)).filter((i) => i >= 0)
  const ctx = createFrameContext(m, { vga: jv.vga, ext: { GetMemPointer: getMemPointerExt(m) } })
  jv.setWorld(ctx.w)
  enterMainLoop(ctx)
  const s = {
    m,
    ctx,
    hw: jv.hw,
    level,
    soundSlots,
    frame(input) {
      const r = runFrame(ctx, input)
      // the port log is a test aid; in a session nobody reads it and it grows ~600 entries a frame
      jv.hw.log.length = 0
      return r
    },
    snapshot: (base) => takeSnapshot(s, base),
    restore: (snap) => restoreSnapshot(s, snap),
    image: () => vgaToRgba(jv.hw),
    /** the panel counters as the game keeps them */
    stats: () => ({
      released: m.s16(m.at.TotalReleased),
      out: m.s16(m.at.TotalReleased) - m.s16(m.at.TotalIn),
      home: m.s16(m.at.TotalHome),
      lemmings: m.s16(m.L(ML.LemmingsAvailable)),
      time: String.fromCharCode(m.s8(m.L(ML.LevelTime)), 0x3a, m.s8(m.L(ML.LevelTime + 1)), m.s8(m.L(ML.LevelTime + 2))),
    }),
  }
  return s
}

/** the MAP scroll origin: MAP+0 = view x - 20h, MAP+2 = view y (both 0 at the top-left) */
const MAP_X0 = -0x20

/** the range setStartScroll accepts, in view pixels from the top-left: {x: [0, max], y: [0, max]} */
export function scrollRange(s) {
  const { m } = s
  const sx = (v) => (v << 16) >> 16
  return {
    x: [0, Math.max(0, sx(m.s16(m.L(0x5498))) - 0x20 - MAP_X0)],
    y: [sx(m.s16(m.L(0x5496))), Math.max(sx(m.s16(m.L(0x5496))), sx(m.s16(m.L(0x549a))))],
    now: { x: sx(m.s16(m.at.MAP)) - MAP_X0, y: sx(m.s16(m.at.MAP + 2)) },
  }
}

/**
 * Starts the level at another scroll position (view x/y in pixels from the top-left; clamped to
 * the map, x rounded down to 16 pixels, y to 8): the start position RestartGame restores
 * (MapScrollSaved, from the level file) is replaced and the level restarted - the setup draws
 * the screen at that position like it does for a level that starts scrolled. Call before the
 * first frame. The restart's extra pushed return is dropped (a fresh start has one).
 */
export function setStartScroll(s, { x, y } = {}) {
  const { m, ctx } = s
  const r = scrollRange(s)
  // the setup draws from a tile boundary: x in 16-pixel steps (InitVGA rounds MAP+0 down), y in 8
  const clamp = (v, [a, b], now, step) => (v === undefined || v === null || v === '' || Number.isNaN(+v) ? now : Math.max(a, Math.min(Math.floor(b / step) * step, Math.floor(+v / step) * step)))
  const nx = clamp(x, r.x, r.now.x, 16)
  const ny = clamp(y, r.y, r.now.y, 8)
  if (nx === r.now.x && ny === r.now.y) return r.now
  m.ws16(m.L(ML.MapScrollSaved), (nx + MAP_X0) & 0xffff)
  m.ws16(m.L(ML.MapScrollSaved + 2), ny & 0xffff)
  RestartGame(ctx)
  ctx.pushedReturns--
  s.hw.log.length = 0
  return scrollRange(s).now
}
