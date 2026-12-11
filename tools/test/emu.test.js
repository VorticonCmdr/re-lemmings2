// Phase E check 1 - the emulated-original oracle: src/lib/x86/emu.js (real-mode CPU) and
// src/lib/x86/bind.js (.RKO binder), exercised against hand-computed CPU results and the
// real game modules.
import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Cpu, CpuError, isImplemented, CF, PF, AF, ZF, SF, OF } from '../src/lib/x86/emu.js'
import { bindModules, BOOT_ORDER, KERNEL_SEG, SHARED_SEG, UNRESOLVED_OFF } from '../src/lib/x86/bind.js'
import { decode } from '../src/lib/x86/decode.js'
import { parseRko } from '../src/lib/rko.js'
import { parseMz } from '../src/lib/mz.js'
import { gscmDecompress } from '../src/lib/gscm.js'
import { readAsset, REPO_ROOT } from './testutil.js'

const CODE = 0x2000

/** Load raw code + RETF at 2000:0000, set registers, call it far. */
function run(bytes, regs = {}, cpu = new Cpu()) {
  cpu.load(CODE, 0, Uint8Array.from([...bytes, 0xcb]))
  cpu.set({ ss: 0x9000, sp: 0xfffe, flags: 0x0002, ...regs })
  cpu.call(CODE, 0, { maxSteps: 100000 })
  return cpu
}

const flagsOf = (cpu, mask = CF | PF | AF | ZF | SF | OF) => cpu.flags & mask

