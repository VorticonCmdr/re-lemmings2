/**
 * The original AdLib sound drivers (MUSIC/ADLIB.BIN, MUSIC/INTROAD.BIN) run as they are in the
 * x86 interpreter (src/lib/x86/emu.js); their OPL2 port writes are captured as register writes.
 * This is the game's own music tracker and SFX envelope code - song table, tempo divider, the two
 * per-tick SFX channel services, master volume - nothing re-implemented.
 *
 * How L2.RKO uses a driver (asm/L2.asm LoadSoundDrivers 0x433A, LoadIntroDriver 0x45D3): the
 * file is loaded whole into its own memory block and entered at its first byte with
 * `pushf / call far` (the driver ends in IRET), AH = service, AL = argument. Here the driver sits
 * at DRIVER_SEG:0000 and a 7-byte thunk at THUNK_SEG:0000 (`pushf; call far DRIVER_SEG:0; retf`)
 * is what `cpu.call` enters.
 *
 * Hardware seen by the driver:
 *  - OPL2 at 388h/389h (the port word at ADLIB.BIN offset 35h): every data write is recorded as
 *    [reg, val]; the status port answers the AH=0 detection (timer-1 flag after reg 4 = 21h,
 *    cleared by reg 4 bit 7);
 *  - PIT channel 2 (ports 42h/43h/61h), which the detection uses as a stopwatch: counts down one
 *    unit per executed instruction.
 * Any other port reads as FFh.
 */
import { Cpu } from '../../lib/x86/emu.js'

export const DRIVER_SEG = 0x2000
const THUNK_SEG = 0x1000
const STACK_SEG = 0x9000

export class EmulatedAdlibDriver {
  /** @param {Uint8Array} bin  the driver file (ADLIB.BIN / INTROAD.BIN) */
  constructor(bin) {
    this.writes = []
    this.calls = 0
    let index = 0
    let status = 0
    const pit = { reload: 0, latch: 0, lo: null, hi: false, start: 0 }
    const cpu = new Cpu({
      onPortOut: (port, v) => {
        v &= 0xff
        if (port === 0x388) index = v
        else if (port === 0x389) {
          this.writes.push(index, v)
          if (index === 4) { if (v & 0x80) status = 0; else if (v & 1) status = 0xc0 }
        } else if (port === 0x43) {
          if ((v & 0x30) === 0) pit.latch = (pit.reload - (cpu.steps - pit.start)) & 0xffff
          pit.hi = false
          pit.lo = null
        } else if (port === 0x42) {
          if (pit.lo === null) pit.lo = v
          else { pit.reload = pit.lo | (v << 8); pit.lo = null; pit.start = cpu.steps }
        }
      },
      onPortIn: (port) => {
        if (port === 0x388) return status
        if (port === 0x42) { const r = pit.hi ? pit.latch >> 8 : pit.latch & 0xff; pit.hi = !pit.hi; return r }
        if (port === 0x61) return 0
        return 0xff
      },
    })
    cpu.onInt = () => { throw new Error('sound driver raised an interrupt') }
    cpu.load(DRIVER_SEG, 0, bin)
    cpu.load(THUNK_SEG, 0, Uint8Array.from([0x9c, 0x9a, 0, 0, DRIVER_SEG & 0xff, DRIVER_SEG >> 8, 0xcb]))
    this.cpu = cpu
  }

  /**
   * One driver call. Returns the OPL2 writes it made as a flat [reg, val, reg, val, ...] array
   * (the internal buffer is reset per call) and the returned AX.
   */
  call(ax, regs = {}) {
    const cpu = this.cpu
    this.writes = []
    cpu.set({ ss: STACK_SEG, sp: 0xfff0 })
    cpu.steps = 0
    cpu.call(THUNK_SEG, 0, { far: true, regs: { ax, bx: 0, cx: 0, dx: 0, ...regs }, maxSteps: 2_000_000 })
    this.calls++
    return { writes: this.writes, ax: cpu.getReg('ax') }
  }

  /** a byte of the driver image (its variables: e.g. 3Dh ready flag, 3Ah tempo, 38h SFX-A active) */
  peek(off) { return this.cpu.read8(DRIVER_SEG, off) }
}
