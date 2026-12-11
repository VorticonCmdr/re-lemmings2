// world.js computeLayout/bindImage: the port's own (emulator-free) binder must produce exactly
// the memory tools/src/lib/x86/bind.js builds for the emulator - the code segment the lemming
// routines read their tables from (incl. over-reads past them) and the initial shared segment.
import { describe, it, expect } from 'vitest'
import { bindModules, BOOT_ORDER, KERNEL_PUBLICS as BIND_PUBLICS, KERNEL_SEG, SHARED_SEG, CODE_SEG_START, UNRESOLVED_OFF } from '../../../src/lib/x86/bind.js'
import { computeLayout, bindImage, BIND, BIND_ORDER, KERNEL_PUBLICS } from '../../../src/game/lemmings/world.js'
import { readAsset } from '../../testutil.js'

const read = (n) => readAsset(`${n}.RKO`)

describe('world: bound memory image', () => {
  const machine = bindModules({ readModule: read })
  const mem = machine.cpu.mem

  it('uses bind.js constants', () => {
    expect(BIND_ORDER).toEqual(BOOT_ORDER)
    expect(KERNEL_PUBLICS).toEqual(BIND_PUBLICS)
    expect(BIND).toEqual({ KERNEL_SEG, SHARED_SEG, CODE_SEG_START, UNRESOLVED_OFF })
  })

  it('every module: code segment and relocated code identical to the emulator', () => {
    const img = bindImage(read)
    for (const name of BIND_ORDER) {
      const mod = img.modules[name]
      expect(mod.codeSeg, name).toBe(machine.modules[name].codeSeg)
      expect(mod.sharedBase, name).toBe(machine.modules[name].sharedBase)
      const lin = mod.codeSeg << 4
      expect(Buffer.from(mod.code).equals(Buffer.from(mem.subarray(lin, lin + mod.code.length))), name).toBe(true)
    }
    expect(img.unresolved.map((u) => `${u.module}:${u.name}`).sort()).toEqual(machine.unresolved.map((u) => `${u.module}:${u.name}`).sort())
  })

  it('processCode = the 64 KB PROCESS code segment as the CPU sees it (1490 relocated bytes differ from the blob)', () => {
    const { processCode } = computeLayout(read)
    const lin = machine.modules.PROCESS.codeSeg << 4
    expect(Buffer.from(processCode).equals(Buffer.from(mem.subarray(lin, lin + 0x10000)))).toBe(true)
    const blob = machine.modules.PROCESS.rko.code
    let d = 0
    for (let i = 0; i < blob.length; i++) if (blob[i] !== processCode[i]) d++
    expect(d).toBe(1490)
  })

  it('shared = the initial shared segment from 1000h (all chunks, relocated)', () => {
    const { shared, at } = computeLayout(read)
    const lin = SHARED_SEG << 4
    expect(Buffer.from(shared.subarray(0x1000)).equals(Buffer.from(mem.subarray(lin + 0x1000, lin + 0x10000)))).toBe(true)
    expect(at.fLeavingIce).toBe(UNRESOLVED_OFF)
  })
})
