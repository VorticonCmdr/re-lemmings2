/**
 * Real-mode x86 interpreter - the "emulated-original oracle" of Phase E check 1
 * (docs/lemmings_2_toolchain_and_decompilation_plan.md). DOM-free; runs the game's own
 * machine code under Vitest so a JS transcription of a routine can be compared against
 * the original bytes.
 *
 * Model: a 386 in real mode. 1 MB + 64 KB of flat memory (no A20 wrap: segment 0xFFFF
 * reaches 0x10FFEF), segment:offset addressing with 16-bit offset wrap (a word at
 * offset 0xFFFF takes its high byte from offset 0), 16-bit stack (SS B-bit clear).
 * Instructions are decoded with `./decode.js` (no second decoder); each decoded
 * instruction is cached per CS:IP and bound to a handler by mnemonic.
 *
 * Implemented: the full 8086/186 integer set, the 286 real-mode additions, and the 386
 * integer additions usable in real mode (0x66/0x67 prefixes, 32-bit registers and
 * ModRM/SIB addressing, FS/GS, MOVZX/MOVSX, SETcc, Jcc rel16/32, BT/BTS/BTR/BTC,
 * BSF/BSR, SHLD/SHRD, IMUL r,rm[,imm], LSS/LFS/LGS, PUSHAD/POPAD, CWDE/CDQ, JECXZ),
 * plus BSWAP/XADD/CMPXCHG and SALC. Protected-mode/system instructions (LGDT, MOV CRx,
 * LAR, ...) and every x87 escape throw a clear error when executed; `isImplemented`
 * reports which decoded instructions have a handler. (The shipped game code - all 8
 * .RKO modules and L2.EXE - uses only 8086/186 instructions; see tools/test/emu.test.js.)
 *
 * Flags follow the 386: CF/PF/AF/ZF/SF/OF exact for all arithmetic and logic. Where Intel
 * documents a flag as undefined the choices are:
 *   - AND/OR/XOR/TEST: AF = 0.
 *   - shifts (count != 0): AF unchanged; OF computed for every count as for count 1
 *     (SHL: MSB(result) ^ CF, SHR: bit n-1 ^ bit n-2 of the result, i.e. MSB of the
 *     original for count 1; SAR: 0). Rotates: OF likewise for every count.
 *   - MUL/IMUL: SF/ZF/PF from the low half of the result, AF = 0.
 *   - DIV/IDIV: all flags unchanged.  BSF/BSR: only ZF changes.
 * Count masking: shift/rotate counts are masked to 5 bits (186+); RCL/RCR then take the
 * count modulo width+1; a masked count of 0 changes no flags.
 * PUSH SP pushes the value before the decrement (286+). Divide errors raise INT 0 with
 * IP at the faulting instruction (286+).
 *
 * Hooks:
 *   onInt(n, cpu)            INT n (INT3, INTO and divide errors too). Return true when
 *                            handled (execution continues after the INT). Otherwise the
 *                            real IVT entry is used if nonzero, else an error is thrown.
 *   onPortIn(port, size, cpu) -> value   (default: all ones)
 *   onPortOut(port, value, size, cpu)    (default: ignored)
 *   traps                    `addTrap(seg, off, fn, ret)`: when execution reaches seg:off
 *                            (compared as a linear address) `fn(cpu)` runs instead of the
 *                            code there, then the trap returns 'far' (RETF), 'near',
 *                            'iret' or 'none' (fn set CS:IP itself).
 *   step limit               `call(..., { maxSteps })` / `run({ maxSteps })`; each REP
 *                            iteration counts as a step.
 *
 * Calling a routine: `cpu.call(seg, off, { far, regs, maxSteps })` pushes a sentinel return
 * address (far: F000:FFF0; near: CS:FFFE in the routine's own segment) and runs until
 * execution returns there with the stack pointer back where the sentinel left it.
 *
 * Writing code bytes behind the interpreter's back (directly into `cpu.mem`) requires
 * `cpu.flushCache()`; writes made by executed instructions invalidate the cache themselves.
 */
import { decode } from './decode.js'

export const MEM_SIZE = 0x110000

export const CF = 0x0001
export const PF = 0x0004
export const AF = 0x0010
export const ZF = 0x0040
export const SF = 0x0080
export const TF = 0x0100
export const IF = 0x0200
export const DF = 0x0400
export const OF = 0x0800

const SREGS = ['es', 'cs', 'ss', 'ds', 'fs', 'gs']
const R8 = ['al', 'cl', 'dl', 'bl', 'ah', 'ch', 'dh', 'bh']
const R16 = ['ax', 'cx', 'dx', 'bx', 'sp', 'bp', 'si', 'di']
const R32 = ['eax', 'ecx', 'edx', 'ebx', 'esp', 'ebp', 'esi', 'edi']
const MASK = [0, 0xff, 0xffff, 0, 0xffffffff]
const SIGN = [0, 0x80, 0x8000, 0, 0x80000000]
const BITS = [0, 8, 16, 0, 32]

/** reg name -> [type, index]: type 1/2/4 = GPR of that size, 3 = segment register */
const REGMAP = {}
R8.forEach((n, i) => { REGMAP[n] = [1, i] })
R16.forEach((n, i) => { REGMAP[n] = [2, i] })
R32.forEach((n, i) => { REGMAP[n] = [4, i] })
SREGS.forEach((n, i) => { REGMAP[n] = [3, i] })

const PARITY = new Uint8Array(256)
for (let i = 0; i < 256; i++) {
  let b = 0
  for (let x = i; x; x >>= 1) b ^= x & 1
  PARITY[i] = b ? 0 : PF
}

const trunc = (v, size) => (size === 4 ? v >>> 0 : v & MASK[size])
const sext = (v, size) => (size === 1 ? (v << 24) >> 24 : size === 2 ? (v << 16) >> 16 : v | 0)

const FAR_SENTINEL_CS = 0xf000
const FAR_SENTINEL_IP = 0xfff0
const NEAR_SENTINEL_IP = 0xfffe

export class CpuError extends Error {}

export class Cpu {
  constructor(opts = {}) {
    this.mem = new Uint8Array(MEM_SIZE)
    /** eax, ecx, edx, ebx, esp, ebp, esi, edi */
    this.r = new Uint32Array(8)
    /** es, cs, ss, ds, fs, gs */
    this.sr = new Uint16Array(6)
    this.ip = 0
    this.flags = 0x0002
    this.onInt = opts.onInt ?? null
    this.onPortIn = opts.onPortIn ?? (() => 0xffffffff)
    this.onPortOut = opts.onPortOut ?? (() => {})
    this.steps = 0
    this.traps = new Map()
    this.cache = new Map()
    this.codeMark = new Uint8Array(MEM_SIZE)
    this.stop = null
    this.lastInsn = null
  }

