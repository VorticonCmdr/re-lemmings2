/**
 * A minimal VGA model for what the terrain-edit routines touch: the four 64 KB VRAM planes
 * behind segment A000h, the Sequencer Map Mask (3C4h index 2), the Graphics Controller registers
 * (3CEh) and the Attribute Controller (3C0h, via SetAttrRegister's border-colour writes), plus a
 * log of every port access. Used by the JS world (`world.vga`) and, in the tests, fed by the
 * emulator's port and A000h write hooks so both sides compare plane by plane.
 *
 * Writes: write mode 0 with set/reset off, no rotate/function and bit mask FFh (exactly what
 * DrawBackBlock programs: GC 1 = 0, 3 = 0, 5 = 40h, 8 = FFh) - the byte goes to every plane
 * enabled in the Map Mask. Also modelled (the background/scroll routines, background.js /
 * scroll.js): write mode 0 with Enable Set/Reset (ClearVRAM: GC 0/1) and the Bit Mask against
 * the latches, write mode 1 (latch copy, GC 5 = 41h), CPU reads in read mode 0 (load the four
 * latches, return plane GC 4), the CRTC (3D4h/3D5h, `crtc`) and the DAC (3C8h/3C7h/3C9h, `dac`
 * = 256 x 6-bit RGB). Register reads (3C5h, 3CFh, 3D5h, 3C9h) return the register. Any other GC
 * state throws (not modelled).
 */
export function createVgaHw({ biosCrtc = 0x3d4 } = {}) {
  const planes = [0, 1, 2, 3].map(() => new Uint8Array(0x10000))
  const seq = new Uint8Array(8)
  const gc = new Uint8Array(9)
  const attr = new Uint8Array(0x20)
  const crtc = new Uint8Array(0x19)
  const dac = new Uint8Array(0x300)
  const latch = new Uint8Array(4)
  seq[2] = 0x0f
  gc[8] = 0xff
  const hw = {
    planes,
    seq,
    gc,
    attr,
    crtc,
    dac,
    latch,
    crtcIndex: 0,
    /** DAC write position (index*3 + component) / read position */
    dacW: 0,
    dacR: 0,
    seqIndex: 0,
    gcIndex: 0,
    attrIndex: 0,
    attrFlip: 0,
    /** word at BIOS 0040:0063 (CRTC base port), read by SetAttrRegister */
    biosCrtc,
    /** set by every VRAM write (tests copy/compare the planes only when one side wrote) */
    dirty: false,
    /** ['out', port, value, size] / ['in', port, size] in order */
    log: [],
    outByte(port, v) {
      v &= 0xff
      switch (port) {
        case 0x3c4: hw.seqIndex = v & 7; break
        case 0x3c5: seq[hw.seqIndex] = v; break
        case 0x3ce: hw.gcIndex = v & 0x0f; break
        case 0x3cf: if (hw.gcIndex < 9) gc[hw.gcIndex] = v; break
        case 0x3d4: hw.crtcIndex = v & 0x1f; break
        case 0x3d5: if (hw.crtcIndex < 0x19) crtc[hw.crtcIndex] = v; break
        case 0x3c8: hw.dacW = v * 3; break
        case 0x3c7: hw.dacR = v * 3; break
        case 0x3c9: dac[hw.dacW] = v & 0x3f; hw.dacW = (hw.dacW + 1) % 0x300; break
        case 0x3c0:
          if (hw.attrFlip === 0) hw.attrIndex = v & 0x3f
          else attr[hw.attrIndex & 0x1f] = v
          hw.attrFlip ^= 1
          break
        default: break
      }
    },
    out(port, value, size) {
      port &= 0xffff
      hw.log.push(['out', port, value & (size === 2 ? 0xffff : 0xff), size])
      if (size === 2) { hw.outByte(port, value & 0xff); hw.outByte((port + 1) & 0xffff, value >> 8) } else hw.outByte(port, value)
    },
    in(port, size) {
      port &= 0xffff
      hw.log.push(['in', port, size])
      if (port === 0x3da || port === 0x3ba) hw.attrFlip = 0
      if (size === 1) {
        switch (port) {
          case 0x3c5: return seq[hw.seqIndex]
          case 0x3cf: return hw.gcIndex < 9 ? gc[hw.gcIndex] : 0xff
          case 0x3d5: return hw.crtcIndex < 0x19 ? crtc[hw.crtcIndex] : 0xff
          case 0x3c9: { const v = dac[hw.dacR]; hw.dacR = (hw.dacR + 1) % 0x300; return v }
          default: break
        }
      }
      return size === 2 ? 0xffff : 0xff
    },
    /** CPU write of byte v at A000:off */
    write(off, v) {
      const mode = gc[5] & 3
      if (gc[3] !== 0 || mode > 1 || (mode === 0 && (gc[1] !== 0 || gc[8] !== 0xff) && (gc[1] & 0x0f) !== 0x0f)) {
        throw new Error(`VGA write mode not modelled (GC1=${gc[1]} GC3=${gc[3]} GC5=${gc[5]} GC8=${gc[8]})`)
      }
      const m = seq[2]
      off &= 0xffff
      hw.dirty = true
      for (let p = 0; p < 4; p++) {
        if (!(m & (1 << p))) continue
        if (mode === 1) planes[p][off] = latch[p]
        else {
          const d = gc[1] & (1 << p) ? (gc[0] & (1 << p) ? 0xff : 0) : v & 0xff
          planes[p][off] = (d & gc[8]) | (latch[p] & ~gc[8] & 0xff)
        }
      }
    },
    /** CPU read of A000:off (read mode 0): loads the latches, returns plane GC 4 */
    read(off) {
      off &= 0xffff
      for (let p = 0; p < 4; p++) latch[p] = planes[p][off]
      return planes[gc[4] & 3][off]
    },
    /** copy every register, plane and the log from another model */
    copyFrom(o, withPlanes = true) {
      if (withPlanes) for (let p = 0; p < 4; p++) planes[p].set(o.planes[p])
      seq.set(o.seq); gc.set(o.gc); attr.set(o.attr)
      hw.seqIndex = o.seqIndex; hw.gcIndex = o.gcIndex; hw.attrIndex = o.attrIndex; hw.attrFlip = o.attrFlip
      if (o.crtc) { crtc.set(o.crtc); dac.set(o.dac); latch.set(o.latch); hw.crtcIndex = o.crtcIndex; hw.dacW = o.dacW; hw.dacR = o.dacR }
      hw.biosCrtc = o.biosCrtc
      hw.log = o.log.map((e) => e.slice())
    },
  }
  return hw
}
