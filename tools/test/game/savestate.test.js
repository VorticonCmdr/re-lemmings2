// Snapshots, save states, the rewindable timeline and replays (src/game/savestate.js,
// src/game/replay.js) on real levels: the session must be exactly reproducible from a snapshot
// (same session, a fresh session, the serialized + compressed form), from a seek, and from a
// replay code.
import { describe, it, expect } from 'vitest'
import { readAsset } from '../testutil.js'
import { readGameFile } from './l2/harness.js'
import { makeScript } from './l2/mainloop-script.js'
import { createPlaySession, setStartScroll, scrollRange } from '../../src/game/playcore.js'
import { soundPoke } from '../../src/game/platform/sound.js'
import { encodeSnapshot, decodeSnapshot, deflate, inflate, hashBytes, snapshotOwnBytes } from '../../src/game/savestate.js'
import { InputLog, createTimeline, encodeReplay, decodeReplay, replayToCode, replayFromCode } from '../../src/game/replay.js'
import { SCAN } from '../../src/game/l2/input.js'

const readModule = (n) => readAsset(`${n}.RKO`)
const session = (level, o = {}) => createPlaySession({ readModule, readFile: readGameFile, level, ...o })

/**
 * FNV-1a over 32-bit words (the fingerprints hash ~1.6 MB per frame; byte-wise hashing made
 * this file block its worker long enough for vitest's RPC to time out under a full run)
 */
function hashWords(b, h = 0x811c9dc5) {
  const n = b.byteLength >>> 2
  const w = (b.byteOffset & 3) === 0 ? new Uint32Array(b.buffer, b.byteOffset, n) : new Uint32Array(Uint8Array.from(b.subarray(0, n * 4)).buffer)
  for (let i = 0; i < n; i++) h = Math.imul(h ^ w[i], 0x01000193)
  for (let i = n * 4; i < b.byteLength; i++) h = Math.imul(h ^ b[i], 0x01000193)
  return h >>> 0
}

/** what a frame leaves behind: memory, VRAM, the shown image, the counters */
function fingerprint(s) {
  return {
    mem: hashWords(s.m.mem),
    vram: s.hw.planes.reduce((h, p) => hashWords(p, h), 0x811c9dc5),
    image: hashWords(s.image().data),
    stats: JSON.stringify(s.stats()),
  }
}

/** runs `inputs`, a fingerprint after every frame (stops after MLOut) */
function play(s, inputs) {
  const out = []
  for (const input of inputs) {
    const r = s.frame(input)
    out.push({ exit: r.exit, ...fingerprint(s) })
    if (r.exit === 'MLOut') break
  }
  return out
}

/** scripted inputs for `n` frames generated against a live session (the script reads its memory) */
function scripted(s, seed, n, from = 0, opts = {}) {
  const script = makeScript(seed, opts)
  const inputs = []
  for (let f = 0; f < n; f++) {
    const input = script(from + f, s.m)
    inputs.push(input)
    if (s.frame(input).exit === 'MLOut') break
  }
  return inputs
}

