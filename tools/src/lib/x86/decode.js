/**
 * 16-bit real-mode x86 instruction decoder (8086/186/286/386 real-mode set + x87).
 *
 * Covers every instruction a 386 can execute in real mode: the full 8086 set, the
 * 186/286 additions, the 386 additions (0x66/0x67 prefixes with 32-bit ModRM/SIB
 * addressing, FS/GS, the 0F map: Jcc rel16/32, SETcc, MOVZX/MOVSX, BT*, BSF/BSR,
 * SHLD/SHRD, LSS/LFS/LGS, IMUL r,rm, MOV CR/DR/TR, LAR/LSL, system groups 0F00/0F01),
 * the 486 integer additions (BSWAP, XADD, CMPXCHG, INVD, WBINVD, INVLPG), x87 escapes
 * D8-DF (8087/287/387 mnemonics) and the undocumented SALC (D6). Anything else decodes
 * as `flow: 'invalid'` with length 1 (including LOCK on a non-lockable instruction,
 * which a 386 rejects with #UD, and an instruction longer than 15 bytes).
 *
 * Deliberately undecoded (invalid) post-386/486 opcodes: MMX/SSE/AVX, CPUID, RDTSC,
 * CMOVcc, FCMOVcc/FCOMI, UD0/UD2, SYSCALL, 0F 0D, etc.
 *
 * `pos`/`dispPos` fields are byte offsets *within the instruction* (0 = first byte,
 * prefixes included) of the encoded immediate/displacement/far-pointer field. Add
 * `insn.offset` to get the blob offset, e.g. to match `.RKO` relocation records.
 *
 * Usage: `decode(bytes, offset, { segBase })` -> Insn | null (null = would run past
 * the end of `bytes`). `segBase` (default 0) is the blob offset where the code segment
 * starts; near branch targets are computed in segment-offset space (IP wraps at 16 bits,
 * or 32 with a 0x66 prefix) and returned as blob offsets (`segBase + IP`).
 *
 * Extra Insn fields beyond the documented API:
 *   opcode     primary opcode byte (0x0F for two-byte opcodes; see opcode2)
 *   opcode2    second opcode byte for 0F xx, else null
 *   modrm      {mod, reg, rm} or null
 *   string     base name of a string instruction ('movs','cmps','stos','lods','scas','ins','outs') or null
 *   usesOpsize true when 0x66 changes the operand size in a way MASM text can express
 *   usesAdsize true when 0x67 changes an explicit memory operand / jcxz->jecxz
 *   farIndirect true for FF /3 and FF /5 (call/jmp through a far pointer in memory)
 *   segBase    as passed in
 */

