/**
 * The .GAL script VM of GAL.RKO (asm/GAL.asm), transcribed one routine per original routine -
 * Phase D, faithful first. Every handler of all six opcode tables, the scheduler and the
 * process/BOB lifecycle. Code offsets of the original are in the comments.
 *
 * Calling convention of the handlers: `(w, r)` with `r = { bp, si, es }` - BP = the process
 * record (absolute shared offset), SI = script cursor as the original has it on entry (cursor+1
 * for the primary/F tables, cursor+2 for FF/FFF, cursor+3 for FFFF/FFFFF), ES = script segment.
 * All values are 16-bit; signed compares/arithmetic use s16, results are masked to 16 bits.
 *
 * Dispatch reads the jump tables and the nibble XLAT table from GAL's own code bytes and maps
 * each handler offset to its JS function (`HANDLERS`), so an opcode lands where the original
 * would land, table quirks included.
 *
 * External routines (other modules, not-transcribed GAL routines, BIOS/DOS/mouse interrupts)
 * go through `w.call(name, regs)` - see README.md for the list.
 *
 * CX: `w.cx` is the CPU's CX register as GAL's code leaves it. Only one consumer needs it -
 * GalOpFFF_SetTextColour passes it on to DrawTextString unset (CL = LastKeyAscii from the
 * scheduler, CH from whatever ran before) - but to know it there, every writer is modelled:
 * each handler, the scheduler (0x457 sets CL), StoreInputStateInContext (mouse x / 2), gal's
 * setup (LoadIndexedResourceFile: 0FA0h), and the externals through `extCx`: an ext that
 * changes CX returns its leftover `cx`; one that returns none leaves CX as it was (the
 * interrupts, the kernel/mouse models and the test stubs). See README.md "CX".
 */
import { P, B, WP, GAL_CODE, s16, u16 } from './world.js'

export class GalDivideError extends Error {}
export class GalHang extends Error {}

/** CX after an external call: the leftover the ext reports, else unchanged */
function extCx(w, res) { if (res && res.cx !== undefined) w.cx = u16(res.cx) }
const setCx = (w, v) => { w.cx = u16(v) }
const setCl = (w, v) => { w.cx = (w.cx & 0xff00) | (v & 0xff) }

const slotOff = (bp, n) => (bp + 3 + 2 * n) & 0xffff
const getSlot = (w, bp, n) => w.rd16(slotOff(bp, n))
const setSlot = (w, bp, n, v) => w.wr16(slotOff(bp, n), v)

/** tri-state compare of two words as signed (jl / jg), 0x6B2-0x6C6 and 0x734-0x748 */
function storeCompare(w, bp, a, b) {
  const x = s16(a)
  const y = s16(b)
  w.wr8(bp + P.cmpResult, x < y ? 1 : x > y ? 2 : 0)
}

// ------------------------------------------------------------------ dispatch

/** ExecuteGalOpcode 0x5FE: fetch the opcode at the cursor and jump through GalOpcodeTable. */
export function ExecuteGalOpcode(w, bp) {
  const es = w.rd16(w.at.ScriptBufferSeg) // 0x5FE
  let si = w.rd16(bp + P.cursor) // 0x604
  const al = w.frd8(es, si)
  si = u16(si + 1)
  const idx = w.cs8(GAL_CODE.GalOpcodeNibbleXlat + al) // xlat 0x60E
  return jumpTable(w, GAL_CODE.GalOpcodeTable + idx, { bp, si, es }) // 0x614-0x618
}

function jumpTable(w, entryOff, r) {
  const target = w.cs16(entryOff)
  if (w.onHandler) w.onHandler(target) // optional trace hook (coverage)
  const fn = HANDLERS.get(target)
  if (!fn) throw new Error(`GAL: no transcription for handler ${target.toString(16)} (table entry ${entryOff.toString(16)})`)
  return fn(w, r)
}

/** GalOp_DispatchF 0x7E1: low nibble of the opcode. */
function GalOp_DispatchF(w, r) {
  const al = (w.frd8(r.es, r.si - 1) & 0x0f) << 1
  return jumpTable(w, GAL_CODE.GalOpTableF + al, r)
}

/** GalOpF_DispatchFF 0xABB: high nibble of the 2nd byte (XLAT). */
function GalOpF_DispatchFF(w, r) {
  const al = w.frd8(r.es, r.si)
  r.si = u16(r.si + 1)
  return jumpTable(w, GAL_CODE.GalOpTableFF + w.cs8(GAL_CODE.GalOpcodeNibbleXlat + al), r)
}

/** GalOpFF_DispatchFFF 0xC07: low nibble of the 2nd byte. */
function GalOpFF_DispatchFFF(w, r) {
  const al = (w.frd8(r.es, r.si - 1) & 0x0f) << 1
  return jumpTable(w, GAL_CODE.GalOpTableFFF + al, r)
}

/** GalOpFFF_DispatchFFFF 0xDAB: high nibble of the 3rd byte (XLAT). */
function GalOpFFF_DispatchFFFF(w, r) {
  const al = w.frd8(r.es, r.si)
  r.si = u16(r.si + 1)
  return jumpTable(w, GAL_CODE.GalOpTableFFFF + w.cs8(GAL_CODE.GalOpcodeNibbleXlat + al), r)
}

/** GalOpFFFF_DispatchFFFFF 0xEEF: low nibble of the 3rd byte. */
function GalOpFFFF_DispatchFFFFF(w, r) {
  const al = (w.frd8(r.es, r.si - 1) & 0x0f) << 1
  return jumpTable(w, GAL_CODE.GalOpTableFFFFF + al, r)
}

/**
 * GalOp_InvalidOpcodeTrap 0xFF6: SetAttributeRegister(BX = 0411h) - red overscan border - and
 * return; the instruction is skipped like any other (the caller still adds 3).
 */
function GalOp_InvalidOpcodeTrap(w) {
  extCx(w, w.call('SetAttributeRegister', { bx: 0x0411 })) // saves AX/DX/ES, CX untouched
}

// ------------------------------------------------------------------ primary table (0x61B)

/** GalOp_LoadCtx 0x63B (0r w): slot[r] = word ctx[w]. */
function GalOp_LoadCtx(w, { bp, si, es }) {
  const r = w.frd16(es, si - 1) & 0x0f // word read, masked (0x63B)
  const cx = w.frd16(es, si)
  const cseg = w.rd16(w.at.GalContextSeg)
  const coff = u16(w.rd16(w.at.GalContextOff) + cx)
  const v = w.frd16(cseg, coff)
  setSlot(w, bp, r, v)
  setCx(w, v) // 0x652: CX = the word loaded
}

