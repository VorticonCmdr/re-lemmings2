import { describe, it, expect } from 'vitest'
import { decode } from '../src/lib/x86/decode.js'
import { formatInsn } from '../src/lib/x86/format.js'
import { parseRko } from '../src/lib/rko.js'
import { parseMz } from '../src/lib/mz.js'
import { readAsset } from './testutil.js'
import { existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hex } from '../src/lib/x86/format.js'
import { HAVE_OBJDUMP, llvmDisasm, llvmMnemonic, llvmIsPrefixOnly } from './llvmRef.js'

const d = (...b) => decode(Uint8Array.from(b), 0)
const fmt = (...b) => formatInsn(d(...b))

describe('x86 decode: hand-written encodings', () => {
  it('16-bit ModRM forms', () => {
    let i = d(0x8b, 0x46, 0x00) // mov ax,[bp+0]
    expect(i.length).toBe(3)
    expect(i.operands[1]).toMatchObject({ kind: 'mem', base: 'bp', index: null, disp: 0, dispPos: 2, dispSize: 1, defaultSeg: 'ss', size: 2 })
    i = d(0x8b, 0x06, 0x34, 0x12) // mov ax,[1234h] (mod 0 rm 6 = direct)
    expect(i.operands[1]).toMatchObject({ base: null, index: null, disp: 0x1234, dispPos: 2, dispSize: 2, defaultSeg: 'ds' })
    i = d(0x8b, 0x42, 0xfe) // mov ax,[bp+si-2]
    expect(i.operands[1]).toMatchObject({ base: 'bp', index: 'si', disp: -2, defaultSeg: 'ss' })
    i = d(0x8b, 0x87, 0xfe, 0xff) // mov ax,[bx+0FFFEh] (disp16)
    expect(i.operands[1]).toMatchObject({ base: 'bx', disp: 0xfffe, dispSize: 2 })
    expect(i.length).toBe(4)
    expect(d(0x8b, 0xc3).operands.map((o) => o.name)).toEqual(['ax', 'bx'])
  })

  it('segment overrides', () => {
    let i = d(0x26, 0x8a, 0x07)
    expect(i.length).toBe(3)
    expect(i.prefixes).toMatchObject({ seg: 'es', order: [0x26] })
    expect(i.operands[1].seg).toBe('es')
    i = d(0x26, 0x2e, 0x8b, 0x07) // last override wins
    expect(i.operands[1].seg).toBe('cs')
    i = d(0x64, 0x8b, 0x07)
    expect(i.operands[1].seg).toBe('fs')
    expect(fmt(0x26, 0x8a, 0x07).text).toBe('mov al, byte ptr es:[bx]')
  })

  it('0x66 / 0x67 forms', () => {
    let i = d(0x66, 0x83, 0xc0, 0xff) // add eax,-1
    expect(i.mnemonic).toBe('add')
    expect(i.operands[0]).toMatchObject({ name: 'eax', size: 4 })
    expect(i.operands[1]).toMatchObject({ value: 0xffffffff, size: 4, fieldSize: 1, pos: 3, signExtended: true })
    i = d(0x66, 0xb8, 1, 2, 3, 4)
    expect(i.length).toBe(6)
    expect(i.operands[1]).toMatchObject({ value: 0x04030201, size: 4, fieldSize: 4, pos: 2 })
    i = d(0x67, 0x8b, 0x44, 0x8d, 0x02) // mov ax,[ebp+ecx*4+2]
    expect(i.length).toBe(5)
    expect(i.operands[1]).toMatchObject({ base: 'ebp', index: 'ecx', scale: 4, disp: 2, dispPos: 4, addrSize: 32, defaultSeg: 'ss' })
    i = d(0x67, 0x8b, 0x04, 0x25, 1, 2, 3, 4) // SIB, no base, no index, disp32
    expect(i.length).toBe(8)
    expect(i.operands[1]).toMatchObject({ base: null, index: null, disp: 0x04030201, dispSize: 4, dispPos: 4 })
    i = d(0x67, 0x8b, 0x05, 1, 2, 3, 4)
    expect(i.length).toBe(7)
    i = d(0x67, 0xa1, 1, 2, 3, 4) // moffs32
    expect(i.length).toBe(6)
    expect(i.operands[1]).toMatchObject({ kind: 'mem', disp: 0x04030201, dispPos: 2, dispSize: 4 })
    expect(d(0x66, 0x98).mnemonic).toBe('cwde')
    expect(d(0x67, 0xe3, 0x00).mnemonic).toBe('jecxz')
    expect(d(0x66, 0xa5).mnemonic).toBe('movsd')
  })

  it('immediate sign extension and group opcodes', () => {
    const i = d(0x83, 0x3e, 0x34, 0x12, 0x80) // cmp word ptr [1234h],-80h
    expect(i.mnemonic).toBe('cmp')
    expect(i.operands[1]).toMatchObject({ value: 0xff80, size: 2, fieldSize: 1, pos: 4, signExtended: true })
    expect(fmt(0x83, 0x3e, 0x34, 0x12, 0x80).text).toBe('cmp word ptr ds:[1234h], -80h')
    expect(d(0x80, 0x0f, 0x01).mnemonic).toBe('or')
    expect(d(0x81, 0xe8, 0x34, 0x12).operands[1]).toMatchObject({ value: 0x1234, fieldSize: 2, pos: 2 })
    expect(d(0xc0, 0xe0, 0x04).mnemonic).toBe('shl')
    expect(d(0xc1, 0xf8, 0x04).mnemonic).toBe('sar')
    expect(d(0xd1, 0xe8).mnemonic).toBe('shr')
    expect(d(0xd3, 0xc0).operands[1].name).toBe('cl')
    expect(d(0xf6, 0x07, 0x01)).toMatchObject({ mnemonic: 'test', length: 3 })
    expect(d(0xf7, 0x07, 0x01, 0x00)).toMatchObject({ mnemonic: 'test', length: 4 })
    expect(d(0xf7, 0xf3)).toMatchObject({ mnemonic: 'div', length: 2 })
    expect(d(0xfe, 0xc0).mnemonic).toBe('inc')
    expect(d(0xfe, 0xd0).flow).toBe('invalid')
    expect(d(0xff, 0x17)).toMatchObject({ mnemonic: 'call', flow: 'call-indirect', farIndirect: false })
    expect(d(0xff, 0x1f)).toMatchObject({ mnemonic: 'call', flow: 'call-indirect', farIndirect: true })
    expect(d(0xff, 0x1f).operands[0].size).toBe(4)
    expect(d(0xff, 0xd8).flow).toBe('invalid') // call far with register operand
    expect(d(0xff, 0xe0)).toMatchObject({ mnemonic: 'jmp', flow: 'jmp-indirect' })
    expect(d(0xff, 0xff).flow).toBe('invalid')
  })

  it('far pointers, branches, ENTER', () => {
    let i = d(0x9a, 0x34, 0x12, 0x78, 0x56)
    expect(i).toMatchObject({ mnemonic: 'call', flow: 'call-far', length: 5 })
    expect(i.operands[0]).toMatchObject({ kind: 'far', off: 0x1234, seg: 0x5678, pos: 1, offSize: 2 })
    expect(d(0xea, 0, 0, 0, 0).flow).toBe('jmp-far')
    i = decode(Uint8Array.from([0x90, 0x90, 0xeb, 0xfe]), 2)
    expect(i).toMatchObject({ flow: 'jmp', target: 2 })
    expect(i.operands[0]).toMatchObject({ kind: 'rel', pos: 1, fieldSize: 1 })
    i = d(0xe8, 0xfd, 0xff) // call to 0
    expect(i).toMatchObject({ flow: 'call', target: 0 })
    i = d(0xe9, 0x00, 0x80) // wraps at 16 bits
    expect(i.target).toBe((3 + 0x8000 - 0x10000) & 0xffff)
    i = d(0x0f, 0x84, 0x00, 0x10)
    expect(i).toMatchObject({ mnemonic: 'je', flow: 'jcc', length: 4, target: 0x1004 })
    expect(d(0xe2, 0xfe)).toMatchObject({ mnemonic: 'loop', flow: 'jcc', target: 0 })
    i = d(0xc8, 0x10, 0x00, 0x01)
    expect(i).toMatchObject({ mnemonic: 'enter', length: 4 })
    expect(i.operands.map((o) => [o.value, o.pos, o.fieldSize])).toEqual([[0x10, 1, 2], [1, 3, 1]])
    expect(d(0xc3).flow).toBe('ret')
    expect(d(0xca, 2, 0).flow).toBe('retf')
    expect(d(0xcf).flow).toBe('iret')
    expect(d(0xcd, 0x21).flow).toBe('int')
    expect(d(0xf4).flow).toBe('halt')
  })

  it('x87 lengths', () => {
    expect(d(0xd9, 0xc0)).toMatchObject({ mnemonic: 'fld', length: 2 })
    expect(d(0xdd, 0x06, 0x34, 0x12)).toMatchObject({ mnemonic: 'fld', length: 4 })
    expect(d(0xdd, 0x06, 0x34, 0x12).operands[0].size).toBe(8)
    expect(d(0xdb, 0x2f).operands[0].size).toBe(10)
    expect(d(0xd8, 0x47, 0x04)).toMatchObject({ mnemonic: 'fadd', length: 3 })
    expect(d(0xde, 0xd9)).toMatchObject({ mnemonic: 'fcompp', length: 2 })
    expect(d(0xdf, 0xe0)).toMatchObject({ mnemonic: 'fnstsw', length: 2 })
    expect(d(0xd9, 0xe8).mnemonic).toBe('fld1')
    expect(d(0x67, 0xd9, 0x84, 0x88, 1, 2, 3, 4).length).toBe(8)
    expect(fmt(0xdc, 0xe9).text).toBe('fsub st(1), st')
    expect(fmt(0xd8, 0xe9).text).toBe('fsubr st, st(1)')
  })

  it('386 0F map', () => {
    expect(d(0x0f, 0x94, 0xc0).mnemonic).toBe('sete')
    expect(d(0x66, 0x0f, 0xb6, 0x07).operands.map((o) => o.size)).toEqual([4, 1])
    expect(d(0x0f, 0xbf, 0x07).operands.map((o) => o.size)).toEqual([2, 2])
    expect(d(0x0f, 0xa4, 0xc0, 0x02)).toMatchObject({ mnemonic: 'shld', length: 4 })
    expect(d(0x0f, 0xba, 0xe0, 0x03)).toMatchObject({ mnemonic: 'bt', length: 4 })
    expect(d(0x0f, 0xa0).operands[0].name).toBe('fs')
    expect(d(0x0f, 0xb2, 0x07)).toMatchObject({ mnemonic: 'lss', length: 3 })
    expect(d(0x0f, 0x22, 0xc0).operands.map((o) => o.name)).toEqual(['cr0', 'eax'])
    expect(d(0x0f, 0x20, 0x06).length).toBe(3) // MOV CR ignores mod: no displacement
  })

  it('prefixes, invalid, truncation', () => {
    expect(d(0xd6).mnemonic).toBe('salc')
    expect(d(0xf3, 0xa4)).toMatchObject({ mnemonic: 'movsb', length: 2 })
    expect(d(0xf3, 0xa4).prefixes.rep).toBe('rep')
    expect(d(0xf3, 0xa6).prefixes.rep).toBe('repe')
    expect(d(0xf2, 0xae).prefixes.rep).toBe('repne')
    expect(d(0xf0, 0x01, 0x07).prefixes.lock).toBe(true)
    expect(d(0xf0, 0x40)).toMatchObject({ flow: 'invalid', length: 1 }) // LOCK on non-lockable: #UD
    expect(d(0x0f, 0x0b)).toMatchObject({ flow: 'invalid', length: 1 })
    expect(d(0x8c, 0xf0).flow).toBe('invalid') // sreg 6
    expect(d(0x8d, 0xc0).flow).toBe('invalid') // LEA reg
    expect(d(0x8b)).toBeNull()
    expect(d(0x66, 0xb8, 1, 2)).toBeNull()
    expect(d(0x26)).toBeNull()
  })
})

