// End to end on real levels: the level set up on both sides (original StartNewGame in the
// emulator, the l2 tree in JS - memory identical), then the screen built and scrolled as the
// game's frame loop does it, each side on its own (no copying between them except the output
// of L2's MoveScreen, which is the L2 main-loop's routine): ClearVRAM, SetMode, DrawTheBack, the
// two start-up ReplaceBack/SwapBuffers, then per frame MoveScreen (cursor at a screen edge,
// emulator) -> ReplaceBack, DrawStrips, FadePalette, PrepareForDraw, DrawABackBlock for every
// block object (AnimateBlockObject every third frame), SwapBuffers, SetScroll - scrolling in all
// four directions. After every frame memory, VRAM, VGA registers and the port log must be
// identical. Then the displayed picture (vgaToRgba: CRTC start, pel panning, split, DAC) is
// compared with the inspector's terrain renderer (src/game/world/terrain.js) for the same view.
// VGA_PNG_DIR=<dir> also writes the screens and background pages as PNGs.
import { describe, it, expect } from 'vitest'
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { levelPair, blockPieces } from './background-harness.js'
import { diffMemory } from '../l2/harness.js'
import { readAsset } from '../../testutil.js'
import { gscmDecompress } from '../../../src/lib/gscm.js'
import { parseLevel } from '../../../src/lib/level.js'
import { parseStyle } from '../../../src/lib/style.js'
import { buildTerrain } from '../../../src/game/world/terrain.js'
import { V, SCRF } from '../../../src/game/vga/layout.js'
import { PrepareForDraw } from '../../../src/game/vga/draw.js'
import { DrawTheBack, DrawABackBlock, AnimateBlockObject, ClearVRAM } from '../../../src/game/vga/background.js'
import { ReplaceBack, DrawStrips, SetScroll, WaitBlank } from '../../../src/game/vga/scroll.js'
import { SetMode, FadePalette } from '../../../src/game/vga/palette.js'
import { vgaToRgba, vramAreaToRgba } from '../../../src/game/vga/image.js'

const STYLES = ['CLASSIC', 'BEACH', 'CAVEMAN', 'CIRCUS', 'EGYPTIAN', 'HIGHLAND', 'MEDIEVAL', 'OUTDOOR', 'POLAR', 'SHADOW', 'SPACE', 'SPORTS']
const SWAP_FLAG = 0x54a2 // L2 chunk
const PNG_DIR = process.env.VGA_PNG_DIR

/** L2.RKO SwapBuffers (0x375C) on a world - the same transcription as src/game/l2/setup.js's */
function SwapBuffersJs(w) {
  const L = w.at.L2
  if (w.rd16(L + SWAP_FLAG) !== 0xff) return
  w.wr16(L + SWAP_FLAG, 0)
  const SC = w.at.SCREEN
  const S1 = w.at.SCREEN1
  const f = w.rd16(SC + 0x20)
  if (f & 0xc0) {
    if (f & 0x40) w.wr16(S1 + 0x20, w.rd16(S1 + 0x20) | 1)
    const ax = w.rd16(SC + 8); const cx = w.rd16(SC + 0x0a); const dx = w.rd16(SC + 6)
    w.wr16(SC + 6, ax); w.wr16(SC + 8, cx); w.wr16(SC + 0x0a, dx)
    w.wr16(S1 + 6, ax); w.wr16(S1 + 8, cx); w.wr16(S1 + 0x0a, dx)
  } else {
    const ax = w.rd16(SC + 6); w.wr16(SC + 6, w.rd16(SC + 8)); w.wr16(SC + 8, ax)
    const bx = w.rd16(S1 + 6); w.wr16(S1 + 6, w.rd16(S1 + 8)); w.wr16(S1 + 8, bx)
  }
  WaitBlank(w)
}

function png(img) {
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c })
  const crc = (b) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0 }
  const chunk = (type, data) => {
    const t = Buffer.from(type)
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0); t.copy(out, 4); data.copy(out, 8)
    out.writeUInt32BE(crc(Buffer.concat([t, data])), 8 + data.length)
    return out
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(img.width, 0); ihdr.writeUInt32BE(img.height, 4); ihdr[8] = 8; ihdr[9] = 6
  const raw = Buffer.alloc((img.width * 4 + 1) * img.height)
  for (let y = 0; y < img.height; y++) Buffer.from(img.data.buffer, y * img.width * 4, img.width * 4).copy(raw, y * (img.width * 4 + 1) + 1)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