/** GalOp_StoreCtx 0x659 (1r w): word ctx[w] = slot[r]. */
function GalOp_StoreCtx(w, { bp, si, es }) {
  const cx = w.frd16(es, si)
  const cseg = w.rd16(w.at.GalContextSeg)
  const bx = u16(w.rd16(w.at.GalContextOff) + cx)
  const r = w.frd16(es, si - 1) & 0x0f // 0x66E
  const v = getSlot(w, bp, r)
  w.fwr16(cseg, bx, v)
  setCx(w, v) // 0x67A
}

/** GalOp_Nop 0x681 (2_). */
function GalOp_Nop() {}

/** GalOp_LoadImm 0x682 (3r w): slot[r] = w. */
function GalOp_LoadImm(w, { bp, si, es }) {
  const v = w.frd16(es, si)
  setSlot(w, bp, w.frd16(es, si - 1) & 0x0f, v)
  setCx(w, v) // 0x68B
}

/** GalOp_CmpReg 0x692 (4r b1 b2): slot[r] ? slot[b1 >> 4], signed. */
function GalOp_CmpReg(w, { bp, si, es }) {
  const r = w.frd8(es, si - 1) & 0x0f
  const n = w.frd8(es, si) >> 4
  setCl(w, 4) // 0x6A0: mov cl,4 (CH kept)
  storeCompare(w, bp, getSlot(w, bp, r), getSlot(w, bp, n))
}

function aluOperands(w, { si, es }) {
  return { d: w.frd8(es, si - 1) & 0x0f, b1: w.frd8(es, si) }
}

/** GalOp_Add 0x6C7 (5r b1): slot[r] = slot[b1>>4] + slot[b1&0Fh]. */
function GalOp_Add(w, r) {
  const { d, b1 } = aluOperands(w, r)
  const v = getSlot(w, r.bp, b1 >> 4) + getSlot(w, r.bp, b1 & 0x0f)
  setSlot(w, r.bp, d, v)
  setCx(w, v) // 0x6E9: the sum is formed in CX
}

/** GalOp_Sub 0x6F4 (6r b1): slot[r] = slot[b1>>4] - slot[b1&0Fh]. */
function GalOp_Sub(w, r) {
  const { d, b1 } = aluOperands(w, r)
  const v = getSlot(w, r.bp, b1 >> 4) - getSlot(w, r.bp, b1 & 0x0f)
  setSlot(w, r.bp, d, v)
  setCx(w, v) // 0x716: the difference is formed in CX
}

/** GalOp_CmpImm 0x721 (7r w): slot[r] ? w, signed. */
function GalOp_CmpImm(w, { bp, si, es }) {
  const r = w.frd8(es, si - 1) & 0x0f
  storeCompare(w, bp, getSlot(w, bp, r), w.frd16(es, si))
}

/** GalOp_NoYield 0x749 (8_): NoYield = 1, the scheduler re-runs this process at once. */
function GalOp_NoYield(w) { w.wr8(w.at.NoYield, 1) }

/** GalOp_Yield 0x74F (9_): NoYield = 0. */
function GalOp_Yield(w) { w.wr8(w.at.NoYield, 0) }

/** GalOp_Mul 0x755 (Ar b1): slot[r] = low word of IMUL slot[b1>>4] * slot[b1&0Fh]. */
function GalOp_Mul(w, r) {
  const { d, b1 } = aluOperands(w, r)
  setSlot(w, r.bp, d, Math.imul(s16(getSlot(w, r.bp, b1 >> 4)), s16(getSlot(w, r.bp, b1 & 0x0f))))
  setCx(w, d) // 0x755-0x75B / 0x76E: CX = destination register number
}

/** GalOp_Div 0x785 (Br b1): slot[r] = CWD/IDIV quotient; /0 and -32768/-1 raise INT 0 (no check). */
function GalOp_Div(w, r) {
  const { d, b1 } = aluOperands(w, r)
  const a = s16(getSlot(w, r.bp, b1 >> 4))
  const b = s16(getSlot(w, r.bp, b1 & 0x0f))
  if (b === 0) throw new GalDivideError('GalOp_Div: divide by zero (INT 0 at 0x7AB)')
  const q = Math.trunc(a / b)
  if (q > 0x7fff || q < -0x8000) throw new GalDivideError('GalOp_Div: quotient overflow (INT 0 at 0x7AB)')
  setSlot(w, r.bp, d, q)
  setCx(w, d) // 0x785-0x78B / 0x79E: CX = destination register number
}

/**
 * GalOp_CallNamed 0x7B6 (C_ "name" 00 x x): CheckPublic(DS:SI = the name at cursor+1); if found,
 * CALL FAR [ES:DI] with DS:SI = context. Then the cursor = the first NUL found scanning from
 * cursor+2 (0x7D6: INC before the first test, so an empty name skips to the next NUL).
 * Registers after it: ES, SI, BP, DS are popped back (0x7D2-0x7D5); CX = the callee's leftover,
 * or CheckPublic's where the callee leaves CX alone (CheckPublic: 0 when not found, else
 * PublicsCount - record index) - kept in w.cx. AX, BX, DX, DI and the flags it leaves are dead:
 * the scan's CMP sets the flags, SyncProcessPositionToBob loads DI, the scheduler's 0x457 CL and
 * ExecuteGalOpcode BX/AL/SI/ES before any read, and no handler reads AH or DX before writing
 * them; at the end of a pass StoreInputStateInContext writes AX-DX, DI, ES (README "CX").
 * `w.onCallNamed(cx)` (optional, tests): the CX at 0x7D2.
 */
function GalOp_CallNamed(w, { bp, si, es }) {
  const found = w.call('CheckPublic', { ds: es, si }) // 0x7BF
  extCx(w, found)
  if (!found.cf) {
    const target = { ip: w.frd16(found.es, found.di), cs: w.frd16(found.es, found.di + 2) }
    // 0x7C7-0x7CB: DS is loaded first, so the offset is read from the CONTEXT segment at the
    // shared offset of GalContextOff - right only because the context block lives in the
    // shared segment (L2.RKO passes DS:GALData)
    const ds = w.rd16(w.at.GalContextSeg)
    extCx(w, w.call('CallFar', { ...target, ds, si: w.frd16(ds, w.at.GalContextOff), cx: w.cx })) // 0x7CF: the callee's CX
  }
  w.onCallNamed?.(w.cx)
  do si = u16(si + 1); while (w.frd8(es, si) !== 0) // 0x7D6-0x7DB
  w.wr16(bp + P.cursor, si)
}

// ------------------------------------------------------------------ table F (0x7F3)

/** GalOpF_Jump 0x813 (F0 w): cursor += w. */
function GalOpF_Jump(w, { bp, si, es }) {
  w.wr16(bp + P.cursor, w.rd16(bp + P.cursor) + w.frd16(es, si))
}

