import { Reader } from './reader.js'

/**
 * Parses a `.RKO` overlay module (AUTORUN/TEXT/BOBS256/LOAD/GAL/VGA/PROCESS/L2.RKO)
 * - the format `L2.EXE`'s own module-loading kernel (`BindModule`) reads to load
 * game logic at runtime. No FORM wrapper, no GSCM compression - a bespoke format,
 * reverse-engineered by disassembling `BindModule` in Ghidra (see
 * docs/lemmings_2_exe_rko_analysis_plan.md for the full derivation). Validated by
 * checking the layout below predicts the exact byte size of all 8 real `.RKO`
 * files with zero discrepancy.
 *
 * Layout: 16-byte header, then a name table, then (in order) export descriptors,
 * a "shared chunk" (data appended to a session-wide cross-module segment, plus
 * its own relocations), then the module's private code+data blob (plus its own
 * relocations). All integers little-endian.
 *
 * @param {Uint8Array} bytes
 */
export function parseRko(bytes) {
  const r = new Reader(bytes)

  const nameCount = r.u16le()
  const exportCount = r.u16le()
  const sharedChunkSize = r.u16le()
  const sharedNameRelocCount = r.u16le() // always 0 in every shipped file, but a real, distinct field
  const sharedSimpleRelocCount = r.u16le()
  const codeSize = r.u16le()
  const codeNameRelocCount = r.u16le()
  const codeSimpleRelocCount = r.u16le()

  const names = []
  for (let i = 0; i < nameCount; i++) {
    const len = r.u8() // includes the null terminator
    const name = r.ascii(len - 1)
    r.u8() // null terminator
    names.push(name)
  }

  /** First `exportCount` names are this module's own exports; the rest are imports. */
  const exports = names.slice(0, exportCount)
  const imports = names.slice(exportCount)

  const exportDescriptors = []
  for (let i = 0; i < exportCount; i++) {
    const nameIndex = r.u8()
    const flags = r.u8() // 0 or 1 in every shipped file
    const offset = r.u16le()
    exportDescriptors.push({ name: names[nameIndex], nameIndex, moduleRelative: flags !== 0, flags, offset })
  }

  const sharedChunk = r.bytesSlice(sharedChunkSize)
  const sharedNameRelocs = readNameRelocs(r, sharedNameRelocCount, names)
  const sharedSimpleRelocs = readSimpleRelocs(r, sharedSimpleRelocCount)

  const code = r.bytesSlice(codeSize)
  const codeNameRelocs = readNameRelocs(r, codeNameRelocCount, names)
  const codeSimpleRelocs = readSimpleRelocs(r, codeSimpleRelocCount)

  return {
    nameCount,
    exportCount,
    names,
    exports,
    imports,
    exportDescriptors,
    sharedChunk,
    sharedNameRelocs,
    sharedSimpleRelocs,
    code,
    codeNameRelocs,
    codeSimpleRelocs,
  }
}

/**
 * 4-byte name-based relocation record: a word whose low 8 bits are a name-table
 * index (looked up at runtime in the global exported-symbol table - this is how
 * cross-module imports get resolved, deferred if the exporting module isn't
 * bound yet) and whose bits 14/15 select the patch mode (1-byte add / 2-byte
 * set / 2-byte add), followed by the word offset within the chunk to patch.
 *
 * The index field's true width was underestimated twice. First read as 5 bits
 * (0-31) - every module up through GAL.RKO happens to have fewer than 32 total
 * names, so that silently worked. PROCESS.RKO has 59 names, and
 * cross-referencing its disassembly against this table caught the bug
 * directly: relocations for names at index 32+ (e.g. `AddBOB` at 42,
 * `DrawPointList` at 43) were aliasing onto unrelated low-index names whenever
 * the 6th bit of the index was set, fixed by widening to 6 bits (0-63).
 * L2.RKO has 183 names (96 exports + 87 imports) and repeated the exact same
 * bug class one bit width up: several genuine CALLF sites in `DrawStrips`/
 * `SwapBuffers`/`AnimateObject` (offsets 0x3798/0x3807/0x3814/0x3821/0x382e/
 * 0x4145/0x4151) resolved via the 6-bit mask to this module's own *data*
 * exports (`pObjList`, `ObjList`, `EditBlock`, `wCollNum`, `CurrentMapSize`,
 * `ScanKey`, `Keys`) - nonsensical as call targets. Adding 128 (0x80, the 8th
 * bit) to each of those resolves them to real, contextually perfect imports
 * instead: `WaitBlank`, `DrawTopStrip`/`DrawBottomStrip`/`DrawLeftStrip`/
 * `DrawRightStrip`, and `AnimateBlockObject`/`AnimateSpriteObject` - exactly
 * the functions those call sites' surrounding logic already implied. Widening
 * to a full 8 bits (0-255, room for name tables up to 256 entries) resolves
 * every relocation in L2.RKO to a real, contextually sensible name with no
 * discrepancies - see docs/lemmings_2_exe_rko_analysis_plan.md's
 * "Relocations" section.
 *
 * The raw `typeWord` is kept alongside the decoded fields so `serializeRko`
 * can write it back exactly. Bits 8-15 hold more than the mode: bit 13
 * (0x2000) selects absolute vs. self-relative patching. When it is clear,
 * `ApplyNameRelocations` (L2.EXE image 0xFCE/0xFEB) subtracts (patch offset + 2)
 * from the resolved value first - the form a near CALL/JMP rel16 to an import
 * would need. It is set (absolute) in every one of the 1,426 name relocations
 * across all 8 shipped files. Also, no shipped record
 * uses the 'add-byte' mode (bits 14 and 15 both clear) - it exists only in
 * `ApplyNameRelocations`' code path.
 */
