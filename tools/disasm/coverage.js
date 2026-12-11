/**
 * Phase B coverage report: what is still unclassified in a module, and where the
 * likely jump tables are.
 *
 *   node tools/disasm/coverage.js MODULE [--section code|shared|image] [--min N] [--all]
 *
 * Prints, per section:
 *  - byte classification totals (code / declared data / unconfirmed Ghidra data / unknown);
 *  - every unknown range of at least --min bytes (default 1), with a hex preview, a
 *    printable-text preview and a linear-sweep decode preview of its first instructions;
 *  - every indirect jump/call in discovered code whose operand is a table in this blob
 *    (e.g. `jmp word ptr cs:[bx+1234h]`) - candidates for `jumptable`/`calltable` items
 *    in docs/asm/<MODULE>.manual.json;
 *  - traversal conflicts (code paths that ran into declared data or the middle of an
 *    instruction) - usually a wrong entry point or a wrong data declaration.
 */
import { fileURLToPath } from 'node:url'
import { analyzeModule, classify } from './build.js'
import { decode } from '../src/lib/x86/decode.js'
import { formatInsn } from '../src/lib/x86/format.js'

const hex = (v, d = 4) => v.toString(16).toUpperCase().padStart(d, '0')

export function coverageReport(module, { section, min = 1, maxRanges = Infinity } = {}) {
  const a = analyzeModule(module)
  const lines = []
  for (const [which, s] of Object.entries(a.sections)) {
    if (section && which !== section) continue
    const c = classify(s.cls)
    const p = (n) => `${n} (${c.total ? ((100 * n) / c.total).toFixed(1) : 0}%)`
    lines.push(`== ${module} ${which}: ${c.total} bytes; code ${p(c.code)}, data ${p(c.data)}, ghidra-data ${p(c.ghidraData)}, unknown ${p(c.unknown)}`)

    // Unknown ranges.
    const ranges = []
    for (let i = 0; i < s.cls.length; ) {
      if (s.cls[i] !== 0) {
        i++
        continue
      }
      let j = i
      while (j < s.cls.length && s.cls[j] === 0) j++
      if (j - i >= min) ranges.push([i, j])
      i = j
    }
    lines.push(`-- unknown ranges (>= ${min} bytes): ${ranges.length}`)
    for (const [i, j] of ranges.slice(0, maxRanges)) {
      const bytes = s.blob.subarray(i, Math.min(j, i + 24))
      const text = [...s.blob.subarray(i, Math.min(j, i + 48))].map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('')
      const name = s.sym.names.get(i)
      lines.push(`[${hex(i)}..${hex(j)}) ${j - i} bytes${name ? ` <${name}>` : ''}`)
      lines.push(`    hex  ${[...bytes].map((b) => hex(b, 2)).join(' ')}${j - i > 24 ? ' ...' : ''}`)
      lines.push(`    text ${text}`)
      if (which !== 'shared') {
        const dec = []
        for (let o = i, k = 0; o < j && k < 6; k++) {
          const insn = decode(s.blob, o)
          if (!insn) break
          dec.push(insn.flow === 'invalid' ? '(bad)' : formatInsn(insn, { label: () => null }).text)
          o += insn.length
        }
        lines.push(`    code ${dec.join(' | ')}`)
      }
    }
    if (ranges.length > maxRanges) lines.push(`    ... ${ranges.length - maxRanges} more`)

    // Indirect jumps/calls through a table in this blob.
    if (which !== 'shared') {
      const cands = []
      for (const [off, insn] of s.disc.insns) {
        if (insn.flow !== 'jmp-indirect' && insn.flow !== 'call-indirect') continue
        const mem = insn.operands.find((o) => o.kind === 'mem')
        const text = formatInsn(insn, { label: () => null }).text
        const declared = mem && s.sym.dataItems.some((d) => mem.disp >= d.offset && mem.disp < d.offset + d.length)
        cands.push(`${hex(off)}  ${text}${mem && mem.disp ? `   table@${hex(mem.disp & 0xffff)} (${mem.seg ?? mem.defaultSeg})` : ''}${declared ? '  [declared]' : ''}`)
      }
      lines.push(`-- indirect jumps/calls in discovered code: ${cands.length}`)
      lines.push(...cands.sort().map((l) => `    ${l}`))
      if (s.disc.conflicts.length) lines.push(`-- traversal conflicts: ${[...new Set(s.disc.conflicts)].sort((x, y) => x - y).map((o) => hex(o)).join(' ')}`)
    }
  }
  return lines.join('\n')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2)
  const module = args.find((x) => !x.startsWith('--'))
  if (!module) {
    console.error('usage: node tools/disasm/coverage.js MODULE [--section code|shared|image] [--min N]')
    process.exit(1)
  }
  const opt = (k) => {
    const i = args.indexOf(k)
    return i >= 0 ? args[i + 1] : undefined
  }
  console.log(coverageReport(module, { section: opt('--section'), min: Number(opt('--min') ?? 1), maxRanges: args.includes('--all') ? Infinity : 200 }))
}
