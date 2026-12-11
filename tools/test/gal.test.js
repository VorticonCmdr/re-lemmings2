import { describe, it, expect } from 'vitest'
import { parseGal, decodeInstruction, disassembleLinear, GAL_TABLES, GAL_CODE_START } from '../src/lib/gal.js'
import { parseRko } from '../src/lib/rko.js'
import { GAL_CODE } from '../src/game/gal/world.js'
import { HANDLERS } from '../src/game/gal/vm.js'
import { readAsset, listAssets } from './testutil.js'

const GAL_FILES = [...listAssets('FRONTEND/SCRIPTS', 'gal'), ...listAssets('INTRODAT/SCRIPTS', 'gal')]
const MODULES = ['AUTORUN', 'TEXT', 'BOBS256', 'LOAD', 'GAL', 'VGA', 'PROCESS', 'L2']
const PUBLICS = new Set(MODULES.flatMap((m) => parseRko(readAsset(`${m}.RKO`)).exports.map((e) => e.toLowerCase())))

const galCode = parseRko(readAsset('GAL.RKO')).code
const TABLE_OFFSETS = [
  GAL_CODE.GalOpcodeTable, GAL_CODE.GalOpTableF, GAL_CODE.GalOpTableFF,
  GAL_CODE.GalOpTableFFF, GAL_CODE.GalOpTableFFFF, GAL_CODE.GalOpTableFFFFF,
]
const handlerAt = (tableOff, idx) => {
  const off = tableOff + idx
  return HANDLERS.get(galCode[off] | (galCode[off + 1] << 8)).name
}

/**
 * Dispatch exactly as vm.js does it, from GAL.RKO's own jump tables and XLAT table: primary via
 * XLAT(b0), F via b0 low nibble, FF via XLAT(b1), FFF via b1 low, FFFF via XLAT(b2), FFFFF via b2 low.
 */
function vmHandler(b0, b1, b2) {
  const xlat = (b) => galCode[GAL_CODE.GalOpcodeNibbleXlat + b]
  const low = (b) => (b & 0x0f) << 1
  const steps = [xlat(b0), low(b0), xlat(b1), low(b1), xlat(b2), low(b2)]
  for (let level = 0; level < 6; level++) {
    const name = handlerAt(TABLE_OFFSETS[level], steps[level])
    if (!/_Dispatch/.test(name)) return { name, level: level + 1 }
  }
  throw new Error('no leaf')
}

describe('gal.js decode tables vs GAL.RKO / vm.js', () => {
  it('every slot of all six tables names the handler the original jump table points at', () => {
    GAL_TABLES.forEach((table, level) => {
      expect(table.length).toBe(16)
      table.forEach((name, i) => {
        const real = handlerAt(TABLE_OFFSETS[level], 2 * i)
        if (name === 'dispatch') expect(real).toMatch(/_Dispatch/)
        else expect(name).toBe(real)
      })
    })
  })

  it('decodeInstruction reaches the same handler and level as the VM for every opcode path', () => {
    let checked = 0
    const check = (b0, b1, b2) => {
      const insn = decodeInstruction(new Uint8Array([b0, b1, b2, 0, 0, 0, 0]), 0)
      const vm = vmHandler(b0, b1, b2)
      expect([insn.handler, insn.level]).toEqual([vm.name, vm.level])
      checked++
    }
    for (let b0 = 0; b0 < 0x100; b0++) {
      if (b0 !== 0xff) { check(b0, 0x41, 0x00); continue }
      for (let b1 = 0; b1 < 0x100; b1++) {
        if (b1 >> 4 !== 0xf) { check(b0, b1, 0x23); continue }
        for (let b2 = 0; b2 < 0x100; b2++) check(b0, b1, b2)
      }
    }
    expect(checked).toBe(255 + 240 + 16 * 256)
  })
})