/**
 * GalOpF_Call 0x81A (F1 w): push the instruction's address into the highest free (zero) call
 * stack word (indices 4..0), then cursor += w. Full stack -> trap, no jump. A call at script
 * offset 0 pushes 0, which reads as a free slot.
 */
function GalOpF_Call(w, r) {
  const { bp, es } = r
  for (let cx = 0x0a; cx !== 0; cx = u16(cx - 2)) { // dec cx / loop (0x82C-0x82D)
    const di = cx - 2
    setCx(w, cx)
    if (w.rd16(bp + 0x27 + di) === 0) {
      const si = u16(r.si - 1) // 0x832
      w.wr16(bp + 0x27 + di, si)
      w.wr16(bp + P.cursor, w.rd16(bp + P.cursor) + w.frd16(es, si + 1))
      return
    }
  }
  setCx(w, 0)
  GalOp_InvalidOpcodeTrap(w) // 0x82F
}

function condJump(w, { bp, si, es }, taken) {
  if (taken) w.wr16(bp + P.cursor, w.rd16(bp + P.cursor) + w.frd16(es, si))
}
/** GalOpF_JumpIfEqual 0x83E (F2 w). */
function GalOpF_JumpIfEqual(w, r) { condJump(w, r, w.rd8(r.bp + P.cmpResult) === 0) }
/** GalOpF_JumpIfNotEqual 0x84B (F7 w). */
function GalOpF_JumpIfNotEqual(w, r) { condJump(w, r, w.rd8(r.bp + P.cmpResult) !== 0) }
/** GalOpF_JumpIfLess 0x858 (F3 w). */
function GalOpF_JumpIfLess(w, r) { condJump(w, r, w.rd8(r.bp + P.cmpResult) === 1) }
/** GalOpF_JumpIfGreater 0x865 (F4 w). */
function GalOpF_JumpIfGreater(w, r) { condJump(w, r, w.rd8(r.bp + P.cmpResult) === 2) }

/**
 * GalOpF_Spawn 0x872 (F5 w): first record after this one with state 0 gets id = own id + k,
 * state 4, cursor = ScriptBuffer offset + word[script: cursor + 3 + w]. Gives up (trap) when
 * the id counter reaches 1Fh (tested after the state check, 16-bit counter).
 */
function GalOpF_Spawn(w, { bp, si, es }) {
  let bx = bp
  let ax = w.rd8(bp + P.id)
  for (;;) {
    ax = u16(ax + 1)
    bx = u16(bx + P.SIZE)
    if (w.rd8(bx + P.state) === 0) break
    if (ax === 0x1f) { GalOp_InvalidOpcodeTrap(w); return }
  }
  w.wr8(bx + P.id, ax)
  w.wr8(bx + P.state, 4)
  const di = u16(w.frd16(es, si) + w.rd16(bp + P.cursor) + 3) // 0x893-0x899
  const cx = u16(w.rd16(w.at.ScriptBufferOff) + w.frd16(es, di)) // 0x89C-0x8A0
  w.wr16(bx + P.cursor, cx)
  setCx(w, cx)
}

/**
 * GalOpF_SetDrawPriority 0x8A7 (F6 id pos): remove id from the first 32 list bytes (if absent,
 * byte 20h of the list is overwritten with 0FFh: the loop leaves DI one past), insert at pos,
 * shifting up to and including the next 0FFh one place; then BobArray[current].owner = own id.
 */
function GalOpF_SetDrawPriority(w, { bp, si, es }) {
  const al = w.frd8(es, si)
  const bl = w.frd8(es, si + 1)
  const list = w.at.IdPriorityList
  let di = list
  let cx = 0x20
  for (; cx !== 0; cx--) { // 0x8B8-0x8BD
    if (w.rd8(di) === al) break
    di = u16(di + 1)
  }
  setCx(w, cx) // found at index i: 20h - i; absent: 0
  w.wr8(di, 0xff) // 0x8BF
  di = u16(list + bl)
  if (w.rd8(di) === 0xff) {
    w.wr8(di, al)
  } else {
    const s = di
    do di = u16(di + 1); while (w.rd8(di) !== 0xff) // 0x8D2-0x8D6
    for (let cx = u16(di - s + 1); cx !== 0; cx = u16(cx - 1)) { // 0x8DD-0x8E5
      const bx = u16(cx - 1)
      w.wr8(s + bx + 1, w.rd8(s + bx))
    }
    setCx(w, 0)
    w.wr8(s, al)
  }
  w.wr8(w.rd16(w.at.CurrentBobEntryPtr) + B.owner, w.rd8(bp + P.id)) // 0x8E9-0x8F0
}

/** GalOpF_FadeToPalette 0x8F3 (F8 w): BOB visible 1, kind 3, byte +5 = 40h, +3 = w. */
function GalOpF_FadeToPalette(w, { si, es }) {
  const ax = w.frd16(es, si)
  const b = w.rd16(w.at.CurrentBobEntryPtr)
  w.wr8(b + B.visible, 1)
  w.wr8(b + B.kind, 3)
  w.wr8(b + B.y, 0x40)
  w.wr16(b + B.x, ax)
}

function showText(w, bp, ax) {
  const b = w.rd16(w.at.CurrentBobEntryPtr)
  w.wr16(b + B.frame, 0)
  w.wr16(b + B.count, 0)
  w.wr16(b + B.anim, 0)
  w.wr16(b + B.spare, 0)
  w.wr8(b + B.visible, 1)
  w.wr8(b + B.kind, 1)
  w.wr16(b + B.frame, ax)
  w.wr16(b + B.count, u16(bp + P.slot0)) // lea ax,[bp+3]
}

/** GalOpF_ShowText 0x90A (F9 w): BOB becomes text message w; +0Ah = the slot array. */
function GalOpF_ShowText(w, { bp, si, es }) { showText(w, bp, w.frd16(es, si)) }

/** nibble k (0 = low nibble of byte 1 .. 3 = high nibble of byte 2) of the operand word */
const nib = (ax, k) => (ax >> (4 * k)) & 0x0f

/**
 * GalOpF_SetScrollWorld 0x937 (FA w): WorldOpenParams2 bmpX = -slot[n1], bmpY = -slot[n0],
 * w = slot[n3], h = slot[n2]; BOBWorldOpen(AX = 2, BX = GalBobSystem, CX = [15A6h], SI = params).
 */