  // ---------------------------------------------------------------- registers / flags

  getReg(name) {
    const m = REGMAP[name]
    if (!m) throw new CpuError(`unknown register ${name}`)
    return this.readReg(m[0], m[1])
  }

  setReg(name, v) {
    const m = REGMAP[name]
    if (!m) throw new CpuError(`unknown register ${name}`)
    this.writeReg(m[0], m[1], v)
  }

  readReg(type, i) {
    switch (type) {
      case 1: return i < 4 ? this.r[i] & 0xff : (this.r[i - 4] >> 8) & 0xff
      case 2: return this.r[i] & 0xffff
      case 4: return this.r[i]
      default: return this.sr[i]
    }
  }

  writeReg(type, i, v) {
    switch (type) {
      case 1:
        if (i < 4) this.r[i] = (this.r[i] & 0xffffff00) | (v & 0xff)
        else this.r[i - 4] = (this.r[i - 4] & 0xffff00ff) | ((v & 0xff) << 8)
        break
      case 2: this.r[i] = (this.r[i] & 0xffff0000) | (v & 0xffff); break
      case 4: this.r[i] = v >>> 0; break
      default: this.sr[i] = v & 0xffff
    }
  }

  /** Set several registers/flags at once: `{ ax: 1, ds: 0x1000, cf: 1, flags: 0x202 }`. */
  set(values) {
    for (const [k, v] of Object.entries(values)) {
      if (k === 'ip') this.ip = v & 0xffff
      else if (k === 'flags') this.flags = (v & 0x7fd5) | 2
      else if (FLAG_BITS[k] !== undefined) this.setFlag(FLAG_BITS[k], !!v)
      else this.setReg(k, v)
    }
    return this
  }

  /** Snapshot of the 16-bit register file plus flags. */
  regs() {
    const o = {}
    for (const n of R16) o[n] = this.getReg(n)
    for (const n of SREGS) o[n] = this.getReg(n)
    o.ip = this.ip
    o.flags = this.flags
    for (const [k, bit] of Object.entries(FLAG_BITS)) o[k] = (this.flags & bit) ? 1 : 0
    return o
  }

  getFlag(bit) { return (this.flags & bit) !== 0 }
  setFlag(bit, on) { if (on) this.flags |= bit; else this.flags &= ~bit }

  // ---------------------------------------------------------------- memory

  lin(seg, off) { return (seg << 4) + (off & 0xffff) }

  read8(seg, off) { return this.mem[(seg << 4) + (off & 0xffff)] }
  read16(seg, off) {
    const b = seg << 4
    return this.mem[b + (off & 0xffff)] | (this.mem[b + ((off + 1) & 0xffff)] << 8)
  }
  read32(seg, off) { return (this.read16(seg, off) | (this.read16(seg, off + 2) << 16)) >>> 0 }
  read(seg, off, size) {
    return size === 1 ? this.read8(seg, off) : size === 2 ? this.read16(seg, off) : this.read32(seg, off)
  }

  write8(seg, off, v) {
    const a = (seg << 4) + (off & 0xffff)
    this.mem[a] = v
    if (this.codeMark[a]) this.flushCache()
  }
  write16(seg, off, v) { this.write8(seg, off, v); this.write8(seg, off + 1, v >> 8) }
  write32(seg, off, v) { this.write16(seg, off, v); this.write16(seg, off + 2, v >>> 16) }
  write(seg, off, size, v) {
    if (size === 1) this.write8(seg, off, v)
    else if (size === 2) this.write16(seg, off, v)
    else this.write32(seg, off, v)
  }

  /** Copy bytes into memory at seg:off (linear, no 64K wrap) and drop stale decodes. */
  load(seg, off, bytes) {
    this.mem.set(bytes, (seg << 4) + off)
    this.flushCache()
  }

  /** Read `n` bytes at seg:off (linear, no wrap). */
  dump(seg, off, n) { return this.mem.slice((seg << 4) + off, (seg << 4) + off + n) }

  flushCache() {
    if (this.cache.size) {
      this.cache.clear()
      this.codeMark.fill(0)
    }
  }

  // ---------------------------------------------------------------- stack

  push(v, size = 2) {
    const sp = (this.r[4] - size) & 0xffff
    this.r[4] = (this.r[4] & 0xffff0000) | sp
    this.write(this.sr[2], sp, size, v)
  }

  pop(size = 2) {
    const sp = this.r[4] & 0xffff
    const v = this.read(this.sr[2], sp, size)
    this.r[4] = (this.r[4] & 0xffff0000) | ((sp + size) & 0xffff)
    return v
  }

  // ---------------------------------------------------------------- traps / calls

  addTrap(seg, off, fn, ret = 'far') {
    this.traps.set(this.lin(seg, off), { fn, ret })
  }

  /**
   * Call seg:off as a far (default) or near routine; returns `this` once it has returned.
   * opts.regs: registers to set first (see `set`). opts.maxSteps: step limit (default 50M).
   */
  call(seg, off, opts = {}) {
    if (opts.regs) this.set(opts.regs)
    const far = opts.far ?? true
    let stopCS, stopIP
    if (far) {
      stopCS = FAR_SENTINEL_CS; stopIP = FAR_SENTINEL_IP
      this.push(stopCS); this.push(stopIP)
    } else {
      stopCS = seg; stopIP = NEAR_SENTINEL_IP
      this.push(stopIP)
    }
    const stopSP = (this.r[4] + (far ? 4 : 2)) & 0xffff
    this.sr[1] = seg
    this.ip = off & 0xffff
    const saved = this.stop
    this.stop = { cs: stopCS, ip: stopIP, sp: stopSP }
    try {
      this.run({ maxSteps: opts.maxSteps })
    } finally {
      this.stop = saved
    }
    return this
  }

  /** Run until the active call() sentinel is reached (or forever, bounded by maxSteps). */
  run(opts = {}) {
    const limit = this.steps + (opts.maxSteps ?? 50_000_000)
    const stop = this.stop
    for (;;) {
      if (stop && this.ip === stop.ip && this.sr[1] === stop.cs && (this.r[4] & 0xffff) === stop.sp) return
      if (this.steps >= limit) throw new CpuError(`step limit reached at ${hex(this.sr[1])}:${hex(this.ip)}`)
      this.step()
    }
  }

