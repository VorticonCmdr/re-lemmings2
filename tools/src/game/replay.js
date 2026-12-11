/**
 * Input recording, replays and the rewindable timeline of a play session (DOM-free; play.js is
 * the browser side, tools/test/game/savestate.test.js the proof).
 *
 * The game is deterministic: a level is fully defined by its number, the start options
 * (lemmings, start scroll) and the input of every game frame - the mouse as INT 33h reports it
 * (INPUT units, x 18h..158h, y 8..0D0h), the button bits, the scan codes delivered that frame
 * and the timer ticks before the body ran. Sound settings do not matter (they only change what
 * the drivers are asked to play).
 *
 *   const log = new InputLog()                 // one record per game frame
 *   const tl = createTimeline(session, {log})  // runs frames, records, keeps checkpoints
 *   tl.step(input)                             // live: run + record (drops a discarded future)
 *   tl.replayStep()                            // replay: run the recorded frame tl.frame
 *   tl.seek(f)                                 // any recorded frame: nearest checkpoint + re-simulation
 *
 * Replay file / link (`encodeReplay` -> bytes, `replayToCode` -> URL-safe text):
 *   'L2R' version(1) | varint level | varint flags (bit 0: start scroll) | [zigzag x, zigzag y]
 *   | varint lemmings | varint frames | runs
 * runs: varint n = frames equal to the previous one (same mouse, buttons, ticks; no keys),
 * then, unless all frames are covered, one changed frame: mask byte (1 x, 2 y, 4 buttons,
 * 8 keys, 16 ticks), zigzag dx, zigzag dy, buttons byte, varint key count + scan codes, ticks
 * byte (each only when its bit is set). The first frame is compared with the frame context's
 * initial mouse (x 0B8h, y 60h, no buttons, 4 ticks). The code is that, raw-deflated, base64url.
 */
import { deflate, inflate, toBase64Url, fromBase64Url } from './savestate.js'

export const START_MOUSE = Object.freeze({ x: 0xb8, y: 0x60, buttons: 0 })
export const DEFAULT_TICKS = 4

/** per-frame input records: parallel arrays, keys sparse */
export class InputLog {
  constructor() {
    this.x = []
    this.y = []
    this.b = []
    this.t = []
    /** frame -> [scan codes] */
    this.keys = new Map()
  }

  get length() { return this.x.length }

  /** appends the effective input of the next frame (mouse is the full state, not a delta) */
  push({ mouse, keys, ticks }) {
    const f = this.x.length
    this.x.push(mouse.x | 0)
    this.y.push(mouse.y | 0)
    this.b.push((mouse.buttons ?? 0) & 0xff)
    this.t.push(ticks ?? DEFAULT_TICKS)
    if (keys?.length) this.keys.set(f, keys.slice())
  }

  /** the runFrame input of frame f */
  get(f) {
    return { mouse: { x: this.x[f], y: this.y[f], buttons: this.b[f] }, keys: this.keys.get(f) ?? [], ticks: this.t[f] }
  }

  /** keeps frames [0, n) */
  truncate(n) {
    if (n >= this.length) return
    this.x.length = n; this.y.length = n; this.b.length = n; this.t.length = n
    for (const f of this.keys.keys()) if (f >= n) this.keys.delete(f)
  }

  /** a copy of frames [0, n) */
  slice(n = this.length) {
    const o = new InputLog()
    o.x = this.x.slice(0, n); o.y = this.y.slice(0, n); o.b = this.b.slice(0, n); o.t = this.t.slice(0, n)
    for (const [f, k] of this.keys) if (f < n) o.keys.set(f, k.slice())
    return o
  }
}

// ------------------------------------------------------------------------- binary form

class Writer {
  constructor() { this.a = [] }
  byte(v) { this.a.push(v & 0xff) }
  varint(v) { v = Math.floor(v); while (v >= 0x80) { this.a.push((v & 0x7f) | 0x80); v = Math.floor(v / 128) } this.a.push(v) }
  zigzag(v) { this.varint(v < 0 ? -2 * v - 1 : 2 * v) }
  bytes() { return Uint8Array.from(this.a) }
}
class Reader {
  constructor(b) { this.b = b; this.i = 0 }
  byte() { if (this.i >= this.b.length) throw new Error('replay data ends early'); return this.b[this.i++] }
  varint() { let v = 0; let k = 1; for (;;) { const c = this.byte(); v += (c & 0x7f) * k; if (!(c & 0x80)) return v; k *= 128 } }
  zigzag() { const v = this.varint(); return v % 2 ? -(v + 1) / 2 : v / 2 }
}

