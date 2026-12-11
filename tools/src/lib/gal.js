/**
 * Linear disassembler for `FRONTEND/SCRIPTS/*.GAL` and `INTRODAT/SCRIPTS/*.GAL` - the bytecode
 * run by GAL.RKO's VM. The decode tables below mirror the VM exactly; the reference is the
 * verified JS transcription `tools/src/game/gal/vm.js` (handler names are its function names)
 * and `asm/GAL.asm`. `tools/test/gal.test.js` cross-checks every slot of every table here
 * against the jump tables in GAL.RKO's own code bytes resolved through vm.js's `HANDLERS`.
 *
 * Execution model (what fixes instruction lengths):
 * - The VM never reads the file's first 6 bytes; process 0 starts at offset 6
 *   (LoadIndexedResourceFile). The 3 header words are kept as `header` for display only
 *   (word 0 is always 6; nothing in GAL.RKO reads any of them).
 * - The scheduler adds 3 to the cursor after every instruction (ProcessBobArrayEntries 0x453), so
 *   every instruction is 3 bytes, except CallNamed (`C_ name 00 x x`): the handler moves the
 *   cursor to the first NUL found scanning from instruction+2 (so an empty name runs on to the
 *   next NUL), then the +3 lands 3 bytes past that NUL. The name is the C string at
 *   instruction+1 (what CheckPublic gets).
 * - Six dispatch levels, each selecting with one nibble of the same 3 bytes `b0 b1 b2`:
 *   primary b0>>4, F b0&0Fh, FF b1>>4, FFF b1&0Fh, FFFF b2>>4, FFFFF b2&0Fh.
 * - Relative jumps/calls: target = instruction + 3 + signed word. Spawn: the new process's entry
 *   is the word stored at instruction + 3 + word.
 *
 * `parseGal` follows the static control flow (a plain linear walk from offset 6 desyncs in
 * several shipped scripts: spawn-entry words and dead code sit between routines);
 * `disassembleLinear` is the plain walk.
 */

const TRAP = 'GalOp_InvalidOpcodeTrap'

const hex = (v) => '0x' + v.toString(16)
const s16 = (v) => (v << 16) >> 16
const sl = (n) => `slot${n}`

/** operand view of one instruction, handed to each formatter */
function ctx(bytes, offset) {
  const b0 = bytes[offset]
  const b1 = bytes[offset + 1]
  const b2 = bytes[offset + 2]
  const w = b1 | (b2 << 8)
  return { offset, b0, b1, b2, w, r: b0 & 0x0f, n0: b1 & 0x0f, n1: b1 >> 4, n2: b2 & 0x0f, n3: b2 >> 4 }
}

const none = () => ({ operands: {}, text: '' })
const rel = (c) => {
  const target = c.offset + 3 + s16(c.w)
  return { operands: { displacement: s16(c.w), target }, text: `-> ${hex(target)}` }
}
const byteArg = (key) => (c) => ({ operands: { [key]: c.b2 }, text: `${key}=${c.b2}` })
const regArg = (c) => ({ operands: { slot: c.n2 }, text: sl(c.n2) })
const alu = (op) => (c) => ({
  operands: { dest: c.r, srcA: c.n1, srcB: c.n0 },
  text: `${sl(c.r)} = ${sl(c.n1)} ${op} ${sl(c.n0)}`,
})
const ffBin = (op) => (c) => ({
  operands: { dest: c.n0, srcA: c.n3, srcB: c.n2 },
  text: `${sl(c.n0)} = ${sl(c.n3)} ${op} ${sl(c.n2)}`,
})
const ffShift = (op) => (c) => ({
  operands: { dest: c.n0, src: c.n3, count: c.n2 },
  text: `${sl(c.n0)} = ${sl(c.n3)} ${op} ${c.n2}`,
})
/** the four operand-word nibbles as slot numbers, in the order the handler passes them */
const quad = (labels) => (c) => {
  const slots = [c.n1, c.n0, c.n3, c.n2]
  const operands = {}
  labels.forEach((l, i) => { operands[l] = slots[i] })
  return { operands, text: labels.map((l, i) => `${l}=${sl(slots[i])}`).join(' ') }
}

