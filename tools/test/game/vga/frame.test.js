// End to end, a real level: the original (emulator) sets the level up (StartNewGame, which also
// draws the background into VRAM) and runs InitProcess + ticks + the game's frame drawing
// sequence (L2.RKO MainLoop 0x4EE..0x502: DrawLemmSprites, DrawBOBs, ResetBOBLst, DrawLemmings,
// DrawPanel; then DrawCursor 0x67C); the JS side builds the same level with src/game/l2/setup.js,
// runs the JS InitProcess / InitALemming / ProcessLemmings / DrawLemmSprites and the VGA.RKO
// transcriptions (terrain edits, AddBOB, DrawPointList, DrawExpPoints, DrawBOBs, DrawLemmings,
// panel, text, cursor). Memory and VRAM (planes, registers, port log) must be identical after
// every tick and frame. The JS VGA model starts as a copy of the emulator's after the setup (the
// background drawing is tested in background*.test.js).
// VGA_PNG_DIR=<dir> writes the final screens (JS model) as PNGs.
import { describe, it, expect } from 'vitest'
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { createMachine, runSession, runStartNewGame, diffMemory, readGameFile } from '../l2/harness.js'
import { hookVga } from './drawharness.js'
import { readAsset } from '../../testutil.js'
import { SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { getRegistry } from '../../../src/game/lemmings/registry.js'
import { InitProcess, InitALemming } from '../../../src/game/lemmings/top/level.js'
import { ProcessLemmings } from '../../../src/game/lemmings/process.js'
import { DrawLemmSprites } from '../../../src/game/lemmings/top/draw.js'
import { setupLevel } from '../../../src/game/l2/setup.js'
import { createLevelWorld } from '../../../src/game/l2/adapter.js'
import { createVgaHw } from '../../../src/game/vga/hw.js'
import { vgaToRgba, vramAreaToRgba } from '../../../src/game/vga/image.js'
import { DrawBOBs, ResetBOBLst, DrawLemmings } from '../../../src/game/vga/bobs.js'
import { DrawPanel } from '../../../src/game/vga/panel.js'
import { DrawCursor, CursorON } from '../../../src/game/vga/cursor.js'
import { VS } from '../../../src/game/vga/segs.js'

// other modules' routines: stubbed identically on both sides
const STUBS = {
  PlayTune: {}, CheckBackCollision: {},
  AnimateObject: { fn: (rd16, { di }) => ({ zf: rd16(di + 6) & 1, bx: 0 }) },
}
const PNG_DIR = process.env.VGA_PNG_DIR

function png({ width, height, data }) {
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1)
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, body) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length)
    const tb = Buffer.concat([Buffer.from(type), body])
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(tb))
    return Buffer.concat([len, tb, c])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

function vgaDiffs(e, j, max = 6) {
  const out = []
  for (let p = 0; p < 4; p++) {
    if (Buffer.from(e.planes[p].buffer).equals(Buffer.from(j.planes[p].buffer))) continue
    for (let i = 0; i < 0x10000 && out.length < max; i++) if (e.planes[p][i] !== j.planes[p][i]) out.push(`VRAM plane ${p} +${i.toString(16)}: emu=${e.planes[p][i].toString(16)} js=${j.planes[p][i].toString(16)}`)
  }
  const regs = (v) => [...v.seq, '|', ...v.gc, '|', ...v.latch].join(',')
  if (regs(e) !== regs(j)) out.push(`VGA registers emu [${regs(e)}] js [${regs(j)}]`)
  const log = (v) => v.log.map((x) => x.join(' ')).join(';')
  if (log(e) !== log(j)) out.push(`port logs differ (${e.log.length} vs ${j.log.length} entries)`)
  e.log.length = 0; j.log.length = 0
  return out
}

