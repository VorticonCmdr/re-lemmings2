/**
 * Reads the generated, annotated disassembly (asm/<MODULE>.asm, asm/<MODULE>.shared.asm) for
 * the harness: label <-> offset maps, instruction lists, routine bodies (for coverage) and
 * the per-byte names of the shared chunks (for readable memory diffs).
 * The asm files are generated (tools/disasm) and byte-identical to the game files, so they are
 * a reliable symbol source; nothing here is used by the port itself.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from '../../../testutil.js'

const parsed = new Map()

/**
 * Parses asm/<file>: every line ending in `;@hex` is one item (instruction or data line) at
 * that offset; `Name:` lines label the next item.
 */
export function parseAsm(file) {
  if (parsed.has(file)) return parsed.get(file)
  const lines = readFileSync(join(REPO_ROOT, 'asm', file), 'utf8').split('\n')
  const items = []
  const labelOff = new Map()
  const offLabels = new Map()
  const headed = new Set() // labels with a `; ---` routine header right before them
  let pending = []
  let sawHeader = false
  for (const line of lines) {
    if (line.startsWith(';')) { if (line.startsWith('; ----')) sawHeader = true; continue }
    const m = /^([A-Za-z_]\w*):\s*$/.exec(line)
    if (m) { pending.push(m[1]); if (sawHeader) headed.add(m[1]); sawHeader = false; continue }
    const mo = /;@([0-9a-f]+)\s*$/.exec(line)
    if (!mo) continue
    sawHeader = false
    const off = parseInt(mo[1], 16)
    const body = line.replace(/;@[0-9a-f]+\s*$/, '').trim()
    const semi = body.indexOf(';')
    const text = (semi >= 0 ? body.slice(0, semi) : body).trim()
    const comment = semi >= 0 ? body.slice(semi + 1).trim() : ''
    for (const l of pending) {
      labelOff.set(l, off)
      if (!offLabels.has(off)) offLabels.set(off, [])
      offLabels.get(off).push(l)
    }
    items.push({ off, text, comment, labels: pending, data: /^d[bwd] /.test(text) })
    pending = []
  }
  const offIdx = new Map(items.map((it, i) => [it.off, i]))
  const res = { items, labelOff, offLabels, offIdx, headed }
  parsed.set(file, res)
  return res
}

/** Best name for a code offset: a non-loc_ label if there is one. */
export function labelAt(asm, off) {
  const ls = asm.offLabels.get(off)
  if (!ls) return undefined
  return ls.find((l) => !l.startsWith('loc_')) ?? ls[0]
}

/** PROCESS (or another module's) code offset of a label; throws for unknown names. */
export function codeOffset(module, name) {
  const asm = parseAsm(`${module}.asm`)
  const off = asm.labelOff.get(name)
  if (off === undefined) throw new Error(`no label ${name} in asm/${module}.asm`)
  return off
}

// ------------------------------------------------------------------ control flow (coverage)

const tablesCache = new Map()
/** dw-lists of labels (jump/call tables): start offset -> [label, ...] */
function tables(asm) {
  if (tablesCache.has(asm)) return tablesCache.get(asm)
  const t = new Map()
  let cur = null
  for (const it of asm.items) {
    const ops = it.data && it.text.startsWith('dw ') ? it.text.slice(3).split(',').map((s) => s.trim()) : null
    if (ops && ops.every((o) => /^[A-Za-z_]\w*$/.test(o) && asm.labelOff.has(o))) {
      if (it.labels.length || cur === null) { cur = it.off; t.set(cur, []) }
      t.get(cur).push(...ops)
    } else cur = null
  }
  tablesCache.set(asm, t)
  return t
}

function tableEntries(asm, T) {
  for (const [o, list] of tables(asm)) if (o <= T && T < o + 2 * list.length) return list.slice((T - o) / 2)
  return []
}