describe('snapshots (savestate.js)', () => {
  for (const level of [10, 47]) {
    it(`LEVEL${String(level).padStart(3, '0')}: restore reproduces the next frames exactly (same session, fresh session, serialized)`, { timeout: 60000 }, async () => {
      const a = session(level)
      scripted(a, level, 150)
      const snap = a.snapshot()
      // the next frames' input: generated once (live), then fixed
      const probe = session(level)
      probe.restore(snap)
      const inputs = scripted(probe, level + 1000, 250, 150)
      const ref = play(a, inputs)
      expect(ref.length).toBeGreaterThan(100)
      expect(a.stats().released).toBeGreaterThan(0)

      // same session, restored
      a.restore(snap)
      expect(play(a, inputs)).toEqual(ref)

      // a fresh session of the same level
      const b = session(level)
      b.restore(snap)
      expect(play(b, inputs)).toEqual(ref)

      // encoded, deflated, inflated, decoded, into another fresh session
      const packed = await deflate(encodeSnapshot(snap))
      expect(packed.length).toBeLessThan(400 * 1024)
      const c = session(level)
      c.restore(decodeSnapshot(await inflate(packed)))
      expect(play(c, inputs)).toEqual(ref)

      // PROCESS's code copy is never written (it is not part of a snapshot)
      expect(hashBytes(a.ctx.w.code)).toBe(hashBytes(session(level).ctx.w.code))
    })
  }

  it('a snapshot from a Sound Blaster session restores into an AdLib one and plays the same', { timeout: 60000 }, () => {
    const voc = readAsset('MUSIC/SBLAST.VOC')
    const sb = session(10, { poke: soundPoke('sblast', { voc }) })
    const ad = session(10, { poke: soundPoke('adlib') })
    expect(sb.soundSlots.length).toBe(2)
    const inputs = scripted(session(10), 10, 300)
    for (const s of [sb, ad]) for (const i of inputs.slice(0, 120)) s.frame(i)
    const snap = sb.snapshot()
    ad.restore(snap)
    sb.restore(snap)
    const rest = inputs.slice(120)
    const ra = play(ad, rest).map(({ stats, image, vram }) => ({ stats, image, vram }))
    const rb = play(sb, rest).map(({ stats, image, vram }) => ({ stats, image, vram }))
    expect(ra).toEqual(rb)
    // the AdLib session's sound flags are its own
    expect(ad.m.s16(ad.m.L(0x5d2c))).toBe(0)
  })

  it('snapshots taken one second apart share unchanged pages', () => {
    const s = session(10)
    const inputs = scripted(session(10), 3, 200)
    const snaps = []
    inputs.forEach((i, f) => { s.frame(i); if (f % 17 === 16) snaps.push(s.snapshot(snaps.at(-1))) })
    const seen = new Set()
    const own = snaps.map((sn) => { const n = snapshotOwnBytes(sn, seen); for (const p of [...sn.mem, ...sn.vram.flat()]) seen.add(p); return n })
    // the first holds everything, later ones a fraction
    expect(own[0]).toBe(0x110000 + 0x40000)
    const avg = own.slice(1).reduce((a, b) => a + b, 0) / (own.length - 1)
    expect(avg).toBeLessThan(400 * 1024)
  })
})

describe('timeline (replay.js createTimeline)', () => {
  it('seek reproduces any earlier and later frame of the recording', { timeout: 60000 }, () => {
    const inputs = scripted(session(47), 47, 400)
    // reference fingerprints of a straight run
    const ref = play(session(47), inputs)
    const tl = createTimeline(session(47))
    for (const i of inputs) tl.step(i)
    expect(tl.frame).toBe(inputs.length)
    for (const f of [399, 5, 0, 17, 18, 250, 333, 100, 400, 1]) {
      tl.seek(f)
      expect(tl.frame).toBe(f)
      if (f > 0) expect(fingerprint(tl.session), `frame ${f}`).toEqual((({ exit, ...r }) => r)(ref[f - 1]))
    }
    // rewinding then playing on with new input drops the old future
    tl.seek(200)
    tl.step({ mouse: { x: 0x60, y: 0x60, buttons: 0 }, keys: [SCAN.P], ticks: 4 })
    expect(tl.length).toBe(201)
  })

  it('a checkpoint budget keeps the timeline dense near the head', () => {
    const tl = createTimeline(session(10), { max: 20 })
    const inputs = scripted(session(10), 9, 600)
    for (const i of inputs) tl.step(i)
    const frames = tl.checkpoints.map((c) => c.frame)
    expect(frames.length).toBeLessThanOrEqual(20)
    expect(frames[0]).toBe(0)
    expect(frames.at(-1)).toBe(Math.floor(inputs.length / 17) * 17)
    tl.seek(30)
    expect(tl.frame).toBe(30)
  })
})