  /** Execute one instruction (or one trap). */
  step() {
    const cs = this.sr[1]
    const ip = this.ip
    const lin = (cs << 4) + ip
    if (this.traps.size) {
      const t = this.traps.get(lin)
      if (t) { this.runTrap(t, cs, ip); this.steps++; return }
    }
    const key = cs * 0x10000 + ip
    let insn = this.cache.get(key)
    if (!insn) {
      insn = decode(this.mem, lin, { segBase: cs << 4 })
      if (!insn) throw new CpuError(`cannot decode at ${hex(cs)}:${hex(ip)}`)
      compile(insn, cs << 4)
      this.cache.set(key, insn)
      for (let i = 0; i < insn.length; i++) this.codeMark[lin + i] = 1
    }
    this.lastInsn = insn
    this.curIP = ip
    this.ip = (ip + insn.length) & 0xffff
    this.steps++
    insn.fn(this, insn)
  }

  runTrap(t, cs, ip) {
    t.fn(this)
    switch (t.ret) {
      case 'far': this.ip = this.pop(); this.sr[1] = this.pop(); break
      case 'near': this.ip = this.pop(); break
      case 'iret': this.ip = this.pop(); this.sr[1] = this.pop(); this.flags = (this.pop() & 0x7fd5) | 2; break
      case 'none':
        if (this.sr[1] === cs && this.ip === ip) throw new CpuError(`trap at ${hex(cs)}:${hex(ip)} did not move CS:IP`)
        break
      default: throw new CpuError(`bad trap return kind ${t.ret}`)
    }
  }

  /** Raise interrupt n as the INT instruction would (IP already past the instruction). */
  interrupt(n) {
    if (this.onInt && this.onInt(n, this)) return
    const off = this.read16(0, n * 4)
    const seg = this.read16(0, n * 4 + 2)
    if (!off && !seg) {
      throw new CpuError(`unhandled INT ${hex(n, 2)} at ${hex(this.sr[1])}:${hex(this.curIP)} (AX=${hex(this.r[0] & 0xffff)})`)
    }
    this.push(this.flags)
    this.push(this.sr[1])
    this.push(this.ip)
    this.flags &= ~(IF | TF)
    this.sr[1] = seg
    this.ip = off
  }

  // ---------------------------------------------------------------- operands

  ea(o) {
    let off
    if (o.addrSize === 32) {
      off = o.disp
      if (o.bi >= 0) off += this.r[o.bi]
      if (o.ii >= 0) off += this.r[o.ii] * o.scale
      off >>>= 0
      if (off > 0xffff) throw new CpuError(`32-bit address ${hex(off, 8)} exceeds the real-mode segment limit`)
    } else {
      off = o.disp
      if (o.bi >= 0) off += this.r[o.bi] & 0xffff
      if (o.ii >= 0) off += this.r[o.ii] & 0xffff
      off &= 0xffff
    }
    return off
  }

  get(o) {
    switch (o.kind) {
      case 'reg': return this.readReg(o.rt, o.ri)
      case 'mem': return this.read(this.sr[o.si], this.ea(o), o.size)
      case 'imm': return o.value
      default: throw new CpuError(`cannot read operand kind ${o.kind}`)
    }
  }

  put(o, v) {
    if (o.kind === 'reg') this.writeReg(o.rt, o.ri, v)
    else if (o.kind === 'mem') this.write(this.sr[o.si], this.ea(o), o.size, v)
    else throw new CpuError(`cannot write operand kind ${o.kind}`)
  }

  // ---------------------------------------------------------------- flag helpers

  szp(res, size) {
    let f = this.flags & ~(SF | ZF | PF)
    if (res === 0) f |= ZF
    if (res & SIGN[size]) f |= SF
    f |= PARITY[res & 0xff]
    this.flags = f
  }

  /** a + b + carry, all flags. */
  add(a, b, carry, size) {
    const raw = a + b + carry
    const r = trunc(raw, size)
    this.szp(r, size)
    let f = this.flags & ~(CF | AF | OF)
    if (raw > MASK[size]) f |= CF
    if ((a ^ b ^ r) & 0x10) f |= AF
    if (((a ^ r) & (b ^ r) & SIGN[size]) !== 0) f |= OF
    this.flags = f
    return r
  }

  /** a - b - borrow, all flags. */
  sub(a, b, borrow, size) {
    const raw = a - b - borrow
    const r = trunc(raw, size)
    this.szp(r, size)
    let f = this.flags & ~(CF | AF | OF)
    if (raw < 0) f |= CF
    if ((a ^ b ^ r) & 0x10) f |= AF
    if (((a ^ b) & (a ^ r) & SIGN[size]) !== 0) f |= OF
    this.flags = f
    return r
  }

  logic(r, size) {
    r = trunc(r, size)
    this.szp(r, size)
    this.flags &= ~(CF | OF | AF)
    return r
  }

  cond(cc) {
    const f = this.flags
    switch (cc) {
      case 'o': return (f & OF) !== 0
      case 'no': return (f & OF) === 0
      case 'b': return (f & CF) !== 0
      case 'ae': return (f & CF) === 0
      case 'e': return (f & ZF) !== 0
      case 'ne': return (f & ZF) === 0
      case 'be': return (f & (CF | ZF)) !== 0
      case 'a': return (f & (CF | ZF)) === 0
      case 's': return (f & SF) !== 0
      case 'ns': return (f & SF) === 0
      case 'p': return (f & PF) !== 0
      case 'np': return (f & PF) === 0
      case 'l': return !(f & SF) !== !(f & OF)
      case 'ge': return !(f & SF) === !(f & OF)
      case 'le': return (f & ZF) !== 0 || !(f & SF) !== !(f & OF)
      case 'g': return (f & ZF) === 0 && !(f & SF) === !(f & OF)
      default: throw new CpuError(`bad condition ${cc}`)
    }
  }