const entriesCache = new Map()
/** Offsets that start a routine: call targets, table entries, labels with a routine header. */
export function routineEntries(asm) {
  if (entriesCache.has(asm)) return entriesCache.get(asm)
  const e = new Set()
  for (const it of asm.items) {
    const m = /^call\s+near ptr (\w+)$/.exec(it.text)
    if (m && asm.labelOff.has(m[1])) e.add(asm.labelOff.get(m[1]))
  }
  // tables reached by `jmp cs:[bx+T]` are jump tables (targets inside a routine); all other
  // label tables (call tables, LemmStateDispatchTable/SkillActivationTable) hold routines
  const jumpTables = new Set()
  for (const it of asm.items) {
    const m = /^jmp\s.*cs:\[bx\+([0-9A-F]+)h\]/i.exec(it.text)
    if (m) {
      const T = parseInt(m[1], 16)
      for (const [o, list] of tables(asm)) if (o <= T && T < o + 2 * list.length) jumpTables.add(o)
    }
  }
  for (const [o, list] of tables(asm)) if (!jumpTables.has(o)) for (const l of list) e.add(asm.labelOff.get(l))
  for (const l of asm.headed) if (!l.startsWith('loc_')) e.add(asm.labelOff.get(l))
  entriesCache.set(asm, e)
  return e
}

/**
 * Instruction offsets of the routine at `entry`: everything reachable by fall-through, jumps
 * and jump tables, not following calls and stopping at other routine entries (tail jumps).
 */
export function routineBody(module, entry) {
  const asm = parseAsm(`${module}.asm`)
  if (typeof entry === 'string') entry = codeOffset(module, entry)
  const entries = routineEntries(asm)
  const seen = new Set()
  const stack = [entry]
  while (stack.length) {
    const o = stack.pop()
    if (seen.has(o)) continue
    const i = asm.offIdx.get(o)
    if (i === undefined || asm.items[i].data) continue
    seen.add(o)
    const it = asm.items[i]
    const [op, ...rest] = it.text.split(/\s+/)
    const arg = rest.join(' ').replace(/^(short|near ptr|far ptr)\s+/, '')
    const go = (t) => { if (t !== undefined && !(t !== entry && entries.has(t))) stack.push(t) }
    const tbl = /cs:\[bx\+([0-9A-F]+)h\]/i.exec(arg)
    let fall = true
    if (op === 'jmp') {
      fall = false
      if (tbl) for (const l of tableEntries(asm, parseInt(tbl[1], 16))) stack.push(asm.labelOff.get(l))
      else go(asm.labelOff.get(arg))
    } else if (/^(j[a-z]+|loop[a-z]*)$/.test(op)) go(asm.labelOff.get(arg))
    else if (/^(ret|retf|iret)$/.test(op) || op === 'JMPF') fall = false
    if (fall && asm.items[i + 1]) stack.push(asm.items[i + 1].off)
  }
  return [...seen].sort((a, b) => a - b)
}

/** Source line of an instruction, for coverage reports. */
export function insnText(module, off) {
  const asm = parseAsm(`${module}.asm`)
  const it = asm.items[asm.offIdx.get(off)]
  return it ? `${off.toString(16)}: ${it.text}${labelAt(asm, off) ? `  (${labelAt(asm, off)})` : ''}` : off.toString(16)
}

// ------------------------------------------------------------------ shared-chunk symbols

/**
 * Per-byte names of a module's shared chunk from asm/<MODULE>.shared.asm: lines with a
 * `; Name[i].field` comment name their item, other items are `Label+delta`.
 * Returns an array indexed by chunk offset (undefined past the last item).
 */
export function sharedNames(module, size) {
  const asm = parseAsm(`${module}.shared.asm`)
  const names = new Array(size)
  let label = null
  let labelOff = 0
  for (let k = 0; k < asm.items.length; k++) {
    const it = asm.items[k]
    const own = it.labels.find((l) => !l.startsWith('loc_'))
    if (own) { label = own; labelOff = it.off }
    const end = asm.items[k + 1]?.off ?? size
    const field = /^(\w+\[\d+\]\.\w+)/.exec(it.comment)
    // a commented data line declares one item (a dw/db with one field per line)
    for (let o = it.off; o < end && o < size; o++) {
      if (field) names[o] = o === it.off ? field[1] : `${field[1]}+${o - it.off}`
      else if (label) names[o] = o === labelOff ? label : `${label}+${(o - labelOff).toString(16)}h`
    }
  }
  return names
}