describe('replays (replay.js)', () => {
  it('encode/decode keeps every frame of the input', () => {
    const log = new InputLog()
    const inputs = scripted(session(10), 5, 300)
    const s = session(10)
    for (const i of inputs) { s.frame(i); log.push({ mouse: { ...s.ctx.mouse }, keys: i.keys, ticks: i.ticks ?? 4 }) }
    const r = decodeReplay(encodeReplay({ level: 10, log, scroll: { x: 64, y: 0 } }))
    expect(r.level).toBe(10)
    expect(r.scroll).toEqual({ x: 64, y: 0 })
    expect(r.log.length).toBe(log.length)
    for (let f = 0; f < log.length; f++) expect(r.log.get(f)).toEqual(log.get(f))
  })

  for (const level of [5, 47]) {
    it(`LEVEL${String(level).padStart(3, '0')}: a recorded run to the end replays from its code to the same result`, { timeout: 120000 }, async () => {
      // live run: scripted input with a nuke, through a timeline (what the page records)
      const live = createTimeline(session(level, { poke: soundPoke('adlib') }))
      const script = makeScript(level, { nukeAt: 500 })
      let r
      for (let f = 0; f < 3000; f++) {
        const input = script(f, live.session.m)
        r = live.step({ mouse: { ...live.session.ctx.mouse, ...input.mouse }, keys: input.keys ?? [], ticks: input.ticks ?? 4 })
        if (r.exit === 'MLOut') break
      }
      expect(r.exit).toBe('MLOut')
      const final = { stats: live.session.stats(), image: hashBytes(live.session.image().data), frames: live.frame }

      const code = await replayToCode({ level, log: live.log })
      expect(code).toMatch(/^[A-Za-z0-9_-]+$/)
      expect(code.length).toBeLessThan(4000)
      const rep = await replayFromCode(code)
      // replayed in a fresh session with no sound card: same end
      const tl = createTimeline(session(rep.level, { poke: soundPoke('none') }), { log: rep.log })
      let rr
      while ((rr = tl.replayStep())) if (rr.exit === 'MLOut') break
      expect({ stats: tl.session.stats(), image: hashBytes(tl.session.image().data), frames: tl.frame }).toEqual(final)
      expect(tl.ended).toBe(true)
      // and rewinding from the end works
      tl.seek(tl.frame - 40)
      expect(tl.ended).toBe(false)
      expect(tl.frame).toBe(final.frames - 40)
    })
  }
})

describe('start scroll (playcore.js setStartScroll)', () => {
  it('starts the level scrolled, draws it like scrolling there, and plays on', { timeout: 60000 }, () => {
    const a = session(4)
    const range = scrollRange(a)
    expect(range.x[1]).toBeGreaterThan(200)
    const got = setStartScroll(a, { x: 203 })
    expect(got.x).toBe(192)
    expect(scrollRange(a).now.x).toBe(192)
    // the same view reached by edge scrolling: the terrain rows match (lemmings / cursor aside)
    const b = session(4)
    for (let f = 0; f < 30 && scrollRange(b).now.x < 192; f++) b.frame({ mouse: { x: 0x158, y: 0x60, buttons: 0 } })
    expect(scrollRange(b).now.x).toBe(192)
    // (the restart fades the palette in, like a level start: compare after the fade)
    for (let f = 0; f < 30; f++) for (const s of [a, b]) s.frame({ mouse: { x: 0x100, y: 0xd8, buttons: 0 } })
    const ia = a.image().data
    const ib = b.image().data
    let diff = 0
    for (let i = 0; i < 320 * 160 * 4; i += 4) if (ia[i] !== ib[i] || ia[i + 1] !== ib[i + 1] || ia[i + 2] !== ib[i + 2]) diff++
    expect(diff / (320 * 160)).toBeLessThan(0.03)
    for (let f = 0; f < 200; f++) a.frame({})
    expect(a.stats().released).toBeGreaterThan(0)
    // a level that does not scroll stays put
    expect(setStartScroll(session(0), { x: 100 }).x).toBe(0)
  })
})