  shift(kind, a, count, size) {
    const bits = BITS[size]
    const sign = SIGN[size]
    count &= 0x1f
    if (kind === 'rcl' || kind === 'rcr') count %= bits + 1
    if (count === 0) return a
    let r
    let cf
    let of
    switch (kind) {
      case 'shl': case 'sal':
        cf = count <= bits ? (a >>> (bits - count)) & 1 : 0
        r = count >= bits ? 0 : trunc(a << count, size)
        of = ((r & sign) ? 1 : 0) ^ cf
        break
      case 'shr':
        cf = count <= bits ? (a >>> (count - 1)) & 1 : 0
        r = count >= bits ? 0 : a >>> count
        of = ((r >>> (bits - 1)) ^ (r >>> (bits - 2))) & 1
        break
      case 'sar': {
        const s = sext(a, size)
        const c = Math.min(count, bits - 1)
        cf = count >= bits ? (s < 0 ? 1 : 0) : (s >> (count - 1)) & 1
        r = trunc(s >> c, size)
        of = 0
        break
      }
      case 'rol': {
        const c = count % bits
        r = c ? trunc((a << c) | (a >>> (bits - c)), size) : a
        cf = r & 1
        of = ((r & sign) ? 1 : 0) ^ cf
        break
      }
      case 'ror': {
        const c = count % bits
        r = c ? trunc((a >>> c) | (a << (bits - c)), size) : a
        cf = (r & sign) ? 1 : 0
        of = ((r >>> (bits - 1)) ^ (r >>> (bits - 2))) & 1
        break
      }
      case 'rcl': {
        r = a
        cf = this.flags & CF ? 1 : 0
        for (let i = 0; i < count; i++) {
          const out = (r & sign) ? 1 : 0
          r = trunc((r << 1) | cf, size)
          cf = out
        }
        of = ((r & sign) ? 1 : 0) ^ cf
        break
      }
      case 'rcr': {
        r = a
        cf = this.flags & CF ? 1 : 0
        for (let i = 0; i < count; i++) {
          const out = r & 1
          r = trunc((r >>> 1) | (cf ? sign : 0), size)
          cf = out
        }
        of = ((r >>> (bits - 1)) ^ (r >>> (bits - 2))) & 1
        break
      }
      default: throw new CpuError(`bad shift ${kind}`)
    }
    if (kind !== 'rol' && kind !== 'ror' && kind !== 'rcl' && kind !== 'rcr') this.szp(r, size)
    this.setFlag(CF, cf)
    this.setFlag(OF, of)
    return r
  }
}

const FLAG_BITS = { cf: CF, pf: PF, af: AF, zf: ZF, sf: SF, tf: TF, if: IF, df: DF, of: OF }

// Convenience accessors: cpu.ax, cpu.al, cpu.eax, cpu.ds, cpu.cf ...
for (const name of [...R8, ...R16, ...R32, ...SREGS]) {
  const [t, i] = REGMAP[name]
  Object.defineProperty(Cpu.prototype, name, {
    get() { return this.readReg(t, i) },
    set(v) { this.writeReg(t, i, v) },
  })
}
for (const [name, bit] of Object.entries(FLAG_BITS)) {
  Object.defineProperty(Cpu.prototype, name, {
    get() { return (this.flags & bit) ? 1 : 0 },
    set(v) { this.setFlag(bit, !!v) },
  })
}

export function hex(v, w = 4) { return (v >>> 0).toString(16).toUpperCase().padStart(w, '0') }

// ==================================================================== compile + handlers

/** Annotate decoded operands with register indices and bind the handler. */
function compile(insn, segBase) {
  for (const o of insn.operands) {
    if (o.kind === 'reg') {
      const m = REGMAP[o.name]
      if (m) { o.rt = m[0]; o.ri = m[1] }
    } else if (o.kind === 'mem') {
      o.si = SREGS.indexOf(o.seg ?? o.defaultSeg)
      o.bi = o.base ? REGMAP[o.base][1] : -1
      o.ii = o.index ? REGMAP[o.index][1] : -1
    } else if (o.kind === 'rel') {
      o.tip = o.target - segBase
    }
  }
  insn.srcSeg = SREGS.indexOf(insn.prefixes.seg ?? 'ds')
  insn.fn = handlerFor(insn) ?? unimplemented
}

/** True when the interpreter has a handler for this decoded instruction. */
export function isImplemented(insn) {
  return handlerFor(insn) !== null
}

function handlerFor(insn) {
  const m = insn.mnemonic
  if (H[m]) return H[m]
  if (m.length > 1 && m[0] === 'j' && CCS.has(m.slice(1))) return jcc
  if (m.startsWith('set') && CCS.has(m.slice(3))) return setcc
  if (insn.string) return stringOp
  return null
}

const CCS = new Set(['o', 'no', 'b', 'ae', 'e', 'ne', 'be', 'a', 's', 'ns', 'p', 'np', 'l', 'ge', 'le', 'g'])

function unimplemented(cpu, insn) {
  const isX87 = insn.opcode >= 0xd8 && insn.opcode <= 0xdf && insn.opcode2 === null
  throw new CpuError(`${isX87 ? 'x87 instruction not supported' : 'unimplemented instruction'} '${insn.mnemonic}' at ${hex(cpu.sr[1])}:${hex(cpu.curIP)}`)
}

const vsz = (insn) => (insn.prefixes.opsize ? 4 : 2)
const cxIdx = 1
const getCount = (cpu, insn) => (insn.prefixes.adsize ? cpu.r[cxIdx] : cpu.r[cxIdx] & 0xffff)
const setCount = (cpu, insn, v) => {
  if (insn.prefixes.adsize) cpu.r[cxIdx] = v >>> 0
  else cpu.r[cxIdx] = (cpu.r[cxIdx] & 0xffff0000) | (v & 0xffff)
}

function jumpRel(cpu, insn) {
  const o = insn.operands[0]
  cpu.ip = o.tip & (insn.prefixes.opsize ? 0xffffffff : 0xffff)
  if (cpu.ip > 0xffff) throw new CpuError(`jump target ${hex(cpu.ip, 8)} exceeds the real-mode segment limit`)
}

function jcc(cpu, insn) { if (cpu.cond(insn.mnemonic.slice(1))) jumpRel(cpu, insn) }
function setcc(cpu, insn) { cpu.put(insn.operands[0], cpu.cond(insn.mnemonic.slice(3)) ? 1 : 0) }

function aluHandler(kind) {
  return (cpu, insn) => {
    const [d, s] = insn.operands
    const size = d.size
    const a = cpu.get(d)
    let b = cpu.get(s)
    if (s.size !== size) b = trunc(b, size)
    let r
    switch (kind) {
      case 'add': r = cpu.add(a, b, 0, size); break
      case 'adc': r = cpu.add(a, b, cpu.flags & CF, size); break
      case 'sub': r = cpu.sub(a, b, 0, size); break
      case 'sbb': r = cpu.sub(a, b, cpu.flags & CF, size); break
      case 'cmp': cpu.sub(a, b, 0, size); return
      case 'and': r = cpu.logic(a & b, size); break
      case 'or': r = cpu.logic(a | b, size); break
      case 'xor': r = cpu.logic(a ^ b, size); break
      case 'test': cpu.logic(a & b, size); return
    }
    cpu.put(d, r)
  }
}

