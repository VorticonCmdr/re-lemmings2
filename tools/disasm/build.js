/**
 * Disassemble-and-rebuild pipeline for L2.EXE and the eight .RKO modules.
 * Phases A/B of docs/lemmings_2_toolchain_and_decompilation_plan.md.
 *
 *   node tools/disasm/build.js [MODULE ...]     (default: all; MODULE = L2.EXE, TEXT, VGA, ...)
 *
 * For each module: merge annotations (Ghidra export + hand-written manual.json, see
 * annotations.js), discover code from entry points, emit JWasm source, assemble, and
 * compare with the original bytes item by item. Items JWasm encodes differently are
 * demoted to `db` and the loop repeats until the assembled blob is byte-identical.
 * Writes asm/<MODULE>.asm (+ asm/<MODULE>.shared.asm), then re-packs the module and
 * checks it against the original file.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseRko, serializeRko } from '../src/lib/rko.js'
import { parseMz, serializeMz } from '../src/lib/mz.js'
import { formatInsn } from '../src/lib/x86/format.js'
import { discoverCode } from './analyze.js'
import { emitSource, makeLabelNamer, dataItemsToPseudoInsns } from './emit.js'
import { assemble } from './jwasm.js'
import { collectSymbols, loadManual, num, recordSize } from './annotations.js'
import { loadStructs, structsInclude, fieldExpr } from './structs.js'

export const REPO = fileURLToPath(new URL('../../', import.meta.url))
export const MODULES = ['L2.EXE', 'AUTORUN', 'TEXT', 'LOAD', 'BOBS256', 'GAL', 'VGA', 'PROCESS', 'L2']

/** Loads a module's file, parsed form, blobs and both annotation sources. */
export function loadModule(module) {
  const file = module === 'L2.EXE' ? 'L2.EXE' : `${module}.RKO`
  const bytes = new Uint8Array(readFileSync(join(REPO, 'game', file)))
  const ann = JSON.parse(readFileSync(join(REPO, 'docs/asm', `${module}.annotations.json`), 'utf8'))
  const manual = loadManual(REPO, module)
  const ms = manual.sections ?? {}
  if (module === 'L2.EXE') {
    const mz = parseMz(bytes)
    return { module, file, bytes, ann, manual, mz, sections: { image: { blob: mz.image, ghidra: ann.sections.image, manual: ms.image } } }
  }
  const rko = parseRko(bytes)
  return {
    module, file, bytes, ann, manual, rko,
    sections: {
      code: { blob: rko.code, ghidra: ann.sections.code, manual: ms.code },
      shared: { blob: rko.sharedChunk, ghidra: ann.sections.shared, manual: ms.shared },
    },
  }
}

export function relocNotesFor(m, which) {
  const notes = new Map()
  if (m.mz) {
    for (const r of m.mz.relocs) {
      const at = r.segment * 16 + r.offset
      notes.set(at, 'MZ segment fixup')
      notes.set(at + 1, 'MZ segment fixup')
    }
    return notes
  }
  const nameRelocs = which === 'code' ? m.rko.codeNameRelocs : m.rko.sharedNameRelocs
  const simpleRelocs = which === 'code' ? m.rko.codeSimpleRelocs : m.rko.sharedSimpleRelocs
  for (const r of nameRelocs) {
    const width = r.mode === 'add-byte' ? 1 : 2
    for (let i = 0; i < width; i++) notes.set(r.targetOffset + i, `${r.name} (${r.mode})`)
  }
  for (const r of simpleRelocs) for (let i = 0; i < 2; i++) notes.set(r.targetOffset + i, `fixup mode ${r.mode}`)
  return notes
}

/**
 * Resolves direct far calls/jumps (CALLF/JMPF ptr16:16) that target this same blob:
 *  - .RKO code: the segment word carries a simple relocation whose mode stores the module's
 *    own code segment (bit 0 clear, bit 1 set - from the kernel's ApplySimpleRelocations,
 *    see docs/asm/L2.EXE.manual.json); the offset word is then a code-blob offset.
 *  - L2.EXE: the segment word carries an MZ relocation and holds 0 (the code segment).
 */