describe('x86 format', () => {
  it('basic MASM text', () => {
    expect(fmt(0x8b, 0x46, 0x00).text).toBe('mov ax, word ptr [bp+0h]')
    expect(fmt(0x8b, 0x42, 0xfe).text).toBe('mov ax, word ptr [bp+si-2h]')
    expect(fmt(0xa1, 0x34, 0x12)).toMatchObject({ text: 'mov ax, word ptr ds:[1234h]', exact: true })
    expect(fmt(0x66, 0x26, 0x8b, 0x07)).toMatchObject({ text: 'mov eax, dword ptr es:[bx]', exact: true, prefixBytes: [] })
    expect(fmt(0xb8, 0xcd, 0xab).text).toBe('mov ax, 0ABCDh')
    expect(fmt(0x67, 0x8b, 0x44, 0x8d, 0x02).text).toBe('mov ax, word ptr [ebp+ecx*4+2h]')
    expect(fmt(0xf3, 0xa4).text).toBe('rep movsb')
    expect(fmt(0x2e, 0xa4)).toMatchObject({ text: 'movs byte ptr es:[di], byte ptr cs:[si]', exact: true, prefixBytes: [] })
    expect(fmt(0xcc).text).toBe('int 3')
    expect(fmt(0xd4, 0x0a).text).toBe('aam')
    expect(fmt(0x66, 0x6a, 0xff).text).toBe('pushd -1h')
  })

  it('branches: labels and $-relative fallback', () => {
    const i = decode(Uint8Array.from([0x90, 0xeb, 0xfd]), 1)
    expect(formatInsn(i).text).toBe('jmp short $-1h')
    expect(formatInsn(i, { label: (t) => (t === 0 ? 'L0' : null) }).text).toBe('jmp short L0')
    expect(fmt(0xe8, 0, 0).text).toBe('call near ptr $+3h')
    expect(fmt(0x74, 0x02).text).toBe('je $+4h')
    expect(fmt(0x0f, 0x84, 0, 0).text).toBe('je near ptr $+4h')
    expect(fmt(0x9a, 1, 0, 2, 0)).toMatchObject({ text: 'db 9Ah,1h,0h,2h,0h', exact: true })
    expect(formatInsn(d(0x9a, 1, 0, 2, 0), { farLabel: () => 'Foo' }).text).toBe('call far ptr Foo')
  })

  it('prefixes MASM cannot express are peeled into prefixBytes', () => {
    let r = fmt(0x26, 0x40) // es: inc ax
    expect(r).toMatchObject({ text: 'inc ax', prefixBytes: [0x26] })
    expect(r.comment).toBe('es: inc ax')
    r = fmt(0x2e, 0xf3, 0xa5) // cs: before rep - JWasm would order rep first
    expect(r).toMatchObject({ text: 'rep movsw', prefixBytes: [0x2e] })
    expect(r.comment).toBe('rep movs word ptr es:[di], word ptr cs:[si]')
    r = fmt(0xf3, 0x2e, 0xa5)
    expect(r).toMatchObject({ text: 'rep movs word ptr es:[di], word ptr cs:[si]', prefixBytes: [] })
    r = fmt(0x3e, 0x8b, 0x07) // redundant ds:
    expect(r).toMatchObject({ text: 'mov ax, word ptr [bx]', prefixBytes: [0x3e] })
    r = fmt(0x66, 0xc3)
    expect(r).toMatchObject({ text: 'ret', prefixBytes: [0x66] })
  })

  it('exact=false for encodings JWasm would choose differently', () => {
    expect(fmt(0x89, 0xd8).exact).toBe(false) // mov ax,bx via 89 (JWasm: 8B)
    expect(fmt(0x8b, 0xc3).exact).toBe(true)
    expect(fmt(0x81, 0xc3, 0x05, 0x00).exact).toBe(false) // fits imm8
    expect(fmt(0x83, 0xc3, 0x05).exact).toBe(true)
    expect(fmt(0x8b, 0x87, 0x10, 0x00).exact).toBe(false) // disp16 fits disp8
    expect(fmt(0x8b, 0x06, 0x34, 0x12).exact).toBe(false) // A1 short form
    expect(fmt(0x87, 0xd8).exact).toBe(false) // xchg with ax: 90+r form
    expect(fmt(0x87, 0xd9)).toMatchObject({ text: 'xchg bx, cx', exact: true })
    expect(fmt(0x84, 0xc4)).toMatchObject({ text: 'test al, ah', exact: true }) // JWasm: first reg -> ModRM.reg
    expect(fmt(0xdc, 0xf0).exact).toBe(false) // `fdivr st(0),st` assembles as D8 F8
    expect(fmt(0x66, 0xff, 0x27)).toMatchObject({ text: 'jmp word ptr [bx]', prefixBytes: [0x66] }) // dword ptr = far
    expect(fmt(0xd4, 0x10)).toMatchObject({ text: 'db 0D4h,10h', exact: true, comment: 'aam 10h' })
  })
})

