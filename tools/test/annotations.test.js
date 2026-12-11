import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseRko } from '../src/lib/rko.js'
import { parseMz } from '../src/lib/mz.js'
import { readAsset, REPO_ROOT } from './testutil.js'

// Validates docs/asm/<MODULE>.annotations.json, exported from the Ghidra project
// by tools/ghidra/ExportAnnotations.java (Phase A item 6 of
// docs/lemmings_2_toolchain_and_decompilation_plan.md). Every offset in those
// files is module-relative: an offset into the .RKO code blob / shared chunk, or
// into L2.EXE's MZ load image. These tests prove that mapping against the real
// game files.

const MODULES = ['L2.EXE', 'AUTORUN', 'TEXT', 'LOAD', 'BOBS256', 'GAL', 'VGA', 'PROCESS', 'L2']

function load(module) {
  const ann = JSON.parse(readFileSync(join(REPO_ROOT, 'docs/asm', `${module}.annotations.json`), 'utf8'))
  const file = readAsset(ann.file)
  if (module === 'L2.EXE') {
    const mz = parseMz(file)
    return { ann, mz, blobs: { image: mz.image } }
  }
  const rko = parseRko(file)
  return { ann, rko, blobs: { code: rko.code, shared: rko.sharedChunk } }
}

const hex = (bytes) => Buffer.from(bytes).toString('hex')

/** All offset -> names (functions and labels) of one section. */
function namesByOffset(sec) {
  const m = new Map()
  for (const x of [...sec.functions, ...sec.labels]) {
    if (!m.has(x.offset)) m.set(x.offset, [])
    m.get(x.offset).push(x.name)
  }
  return m
}

/**
 * Export descriptors whose Ghidra function entry sits one byte past the real
 * export offset. Both are known, documented Ghidra boundary errors (each
 * function's own plate comment says so); the real entry is the export offset.
 */
const KNOWN_OFF_BY_ONE = { BOBS256: ['BOBBitmapSwap'], VGA: ['DrawText'] }

describe.each(MODULES)('%s annotations', (module) => {
  const { ann, rko, mz, blobs } = load(module)
  const sections = Object.entries(ann.sections)

  it('has the expected sections, each mapped from its Ghidra program with no offset-formula mismatch', () => {
    const keys = Object.keys(ann.sections)
    if (module === 'L2.EXE') expect(keys).toEqual(['image'])
    else if (module === 'L2' || module === 'VGA') expect(keys).toEqual(['code', 'shared'])
    else expect(keys).toEqual(['code'])
    for (const [, sec] of sections) {
      expect(sec.source.offsetCheck.mismatches).toBe(0)
      expect(sec.source.offsetCheck.fileBackedAddressesChecked).toBeGreaterThan(0)
    }
  })

  it('every offset lies inside its blob, and records are sorted', () => {
    for (const [key, sec] of sections) {
      const len = blobs[key].length
      // the Ghidra program's file-backed block is exactly the blob
      const loaded = sec.source.memoryBlocks.filter((b) => b.loaded && b.initialized)
      expect(loaded.reduce((n, b) => n + b.size, 0)).toBe(len)
      for (const kind of ['functions', 'labels', 'comments', 'data']) {
        const offs = sec[kind].map((x) => x.offset)
        for (const o of offs) {
          expect(Number.isInteger(o)).toBe(true)
          expect(o >= 0 && o < len, `${key}.${kind} offset ${o} outside 0..${len - 1}`).toBe(true)
        }
        expect(offs).toEqual([...offs].sort((a, b) => a - b))
      }
      for (const f of sec.functions) {
        for (const [start, length] of f.body) {
          expect(start >= 0 && start + length <= len).toBe(true)
        }
      }
      for (const d of sec.data) expect(d.offset + d.length).toBeLessThanOrEqual(len)
    }
  })

  // Strongest check of the offset formula: the exporter recorded the first bytes
  // Ghidra holds at every function entry and data item; they must equal the real
  // file's bytes at the exported offset.
  it('recorded bytes at every function entry and data item match the real file', () => {
    let checked = 0
    for (const [key, sec] of sections) {
      let blob = blobs[key]
      if (mz) {
        // Ghidra loaded L2.EXE at segment baseLinear/16 and applied the MZ segment
        // relocations, adding that segment to each relocated word. Apply the same
        // fixups to the file image before comparing.
        const loadSeg = sec.source.baseLinear >> 4
        expect(loadSeg).toBe(0x1000)
        blob = blob.slice()
        for (const r of mz.relocs) {
          const o = r.segment * 16 + r.offset
          const v = (blob[o] | (blob[o + 1] << 8)) + loadSeg
          blob[o] = v & 0xff
          blob[o + 1] = (v >> 8) & 0xff
        }
      }
      for (const x of [...sec.functions, ...sec.data]) {
        if (x.bytes === undefined) continue
        const n = x.bytes.length / 2
        expect(n).toBeGreaterThan(0)
        expect(hex(blob.subarray(x.offset, x.offset + n)), `${key} @${x.offset} ${x.name ?? x.label ?? ''}`).toBe(x.bytes)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(0)
  })

  if (!rko) return

  it('names agree with the .RKO export table (code exports)', () => {
    const names = namesByOffset(ann.sections.code)
    let exact = 0
    let caseOnly = 0
    const disagree = []
    const unannotated = []
    for (const e of rko.exportDescriptors.filter((d) => d.moduleRelative)) {
      const here = names.get(e.offset)
      if (!here) {
        unannotated.push(e.name)
        continue
      }
      if (here.includes(e.name)) exact++
      else if (here.some((n) => n.toLowerCase() === e.name.toLowerCase())) caseOnly++
      else disagree.push(`${e.name}@${e.offset}: ${here.join('/')}`)
    }
    expect(disagree).toEqual([])
    expect(exact + caseOnly).toBeGreaterThan(0)
    // Ghidra's names were copied from the export table; all match exactly, so
    // even a letter-case difference would be a regression.
    expect(caseOnly).toBe(0)
    // Every code export is annotated, except the two known off-by-one entries.
    expect(unannotated).toEqual(KNOWN_OFF_BY_ONE[module] ?? [])
    for (const n of unannotated) {
      const e = rko.exportDescriptors.find((d) => d.name === n)
      expect(names.get(e.offset + 1)).toContain(n)
    }
  })

  if (ann.sections.shared) {
    it('names agree with the .RKO export table (shared-chunk exports)', () => {
      const names = namesByOffset(ann.sections.shared)
      const shared = rko.exportDescriptors.filter((d) => !d.moduleRelative)
      expect(shared.length).toBeGreaterThan(0)
      for (const e of shared) {
        expect(names.get(e.offset), `${e.name}@${e.offset}`).toContain(e.name)
      }
    })
  }

  // VGA_RKO_code.bin carries the 14 shared-chunk globals as labels at their
  // shared-chunk offsets, i.e. in the wrong blob (a leftover from before
  // VGA_RKO_shared.bin existed). Pin that down so consumers know those 14 code
  // labels are not code addresses. No other module has such labels.
  it('code-section labels named after shared exports sit at shared offsets (VGA only)', () => {
    const sharedExports = new Map(rko.exportDescriptors.filter((d) => !d.moduleRelative).map((d) => [d.name, d.offset]))
    const misplaced = ann.sections.code.labels.filter((l) => sharedExports.has(l.name))
    if (module === 'VGA') {
      expect(misplaced.length).toBe(14)
      for (const l of misplaced) expect(l.offset).toBe(sharedExports.get(l.name))
    } else {
      expect(misplaced).toEqual([])
    }
  })
})