function GalOpF_SetScrollWorld(w, { bp, si, es }) {
  const ax = w.frd16(es, si)
  const p = w.at.WorldOpenParams2
  w.wr16(p + WP.bmpX, -getSlot(w, bp, nib(ax, 1)))
  w.wr16(p + WP.bmpY, -getSlot(w, bp, nib(ax, 0)))
  w.wr16(p + WP.w, getSlot(w, bp, nib(ax, 3)))
  w.wr16(p + WP.h, getSlot(w, bp, nib(ax, 2)))
  setCx(w, w.rd16(w.at.WorldHandle2)) // 0x99B
  extCx(w, w.call('BOBWorldOpen', { ax: 2, bx: w.at.GalBobSystem, cx: w.cx, si: p })) // 0x99F
}

/**
 * GalOpF_SetMouseBox 0x9A7 (FB w): INT 33h AX=7 (CX = 2*slot[n0], DX = slot[n1]), AX=8
 * (CX = 2*slot[n2], DX = slot[n3]), AX=4 (centre, unsigned (a-b)>>1 + b, not doubled).
 */
function GalOpF_SetMouseBox(w, { bp, si, es }) {
  const ax = w.frd16(es, si)
  let dx = getSlot(w, bp, nib(ax, 1))
  let cx = getSlot(w, bp, nib(ax, 0))
  const x = u16((u16(cx - dx) >> 1) + dx)
  w.call('int33', { ax: 7, cx: u16(cx << 1), dx })
  dx = getSlot(w, bp, nib(ax, 3))
  cx = getSlot(w, bp, nib(ax, 2))
  const y = u16((u16(cx - dx) >> 1) + dx)
  w.call('int33', { ax: 8, cx: u16(cx << 1), dx })
  setCx(w, x) // 0xA06: pop cx; INT 33h AX=4 keeps it
  w.call('int33', { ax: 4, cx: x, dx: y })
}

/** GalOpF_CopyBackgroundRect 0xA0F (FC w): CopyBackgroundRect(AX = slot[n1], BX = slot[n0], CX = slot[n3], DX = slot[n2]). */
function GalOpF_CopyBackgroundRect(w, { bp, si, es }) {
  const ax = w.frd16(es, si)
  setCx(w, getSlot(w, bp, nib(ax, 3))) // 0xA4F: xchg cx,dx
  extCx(w, w.call('CopyBackgroundRect', {
    ax: getSlot(w, bp, nib(ax, 1)), bx: getSlot(w, bp, nib(ax, 0)), cx: w.cx, dx: getSlot(w, bp, nib(ax, 2)),
  }))
}

/**
 * GalOpF_DrawChar 0xA5F (FD w): GalCharTextCommand +1 = slot[n1], +3 = slot[n0], +5 = slot[n3],
 * +9 = low byte of slot[n2]; DrawTextString(ES:SI = DS:GalCharTextCommand, AX/BX/CX/DX).
 */
function GalOpF_DrawChar(w, { bp, si, es }) {
  const ax = w.frd16(es, si)
  const a = getSlot(w, bp, nib(ax, 1))
  const b = getSlot(w, bp, nib(ax, 0))
  const d = getSlot(w, bp, nib(ax, 3))
  const c = getSlot(w, bp, nib(ax, 2))
  const cmd = w.at.GalCharTextCommand
  w.wr16(cmd + 1, a)
  w.wr16(cmd + 3, b)
  w.wr16(cmd + 5, d)
  w.wr8(cmd + 9, c)
  setCx(w, c) // 0xA9C
  // BP = the process record, left over: BOBFontDraw's argument pointer for '%' codes (a '%' char)
  extCx(w, w.call('DrawTextString', { es: w.sharedSeg, si: cmd, ax: a, bx: b, cx: c, dx: d, bp }))
}

// ------------------------------------------------------------------ table FF (0xACF): ALU

/** operands of FF ha cb after `sub si,2` (SI = instruction start): a, c (byte3 >> 4), b (byte3 & 0Fh) */
function ffOperands(w, r) {
  const si = u16(r.si - 2)
  const b3 = w.frd8(r.es, si + 2)
  return { a: w.frd8(r.es, si + 1) & 0x0f, c: b3 >> 4, b: b3 & 0x0f }
}
/** GalOpFF_Xor 0xAEF: slot[a] = slot[c] ^ slot[b]. */
/** slot[a] = v, formed in CX (Xor/And/Or 0xB0E-0xB1C, Neg 0xBFA-0xC03) */
function aluCx(w, r, a, v) { setSlot(w, r.bp, a, v); setCx(w, v) }
function GalOpFF_Xor(w, r) { const o = ffOperands(w, r); aluCx(w, r, o.a, getSlot(w, r.bp, o.c) ^ getSlot(w, r.bp, o.b)) }
/** GalOpFF_And 0xB20. */
function GalOpFF_And(w, r) { const o = ffOperands(w, r); aluCx(w, r, o.a, getSlot(w, r.bp, o.c) & getSlot(w, r.bp, o.b)) }
/** GalOpFF_Or 0xB51. */
function GalOpFF_Or(w, r) { const o = ffOperands(w, r); aluCx(w, r, o.a, getSlot(w, r.bp, o.c) | getSlot(w, r.bp, o.b)) }
/** GalOpFF_Shl 0xB82: slot[a] = slot[c] << b (literal nibble); CX = b (mov cx,4 / mov cl,dl). */
function GalOpFF_Shl(w, r) { const o = ffOperands(w, r); setSlot(w, r.bp, o.a, getSlot(w, r.bp, o.c) << o.b); setCx(w, o.b) }
/** GalOpFF_Shr 0xBB0: slot[a] = slot[c] >> b (logical, literal nibble); CX = b. */
function GalOpFF_Shr(w, r) { const o = ffOperands(w, r); setSlot(w, r.bp, o.a, getSlot(w, r.bp, o.c) >>> o.b); setCx(w, o.b) }
/** GalOpFF_Neg 0xBDE: slot[a] = -slot[c]. */
function GalOpFF_Neg(w, r) { const o = ffOperands(w, r); aluCx(w, r, o.a, -getSlot(w, r.bp, o.c)) }

// ------------------------------------------------------------------ table FFF (0xC19): FF Fx v

/** byte 3 of an FF Fx instruction (SI = cursor+2) */
const byte3 = (w, r) => w.frd8(r.es, r.si)

/** GalOpFFF_SetBobRowCopyMode 0xC39 (FF F0 v): BOB +0Dh = v. */
function GalOpFFF_SetBobRowCopyMode(w, r) { w.wr8(w.rd16(w.at.CurrentBobEntryPtr) + B.rowCopyAlt, byte3(w, r)) }

/** GalOpFFF_StoreCtxIndirect 0xC4A (FF F1 v<<4|o): ctx[slot[o]] = slot[v]. */
function GalOpFFF_StoreCtxIndirect(w, r) {
  const v = byte3(w, r)
  const off = u16(w.rd16(w.at.GalContextOff) + getSlot(w, r.bp, v & 0x0f))
  const x = getSlot(w, r.bp, v >> 4)
  w.fwr16(w.rd16(w.at.GalContextSeg), off, x)
  setCx(w, x) // 0xC6F
}

