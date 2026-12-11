/**
 * Execution context for the BOBS256.RKO transcription (the "Blitter OBject" library, asm/BOBS256.asm):
 * the same flat real-mode memory model as tools/src/game/l2/machine.js and gal/world.js
 * (seg:off -> (seg << 4) + (off & 0xFFFF), 16-bit offset wrap inside a segment) with the VGA
 * window A000:0000-FFFF routed to a vga/hw.js model (CPU writes go through the Map Mask / write
 * mode / latches, reads load the latches), port I/O to the same model, and BOBS256's own code
 * bytes for its constant tables (cs:[...]).
 *
 * Routines are `fn(b, regs) -> outRegs` with the original register contract (asm headers); DS
 * defaults to the shared segment (every caller passes its BobSystem record and parameter blocks
 * in DS = shared). Far pointers stored in records are followed through `mem`, so they keep their
 * original meaning.
 */
export const VRAM_LIN = 0xa0000
export const VRAM_SEG = 0xa000

/**
 * @param {object} o
 * @param {Uint8Array} o.mem        flat real-mode memory (0x110000 bytes)
 * @param {object} o.vga            a vga/hw.js model (createVgaHw())
 * @param {Uint8Array} o.code       BOBS256.RKO code blob (cs:[...] tables)
 * @param {number} [o.sharedSeg]    DS of the callers (1000h)
 * @param {number} [o.codeSeg]      BOBS256's bound code segment (CS: stored as the segment of the
 *                                  default routine callbacks; 0 if unknown)
 */
export function createBobsContext({ mem, vga, code, sharedSeg = 0x1000, codeSeg = 0 }) {
  const lin = (seg, off) => ((seg & 0xffff) << 4) + (off & 0xffff)
  const isV = (a) => a >= VRAM_LIN && a < VRAM_LIN + 0x10000
  const b = {
    mem,
    vga,
    code,
    sharedSeg,
    codeSeg,
    lin,
    r8(seg, off) {
      const a = lin(seg, off)
      return isV(a) ? vga.read(a - VRAM_LIN) : mem[a]
    },
    r16(seg, off) { return b.r8(seg, off) | (b.r8(seg, off + 1) << 8) },
    w8(seg, off, v) {
      const a = lin(seg, off)
      if (isV(a)) vga.write(a - VRAM_LIN, v & 0xff)
      else mem[a] = v & 0xff
    },
    w16(seg, off, v) { b.w8(seg, off, v); b.w8(seg, off + 1, v >> 8) },
    /** DS = shared segment shorthands */
    s8: (off) => b.r8(sharedSeg, off),
    s16: (off) => b.r16(sharedSeg, off),
    ws8: (off, v) => b.w8(sharedSeg, off, v),
    ws16: (off, v) => b.w16(sharedSeg, off, v),
    /** BOBS256 code bytes */
    cs8: (off) => code[off & 0xffff],
    cs16: (off) => code[off & 0xffff] | (code[(off + 1) & 0xffff] << 8),
    /** OUT / IN */
    out: (port, value, size = 1) => vga.out(port & 0xffff, value, size),
    inp: (port, size = 1) => vga.in(port & 0xffff, size),
  }
  return b
}

export const u16 = (v) => v & 0xffff
export const s16 = (v) => (v << 16) >> 16
