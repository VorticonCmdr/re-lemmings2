import { describe, it, expect } from 'vitest'
import { buildModule, rebuildBlob, MODULES } from '../disasm/build.js'
import { jwasmAvailable } from '../disasm/jwasm.js'
import { dataItemsToPseudoInsns } from '../disasm/emit.js'
import { dataLength } from '../disasm/annotations.js'

// Phase A exit criterion of docs/lemmings_2_toolchain_and_decompilation_plan.md:
// every module is rebuilt byte-identically from generated assembly source
// (JWasm, tools/third_party/build-jwasm.sh). Skipped when JWasm isn't built.
describe.skipIf(!jwasmAvailable())('disassemble + re-assemble is byte-identical', () => {
  it.each(MODULES)('%s', (module) => {
    const r = buildModule(module, { write: false })
    expect(r.identical).toBe(true)
  }, 600_000)
})

// The typed-data renderers must re-assemble to exactly the bytes they describe.
describe.skipIf(!jwasmAvailable())('typed data items re-assemble exactly', () => {
  const blob = Uint8Array.from({ length: 64 }, (_, i) => (i * 37 + 11) & 0xff)
  const cases = {
    records: { offset: 0, type: 'records', count: 3, name: 'Rec', fields: [{ name: 'x', type: 'word' }, { name: 'flag', type: 'byte' }, { name: 'ptr', type: 'far' }, { name: 'pad', type: 'bytes', size: 3 }] },
    recordsTyped: { offset: 0, type: 'records', count: 2, name: 'T', fields: [{ name: 's', type: 'string', size: 20 }, { name: 'd', type: 'dword' }, { name: 'big', type: 'bytes', size: 7 }] },
    recordsWithRest: { offset: 0, type: 'records', count: 4, recordSize: 6, name: 'R', fields: [{ name: 'a', type: 'word' }] },
    farpointers: { offset: 4, type: 'farpointers', count: 9, targetSection: 'other', section: 'code' },
    string: { offset: 1, type: 'string', length: 40 },
    words: { offset: 2, type: 'words', count: 20 },
  }
  it.each(Object.keys(cases))('%s', (k) => {
    const d = { section: 'code', ...cases[k] }
    d.length = dataLength(d)
    const items = dataItemsToPseudoInsns(blob, [d], new Set(), () => 'Named')
    const r = rebuildBlob(blob, { insns: items, labels: new Map(), comments: new Map(), relocNotes: new Map() })
    expect(Buffer.from(r.bin).equals(Buffer.from(blob))).toBe(true)
    expect(r.stats.raw).toBe(0) // every item rendered as typed data, none fell back to db
  })
})

// Struct fields render as `Struct.field[+n]` and assemble to the original displacement.
import { fieldExpr, structsInclude } from '../disasm/structs.js'
import { assemble } from '../disasm/jwasm.js'
describe.skipIf(!jwasmAvailable())('struct field operands', () => {
  const st = { name: 'Rec', size: 0x90, fields: [{ name: 'a', offset: 0, size: 2, type: 'word' }, { name: 'b', offset: 0x10, size: 2, type: 'word' }, { name: 'cp', offset: 0x82, size: 4, type: 'far' }] }
  it('names fields and offsets inside fields', () => {
    expect(fieldExpr(st, 0x11)).toBe('Rec.b+1h')
    expect(fieldExpr(st, 0x8C)).toBe(null)
    expect(fieldExpr(st, 0x84)).toBe('Rec.cp+2h')
  })
  it('assembles to the same displacements', () => {
    const src = `.486p\noption casemap:none\noption noscoped\ninclude s.inc\n_TEXT segment use16\n mov ax, word ptr [si+Rec.b] ;@0\n mov al, byte ptr [di+Rec.b+1h] ;@1\n mov ax, word ptr [bx+Rec.cp+2h] ;@2\n mov ax, word ptr [si+Rec.a] ;@3\n_TEXT ends\nend\n`
    const r = assemble(src, { files: { 's.inc': structsInclude(new Map([['Rec', st]])) } })
    expect(r.ok).toBe(true)
    expect([...r.bin]).toEqual([0x8b, 0x44, 0x10, 0x8a, 0x45, 0x11, 0x8b, 0x87, 0x84, 0x00, 0x8b, 0x04])
  })
})