describe('emu: arithmetic and flags (hand-computed)', () => {
  it('ADD sets CF/PF/AF/ZF/SF/OF', () => {
    let c = run([0x00, 0xd8], { al: 0x7f, bl: 0x01 }) // add al,bl
    expect(c.al).toBe(0x80)
    expect(flagsOf(c)).toBe(OF | SF | AF) // 0x80: one bit set -> PF clear
    c = run([0x00, 0xd8], { al: 0xff, bl: 0x01 })
    expect(c.al).toBe(0)
    expect(flagsOf(c)).toBe(CF | ZF | AF | PF)
    c = run([0x01, 0xd8], { ax: 0x8000, bx: 0x8000 }) // add ax,bx
    expect(c.ax).toBe(0)
    expect(flagsOf(c)).toBe(CF | ZF | PF | OF)
    c = run([0x01, 0xd8], { ax: 0x000f, bx: 0x0001 })
    expect(c.ax).toBe(0x10)
    expect(flagsOf(c)).toBe(AF) // carry out of bit 3; 0x10 has one bit -> PF clear
  })

  it('ADC/SUB/SBB/CMP borrow and overflow', () => {
    let c = run([0x11, 0xd8], { ax: 0xffff, bx: 0, cf: 1 }) // adc ax,bx
    expect(c.ax).toBe(0)
    expect(flagsOf(c)).toBe(CF | ZF | PF | AF)
    c = run([0x29, 0xd8], { ax: 0, bx: 1 }) // sub ax,bx
    expect(c.ax).toBe(0xffff)
    expect(flagsOf(c)).toBe(CF | SF | AF | PF)
    c = run([0x29, 0xd8], { ax: 0x8000, bx: 1 })
    expect(c.ax).toBe(0x7fff)
    expect(flagsOf(c)).toBe(OF | AF | PF)
    c = run([0x19, 0xd8], { ax: 0, bx: 0, cf: 1 }) // sbb ax,bx
    expect(c.ax).toBe(0xffff)
    expect(flagsOf(c)).toBe(CF | SF | AF | PF)
    c = run([0x39, 0xd8], { ax: 5, bx: 5 }) // cmp ax,bx
    expect(c.ax).toBe(5)
    expect(flagsOf(c)).toBe(ZF | PF)
  })

  it('INC/DEC keep CF; NEG sets CF unless zero', () => {
    let c = run([0x40], { ax: 0x7fff, cf: 1 }) // inc ax
    expect(c.ax).toBe(0x8000)
    expect(flagsOf(c)).toBe(CF | OF | SF | AF | PF)
    c = run([0x48], { ax: 0x8000, cf: 0 }) // dec ax
    expect(c.ax).toBe(0x7fff)
    expect(flagsOf(c)).toBe(OF | AF | PF)
    c = run([0xf6, 0xd8], { al: 0x80 }) // neg al
    expect(c.al).toBe(0x80)
    expect(flagsOf(c)).toBe(CF | OF | SF)
    c = run([0xf6, 0xd8], { al: 0, cf: 1 })
    expect(flagsOf(c)).toBe(ZF | PF)
  })

  it('logic ops clear CF/OF/AF and set PF from the low byte only', () => {
    const c = run([0x21, 0xd8], { ax: 0xff03, bx: 0x0f03, cf: 1, of: 1, af: 1 }) // and ax,bx
    expect(c.ax).toBe(0x0f03)
    expect(flagsOf(c)).toBe(PF) // low byte 03: two bits -> even
  })

  it('shifts and rotates by 1: CF, OF, SZP', () => {
    let c = run([0xd0, 0xe0], { al: 0x81 }) // shl al,1
    expect([c.al, flagsOf(c, CF | OF | ZF | SF | PF)]).toEqual([0x02, CF | OF])
    c = run([0xd0, 0xe8], { al: 0x81 }) // shr al,1
    expect([c.al, flagsOf(c, CF | OF | ZF | SF | PF)]).toEqual([0x40, CF | OF])
    c = run([0xd0, 0xf8], { al: 0x81 }) // sar al,1
    expect([c.al, flagsOf(c, CF | OF | ZF | SF | PF)]).toEqual([0xc0, CF | SF | PF])
    c = run([0xd0, 0xc0], { al: 0x81 }) // rol al,1
    expect([c.al, flagsOf(c, CF | OF)]).toEqual([0x03, CF | OF])
    c = run([0xd0, 0xc8], { al: 0x81 }) // ror al,1
    expect([c.al, flagsOf(c, CF | OF)]).toEqual([0xc0, CF])
    c = run([0xd0, 0xd0], { al: 0x80, cf: 1 }) // rcl al,1
    expect([c.al, flagsOf(c, CF | OF)]).toEqual([0x01, CF | OF])
    c = run([0xd0, 0xd8], { al: 0x01, cf: 0 }) // rcr al,1
    expect([c.al, flagsOf(c, CF | OF)]).toEqual([0x00, CF])
  })

  it('shift counts: masked to 5 bits, count 0 keeps flags, RCL mod 17, 186 imm8 form', () => {
    let c = run([0xd3, 0xe0], { ax: 0x1234, cl: 0x20, cf: 1, zf: 1 }) // shl ax,cl (cl=32 -> 0)
    expect(c.ax).toBe(0x1234)
    expect(flagsOf(c, CF | ZF)).toBe(CF | ZF)
    c = run([0xd3, 0xe0], { ax: 0x8001, cl: 16 }) // shl ax,16 -> 0, CF = old bit 0
    expect([c.ax, flagsOf(c, CF | ZF)]).toEqual([0, CF | ZF])
    c = run([0xd3, 0xd0], { ax: 0x1234, cl: 17, cf: 1 }) // rcl ax,17 = identity
    expect([c.ax, c.cf]).toEqual([0x1234, 1])
    c = run([0xd3, 0xd8], { ax: 0x0001, cl: 2, cf: 0 }) // rcr ax,2: bit 0 goes through CF
    expect([c.ax, c.cf]).toEqual([0x8000, 0])
    c = run([0xc0, 0xe0, 0x03], { al: 0x31 }) // shl al,3
    expect([c.al, c.cf]).toEqual([0x88, 1])
    c = run([0xd3, 0xf8], { ax: 0x8000, cl: 20 }) // sar ax,20 -> all sign bits
    expect([c.ax, c.cf]).toEqual([0xffff, 1])
  })

  it('MUL/IMUL: CF=OF reflect the high half', () => {
    let c = run([0xf6, 0xe3], { al: 0x80, bl: 2 }) // mul bl
    expect([c.ax, flagsOf(c, CF | OF)]).toEqual([0x100, CF | OF])
    c = run([0xf7, 0xe3], { ax: 0xffff, bx: 0xffff }) // mul bx
    expect([c.dx, c.ax, flagsOf(c, CF | OF)]).toEqual([0xfffe, 0x0001, CF | OF])
    c = run([0xf6, 0xeb], { al: 0xff, bl: 2 }) // imul bl: -1*2
    expect([c.ax, flagsOf(c, CF | OF)]).toEqual([0xfffe, 0])
    c = run([0xf7, 0xeb], { ax: 0x100, bx: 0x100 }) // imul bx
    expect([c.dx, c.ax, flagsOf(c, CF | OF)]).toEqual([1, 0, CF | OF])
    c = run([0x6b, 0xc3, 0xfd], { bx: 7 }) // imul ax,bx,-3
    expect([c.ax, flagsOf(c, CF | OF)]).toEqual([0xffeb, 0])
  })

  it('DIV/IDIV truncate toward zero; overflow and /0 raise INT 0 at the faulting IP', () => {
    let c = run([0xf7, 0xf3], { dx: 1, ax: 0, bx: 2 }) // div bx
    expect([c.ax, c.dx]).toEqual([0x8000, 0])
    c = run([0xf6, 0xfb], { ax: 0xfff9, bl: 2 }) // idiv bl: -7/2
    expect([c.al, c.ah]).toEqual([0xfd, 0xff])
    c = run([0xf7, 0xfb], { dx: 0xffff, ax: 0xfff9, bx: 0xfffe }) // idiv bx: -7/-2
    expect([c.ax, c.dx]).toEqual([3, 0xffff])
    for (const [code, regs] of [[[0xf7, 0xf3], { dx: 2, ax: 0, bx: 2 }], [[0xf6, 0xf3], { ax: 5, bl: 0 }], [[0xf7, 0xfb], { dx: 0xffff, ax: 0x8000, bx: 0xffff }]]) {
      const seen = []
      const cpu = new Cpu({ onInt: (n, k) => { seen.push([n, k.ip]); k.ip += 2; return true } })
      run(code, regs, cpu)
      expect(seen).toEqual([[0, 0]])
    }
  })

  it('DAA/AAM and PF parity table', () => {
    let c = run([0x27], { al: 0x3c }) // daa after 15h+27h
    expect(c.al).toBe(0x42)
    c = run([0xd4, 0x0a], { al: 47 }) // aam
    expect([c.ah, c.al]).toEqual([4, 7])
    c = run([0x0c, 0x00], { al: 0x07 }) // or al,0: 3 bits -> odd
    expect(c.pf).toBe(0)
  })
})