// ---------------------------------------------------------------------------
// Parity against LLVM's disassembler.
//
// Justified divergences (counted, not failures):
//  - LLVM `<unknown>`: no opinion to compare against.
//  - LLVM prints LOCK as its own 1-byte instruction (even for valid `lock add [bx],ax`);
//    we decode the prefixed instruction (or `invalid` when LOCK is illegal, matching length 1).
//  - LLVM decodes post-386 opcodes (MMX/SSE/3DNow!, P6 CMOV/FCOMI/FCMOV, SSE3 FISTTP,
//    SYSRET, RDPMC, VEX/EVEX via C4/C5/62 with mod=3, ...). We return `invalid` (length 1)
//    for anything a 386 can't execute; detected as "ours invalid and LLVM's mnemonic is
//    one our decoder never produces", plus the 0F 18-1F hint-NOP space (LLVM `nop`).
//  - LLVM prints XACQUIRE/XRELEASE (F2/F3 before a lockable insn) as their own
//    instruction, like LOCK (together with any prefixes before them, e.g. `data16 lock`);
//    we fold them in as a REP prefix (ignored by a 386).
//  - LLVM accepts LOCK on a register-destination/non-lockable instruction when another
//    prefix precedes it (`66 f0 02 00` = `lock add al,[bx+si]`); a 386 raises #UD.
//  - MOV to/from CR1/CR5/CR6/CR7: LLVM decodes them, a 386 raises #UD; we return invalid.
//  - LLVM bug: 98/99 without 0x66 are printed `cwde`/`cdq` in 16-bit mode (they are
//    cbw/cwd); compared as equal.
// ---------------------------------------------------------------------------

