/**
 * Decompilation progress per module: the Phase B and Phase C metrics of
 * docs/lemmings_2_toolchain_and_decompilation_plan.md in one table.
 *
 *   node tools/disasm/progress.js [MODULE ...] [--list]
 *
 * Columns: unknown bytes, unconfirmed Ghidra-data bytes, traversal conflicts, routines
 * (entry points and call targets in code), routines still without a real name, and
 * routines without a header comment. --list prints the offsets behind the last two.
 */
import { fileURLToPath } from 'node:url'
import { analyzeModule, classify, MODULES, structDispText, relocNotesFor } from './build.js'

const isPlaceholder = (name) => !name || /^(sub|loc|FUN)_[0-9A-F]+$/i.test(name) || /^FUN_/.test(name)

export function moduleProgress(module) {
  const a = analyzeModule(module)
  const row = { module, unknown: 0, ghidraData: 0, conflicts: 0, routines: 0, unnamed: [], uncommented: [], regMem: 0, structMem: 0 }
  for (const [which, s] of Object.entries(a.sections)) {
    const c = classify(s.cls)
    row.unknown += c.unknown
    row.ghidraData += c.ghidraData
    row.conflicts += new Set(s.disc.conflicts).size
    if (which === 'shared') continue
    // Struct coverage: [reg+disp] operands with a single register and a positive displacement.
    const dispText = structDispText(a.structs, s.sym.structRefs, relocNotesFor(a.m, which))
    for (const insn of s.disc.insns.values()) {
      for (const o of insn.operands ?? []) {
        if (o.kind !== 'mem' || o.addrSize !== 16 || [o.base, o.index].filter(Boolean).length !== 1 || !(o.disp > 0)) continue
        row.regMem++
        if (dispText?.(o, insn)) row.structMem++
      }
    }
    // Routines: call entries and call targets, plus jump entries that carry a header
    // or a manual name (dispatch-table handlers such as GAL's opcode handlers).
    const routines = new Set([...s.sym.entries.filter((e) => e.kind === 'entry').map((e) => e.offset), ...s.disc.callTargets])
    for (const e of s.sym.entries) if (e.kind === 'jump' && e.from && s.sym.comments.has(e.offset)) routines.add(e.offset)
    for (const off of routines) {
      if (!s.disc.insns.has(off)) continue // not decoded as code (e.g. a data export)
      row.routines++
      if (isPlaceholder(s.sym.names.get(off))) row.unnamed.push(off)
      if (!s.sym.comments.has(off)) row.uncommented.push(off)
    }
  }
  row.unnamed.sort((x, y) => x - y)
  row.uncommented.sort((x, y) => x - y)
  return row
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2)
  const wanted = args.filter((x) => !x.startsWith('--'))
  const list = args.includes('--list')
  const hex = (o) => o.toString(16).toUpperCase()
  console.log('module    unknown  ghidra  conflicts  routines  unnamed  no-header  struct-ops')
  const tot = { unknown: 0, ghidraData: 0, conflicts: 0, routines: 0, unnamed: 0, uncommented: 0 }
  for (const m of wanted.length ? wanted : MODULES) {
    const r = moduleProgress(m)
    console.log(
      `${m.padEnd(8)} ${String(r.unknown).padStart(8)} ${String(r.ghidraData).padStart(7)} ${String(r.conflicts).padStart(10)} ${String(r.routines).padStart(9)} ${String(r.unnamed.length).padStart(8)} ${String(r.uncommented.length).padStart(10)}  ${r.structMem}/${r.regMem}`,
    )
    for (const k of ['unknown', 'ghidraData', 'conflicts', 'routines']) tot[k] += r[k]
    tot.unnamed += r.unnamed.length
    tot.uncommented += r.uncommented.length
    if (list) {
      console.log(`  unnamed:   ${r.unnamed.map(hex).join(' ')}`)
      console.log(`  no-header: ${r.uncommented.map(hex).join(' ')}`)
    }
  }
  if (!wanted.length) console.log(`${'total'.padEnd(8)} ${String(tot.unknown).padStart(8)} ${String(tot.ghidraData).padStart(7)} ${String(tot.conflicts).padStart(10)} ${String(tot.routines).padStart(9)} ${String(tot.unnamed).padStart(8)} ${String(tot.uncommented).padStart(10)}`)
}