/** GalOpFFF_SetPaletteColourCount 0xC76 (FF F2 n): byte BobArray+6 = n. */
function GalOpFFF_SetPaletteColourCount(w, r) { w.wr8(w.at.BobArray + 6, byte3(w, r)) }

/**
 * GalOpFFF_SetTextColour 0xC86 (FF F3 c): GalColourTextCommand+1 = c, DrawTextString(ES:SI =
 * DS:GalColourTextCommand). AX = c; BX = 0C1Fh (left over from the table dispatch); CX = w.cx,
 * the register as the scheduler and the previous handlers left it (DrawTextString's world
 * handle), BP = the process record (BOBFontDraw's '%' argument pointer, read only if
 * ScrollOffset's low byte, which ends the string, is '%'); DX is not passed (DrawTextString
 * does not read it).
 */
function GalOpFFF_SetTextColour(w, r) {
  const c = byte3(w, r)
  w.wr8(w.at.GalColourTextCommand + 1, c)
  extCx(w, w.call('DrawTextString', { es: w.sharedSeg, si: w.at.GalColourTextCommand, ax: c, bx: GAL_CODE.GalOpTableFFF + 6, cx: w.cx, bp: r.bp }))
}

/** GalOpFFF_Sleep 0xC9D (FF F4 n): sleep = n (0 -> 65536 passes), state = 1. */
function GalOpFFF_Sleep(w, r) {
  w.wr16(r.bp + P.sleep, byte3(w, r))
  w.wr8(r.bp + P.state, 1)
}

function showSprite(w, al) {
  const b = w.rd16(w.at.CurrentBobEntryPtr)
  w.wr16(b + B.frame, 0)
  w.wr16(b + B.count, 0)
  w.wr16(b + B.anim, 0)
  w.wr16(b + B.spare, 0)
  w.wr16(b + B.frame, 0)
  w.wr8(b + B.kind, 0)
  w.wr8(b + B.anim, al)
  w.wr8(b + B.visible, 1)
}

/** GalOpFFF_ShowSprite 0xCAE (FF F5 n): BOB becomes animated sprite n. */
function GalOpFFF_ShowSprite(w, r) { showSprite(w, byte3(w, r)) }

/** GalOpFFF_ResumeProcess 0xCDE (FF F9 n): record n: state 2 -> 4. */
function GalOpFFF_ResumeProcess(w, r) {
  const di = u16(byte3(w, r) * P.SIZE + w.at.ProcessArray)
  if (w.rd8(di + P.state) === 2) w.wr8(di + P.state, 4)
}

/** GalOpFFF_KillProcess 0xCFA (FF FA n): record n: state = 0 (id kept, BOB not hidden). */
function GalOpFFF_KillProcess(w, r) {
  w.wr8(w.at.ProcessArray + byte3(w, r) * P.SIZE + P.state, 0)
}

/** GalOpFFF_SetFrameDelay 0xD0F (FF FB n): FrameDelay = n, PageFlipPending = (n == 0). */
function GalOpFFF_SetFrameDelay(w, r) {
  const n = byte3(w, r)
  w.wr8(w.at.FrameDelay, n)
  w.wr16(w.at.PageFlipPending, n === 0 ? 1 : 0)
}

/** GalOpFFF_LoadCtxIndirect 0xD2B (FF FC d<<4|o): slot[d] = ctx[slot[o]]. */
function GalOpFFF_LoadCtxIndirect(w, r) {
  const v = byte3(w, r)
  const off = u16(w.rd16(w.at.GalContextOff) + getSlot(w, r.bp, v & 0x0f))
  const x = w.frd16(w.rd16(w.at.GalContextSeg), off)
  setSlot(w, r.bp, v >> 4, x)
  setCx(w, x) // 0xD4C
}

/** GalOpFFF_SetScrollOffset 0xD57 (FF FD n): ScrollOffset = n. */
function GalOpFFF_SetScrollOffset(w, r) { w.wr16(w.at.ScrollOffset, byte3(w, r)) }

/**
 * GalOpFFF_SetTextMessage 0xD63 (FF FE b<<4|a): L2TI message slot[b] (pointer word at
 * TextSeg:[TextTableOff + 2*slot[b]]) = 05h, 24 bytes, NUL. The source is DS:(context offset +
 * slot[a]) - DS, not the context segment (ES is reloaded with TextSeg before the REP MOVSB);
 * equivalent only because L2.RKO's context block lives in the shared segment.
 */
function GalOpFFF_SetTextMessage(w, r) {
  const v = byte3(w, r)
  let si = u16(w.rd16(w.at.GalContextOff) + getSlot(w, r.bp, v & 0x0f))
  const tseg = w.rd16(w.at.TextSeg)
  let di = w.frd16(tseg, u16(2 * getSlot(w, r.bp, v >> 4) + w.rd16(w.at.TextTableOff)))
  w.fwr8(tseg, di, 5)
  di = u16(di + 1)
  for (let cx = 0x18; cx > 0; cx--) { // REP MOVSB DS:SI -> ES:DI
    w.fwr8(tseg, di, w.rd8(si))
    si = u16(si + 1)
    di = u16(di + 1)
  }
  setCx(w, 0)
  w.fwr8(tseg, di, 0)
}

// ------------------------------------------------------------------ table FFFF (0xDBF): FF FF hr

/** register nibble r of byte 3 (SI = cursor+3) */
const reg3 = (w, r) => w.frd8(r.es, r.si - 1) & 0x0f

/** GalOpFFFF_ShowSpriteReg 0xE18 (FF FF 1r): ShowSprite with low byte of slot[r]. */
function GalOpFFFF_ShowSpriteReg(w, r) { showSprite(w, getSlot(w, r.bp, reg3(w, r)) & 0xff) }

/** GalOpFFFF_ShowTextReg 0xDDF (FF FF 2r): ShowText with message slot[r]. */
function GalOpFFFF_ShowTextReg(w, r) { showText(w, r.bp, getSlot(w, r.bp, reg3(w, r))) }

/**
 * GalOpFFFF_SetAnimFrame 0xE4B (FF FF 3r): t = L2SI table word [anim]; BOB +0Ah = word at t,
 * +8 = t + 2 + 2*slot[r].
 */
function GalOpFFFF_SetAnimFrame(w, r) {
  const ax = u16(getSlot(w, r.bp, reg3(w, r)) << 1)
  const b = w.rd16(w.at.CurrentBobEntryPtr)
  const seg = w.rd16(w.at.L2SITableSeg)
  let bx = u16(2 * w.rd8(b + B.anim) + w.rd16(w.at.L2SITableOff))
  bx = w.frd16(seg, bx)
  w.wr16(b + B.count, w.frd16(seg, bx))
  w.wr16(b + B.frame, u16(bx + 2))
  w.wr16(b + B.frame, w.rd16(b + B.frame) + ax)
}