const R8 = ['al', 'cl', 'dl', 'bl', 'ah', 'ch', 'dh', 'bh']
const R16 = ['ax', 'cx', 'dx', 'bx', 'sp', 'bp', 'si', 'di']
const R32 = ['eax', 'ecx', 'edx', 'ebx', 'esp', 'ebp', 'esi', 'edi']
const SREG = ['es', 'cs', 'ss', 'ds', 'fs', 'gs']
const CC = ['o', 'no', 'b', 'ae', 'e', 'ne', 'be', 'a', 's', 'ns', 'p', 'np', 'l', 'ge', 'le', 'g']
const ALU = ['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'cmp']
const SHIFT = ['rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', 'sal', 'sar']
const LOCKABLE = new Set(['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'inc', 'dec', 'neg', 'not', 'xchg', 'bts', 'btr', 'btc', 'xadd', 'cmpxchg'])
const STRING_OPS = { 0x6c: 'ins', 0x6d: 'ins', 0x6e: 'outs', 0x6f: 'outs', 0xa4: 'movs', 0xa5: 'movs', 0xa6: 'cmps', 0xa7: 'cmps', 0xaa: 'stos', 0xab: 'stos', 0xac: 'lods', 0xad: 'lods', 0xae: 'scas', 0xaf: 'scas' }

/**
 * Opcode tables. Entry = "mnemonic op1,op2,..." ('a|b' = 16-bit|32-bit operand-size
 * name), '#' = ModRM.reg group (see GRP), null = invalid. Operand spec codes:
 *   E? r/m (b/w/v/d), G? ModRM.reg register, M memory-only (size 0), Mp far pointer
 *   (4/6), Ma BOUND pair, Mf 6-byte descriptor, Ewv r/m (mem word, reg v), Sw sreg,
 *   Cd/Dd/Td control/debug/test reg, Rd r/m forced to 32-bit register (mod ignored),
 *   Ib/Iw/Iz immediates, sIb imm8 sign-extended to v, 1 constant 1, Jb/Jz relative,
 *   Ap far pointer, Ob/Ov moffs, Zb/Zv/Zd register in opcode low bits, rAX ax/eax,
 *   AL/CL/DX/AX fixed, ES..GS segment registers.
 */
const T1 = new Array(256).fill(null)
ALU.forEach((m, i) => {
  const b = i * 8
  T1[b] = `${m} Eb,Gb`; T1[b + 1] = `${m} Ev,Gv`; T1[b + 2] = `${m} Gb,Eb`
  T1[b + 3] = `${m} Gv,Ev`; T1[b + 4] = `${m} AL,Ib`; T1[b + 5] = `${m} rAX,Iz`
})
Object.assign(T1, {
  0x06: 'push ES', 0x07: 'pop ES', 0x0e: 'push CS', 0x16: 'push SS', 0x17: 'pop SS',
  0x1e: 'push DS', 0x1f: 'pop DS', 0x27: 'daa', 0x2f: 'das', 0x37: 'aaa', 0x3f: 'aas',
  0x60: 'pusha|pushad', 0x61: 'popa|popad', 0x62: 'bound Gv,Ma', 0x63: 'arpl Ew,Gw',
  0x68: 'push Iz', 0x69: 'imul Gv,Ev,Iz', 0x6a: 'push sIb', 0x6b: 'imul Gv,Ev,sIb',
  0x6c: 'insb', 0x6d: 'insw|insd', 0x6e: 'outsb', 0x6f: 'outsw|outsd',
  0x80: '#', 0x81: '#', 0x82: '#', 0x83: '#',
  0x84: 'test Eb,Gb', 0x85: 'test Ev,Gv', 0x86: 'xchg Eb,Gb', 0x87: 'xchg Ev,Gv',
  0x88: 'mov Eb,Gb', 0x89: 'mov Ev,Gv', 0x8a: 'mov Gb,Eb', 0x8b: 'mov Gv,Ev',
  0x8c: 'mov Ewv,Sw', 0x8d: 'lea Gv,M', 0x8e: 'mov Sw,Ew', 0x8f: '#',
  0x90: 'nop', 0x98: 'cbw|cwde', 0x99: 'cwd|cdq', 0x9a: 'call Ap', 0x9b: 'wait',
  0x9c: 'pushf|pushfd', 0x9d: 'popf|popfd', 0x9e: 'sahf', 0x9f: 'lahf',
  0xa0: 'mov AL,Ob', 0xa1: 'mov rAX,Ov', 0xa2: 'mov Ob,AL', 0xa3: 'mov Ov,rAX',
  0xa4: 'movsb', 0xa5: 'movsw|movsd', 0xa6: 'cmpsb', 0xa7: 'cmpsw|cmpsd',
  0xa8: 'test AL,Ib', 0xa9: 'test rAX,Iz', 0xaa: 'stosb', 0xab: 'stosw|stosd',
  0xac: 'lodsb', 0xad: 'lodsw|lodsd', 0xae: 'scasb', 0xaf: 'scasw|scasd',
  0xc0: '#', 0xc1: '#', 0xc2: 'ret Iw', 0xc3: 'ret', 0xc4: 'les Gv,Mp', 0xc5: 'lds Gv,Mp',
  0xc6: '#', 0xc7: '#', 0xc8: 'enter Iw,Ib', 0xc9: 'leave', 0xca: 'retf Iw', 0xcb: 'retf',
  0xcc: 'int3', 0xcd: 'int Ib', 0xce: 'into', 0xcf: 'iret|iretd',
  0xd0: '#', 0xd1: '#', 0xd2: '#', 0xd3: '#', 0xd4: 'aam Ib', 0xd5: 'aad Ib', 0xd6: 'salc', 0xd7: 'xlatb',
  0xe0: 'loopne Jb', 0xe1: 'loope Jb', 0xe2: 'loop Jb', 0xe3: 'jcxz Jb',
  0xe4: 'in AL,Ib', 0xe5: 'in rAX,Ib', 0xe6: 'out Ib,AL', 0xe7: 'out Ib,rAX',
  0xe8: 'call Jz', 0xe9: 'jmp Jz', 0xea: 'jmp Ap', 0xeb: 'jmp Jb',
  0xec: 'in AL,DX', 0xed: 'in rAX,DX', 0xee: 'out DX,AL', 0xef: 'out DX,rAX',
  0xf4: 'hlt', 0xf5: 'cmc', 0xf6: '#', 0xf7: '#', 0xf8: 'clc', 0xf9: 'stc',
  0xfa: 'cli', 0xfb: 'sti', 0xfc: 'cld', 0xfd: 'std', 0xfe: '#', 0xff: '#',
})
for (let r = 0; r < 8; r++) {
  T1[0x40 + r] = 'inc Zv'; T1[0x48 + r] = 'dec Zv'; T1[0x50 + r] = 'push Zv'; T1[0x58 + r] = 'pop Zv'
  T1[0xb0 + r] = 'mov Zb,Ib'; T1[0xb8 + r] = 'mov Zv,Iz'
  if (r) T1[0x90 + r] = 'xchg Zv,rAX'
}
for (let c = 0; c < 16; c++) T1[0x70 + c] = `j${CC[c]} Jb`

const T2 = new Array(256).fill(null)
Object.assign(T2, {
  0x00: '#', 0x01: '#', 0x02: 'lar Gv,Ew', 0x03: 'lsl Gv,Ew', 0x06: 'clts', 0x08: 'invd', 0x09: 'wbinvd',
  0x20: 'mov Rd,Cd', 0x21: 'mov Rd,Dd', 0x22: 'mov Cd,Rd', 0x23: 'mov Dd,Rd', 0x24: 'mov Rd,Td', 0x26: 'mov Td,Rd',
  0xa0: 'push FS', 0xa1: 'pop FS', 0xa3: 'bt Ev,Gv', 0xa4: 'shld Ev,Gv,Ib', 0xa5: 'shld Ev,Gv,CL',
  0xa8: 'push GS', 0xa9: 'pop GS', 0xab: 'bts Ev,Gv', 0xac: 'shrd Ev,Gv,Ib', 0xad: 'shrd Ev,Gv,CL',
  0xaf: 'imul Gv,Ev', 0xb0: 'cmpxchg Eb,Gb', 0xb1: 'cmpxchg Ev,Gv', 0xb2: 'lss Gv,Mp', 0xb3: 'btr Ev,Gv',
  0xb4: 'lfs Gv,Mp', 0xb5: 'lgs Gv,Mp', 0xb6: 'movzx Gv,Eb', 0xb7: 'movzx Gv,Ew', 0xba: '#',
  0xbb: 'btc Ev,Gv', 0xbc: 'bsf Gv,Ev', 0xbd: 'bsr Gv,Ev', 0xbe: 'movsx Gv,Eb', 0xbf: 'movsx Gv,Ew',
  0xc0: 'xadd Eb,Gb', 0xc1: 'xadd Ev,Gv',
})
for (let c = 0; c < 16; c++) { T2[0x80 + c] = `j${CC[c]} Jz`; T2[0x90 + c] = `set${CC[c]} Eb` }
for (let r = 0; r < 8; r++) T2[0xc8 + r] = 'bswap Zd'

/** ModRM.reg groups, keyed by opcode (0x0Fxx for two-byte). Empty string = invalid slot. */
const GRP = {
  0x80: ALU.map((m) => `${m} Eb,Ib`), 0x81: ALU.map((m) => `${m} Ev,Iz`),
  0x82: ALU.map((m) => `${m} Eb,Ib`), 0x83: ALU.map((m) => `${m} Ev,sIb`),
  0x8f: ['pop Ev', '', '', '', '', '', '', ''],
  0xc0: SHIFT.map((m) => `${m} Eb,Ib`), 0xc1: SHIFT.map((m) => `${m} Ev,Ib`),
  0xd0: SHIFT.map((m) => `${m} Eb,1`), 0xd1: SHIFT.map((m) => `${m} Ev,1`),
  0xd2: SHIFT.map((m) => `${m} Eb,CL`), 0xd3: SHIFT.map((m) => `${m} Ev,CL`),
  0xc6: ['mov Eb,Ib', '', '', '', '', '', '', ''], 0xc7: ['mov Ev,Iz', '', '', '', '', '', '', ''],
  0xf6: ['test Eb,Ib', 'test Eb,Ib', 'not Eb', 'neg Eb', 'mul Eb', 'imul Eb', 'div Eb', 'idiv Eb'],
  0xf7: ['test Ev,Iz', 'test Ev,Iz', 'not Ev', 'neg Ev', 'mul Ev', 'imul Ev', 'div Ev', 'idiv Ev'],
  0xfe: ['inc Eb', 'dec Eb', '', '', '', '', '', ''],
  0xff: ['inc Ev', 'dec Ev', 'call Ev', 'call Mp', 'jmp Ev', 'jmp Mp', 'push Ev', ''],
  0x0f00: ['sldt Ew', 'str Ew', 'lldt Ew', 'ltr Ew', 'verr Ew', 'verw Ew', '', ''],
  0x0f01: ['sgdt Mf', 'sidt Mf', 'lgdt Mf', 'lidt Mf', 'smsw Ew', '', 'lmsw Ew', 'invlpg M'],
  0x0fba: ['', '', '', '', 'bt Ev,Ib', 'bts Ev,Ib', 'btr Ev,Ib', 'btc Ev,Ib'],
}

// x87, memory forms: [mnemonic, size] per ModRM.reg; register forms handled in decodeX87.
const FARITH = ['fadd', 'fmul', 'fcom', 'fcomp', 'fsub', 'fsubr', 'fdiv', 'fdivr']
const FIARITH = ['fiadd', 'fimul', 'ficom', 'ficomp', 'fisub', 'fisubr', 'fidiv', 'fidivr']
const X87M = [
  FARITH.map((m) => [m, 4]),
  [['fld', 4], null, ['fst', 4], ['fstp', 4], ['fldenv', 0], ['fldcw', 2], ['fnstenv', 0], ['fnstcw', 2]],
  FIARITH.map((m) => [m, 4]),
  [['fild', 4], null, ['fist', 4], ['fistp', 4], null, ['fld', 10], null, ['fstp', 10]],
  FARITH.map((m) => [m, 8]),
  [['fld', 8], null, ['fst', 8], ['fstp', 8], ['frstor', 0], null, ['fnsave', 0], ['fnstsw', 2]],
  FIARITH.map((m) => [m, 2]),
  [['fild', 2], null, ['fist', 2], ['fistp', 2], ['fbld', 10], ['fild', 8], ['fbstp', 10], ['fistp', 8]],
]
const D9REG = {
  4: ['fchs', 'fabs', '', '', 'ftst', 'fxam', '', ''],
  5: ['fld1', 'fldl2t', 'fldl2e', 'fldpi', 'fldlg2', 'fldln2', 'fldz', ''],
  6: ['f2xm1', 'fyl2x', 'fptan', 'fpatan', 'fxtract', 'fprem1', 'fdecstp', 'fincstp'],
  7: ['fprem', 'fyl2xp1', 'fsqrt', 'fsincos', 'frndint', 'fscale', 'fsin', 'fcos'],
}

const TRUNC = Symbol('truncated')
const INVALID = Symbol('invalid')

/**
 * Decode one instruction.
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @param {{segBase?: number}} [opts]
 * @returns {object|null}
 */
export function decode(bytes, offset, opts = {}) {
  const segBase = opts.segBase ?? 0
  if (offset >= bytes.length) return null
  try {
    return decodeAt(bytes, offset, segBase)
  } catch (e) {
    if (e === TRUNC) return null
    if (e === INVALID) return invalidInsn(bytes, offset, segBase)
    throw e
  }
}

function emptyPrefixes() {
  return { seg: null, rep: null, lock: false, opsize: false, adsize: false, order: [] }
}

function invalidInsn(bytes, offset, segBase) {
  return {
    offset, length: 1, bytes: bytes.subarray(offset, offset + 1), mnemonic: '(bad)',
    prefixes: emptyPrefixes(), operands: [], flow: 'invalid', target: undefined,
    opcode: bytes[offset], opcode2: null, modrm: null, string: null,
    usesOpsize: false, usesAdsize: false, farIndirect: false, segBase,
  }
}

function decodeAt(bytes, start, segBase) {
  let p = start
  const u8 = () => { if (p >= bytes.length) throw TRUNC; return bytes[p++] }
  const u16 = () => u8() | (u8() << 8)
  const u32 = () => (u16() | (u16() << 16)) >>> 0

  // ---- prefixes
  const pfx = emptyPrefixes()
  let repByte = 0
  for (;;) {
    if (p >= bytes.length) throw TRUNC
    const b = bytes[p]
    if (b === 0x26 || b === 0x2e || b === 0x36 || b === 0x3e) pfx.seg = SREG[(b >> 3) & 3]
    else if (b === 0x64 || b === 0x65) pfx.seg = SREG[b - 0x60]
    else if (b === 0x66) pfx.opsize = true
    else if (b === 0x67) pfx.adsize = true
    else if (b === 0xf0) pfx.lock = true
    else if (b === 0xf2 || b === 0xf3) repByte = b
    else break
    pfx.order.push(b)
    p++
    if (pfx.order.length >= 15) throw INVALID
  }
  const opsize = pfx.opsize
  const adsize = pfx.adsize
  const vsz = opsize ? 4 : 2
  const RV = opsize ? R32 : R16
  let usesOpsize = false
  let usesAdsize = false

  // ---- opcode
  let op = u8()
  let op2 = null
  let spec
  if (op === 0x0f) {
    op2 = u8()
    spec = T2[op2]
  } else if (op >= 0xd8 && op <= 0xdf) {
    spec = 'x87'
  } else {
    spec = T1[op]
  }
  if (!spec) throw INVALID

  // ---- ModRM (lazy, parsed fully incl. SIB/disp on first use)
  let mrm = null
  const modrm = (regOnly = false) => {
    if (mrm) return mrm
    const b = u8()
    mrm = { mod: b >> 6, reg: (b >> 3) & 7, rm: b & 7, mem: null }
    if (mrm.mod === 3 || regOnly) return mrm
    const mem = { kind: 'mem', size: 0, seg: pfx.seg, defaultSeg: 'ds', base: null, index: null, scale: 1, disp: 0, dispPos: null, dispSize: 0, addrSize: adsize ? 32 : 16, sib: false }
    const readDisp = (n) => {
      mem.dispPos = p - start; mem.dispSize = n
      mem.disp = n === 1 ? (u8() << 24) >> 24 : n === 2 ? u16() : u32()
    }
    const { mod, rm } = mrm
    if (!adsize) {
      if (mod === 0 && rm === 6) readDisp(2)
      else {
        mem.base = ['bx', 'bx', 'bp', 'bp', 'si', 'di', 'bp', 'bx'][rm]
        mem.index = ['si', 'di', 'si', 'di', null, null, null, null][rm]
        if (mod === 1) readDisp(1)
        else if (mod === 2) readDisp(2)
      }
    } else {
      if (rm === 4) {
        const s = u8()
        mem.sib = true
        mem.scale = 1 << (s >> 6)
        const idx = (s >> 3) & 7
        mem.index = idx === 4 ? null : R32[idx]
        if ((s & 7) === 5 && mod === 0) readDisp(4)
        else mem.base = R32[s & 7]
      } else if (mod === 0 && rm === 5) readDisp(4)
      else mem.base = R32[rm]
      if (mod === 1) readDisp(1)
      else if (mod === 2) readDisp(4)
    }
    if (mem.base === 'bp' || mem.base === 'ebp' || mem.base === 'esp') mem.defaultSeg = 'ss'
    usesAdsize = true
    mrm.mem = mem
    return mrm
  }
  const reg = (name, size) => ({ kind: 'reg', name, size })
  const memOf = (m, size) => ({ ...m.mem, size })
  const rel = []
  const imm = (size, fieldSize, signExtended) => {
    const pos = p - start
    let value = fieldSize === 1 ? u8() : fieldSize === 2 ? u16() : u32()
    if (signExtended) {
      value = (value << 24) >> 24
      value = size === 4 ? value >>> 0 : value & (size === 2 ? 0xffff : 0xff)
    }
    return { kind: 'imm', value, size, pos, fieldSize, signExtended }
  }

  const operand = (s) => {
    switch (s) {
      case 'Eb': case 'Ew': case 'Ev': case 'Ed': {
        const size = s === 'Eb' ? 1 : s === 'Ew' ? 2 : s === 'Ed' ? 4 : vsz
        if (s === 'Ev') usesOpsize = true
        const m = modrm()
        return m.mem ? memOf(m, size) : reg((size === 1 ? R8 : size === 2 ? R16 : R32)[m.rm], size)
      }
      case 'Ewv': {
        const m = modrm()
        if (m.mem) return memOf(m, 2)
        usesOpsize = true
        return reg(RV[m.rm], vsz)
      }
      case 'Gb': return reg(R8[modrm().reg], 1)
      case 'Gw': return reg(R16[modrm().reg], 2)
      case 'Gv': usesOpsize = true; return reg(RV[modrm().reg], vsz)
      case 'M': case 'Mp': case 'Ma': case 'Mf': {
        const m = modrm()
        if (!m.mem) throw INVALID
        if (s === 'Mp' || s === 'Ma') usesOpsize = true
        return memOf(m, s === 'M' ? 0 : s === 'Mp' ? vsz + 2 : s === 'Ma' ? 2 * vsz : 6)
      }
      case 'Sw': {
        const r = modrm().reg
        if (r > 5) throw INVALID
        return reg(SREG[r], 2)
      }
      case 'Cd': case 'Dd': case 'Td': {
        const r = modrm(true).reg
        if (s === 'Cd' && (r === 1 || r > 4)) throw INVALID
        if (s === 'Td' && r < 3) throw INVALID
        return reg(s[0].toLowerCase() + 'r' + r, 4)
      }
      case 'Rd': return reg(R32[modrm(true).rm], 4)
      case 'Ib': return imm(1, 1, false)
      case 'Iw': return imm(2, 2, false)
      case 'Iz': usesOpsize = true; return imm(vsz, vsz, false)
      case 'sIb': usesOpsize = true; return imm(vsz, 1, true)
      case '1': return { kind: 'imm', value: 1, size: 1, pos: null, fieldSize: 0, signExtended: false }
      case 'Jb': case 'Jz': {
        const fieldSize = s === 'Jb' ? 1 : vsz
        if (s === 'Jz') usesOpsize = true
        const pos = p - start
        const raw = fieldSize === 1 ? (u8() << 24) >> 24 : fieldSize === 2 ? (u16() << 16) >> 16 : u32() | 0
        const o = { kind: 'rel', target: 0, pos, fieldSize, disp: raw }
        rel.push(o)
        return o
      }
      case 'Ap': {
        usesOpsize = true
        const pos = p - start
        const off = vsz === 2 ? u16() : u32()
        const seg = u16()
        return { kind: 'far', seg, off, pos, offSize: vsz, segPos: pos + vsz }
      }
      case 'Ob': case 'Ov': {
        usesAdsize = true
        const size = s === 'Ob' ? 1 : vsz
        if (s === 'Ov') usesOpsize = true
        const dispPos = p - start
        const dispSize = adsize ? 4 : 2
        const disp = adsize ? u32() : u16()
        return { kind: 'mem', size, seg: pfx.seg, defaultSeg: 'ds', base: null, index: null, scale: 1, disp, dispPos, dispSize, addrSize: adsize ? 32 : 16, sib: false, moffs: true }
      }
      case 'Zb': return reg(R8[(op2 ?? op) & 7], 1)
      case 'Zv': usesOpsize = true; return reg(RV[(op2 ?? op) & 7], vsz)
      case 'Zd': return reg(R32[(op2 ?? op) & 7], 4)
      case 'rAX': usesOpsize = true; return reg(RV[0], vsz)
      case 'AL': return reg('al', 1)
      case 'CL': return reg('cl', 1)
      case 'DX': return reg('dx', 2)
      case 'AX': return reg('ax', 2)
      case 'ES': case 'CS': case 'SS': case 'DS': case 'FS': case 'GS': return reg(s.toLowerCase(), 2)
      default: throw new Error(`bad operand spec ${s}`)
    }
  }

  let mnemonic
  let operands = []
  if (spec === 'x87') {
    const m = modrm()
    const t = op - 0xd8
    if (m.mem) {
      const e = X87M[t][m.reg]
      if (!e) throw INVALID
      mnemonic = e[0]
      operands = [memOf(m, e[1])]
    } else {
      const st = reg('st', 10)
      const sti = reg(`st(${m.rm})`, 10)
      const r = m.reg
      let ops = null
      mnemonic = ''
      if (t === 0) { mnemonic = FARITH[r]; ops = r === 2 || r === 3 ? [sti] : [st, sti] }
      else if (t === 1) {
        if (r === 0) { mnemonic = 'fld'; ops = [sti] }
        else if (r === 1) { mnemonic = 'fxch'; ops = [sti] }
        else if (r === 2) mnemonic = m.rm === 0 ? 'fnop' : ''
        else if (D9REG[r]) mnemonic = D9REG[r][m.rm]
      } else if (t === 2) mnemonic = r === 5 && m.rm === 1 ? 'fucompp' : ''
      else if (t === 3) mnemonic = r === 4 ? ['fneni', 'fndisi', 'fnclex', 'fninit', 'fsetpm', '', '', ''][m.rm] : ''
      else if (t === 4) {
        mnemonic = ['fadd', 'fmul', '', '', 'fsubr', 'fsub', 'fdivr', 'fdiv'][r]; ops = [sti, st]
      } else if (t === 5) {
        mnemonic = ['ffree', '', 'fst', 'fstp', 'fucom', 'fucomp', '', ''][r]; ops = [sti]
      } else if (t === 6) {
        if (r === 3) mnemonic = m.rm === 1 ? 'fcompp' : ''
        else { mnemonic = ['faddp', 'fmulp', '', '', 'fsubrp', 'fsubp', 'fdivrp', 'fdivp'][r]; ops = [sti, st] }
      } else if (t === 7) {
        if (r === 0) { mnemonic = 'ffreep'; ops = [sti] }
        else if (r === 4 && m.rm === 0) { mnemonic = 'fnstsw'; ops = [reg('ax', 2)] }
      }
      if (!mnemonic) throw INVALID
      operands = ops || []
    }
  } else {
    if (spec === '#') {
      // peek ModRM.reg to pick the group slot; modrm() then parses it for real
      if (p >= bytes.length) throw TRUNC
      const key = op === 0x0f ? 0x0f00 | op2 : op
      spec = GRP[key][(bytes[p] >> 3) & 7]
      if (!spec) throw INVALID
    }
    const sp = spec.indexOf(' ')
    mnemonic = sp < 0 ? spec : spec.slice(0, sp)
    const specs = sp < 0 ? [] : spec.slice(sp + 1).split(',')
    if (mnemonic.includes('|')) {
      mnemonic = mnemonic.split('|')[opsize ? 1 : 0]
      usesOpsize = true
    }
    operands = specs.map(operand)
    if (op === 0xe3 && adsize) { mnemonic = 'jecxz'; usesAdsize = true }
    // reg-reg xchg: MASM/JWasm encode `xchg a,b` with a in ModRM.reg, so list reg first
    if ((op === 0x86 || op === 0x87) && operands[0].kind === 'reg') operands.reverse()
  }

  const length = p - start
  if (length > 15) throw INVALID
  if (pfx.lock && !(LOCKABLE.has(mnemonic) && operands[0]?.kind === 'mem')) throw INVALID

  const string = op2 === null ? STRING_OPS[op] ?? null : null
  if (repByte) pfx.rep = repByte === 0xf2 ? 'repne' : string === 'cmps' || string === 'scas' ? 'repe' : 'rep'

  let target
  for (const r of rel) {
    const mask = opsize ? 0xffffffff : 0xffff
    const ip = start - segBase + length
    r.target = segBase + (((ip + r.disp) & mask) >>> 0)
    target = r.target
  }

  let flow = 'seq'
  const k0 = operands[0]?.kind
  if (mnemonic === 'jmp') flow = k0 === 'rel' ? 'jmp' : k0 === 'far' ? 'jmp-far' : 'jmp-indirect'
  else if (mnemonic === 'call') flow = k0 === 'rel' ? 'call' : k0 === 'far' ? 'call-far' : 'call-indirect'
  else if (k0 === 'rel') flow = 'jcc'
  else if (mnemonic === 'ret') flow = 'ret'
  else if (mnemonic === 'retf') flow = 'retf'
  else if (mnemonic === 'iret' || mnemonic === 'iretd') flow = 'iret'
  else if (mnemonic === 'int' || mnemonic === 'int3' || mnemonic === 'into') flow = 'int'
  else if (mnemonic === 'hlt') flow = 'halt'

  return {
    offset: start, length, bytes: bytes.subarray(start, p), mnemonic, prefixes: pfx, operands, flow, target,
    opcode: op, opcode2: op2, modrm: mrm ? { mod: mrm.mod, reg: mrm.reg, rm: mrm.rm } : null, string,
    usesOpsize, usesAdsize, farIndirect: op === 0xff && (mrm?.reg === 3 || mrm?.reg === 5), segBase,
  }
}
