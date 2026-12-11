/**
 * Every slot of all six opcode tables: random process states and operand bytes, original
 * ExecuteGalOpcode (emulated, 0x5FE) vs vm.js ExecuteGalOpcode; whole memory image (minus the
 * kernel stack), the external-call sequence and the CX the handler leaves (vm.js's w.cx; the
 * stubbed externals keep CX on both sides, except CheckPublic and the CallNamed callees, which
 * leave one) must match. AX/BX/DX/SI/DI/ES/flags start random on the original only.
 */
import { describe, it, expect } from 'vitest'
import { setup, makeRng } from './harness.js'
import { randomState, randomName, fillSegments } from './random.js'
import { ExecuteGalOpcode, GalDivideError } from '../../../src/game/gal/vm.js'

const CASES = 120

/** instruction families: label -> bytes generator */
const FAMILIES = []
for (let op = 0; op < 15; op++) {
  if (op === 0xc) continue
  FAMILIES.push([`${op.toString(16)}_`, (rng) => [(op << 4) | rng.int(16), rng.int(256), rng.int(256)]])
}
FAMILIES.push(['C_ CallNamed', (rng) => ({ bytes: [0xc0 | rng.int(16)], name: randomName(rng) })])
for (let x = 0; x < 15; x++) FAMILIES.push([`F${x.toString(16)}`, (rng) => [0xf0 | x, rng.int(256), rng.int(256)]])
for (let h = 0; h < 15; h++) FAMILIES.push([`FF ${h.toString(16)}_`, (rng) => [0xff, (h << 4) | rng.int(16), rng.int(256)]])
for (let x = 0; x < 15; x++) FAMILIES.push([`FF F${x.toString(16)}`, (rng) => [0xff, 0xf0 | x, rng.chance(0.5) ? rng.int(32) : rng.int(256)]])
for (let h = 0; h < 15; h++) FAMILIES.push([`FF FF ${h.toString(16)}_`, (rng) => [0xff, 0xff, (h << 4) | rng.int(16)]])
for (let x = 0; x < 16; x++) FAMILIES.push([`FF FF F${x.toString(16)}`, () => [0xff, 0xff, 0xf0 | x]])

/**
 * `junk`: the other registers at ExecuteGalOpcode's entry, random on the original only - what an
 * earlier handler, the scheduler or a named call's callee left (AH and DX reach a handler
 * unchanged; AL/BX/SI/ES are loaded by the dispatch, DI by SyncProcessPositionToBob). The JS VM
 * does not model them, so equal results prove no handler reads them before writing them.
 */
function runBoth(h, bp, cx = 0, junk = {}) {
  let emuErr = null
  let jsErr = null
  h.world.cx = cx
  try { h.callEmu(0x5fe, { ...junk, bp, cx }) } catch (e) { emuErr = e }
  try { ExecuteGalOpcode(h.world, bp) } catch (e) { jsErr = e }
  return { emuErr, jsErr }
}

describe('GAL VM opcodes: original vs JS', () => {
  const h = setup()
  fillSegments(h, makeRng(0x6a1))
  let total = 0
  let divErrors = 0
  for (const [label, gen] of FAMILIES) {
    it(`${label}`, () => {
      const rng = makeRng(0x9e3779b9 ^ (label.length * 7919) ^ [...label].reduce((a, c) => a * 31 + c.charCodeAt(0), 7))
      for (let k = 0; k < CASES; k++) {
        const g = gen(rng)
        const { bp } = Array.isArray(g) ? randomState(h, rng, { bytes: g }) : randomState(h, rng, { bytes: g.bytes, nameBytes: g.name })
        h.sync()
        const junk = { ax: rng.int(0x10000), bx: rng.int(0x10000), dx: rng.int(0x10000), di: rng.int(0x10000), si: rng.int(0x10000), es: rng.int(0x10000), flags: rng.int(0x10000) & 0x08d5 }
        const { emuErr, jsErr } = runBoth(h, bp, rng.int(0x10000), junk)
        const ctx = `${label} case ${k}`
        if (emuErr || jsErr) {
          // only the divide error is expected (GalOp_Div has no zero/overflow check)
          expect(emuErr instanceof GalDivideError && jsErr instanceof GalDivideError, `${ctx}: emu=${emuErr} js=${jsErr}`).toBe(true)
          divErrors++
          continue
        }
        const c = h.calls()
        expect(c.js, ctx).toEqual(c.emu)
        expect(h.memDiff(), ctx).toBe('')
        expect(h.world.cx.toString(16), `${ctx}: CX`).toBe(h.cpu.cx.toString(16))
        total++
      }
    })
  }
  it('ran every case of every family', () => {
    expect(total + divErrors).toBe(FAMILIES.length * CASES)
  })
  it('Div by zero and -32768/-1 fault (INT 0) on both sides', () => {
    const rng = makeRng(77)
    for (const [a, b] of [[5, 0], [0, 0], [0x8000, 0xffff], [0x8000, 1], [7, 0xffff]]) {
      const { bp } = randomState(h, rng, { bytes: [0xb0 | rng.int(16), 0x12, 0] })
      h.cpu.write16(0x1000, bp + 3 + 2, a)
      h.cpu.write16(0x1000, bp + 3 + 4, b)
      h.sync()
      const { emuErr, jsErr } = runBoth(h, bp)
      const fault = b === 0 || (a === 0x8000 && b === 0xffff)
      expect(emuErr instanceof GalDivideError, `${a}/${b} emu`).toBe(fault)
      expect(jsErr instanceof GalDivideError, `${a}/${b} js`).toBe(fault)
      if (!fault) expect(h.memDiff()).toBe('')
    }
  })
})