describe('emu: memory, stack, strings, control flow', () => {
  it('a word at offset FFFFh wraps within the segment', () => {
    const cpu = new Cpu()
    cpu.mem[0x30000 + 0xffff] = 0x34
    cpu.mem[0x30000] = 0x12
    run([0x8b, 0x07], { ds: 0x3000, bx: 0xffff }, cpu) // mov ax,[bx]
    expect(cpu.ax).toBe(0x1234)
  })

  it('PUSH SP pushes the pre-decrement value (286+)', () => {
    const c = run([0x54, 0x58]) // push sp; pop ax
    expect(c.ax).toBe(0xfffe - 4) // SP inside the routine (after the far call)
  })

  it('REP MOVSB backwards, REPE CMPSB, REPNE SCASB', () => {
    const cpu = new Cpu()
    cpu.load(0x3000, 0, Uint8Array.from([1, 2, 3, 4, 5]))
    run([0xfd, 0xf3, 0xa4, 0xfc], { ds: 0x3000, es: 0x3000, si: 4, di: 0x14, cx: 5 }, cpu) // std; rep movsb; cld
    expect([...cpu.dump(0x3000, 0x10, 5)]).toEqual([1, 2, 3, 4, 5])
    expect([cpu.cx, cpu.si, cpu.di]).toEqual([0, 0xffff, 0x0f])
    cpu.mem[0x30012] = 9
    run([0xf3, 0xa6], { ds: 0x3000, es: 0x3000, si: 0, di: 0x10, cx: 5 }, cpu) // repe cmpsb
    expect([cpu.cx, cpu.si, cpu.zf, cpu.cf]).toEqual([2, 3, 0, 1]) // 3 < 9
    run([0xf2, 0xae], { es: 0x3000, di: 0, al: 4, cx: 0x10 }, cpu) // repne scasb
    expect([cpu.di, cpu.cx, cpu.zf]).toEqual([4, 0x0c, 1])
  })

  it('LOOP, JCXZ, near CALL/RET, ENTER/LEAVE, XLAT, LES, segment override', () => {
    // xor ax,ax; mov cx,5; l: add ax,cx; loop l; retf
    let c = run([0x31, 0xc0, 0xb9, 0x05, 0x00, 0x01, 0xc8, 0xe2, 0xfc])
    expect(c.ax).toBe(15)
    // call +1; retf(skipped) ; inc ax; ret  -> near call returns to the 0xCB
    c = run([0xe8, 0x01, 0x00, 0xcb, 0x40, 0xc3], { ax: 1 })
    expect(c.ax).toBe(2)
    c = run([0xc8, 0x04, 0x00, 0x00, 0x89, 0xe0, 0xc9]) // enter 4,0; mov ax,sp; leave
    expect(c.ax).toBe(0xfffe - 4 - 2 - 4)
    const cpu = new Cpu()
    cpu.mem[0x40000 + 0x105] = 0x77
    cpu.load(0x4000, 0x200, Uint8Array.from([0x34, 0x12, 0x00, 0x50]))
    run([0x26, 0xd7], { es: 0x4000, ds: 0, bx: 0x100, al: 5 }, cpu) // es: xlatb
    expect(cpu.al).toBe(0x77)
    run([0xc4, 0x1c], { ds: 0x4000, si: 0x200 }, cpu) // les bx,[si]
    expect([cpu.bx, cpu.es]).toEqual([0x1234, 0x5000])
  })

  it('386: 32-bit ALU, MOVZX/MOVSX, SHLD, SIB addressing', () => {
    let c = run([0x66, 0x01, 0xd8], { eax: 0xffffffff, ebx: 1 }) // add eax,ebx
    expect([c.eax, flagsOf(c, CF | ZF)]).toEqual([0, CF | ZF])
    c = run([0x66, 0x0f, 0xbf, 0xc3], { bx: 0x8001 }) // movsx eax,bx
    expect(c.eax).toBe(0xffff8001)
    c = run([0x0f, 0xb6, 0xc3], { ax: 0xffff, bl: 0x80 }) // movzx ax,bl
    expect(c.ax).toBe(0x80)
    c = run([0x66, 0x0f, 0xa4, 0xd8, 0x04], { eax: 0x12345678, ebx: 0x9abcdef0 }) // shld eax,ebx,4
    expect(c.eax).toBe(0x23456789)
    const cpu = new Cpu()
    cpu.load(0x3000, 0x30, Uint8Array.from([0xcd, 0xab]))
    run([0x67, 0x8b, 0x04, 0x58], { ds: 0x3000, eax: 0x10, ebx: 0x10 }, cpu) // mov ax,[eax+ebx*2]
    expect(cpu.ax).toBe(0xabcd)
  })

  it('INT goes to onInt, then the IVT; unhandled INT, x87 and the step limit throw', () => {
    const seen = []
    let c = run([0xcd, 0x21], { ah: 0x30 }, new Cpu({ onInt: (n, k) => { seen.push([n, k.ah]); k.ax = 5; return true } }))
    expect(seen).toEqual([[0x21, 0x30]])
    expect(c.ax).toBe(5)
    const cpu = new Cpu()
    cpu.load(0x5000, 0, Uint8Array.from([0x40, 0xcf])) // handler: inc ax; iret
    cpu.mem[0x80 * 4 + 2] = 0x00; cpu.mem[0x80 * 4 + 3] = 0x50
    c = run([0xcd, 0x80], { ax: 1 }, cpu)
    expect(c.ax).toBe(2)
    expect(() => run([0xcd, 0x13])).toThrow(/unhandled INT 13/)
    expect(() => run([0xd9, 0xe8])).toThrow(/x87/) // fld1
    expect(() => run([0xeb, 0xfe])).toThrow(CpuError) // jmp $
  })

  it('traps replace code and return far', () => {
    const cpu = new Cpu()
    cpu.addTrap(0x6000, 0x10, (k) => { k.ax = 0xbeef })
    // CALLF 6000:0010
    run([0x9a, 0x10, 0x00, 0x00, 0x60], {}, cpu)
    expect(cpu.ax).toBe(0xbeef)
  })
})

