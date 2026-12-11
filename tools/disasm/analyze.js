/**
 * Code discovery for one blob (a .RKO code blob or L2.EXE's load image): recursive
 * traversal from known entry points, using the x86 decoder.
 *
 * Classification here only affects readability, never correctness: the emitter
 * verifies every instruction against JWasm and falls back to `db` for anything that
 * doesn't re-encode identically, so a mistake here costs a readable line, not a
 * byte. Getting it complete and right is Phase B of
 * docs/lemmings_2_toolchain_and_decompilation_plan.md.
 */
import { decode } from '../src/lib/x86/decode.js'

/** Flows after which execution does not fall through to the next instruction. */
const NO_FALLTHROUGH = new Set(['jmp', 'ret', 'retf', 'iret', 'jmp-indirect', 'jmp-far', 'halt', 'invalid'])

/**
 * @param {Uint8Array} blob
 * @param {{ offset: number, kind: 'entry'|'call'|'jump' }[]} entries
 * @param {{ dataRanges?: [number, number][], noReturn?: Set<number>, endsFlow?: Set<number>, farTarget?: (insn) => number|null }} opts
 *   dataRanges: [start, end) never decoded as code; noReturn: call targets that never return;
 *   endsFlow: instruction offsets after which execution never falls through (e.g. INT 21h/4Ch);
 *   farTarget: resolves a direct far call/jump into this same blob (from relocation records) to its offset
 * @returns {{ insns: Map<number, object>, owner: Int32Array, callTargets: Set<number>, jumpTargets: Set<number>, conflicts: number[] }}
 *   owner[i] = start offset of the instruction covering byte i, or -1.
 */
export function discoverCode(blob, entries, opts = {}) {
  const owner = new Int32Array(blob.length).fill(-1)
  const isData = new Uint8Array(blob.length)
  for (const [a, b] of opts.dataRanges ?? []) isData.fill(1, Math.max(0, a), Math.min(blob.length, b))

  const insns = new Map()
  const callTargets = new Set()
  const jumpTargets = new Set()
  const conflicts = []
  const work = []
  for (const e of entries) {
    if (e.offset >= 0 && e.offset < blob.length) {
      work.push(e.offset)
      ;(e.kind === 'jump' ? jumpTargets : callTargets).add(e.offset)
    }
  }

  while (work.length) {
    let pc = work.pop()
    while (pc >= 0 && pc < blob.length) {
      if (insns.has(pc)) break // already traced from here
      if (owner[pc] !== -1 || isData[pc]) {
        conflicts.push(pc) // lands inside another instruction or declared data
        break
      }
      const insn = decode(blob, pc)
      if (!insn || insn.flow === 'invalid') break
      let clash = false
      for (let i = pc; i < pc + insn.length; i++) if (owner[i] !== -1 || isData[i]) clash = true
      if (clash) {
        conflicts.push(pc)
        break
      }
      for (let i = pc; i < pc + insn.length; i++) owner[i] = pc
      insns.set(pc, insn)

      if (insn.target !== undefined && insn.target >= 0 && insn.target < blob.length) {
        if (insn.flow === 'call') callTargets.add(insn.target)
        else jumpTargets.add(insn.target)
        work.push(insn.target)
      }
      if ((insn.flow === 'call-far' || insn.flow === 'jmp-far') && opts.farTarget) {
        const t = opts.farTarget(insn)
        if (t !== null && t !== undefined && t >= 0 && t < blob.length) {
          ;(insn.flow === 'call-far' ? callTargets : jumpTargets).add(t)
          work.push(t)
        }
      }
      if (NO_FALLTHROUGH.has(insn.flow) || opts.endsFlow?.has(pc)) break
      if (insn.flow === 'call' && opts.noReturn?.has(insn.target)) break
      pc += insn.length
    }
  }
  return { insns, owner, callTargets, jumpTargets, conflicts }
}
