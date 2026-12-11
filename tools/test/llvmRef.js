// Reference-disassembler harness: runs Apple/LLVM llvm-objdump (16-bit Intel syntax)
// over a raw byte blob by wrapping it in a minimal ELF32 relocatable with one .text section.
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const OBJDUMP = '/Library/Developer/CommandLineTools/usr/bin/llvm-objdump'
export const HAVE_OBJDUMP = existsSync(OBJDUMP)

/** Minimal ELF32 (i386, ET_REL) with `code` as .text. */
export function makeElf(code) {
  const shstr = Buffer.from('\0.text\0.shstrtab\0', 'latin1')
  const textOff = 52
  const shstrOff = textOff + code.length
  const shOff = (shstrOff + shstr.length + 3) & ~3
  const out = Buffer.alloc(shOff + 3 * 40)
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1]).copy(out, 0)
  // e_type, e_machine, e_version, e_entry, e_phoff, e_shoff, e_flags, e_ehsize, e_phentsize, e_phnum, e_shentsize, e_shnum, e_shstrndx
  out.writeUInt16LE(1, 16); out.writeUInt16LE(3, 18); out.writeUInt32LE(1, 20)
  out.writeUInt32LE(shOff, 32); out.writeUInt16LE(52, 40); out.writeUInt16LE(40, 46)
  out.writeUInt16LE(3, 48); out.writeUInt16LE(2, 50)
  Buffer.from(code).copy(out, textOff)
  shstr.copy(out, shstrOff)
  const sh = (i, f) => f.forEach((v, j) => out.writeUInt32LE(v, shOff + i * 40 + j * 4))
  sh(1, [1, 1, 6, 0, textOff, code.length, 0, 0, 1, 0]) // .text PROGBITS AX
  sh(2, [7, 3, 0, 0, shstrOff, shstr.length, 0, 0, 1, 0]) // .shstrtab STRTAB
  return out
}

/**
 * Linear-sweep disassembly of `code`.
 * @returns {{offset:number, length:number, text:string}[]}
 */
export function llvmDisasm(code) {
  const dir = mkdtempSync(join(tmpdir(), 'x86ref-'))
  try {
    const obj = join(dir, 'blob.o')
    writeFileSync(obj, makeElf(code))
    const out = execFileSync(OBJDUMP, ['-d', '-z', '--no-show-raw-insn', '--triple=i386-unknown-unknown-code16', '-M', 'intel', obj], { maxBuffer: 1 << 30, encoding: 'latin1' })
    const res = []
    for (const line of out.split('\n')) {
      const m = /^\s*([0-9a-f]+):\s*(.*)$/.exec(line)
      if (!m) continue
      res.push({ offset: parseInt(m[1], 16), length: 0, text: m[2].trim() })
    }
    for (let i = 0; i < res.length; i++) res[i].length = (i + 1 < res.length ? res[i + 1].offset : code.length) - res[i].offset
    return res
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const SKIP_PREFIX = new Set(['rep', 'repe', 'repne', 'repz', 'repnz', 'lock', 'addr32', 'addr16', 'data16', 'data32', 'cs', 'ds', 'es', 'ss', 'fs', 'gs'])
const NORM = {
  lcall: 'call', ljmp: 'jmp', pushaw: 'pusha', popaw: 'popa', pushal: 'pushad', popal: 'popad',
  sgdtw: 'sgdt', sidtw: 'sidt', lgdtw: 'lgdt', lidtw: 'lidt', sgdtd: 'sgdt', sidtd: 'sidt', lgdtd: 'lgdt', lidtd: 'lidt',
  pause: 'nop', fwait: 'wait', iretw: 'iret', lretw: 'retf', lret: 'retf', retw: 'ret', retl: 'ret',
}

/**
 * True when LLVM printed only prefixes as an "instruction" (it splits off LOCK,
 * XACQUIRE/XRELEASE and any prefixes before them, e.g. `data16 lock`).
 */
export function llvmIsPrefixOnly(text) {
  return text.split(/\s+/).every((t) => SKIP_PREFIX.has(t) || t === 'xacquire' || t === 'xrelease')
}

/** LLVM text -> bare normalized mnemonic ('<unknown>' kept, lone 'lock' kept). */
export function llvmMnemonic(text) {
  if (text.startsWith('<unknown>')) return '<unknown>'
  const toks = text.split(/\s+/)
  let i = 0
  while (i < toks.length - 1 && SKIP_PREFIX.has(toks[i])) i++
  const m = toks[i]
  return NORM[m] ?? m
}
