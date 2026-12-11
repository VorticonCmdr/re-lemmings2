// The JS record layout and shared-segment layout agree with their sources of truth.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from '../../testutil.js'
import { L, L_SIZE, LEMMING_SIZE } from '../../../src/game/lemmings/record.js'
import { BIND_ORDER } from '../../../src/game/lemmings/world.js'
import { BOOT_ORDER, SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { setup } from './harness/index.js'

const TYPE_SIZE = { byte: 1, word: 2, far: 4, dword: 4 }

describe('lemming record layout', () => {
  it('matches docs/asm/structs.json Lemming (offsets and sizes)', () => {
    const structs = JSON.parse(readFileSync(join(REPO_ROOT, 'docs/asm/structs.json'), 'utf8')).structs
    const s = structs.Lemming
    expect(parseInt(s.size, 16)).toBe(LEMMING_SIZE)
    const byOffset = new Map(s.fields.map((f) => [parseInt(f.offset, 16), f]))
    for (const [name, off] of Object.entries(L)) {
      const f = byOffset.get(off)
      expect(f, `structs.json has a field at +${off.toString(16)} (${name})`).toBeTruthy()
      expect(TYPE_SIZE[f.type], `size of +${off.toString(16)}`).toBe(L_SIZE[name])
    }
  })

  it('computeLayout reproduces bind.js: order, chunk bases and import addresses', () => {
    expect(BIND_ORDER).toEqual(BOOT_ORDER)
    const h = setup()
    for (const name of BIND_ORDER) expect(h.layout.bases[name]).toBe(h.machine.modules[name].sharedBase)
    for (const name of ['Lemmings', 'CurrentStyle', 'FXNumber', 'DRAW', 'ChainBase', 'PMASK', 'TotalReleased', 'TotalIn', 'ChainCount', 'LemmingLoadList']) {
      const sym = h.machine.sym(name)
      expect(sym.seg).toBe(SHARED_SEG)
      expect(h.at[name], name).toBe(sym.off)
    }
  })
})