function farTargetResolver(m, which) {
  if (m.mz) {
    const segFixups = new Set(m.mz.relocs.map((r) => r.segment * 16 + r.offset))
    return (insn) => {
      const far = insn.operands.find((o) => o.kind === 'far')
      if (!far || insn.bytes[0] !== 0x9a && insn.bytes[0] !== 0xea) return null
      return segFixups.has(insn.offset + 3) && far.seg === 0 ? far.off : null
    }
  }
  if (which !== 'code') return undefined
  const ownSeg = new Set(m.rko.codeSimpleRelocs.filter((r) => (r.mode & 1) === 0 && (r.mode & 2) !== 0).map((r) => r.targetOffset))
  return (insn) => {
    const far = insn.operands.find((o) => o.kind === 'far')
    if (!far || insn.bytes[0] !== 0x9a && insn.bytes[0] !== 0xea) return null
    return ownSeg.has(insn.offset + 3) ? far.off : null
  }
}

/**
 * Runs the emit/assemble/compare loop for one blob.
 * @returns {{ source: string, bin: Uint8Array, stats: object, raw: Set<number> }}
 */
export function rebuildBlob(blob, { insns, labels, comments, relocNotes, dispText = null, includes = {}, maxPasses = 40 }) {
  const include = Object.keys(includes)[0] ?? null
  // Instructions the formatter already knows JWasm would encode differently.
  const raw = new Set()
  for (const [off, insn] of insns) if (!insn.data && !formatInsn(insn, { label: () => null, zeroSymbol: 'ZERO16' }).exact) raw.add(off)
  const presetRaw = raw.size
  let lastMessages = ''
  for (let pass = 1; pass <= maxPasses; pass++) {
    const { source, lineItems } = emitSource({ blob, insns, raw, labels, comments, relocNotes, dispText, include })
    const res = assemble(source, { files: includes })
    lastMessages = res.messages
    if (!res.ok) {
      let demoted = 0
      for (const m of res.messages.matchAll(/\((\d+)\) : Error/g)) {
        const item = lineItems.get(Number(m[1]))
        if (item !== undefined && !raw.has(item)) {
          raw.add(item)
          demoted++
        }
      }
      if (!demoted) throw new Error(`assembly failed and no item to demote:\n${res.messages.slice(0, 2000)}`)
      continue
    }
    const ordered = [...insns.keys()].filter((o) => !raw.has(o)).sort((a, b) => a - b)
    let demoted = 0
    let drifted = false
    for (let k = 0; k < ordered.length; k++) {
      const off = ordered[k]
      const at = res.tags.get(off.toString(16))
      const len = insns.get(off).length
      if (at === undefined) continue
      if (at !== off) {
        // The previous item changed size; demote it and re-run.
        if (k > 0) {
          raw.add(ordered[k - 1])
          demoted++
        }
        drifted = true
        break
      }
      let same = res.bin.length >= at + len
      for (let i = 0; same && i < len; i++) if (res.bin[at + i] !== blob[off + i]) same = false
      if (!same) {
        raw.add(off)
        demoted++
      }
    }
    const identical = res.bin.length === blob.length && res.bin.every((b, i) => b === blob[i])
    if (identical) {
      const real = insns.size - raw.size
      return { source, bin: res.bin, raw, stats: { passes: pass, items: insns.size, real, raw: raw.size, presetRaw } }
    }
    if (!demoted && !drifted) throw new Error(`assembled output differs but no item to blame (size ${res.bin.length} vs ${blob.length})`)
  }
  throw new Error(`did not converge in ${maxPasses} passes:\n${lastMessages.slice(0, 1000)}`)
}

/**
 * Analyzes one module without assembling: symbols, discovered code, data items and a
 * byte classification per section. Shared by build and the coverage report.
 */