describe('real level frame: ticks + the game\'s drawing sequence, original vs JS', () => {
  for (const [level, ticks] of [[5, 300], [47, 300], [100, 200]]) {
    it(`LEVEL${String(level).padStart(3, '0')}: ${ticks} ticks, a frame every 10`, { timeout: 30000 }, () => {
      const h = createMachine()
      const emuVga = createVgaHw()
      hookVga(h.cpu, emuVga)
      runSession(h)
      runStartNewGame(h, { level })
      const dp = h.machine.sym('DrawPanel')
      h.cpu.traps.delete(h.cpu.lin(dp.seg, dp.off))
      h.cpu.flushCache()
      const log = { emu: [], js: [] }
      for (const [name, s] of Object.entries(STUBS)) {
        const t = h.machine.sym(name)
        h.cpu.addTrap(t.seg, t.off, (c) => {
          log.emu.push(name)
          const o = s.fn?.((off) => h.cpu.read16(SHARED_SEG, off), { di: c.di })
          if (o) c.set(o)
        }, 'far')
      }
      const m = setupLevel({ readModule: (n) => readAsset(`${n}.RKO`), readFile: readGameFile, level })
      const ext = Object.fromEntries(Object.entries(STUBS).map(([name, s]) => [name, (w, regs) => { log.js.push(name); return s.fn?.(w.rd16, regs) }]))
      ext.GetMemPointer = (w, { bx = 0, ax = 0, dx = 0 } = {}) => {
        const r = m.kmem.pointer(bx, ((dx << 16) | ax) >>> 0)
        return r.ok ? { cf: 0, es: r.es, di: r.di } : { cf: 1, ax: r.ax }
      }
      const w = createLevelWorld(m, { registry: getRegistry(), ext })
      w.vga = createVgaHw()
      w.vga.copyFrom(emuVga)
      emuVga.log.length = 0; w.vga.log.length = 0
      expect(diffMemory(h, m.mem)).toEqual([])

      const call = (name) => h.call(name)
      const check = (what) => {
        const d = [...diffMemory(h, m.mem, 5).map((x) => `${x.where}: emu=${x.emu.toString(16)} js=${x.js.toString(16)}`), ...vgaDiffs(emuVga, w.vga)]
        if (d.length) expect(d, what).toEqual([])
      }
      call('InitProcess'); InitProcess(w)
      check('InitProcess')
      let frames = 0
      for (let t = 0; t < ticks; t++) {
        call('InitALemming'); InitALemming(w)
        call('ProcessLemmings'); ProcessLemmings(w)
        check(`tick ${t}`)
        if (t % 10 !== 9) continue
        frames++
        call('DrawLemmSprites'); DrawLemmSprites(w)
        check(`tick ${t} DrawLemmSprites`)
        call('DrawBOBs'); DrawBOBs(w)
        call('ResetBOBLst'); ResetBOBLst(w)
        call('DrawLemmings'); DrawLemmings(w)
        check(`tick ${t} DrawBOBs/DrawLemmings`)
        call('DrawPanel'); DrawPanel(w)
        check(`tick ${t} DrawPanel`)
        if (frames === 1) { call('CursorON'); CursorON(w) }
        w.wr16(w.at.VGA + VS.CURSOR, 0x40 + t % 0xf0); w.wr16(w.at.VGA + VS.CURSOR + 2, 0x20 + t % 0xa0)
        h.cpu.write16(SHARED_SEG, w.at.VGA + VS.CURSOR, 0x40 + t % 0xf0); h.cpu.write16(SHARED_SEG, w.at.VGA + VS.CURSOR + 2, 0x20 + t % 0xa0)
        call('DrawCursor'); DrawCursor(w)
        check(`tick ${t} DrawCursor`)
      }
      expect(log.js).toEqual(log.emu)
      expect(w.rd16(w.at.TotalReleased)).toBeGreaterThan(5)
      if (PNG_DIR) {
        const tag = `level${String(level).padStart(3, '0')}`
        // the DAC is still black (the fade-in comes later): show the level palette
        for (let i = 0; i < 0x300; i++) w.vga.dac[i] = w.rd8(w.at.LevelPalette + i) & 0x3f
        let nz = 0
        for (let p = 0; p < 4; p++) for (const b of w.vga.planes[p]) if (b) nz++
        console.log(tag, 'nonzero VRAM bytes', nz, 'released', w.rd16(w.at.TotalReleased))
        writeFileSync(`${PNG_DIR}/${tag}-screen.png`, png(vgaToRgba(w.vga)))
        const page = w.rd16(w.at.VGA + VS.drawPage)
        writeFileSync(`${PNG_DIR}/${tag}-drawpage.png`, png(vramAreaToRgba(w.vga, (page - 0x60 * 0x10) & 0xffff, 0xd8)))
        writeFileSync(`${PNG_DIR}/${tag}-panel.png`, png(vramAreaToRgba(w.vga, 0, 0x29)))
      }
    })
  }
})