// Each table: 16 entries [vm handler name, formatter] or { table } for the next level.
const T_FFFFF = [
  ['GalOpFFFFF_SavePalette', none], [TRAP, none], ['GalOpFFFFF_SetBobDrawMode3', none], ['GalOpFFFFF_DrawOwnBobNow', none],
  ['GalOpFFFFF_Nop', none], ['GalOpFFFFF_Suspend', none], ['GalOpFFFFF_Return', none], ['GalOpFFFFF_SetBobDrawMode2', none],
  ['GalOpFFFFF_WaitFlip', none], ['GalOpFFFFF_SetBobDrawMode0', none], ['GalOpFFFFF_SetBobDrawMode1', none], ['GalOpFFFFF_RestartAnim', none],
  ['GalOpFFFFF_FreezeBob', none], ['GalOpFFFFF_UnfreezeBob', none], ['GalOpFFFFF_HideBob', none], ['GalOpFFFFF_EndProcess', none],
]

const T_FFFF = [
  [TRAP, none], ['GalOpFFFF_ShowSpriteReg', regArg], ['GalOpFFFF_ShowTextReg', regArg], ['GalOpFFFF_SetAnimFrame', regArg],
  ['GalOpFFFF_StampCtxImage', regArg], ['GalOpFFFF_FadeToPaletteReg', regArg],
  ['GalOpFFFF_SetDisplayMode', (c) => ({ operands: { value: c.n2 }, text: `value=${c.n2}` })],
  [TRAP, none], [TRAP, none], [TRAP, none], [TRAP, none], [TRAP, none], [TRAP, none], [TRAP, none], [TRAP, none],
  { table: T_FFFFF, select: (c) => c.n2 },
]

const T_FFF = [
  ['GalOpFFF_SetBobRowCopyMode', byteArg('value')],
  ['GalOpFFF_StoreCtxIndirect', (c) => ({ operands: { src: c.n3, offsetSlot: c.n2 }, text: `ctx[${sl(c.n2)}] = ${sl(c.n3)}` })],
  ['GalOpFFF_SetPaletteColourCount', byteArg('count')],
  ['GalOpFFF_SetTextColour', byteArg('colour')],
  ['GalOpFFF_Sleep', (c) => ({ operands: { ticks: c.b2 || 0x10000 }, text: `ticks=${c.b2 || 0x10000}` })],
  ['GalOpFFF_ShowSprite', byteArg('anim')],
  [TRAP, none], [TRAP, none], [TRAP, none],
  ['GalOpFFF_ResumeProcess', byteArg('process')],
  ['GalOpFFF_KillProcess', byteArg('process')],
  ['GalOpFFF_SetFrameDelay', byteArg('delay')],
  ['GalOpFFF_LoadCtxIndirect', (c) => ({ operands: { dest: c.n3, offsetSlot: c.n2 }, text: `${sl(c.n3)} = ctx[${sl(c.n2)}]` })],
  ['GalOpFFF_SetScrollOffset', byteArg('value')],
  ['GalOpFFF_SetTextMessage', (c) => ({ operands: { messageSlot: c.n3, offsetSlot: c.n2 }, text: `message[${sl(c.n3)}] = ctx+${sl(c.n2)}` })],
  { table: T_FFFF, select: (c) => c.n3 },
]

const T_FF = [
  [TRAP, none], [TRAP, none],
  ['GalOpFF_Xor', ffBin('^')], ['GalOpFF_And', ffBin('&')], ['GalOpFF_Or', ffBin('|')],
  ['GalOpFF_Shl', ffShift('<<')], ['GalOpFF_Shr', ffShift('>>')],
  ['GalOpFF_Neg', (c) => ({ operands: { dest: c.n0, src: c.n3 }, text: `${sl(c.n0)} = -${sl(c.n3)}` })],
  [TRAP, none], [TRAP, none], [TRAP, none], [TRAP, none], [TRAP, none], [TRAP, none], [TRAP, none],
  { table: T_FFF, select: (c) => c.n0 },
]