describe('emu: instruction coverage of the shipped code', () => {
  it('every instruction in the classified code of all 9 units has a handler', () => {
    const units = BOOT_ORDER.map((m) => [m, parseRko(readAsset(`${m}.RKO`)).code])
    units.push(['L2.EXE', parseMz(readAsset('L2.EXE')).image])
    const missing = new Map()
    let total = 0
    for (const [name, bytes] of units) {
      const asm = readFileSync(join(REPO_ROOT, 'asm', `${name}.asm`), 'utf8')
      for (const line of asm.split('\n')) {
        const m = /^ {4}([A-Za-z]+)\b.*;@([0-9a-f]+)\s*$/.exec(line)
        if (!m || m[1] === 'db' || m[1] === 'dw' || m[1] === 'dd') continue
        const insn = decode(bytes, parseInt(m[2], 16))
        total++
        if (!isImplemented(insn)) missing.set(insn.mnemonic, (missing.get(insn.mnemonic) ?? 0) + 1)
      }
    }
    expect(total).toBeGreaterThan(35000)
    expect([...missing]).toEqual([])
  })
})

describe('bind: the 8 modules in BOOT.RKB order', () => {
  let machine
  beforeAll(() => {
    machine = bindModules({ readModule: (n) => readAsset(`${n}.RKO`) })
  })

  it('lays out shared chunks from 1000h in bind order and code segments without overlap', () => {
    let off = 0x1000
    let prevEnd = 0
    for (const name of BOOT_ORDER) {
      const m = machine.modules[name]
      expect(m.sharedBase).toBe(off)
      off += m.sharedSize
      expect(m.codeSeg * 16).toBeGreaterThanOrEqual(prevEnd)
      prevEnd = m.codeSeg * 16 + m.codeSize
    }
    expect(machine.modules.VGA.sharedBase).toBe(0x1016) // AUTORUN's chunk is 22 bytes
  })

  it('resolves every import except the three names no module exports', () => {
    expect(machine.unresolved.map((u) => `${u.module}:${u.name}`)).toEqual([
      'TEXT:BOB', 'PROCESS:fLeavingIce', 'PROCESS:fLeavingIce', 'PROCESS:fLeavingIce',
    ])
    // kernel behaviour: the add-word operand is overwritten with UnresolvedExternalTrap's offset
    const p = machine.modules.PROCESS
    expect(machine.cpu.read16(p.codeSeg, 0x7a8)).toBe(UNRESOLVED_OFF)
    expect(machine.duplicates).toEqual([{ name: 'LoadStyle', module: 'GAL', first: 'L2' }])
    expect(machine.sym('LoadStyle').module).toBe('L2')
  })

  it('every name relocation patched the export address rko.js names; far calls land on exports', () => {
    const cpu = machine.cpu
    let farCalls = 0
    let checked = 0
    for (const name of BOOT_ORDER) {
      const mod = machine.modules[name]
      const { rko, codeSeg } = mod
      for (const rel of rko.codeNameRelocs) {
        const sym = machine.symbols.get(rel.name.toLowerCase())
        if (!sym) continue
        const t = rel.targetOffset
        const orig = rko.code[t] | (rko.code[t + 1] << 8)
        const now = cpu.read16(codeSeg, t)
        if (rel.mode === 'set-segment') expect(now).toBe(sym.seg)
        else expect(now).toBe((orig + sym.off) & 0xffff)
        checked++
        if (rel.mode === 'set-segment' && (rko.code[t - 3] === 0x9a || rko.code[t - 3] === 0xea)) {
          const insn = decode(cpu.mem, (codeSeg << 4) + t - 3)
          expect(insn.flow).toMatch(/-far$/)
          expect([insn.operands[0].seg, insn.operands[0].off]).toEqual([sym.seg, sym.off])
          farCalls++
        }
      }
    }
    expect(checked).toBe(1426 - 4)
    expect(farCalls).toBe(449)
  })

  it('simple relocations: mode 1 adds the chunk base, mode 0 = shared seg, mode 2 = own segment', () => {
    const cpu = machine.cpu
    for (const name of BOOT_ORDER) {
      const { rko, codeSeg, sharedBase } = machine.modules[name]
      for (const rel of rko.codeSimpleRelocs) {
        const t = rel.targetOffset
        const orig = rko.code[t] | (rko.code[t + 1] << 8)
        const want = rel.mode & 1 ? (orig + sharedBase) & 0xffff : rel.mode & 2 ? codeSeg : SHARED_SEG
        expect(cpu.read16(codeSeg, t)).toBe(want)
      }
      for (const rel of rko.sharedSimpleRelocs) {
        const t = rel.targetOffset
        const orig = rko.sharedChunk[t] | (rko.sharedChunk[t + 1] << 8)
        const want = rel.mode & 1 ? (orig + sharedBase) & 0xffff : SHARED_SEG
        expect(cpu.read16(SHARED_SEG, sharedBase + t)).toBe(want)
      }
    }
  })

  it('kernel publics are trap stubs that throw until a handler is supplied', () => {
    expect(machine.sym('PrintF').seg).toBe(KERNEL_SEG)
    machine.cpu.load(0x9800, 0, Uint8Array.from([0x9a, ...le(machine.sym('PrintF').off), ...le(KERNEL_SEG), 0xcb]))
    expect(() => machine.call({ seg: 0x9800, off: 0 })).toThrow(/PrintF called \(no handler\)/)
    machine.kernel.PrintF = (cpu) => { cpu.ax = 0x4242 }
    machine.call({ seg: 0x9800, off: 0 })
    expect(machine.cpu.ax).toBe(0x4242)
    delete machine.kernel.PrintF
  })
})