/** scroll script: cursor positions at the screen edges (MoveScreen tests x 18h/158h, y 8/D0h) */
const SCRIPT = [
  ...Array(14).fill([0x158, 0x60]), ...Array(6).fill([0xa0, 0xd0]), ...Array(9).fill([0x18, 0x60]),
  ...Array(4).fill([0xa0, 0x08]), ...Array(5).fill([0x158, 0xd0]), ...Array(5).fill([0x18, 0x08]), ...Array(3).fill([0xa0, 0x60]),
]

describe('real level: set up, drawn and scrolled - JS identical to the original', () => {
  for (const level of [10, 38, 110]) {
    it(`LEVEL${String(level).padStart(3, '0')}`, { timeout: 30000 }, () => {
      const h = levelPair(level)
      const { at, A, w } = h
      expect(diffMemory(h.emu, h.m.mem, 4)).toEqual([])
      h.sync() // LOAD.RKO's file scratch and the harness's driver pointer (not part of the setup's result)
      const L = at.L2
      const steps = []
      const both = (label, emuFn, jsFn) => { emuFn(); jsFn(); steps.push(label) }
      const vga = (name, js, regs = {}) => both(name, () => h.call(name, regs), () => js(w, regs))
      const check = (ctx) => {
        const d = h.diffs(8)
        if (d.length) throw new Error(`LEVEL ${level} differs after ${ctx} (steps ${steps.slice(-8).join(', ')})\n  ${d.join('\n  ')}`)
        h.clearLogs()
      }
      const swap = () => {
        h.w16(L + SWAP_FLAG, 0xff); w.wr16(L + SWAP_FLAG, 0xff)
        both('SwapBuffers', () => h.call(['L2', 'SwapBuffers']), () => SwapBuffersJs(w))
      }
      // start-up (StartNewGame's video part)
      vga('ClearVRAM', ClearVRAM)
      vga('SetMode', SetMode)
      vga('DrawTheBack', DrawTheBack)
      for (let i = 0; i < 2; i++) { h.w16(L + SWAP_FLAG, 0xff); w.wr16(L + SWAP_FLAG, 0xff); vga('ReplaceBack', ReplaceBack); swap() }
      // StartNewGame after InitProcess (L2 0x3AC-0x3C9): SCREEN1 := SCREEN, MAP1 := MAP,
      // SCROLLflags1 := SCROLLflags - the snapshot MoveScreen scrolls
      for (const [dst, src, n] of [[at.SCREEN1, at.SCREEN, 0x22], [at.MAP1, at.MAP, 0x1c], [at.SCROLLflags1, at.SCROLLflags1 - 1, 1]]) {
        for (let i = 0; i < n; i++) { h.w8(dst + i, h.r8(src + i)); w.wr8(dst + i, w.rd8(src + i)) }
      }
      check('start-up')
      const pieces = blockPieces(h)
      const flagsSeen = new Set()
      for (let f = 0; f < SCRIPT.length; f++) {
        const [cx, cy] = SCRIPT[f]
        h.w16(at.CURSOR, cx); h.w16(at.CURSOR + 2, cy)
        h.call(['L2', 'MoveScreen'])
        // MoveScreen's output (L2's scroll snapshot SCREEN1/MAP1/SCROLLflags1 and its step state)
        for (let o = L + 0x545c; o < L + SWAP_FLAG; o++) w.wr8(o, h.r8(o))
        w.wr16(at.CURSOR, cx); w.wr16(at.CURSOR + 2, cy)
        flagsSeen.add(h.r16(at.SCREEN1 + 0x20) & 0x1e)
        vga('ReplaceBack', ReplaceBack)
        both('DrawStrips', () => h.call(['L2', 'DrawStrips']), () => DrawStrips(w))
        vga('FadePalette', FadePalette)
        vga('PrepareForDraw', PrepareForDraw)
        for (const p of pieces) {
          if (f % 3 === 2) both('AnimateBlockObject', () => h.call('AnimateBlockObject', { di: p, ax: h.r16(p + 4) }), () => AnimateBlockObject(w, { di: p, ax: w.rd16(p + 4) }))
          vga('DrawABackBlock', (ww, r) => DrawABackBlock(ww, r.si), { si: p })
        }
        swap()
        vga('SetScroll', (ww, r) => SetScroll(ww, r.ax), { ax: 4 })
        check(`frame ${f} cursor ${cx.toString(16)},${cy.toString(16)}`)
      }
      // all four strip directions happened
      for (const bit of [2, 4, 8, 0x10]) expect([...flagsSeen].some((x) => x & bit), `strip bit ${bit}`).toBe(true)
      expect(w.rd8(A + 0x3216) & 8).toBe(0) // faded in

      // the displayed picture against the inspector's terrain renderer
      const raw = gscmDecompress(readAsset(`LEVELS/LEVEL${String(level).padStart(3, '0')}.DAT`))
      const lv = parseLevel(raw)
      const terrain = buildTerrain(lv, parseStyle(gscmDecompress(readAsset(`STYLES/${STYLES[lv.style]}.DAT`))))
      const screen = vgaToRgba(w.vga)
      // which map pixel the top-left screen pixel shows: searched around the scroll position
      const fb = terrain.framebuffer
      const mapX = w.rd16(at.MAP1)
      const mapY = w.rd16(at.MAP1 + 2)
      let best = { m: -1 }
      for (let ox = -96; ox <= 96; ox += 4) for (let oy = -48; oy <= 48; oy += 8) {
        let same = 0; let n = 0
        for (let y = 1; y < 160; y += 3) for (let x = 1; x < 320; x += 3) {
          const tx = mapX + x + ox; const ty = mapY + y + oy
          if (tx < 0 || ty < 0 || tx >= fb.width || ty >= fb.height) continue
          const v = fb.pixels[ty * fb.width + tx]
          const s = screenIndex(w.vga, x, y)
          n++; if (v === s) same++
        }
        if (n && same / n > best.m) best = { m: same / n, ox, oy }
      }
      console.log(`LEVEL${level}: ${steps.length} calls, view at map ${mapX},${mapY}, inspector agreement ${(best.m * 100).toFixed(1)}% at offset ${best.ox},${best.oy}`)
      if (PNG_DIR) {
        const tag = `level${String(level).padStart(3, '0')}`
        writeFileSync(`${PNG_DIR}/${tag}-screen.png`, png(screen))
        const bg = w.rd16(w.rd16((A + 0x43c8 + (w.rd16(A + V.SCREEN + SCRF.pageRowSel) >>> 3) * 2) & 0xffff))
        writeFileSync(`${PNG_DIR}/${tag}-background.png`, png(vramAreaToRgba(w.vga, bg, 208)))
        const crop = { width: 320, height: 160, data: new Uint8ClampedArray(320 * 160 * 4) }
        for (let y = 0; y < 160; y++) for (let x = 0; x < 320; x++) {
          const tx = mapX + x + best.ox; const ty = mapY + y + best.oy
          const v = tx >= 0 && ty >= 0 && tx < fb.width && ty < fb.height ? fb.pixels[ty * fb.width + tx] : 0
          const o = (y * 320 + x) * 4
          for (let k = 0; k < 3; k++) crop.data[o + k] = (w.vga.dac[v * 3 + k] << 2) | (w.vga.dac[v * 3 + k] >> 4)
          crop.data[o + 3] = 255
        }
        writeFileSync(`${PNG_DIR}/${tag}-inspector.png`, png(crop))
      }
      // the screen's top-left pixel is map (MAP1.x + 32, MAP1.y + 16) - CRTC start = page + 608h
      // (16 rows, 32 pixels) - which is inspector pixel x + 16 (its grid has the padding column)
      expect([best.ox, best.oy]).toEqual([48, 16])
      // the rest is the block objects DrawABackBlock drew (the inspector shows terrain only)
      expect(best.m).toBeGreaterThan(0.9)
    })
  }
})

/** palette index the CRTC shows at screen pixel (x, y) (top part, panned) */
function screenIndex(hw, x, y) {
  const c = hw.crtc
  const start = (c[0x0c] << 8) | c[0x0d]
  const px = x + ((hw.attr[0x13] & 7) >> 1)
  return hw.planes[px & 3][(start + y * c[0x13] * 2 + (px >> 2)) & 0xffff]
}