function shiftHandler(kind) {
  return (cpu, insn) => {
    const [d, c] = insn.operands
    const r = cpu.shift(kind, cpu.get(d), cpu.get(c), d.size)
    cpu.put(d, r)
  }
}

function divide(cpu, insn, signed) {
  const s = insn.operands[0]
  const size = s.size
  const divisor = cpu.get(s)
  const fault = () => {
    cpu.ip = cpu.curIP
    cpu.interrupt(0)
  }
  if (divisor === 0) return fault()
  if (size === 4) {
    const dividend = (BigInt(cpu.r[2]) << 32n) | BigInt(cpu.r[0])
    let q, rem
    if (signed) {
      const n = BigInt.asIntN(64, dividend)
      const d = BigInt(sext(divisor, 4))
      q = n / d; rem = n % d
      if (q > 0x7fffffffn || q < -0x80000000n) return fault()
    } else {
      const d = BigInt(divisor)
      q = dividend / d; rem = dividend % d
      if (q > 0xffffffffn) return fault()
    }
    cpu.r[0] = Number(BigInt.asUintN(32, q))
    cpu.r[2] = Number(BigInt.asUintN(32, rem))
    return
  }
  let n
  if (size === 1) n = cpu.r[0] & 0xffff
  else n = (((cpu.r[2] & 0xffff) << 16) | (cpu.r[0] & 0xffff)) >>> 0
  let q, rem
  if (signed) {
    const sn = sext(n, size * 2 === 4 ? 4 : 2)
    const d = sext(divisor, size)
    q = Math.trunc(sn / d)
    rem = sn - q * d
    if (q > SIGN[size] - 1 || q < -SIGN[size]) return fault()
  } else {
    q = Math.floor(n / divisor)
    rem = n - q * divisor
    if (q > MASK[size]) return fault()
  }
  if (size === 1) {
    cpu.writeReg(1, 0, q)
    cpu.writeReg(1, 4, rem)
  } else {
    cpu.writeReg(2, 0, q)
    cpu.writeReg(2, 2, rem)
  }
}

function mulFlags(cpu, low, size, overflow) {
  cpu.szp(low, size)
  cpu.flags &= ~(AF | CF | OF)
  if (overflow) cpu.flags |= CF | OF
}

function mulOne(cpu, insn, signed) {
  const s = insn.operands[0]
  const size = s.size
  const b = cpu.get(s)
  if (size === 4) {
    const a32 = cpu.r[0]
    const p = signed ? BigInt(a32 | 0) * BigInt(b | 0) : BigInt(a32) * BigInt(b)
    const u = BigInt.asUintN(64, p)
    const lo = Number(u & 0xffffffffn)
    const hi = Number(u >> 32n)
    cpu.r[0] = lo
    cpu.r[2] = hi
    const ovf = signed ? p !== BigInt(lo | 0) : hi !== 0
    mulFlags(cpu, lo, 4, ovf)
    return
  }
  const a = size === 1 ? cpu.r[0] & 0xff : cpu.r[0] & 0xffff
  const p = signed ? sext(a, size) * sext(b, size) : a * b
  const bits = BITS[size]
  const lo = trunc(p, size)
  const hi = trunc(Math.floor(p / 2 ** bits), size)
  if (size === 1) cpu.writeReg(2, 0, trunc(p, 2))
  else { cpu.writeReg(2, 0, lo); cpu.writeReg(2, 2, hi) }
  const ovf = signed ? p !== sext(lo, size) : hi !== 0
  mulFlags(cpu, lo, size, ovf)
}

function imul(cpu, insn) {
  const ops = insn.operands
  if (ops.length === 1) return mulOne(cpu, insn, true)
  const d = ops[0]
  const size = d.size
  const a = ops.length === 3 ? cpu.get(ops[1]) : cpu.get(d)
  const b = ops.length === 3 ? cpu.get(ops[2]) : cpu.get(ops[1])
  let lo, ovf
  if (size === 4) {
    const p = BigInt(a | 0) * BigInt(b | 0)
    lo = Number(BigInt.asUintN(32, p))
    ovf = p !== BigInt(lo | 0)
  } else {
    const p = sext(a, size) * sext(trunc(b, size), size)
    lo = trunc(p, size)
    ovf = p !== sext(lo, size)
  }
  cpu.put(d, lo)
  mulFlags(cpu, lo, size, ovf)
}


function farJump(cpu, seg, off) { cpu.sr[1] = seg; cpu.ip = off }

function readFarPtr(cpu, o, offSize) {
  const seg = cpu.sr[o.si]
  const ea = cpu.ea(o)
  const off = cpu.read(seg, ea, offSize)
  const sel = cpu.read16(seg, ea + offSize)
  return [sel, off]
}

function stringOp(cpu, insn) {
  const kind = insn.string
  const m = insn.mnemonic
  const size = m.endsWith('b') ? 1 : m.endsWith('d') ? 4 : 2
  const a32 = insn.prefixes.adsize
  const rep = insn.prefixes.rep
  const delta = cpu.flags & DF ? -size : size
  const srcSeg = insn.srcSeg
  const amask = a32 ? 0xffffffff : 0xffff
  const getIdx = (i) => (a32 ? cpu.r[i] : cpu.r[i] & 0xffff)
  const setIdx = (i, v) => {
    if (a32) cpu.r[i] = v >>> 0
    else cpu.r[i] = (cpu.r[i] & 0xffff0000) | (v & 0xffff)
  }
  const once = () => {
    switch (kind) {
      case 'movs': {
        const v = cpu.read(cpu.sr[srcSeg], getIdx(6), size)
        cpu.write(cpu.sr[0], getIdx(7), size, v)
        setIdx(6, (getIdx(6) + delta) & amask)
        setIdx(7, (getIdx(7) + delta) & amask)
        break
      }
      case 'stos':
        cpu.write(cpu.sr[0], getIdx(7), size, cpu.readReg(size, 0))
        setIdx(7, (getIdx(7) + delta) & amask)
        break
      case 'lods':
        cpu.writeReg(size, 0, cpu.read(cpu.sr[srcSeg], getIdx(6), size))
        setIdx(6, (getIdx(6) + delta) & amask)
        break
      case 'cmps': {
        const a = cpu.read(cpu.sr[srcSeg], getIdx(6), size)
        const b = cpu.read(cpu.sr[0], getIdx(7), size)
        cpu.sub(a, b, 0, size)
        setIdx(6, (getIdx(6) + delta) & amask)
        setIdx(7, (getIdx(7) + delta) & amask)
        break
      }
      case 'scas': {
        const b = cpu.read(cpu.sr[0], getIdx(7), size)
        cpu.sub(cpu.readReg(size, 0), b, 0, size)
        setIdx(7, (getIdx(7) + delta) & amask)
        break
      }
      case 'ins':
        cpu.write(cpu.sr[0], getIdx(7), size, trunc(cpu.onPortIn(cpu.r[2] & 0xffff, size, cpu), size))
        setIdx(7, (getIdx(7) + delta) & amask)
        break
      case 'outs':
        cpu.onPortOut(cpu.r[2] & 0xffff, cpu.read(cpu.sr[srcSeg], getIdx(6), size), size, cpu)
        setIdx(6, (getIdx(6) + delta) & amask)
        break
    }
  }
  if (!rep) { once(); return }
  const cond = kind === 'cmps' || kind === 'scas'
  for (;;) {
    const c = getCount(cpu, insn)
    if (c === 0) break
    once()
    setCount(cpu, insn, c - 1)
    cpu.steps++
    if (cond) {
      const z = (cpu.flags & ZF) !== 0
      if (rep === 'repe' && !z) break
      if (rep === 'repne' && z) break
    }
  }
}

