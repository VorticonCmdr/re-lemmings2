/**
 * Scheduler and lifecycle routines: ProcessBobArrayEntries (one pass, every record running a
 * random instruction stream: NoYield runs, sleep, suspend, spawn, calls, Escape abort),
 * AdvanceBobEntryTimer, SyncProcessPositionToBob, StoreInputStateInContext, ResetSharedState,
 * LoadIndexedResourceFile - original vs JS.
 */
import { describe, it, expect } from 'vitest'
import { CpuError } from '../../../src/lib/x86/emu.js'
import { SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { setup, makeRng, w8, w16 } from './harness.js'
import { randomState, fillSegments } from './random.js'
import { P } from '../../../src/game/gal/world.js'
import {
  ProcessBobArrayEntries, ProcessBobArray, AdvanceBobEntryTimer, SyncProcessPositionToBob, StoreInputStateInContext,
  ResetSharedState, LoadIndexedResourceFile, GalDivideError, GalHang,
} from '../../../src/game/gal/vm.js'

/** one random instruction, weighted towards control flow and scheduling */
function randomInsn(rng) {
  const k = rng.int(20)
  if (k < 3) return [0x80, 0, 0] // NoYield
  if (k < 5) return [0x90, 0, 0] // Yield
  if (k < 6) return [0xff, 0xf4, rng.range(1, 3)] // Sleep (0 = 65536 passes, left out: too slow under NoYield)
  if (k < 7) return [0xff, 0xff, rng.pick([0xf5, 0xff, 0xf6, 0xfe, 0xfc])] // Suspend/End/Return/Hide/Freeze
  if (k < 8) return [0xff, rng.pick([0xf9, 0xfa]), rng.int(8)] // Resume/Kill
  if (k < 9) return [0xf0 | rng.pick([0, 1, 2, 3, 4, 7]), rng.pick([0, 3, 6, 0xfd, 0xfa]), rng.pick([0, 0, 0xff])] // jumps/calls
  if (k < 10) return [0xf5, rng.int(16), 0] // Spawn
  if (k < 11) return [0xf6, rng.int(40), rng.int(40)] // SetDrawPriority
  if (k < 12) return [0x40 | rng.int(16), rng.int(256), 0]
  if (k < 13) return [0x70 | rng.int(16), rng.int(256), rng.int(256)]
  if (k < 14) return [0x30 | rng.pick([14, 15, rng.int(16)]), rng.int(256), rng.int(256)]
  if (k < 15) return [0xff, 0xff, 0x10 | rng.int(16)] // ShowSpriteReg
  if (k < 16) return [0xf9, rng.int(256), rng.int(256)]
  return [rng.int(256), rng.int(256), rng.int(256)]
}

describe('GAL scheduler: original vs JS', () => {
  const h = setup()
  fillSegments(h, makeRng(0x5ced))

  it('ProcessBobArrayEntries: one pass over random processes', () => {
    const rng = makeRng(0xbeef)
    let hangs = 0
    let aborts = 0
    let multi = 0
    const N = 600
    for (let k = 0; k < N; k++) {
      const start = rng.chance(0.8) ? 0 : rng.int(8)
      const { bp } = randomState(h, rng, { i: start })
      // a stream of instructions at every running record's cursor
      const mem = h.cpu.mem
      const scriptLin = h.seg.script << 4
      for (let r = 0; r < 32; r++) {
        const rec = h.at.ProcessArray + r * P.SIZE
        if (rng.chance(0.3)) w8(mem, SHARED_SEG, rec + P.id, 0) // end of the walk
        w16(mem, SHARED_SEG, rec + P.sleep, rng.range(1, 4)) // keep NoYield sleep loops short
        let c = h.cpu.read16(SHARED_SEG, rec + P.cursor)
        for (let n = 0; n < 12; n++) for (const b of randomInsn(rng)) mem[scriptLin + (c++ & 0xffff)] = b
      }
      w8(mem, SHARED_SEG, h.at.GalAbortFlag, 0)
      w8(mem, SHARED_SEG, h.at.PrevKeyAscii, rng.chance(0.1) ? 0x1b : rng.pick([0, 0x20]))
      w8(mem, SHARED_SEG, h.at.ProcessArray + start * P.SIZE + P.id, rng.chance(0.5) ? start : 1)
      h.sync()
      let emuErr = null
      let jsErr = null
      const cx = rng.int(0x10000)
      h.world.cx = cx
      try { h.callEmu(0x442, { bp, cx }, { maxSteps: 300_000 }) } catch (e) { emuErr = e }
      try { ProcessBobArrayEntries(h.world, bp) } catch (e) { jsErr = e }
      const ctx = `case ${k}`
      if (emuErr || jsErr) {
        // a non-terminating pass: the emulator's step limit and the JS iteration guard measure
        // different things, so a long loop may end in a later divide fault on one side only
        const emuLimit = emuErr instanceof CpuError && /step limit/.test(emuErr.message)
        const hang = (emuLimit && jsErr !== null) || (jsErr instanceof GalHang && emuErr !== null)
        const div = emuErr instanceof GalDivideError && jsErr instanceof GalDivideError
        expect(hang || div, `${ctx}: emu=${emuErr} js=${jsErr}`).toBe(true)
        if (hang) hangs++
        continue
      }
      const c = h.calls()
      expect(c.js, ctx).toEqual(c.emu)
      expect(h.memDiff(), ctx).toBe('')
      expect(h.world.cx.toString(16), `${ctx}: CX`).toBe(h.cpu.cx.toString(16))
      if (h.world.rd8(h.at.GalAbortFlag) === 0xff) aborts++
      if (c.emu.length > 1) multi++
    }
    // the pass really exercised the interesting paths
    expect(aborts).toBeGreaterThan(5)
    expect(multi).toBeGreaterThan(20)
    expect(hangs).toBeLessThan(N / 10)
    console.log(`ProcessBobArrayEntries: ${N} cases, ${aborts} Escape aborts, ${hangs} hangs on both sides`)
  })

  it('AdvanceBobEntryTimer / SyncProcessPositionToBob', () => {
    const rng = makeRng(0x71)
    for (let k = 0; k < 400; k++) {
      const { bp } = randomState(h, rng)
      w8(h.cpu.mem, SHARED_SEG, bp + P.state, rng.pick([0, 1, 1, 2, 4, rng.int(256)]))
      h.sync()
      const which = k & 1
      if (which) { h.callEmu(0x496, { bp }); AdvanceBobEntryTimer(h.world, bp) } else { h.callEmu(0x4e1, { bp }); SyncProcessPositionToBob(h.world, bp) }
      expect(h.memDiff(), `case ${k}`).toBe('')
    }
  })

  it('StoreInputStateInContext', () => {
    const rng = makeRng(0x72)
    for (let k = 0; k < 100; k++) {
      randomState(h, rng)
      const inp = { x: rng.int(0x10000), y: rng.int(0x10000), buttons: rng.int(0x10000), key: rng.int(256) }
      h.oracle.input = () => inp
      h.sync()
      h.callEmu(0x4b6)
      StoreInputStateInContext(h.world)
      expect(h.calls().js).toEqual(h.calls().emu)
      expect(h.memDiff(), `case ${k}`).toBe('')
      expect(h.world.cx, `case ${k}: CX`).toBe(h.cpu.cx)
    }
    h.oracle.input = null
  })

  it('ResetSharedState', () => {
    const rng = makeRng(0x73)
    for (let k = 0; k < 20; k++) {
      randomState(h, rng)
      h.sync()
      h.callEmu(0x000)
      ResetSharedState(h.world)
      expect(h.calls().js).toEqual(h.calls().emu)
      expect(h.memDiff(), `case ${k}`).toBe('')
      expect(h.world.cx, `case ${k}: CX`).toBe(h.cpu.cx)
    }
  })

  it('LoadIndexedResourceFile: all 26 script names', () => {
    const rng = makeRng(0x74)
    for (let idx = 1; idx <= 26; idx++) {
      randomState(h, rng)
      h.sync()
      h.callEmu(0x03f, { ax: idx })
      LoadIndexedResourceFile(h.world, idx)
      const c = h.calls()
      expect(c.js).toEqual(c.emu)
      expect(c.emu[0]).toMatch(/^int21,3d,(introdat|frontend)\\scripts\\[a-z0-9]+\.gal$/)
      expect(h.memDiff(), `script ${idx}`).toBe('')
      expect(h.world.cx, `script ${idx}: CX`).toBe(h.cpu.cx)
    }
    // index 0 ("snasm\script.obj") does not exist: both end in ErrorHandler
    h.sync()
    expect(() => h.callEmu(0x03f, { ax: 0 })).toThrow(/ErrorHandler/)
    expect(() => LoadIndexedResourceFile(h.world, 0)).toThrow(/ErrorHandler/)
  })

  /**
   * GalOpFFF_SetTextColour passes CX on unset: CL = LastKeyAscii (0x457) and CH from whatever
   * ran before - an earlier instruction of the same record (NoYield), the previous record of
   * the pass, or, for the first record of a pass, StoreInputStateInContext (mouse x / 2).
   * Scripted paths that leave many different CH values; the CX the original passes is in the
   * DrawTextString call log (compared) and the VM's own w.cx has to match afterwards.
   */
  it('SetTextColour: the CX that earlier code leaves (CH from many paths)', () => {
    const rng = makeRng(0xc0c5)
    const mem = h.cpu.mem
    const scriptLin = h.seg.script << 4
    const rec = (k) => h.at.ProcessArray + k * P.SIZE
    /** CX-setting instructions (none changes the cursor) */
    const setters = [
      () => [0x30 | rng.int(14), rng.int(256), rng.int(256)], // LoadImm: CX = w
      () => [0x00 | rng.int(14), rng.int(256), rng.int(256)], // LoadCtx: CX = the word loaded
      () => [0x10 | rng.int(14), rng.int(256), rng.int(256)], // StoreCtx: CX = slot
      () => [0x50 | rng.int(14), rng.int(256), 0], // Add
      () => [0x60 | rng.int(14), rng.int(256), 0], // Sub
      () => [0xa0 | rng.int(14), rng.int(256), 0], // Mul: CX = register number
      () => [0x40 | rng.int(16), rng.int(256), 0], // CmpReg: CL = 4, CH kept
      () => [0xff, 0x20 | rng.int(14), rng.int(256)], // Xor
      () => [0xff, 0x50 | rng.int(14), rng.int(256)], // Shl: CX = count
      () => [0xff, 0x70 | rng.int(14), rng.int(256)], // Neg
      () => [0xfb, rng.int(256), rng.int(256)], // SetMouseBox: CX = x centre
      () => [0xff, 0xf1, rng.int(256)], // StoreCtxIndirect
      () => [0xff, 0xfc, rng.int(256) & 0xdf], // LoadCtxIndirect (not into slot 14/15's high half... any)
      () => [0xf6, rng.int(32), rng.int(32)], // SetDrawPriority: CX = 20h - index or 0
      () => [0x20, 0, 0], // Nop: CX kept
    ]
    const filler = () => rng.pick([[0x20, 0, 0], [0x70 | rng.int(16), rng.int(256), rng.int(256)], [0xff, 0xf4, 1], [0xff, 0xf2, rng.int(256)], [0xf8, rng.int(256), 0]])
    const put = (cursor, insns) => { let c = cursor; for (const b of insns.flat()) mem[scriptLin + (c++ & 0xffff)] = b }
    const seenCH = new Set()
    let calls = 0
    for (let k = 0; k < 300; k++) {
      randomState(h, rng, { i: 0 })
      const layout = k % 3
      for (let r = 0; r < 3; r++) {
        w8(mem, SHARED_SEG, rec(r) + P.id, r === 2 ? 0 : r)
        w8(mem, SHARED_SEG, rec(r) + P.state, 4)
        w16(mem, SHARED_SEG, rec(r) + P.cursor, 0x1000 * (r + 1))
      }
      w16(mem, SHARED_SEG, h.at.CurrentBobEntryPtr, h.at.BobArray)
      w8(mem, SHARED_SEG, h.at.NoYield, 0)
      w8(mem, SHARED_SEG, h.at.PrevKeyAscii, 0)
      w16(mem, SHARED_SEG, h.at.PageFlipPending, 0)
      const colour = [0xff, 0xf3, rng.int(256)]
      const end = [0xff, 0xff, 0xff]
      const cx = rng.int(0x10000)
      let emuErr = null
      let jsErr = null
      if (layout < 2) {
        const pre = Array.from({ length: rng.int(3) }, filler)
        if (layout === 0) { // one record, NoYield: setter, CX-neutral fillers, SetTextColour
          put(0x1000, [[0x80, 0, 0], setters[rng.int(setters.length)](), ...pre, colour, end])
          w8(mem, SHARED_SEG, rec(1) + P.state, 0)
        } else { // record 0's instruction sets CX, record 1 runs SetTextColour
          put(0x1000, [setters[rng.int(setters.length)]()])
          put(0x2000, [colour])
          w8(mem, SHARED_SEG, rec(0) + P.state, 4)
        }
        h.sync()
        h.world.cx = cx
        try { h.callEmu(0x442, { bp: rec(0), cx }, { maxSteps: 300_000 }) } catch (e) { emuErr = e }
        try { ProcessBobArrayEntries(h.world, rec(0)) } catch (e) { jsErr = e }
      } else { // ProcessBobArray: pass 1 yields, pass 2's first record runs SetTextColour (CX from StoreInputStateInContext)
        put(0x1000, [[0x90, 0, 0], colour, end])
        w8(mem, SHARED_SEG, rec(1) + P.id, 0)
        const inp = { x: rng.int(0x10000), y: rng.int(0x10000), buttons: 0, key: rng.pick([0, 0x20, rng.int(256)]) }
        if (inp.key === 0x1b) inp.key = 0
        h.oracle.input = () => inp
        h.sync()
        h.world.cx = cx
        try { h.callEmu(0x41d, { cx }, { maxSteps: 300_000 }) } catch (e) { emuErr = e }
        try { ProcessBobArray(h.world) } catch (e) { jsErr = e }
        h.oracle.input = null
      }
      const ctx = `case ${k} (layout ${layout})`
      expect(jsErr === null && emuErr === null, `${ctx}: emu=${emuErr} js=${jsErr}`).toBe(true)
      const c = h.calls()
      expect(c.js, ctx).toEqual(c.emu)
      expect(h.memDiff(), ctx).toBe('')
      expect(h.world.cx.toString(16), `${ctx}: CX`).toBe(h.cpu.cx.toString(16))
      for (const line of c.emu) {
        const f = line.split(',')
        if (f[0] === 'DrawTextString' && f.length === 7) { seenCH.add(parseInt(f[5], 16) >> 8); calls++ }
      }
    }
    expect(calls).toBeGreaterThan(250)
    expect(seenCH.size).toBeGreaterThan(40)
  })
})

