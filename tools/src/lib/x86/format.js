/**
 * MASM-syntax formatter for instructions from `./decode.js`, targeting JWasm 2.22
 * (`.386p`/`.387`, `USE16` segments).
 *
 * ## Contract
 *
 *   formatInsn(insn, opts) -> { text, exact, prefixBytes, comment }
 *
 * - `prefixBytes` (number[]): raw prefix bytes the emitter must output as `db` *immediately
 *   before* `text`. Non-empty when a prefix can't be written in MASM syntax in a way
 *   JWasm re-encodes (redundant/duplicate overrides, a segment override on an instruction
 *   with no memory operand, REP on a non-string op, 0x66 on `ret`/`push es`/`leave`, 0x67 on
 *   `loop`/string ops, prefixes in an order JWasm wouldn't produce, ...). All prefixes up
 *   to and including the last such one are peeled off; `text` is then the formatting of the
 *   *remaining bytes decoded on their own* (so after a peeled 0x66 the text shows the 16-bit
 *   form - byte-exact, but semantically the comment is authoritative).
 * - `text`: the instruction in MASM syntax. Raw-only instructions (invalid bytes, SALC,
 *   AAM/AAD with a base other than 10, far direct calls/jumps without a label) come back as `db 0xxh,...` text, exact.
 * - `exact`: true when `db prefixBytes` + `text` is believed to re-assemble under JWasm to
 *   exactly `insn.bytes`. false = an alternative encoding exists that JWasm would pick
 *   instead (e.g. `81 /0` with a value that fits imm8, `89 C3` reg-reg direction bit,
 *   `8B 06 disp16` into AX instead of `A1`, disp16 that fits disp8, a 0x66 rel32 branch).
 *   The emitter should verify every instruction anyway and fall back to `db` of
 *   `insn.bytes` when exact is false (or verification fails).
 * - `comment`: the full semantic form (all prefixes shown) when `prefixBytes` is non-empty
 *   or `text` is raw `db`; otherwise null. Suitable for a trailing `; comment`.
 *
 * ## Options
 *   opts.label(target) -> string|null    name for a near branch target (blob offset). If
 *                                        null/absent, `$+N`/`$-N` relative text is used.
 *   opts.farLabel(seg, off) -> string|null  name for a direct far CALL/JMP target
 *                                        (`call far ptr NAME`); otherwise raw db.
 *   opts.dataLabel(disp, insn, i) -> string|null  replaces a direct (no base/index)
 *                                        memory address: `word ptr NAME` (seg override kept).
 *   opts.operandText(insn, i) -> string|null  full override for operand i's text (use for
 *                                        relocated fields; you supply `word ptr` etc.).
 *
 * Note for the emitter: `call X` to a FAR proc in the same segment makes JWasm emit
 * `push cs / call near`; this formatter always writes `call near ptr X` for E8 so the
 * encoding is the plain E8 regardless of X's type.
 */
import { decode } from './decode.js'

const SIZE_PTR = { 1: 'byte ptr ', 2: 'word ptr ', 4: 'dword ptr ', 6: 'fword ptr ', 8: 'qword ptr ', 10: 'tbyte ptr ' }
const DBIT_OPS = new Set([0x00, 0x01, 0x08, 0x09, 0x10, 0x11, 0x18, 0x19, 0x20, 0x21, 0x28, 0x29, 0x30, 0x31, 0x38, 0x39, 0x88, 0x89])
const ACC_IMM = new Set([0x05, 0x0d, 0x15, 0x1d, 0x25, 0x2d, 0x35, 0x3d])
const STR_SRC = new Set(['movs', 'cmps', 'lods', 'outs'])

/** MASM hex: 0ABCDh; negative numbers as -NNh. */
export function hex(n) {
  if (n < 0) return '-' + hex(-n)
  const s = n.toString(16).toUpperCase()
  return (/^[A-F]/.test(s) ? '0' : '') + s + 'h'
}

const signed = (v, size) => (size === 1 ? (v << 24) >> 24 : size === 2 ? (v << 16) >> 16 : v | 0)
const dbText = (bytes) => 'db ' + Array.from(bytes, (b) => hex(b)).join(',')