export function analyzeModule(module) {
  const m = loadModule(module)
  const exportDescriptors = m.rko?.exportDescriptors ?? []
  // Shared chunks first: their tables can declare entry points into the code blob.
  const order = Object.keys(m.sections).sort((a, b) => (a === 'shared' ? -1 : b === 'shared' ? 1 : 0))
  const incoming = Object.fromEntries(order.map((s) => [s, []]))
  const out = { m, sections: {}, structs: loadStructs(REPO) }

  for (const which of order) {
    const sec = m.sections[which]
    const blob = sec.blob
    const sym = collectSymbols({ module, which, ghidra: sec.ghidra, manual: sec.manual, exportDescriptors, incomingEntries: incoming[which] })
    const push = (d, entry) => {
      if (d.targetSection === which) sym.entries.push(entry)
      else incoming[d.targetSection]?.push(entry)
    }
    for (const d of sym.dataItems) {
      d.section = which
      // records: a `far` field with entryKind declares a code entry per record.
      if (d.type === 'records' && d.fields?.some((f) => f.entryKind)) {
        d.targetSection = d.targetSection ?? which
        const size = recordSize(d)
        for (let r = 0; d.offset + (r + 1) * size <= d.offset + d.length; r++) {
          let fo = d.offset + r * size
          for (const f of d.fields) {
            const fsize = f.size !== undefined ? num(f.size) : { byte: 1, word: 2, dword: 4, far: 4 }[f.type] ?? 1
            if (f.entryKind && (f.type === 'far' || f.type === 'word'))
              push(d, { offset: ((blob[fo] | (blob[fo + 1] << 8)) - d.targetBase) & 0xffff, kind: f.entryKind, from: `${which}:${fo}` })
            fo += fsize
          }
        }
        continue
      }
      const isFarCode = d.type === 'farpointers' && d.entryKind
      if (d.type !== 'jumptable' && d.type !== 'calltable' && !isFarCode) continue
      d.targetSection = d.targetSection ?? which
      const step = isFarCode ? 4 : 2
      for (let o = d.offset; o + step - 1 < d.offset + d.length; o += step) {
        const target = ((blob[o] | (blob[o + 1] << 8)) - d.targetBase) & 0xffff
        push(d, { offset: target, kind: d.entryKind, from: `${which}:${o}` })
      }
    }
    // A Ghidra data run that any entry point lands in is suspect as a whole.
    sym.avoidRanges = sym.avoidRanges.filter(([a, b]) => !sym.entries.some((e) => e.offset >= a && e.offset < b))
    const dataRanges = [...sym.avoidRanges, ...sym.dataItems.map((d) => [d.offset, d.offset + d.length])]
    const disc =
      which === 'shared'
        ? { insns: new Map(), callTargets: new Set(), jumpTargets: new Set(), conflicts: [] }
        : discoverCode(blob, sym.entries, { dataRanges, noReturn: sym.noReturn, endsFlow: sym.endsFlow, farTarget: farTargetResolver(m, which) })

    // Byte classes: 0 unknown, 1 code, 2 declared data, 3 Ghidra data (unconfirmed).
    const cls = new Uint8Array(blob.length)
    for (const [a, b] of sym.avoidRanges) cls.fill(3, a, Math.min(b, blob.length))
    for (const d of sym.dataItems) cls.fill(2, d.offset, Math.min(d.offset + d.length, blob.length))
    for (const [off, insn] of disc.insns) cls.fill(1, off, off + insn.length)

    out.sections[which] = { blob, sym, disc, cls }
  }
  return out
}

/** Classification counts for one section. */
export function classify(cls) {
  const c = [0, 0, 0, 0]
  for (const v of cls) c[v]++
  return { unknown: c[0], code: c[1], data: c[2], ghidraData: c[3], total: cls.length }
}

/**
 * Struct-field displacements from manual `structRefs` ({from, to, reg, struct}: inside
 * code offsets from..to, a memory operand whose only register is `reg` points at `struct`).
 */
export function structDispText(structs, refs, relocNotes) {
  if (!refs?.length) return null
  return (o, insn) => {
    const regs = [o.base, o.index].filter(Boolean)
    if (regs.length !== 1) return null
    if (o.dispSize && [...Array(o.dispSize).keys()].some((k) => relocNotes.has(insn.offset + o.dispPos + k))) return null
    for (const r of refs) {
      if (insn.offset < r.from || insn.offset > r.to || r.reg !== regs[0]) continue
      if (!o.dispSize && r.bare === false) continue // `[reg]` without displacement left alone
      const st = structs.get(r.struct)
      if (!st) throw new Error(`structRefs: unknown struct ${r.struct}`)
      return fieldExpr(st, o.dispSize ? o.disp : 0)
    }
    return null
  }
}