const T_F = [
  ['GalOpF_Jump', rel], ['GalOpF_Call', rel], ['GalOpF_JumpIfEqual', rel], ['GalOpF_JumpIfLess', rel],
  ['GalOpF_JumpIfGreater', rel],
  ['GalOpF_Spawn', (c) => ({ operands: { tableOffset: c.offset + 3 + c.w }, text: `entry = word[${hex((c.offset + 3 + c.w) & 0xffff)}]` })],
  ['GalOpF_SetDrawPriority', (c) => ({ operands: { id: c.b1, position: c.b2 }, text: `id=${c.b1} pos=${c.b2}` })],
  ['GalOpF_JumpIfNotEqual', rel],
  ['GalOpF_FadeToPalette', (c) => ({ operands: { value: c.w }, text: hex(c.w) })],
  ['GalOpF_ShowText', (c) => ({ operands: { message: c.w }, text: `message=${c.w}` })],
  ['GalOpF_SetScrollWorld', quad(['negX', 'negY', 'w', 'h'])],
  ['GalOpF_SetMouseBox', quad(['xMax', 'xMin', 'yMax', 'yMin'])],
  ['GalOpF_CopyBackgroundRect', quad(['ax', 'bx', 'cx', 'dx'])],
  ['GalOpF_DrawChar', quad(['ax', 'bx', 'dx', 'cx'])],
  [TRAP, none],
  { table: T_FF, select: (c) => c.n1 },
]

const T_PRIMARY = [
  ['GalOp_LoadCtx', (c) => ({ operands: { dest: c.r, ctxOffset: c.w }, text: `${sl(c.r)} = ctx[${hex(c.w)}]` })],
  ['GalOp_StoreCtx', (c) => ({ operands: { src: c.r, ctxOffset: c.w }, text: `ctx[${hex(c.w)}] = ${sl(c.r)}` })],
  ['GalOp_Nop', none],
  ['GalOp_LoadImm', (c) => ({ operands: { dest: c.r, value: c.w }, text: `${sl(c.r)} = ${hex(c.w)}` })],
  ['GalOp_CmpReg', (c) => ({ operands: { a: c.r, b: c.n1 }, text: `${sl(c.r)} ? ${sl(c.n1)}` })],
  ['GalOp_Add', alu('+')], ['GalOp_Sub', alu('-')],
  ['GalOp_CmpImm', (c) => ({ operands: { a: c.r, value: s16(c.w) }, text: `${sl(c.r)} ? ${s16(c.w)}` })],
  ['GalOp_NoYield', none], ['GalOp_Yield', none],
  ['GalOp_Mul', alu('*')], ['GalOp_Div', alu('/')],
  ['GalOp_CallNamed', null], // variable length, decoded separately
  [TRAP, none], [TRAP, none],
  { table: T_F, select: (c) => c.r },
]

/** The decode tables, outermost first (primary, F, FF, FFF, FFFF, FFFFF), for cross-checking. */
export const GAL_TABLES = [T_PRIMARY, T_F, T_FF, T_FFF, T_FFFF, T_FFFFF].map((t) =>
  t.map((e) => (Array.isArray(e) ? e[0] : 'dispatch'))
)

/** strips the `GalOp_` / `GalOpF_` / ... prefix */
const shortName = (handler) => handler.replace(/^GalOp[F]*_/, '')

/**
 * Decodes the instruction at `offset`. Returns null if it doesn't fit before `end`
 * (an instruction straddling the end).
 */
export function decodeInstruction(bytes, offset, end = bytes.length) {
  if (offset + 3 > end) return null
  const c = ctx(bytes, offset)

  if (c.b0 >> 4 === 0xc) {
    // GalOp_CallNamed 0x7B6: name = C string at +1; cursor = first NUL from +2; then +3
    let nul = offset + 2
    while (nul < end && bytes[nul] !== 0) nul++
    let nameEnd = offset + 1
    while (nameEnd < end && bytes[nameEnd] !== 0) nameEnd++
    const length = nul + 3 - offset
    if (offset + length > end) return null
    const name = String.fromCharCode(...bytes.subarray(offset + 1, nameEnd))
    return {
      offset,
      length,
      level: 1,
      handler: 'GalOp_CallNamed',
      mnemonic: 'CallNamed',
      raw: bytes.slice(offset, offset + length),
      operands: { name },
      text: `CallNamed "${name}"`,
    }
  }

  let table = T_PRIMARY
  let entry = table[c.b0 >> 4]
  let level = 1
  while (!Array.isArray(entry)) {
    table = entry.table
    entry = table[entry.select(c)]
    level++
  }
  const [handler, fmt] = entry
  const { operands, text } = fmt(c)
  const mnemonic = shortName(handler)
  return {
    offset,
    length: 3,
    level,
    handler,
    mnemonic,
    raw: bytes.slice(offset, offset + 3),
    operands,
    text: text ? `${mnemonic} ${text}` : mnemonic,
  }
}

