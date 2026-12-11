/**
 * Memory model for the .GAL script VM transcription (GAL.RKO) - see README.md in this directory.
 *
 * Same idea as tools/src/game/lemmings/world.js: the routines run on the original's memory
 * layout, not on JS objects. The VM touches more than the shared segment (the script buffer,
 * the caller's context block, the L2SI/L2TI tables are far pointers), so the world is one linear
 * real-mode memory image `mem` (segment:offset -> (seg << 4) + (off & 0xFFFF), as the CPU
 * computes it) and `shared` is the 64 KB view of it at `sharedSeg`. Far pointers stored in GAL
 * variables therefore stay meaningful, and a segment that coincides with the shared segment
 * (the context block normally does: L2.RKO passes DS:GALData) aliases it exactly.
 *
 * GAL variables are named offsets relative to GAL's shared chunk (`GAL_VARS`); `world.at.*` are
 * the absolute shared offsets (chunk base added), exactly the values the relocated code uses.
 * The module's code blob (`world.code`) is read for the constant tables (opcode jump tables,
 * the nibble XLAT table, the script file-name table), so the original bytes stay the one source
 * of truth.
 */
import { parseRko } from '../../lib/rko.js'

/** L2.EXE bind order (BOOT.RKB -> EDITOR.RKB); same as tools/src/lib/x86/bind.js BOOT_ORDER. */
export const BIND_ORDER = ['AUTORUN', 'VGA', 'TEXT', 'LOAD', 'PROCESS', 'L2', 'BOBS256', 'GAL']
export const SHARED_START = 0x1000
export const MEM_SIZE = 0x110000

/** GAL.RKO shared-chunk variables (offsets relative to the chunk). Names follow asm/GAL.asm. */
export const GAL_VARS = Object.freeze({
  ProcessArray: 0x000, // 32 GalProcess records of 32h bytes (the byte at 640h is 0FFh, not cleared)
  BobArray: 0x641, // 32 GalBob records of 10h bytes
  PaletteColourCount: 0x647, // = BobArray[0] + 6
  IdPriorityList: 0x841, // draw order, 80h bytes, 0FFh = empty
  CurrentBobEntryPtr: 0x8c4, // word: BobArray entry of the process being run
  FrameDelay: 0x8c6, // byte
  NoYield: 0x8c7, // byte
  ScriptBufferOff: 0x8c8, // far pointer to the loaded script (offset, segment)
  ScriptBufferSeg: 0x8ca,
  ScriptHandle: 0x8cc, // AllocMem handle of the script buffer
  GalContextSeg: 0x8ce, // far pointer to the caller's context block (segment, offset)
  GalContextOff: 0x8d0,
  GalAbortFlag: 0x8d2,
  GalModeFlags: 0x8d3,
  DirtyRestoreFlag: 0x8d4,
  GalCharTextCommand: 0x8d5, // DrawTextString command block used by GalOpF_DrawChar
  GalColourTextCommand: 0x8e0, // control code 8 + colour word (8E1h)
  ScrollOffset: 0x8e3, // word
  SessionActiveFlag: 0x8e5,
  PrevKeyAscii: 0x8e6,
  LastKeyAscii: 0x8ee,
  PageFlipPending: 0x954, // word, cleared by VBlankISR
  GalBobSystem: 0x958, // BOBS256 system record
  WorldHandle1: 0x1596, // background bitmap world
  WorldOpenParams2: 0x1598, // BobWorldParams of the scrolling world 2
  WorldHandle2: 0x15a6,
  L2SITableSeg: 0x1dc6, // far pointer to the L2SI animation table (segment, offset)
  L2SITableOff: 0x1dc8,
  TextSeg: 0x1dca, // segment of the L2TI text block
  SavedPalette: 0x20d5,
  FontHandle: 0x23e3,
  TextTableOff: 0x2406, // offset of the L2TI pointer table in TextSeg
})

/** GalProcess field offsets (asm/structs.inc). */
export const P = Object.freeze({ id: 0x00, cursor: 0x01, slot0: 0x03, slot14: 0x1f, slot15: 0x21, cmpResult: 0x23, state: 0x24, sleep: 0x25, callStack: 0x27, SIZE: 0x32 })
/** GalBob field offsets (asm/structs.inc). */
export const B = Object.freeze({ owner: 0x0, visible: 0x1, kind: 0x2, x: 0x3, y: 0x5, drawMode: 0x7, frame: 0x8, count: 0xa, anim: 0xc, rowCopyAlt: 0xd, spare: 0xe, SIZE: 0x10 })
/** BobWorldParams field offsets. */
export const WP = Object.freeze({ w: 0x0, h: 0x2, bmpX: 0x6, bmpY: 0x8 })