export const REPLAY_VERSION = 1

/**
 * @param {object} r
 * @param {number} r.level
 * @param {InputLog} r.log
 * @param {number} [r.frames]  frames to keep (default all)
 * @param {{x: number, y: number}|null} [r.scroll]  start scroll (setStartScroll), null = the level's
 * @param {number} [r.lemmings]  default 60
 */
export function encodeReplay({ level, log, frames = log.length, scroll = null, lemmings = 60 }) {
  const w = new Writer()
  w.byte(0x4c); w.byte(0x32); w.byte(0x52); w.byte(REPLAY_VERSION)
  w.varint(level)
  w.varint(scroll ? 1 : 0)
  if (scroll) { w.zigzag(scroll.x); w.zigzag(scroll.y) }
  w.varint(lemmings)
  w.varint(frames)
  let px = START_MOUSE.x
  let py = START_MOUSE.y
  let pb = 0
  let pt = DEFAULT_TICKS
  let same = 0
  for (let f = 0; f < frames; f++) {
    const keys = log.keys.get(f)
    const x = log.x[f]; const y = log.y[f]; const b = log.b[f]; const t = log.t[f]
    const mask = (x !== px ? 1 : 0) | (y !== py ? 2 : 0) | (b !== pb ? 4 : 0) | (keys?.length ? 8 : 0) | (t !== pt ? 16 : 0)
    if (!mask) { same++; continue }
    w.varint(same)
    same = 0
    w.byte(mask)
    if (mask & 1) w.zigzag(x - px)
    if (mask & 2) w.zigzag(y - py)
    if (mask & 4) w.byte(b)
    if (mask & 8) { w.varint(keys.length); for (const k of keys) w.byte(k) }
    if (mask & 16) w.byte(t)
    px = x; py = y; pb = b; pt = t
  }
  w.varint(same)
  return w.bytes()
}

/** bytes -> {level, scroll, lemmings, log} */
export function decodeReplay(bytes) {
  const r = new Reader(bytes)
  if (r.byte() !== 0x4c || r.byte() !== 0x32 || r.byte() !== 0x52) throw new Error('not a Lemmings 2 replay')
  const v = r.byte()
  if (v !== REPLAY_VERSION) throw new Error(`replay version ${v} is not supported`)
  const level = r.varint()
  const flags = r.varint()
  const scroll = flags & 1 ? { x: r.zigzag(), y: r.zigzag() } : null
  const lemmings = r.varint()
  const frames = r.varint()
  const log = new InputLog()
  let x = START_MOUSE.x
  let y = START_MOUSE.y
  let b = 0
  let t = DEFAULT_TICKS
  while (log.length < frames) {
    const same = r.varint()
    for (let i = 0; i < same && log.length < frames; i++) log.push({ mouse: { x, y, buttons: b }, ticks: t })
    if (log.length >= frames) break
    const mask = r.byte()
    if (mask & 1) x += r.zigzag()
    if (mask & 2) y += r.zigzag()
    if (mask & 4) b = r.byte()
    let keys = []
    if (mask & 8) { const n = r.varint(); keys = Array.from({ length: n }, () => r.byte()) }
    if (mask & 16) t = r.byte()
    log.push({ mouse: { x, y, buttons: b }, keys, ticks: t })
  }
  return { level, scroll, lemmings, log }
}

/** replay -> URL-safe text (deflate-raw + base64url) */
export async function replayToCode(r) { return toBase64Url(await deflate(encodeReplay(r))) }
export async function replayFromCode(code) { return decodeReplay(await inflate(fromBase64Url(code))) }
/** .l2r file bytes = the deflated binary */
export async function replayToFile(r) { return deflate(encodeReplay(r)) }
export async function replayFromFile(bytes) { return decodeReplay(await inflate(bytes)) }

// ------------------------------------------------------------------------- timeline