/**
 * GalOpFFFF_StampCtxImage 0xE86 (FF FF 4r): BOBDraw(DS:SI = context seg : context off +
 * slot[r], BX = GalBobSystem, AX = WorldHandle1, CX/DX = slot14/15, BP = 0).
 */
function GalOpFFFF_StampCtxImage(w, r) {
  setCx(w, w.rd16(r.bp + P.slot14)) // 0xEA3
  extCx(w, w.call('BOBDraw', {
    ds: w.rd16(w.at.GalContextSeg),
    si: u16(getSlot(w, r.bp, reg3(w, r)) + w.rd16(w.at.GalContextOff)),
    bx: w.at.GalBobSystem,
    ax: w.rd16(w.at.WorldHandle1),
    cx: w.rd16(r.bp + P.slot14),
    dx: w.rd16(r.bp + P.slot15),
    bp: 0,
  }))
}

/** GalOpFFFF_FadeToPaletteReg 0xEB9 (FF FF 5r): FadeToPalette slot[r], plus byte +6 = 20h. */
function GalOpFFFF_FadeToPaletteReg(w, r) {
  const ax = getSlot(w, r.bp, reg3(w, r))
  const b = w.rd16(w.at.CurrentBobEntryPtr)
  w.wr8(b + B.visible, 1)
  w.wr8(b + B.kind, 3)
  w.wr8(b + B.y, 0x40)
  w.wr16(b + B.x, ax)
  w.wr8(b + B.y + 1, 0x20)
}

/** GalOpFFFF_SetDisplayMode 0xEE0 (FF FF 6n): SessionActiveFlag = DirtyRestoreFlag = n. */
function GalOpFFFF_SetDisplayMode(w, r) {
  const n = reg3(w, r)
  w.wr8(w.at.SessionActiveFlag, n)
  w.wr8(w.at.DirtyRestoreFlag, n)
}

// ------------------------------------------------------------------ table FFFFF (0xF01): FF FF Fx

/** GalOpFFFFF_SavePalette 0xF21: ReadPaletteFromDac(CX = 0, ES:DI = DS:SavedPalette). */
function GalOpFFFFF_SavePalette(w) {
  setCx(w, 0) // 0xF21
  extCx(w, w.call('ReadPaletteFromDac', { cx: 0, es: w.sharedSeg, di: w.at.SavedPalette }))
}

function setDrawMode(w, m) { w.wr8(w.rd16(w.at.CurrentBobEntryPtr) + B.drawMode, m) }
/** GalOpFFFFF_SetBobDrawMode3 0xF2E. */
function GalOpFFFFF_SetBobDrawMode3(w) { setDrawMode(w, 3) }
/** GalOpFFFFF_Nop 0xF37. */
function GalOpFFFFF_Nop() {}

/** waits until VBlankISR has cleared PageFlipPending (busy loops 0xF4F / 0xFA1) */
function waitPageFlip(w) {
  while (w.rd16(w.at.PageFlipPending) !== 0) w.call('VBlankISR')
}

/**
 * GalOpFFFFF_DrawOwnBobNow 0xF38: FrameDelay saved and zeroed, wait for PageFlipPending = 0,
 * DrawBobEntry(DI = BobArray + 16*id (8-bit MUL)), FrameDelay restored.
 */
function GalOpFFFFF_DrawOwnBobNow(w, r) {
  const saved = w.rd8(w.at.FrameDelay)
  const di = u16(w.at.BobArray + ((w.rd8(r.bp + P.id) * 0x10) & 0xffff))
  w.wr8(w.at.FrameDelay, 0)
  waitPageFlip(w)
  extCx(w, w.call('DrawBobEntry', { di }))
  w.wr8(w.at.FrameDelay, saved)
}

/** GalOpFFFFF_Suspend 0xF62: state 4 -> 2. */
function GalOpFFFFF_Suspend(w, r) {
  if (w.rd8(r.bp + P.state) === 4) w.wr8(r.bp + P.state, 2)
}

/** GalOpFFFFF_Return 0xF6D: pop the lowest non-zero call-stack word into the cursor; empty -> trap. */
function GalOpFFFFF_Return(w, r) {
  for (let di = 0; di < 0x0a; di += 2) {
    const ax = w.rd16(r.bp + 0x27 + di)
    setCx(w, 0x0a - di) // 0xF6D-0xF7E: CX = 0Ah - DI
    if (ax !== 0) {
      w.wr16(r.bp + P.cursor, ax)
      w.wr16(r.bp + 0x27 + di, 0)
      return
    }
  }
  setCx(w, 0)
  GalOp_InvalidOpcodeTrap(w) // 0xF80
}

/** GalOpFFFFF_SetBobDrawMode2 0xF8E. */
function GalOpFFFFF_SetBobDrawMode2(w) { setDrawMode(w, 2) }

/** GalOpFFFFF_WaitFlip 0xF97: PageFlipPending = 1, wait until VBlankISR clears it. */
function GalOpFFFFF_WaitFlip(w) {
  w.wr16(w.at.PageFlipPending, 1)
  waitPageFlip(w)
}

/** GalOpFFFFF_SetBobDrawMode0 0xFA9. */
function GalOpFFFFF_SetBobDrawMode0(w) { setDrawMode(w, 0) }
/** GalOpFFFFF_SetBobDrawMode1 0xFB2. */
function GalOpFFFFF_SetBobDrawMode1(w) { setDrawMode(w, 1) }
/** GalOpFFFFF_RestartAnim 0xFBB: BOB frame = 0. */
function GalOpFFFFF_RestartAnim(w) { w.wr16(w.rd16(w.at.CurrentBobEntryPtr) + B.frame, 0) }
/** GalOpFFFFF_FreezeBob 0xFC5: visible 1 -> 2. */
function GalOpFFFFF_FreezeBob(w) {
  const b = w.rd16(w.at.CurrentBobEntryPtr)
  if (w.rd8(b + B.visible) === 1) w.wr8(b + B.visible, 2)
}
/** GalOpFFFFF_UnfreezeBob 0xFD4: visible 2 -> 1. */
function GalOpFFFFF_UnfreezeBob(w) {
  const b = w.rd16(w.at.CurrentBobEntryPtr)
  if (w.rd8(b + B.visible) === 2) w.wr8(b + B.visible, 1)
}
/** GalOpFFFFF_HideBob 0xFE3: visible = 0. */
function GalOpFFFFF_HideBob(w) { w.wr8(w.rd16(w.at.CurrentBobEntryPtr) + B.visible, 0) }
/** GalOpFFFFF_EndProcess 0xFEC: state = 0, NoYield = 0. */
function GalOpFFFFF_EndProcess(w, r) {
  w.wr8(r.bp + P.state, 0)
  w.wr8(w.at.NoYield, 0)
}

