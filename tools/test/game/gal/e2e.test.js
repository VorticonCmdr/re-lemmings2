/**
 * End to end: every shipped script GAL.RKO can load (indices 1-26 of GalScriptFileNames,
 * including AWARD.GAL, MENU.GAL and the intro scripts) run through the real `gal` export on the
 * emulator and through vm.js `gal`, with the same deterministic input (mouse sweep, clicks,
 * Enter presses, Escape at pass ESC_AT, a hard stop at pass MAX_PASSES). The state (shared
 * segment from 1000h + the script buffer) is compared after every scheduler pass, at the point
 * StoreInputStateInContext reads the mouse; the external-call sequence and the final memory
 * image and CF are compared at the end.
 */
import { describe, it, expect } from 'vitest'
import { SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { setup, makeRng } from './harness.js'
import { fillSegments } from './random.js'
import { gal, HANDLERS } from '../../../src/game/gal/vm.js'

const ESC_AT = 700
const MAX_PASSES = 1000
const GAL_DATA = 0x7545 // L2.RKO's GALData (shared), the context block L2 passes
class EndOfTest extends Error {}

function input(p) {
  if (p >= MAX_PASSES) throw new EndOfTest(`pass ${p}`)
  let key = 0
  if (p === ESC_AT) key = 0x1b
  else if (p % 40 === 20) key = 0x0d
  else if (p % 40 === 30) key = 0x20
  return { x: (p * 13) % 640, y: (p * 7) % 400, buttons: p % 17 < 2 ? 1 : p % 29 === 5 ? 2 : 0, key }
}

const snap = (h, mem) => {
  const s = SHARED_SEG << 4
  const f = h.seg.file << 4
  const out = new Uint8Array(0xf000 + 0x1000)
  out.set(mem.subarray(s + 0x1000, s + 0x10000), 0)
  out.set(mem.subarray(f, f + 0x1000), 0xf000)
  return out
}

describe('GAL end to end: real scripts, original vs JS, state compared after every pass', () => {
  const h = setup()
  const names = []
  const seen = new Map() // handler offset -> number of scripts using it
  const leaf = new Set([0x7e1, 0xabb, 0xc07, 0xdab, 0xeef])
  for (let idx = 1; idx <= 26; idx++) {
    it(`script ${idx}`, () => {
      const { cpu, at, oracle } = h
      // fresh GAL shared chunk, zeroed context block, deterministic scratch segments
      cpu.mem.set(h.layout.sharedChunk, (SHARED_SEG << 4) + at.GAL)
      cpu.mem.fill(0, (SHARED_SEG << 4) + GAL_DATA, (SHARED_SEG << 4) + GAL_DATA + 0x2800)
      cpu.mem.fill(0, h.seg.file << 4, (h.seg.file << 4) + 0x1000)
      fillSegments(h, makeRng(idx))
      h.sync()
      const emuSnaps = []
      let firstDiff = null
      oracle.input = input
      oracle.onPass = (side, mem, p) => {
        if (side === 'emu') { emuSnaps[p] = snap(h, mem); return }
        if (firstDiff !== null) return
        const a = emuSnaps[p]
        const b = snap(h, mem)
        if (!a) { firstDiff = `pass ${p}: emulator ended earlier`; return }
        for (let i = 0; i < a.length; i++) {
          if (a[i] !== b[i]) { firstDiff = `pass ${p}: ${i < 0xf000 ? `shared ${(i + 0x1000).toString(16)}` : `buffer ${(i - 0xf000).toString(16)}`} emu=${a[i]} js=${b[i]}`; break }
        }
      }
      const regs = { ax: idx, bx: 5, cx: idx & 1 ? 2 : 0, dx: 0x0e, es: SHARED_SEG, di: GAL_DATA }
      let emuEnd = 'return'
      let emuCf = null
      try {
        h.machine.call('gal', { far: true, regs, maxSteps: 30_000_000 })
        emuCf = cpu.cf
      } catch (e) {
        if (!(e instanceof EndOfTest)) throw e
        emuEnd = 'stopped'
      }
      const emuPasses = oracle.pass.emu
      let jsEnd = 'return'
      let jsCf = null
      const used = new Set()
      h.world.onHandler = (t) => { if (!leaf.has(t)) used.add(t) }
      try {
        jsCf = gal(h.world, regs).cf
      } catch (e) {
        if (!(e instanceof EndOfTest)) throw e
        jsEnd = 'stopped'
      }
      oracle.onPass = null
      oracle.input = null
      h.world.onHandler = null
      for (const t of used) seen.set(t, (seen.get(t) ?? 0) + 1)
      expect(firstDiff, `script ${idx}`).toBe(null)
      expect(oracle.pass.js).toBe(emuPasses)
      expect(jsEnd).toBe(emuEnd)
      expect(jsCf).toBe(emuCf)
      const c = h.calls()
      expect(c.js).toEqual(c.emu)
      expect(h.memDiff(), `script ${idx} final`).toBe('')
      const name = c.emu.find((x) => x.startsWith('int21,3d'))
      names.push(`${name.split('\\').pop()}: ${emuPasses} passes, ${emuEnd === 'stopped' ? 'stopped' : emuCf ? 'Escape' : 'ended'}, ${c.emu.length} ext calls`)
    })
  }
  it('summary', () => {
    console.log(names.join('\n'))
    console.log(`handlers executed by real scripts: ${seen.size} of ${HANDLERS.size - leaf.size} (trap 0xFF6 ${seen.has(0xff6) ? 'hit' : 'never hit'}) - ${[...seen.keys()].sort((a, b) => a - b).map((t) => t.toString(16)).join(' ')}`)
    expect(names.length).toBe(26)
  })
})