describe('decodeInstruction operands', () => {
  const d = (...b) => decodeInstruction(new Uint8Array(b), 0)

  it('LoadImm', () => {
    const insn = d(0x35, 0x10, 0x00)
    expect(insn.mnemonic).toBe('LoadImm')
    expect(insn.operands).toEqual({ dest: 5, value: 0x10 })
  })

  it('relative jumps target instruction + 3 + signed word', () => {
    expect(d(0xf2, 0x0a, 0x00).operands.target).toBe(13)
    expect(d(0xf0, 0xfd, 0xff).operands.target).toBe(0) // jump to itself
  })

  it('shift count is the literal nibble, operands slot[a] = slot[byte3>>4] op n', () => {
    const insn = d(0xff, 0x53, 0x72)
    expect(insn.mnemonic).toBe('Shl')
    expect(insn.operands).toEqual({ dest: 3, src: 7, count: 2 })
    expect(insn.text).toBe('Shl slot3 = slot7 << 2')
  })

  it('FF FF Fx decodes 16 distinct entries of the last table', () => {
    expect(d(0xff, 0xff, 0xf6).mnemonic).toBe('Return')
    expect(d(0xff, 0xff, 0xff).mnemonic).toBe('EndProcess')
    expect(d(0xff, 0xff, 0xf1).mnemonic).toBe('InvalidOpcodeTrap')
    expect(d(0xff, 0xff, 0xf0).level).toBe(6)
  })

  it('CallNamed ends 3 bytes past the NUL scanned for from +2', () => {
    const name = [...'fanfare'].map((c) => c.charCodeAt(0))
    const insn = d(0xc0, ...name, 0x00, 0xaa, 0xbb, 0x30)
    expect(insn.operands.name).toBe('fanfare')
    expect(insn.length).toBe(1 + name.length + 1 + 2)
    // empty name: the scan starts at +2, so the instruction runs on to the next NUL
    const empty = d(0xc0, 0x00, 0x41, 0x42, 0x00, 0x01, 0x02)
    expect(empty.operands.name).toBe('')
    expect(empty.length).toBe(7)
  })

  it('returns null for an instruction straddling the end', () => {
    expect(decodeInstruction(new Uint8Array([0x30]), 0)).toBeNull()
    expect(decodeInstruction(new Uint8Array([0xc0, 0x61, 0x00, 0x00]), 0)).toBeNull()
  })
})

describe('real .GAL scripts', () => {
  it('finds the real .GAL files', () => {
    expect(GAL_FILES.length).toBe(31)
  })

  // A plain linear walk from offset 6 desyncs in some scripts (INFO, MAP, PREFS, INTRO, ...):
  // spawn-entry words and dead code sit between routines. The flow-following parseGal walks
  // what the VM can actually execute, with the VM's instruction lengths.
  it.each(GAL_FILES)('%s: reachable code is consistent, trap-free, and calls only real publics', (rel) => {
    const bytes = readAsset(rel)
    const gal = parseGal(bytes)
    expect(gal.problems).toEqual([])
    expect(gal.instructions[0].offset).toBe(GAL_CODE_START)
    for (const insn of gal.instructions) {
      expect(insn.offset + insn.length).toBeLessThanOrEqual(bytes.length)
      expect(insn.handler).not.toBe('GalOp_InvalidOpcodeTrap')
      if (insn.handler === 'GalOp_CallNamed') expect(PUBLICS).toContain(insn.operands.name.toLowerCase())
    }
    // every jump/call target and spawn entry lands on a decoded instruction start
    const starts = new Set(gal.instructions.map((i) => i.offset))
    for (const t of [...gal.jumpTargets, ...gal.spawnEntries]) expect(starts).toContain(t)
  })

  it('AWARD.GAL: the linear walk stays aligned through CallNamed "fanfare" at 0x387', () => {
    const bytes = readAsset('FRONTEND/SCRIPTS/AWARD.GAL')
    const { instructions } = disassembleLinear(bytes, GAL_CODE_START, 0x2d9)
    expect(instructions.at(-1).offset + 3).toBe(0x2d9)
    const call = parseGal(bytes).instructions.find((i) => i.offset === 0x387)
    expect(call.mnemonic).toBe('CallNamed')
    expect(call.operands.name).toBe('fanfare')
    expect(call.length).toBe(1 + 7 + 1 + 2)
  })

  it('the named calls of the shipped scripts', () => {
    const names = new Set()
    for (const rel of GAL_FILES) {
      for (const i of parseGal(readAsset(rel)).instructions) if (i.mnemonic === 'CallNamed') names.add(i.operands.name)
    }
    expect([...names].sort()).toEqual(['createsmallmap', 'fanfare', 'getinput', 'introplayfx', 'setjoyvalue', 'setsensitivity'])
  })
})