/** handler code offset -> transcription (the jump tables are read from the original bytes) */
export const HANDLERS = new Map([
  [0x63b, GalOp_LoadCtx], [0x659, GalOp_StoreCtx], [0x681, GalOp_Nop], [0x682, GalOp_LoadImm],
  [0x692, GalOp_CmpReg], [0x6c7, GalOp_Add], [0x6f4, GalOp_Sub], [0x721, GalOp_CmpImm],
  [0x749, GalOp_NoYield], [0x74f, GalOp_Yield], [0x755, GalOp_Mul], [0x785, GalOp_Div],
  [0x7b6, GalOp_CallNamed], [0xff6, GalOp_InvalidOpcodeTrap], [0x7e1, GalOp_DispatchF],
  [0x813, GalOpF_Jump], [0x81a, GalOpF_Call], [0x83e, GalOpF_JumpIfEqual], [0x858, GalOpF_JumpIfLess],
  [0x865, GalOpF_JumpIfGreater], [0x872, GalOpF_Spawn], [0x8a7, GalOpF_SetDrawPriority], [0x84b, GalOpF_JumpIfNotEqual],
  [0x8f3, GalOpF_FadeToPalette], [0x90a, GalOpF_ShowText], [0x937, GalOpF_SetScrollWorld], [0x9a7, GalOpF_SetMouseBox],
  [0xa0f, GalOpF_CopyBackgroundRect], [0xa5f, GalOpF_DrawChar], [0xabb, GalOpF_DispatchFF],
  [0xaef, GalOpFF_Xor], [0xb20, GalOpFF_And], [0xb51, GalOpFF_Or], [0xb82, GalOpFF_Shl], [0xbb0, GalOpFF_Shr],
  [0xbde, GalOpFF_Neg], [0xc07, GalOpFF_DispatchFFF],
  [0xc39, GalOpFFF_SetBobRowCopyMode], [0xc4a, GalOpFFF_StoreCtxIndirect], [0xc76, GalOpFFF_SetPaletteColourCount],
  [0xc86, GalOpFFF_SetTextColour], [0xc9d, GalOpFFF_Sleep], [0xcae, GalOpFFF_ShowSprite], [0xcde, GalOpFFF_ResumeProcess],
  [0xcfa, GalOpFFF_KillProcess], [0xd0f, GalOpFFF_SetFrameDelay], [0xd2b, GalOpFFF_LoadCtxIndirect],
  [0xd57, GalOpFFF_SetScrollOffset], [0xd63, GalOpFFF_SetTextMessage], [0xdab, GalOpFFF_DispatchFFFF],
  [0xe18, GalOpFFFF_ShowSpriteReg], [0xddf, GalOpFFFF_ShowTextReg], [0xe4b, GalOpFFFF_SetAnimFrame],
  [0xe86, GalOpFFFF_StampCtxImage], [0xeb9, GalOpFFFF_FadeToPaletteReg], [0xee0, GalOpFFFF_SetDisplayMode],
  [0xeef, GalOpFFFF_DispatchFFFFF],
  [0xf21, GalOpFFFFF_SavePalette], [0xf2e, GalOpFFFFF_SetBobDrawMode3], [0xf38, GalOpFFFFF_DrawOwnBobNow],
  [0xf37, GalOpFFFFF_Nop], [0xf62, GalOpFFFFF_Suspend], [0xf6d, GalOpFFFFF_Return], [0xf8e, GalOpFFFFF_SetBobDrawMode2],
  [0xf97, GalOpFFFFF_WaitFlip], [0xfa9, GalOpFFFFF_SetBobDrawMode0], [0xfb2, GalOpFFFFF_SetBobDrawMode1],
  [0xfbb, GalOpFFFFF_RestartAnim], [0xfc5, GalOpFFFFF_FreezeBob], [0xfd4, GalOpFFFFF_UnfreezeBob],
  [0xfe3, GalOpFFFFF_HideBob], [0xfec, GalOpFFFFF_EndProcess],
])

// ------------------------------------------------------------------ scheduler

/** AdvanceBobEntryTimer 0x496: state 1 -> --sleep; at 0 state = 4. */
export function AdvanceBobEntryTimer(w, bp) {
  if (w.rd8(bp + P.state) !== 1) return
  const n = u16(w.rd16(bp + P.sleep) - 1)
  w.wr16(bp + P.sleep, n)
  if (n === 0) w.wr8(bp + P.state, 4)
}

/** SyncProcessPositionToBob 0x4E1: BOB x/y = slot14/15 unless hidden or kind 3. */
export function SyncProcessPositionToBob(w, bp) {
  const di = w.rd16(w.at.CurrentBobEntryPtr)
  if (w.rd8(di + B.visible) === 0 || w.rd8(di + B.kind) === 3) return
  w.wr16(di + B.x, w.rd16(bp + P.slot14))
  w.wr16(di + B.y, w.rd16(bp + P.slot15))
}

/**
 * ProcessBobArrayEntries 0x442: one scheduling pass from record `bp` (CurrentBobEntryPtr must
 * point at its BOB). Running records execute one instruction (cursor += 3 afterwards), others
 * tick their sleep timer. After every record: Escape check (key released after Esc while
 * SessionActiveFlag != 0 -> record 0's state = 0, GalAbortFlag = 0FFh, return); with NoYield
 * set the same record runs again, else the walk moves on while the next record's id != 0.
 */
export function ProcessBobArrayEntries(w, bp) {
  const at = w.at
  for (let guard = 0; ; guard++) {
    if (guard >= w.maxIterations) throw new GalHang(`ProcessBobArrayEntries: no end after ${guard} iterations (record ${bp.toString(16)})`)
    if (w.rd8(bp + P.state) === 4) {
      ExecuteGalOpcode(w, bp) // 0x44D
      SyncProcessPositionToBob(w, bp)
      w.wr16(bp + P.cursor, w.rd16(bp + P.cursor) + 3) // 0x453
    } else {
      AdvanceBobEntryTimer(w, bp) // 0x448
    }
    const cl = w.rd8(at.LastKeyAscii) // 0x457
    setCl(w, cl)
    const prev = w.rd8(at.PrevKeyAscii)
    w.wr8(at.PrevKeyAscii, cl)
    if (prev === 0x1b && w.rd8(at.SessionActiveFlag) !== 0 && w.rd8(at.LastKeyAscii) === 0) {
      w.wr8(at.ProcessArray + P.state, 0) // 0x474
      w.wr8(at.GalAbortFlag, 0xff)
      return
    }
    if (w.rd8(at.NoYield) === 1) continue // 0x480
    bp = u16(bp + P.SIZE)
    w.wr16(at.CurrentBobEntryPtr, w.rd16(at.CurrentBobEntryPtr) + B.SIZE)
    if (w.rd8(bp + P.id) === 0) return // 0x48F
  }
}