const BLOBS = () => {
  const out = {}
  for (const m of ['AUTORUN', 'TEXT', 'BOBS256', 'LOAD', 'GAL', 'VGA', 'PROCESS', 'L2']) out[`${m}.RKO`] = parseRko(readAsset(`${m}.RKO`)).code
  out['L2.EXE'] = parseMz(readAsset('L2.EXE')).image
  return out
}

/** Every mnemonic our decoder can produce (gathered from an exhaustive 3-byte-prefix sweep). */
let ourMnemonicsCache = null
function ourMnemonics() {
  if (ourMnemonicsCache) return ourMnemonicsCache
  const s = new Set()
  const buf = new Uint8Array(16)
  for (let a = 0; a < 256; a++) for (let b = 0; b < 256; b++) {
    buf[0] = a; buf[1] = b
    for (const c of [0x00, 0xc0, 0xc8, 0xd0, 0xd8, 0xe0, 0xe8, 0xf0, 0xf8, 0xc1, 0xd9, 0xe9]) {
      buf[2] = c
      const i = decode(buf, 0)
      if (i && i.flow !== 'invalid') s.add(i.mnemonic)
    }
  }
  return (ourMnemonicsCache = s)
}

/** 0F 18-1F: P6 hint-NOP space (LLVM: multi-byte `nop`); a 386 raises #UD. */
const isHintNop = (code, o) => {
  while ([0x26, 0x2e, 0x36, 0x3e, 0x64, 0x65, 0x66, 0x67, 0xf0, 0xf2, 0xf3].includes(code[o])) o++
  return code[o] === 0x0f && code[o + 1] >= 0x18 && code[o + 1] <= 0x1f
}

