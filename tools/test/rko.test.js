import { describe, it, expect } from 'vitest'
import { parseRko, serializeRko } from '../src/lib/rko.js'
import { ORIGINAL_SHA256, sha256 } from './originals.js'
import { readAsset } from './testutil.js'

// All 8 overlay modules L2.EXE's kernel binds at startup (see BOOT.RKB/EDITOR.RKB
// and docs/lemmings_2_exe_rko_analysis_plan.md) - not under LEVELS/STYLES/etc,
// they sit directly in game/ alongside L2.EXE.
const RKO_FILES = [
  'AUTORUN.RKO',
  'TEXT.RKO',
  'BOBS256.RKO',
  'LOAD.RKO',
  'GAL.RKO',
  'VGA.RKO',
  'PROCESS.RKO',
  'L2.RKO',
]

describe('parseRko', () => {
  it.each(RKO_FILES)('%s: parses without error and has plausible fields', (rel) => {
    const bytes = readAsset(rel)
    const rko = parseRko(bytes)
    expect(rko.names.length).toBe(rko.nameCount)
    expect(rko.exports.length).toBe(rko.exportCount)
    expect(rko.imports.length).toBe(rko.nameCount - rko.exportCount)
    expect(rko.exportDescriptors.length).toBe(rko.exportCount)
  })

  // The strongest possible validation of the whole format: the layout accounts
  // for every single byte of the file, with nothing left over and nothing
  // overrun. This is what was checked by hand (scratch script) before writing
  // this parser, confirmed on all 8 files with zero discrepancy - this is the
  // permanent regression test for that result.
  it.each(RKO_FILES)('%s: parsed sections account for the entire file size exactly', (rel) => {
    const bytes = readAsset(rel)
    const rko = parseRko(bytes)
    const headerSize = 16
    const nameTableSize = rko.names.reduce((sum, n) => sum + 1 + n.length + 1, 0)
    const predicted =
      headerSize +
      nameTableSize +
      rko.exportCount * 4 +
      rko.sharedChunk.length +
      rko.sharedNameRelocs.length * 4 +
      rko.sharedSimpleRelocs.length * 3 +
      rko.code.length +
      rko.codeNameRelocs.length * 4 +
      rko.codeSimpleRelocs.length * 3
    expect(predicted).toBe(bytes.length)
  })

  it.each(RKO_FILES)('%s: every relocation references a valid name-table entry', (rel) => {
    const bytes = readAsset(rel)
    const rko = parseRko(bytes)
    for (const reloc of [...rko.sharedNameRelocs, ...rko.codeNameRelocs]) {
      expect(reloc.nameIndex).toBeGreaterThanOrEqual(0)
      expect(reloc.nameIndex).toBeLessThan(rko.names.length)
      expect(reloc.name).toBe(rko.names[reloc.nameIndex])
    }
  })

  it('TEXT.RKO: exports only PrintText, imports the rest', () => {
    const rko = parseRko(readAsset('TEXT.RKO'))
    expect(rko.exports).toEqual(['PrintText'])
    expect(rko.imports).toEqual(['DrawChar', 'DrawMChar', 'BOB', 'BOBFontDraw'])
  })

  it('BOBS256.RKO: fully self-contained, zero imports', () => {
    const rko = parseRko(readAsset('BOBS256.RKO'))
    expect(rko.imports.length).toBe(0)
  })

  it('L2.RKO: exports ColdStart, the game\'s real entry point', () => {
    const rko = parseRko(readAsset('L2.RKO'))
    expect(rko.exports).toContain('ColdStart')
  })

  // Regression guard for a real bug: the name-index field in a name-based
  // relocation record is 6 bits (0-63), not 5 (0-31). Every module up through
  // GAL.RKO has fewer than 32 total names, so a 5-bit mask happened to work by
  // coincidence; PROCESS.RKO has 59 names and its own disassembly caught the
  // bug directly - relocations for imports at index 32+ (AddBOB=42,
  // DrawPointList=43, MAP=31 sits just under the old boundary) were aliasing
  // onto unrelated low-index names whenever the 6th bit of the index was set.
  it('PROCESS.RKO: name relocations resolve to real names beyond the 5-bit (32-entry) boundary', () => {
    const rko = parseRko(readAsset('PROCESS.RKO'))
    expect(rko.names.length).toBeGreaterThan(32)
    const resolvedNames = new Set([...rko.codeNameRelocs, ...rko.sharedNameRelocs].map((r) => r.name))
    // Real imports living at name-table index >= 32 - only resolvable correctly
    // with the 6-bit mask.
    expect(resolvedNames).toContain('AddBOB')
    expect(resolvedNames).toContain('DrawPointList')
    expect(resolvedNames).toContain('MAP')
    for (const reloc of [...rko.codeNameRelocs, ...rko.sharedNameRelocs]) {
      expect(reloc.nameIndex).toBeLessThan(rko.names.length)
      expect(reloc.name).toBe(rko.names[reloc.nameIndex])
    }
  })

  // Regression guard for the same bug class one bit width up: L2.RKO has 183
  // names, requiring 8 bits (0-255), not the 6 bits (0-63) that sufficed for
  // PROCESS.RKO. Without the fix, CALLF sites in DrawStrips/SwapBuffers/
  // AnimateObject alias onto this module's own low-index *data* exports
  // (ObjList, EditBlock, wCollNum, CurrentMapSize, pObjList, Keys, ScanKey) -
  // nonsensical as call targets. With the fix they resolve to real imports
  // whose purpose matches the surrounding code exactly (WaitBlank after a
  // buffer-pointer swap; the four DrawTopStrip/DrawBottomStrip/DrawLeftStrip/
  // DrawRightStrip edge redraws gated by four scroll-direction flag bits;
  // AnimateBlockObject/AnimateSpriteObject dispatched by an object-record type
  // flag).
  it('L2.RKO: name relocations resolve to real names beyond the 6-bit (64-entry) boundary', () => {
    const rko = parseRko(readAsset('L2.RKO'))
    expect(rko.names.length).toBeGreaterThan(64)
    const resolvedNames = new Set([...rko.codeNameRelocs, ...rko.sharedNameRelocs].map((r) => r.name))
    expect(resolvedNames).toContain('WaitBlank')
    expect(resolvedNames).toContain('DrawTopStrip')
    expect(resolvedNames).toContain('DrawBottomStrip')
    expect(resolvedNames).toContain('DrawLeftStrip')
    expect(resolvedNames).toContain('DrawRightStrip')
    expect(resolvedNames).toContain('AnimateBlockObject')
    expect(resolvedNames).toContain('AnimateSpriteObject')
    for (const reloc of [...rko.codeNameRelocs, ...rko.sharedNameRelocs]) {
      expect(reloc.nameIndex).toBeLessThan(rko.names.length)
      expect(reloc.name).toBe(rko.names[reloc.nameIndex])
    }
  })
})

