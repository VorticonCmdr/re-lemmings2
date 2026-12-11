// The hand-named offsets of src/game/l2/layout.js against the modules' real exports, and the
// setup machine's segment layout against bind.js's.
import { describe, it, expect } from 'vitest'
import { bindModules, SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { readAsset } from '../../testutil.js'
import { L2V, VGAV } from '../../../src/game/l2/layout.js'
import { createSetupMachine } from '../../../src/game/l2/machine.js'
import { readGameFile } from './harness.js'

const readModule = (n) => readAsset(`${n}.RKO`)

describe('l2 layout', () => {
  const b = bindModules({ readModule })
  const check = (mod, table, pairs) => {
    for (const [key, exp] of pairs) {
      const s = b.symbols.get(exp.toLowerCase())
      expect(s, exp).toBeTruthy()
      expect(s.seg, exp).toBe(SHARED_SEG)
      expect(s.off, `${key} = ${exp}`).toBe(b.modules[mod].sharedBase + table[key])
    }
  }
  it('L2V names that are L2.RKO exports sit at the export', () => {
    check('L2', L2V, [
      ['INPUT', 'INPUT'], ['GALData', 'GALData'], ['MEM', 'MEM'], ['SpriteAlloc', 'SpriteAlloc'],
      ['SpriteSize', 'SpriteSize'], ['MaxBlockAlloc', 'MaxBlockAlloc'], ['CurrentStyle', 'CurrentStyle'],
      ['QSFlag', 'QSFlag'], ['ObjList', 'ObjList'], ['CollIndex', 'CollIndex'], ['pObjList', 'pObjList'],
      ['ObjX', 'ObjX'], ['ObjY', 'ObjY'], ['Keys', 'Keys'], ['IconValsLive', 'IconVals'],
      ['FillTable', 'FillTable'], ['SCREEN1', 'SCREEN1'], ['MAP1', 'MAP1'], ['ChainRecords', 'ChainBase'],
    ])
  })
  it('VGAV names that are VGA.RKO exports sit at the export', () => {
    check('VGA', VGAV, [['MAP', 'MAP'], ['SCREEN', 'SCREEN'], ['CursorX', 'CURSOR'],
      ['BlockDataSegVar', 'BlockDataSeg'], ['SpriteShapeSegVar', 'SpriteShapeSeg']])
  })
  it('the setup machine uses bind.js segments (code, heap) and the bound shared image', () => {
    const m = createSetupMachine({ readModule, readFile: readGameFile })
    expect(m.heapSeg).toBe(b.heapSeg)
    for (const [n, md] of Object.entries(b.modules)) expect(m.codeSeg[n], n).toBe(md.codeSeg)
    const emu = b.cpu.mem
    const lin = SHARED_SEG << 4
    expect(Buffer.from(m.mem.subarray(lin, lin + 0x10000)).equals(Buffer.from(emu.subarray(lin, lin + 0x10000)))).toBe(true)
  })
})