const sameMnemonic = (ours, llvm) =>
  ours.mnemonic === llvm ||
  (!ours.prefixes.opsize && ((ours.mnemonic === 'cbw' && llvm === 'cwde') || (ours.mnemonic === 'cwd' && llvm === 'cdq')))

/** Compare our decoder against LLVM at every instruction start LLVM reports. */
function compare(code, ref, at = (r) => r.offset) {
  const known = ourMnemonics()
  const st = { n: 0, lenOk: 0, mnOk: 0, unknown: 0, lockSplit: 0, post386: 0, lenBad: [], mnBad: [] }
  for (const r of ref) {
    const m = llvmMnemonic(r.text)
    const ours = decode(code, at(r))
    if (m === '<unknown>') { st.unknown++; continue }
    if (llvmIsPrefixOnly(r.text)) { st.lockSplit++; continue }
    if (ours && ours.flow === 'invalid' && /^lock\s/.test(r.text)) { st.lockSplit++; continue }
    if (ours && ours.flow === 'invalid' && (!known.has(m) || isHintNop(code, at(r)) || /\bcr[15-7]\b/.test(r.text))) { st.post386++; continue }
    st.n++
    if (ours && ours.length === r.length) st.lenOk++
    else st.lenBad.push({ off: r.offset, llvm: r.text, llvmLen: r.length, ours: ours?.mnemonic, oursLen: ours?.length })
    if (ours && sameMnemonic(ours, m)) st.mnOk++
    else st.mnBad.push({ off: r.offset, llvm: r.text, ours: ours?.mnemonic })
  }
  return st
}