/**
 * StoreInputStateInContext 0x4B6: ctx+27F8h = LastKeyAscii; INT 33h AX=3: ctx+27FAh = CX/2,
 * +27FCh = DX/2, +27FEh = BX.
 */
export function StoreInputStateInContext(w) {
  const al = w.rd8(w.at.LastKeyAscii)
  const es = w.rd16(w.at.GalContextSeg)
  const di = w.rd16(w.at.GalContextOff)
  w.fwr8(es, di + 0x27f8, al)
  const m = w.call('int33', { ax: 3 })
  setCx(w, m.cx >>> 1) // 0x4CD: shr cx,1
  w.fwr16(es, di + 0x27fa, m.cx >>> 1)
  w.fwr16(es, di + 0x27fc, m.dx >>> 1)
  w.fwr16(es, di + 0x27fe, m.bx)
}

/** One iteration of ProcessBobArray's loop (0x41D-0x43F); returns false once record 0 has ended. */
export function ProcessBobArrayPass(w) {
  const bp = w.at.ProcessArray
  w.wr16(w.at.CurrentBobEntryPtr, w.at.BobArray)
  if (w.rd8(bp + P.state) === 0) return false
  ProcessBobArrayEntries(w, bp)
  StoreInputStateInContext(w)
  if (w.rd8(w.at.FrameDelay) !== 0) extCx(w, w.call('RenderFrame')) // CALLF 0x152C
  return true
}

/** ProcessBobArray 0x41D: passes until process 0 ends (EndProcess or Escape). */
export function ProcessBobArray(w) {
  while (ProcessBobArrayPass(w));
}

// ------------------------------------------------------------------ lifecycle

/**
 * ResetSharedState 0x000: IdPriorityList = 0FFh x 80h, ProcessArray (640h bytes) and BobArray
 * (200h bytes) zeroed, mouse range INT 33h AX=7 CX=140h DX=0 / AX=8 CX=0C8h DX=0 (min > max as
 * written), SessionActiveFlag = 1.
 */
export function ResetSharedState(w) {
  const at = w.at
  for (let i = 0; i < 0x80; i++) w.wr8(at.IdPriorityList + i, 0xff)
  for (let i = 0; i < 0x640; i++) w.wr8(at.ProcessArray + i, 0)
  for (let i = 0; i < 0x200; i++) w.wr8(at.BobArray + i, 0)
  w.call('int33', { ax: 7, cx: 0x140, dx: 0 })
  w.call('int33', { ax: 8, cx: 0xc8, dx: 0 })
  setCx(w, 0xc8) // 0x31
  w.wr8(at.SessionActiveFlag, 1)
}

/** name #index of GalScriptFileNames (CS:0C9h, NUL-separated) and its code offset (0x3F-0x53) */
export function galScriptFileName(w, index) {
  let di = GAL_CODE.GalScriptFileNames - 1
  for (let ax = index & 0xffff; ax !== 0; ax = u16(ax - 1)) {
    do di++; while (w.cs8(di) !== 0)
  }
  di++
  let s = ''
  for (let k = di; w.cs8(k) !== 0; k++) s += String.fromCharCode(w.cs8(k))
  return { name: s, dx: di }
}

/**
 * LoadIndexedResourceFile 0x03F: open script #index (INT 21h AH=3Dh, DS:DX = CS:name),
 * AllocMem(BX = 2, 0FA0h bytes) -> ScriptHandle, GetMemPointer -> ScriptBuffer, read up to
 * 4000 bytes (AH=3Fh), close (AH=3Eh); record 0 cursor = buffer + 6, state 4. Errors JMPF
 * ErrorHandler (ext, expected not to return).
 */
export function LoadIndexedResourceFile(w, index) {
  const at = w.at
  const { name, dx } = galScriptFileName(w, index)
  const fail = (r) => { if (r.cf) { w.call('ErrorHandler', r); throw new Error('ErrorHandler returned') } }
  const open = w.call('int21', { ah: 0x3d, al: 0, dx, name })
  fail(open)
  const handle = open.ax
  const mem = w.call('AllocMem', { bx: 2, ax: 0x0fa0, dx: 0 })
  fail(mem)
  w.wr16(at.ScriptHandle, mem.bx)
  const ptr = w.call('GetMemPointer', { bx: mem.bx, ax: 0, dx: 0 })
  fail(ptr)
  w.wr16(at.ScriptBufferOff, ptr.di)
  w.wr16(at.ScriptBufferSeg, ptr.es)
  setCx(w, 0x0fa0) // 0xA0; DOS read/close keep CX
  fail(w.call('int21', { ah: 0x3f, bx: handle, cx: 0x0fa0, ds: ptr.es, dx: ptr.di }))
  fail(w.call('int21', { ah: 0x3e, bx: handle }))
  w.wr16(at.ProcessArray + P.cursor, w.rd16(at.ScriptBufferOff) + 6)
  w.wr8(at.ProcessArray + P.state, 4)
}

/**
 * gal 0x39E (export): runs script `ax` with background screen `bx`, IFF `dx`, mode flags `cl`,
 * context ES:DI. Returns { cf } (1 = aborted with Escape).
 */
export function gal(w, { ax, bx, cx, dx, es, di }) {
  const at = w.at
  const cl = cx & 0xff
  w.wr8(at.GalModeFlags, cl)
  w.wr8(at.GalAbortFlag, 0)
  w.wr16(at.GalContextSeg, es)
  w.wr16(at.GalContextOff, di)
  w.call('ReadCRTPortInfo')
  w.wr8(at.LastKeyAscii, 0)
  w.call('InstallKeyboardISR')
  w.call('InitLevelSession', { bx, cl: w.rd8(at.GalModeFlags), dx })
  ResetSharedState(w)
  LoadIndexedResourceFile(w, ax)
  ProcessBobArray(w)
  w.call('RestoreKeyboardISR')
  if (w.rd8(at.GalModeFlags) & 2) w.call('FreeConfiguredBuffers')
  const fail = (r) => { if (r.cf) { w.call('ErrorHandler', r); throw new Error('ErrorHandler returned') } }
  fail(w.call('FreeMem', { bx: w.rd16(at.ScriptHandle) }))
  fail(w.call('FreeMem', { bx: w.rd16(at.FontHandle) }))
  return { cf: w.rd8(at.GalAbortFlag) === 0xff ? 1 : 0 }
}
