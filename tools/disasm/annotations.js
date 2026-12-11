/**
 * Merges the two annotation sources for one module section into the symbol data the
 * disassembler uses. Phase B of docs/lemmings_2_toolchain_and_decompilation_plan.md.
 *
 *  - docs/asm/<MODULE>.annotations.json - exported from Ghidra (ExportAnnotations.java).
 *    Regenerated, never hand-edited.
 *  - docs/asm/<MODULE>.manual.json and docs/asm/<MODULE>.manual.<part>.json - hand-written;
 *    format in docs/asm/README.md. Several part files let people work on one module in
 *    parallel; they are merged in file-name order and later names win.
 *    Takes precedence: a manual code entry removes any Ghidra data range covering it,
 *    and a manual data item removes Ghidra function entries inside it.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { loadStructs } from './structs.js'

const DATA_TYPES = new Set(['bytes', 'string', 'words', 'jumptable', 'calltable', 'pointers', 'padding', 'farpointers', 'records'])
const WORD_TYPES = ['words', 'jumptable', 'calltable', 'pointers']
const FIELD_SIZES = { byte: 1, word: 2, dword: 4, far: 4 }

/** Byte length of a data item (explicit `length`, else derived from count and type). */
export function dataLength(d) {
  if (d.length !== undefined) return num(d.length)
  if (WORD_TYPES.includes(d.type) && d.count !== undefined) return num(d.count) * 2
  if (d.type === 'farpointers' && d.count !== undefined) return num(d.count) * 4
  if (d.type === 'records' && d.count !== undefined) return num(d.count) * recordSize(d)
  return undefined
}

/** Record size: explicit `recordSize`, else the sum of its fields. */
export function recordSize(d) {
  if (d.recordSize !== undefined) return num(d.recordSize)
  return (d.fields ?? []).reduce((n, f) => n + (f.size !== undefined ? num(f.size) : FIELD_SIZES[f.type] ?? 1), 0)
}

const ARRAY_KEYS = ['code', 'data', 'labels', 'comments', 'noReturn', 'endsFlow', 'suppress', 'structRefs', 'dropComments']

// A later file replaces an earlier one's data item at the same offset; `dropComments`
// removes earlier files' comments and routine headers at the listed offsets.

/** Loads and merges <MODULE>.manual.json and <MODULE>.manual.*.json (file-name order). */
export function loadManual(repo, module) {
  const dir = join(repo, 'docs/asm')
  const base = `${module}.manual.json`
  const parts = existsSync(dir)
    ? readdirSync(dir).filter((f) => f === base || (f.startsWith(`${module}.manual.`) && f.endsWith('.json') && f !== base)).sort((a, b) => (a === base ? -1 : b === base ? 1 : a.localeCompare(b)))
    : []
  const merged = { module, sections: {}, files: parts }
  let structs = null
  for (const f of parts) {
    const m = JSON.parse(readFileSync(join(dir, f), 'utf8'))
    for (const [name, sec] of Object.entries(m.sections ?? {})) {
      for (const d of sec.data ?? []) {
        // records of a shared struct (docs/asm/structs.json): fields come from the struct.
        if (d.type === 'records' && d.struct) {
          structs ??= loadStructs(repo)
          const st = structs.get(d.struct)
          if (!st) throw new Error(`${f} ${name}: records at ${d.offset} use unknown struct ${d.struct}`)
          d.recordSize = st.size
          d.fields = []
          let at = 0
          for (const fl of st.fields) {
            if (fl.offset > at) d.fields.push({ name: `_pad${at.toString(16)}`, type: 'bytes', size: fl.offset - at })
            d.fields.push({ name: fl.name, type: ['byte', 'word', 'dword', 'far', 'string'].includes(fl.type) ? fl.type : 'bytes', size: fl.size })
            at = fl.offset + fl.size
          }
        }
        if (!DATA_TYPES.has(d.type)) throw new Error(`${f} ${name}: unknown data type '${d.type}' at ${d.offset}`)
        if (dataLength(d) === undefined) throw new Error(`${f} ${name}: ${d.type} at ${d.offset} needs count or length`)
        if (d.type === 'records' && !d.fields?.length && d.recordSize === undefined) throw new Error(`${f} ${name}: records at ${d.offset} need fields`)
      }
      const into = (merged.sections[name] ??= {})
      const drop = new Set((sec.dropComments ?? []).map(num))
      if (drop.size) {
        into.comments = (into.comments ?? []).filter((c) => !drop.has(num(c.offset)))
        into.code = (into.code ?? []).map((c) => (drop.has(num(c.offset)) ? { ...c, comment: undefined } : c))
        into.data = (into.data ?? []).map((d) => (drop.has(num(d.offset)) ? { ...d, comment: undefined } : d))
      }
      const newData = new Set((sec.data ?? []).map((d) => num(d.offset)))
      if (newData.size) into.data = (into.data ?? []).filter((d) => !newData.has(num(d.offset)))
      for (const k of ARRAY_KEYS) if (sec[k]) into[k] = [...(into[k] ?? []), ...sec[k]]
    }
  }
  return merged
}

