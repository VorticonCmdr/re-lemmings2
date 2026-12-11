/**
 * Random VM states for the differential tests: process records, BOBs, draw-order list, script
 * bytes at the cursor, context/text/L2SI memory - written into the emulator's memory, which
 * h.sync() then copies to the JS world.
 */
import { SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { P, B } from '../../../src/game/gal/world.js'
import { KNOWN_PUBLICS, w8, w16 } from './harness.js'

const SPECIAL = [0, 1, 2, 3, 0x7fff, 0x8000, 0x8001, 0xfffe, 0xffff, 0x10, 0x20, 0x40, 0xa0, 0x13f]

export function randWord(rng) {
  const k = rng.int(4)
  if (k === 0) return rng.pick(SPECIAL)
  if (k === 1) return rng.int(0x100)
  if (k === 2) return (0x10000 - rng.range(1, 0x100)) & 0xffff
  return rng.int(0x10000)
}

/** fills the scratch segments once (text table, L2SI table, context) with random bytes */
export function fillSegments(h, rng) {
  const mem = h.cpu.mem
  for (const s of [h.seg.ctx, h.seg.text, h.seg.l2si]) {
    const base = s << 4
    for (let i = 0; i < 0x10000; i++) mem[base + i] = rng.int(256)
  }
}

/**
 * Random state around record `i`; returns { bp, cursor }. `bytes` = instruction bytes put at
 * the cursor (wrapping in the script segment).
 */
export function randomState(h, rng, { i = rng.chance(0.6) ? rng.int(6) : rng.int(32), bytes = [], nameBytes = null } = {}) {
  const { at, seg } = h
  const mem = h.cpu.mem
  const S = (off, v) => w8(mem, SHARED_SEG, off, v)
  const S16 = (off, v) => w16(mem, SHARED_SEG, off, v)
  // all process records and BOBs
  for (let k = 0; k < 32; k++) {
    const r = at.ProcessArray + k * P.SIZE
    for (let b = 0; b < P.SIZE; b++) S(r + b, rng.int(256))
    S(r + P.id, rng.chance(0.85) ? k : rng.int(256))
    S(r + P.state, rng.pick([0, 0, 1, 2, 4, 4, 4, rng.int(256)]))
    S16(r + P.sleep, rng.pick([0, 1, 2, 3, rng.int(0x10000)]))
    S(r + P.cmpResult, rng.pick([0, 1, 2, rng.int(256)]))
    const depth = rng.int(7)
    for (let d = 0; d < 5; d++) S16(r + P.callStack + 2 * d, rng.chance(depth > d ? 0.85 : 0.1) ? randWord(rng) || 1 : 0)
    for (let n = 0; n < 16; n++) S16(r + P.slot0 + 2 * n, randWord(rng))
    if (rng.chance(0.7)) for (let n = 0; n < 16; n++) S16(r + P.slot0 + 2 * n, rng.int(16)) // small values: valid indices
  }
  S(at.ProcessArray + 0x640, rng.chance(0.9) ? 0xff : rng.int(256))
  for (let k = 0; k < 32 * B.SIZE; k++) S(at.BobArray + k, rng.int(256))
  // draw-order list: ids then 0FFh, sometimes random
  const n = rng.int(0x21)
  const ids = []
  for (let k = 0; k < n; k++) ids.push(rng.chance(0.8) ? k : rng.int(256))
  for (let k = 0; k < 0x80; k++) S(at.IdPriorityList + k, k < n ? ids[k] : rng.chance(0.97) ? 0xff : rng.int(256))
  if (rng.chance(0.05)) for (let k = 0x20; k < 0x80; k++) S(at.IdPriorityList + k, rng.int(255)) // long run without 0FFh
  // globals
  const bp = (at.ProcessArray + i * P.SIZE) & 0xffff
  S16(at.CurrentBobEntryPtr, rng.chance(0.9) ? at.BobArray + i * B.SIZE : rng.int(0x10000))
  S(at.FrameDelay, rng.pick([0, 1, 2, rng.int(256)]))
  S(at.NoYield, rng.pick([0, 0, 1, rng.int(256)]))
  S16(at.PageFlipPending, rng.pick([0, 0, 1, rng.int(0x10000)]))
  S(at.SessionActiveFlag, rng.pick([0, 1, rng.int(256)]))
  S(at.LastKeyAscii, rng.pick([0, 0, 0x1b, rng.int(256)]))
  S(at.PrevKeyAscii, rng.pick([0, 0x1b, 0x1b, rng.int(256)]))
  S16(at.WorldHandle1, rng.int(0x10000))
  S16(at.WorldHandle2, rng.int(0x10000))
  S16(at.ScriptBufferSeg, seg.script)
  S16(at.ScriptBufferOff, rng.chance(0.7) ? rng.int(0x100) : rng.int(0x10000))
  if (rng.chance(0.6)) { S16(at.GalContextSeg, SHARED_SEG); S16(at.GalContextOff, rng.pick([0x7545, rng.int(0x10000)])) } else { S16(at.GalContextSeg, seg.ctx); S16(at.GalContextOff, rng.int(0x10000)) }
  S16(at.TextSeg, seg.text)
  S16(at.TextTableOff, rng.int(0x10000))
  S16(at.L2SITableSeg, seg.l2si)
  S16(at.L2SITableOff, rng.int(0x10000))
  // script bytes at the cursor
  const scriptLin = seg.script << 4
  for (let k = 0; k < 0x400; k++) mem[scriptLin + rng.int(0x10000)] = rng.int(256)
  let cursor = rng.chance(0.9) ? rng.int(0x10000) : rng.pick([0, 1, 2, 0xfffd, 0xfffe, 0xffff])
  if (rng.chance(0.03)) cursor = 0 // a call at offset 0 pushes 0
  S16(bp + P.cursor, cursor)
  S(bp + P.state, 4)
  const all = nameBytes ? [bytes[0], ...nameBytes] : bytes
  all.forEach((b, k) => { mem[scriptLin + ((cursor + k) & 0xffff)] = b })
  return { bp, cursor }
}

/** a CallNamed name: known, unknown, empty, one character, long */
export function randomName(rng) {
  const k = rng.int(6)
  const name = k === 0 ? '' : k === 1 ? rng.pick(['a', 'x']) : k === 2 ? 'nosuchpublic' : rng.pick(KNOWN_PUBLICS)
  const out = [...name].map((c) => c.charCodeAt(0))
  out.push(0, rng.int(256), rng.int(256))
  if (k === 0 && rng.chance(0.5)) out.push(...[...'fanfare'].map((c) => c.charCodeAt(0)), 0)
  return out
}