describe.skipIf(!HAVE_OBJDUMP)('x86 decode: parity with llvm-objdump', () => {
  for (const [name, code] of Object.entries(BLOBS())) {
    it(`${name}: lengths 100%, mnemonics >99%`, () => {
      const st = compare(code, llvmDisasm(code))
      const pct = (x) => ((100 * x) / st.n).toFixed(3)
      console.log(`${name}: ${st.n} insns compared, length ${pct(st.lenOk)}%, mnemonic ${pct(st.mnOk)}%; skipped unknown=${st.unknown} lock-split=${st.lockSplit} post-386=${st.post386}`)
      if (st.mnBad.length) console.log('  mnemonic mismatches:', JSON.stringify(st.mnBad.slice(0, 20)))
      expect(st.lenBad).toEqual([])
      expect(st.mnOk / st.n).toBeGreaterThan(0.99)
    })
  }

  // Every two-byte start [b0,b1] (b1 is the ModRM byte for one-byte opcodes), and the same
  // behind 0F / 66 / 67 / 66 0F / 67 0F (so b1 is the ModRM of every 0F opcode, with and
  // without 32-bit addressing). Each case sits in its own 16-byte slot: the bytes, zero
  // padding, then NOPs so LLVM's linear sweep resynchronises at every slot boundary.
  for (const lead of [[], [0x0f], [0x66], [0x67], [0x66, 0x0f], [0x67, 0x0f]]) {
    const label = lead.map((b) => b.toString(16).padStart(2, '0')).join(' ') || '(none)'
    it(`fuzz: lead ${label} + all 65536 [b0,b1] match LLVM lengths`, () => {
      const SLOT = 16
      const code = new Uint8Array(65536 * SLOT)
      for (let v = 0; v < 65536; v++) {
        const o = v * SLOT
        code.set(lead, o)
        code[o + lead.length] = v >> 8
        code[o + lead.length + 1] = v & 0xff
        code.fill(0x90, o + 11, o + SLOT)
      }
      const ref = llvmDisasm(code).filter((r) => r.offset % SLOT === 0)
      expect(ref.length).toBe(65536) // LLVM stayed in sync with every slot
      for (let v = 0; v < 65536; v++) {
        const i = decode(code, v * SLOT)
        expect(typeof formatInsn(i).text).toBe('string')
      }
      const st = compare(code, ref)
      console.log(`fuzz ${label}: ${st.n} compared, length ${st.lenOk}, mnemonic ${st.mnOk}; skipped unknown=${st.unknown} lock-split=${st.lockSplit} post-386=${st.post386}`)
      const cls = {}
      for (const b of st.lenBad) { const k = `${b.llvm.split(/\s/)[0]} vs ${b.ours}`; (cls[k] ??= []).push(b.off.toString(16)) }
      if (st.lenBad.length) console.log(Object.entries(cls).map(([k, v]) => `${k} x${v.length} ${v.slice(0, 3)}`).join('\n'))
      expect(st.lenBad.slice(0, 20)).toEqual([])
      expect(st.mnOk / st.n).toBeGreaterThan(0.99)
    }, 120000)
  }
})