/** Which prefixes (by index in insn.prefixes.order) MASM text can express, and JWasm's order rank. */
function prefixInfo(insn) {
  const order = insn.prefixes.order
  const last = (pred) => { for (let i = order.length - 1; i >= 0; i--) if (pred(order[i])) return i; return -1 }
  const isSeg = (b) => b === 0x26 || b === 0x2e || b === 0x36 || b === 0x3e || b === 0x64 || b === 0x65
  const lastSeg = last(isSeg)
  const last66 = last((b) => b === 0x66)
  const last67 = last((b) => b === 0x67)
  const lastRep = last((b) => b === 0xf2 || b === 0xf3)
  const mem = insn.operands.find((o) => o.kind === 'mem')
  const seg = insn.prefixes.seg
  const s = insn.string
  return order.map((b, i) => {
    if (isSeg(b)) {
      if (i !== lastSeg) return null
      if (mem && insn.mnemonic !== 'lea' && seg !== mem.defaultSeg) return 3
      if ((STR_SRC.has(s) || insn.mnemonic === 'xlatb') && seg !== 'ds' && !insn.prefixes.adsize) return 3
      return null
    }
    // 66 on a near indirect call/jmp: `dword ptr` would mean FAR to JWasm
    const nearInd = insn.opcode === 0xff && (insn.modrm.reg === 2 || insn.modrm.reg === 4)
    if (b === 0x66) return i === last66 && insn.usesOpsize && !nearInd ? 2 : null
    if (b === 0x67) return i === last67 && insn.usesAdsize ? 1 : null
    if (b === 0xf0) return order.indexOf(0xf0) === i ? 0 : null
    // rep
    if (i !== lastRep || !s || insn.prefixes.adsize) return null
    if (b === 0xf2 && s !== 'cmps' && s !== 'scas') return null
    return 0
  })
}

/**
 * @param {object} insn from decode()
 * @param {object} [opts]
 * @returns {{text: string, exact: boolean, prefixBytes: number[], comment: string|null}}
 */
export function formatInsn(insn, opts = {}) {
  if (insn.flow === 'invalid') return { text: dbText(insn.bytes), exact: true, prefixBytes: [], comment: null }
  const info = prefixInfo(insn)
  // peel everything up to the last prefix that is unexpressible or out of JWasm order
  let k = info.length
  while (k > 0 && info[k - 1] !== null && (k === info.length || info[k - 1] < info[k])) k--
  if (k > 0) {
    const src = new Uint8Array(insn.bytes.buffer, insn.bytes.byteOffset - insn.offset, insn.offset + insn.length)
    const rest = decode(src, insn.offset + k, { segBase: insn.segBase })
    const full = core(insn, opts, true)
    if (!rest || rest.flow === 'invalid' || rest.length !== insn.length - k) {
      return { text: dbText(insn.bytes), exact: true, prefixBytes: [], comment: full.text }
    }
    const r = core(rest, opts, false)
    return { text: r.text, exact: r.exact, prefixBytes: Array.from(insn.prefixes.order.slice(0, k)), comment: full.text }
  }
  const r = core(insn, opts, false)
  return { text: r.text, exact: r.exact, prefixBytes: [], comment: r.raw ? core(insn, opts, true).text : null }
}

