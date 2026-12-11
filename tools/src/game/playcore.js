/**
 * One playable level, DOM-free: the browser page (play.js) and the headless test
 * (tools/test/game/playcore.test.js) share this glue.
 *
 *   const s = createPlaySession({ readModule, readFile, level })
 *   s.frame({ mouse, keys, ticks })  -> {exit, ticks}  (l2/mainloop.js runFrame)
 *   s.image()                        -> {width, height, data}  (what the monitor shows)
 *
 * The level is set up by l2/setup.js with the full JS VGA (platform/vga.js) so the setup's
 * SetMode / DrawTheBack / ReplaceBack / DrawPanel also produce the screen; then the frame context
 * (l2/mainloop.js) with the same VGA, InitProcess .. MainLoop's head.
 */
import { setupLevel } from './l2/setup.js'
import { createLevelWorld } from './l2/adapter.js'
import { createFrameContext, enterMainLoop, runFrame, ML } from './l2/mainloop.js'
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
  poke?.(m)
  const ctx = createFrameContext(m, { vga: jv.vga, ext: { GetMemPointer: getMemPointerExt(m) } })
  jv.setWorld(ctx.w)
  enterMainLoop(ctx)
  return {
    m,
    ctx,
    hw: jv.hw,
    level,
    frame: (input) => runFrame(ctx, input),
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
}
