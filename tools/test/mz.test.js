import { describe, it, expect } from 'vitest'
import { parseMz, serializeMz } from '../src/lib/mz.js'
import { readAsset } from './testutil.js'
import { ORIGINAL_SHA256, sha256 } from './originals.js'

describe('parseMz / serializeMz on L2.EXE', () => {
  const bytes = readAsset('L2.EXE')
  const mz = parseMz(bytes)

  it('reads the header values documented in docs/lemmings_2_toolchain_and_decompilation_plan.md', () => {
    expect(mz.header.e_cs).toBe(0)
    expect(mz.header.e_ip).toBe(0)
    expect(mz.header.e_ss).toBe(0x040b)
    expect(mz.header.e_sp).toBe(0x0200)
    expect(mz.header.e_minalloc).toBe(0x09f6)
    expect(mz.header.e_csum).toBe(0)
    expect(mz.header.e_lfarlc).toBe(0x1c)
    expect(mz.relocs.length).toBe(121)
  })

  it('accounts for the whole file: header exactly filled by the relocation table, no overlay', () => {
    expect(mz.preRelocBytes.length).toBe(0)
    expect(mz.headerPadding.length).toBe(0)
    expect(mz.overlay.length).toBe(0)
    expect(512 + mz.image.length).toBe(bytes.length)
  })

  it('the entry point loads DS from a relocated segment (MOV AX,imm16 / MOV DS,AX)', () => {
    expect([...mz.image.subarray(0, 5)]).toEqual([0xb8, 0xee, 0x01, 0x8e, 0xd8])
    // The imm16 at image offset 1 is patched with the load segment at run time.
    expect(mz.relocs).toContainEqual({ offset: 1, segment: 0 })
  })

  it('round-trips byte-identically', () => {
    const out = serializeMz(mz)
    expect(out.length).toBe(bytes.length)
    expect(sha256(out)).toBe(ORIGINAL_SHA256['L2.EXE'])
  })
})