/** Accepts numbers or "0x..." strings for offsets in manual.json. */
export const num = (v) => (typeof v === 'string' ? parseInt(v, v.startsWith('0x') ? 16 : 10) : v)

const wrap = (text, width = 100) => {
  const lines = []
  for (const para of String(text).split(/\r?\n/)) {
    let line = ''
    for (const word of para.split(/\s+/)) {
      if (line && line.length + word.length + 1 > width) {
        lines.push(line)
        line = word
      } else line = line ? `${line} ${word}` : word
    }
    lines.push(line)
  }
  return lines
}

/**
 * @param {object} p
 * @param {string} p.module
 * @param {'code'|'shared'|'image'} p.which
 * @param {object|undefined} p.ghidra       Ghidra annotation section
 * @param {object|undefined} p.manual       manual.json section (same name)
 * @param {object[]} p.exportDescriptors    .RKO export descriptors ([] for L2.EXE)
 * @param {object[]} p.incomingEntries      code entries declared from another section (cross-section jump tables)
 * @returns {{ names: Map<number,string>, entries: {offset:number,kind:string}[], comments: Map<number,string[]>,
 *             dataItems: object[], avoidRanges: [number,number][], noReturn: Set<number> }}
 */
export function collectSymbols({ module, which, ghidra, manual, exportDescriptors, incomingEntries = [] }) {
  const isCode = which !== 'shared'
  const names = new Map()
  const nameSource = new Map()
  const entries = []
  // Comments are collected per source; a manual routine header replaces Ghidra's
  // comments at the same offset instead of stacking a second block on top.
  const comments = new Map()
  const ghidraComments = new Map()
  const manualHeaders = new Set()
  const addComment = (off, lines) => comments.set(off, [...(comments.get(off) ?? []), ...lines])
  // Priority: manual > export > Ghidra user > Ghidra default.
  const PRIORITY = { manual: 3, export: 2, ghidra: 1, default: 0 }
  const addName = (off, name, src) => {
    // Later manual files override earlier ones, so a part file can rename.
    if (!names.has(off) || PRIORITY[src] > PRIORITY[nameSource.get(off)] || (src === 'manual' && nameSource.get(off) === 'manual')) {
      names.set(off, name)
      nameSource.set(off, src)
    }
  }

  // Manual data first, so Ghidra entries inside it can be dropped.
  const dataItems = []
  for (const d of manual?.data ?? []) {
    const offset = num(d.offset)
    const length = dataLength(d)
    if (length === undefined) throw new Error(`${module} ${which}: data at ${offset} needs a length`)
    const item = { ...d, offset, length, targetBase: num(d.targetBase ?? 0) }
    dataItems.push(item)
    if (d.name) addName(offset, d.name, 'manual')
    if (d.comment) addComment(offset, wrap(d.comment))
  }
  const inManualData = (off) => dataItems.some((d) => off >= d.offset && off < d.offset + d.length)

  const suppress = new Set((manual?.suppress ?? []).map(num))
  for (const e of exportDescriptors) {
    if (isCode && e.moduleRelative && inManualData(e.offset)) addName(e.offset, e.name, 'export') // a data export (e.g. RuleTable)
    else if (isCode && e.moduleRelative) {
      addName(e.offset, e.name, 'export')
      entries.push({ offset: e.offset, kind: 'entry' })
    } else if (!isCode && !e.moduleRelative) addName(e.offset, e.name, 'export')
  }

  if (ghidra) {
    for (const f of ghidra.functions) {
      if (inManualData(f.offset) || suppress.has(f.offset)) continue
      addName(f.offset, f.isDefaultName ? `sub_${f.offset.toString(16).toUpperCase()}` : f.name, f.isDefaultName ? 'default' : 'ghidra')
      if (isCode) entries.push({ offset: f.offset, kind: 'entry' })
    }
    // VGA_RKO_code.bin labels its 14 shared-chunk globals at shared-chunk offsets
    // (Phase A item 6 notes); they are not code addresses.
    const skipLabels = module === 'VGA' && which === 'code'
    for (const l of ghidra.labels) {
      if (l.source !== 'USER_DEFINED' || skipLabels || inManualData(l.offset) || suppress.has(l.offset)) continue
      addName(l.offset, l.name, 'ghidra')
      if (isCode) entries.push({ offset: l.offset, kind: 'jump' })
    }
    for (const c of ghidra.comments) {
      const lines = c.type === 'plate' ? ['-'.repeat(98), ...wrap(c.text), '-'.repeat(98)] : wrap(c.text)
      ghidraComments.set(c.offset, [...(ghidraComments.get(c.offset) ?? []), ...lines])
    }
  }

  for (const c of manual?.code ?? []) {
    const off = num(c.offset)
    if (c.name) addName(off, c.name, 'manual')
    if (c.comment) {
      addComment(off, ['-'.repeat(98), ...wrap(c.comment), '-'.repeat(98)])
      manualHeaders.add(off)
    }
    entries.push({ offset: off, kind: c.kind ?? 'entry' })
  }
  const dropped = new Set((manual?.dropComments ?? []).map(num))
  for (const [off, lines] of ghidraComments) {
    if (manualHeaders.has(off) || dropped.has(off)) continue
    comments.set(off, [...lines, ...(comments.get(off) ?? [])])
  }
  for (const l of manual?.labels ?? []) addName(num(l.offset), l.name, 'manual')
  for (const c of manual?.comments ?? []) addComment(num(c.offset), wrap(c.text))
  entries.push(...incomingEntries)

  // Ghidra data keeps traversal out, as contiguous runs: Ghidra often exports a misread
  // jump table as hundreds of adjacent 2-byte items. The caller drops any run that an
  // entry point lands in (a manual code entry, a table target, an export), since then
  // the whole run is suspect. Runs overlapping manual data, or containing a suppressed
  // offset, are dropped here.
  const items = [...(ghidra?.data ?? [])].map((d) => [d.offset, d.offset + d.length]).sort((x, y) => x[0] - y[0])
  const runs = []
  for (const [a, b] of items) {
    const last = runs[runs.length - 1]
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else runs.push([a, b])
  }
  const avoidRanges = runs.filter(
    ([a, b]) => !dataItems.some((x) => x.offset < b && a < x.offset + x.length) && ![...suppress].some((o) => o >= a && o < b),
  )

  // Tables of code offsets: their targets become code entries (resolved by the caller,
  // which has the bytes), here or in another section (`targetSection`).
  for (const d of dataItems) {
    if (d.type !== 'jumptable' && d.type !== 'calltable') continue
    d.entryKind = d.type === 'calltable' ? 'entry' : 'jump'
    d.targetSection = d.targetSection ?? which
  }

  return {
    names, entries, comments, dataItems, avoidRanges,
    noReturn: new Set((manual?.noReturn ?? []).map(num)),
    endsFlow: new Set((manual?.endsFlow ?? []).map(num)),
    structRefs: (manual?.structRefs ?? []).map((r) => ({ ...r, from: num(r.from), to: num(r.to) })),
  }
}