function pushSize(insn, o) {
  if (o.kind === 'reg' && o.rt === 3) return vsz(insn)
  return o.size
}

const H = {
  add: aluHandler('add'), adc: aluHandler('adc'), sub: aluHandler('sub'), sbb: aluHandler('sbb'),
  cmp: aluHandler('cmp'), and: aluHandler('and'), or: aluHandler('or'), xor: aluHandler('xor'),
  test: aluHandler('test'),
  rol: shiftHandler('rol'), ror: shiftHandler('ror'), rcl: shiftHandler('rcl'), rcr: shiftHandler('rcr'),
  shl: shiftHandler('shl'), sal: shiftHandler('sal'), shr: shiftHandler('shr'), sar: shiftHandler('sar'),

  mov(cpu, insn) {
    const [d, s] = insn.operands
    if (d.kind === 'reg' && d.rt === 3 && d.ri === 1) throw new CpuError('mov cs is invalid')
    cpu.put(d, trunc(cpu.get(s), d.size))
  },
  movzx(cpu, insn) { cpu.put(insn.operands[0], cpu.get(insn.operands[1])) },
  movsx(cpu, insn) {
    const [d, s] = insn.operands
    cpu.put(d, trunc(sext(cpu.get(s), s.size), d.size))
  },
  lea(cpu, insn) {
    const [d, s] = insn.operands
    let off = s.disp
    if (s.bi >= 0) off += s.addrSize === 32 ? cpu.r[s.bi] : cpu.r[s.bi] & 0xffff
    if (s.ii >= 0) off += (s.addrSize === 32 ? cpu.r[s.ii] : cpu.r[s.ii] & 0xffff) * s.scale
    if (s.addrSize !== 32) off &= 0xffff
    cpu.put(d, trunc(off, d.size))
  },
  xchg(cpu, insn) {
    const [a, b] = insn.operands
    const va = cpu.get(a)
    const vb = cpu.get(b)
    cpu.put(a, vb)
    cpu.put(b, va)
  },
  xlatb(cpu, insn) {
    const base = insn.prefixes.adsize ? cpu.r[3] : cpu.r[3] & 0xffff
    const off = (base + (cpu.r[0] & 0xff)) & (insn.prefixes.adsize ? 0xffffffff : 0xffff)
    cpu.writeReg(1, 0, cpu.read8(cpu.sr[insn.srcSeg], off))
  },
  push(cpu, insn) {
    const o = insn.operands[0]
    const size = pushSize(insn, o)
    let v = cpu.get(o)
    if (o.kind === 'reg' && o.rt !== 3 && o.ri === 4) v = o.rt === 4 ? cpu.r[4] : cpu.r[4] & 0xffff
    cpu.push(v, size)
  },
  pop(cpu, insn) {
    const o = insn.operands[0]
    const size = pushSize(insn, o)
    const v = cpu.pop(size)
    // POP [mem] with an SP-based address uses SP after the pop (386); handled by ea() reading SP now
    cpu.put(o, o.kind === 'reg' && o.rt === 3 ? v & 0xffff : v)
  },
  pusha(cpu) {
    const sp = cpu.r[4] & 0xffff
    for (let i = 0; i < 8; i++) cpu.push(i === 4 ? sp : cpu.r[i] & 0xffff, 2)
  },
  pushad(cpu) {
    const sp = cpu.r[4]
    for (let i = 0; i < 8; i++) cpu.push(i === 4 ? sp : cpu.r[i], 4)
  },
  popa(cpu) {
    for (let i = 7; i >= 0; i--) { const v = cpu.pop(2); if (i !== 4) cpu.writeReg(2, i, v) }
  },
  popad(cpu) {
    for (let i = 7; i >= 0; i--) { const v = cpu.pop(4); if (i !== 4) cpu.r[i] = v }
  },
  pushf(cpu) { cpu.push(cpu.flags & 0xffff, 2) },
  pushfd(cpu) { cpu.push(cpu.flags & 0x0000ffff, 4) },
  popf(cpu) { cpu.flags = (cpu.pop(2) & 0x7fd5) | 2 },
  popfd(cpu) { cpu.flags = (cpu.pop(4) & 0x7fd5) | 2 },
  lahf(cpu) { cpu.writeReg(1, 4, (cpu.flags & 0xd5) | 2) },
  sahf(cpu) { cpu.flags = (cpu.flags & ~0xd5) | (cpu.readReg(1, 4) & 0xd5) },
  cbw(cpu) { cpu.writeReg(2, 0, sext(cpu.r[0] & 0xff, 1)) },
  cwde(cpu) { cpu.r[0] = sext(cpu.r[0] & 0xffff, 2) >>> 0 },
  cwd(cpu) { cpu.writeReg(2, 2, (cpu.r[0] & 0x8000) ? 0xffff : 0) },
  cdq(cpu) { cpu.r[2] = (cpu.r[0] & 0x80000000) ? 0xffffffff : 0 },
  salc(cpu) { cpu.writeReg(1, 0, cpu.flags & CF ? 0xff : 0) },

  lds: loadFar(3), les: loadFar(0), lss: loadFar(2), lfs: loadFar(4), lgs: loadFar(5),

  inc(cpu, insn) {
    const o = insn.operands[0]
    const cf = cpu.flags & CF
    const r = cpu.add(cpu.get(o), 1, 0, o.size)
    cpu.flags = (cpu.flags & ~CF) | cf
    cpu.put(o, r)
  },
  dec(cpu, insn) {
    const o = insn.operands[0]
    const cf = cpu.flags & CF
    const r = cpu.sub(cpu.get(o), 1, 0, o.size)
    cpu.flags = (cpu.flags & ~CF) | cf
    cpu.put(o, r)
  },
  neg(cpu, insn) {
    const o = insn.operands[0]
    cpu.put(o, cpu.sub(0, cpu.get(o), 0, o.size))
  },
  not(cpu, insn) {
    const o = insn.operands[0]
    cpu.put(o, trunc(~cpu.get(o), o.size))
  },
  mul(cpu, insn) { mulOne(cpu, insn, false) },
  imul,
  div(cpu, insn) { divide(cpu, insn, false) },
  idiv(cpu, insn) { divide(cpu, insn, true) },

  daa(cpu) {
    const al0 = cpu.r[0] & 0xff
    const cf0 = cpu.flags & CF
    let al = al0
    let cf = 0
    let af = 0
    if ((al0 & 0xf) > 9 || (cpu.flags & AF)) { al += 6; af = 1; cf = cf0 || al > 0xff ? 1 : 0 }
    if (al0 > 0x99 || cf0) { al += 0x60; cf = 1 }
    al &= 0xff
    cpu.writeReg(1, 0, al)
    cpu.szp(al, 1)
    cpu.setFlag(CF, cf); cpu.setFlag(AF, af)
  },
  das(cpu) {
    const al0 = cpu.r[0] & 0xff
    const cf0 = cpu.flags & CF
    let al = al0
    let cf = 0
    let af = 0
    if ((al0 & 0xf) > 9 || (cpu.flags & AF)) { cf = cf0 || al < 6 ? 1 : 0; al -= 6; af = 1 }
    if (al0 > 0x99 || cf0) { al -= 0x60; cf = 1 }
    al &= 0xff
    cpu.writeReg(1, 0, al)
    cpu.szp(al, 1)
    cpu.setFlag(CF, cf); cpu.setFlag(AF, af)
  },
  aaa(cpu) {
    let ax = cpu.r[0] & 0xffff
    if ((ax & 0xf) > 9 || (cpu.flags & AF)) { ax += 0x106; cpu.flags |= AF | CF } else cpu.flags &= ~(AF | CF)
    cpu.writeReg(2, 0, ax & 0xff0f)
  },
  aas(cpu) {
    let ax = cpu.r[0] & 0xffff
    if ((ax & 0xf) > 9 || (cpu.flags & AF)) {
      ax = (((ax & 0xff) - 6) & 0xff) | ((((ax >> 8) - 1) & 0xff) << 8)
      cpu.flags |= AF | CF
    } else cpu.flags &= ~(AF | CF)
    cpu.writeReg(2, 0, ax & 0xff0f)
  },
  aam(cpu, insn) {
    const base = insn.operands[0].value
    if (base === 0) { cpu.ip = cpu.curIP; cpu.interrupt(0); return }
    const al = cpu.r[0] & 0xff
    cpu.writeReg(1, 4, Math.floor(al / base))
    cpu.writeReg(1, 0, al % base)
    cpu.szp(cpu.r[0] & 0xff, 1)
  },
  aad(cpu, insn) {
    const base = insn.operands[0].value
    const al = ((cpu.r[0] & 0xff) + ((cpu.r[0] >> 8) & 0xff) * base) & 0xff
    cpu.writeReg(2, 0, al)
    cpu.szp(al, 1)
  },

  bt: bitOp('bt'), bts: bitOp('bts'), btr: bitOp('btr'), btc: bitOp('btc'),
  bsf(cpu, insn) {
    const [d, s] = insn.operands
    const v = cpu.get(s)
    if (v === 0) { cpu.flags |= ZF; return }
    cpu.flags &= ~ZF
    let i = 0
    while (!((v >>> i) & 1)) i++
    cpu.put(d, i)
  },
  bsr(cpu, insn) {
    const [d, s] = insn.operands
    const v = cpu.get(s)
    if (v === 0) { cpu.flags |= ZF; return }
    cpu.flags &= ~ZF
    let i = BITS[s.size] - 1
    while (!((v >>> i) & 1)) i--
    cpu.put(d, i)
  },
  shld: doubleShift(true),
  shrd: doubleShift(false),
  bswap(cpu, insn) {
    const o = insn.operands[0]
    const v = cpu.get(o)
    cpu.put(o, (((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | (v >>> 24)) >>> 0)
  },
  xadd(cpu, insn) {
    const [d, s] = insn.operands
    const a = cpu.get(d)
    const b = cpu.get(s)
    const r = cpu.add(a, b, 0, d.size)
    cpu.put(s, a)
    cpu.put(d, r)
  },
  cmpxchg(cpu, insn) {
    const [d, s] = insn.operands
    const a = cpu.get(d)
    const acc = cpu.readReg(d.size, 0)
    cpu.sub(acc, a, 0, d.size)
    if (acc === a) cpu.put(d, cpu.get(s))
    else cpu.writeReg(d.size, 0, a)
  },

  jmp(cpu, insn) {
    const o = insn.operands[0]
    if (o.kind === 'rel') return jumpRel(cpu, insn)
    if (o.kind === 'far') return farJump(cpu, o.seg, o.off)
    if (insn.farIndirect) { const [s, off] = readFarPtr(cpu, o, vsz(insn)); return farJump(cpu, s, off) }
    cpu.ip = cpu.get(o) & 0xffff
  },
  call(cpu, insn) {
    const o = insn.operands[0]
    const sz = vsz(insn)
    if (o.kind === 'rel') { cpu.push(cpu.ip, sz); return jumpRel(cpu, insn) }
    if (o.kind === 'far') { cpu.push(cpu.sr[1], sz); cpu.push(cpu.ip, sz); return farJump(cpu, o.seg, o.off) }
    if (insn.farIndirect) {
      const [s, off] = readFarPtr(cpu, o, sz)
      cpu.push(cpu.sr[1], sz); cpu.push(cpu.ip, sz)
      return farJump(cpu, s, off)
    }
    const t = cpu.get(o) & 0xffff
    cpu.push(cpu.ip, sz)
    cpu.ip = t
  },
  ret(cpu, insn) {
    cpu.ip = cpu.pop(vsz(insn)) & 0xffff
    if (insn.operands.length) cpu.r[4] = (cpu.r[4] & 0xffff0000) | ((cpu.r[4] + insn.operands[0].value) & 0xffff)
  },
  retf(cpu, insn) {
    const sz = vsz(insn)
    cpu.ip = cpu.pop(sz) & 0xffff
    cpu.sr[1] = cpu.pop(sz)
    if (insn.operands.length) cpu.r[4] = (cpu.r[4] & 0xffff0000) | ((cpu.r[4] + insn.operands[0].value) & 0xffff)
  },
  iret(cpu) {
    cpu.ip = cpu.pop()
    cpu.sr[1] = cpu.pop()
    cpu.flags = (cpu.pop() & 0x7fd5) | 2
  },
  int(cpu, insn) { cpu.interrupt(insn.operands[0].value) },
  int3(cpu) { cpu.interrupt(3) },
  into(cpu) { if (cpu.flags & OF) cpu.interrupt(4) },
  loop: loopOp(null), loope: loopOp(true), loopne: loopOp(false),
  jcxz(cpu, insn) { if ((cpu.r[1] & 0xffff) === 0) jumpRel(cpu, insn) },
  jecxz(cpu, insn) { if (cpu.r[1] === 0) jumpRel(cpu, insn) },
  enter(cpu, insn) {
    const size = insn.operands[0].value
    const level = insn.operands[1].value & 0x1f
    const sz = vsz(insn)
    cpu.push(sz === 4 ? cpu.r[5] : cpu.r[5] & 0xffff, sz)
    const frame = cpu.r[4] & 0xffff
    let bp = cpu.r[5] & 0xffff
    for (let i = 1; i < level; i++) {
      bp = (bp - sz) & 0xffff
      cpu.push(cpu.read(cpu.sr[2], bp, sz), sz)
    }
    if (level > 0) cpu.push(frame, sz)
    cpu.writeReg(2, 5, frame)
    cpu.r[4] = (cpu.r[4] & 0xffff0000) | ((cpu.r[4] - size) & 0xffff)
  },
  leave(cpu, insn) {
    cpu.r[4] = (cpu.r[4] & 0xffff0000) | (cpu.r[5] & 0xffff)
    const v = cpu.pop(vsz(insn))
    cpu.writeReg(vsz(insn), 5, v)
  },
  hlt(cpu) { throw new CpuError(`HLT at ${hex(cpu.sr[1])}:${hex(cpu.curIP)}`) },
  bound(cpu, insn) {
    const [r, m] = insn.operands
    const size = r.size
    const v = sext(cpu.get(r), size)
    const seg = cpu.sr[m.si]
    const ea = cpu.ea(m)
    const lo = sext(cpu.read(seg, ea, size), size)
    const hi = sext(cpu.read(seg, ea + size, size), size)
    if (v < lo || v > hi) { cpu.ip = cpu.curIP; cpu.interrupt(5) }
  },

  in(cpu, insn) {
    const [d, p] = insn.operands
    const port = p.kind === 'imm' ? p.value : cpu.r[2] & 0xffff
    cpu.put(d, trunc(cpu.onPortIn(port, d.size, cpu), d.size))
  },
  out(cpu, insn) {
    const [p, s] = insn.operands
    const port = p.kind === 'imm' ? p.value : cpu.r[2] & 0xffff
    cpu.onPortOut(port, cpu.get(s), s.size, cpu)
  },

  clc(cpu) { cpu.flags &= ~CF },
  stc(cpu) { cpu.flags |= CF },
  cmc(cpu) { cpu.flags ^= CF },
  cld(cpu) { cpu.flags &= ~DF },
  std(cpu) { cpu.flags |= DF },
  cli(cpu) { cpu.flags &= ~IF },
  sti(cpu) { cpu.flags |= IF },
  nop() {},
  wait() {},
}

function loadFar(sreg) {
  return (cpu, insn) => {
    const [d, m] = insn.operands
    const [sel, off] = readFarPtr(cpu, m, d.size)
    cpu.put(d, off)
    cpu.sr[sreg] = sel
  }
}

function loopOp(z) {
  return (cpu, insn) => {
    const c = (getCount(cpu, insn) - 1) & (insn.prefixes.adsize ? 0xffffffff : 0xffff)
    setCount(cpu, insn, c)
    if (c === 0) return
    if (z === true && !(cpu.flags & ZF)) return
    if (z === false && (cpu.flags & ZF)) return
    jumpRel(cpu, insn)
  }
}

function bitOp(kind) {
  return (cpu, insn) => {
    const [d, s] = insn.operands
    const size = d.size
    const bits = BITS[size]
    let bit = cpu.get(s)
    let seg, ea
    if (d.kind === 'mem' && s.kind === 'reg') {
      // register bit offset addresses memory beyond the operand (signed)
      const sb = sext(bit, s.size)
      seg = cpu.sr[d.si]
      ea = (cpu.ea(d) + Math.floor(sb / bits) * size) & 0xffff
      bit = ((sb % bits) + bits) % bits
    } else {
      bit &= bits - 1
    }
    const v = d.kind === 'mem' && seg !== undefined ? cpu.read(seg, ea, size) : cpu.get(d)
    cpu.setFlag(CF, (v >>> bit) & 1)
    let r = v
    if (kind === 'bts') r = v | (1 << bit)
    else if (kind === 'btr') r = v & ~(1 << bit)
    else if (kind === 'btc') r = v ^ (1 << bit)
    else return
    r = trunc(r, size)
    if (seg !== undefined) cpu.write(seg, ea, size, r)
    else cpu.put(d, r)
  }
}

function doubleShift(left) {
  return (cpu, insn) => {
    const [d, s, c] = insn.operands
    const size = d.size
    const bits = BITS[size]
    const count = cpu.get(c) & 0x1f
    if (count === 0) return
    const a = BigInt(cpu.get(d))
    const b = BigInt(cpu.get(s))
    const B = BigInt(bits)
    const n = BigInt(count)
    let r, cf
    if (left) {
      // dst:src (and src again for 16-bit counts > 16, as a 386 does)
      const cat = (a << (2n * B)) | (b << B) | b
      const sh = cat << n
      r = Number((sh >> (2n * B)) & BigInt(MASK[size]))
      cf = Number((cat >> (3n * B - n)) & 1n)
    } else {
      const cat = (b << (2n * B)) | (b << B) | a
      r = Number((cat >> n) & BigInt(MASK[size]))
      cf = Number((cat >> (n - 1n)) & 1n)
    }
    cpu.put(d, r)
    cpu.szp(r, size)
    cpu.setFlag(CF, cf)
    cpu.setFlag(OF, ((r ^ Number(a)) & SIGN[size]) !== 0)
  }
}