/** Format with all prefixes expressible (or, if `semantic`, show them regardless). */
function core(insn, opts, semantic) {
  let exact = true
  const { mnemonic: mn, operands, prefixes, opcode: op, opcode2: op2, modrm } = insn
  const memOp = operands.find((o) => o.kind === 'mem')
  const regIs = (o, names) => o?.kind === 'reg' && names.includes(o.name)
  const raw = () => ({ text: dbText(insn.bytes), exact: true, raw: true })

  // instructions JWasm has no (exact) syntax for
  if (mn === 'salc') return semantic ? { text: 'salc', exact } : raw()
  if ((mn === 'aam' || mn === 'aad') && operands[0].value !== 10) return semantic ? { text: `${mn} ${hex(operands[0].value)}`, exact } : raw()
  if (op === 0x9a || op === 0xea) {
    const far = operands[0]
    const name = opts.operandText?.(insn, 0) ?? opts.farLabel?.(far.seg, far.off)
    if (name == null) return semantic ? { text: `${mn} far ptr ${hex(far.seg)}:${hex(far.off)}`, exact } : raw()
    return { text: `${mn} far ptr ${name}`, exact: exact && !prefixes.opsize }
  }

  const memText = (o, i) => {
    const lab = !o.base && !o.index ? opts.dataLabel?.(o.disp, insn, i) : null
    const ptr = insn.mnemonic === 'bound' || insn.mnemonic === 'lea' ? '' : SIZE_PTR[o.size] ?? ''
    const segp = o.seg && (semantic || o.seg !== o.defaultSeg) ? `${o.seg}:` : ''
    if (lab != null) return `${ptr}${segp}${lab}`
    if (!o.base && !o.index) {
      if (o.sib) exact = false
      if (o.addrSize === 32 && o.disp < 0x10000) exact = false // JWasm picks 16-bit addressing
      return `${ptr}${segp || 'ds:'}[${hex(o.disp)}]`
    }
    const parts = []
    if (o.base) parts.push(o.base)
    if (o.index) parts.push(o.addrSize === 32 ? `${o.index}*${o.scale}` : o.index)
    let s = parts.join('+')
    // Symbolic displacement (e.g. a struct field) assembling to the same value; not for
    // long-form small disp16, which needs the ZERO16 form below.
    const symDisp = o.addrSize === 16 && !(o.dispSize === 2 && o.disp < 0x80) && !(o.dispSize === 1 && o.disp === 0) ? opts.dispText?.(o, insn, i) : null
    if (symDisp != null) return `${ptr}${segp}[${s}+${symDisp}]`
    if (o.dispSize === 1) {
      s += o.disp < 0 ? `-${hex(-o.disp)}` : `+${hex(o.disp)}`
      if (o.disp === 0 && !(o.base === 'bp' && !o.index) && !(o.base === 'ebp' && !o.index)) exact = false
    } else if (o.dispSize === 2) {
      if (o.disp < 0x80 && opts.zeroSymbol) {
        // Long form of a small displacement (MASM emits it for a relocatable symbol): a
        // zero-valued symbol from an AT 0 segment forces disp16; the explicit default
        // segment stops JWasm deriving a CS: override from the symbol.
        s += `+offset ${opts.zeroSymbol}${o.disp ? `+${hex(o.disp)}` : ''}`
        return `${ptr}${segp || `${o.defaultSeg}:`}[${s}]`
      }
      s += `+${hex(o.disp)}`
      if (o.disp < 0x80) exact = false
    } else if (o.dispSize === 4) {
      const d = o.disp | 0
      s += d < 0 ? `-${hex(-d)}` : `+${hex(d)}`
      if (d >= -128 && d <= 127) exact = false
    }
    if (o.addrSize === 32 && o.sib) {
      if (!o.index && o.base !== 'esp') exact = false // JWasm drops a redundant SIB
      if (!o.index && o.scale !== 1) exact = false
      if (!o.base && o.scale === 1) exact = false // [reg*1+disp32] -> [reg+disp32]
      if (o.base === 'esp' && o.index) exact = false
    }
    return `${ptr}${segp}[${s}]`
  }

  const opText = (o, i) => {
    const ov = opts.operandText?.(insn, i)
    if (ov != null) return ov
    switch (o.kind) {
      case 'reg': return o.name
      case 'imm': return o.signExtended ? hex(signed(o.value, o.size)) : hex(o.value)
      case 'mem': return memText(o, i)
      case 'rel': {
        const lab = opts.label?.(o.target)
        if (lab != null) return lab
        const n = insn.length + o.disp
        return n < 0 ? `$-${hex(-n)}` : `$+${hex(n)}`
      }
      default: throw new Error(`cannot format operand kind ${o.kind}`)
    }
  }

  // ---- mnemonic + operand list
  let mnemonic = mn
  let ops = operands.map(opText)
  const pre = []
  if (prefixes.lock) pre.push('lock')
  if (prefixes.rep && (semantic || insn.string)) pre.push(prefixes.rep)

  if (insn.string && (prefixes.seg || prefixes.adsize) && (semantic || STR_SRC.has(insn.string))) {
    // explicit-operand string form carries the segment override (JWasm encodes it)
    const w = { b: 1, w: 2, d: 4 }[mn[mn.length - 1]]
    const a = prefixes.adsize ? 'e' : ''
    const src = `${SIZE_PTR[w]}${prefixes.seg ? prefixes.seg + ':' : ''}[${a}si]`
    const dst = `${SIZE_PTR[w]}es:[${a}di]`
    mnemonic = insn.string
    ops = {
      movs: [dst, src], cmps: [src, dst], lods: [src], outs: ['dx', src],
      stos: [dst], scas: [dst], ins: [dst, 'dx'],
    }[insn.string]
  } else if (mn === 'xlatb' && prefixes.seg) {
    mnemonic = 'xlat'
    ops = [`byte ptr ${prefixes.seg}:[${prefixes.adsize ? 'e' : ''}bx]`]
  } else if ((op === 0x84 || op === 0x85) && modrm.mod === 3) {
    ops = [ops[1], ops[0]] // JWasm puts the first register of `test r,r` in ModRM.reg
  } else if (mn === 'int3') {
    mnemonic = 'int'; ops = ['3']
  } else if ((mn === 'aam' || mn === 'aad') && operands[0].value === 10) {
    ops = []
  } else if (mn === 'push' && operands[0].kind === 'imm' && prefixes.opsize) {
    mnemonic = 'pushd'
  } else if (op === 0xe8) {
    ops = [`near ptr ${ops[0]}`]
  } else if (op === 0xe9 || (op === 0x0f && op2 >= 0x80 && op2 <= 0x8f)) {
    ops = [`near ptr ${ops[0]}`]
  } else if (op === 0xeb) {
    ops = [`short ${ops[0]}`]
  } else if (mn === 'loop' && prefixes.adsize) {
    mnemonic = 'loopd'
  } else if ((mn === 'loope' || mn === 'loopne') && prefixes.adsize) {
    exact = false
  }

  // ---- known alternative encodings JWasm would choose instead
  const o0 = operands[0]
  const o1 = operands[1]
  if (operands.some((o) => o.kind === 'rel') && prefixes.opsize) exact = false // rel32 in a USE16 segment
  if (modrm?.mod === 3 && op2 === null && DBIT_OPS.has(op)) exact = false
  if (op === 0x82) exact = false
  if ((op === 0x80 || op === 0x81) && regIs(o0, ['al', 'ax', 'eax'])) exact = false
  // A 16/32-bit immediate that would fit the sign-extended 8-bit form: `word ptr` forces it.
  const longImm = (idx) => {
    if (!opts.zeroSymbol) { exact = false; return }
    const o = operands[idx]
    ops[idx] = `${SIZE_PTR[o.size]}${ops[idx]}`
  }
  if (op === 0x81 || op === 0x69) { const k = o1?.kind === 'imm' ? 1 : 2; const v = signed(operands[k].value, o0.size); if (v >= -128 && v <= 127) longImm(k) }
  if (ACC_IMM.has(op)) { const v = signed(o1.value, o1.size); if (v >= -128 && v <= 127 && o1.size > 1) longImm(1) }
  if (op === 0x68 && o0.value < 0x80) exact = false
  if ((op === 0xf6 || op === 0xf7) && modrm.reg <= 1 && (modrm.reg === 1 || regIs(o0, ['al', 'ax', 'eax']))) exact = false
  if ((op === 0xc0 || op === 0xc1) && o1.value === 1) exact = false
  if ((op >= 0xc0 && op <= 0xc1) || (op >= 0xd0 && op <= 0xd3)) { if (modrm.reg === 6) exact = false }
  if (op === 0xcd && o0.value === 3) exact = false
  if ((op === 0xc6 || op === 0xc7) && modrm.mod === 3) exact = false
  if (op === 0x87 && modrm.mod === 3 && (regIs(o0, ['ax', 'eax']) || regIs(o1, ['ax', 'eax']))) exact = false
  if (op === 0xff && modrm.mod === 3 && (modrm.reg <= 1 || modrm.reg === 6)) exact = false
  if (op === 0x8f && modrm.mod === 3) exact = false
  if ((op === 0x88 || op === 0x89 || op === 0x8a || op === 0x8b) && memOp && !memOp.base && !memOp.index && !memOp.sib) {
    if (regIs(op <= 0x89 ? o1 : o0, ['al', 'ax', 'eax'])) exact = false // A0-A3 short form
  }
  if (op === 0xdc && modrm.mod === 3 && modrm.rm === 0) exact = false // `fop st(0),st` assembles as D8
  if (op === 0x0f && op2 >= 0x20 && op2 <= 0x26 && modrm.mod !== 3) exact = false

  const body = ops.length ? `${mnemonic} ${ops.join(', ')}` : mnemonic
  let text = pre.length ? `${pre.join(' ')} ${body}` : body
  if (semantic) {
    // show prefixes MASM can't attach anywhere
    const extra = []
    if (prefixes.seg && !memOp && !insn.string && mn !== 'xlatb') extra.push(`${prefixes.seg}:`)
    if (prefixes.opsize && !insn.usesOpsize) extra.push('o32')
    if (prefixes.adsize && !insn.usesAdsize && !insn.string) extra.push('a32')
    if (extra.length) text = `${extra.join(' ')} ${text}`
  }
  return { text, exact }
}