// Phase A of docs/lemmings_2_toolchain_and_decompilation_plan.md: the container
// is understood in both directions. Every byte - including the raw relocation
// type words and export flag bytes, not just their decoded meaning - survives a
// parse/serialize round trip, with header counts recomputed from the content.
describe('serializeRko', () => {
  it.each(RKO_FILES)('%s: parse then serialize is byte-identical to the original', (rel) => {
    const out = serializeRko(parseRko(readAsset(rel)))
    expect(sha256(out)).toBe(ORIGINAL_SHA256[rel])
  })

  it('name relocations: bit 13 (0x2000) is set in every shipped record, and add-byte mode never occurs', () => {
    let total = 0
    for (const rel of RKO_FILES) {
      const rko = parseRko(readAsset(rel))
      for (const r of [...rko.sharedNameRelocs, ...rko.codeNameRelocs]) {
        total++
        expect(r.typeWord & 0x2000).toBe(0x2000)
        expect(r.typeWord & 0x1f00).toBe(0) // bits 8-12 always clear
        expect(r.mode).not.toBe('add-byte')
      }
    }
    expect(total).toBe(1426)
  })

  it('records without raw fields are composed to the same bytes as the shipped encoding', () => {
    for (const rel of RKO_FILES) {
      const rko = parseRko(readAsset(rel))
      const strip = (relocs) => relocs.map(({ typeWord, ...rest }) => rest)
      const rebuilt = {
        ...rko,
        exportDescriptors: rko.exportDescriptors.map(({ flags, ...rest }) => rest),
        sharedNameRelocs: strip(rko.sharedNameRelocs),
        codeNameRelocs: strip(rko.codeNameRelocs),
      }
      expect(sha256(serializeRko(rebuilt))).toBe(ORIGINAL_SHA256[rel])
    }
  })

  it('header counts follow edits: dropping a simple relocation shrinks the file by 3 bytes', () => {
    const original = parseRko(readAsset('LOAD.RKO'))
    const edited = { ...original, codeSimpleRelocs: original.codeSimpleRelocs.slice(1) }
    const bytes = serializeRko(edited)
    expect(bytes.length).toBe(readAsset('LOAD.RKO').length - 3)
    expect(parseRko(bytes).codeSimpleRelocs.length).toBe(original.codeSimpleRelocs.length - 1)
  })
})