/**
 * A session with its input log and checkpoints (savestate.js snapshots, each sharing unchanged
 * pages with its predecessor): one every `interval` frames; beyond `max` the one farthest from
 * the current frame is dropped, preferring frames off the `sparse` grid, so the timeline stays
 * dense around where the player is and coarse elsewhere; the first checkpoint is always kept.
 * Seeking re-simulates from the nearest checkpoint at or before the target, adding the missing
 * checkpoints on the way (a second seek nearby is cheap).
 *
 * @param {object} session  playcore.js createPlaySession (fresh: before its first frame, or at
 *   `startFrame` when `start` is a snapshot of that frame)
 * @param {object} [o]
 * @param {InputLog} [o.log]  recorded input (a replay); frames past the session's position are
 *   the "future" seek and replayStep can reach
 * @param {(r) => void} [o.onFrame]  after every simulated frame (sound: consume/clear driverLog)
 */
export function createTimeline(session, { log = new InputLog(), interval = 17, max = 128, sparse = 170, startFrame = 0, start = null, onFrame } = {}) {
  const cps = [] // [{frame, snap}] ascending
  let frame = startFrame
  let exit = null

  /** index of the last checkpoint at or before f */
  const before = (f) => { let i = cps.length - 1; while (i > 0 && cps[i].frame > f) i--; return i }

  function checkpoint() {
    const i = before(frame)
    if (cps[i]?.frame === frame) return
    cps.splice(i + 1, 0, { frame, snap: session.snapshot(cps[i]?.snap) })
    while (cps.length > max) {
      let pick = -1
      let far = -1
      for (const grid of [false, true]) {
        for (let j = 1; j < cps.length; j++) {
          if (!grid && cps[j].frame % sparse === 0) continue
          const d = Math.abs(cps[j].frame - frame)
          if (d > far) { far = d; pick = j }
        }
        if (pick > 0) break
      }
      if (pick <= 0) break
      cps.splice(pick, 1)
    }
  }

  function run(input) {
    const r = session.frame(input)
    frame++
    exit = r.exit
    onFrame?.(r)
    if (exit !== 'MLOut' && frame % interval === 0) checkpoint()
    return r
  }

  if (start) cps.push({ frame, snap: start })
  else checkpoint()

  const tl = {
    session,
    log,
    get frame() { return frame },
    /** frames recorded (>= frame when a future is kept) */
    get length() { return log.length },
    /** the result of the last frame run ('MLOut': the level is over, no more frames) */
    get exit() { return exit },
    get ended() { return exit === 'MLOut' },
    /** the earliest frame seek can reach */
    get earliest() { return cps[0].frame },
    get checkpoints() { return cps },
    /** live play: records `input` (runFrame's; a missing mouse = unchanged) for this frame (dropping any recorded future) and runs it */
    step(input) {
      if (exit === 'MLOut') throw new Error('the level is over')
      log.truncate(frame)
      log.push({ mouse: { ...session.ctx.mouse, ...input.mouse }, keys: input.keys, ticks: input.ticks })
      return run(log.get(frame))
    },
    /** replays the recorded frame at the head; null at the end of the log */
    replayStep() {
      if (frame >= log.length || exit === 'MLOut') return null
      return run(log.get(frame))
    },
    /**
     * Moves to frame f (earliest .. log.length): restores the nearest checkpoint at or before f
     * (unless the head is already between it and f) and re-simulates the recorded input.
     */
    seek(f) {
      f = Math.max(cps[0].frame, Math.min(log.length, Math.floor(f)))
      if (f === frame && exit !== 'MLOut') return frame
      const i = before(f)
      if (f < frame || exit === 'MLOut' || cps[i].frame > frame) {
        session.restore(cps[i].snap)
        frame = cps[i].frame
        exit = null
      }
      while (frame < f) {
        const r = run(log.get(frame))
        if (r.exit === 'MLOut') break
      }
      return frame
    },
    /** a snapshot of the current frame (save states) */
    snapshot() { return session.snapshot(cps[before(frame)]?.snap) },
    /**
     * Jumps to a save state taken at frame `atFrame` whose input up to then is `stateLog`;
     * `keepStart`: the timeline's first checkpoint is still valid (same level and start), so
     * rewinding past the state's frame works (re-simulated from there).
     */
    load(snap, atFrame, stateLog, { keepStart = false } = {}) {
      session.restore(snap)
      if (stateLog) { log.truncate(0); for (let f = 0; f < stateLog.length; f++) log.push(stateLog.get(f)) }
      log.truncate(atFrame)
      const first = cps[0]
      cps.length = 0
      if (keepStart && first && first.frame < atFrame) cps.push(first)
      cps.push({ frame: atFrame, snap })
      frame = atFrame
      exit = null
    },
  }
  return tl
}