/** GAL code-segment offsets of the constant tables the VM reads. */
export const GAL_CODE = Object.freeze({
  GalScriptFileNames: 0x0c9,
  GalOpcodeNibbleXlat: 0x4fe,
  GalOpcodeTable: 0x61b,
  GalOpTableF: 0x7f3,
  GalOpTableFF: 0xacf,
  GalOpTableFFF: 0xc19,
  GalOpTableFFFF: 0xdbf,
  GalOpTableFFFFF: 0xf01,
})

export class NotTranscribed extends Error {}

/**
 * Shared-segment layout as L2.EXE builds it (chunk bases in bind order); `at` = absolute
 * offsets of GAL_VARS.
 * @param {(name: string) => Uint8Array} readModule  bytes of `<name>.RKO`
 */
export function computeGalLayout(readModule) {
  let off = SHARED_START
  const bases = {}
  let galCode = null
  let galShared = null
  for (const name of BIND_ORDER) {
    const rko = parseRko(readModule(name))
    bases[name] = off
    if (name === 'GAL') { galCode = rko.code; galShared = rko.sharedChunk }
    off += rko.sharedChunk.length
  }
  const at = { GAL: bases.GAL }
  for (const [k, v] of Object.entries(GAL_VARS)) at[k] = (bases.GAL + v) & 0xffff
  return { bases, at, code: galCode, sharedChunk: galShared }
}

/**
 * @param {object} o
 * @param {object} o.at            absolute shared offsets (computeGalLayout().at)
 * @param {Uint8Array} o.code      GAL.RKO code blob
 * @param {number} o.sharedSeg     segment of the shared segment in `mem`
 * @param {Uint8Array} [o.mem]     linear real-mode memory
 * @param {object} [o.ext]         external routines by original name (see README.md)
 * @param {number} [o.maxIterations]  guard for the scheduler's unbounded loops (throws)
 */
export function createGalWorld({ at, code, sharedSeg, mem = new Uint8Array(MEM_SIZE), ext = {}, maxIterations = 1e7 }) {
  const sb = sharedSeg << 4
  const shared = mem.subarray(sb, sb + 0x10000)
  const lin = (seg, off) => ((seg & 0xffff) << 4) + (off & 0xffff)
  const w = {
    at,
    code,
    mem,
    shared,
    sharedSeg,
    ext,
    maxIterations,
    /** CX as GAL's code leaves it (vm.js keeps it; GalOpFFF_SetTextColour passes it on) */
    cx: 0,
    rd8: (off) => shared[off & 0xffff],
    rd16: (off) => shared[off & 0xffff] | (shared[(off + 1) & 0xffff] << 8),
    wr8: (off, v) => { shared[off & 0xffff] = v & 0xff },
    wr16: (off, v) => { shared[off & 0xffff] = v & 0xff; shared[(off + 1) & 0xffff] = (v >> 8) & 0xff },
    /** far byte/word access seg:off (16-bit offset wrap inside the segment, as the CPU does) */
    frd8: (seg, off) => mem[lin(seg, off)],
    frd16: (seg, off) => mem[lin(seg, off)] | (mem[lin(seg, off + 1)] << 8),
    fwr8: (seg, off, v) => { mem[lin(seg, off)] = v & 0xff },
    fwr16: (seg, off, v) => { mem[lin(seg, off)] = v & 0xff; mem[lin(seg, off + 1)] = (v >> 8) & 0xff },
    /** byte / word in GAL's code segment (cs:[off]) */
    cs8: (off) => code[off & 0xffff],
    cs16: (off) => code[off & 0xffff] | (code[(off + 1) & 0xffff] << 8),
    /** call an external routine by its original name */
    call(name, ...args) {
      const f = ext[name]
      if (!f) throw new NotTranscribed(`${name} is external and no ext.${name} was supplied`)
      return f(w, ...args)
    },
  }
  return w
}

export const u16 = (v) => v & 0xffff
export const s16 = (v) => (v << 16) >> 16