// ---------------------------------------------------------------------------
// Round trip through JWasm: linear-sweep each blob, emit `db prefixBytes` + text for
// every exact instruction and `db` for the rest; the assembled output must equal the
// original bytes. Skipped when the locally built JWasm (tools/third_party) is absent.
// ---------------------------------------------------------------------------
const JWASM = new URL('../third_party/jwasm/build/GccUnixR/jwasm', import.meta.url).pathname

describe.skipIf(!existsSync(JWASM))('x86 format: JWasm round trip', () => {
  for (const [name, code] of Object.entries(BLOBS())) {
    it(`${name}: exact text re-assembles byte-identically`, () => {
      const lines = ['.486p', '.387', "_TEXT segment use16 public 'CODE'", 'assume cs:_TEXT']
      let exact = 0, total = 0
      for (let o = 0; o < code.length;) {
        const i = decode(code, o)
        if (!i) { lines.push('db ' + Array.from(code.subarray(o), hex).join(',')); break }
        const f = formatInsn(i)
        total++
        if (f.exact) {
          exact++
          if (f.prefixBytes.length) lines.push('db ' + f.prefixBytes.map(hex).join(','))
          lines.push(f.text)
        } else lines.push('db ' + Array.from(i.bytes, hex).join(','))
        o += i.length
      }
      lines.push('_TEXT ends', 'end')
      const dir = mkdtempSync(join(tmpdir(), 'x86rt-'))
      try {
        writeFileSync(join(dir, 'a.asm'), lines.join('\n') + '\n')
        execFileSync(JWASM, ['-q', '-bin', `-Fo=${join(dir, 'a.bin')}`, join(dir, 'a.asm')], { encoding: 'latin1' })
        const out = new Uint8Array(readFileSync(join(dir, 'a.bin')))
        console.log(`${name}: ${exact}/${total} instructions emitted as exact text`)
        expect(out.length).toBe(code.length)
        expect(Buffer.compare(Buffer.from(out), Buffer.from(code))).toBe(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
})