function readNameRelocs(r, count, names) {
  const relocs = []
  for (let i = 0; i < count; i++) {
    const typeWord = r.u16le()
    const targetOffset = r.u16le()
    const nameIndex = typeWord & 0xff
    const mode = (typeWord & 0x4000) !== 0 ? 'set-segment' : (typeWord & 0x8000) !== 0 ? 'add-word' : 'add-byte'
    relocs.push({ name: names[nameIndex], nameIndex, mode, typeWord, targetOffset })
  }
  return relocs
}

/**
 * 3-byte simple relocation record: a mode byte (no name lookup - a pure
 * structural fixup) followed by the word offset within the chunk to patch.
 */
function readSimpleRelocs(r, count) {
  const relocs = []
  for (let i = 0; i < count; i++) {
    const mode = r.u8()
    const targetOffset = r.u16le()
    relocs.push({ mode, targetOffset })
  }
  return relocs
}

const NAME_RELOC_MODE_BITS = { 'add-byte': 0x0000, 'set-segment': 0x4000, 'add-word': 0x8000 }

/**
 * Inverse of `parseRko`: writes a parsed (or hand-built) module back to bytes.
 * Header counts are recomputed from the arrays, not copied, so the output stays
 * consistent if names/relocs/chunks are edited. `serializeRko(parseRko(f))` is
 * byte-identical to `f` for all 8 shipped modules (tools/test/rko.test.js).
 *
 * Accepts the shape `parseRko` returns. For records built by hand, a name
 * relocation without a raw `typeWord` is composed from `nameIndex` + `mode` with
 * bit 13 set (the value every shipped record carries), and an export descriptor
 * without raw `flags` is written as `moduleRelative ? 1 : 0`.
 *
 * @returns {Uint8Array}
 */
export function serializeRko(rko) {
  const out = []
  const u8 = (v) => out.push(v & 0xff)
  const u16 = (v) => out.push(v & 0xff, (v >> 8) & 0xff)
  const bytes = (b) => { for (const x of b) out.push(x) }

  u16(rko.names.length)
  u16(rko.exportDescriptors.length)
  u16(rko.sharedChunk.length)
  u16(rko.sharedNameRelocs.length)
  u16(rko.sharedSimpleRelocs.length)
  u16(rko.code.length)
  u16(rko.codeNameRelocs.length)
  u16(rko.codeSimpleRelocs.length)

  for (const name of rko.names) {
    if (name.length > 254) throw new Error(`name too long: ${name}`)
    u8(name.length + 1)
    for (let i = 0; i < name.length; i++) u8(name.charCodeAt(i))
    u8(0)
  }

  for (const e of rko.exportDescriptors) {
    u8(e.nameIndex)
    u8(e.flags ?? (e.moduleRelative ? 1 : 0))
    u16(e.offset)
  }

  const nameRelocs = (relocs) => {
    for (const rel of relocs) {
      if (rel.typeWord !== undefined) u16(rel.typeWord)
      else {
        const modeBits = NAME_RELOC_MODE_BITS[rel.mode]
        if (modeBits === undefined) throw new Error(`unknown name-reloc mode: ${rel.mode}`)
        u16((rel.nameIndex & 0xff) | 0x2000 | modeBits)
      }
      u16(rel.targetOffset)
    }
  }
  const simpleRelocs = (relocs) => {
    for (const rel of relocs) {
      u8(rel.mode)
      u16(rel.targetOffset)
    }
  }

  bytes(rko.sharedChunk)
  nameRelocs(rko.sharedNameRelocs)
  simpleRelocs(rko.sharedSimpleRelocs)
  bytes(rko.code)
  nameRelocs(rko.codeNameRelocs)
  simpleRelocs(rko.codeSimpleRelocs)

  return Uint8Array.from(out)
}