const le = (v) => [v & 0xff, (v >> 8) & 0xff]

// ------------------------------------------------------------------ real routines end to end

describe('real routines on the emulated original', () => {
  let machine
  let cpu
  let pmaskSeg
  const STRIDE = 0x50 // 640 px
  const ROWS = 64
  beforeAll(() => {
    machine = bindModules({ readModule: (n) => readAsset(`${n}.RKO`) })
    cpu = machine.cpu
    pmaskSeg = machine.alloc(STRIDE * ROWS)
    const pm = machine.sym('PMASK')
    cpu.write16(pm.seg, pm.off + 0, STRIDE) // +0 bytes per row
    cpu.write16(pm.seg, pm.off + 6, pmaskSeg) // +6 bitmap segment
  })

  // deterministic PRNG
  let seed = 12345
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed >>> 8 }
  const fillMask = (density) => {
    for (let i = 0; i < STRIDE * ROWS; i++) {
      let b = 0
      for (let k = 0; k < 8; k++) if ((rnd() & 0xff) < density) b |= 1 << k
      cpu.mem[(pmaskSeg << 4) + i] = b
    }
  }
  const pixel = (x, y) => cpu.mem[(pmaskSeg << 4) + ((STRIDE * y + (x >> 3)) & 0xffff)] & (0x80 >> (x & 7))

  it('PROCESS TestTerrainBit (0xD2B): AL = PMASK byte & (80h >> (CX & 7)), AH = mask, ZF', () => {
    fillMask(128)
    for (let i = 0; i < 2000; i++) {
      const x = rnd() % (STRIDE * 8)
      const y = rnd() % ROWS
      machine.call(['PROCESS', 0xd2b], { far: false, regs: { ds: SHARED_SEG, cx: x, dx: y } })
      expect(cpu.ah).toBe(0x80 >> (x & 7))
      expect(cpu.al).toBe(pixel(x, y))
      expect(cpu.zf).toBe(pixel(x, y) ? 0 : 1)
      expect(cpu.di).toBe(STRIDE * y + (x >> 3))
    }
  })

  /** JS reading of ProbeTerrainHeight (PROCESS 0x4E7F-0x4F10). */
  function probeModel(x, y) {
    const solid = (row) => pixel(x, row & 0xffff) !== 0
    const bit = 0x80 >> (x & 7)
    if (solid(y - 1)) {
      for (const k of [2, 3, 4, 5]) if (!solid(y - k)) return { dx: y - k + 1, al: 0, ah: bit, cf: 0, zf: 0 }
      return { dx: y, al: bit, ah: bit, cf: 1, zf: 0 }
    }
    for (const k of [0, 1, 2, 3]) if (solid(y + k)) return { dx: y + k, al: bit, ah: bit, cf: 0, zf: 0 }
    return { dx: y + 3, al: 0, ah: 0, cf: 0, zf: 1 }
  }

  it('PROCESS ProbeTerrainHeight (0x4E7F) matches a JS model on random terrain', () => {
    const lem = machine.sym('Lemmings') // a lemming record in VGA's shared chunk
    let n = 0
    for (const density of [40, 128, 220]) {
      fillMask(density)
      for (let i = 0; i < 1500; i++) {
        const facing = rnd() & 1 ? 1 : 0xffff
        const x = 1 + (rnd() % (STRIDE * 8 - 2))
        const y = 6 + (rnd() % (ROWS - 10))
        cpu.write16(lem.seg, lem.off + 4, facing)
        machine.call(['PROCESS', 0x4e7f], { far: false, regs: { ds: SHARED_SEG, si: lem.off, cx: x, dx: y } })
        const want = probeModel((x + (facing === 1 ? 1 : -1)) & 0xffff, y)
        expect({ dx: cpu.dx, al: cpu.al, ah: cpu.ah, cf: cpu.cf, zf: cpu.zf }).toEqual(want)
        expect(cpu.cx).toBe((x + (facing === 1 ? 1 : -1)) & 0xffff) // CX += facing (record +4)
        expect(cpu.bp).toBe(y)
        n++
      }
    }
    expect(n).toBe(4500)
  })

  it('PROCESS ISqrt32 (0x9C36): CX = floor(sqrt(DX:AX)), BX = 0, DX:AX = remainder', () => {
    const values = [0, 1, 2, 3, 4, 15, 16, 17, 0xffff, 0x10000, 0x3fffffff, 0x40000000, 0xfffe0001, 0xffffffff]
    for (let i = 0; i < 1000; i++) values.push(i * i, i * i - 1, rnd() * 256 + (rnd() & 0xff))
    for (let v of values) {
      v >>>= 0
      machine.call(['PROCESS', 0x9c36], { far: false, regs: { dx: v >>> 16, ax: v & 0xffff } })
      const root = Math.floor(Math.sqrt(v))
      expect(cpu.cx).toBe(root)
      expect(cpu.bx).toBe(0)
      expect(((cpu.dx << 16) | cpu.ax) >>> 0).toBe(v - root * root)
    }
  })

  it('LOAD LoadFile decompresses GSCM files exactly like gscm.js (DOS INT 21h stubbed)', () => {
    for (const path of ['LEVELS/LEVEL000.DAT', 'FRONTEND/SCREENS/MENU.DAT', 'STYLES/MEDIEVAL.DAT']) {
      const file = readAsset(path)
      const ref = gscmDecompress(file)
      const calls = []
      let pos = 0
      let open = false
      cpu.onInt = (n, c) => {
        if (n !== 0x21) return false
        calls.push(c.ah)
        switch (c.ah) {
          case 0x3d: {
            let s = ''
            for (let o = c.dx; c.read8(c.ds, o); o++) s += String.fromCharCode(c.read8(c.ds, o))
            if (s !== path) { c.ax = 2; c.cf = 1; return true }
            open = true; pos = 0; c.ax = 5; c.cf = 0; return true
          }
          case 0x3f: {
            expect(c.bx).toBe(5)
            const k = Math.min(c.cx, file.length - pos)
            for (let i = 0; i < k; i++) c.write8(c.ds, c.dx + i, file[pos + i])
            pos += k; c.ax = k; c.cf = 0; return true
          }
          case 0x42: {
            pos = [0, pos, file.length][c.al] + (((c.cx << 16) | c.dx) >>> 0)
            c.dx = pos >>> 16; c.ax = pos & 0xffff; c.cf = 0; return true
          }
          case 0x3e: open = false; c.cf = 0; return true
          default: throw new Error(`INT 21h AH=${c.ah.toString(16)}`)
        }
      }
      const nameSeg = machine.alloc(64)
      cpu.load(nameSeg, 0, new TextEncoder().encode(`${path}\0`))
      const dst = machine.alloc(ref.length)
      machine.call('LoadFile', { regs: { dx: nameSeg, si: 0, es: dst, di: 0 } })
      expect(cpu.cf).toBe(0)
      expect(open).toBe(false)
      const out = cpu.dump(dst, 0, ref.length)
      expect(Buffer.from(out).equals(Buffer.from(ref))).toBe(true)
      // cache attempt (open, length, rewind; AllocMem(EMS) fails; close), then the DOS path
      expect(calls.slice(0, 5)).toEqual([0x3d, 0x42, 0x42, 0x3e, 0x3d])
      cpu.onInt = null
    }
  })
})