export function buildModule(module, { write = true } = {}) {
  const a = analyzeModule(module)
  const { m } = a
  const result = { module, sections: {} }
  const bins = {}
  const sources = {}

  for (const [which, s] of Object.entries(a.sections)) {
    const namer = makeLabelNamer()
    const labels = new Map()
    for (const [off, name] of [...s.sym.names].sort((x, y) => x[0] - y[0])) labels.set(off, namer(name, off))
    for (const t of s.disc.callTargets) if (!labels.has(t)) labels.set(t, namer(`sub_${t.toString(16).toUpperCase()}`, t))
    for (const t of s.disc.jumpTargets) if (!labels.has(t)) labels.set(t, namer(`loc_${t.toString(16).toUpperCase()}`, t))
    for (const e of s.sym.entries) if (!labels.has(e.offset) && e.offset < s.blob.length) labels.set(e.offset, namer(`loc_${e.offset.toString(16).toUpperCase()}`, e.offset))

    for (const name of labels.values())
      if (a.structs.has(name)) throw new Error(`${module} ${which}: label ${name} has the same name as a struct in docs/asm/structs*.json`)
    const nameIn = (section, off) => a.sections[section]?.sym.names.get(off) ?? null
    const items = new Map([...s.disc.insns, ...dataItemsToPseudoInsns(s.blob, s.sym.dataItems, new Set(labels.keys()), nameIn)])
    const relocNotes = relocNotesFor(m, which)
    const r = rebuildBlob(s.blob, {
      insns: items, labels, comments: s.sym.comments, relocNotes,
      dispText: structDispText(a.structs, s.sym.structRefs, relocNotes),
      includes: a.structs.size ? { 'structs.inc': structsInclude(a.structs) } : {},
    })
    bins[which] = r.bin
    sources[which] = r.source
    result.sections[which] = { ...r.stats, ...classify(s.cls), conflicts: s.disc.conflicts.length }
  }

  let rebuilt
  if (m.mz) rebuilt = serializeMz({ ...m.mz, image: bins.image })
  else rebuilt = serializeRko({ ...m.rko, code: bins.code, sharedChunk: bins.shared })
  result.identical = rebuilt.length === m.bytes.length && rebuilt.every((b, i) => b === m.bytes[i])

  if (write) {
    const dir = join(REPO, 'asm')
    mkdirSync(dir, { recursive: true })
    if (a.structs.size) writeFileSync(join(dir, 'structs.inc'), structsInclude(a.structs))
    for (const [which, src] of Object.entries(sources)) {
      const blob = a.sections[which].blob
      const what = which === 'image' ? 'load image' : which === 'code' ? 'private code+data blob' : 'shared chunk'
      const name = which === 'shared' ? `${module}.shared.asm` : `${module}.asm`
      writeFileSync(join(dir, name), `; ${m.file} - ${what} (${blob.length} bytes)\n${src}`)
    }
  }
  return result
}

const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(1)}%` : '-')

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const wanted = process.argv.slice(2).length ? process.argv.slice(2) : MODULES
  for (const mod of wanted) {
    const t = Date.now()
    const r = buildModule(mod)
    const parts = Object.entries(r.sections).map(
      ([w, s]) =>
        `${w}: code ${pct(s.code, s.total)} data ${pct(s.data, s.total)} ghidra-data ${pct(s.ghidraData, s.total)} unknown ${pct(s.unknown, s.total)} (db-fallback ${s.raw}/${s.items}, conflicts ${s.conflicts})`,
    )
    console.log(`${mod.padEnd(8)} ${r.identical ? 'IDENTICAL' : 'DIFFERENT'}  ${parts.join(' | ')}  ${Date.now() - t} ms`)
  }
}