/** File offset where the VM starts process 0 (LoadIndexedResourceFile: buffer + 6). */
export const GAL_CODE_START = 6

/** handlers after which execution does not continue with the next instruction */
const NO_FALLTHROUGH = new Set(['GalOpF_Jump', 'GalOpFFFFF_Return', 'GalOpFFFFF_EndProcess'])

/**
 * Follows the script's static control flow from offset 6: fall-through, relative jumps/branches/
 * calls, and spawn entries (the word a spawn reads is a fixed script location and scripts never
 * write to their own buffer, so every reachable instruction is found). Returns the reachable
 * instructions in offset order; bytes not covered by them are data (or dead code).
 *
 * @param {Uint8Array} bytes
 * @returns {{header: (number|null)[], instructions: object[], data: {start: number, end: number}[],
 *   jumpTargets: number[], spawnEntries: number[], problems: string[]}}
 *   `problems` lists anything that makes the static picture inconsistent (an instruction running
 *   past the end of the file, a target outside it, two reachable instructions overlapping).
 */
export function parseGal(bytes) {
  const header = [0, 2, 4].map((o) => (o + 1 < bytes.length ? bytes[o] | (bytes[o + 1] << 8) : null))
  const byOffset = new Map()
  const jumpTargets = new Set()
  const spawnEntries = new Set()
  const problems = []
  const work = [GAL_CODE_START]
  while (work.length) {
    let off = work.pop()
    while (!byOffset.has(off)) {
      if (off < 0 || off >= bytes.length) {
        problems.push(`flow reaches ${hex(off)}, outside the file`)
        break
      }
      const insn = decodeInstruction(bytes, off)
      if (!insn) {
        problems.push(`instruction at ${hex(off)} runs past the end of the file`)
        break
      }
      byOffset.set(off, insn)
      if (insn.operands.target !== undefined) {
        jumpTargets.add(insn.operands.target)
        work.push(insn.operands.target)
      }
      if (insn.handler === 'GalOpF_Spawn') {
        const t = insn.operands.tableOffset & 0xffff
        if (t + 1 < bytes.length) {
          const entry = bytes[t] | (bytes[t + 1] << 8)
          insn.operands.entry = entry
          insn.text += ` (${hex(entry)})`
          spawnEntries.add(entry)
          work.push(entry)
        } else {
          problems.push(`spawn at ${hex(off)} reads its entry outside the file`)
        }
      }
      if (NO_FALLTHROUGH.has(insn.handler)) break
      off += insn.length
    }
  }
  const instructions = [...byOffset.values()].sort((a, b) => a.offset - b.offset)
  const data = []
  let pos = GAL_CODE_START
  for (const insn of instructions) {
    if (insn.offset < pos) problems.push(`instructions overlap at ${hex(insn.offset)}`)
    else if (insn.offset > pos) data.push({ start: pos, end: insn.offset })
    pos = Math.max(pos, insn.offset + insn.length)
  }
  if (pos < bytes.length) data.push({ start: pos, end: bytes.length })
  return {
    header,
    instructions,
    data,
    jumpTargets: [...jumpTargets].sort((a, b) => a - b),
    spawnEntries: [...spawnEntries].sort((a, b) => a - b),
    problems,
  }
}

/** Plain linear decode of [start, end) (no flow analysis); stops before a straddling instruction. */
export function disassembleLinear(bytes, start = GAL_CODE_START, end = bytes.length) {
  const instructions = []
  let off = start
  while (off < end) {
    const insn = decodeInstruction(bytes, off, end)
    if (!insn) break
    instructions.push(insn)
    off += insn.length
  }
  return { instructions, trailingBytes: bytes.slice(off, end) }
}
