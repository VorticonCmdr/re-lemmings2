/**
 * BOBS256 font path (tools/src/game/bobs256/font.js) vs the original in the emulator: BOBFontOpen
 * (all modes) and BOBFontDraw on a BobSystem set up as GAL.RKO's InitLevelSession sets it up
 * (BOBInit 2/3/1/1, the two VRAM bitmaps and three worlds from GAL's own parameter blocks, the
 * real FONT.DAT opened with GAL's FontOpenParams - glyph type 0FFh, proportional, GAL's width
 * table), plus re-opened fonts of the other glyph types / remap tables and re-opened worlds with
 * random clip windows. Strings: printable text, control codes, every '%' form with random
 * argument words (BP), '\' escapes, word wrap and clipping at all four edges. Memory, VRAM
 * planes, VGA registers and the port log are compared after every draw.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { setupBobs, makeRng, SHARED_SEG } from './harness.js'
import { readAsset, GAME_ROOT } from '../../testutil.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BOBFontOpen, BOBFontDraw } from '../../../src/game/bobs256/font.js'

const FONT_SEG = 0x9000 // FONT.DAT glyphs (18000-byte buffer as GAL reads it)
const STR_SEG = 0x9500 // format strings
const SUB_SEG = 0x9600 // %s arguments
const REMAP_SEG = 0x9700 // remap / width tables of the random fonts
const CASES = 1500

let h, G, SYS, FONT_H, WORLDS, cov
const rd16 = (seg, off) => h.cpu.read16(seg, off)
const wr16 = (seg, off, v) => h.cpu.write16(seg, off, v)

function emu(name, regs) { h.callEmu(name, regs); return h.cpu }

beforeAll(() => {
  h = setupBobs()
  if (!h.b.codeSeg) h.b.codeSeg = h.bobsSeg
  const { cpu, machine } = h
  G = machine.modules.GAL.sharedBase
  SYS = G + 0x958
  // InitLevelSession's BOB part (GAL 0x1159-0x11E6)
  emu('BOBInit', { si: SYS, ax: 2, bx: 3, cx: 1, dx: 1 })
  const b0 = emu('BOBBitmapOpen', { bx: SYS, ax: 0, si: G + 0x1558 }).ax
  wr16(SHARED_SEG, G + 0x1566, b0); wr16(SHARED_SEG, G + 0x157c, b0)
  const w0 = emu('BOBWorldOpen', { bx: SYS, ax: 0, si: G + 0x1578 }).ax
  const b1 = emu('BOBBitmapOpen', { bx: SYS, ax: 0, si: G + 0x1568 }).ax
  wr16(SHARED_SEG, G + 0x1576, b1); wr16(SHARED_SEG, G + 0x158c, b1)
  const w1 = emu('BOBWorldOpen', { bx: SYS, ax: 0, si: G + 0x1588 }).ax
  const w2 = emu('BOBWorldOpen', { bx: SYS, ax: 0, si: G + 0x1598 }).ax
  WORLDS = [w0, w1, w2]
  // font.dat as GAL loads it (OpenFontResource 0x214C)
  cpu.mem.set(readAsset('FONT.DAT'), FONT_SEG << 4)
  wr16(SHARED_SEG, G + 0x2520, 0); wr16(SHARED_SEG, G + 0x2522, FONT_SEG)
  // original vs JS BOBFontOpen mode 0 on the real parameters
  h.sync()
  FONT_H = emu('BOBFontOpen', { bx: SYS, ax: 0, si: G + 0x2516 }).ax
  const js = BOBFontOpen(h.b, { bx: SYS, ax: 0, si: G + 0x2516 })
  expect(js.ax).toBe(FONT_H)
  expect(h.diff()).toBe('')
  // coverage of BOBS256 code in the emulator
  cov = new Set()
  const seg = h.bobsSeg
  const step = cpu.step.bind(cpu)
  cpu.step = () => { if (cpu.sr[1] === seg) cov.add(cpu.ip); step() }
})

/** a format string and its argument words */
function makeText(rng) {
  const bytes = []
  const args = []
  const put = (s) => { for (const c of s) bytes.push(c.charCodeAt(0)) }
  const word = () => (rng.chance(0.3) ? rng.int(100) : rng.chance(0.5) ? rng.int(0x10000) : rng.pick([0, 9, 10, 99, 9999, 10000, 32767, 32768, 65535]))
  const n = rng.range(1, 40)
  for (let i = 0; i < n; i++) {
    const k = rng.int(100)
    if (k < 55) bytes.push(rng.range(0x21, 0x7e))
    else if (k < 65) bytes.push(0x20)
    else if (k < 68) bytes.push(rng.pick([0x0a, 0x0d]))
    else if (k < 70) bytes.push(rng.pick([0x01, 0x1f, 0x7f, 0x80, 0x9f, 0xa0, 0xc3, 0xff]))
    else if (k < 75) put(rng.pick(['\\n', '\\t', '\\x', '\\%', '\\\\']))
    else {
      const flags = rng.pick(['', '', '0', '0', String(rng.range(1, 9)), `0${rng.range(1, 9)}`, `.${rng.range(1, 9)}`, `${rng.range(1, 9)}.${rng.range(1, 9)}`, '.', '.0', `0${rng.range(1, 9)}.${rng.range(1, 9)}`])
      const conv = rng.pick(['d', 'd', 'x', 'x', 's', 'c', 'ld', 'ld', 'lx', 'lq', 'q', '%'])
      put(`%${flags}${conv}`)
      if (conv === 'd' || conv === 'x') args.push(word())
      else if (conv === 'c') args.push(rng.range(0x20, 0x7e) | (rng.int(256) << 8))
      else if (conv === 'ld' || conv === 'lx') { args.push(word(), word()) }
      else if (conv === 's') args.push(rng.int(8) * 0x20, SUB_SEG)
    }
  }
  if (rng.chance(0.03)) put('%') // '%' right before the NUL: the parser reads past it
  bytes.push(0)
  bytes.push(...[0x41, 0x42, 0]) // what a parser that overruns the NUL finds
  return { bytes, args }
}

/** re-open the font (mode 2) with random parameters; returns a description */
function randomFont(rng) {
  const cpu = h.cpu
  if (rng.chance(0.5)) {
    // GAL's own parameters again (glyph data / width table pointers as InitLevelSession left them)
    emu('BOBFontOpen', { bx: SYS, ax: 2, cx: FONT_H, si: G + 0x2516 })
    return 'gal'
  }
  const P = G + 0x25f8 // scratch parameter block (inside GAL's text line buffer)
  const w = rng.pick([16, rng.range(1, 24)])
  const hh = rng.pick([11, rng.range(1, 16)])
  const type = rng.pick([0xff, 0xff, 1, 1, 0xfe, 2])
  wr16(SHARED_SEG, P, w); wr16(SHARED_SEG, P + 2, hh); wr16(SHARED_SEG, P + 4, type)
  wr16(SHARED_SEG, P + 6, rng.int(5)); wr16(SHARED_SEG, P + 8, rng.pick([0, 2, 3]))
  wr16(SHARED_SEG, P + 0x0a, rng.int(64)); wr16(SHARED_SEG, P + 0x0c, FONT_SEG)
  wr16(SHARED_SEG, P + 0x0e, 0); wr16(SHARED_SEG, P + 0x10, rng.chance(0.3) ? REMAP_SEG : 0)
  wr16(SHARED_SEG, P + 0x12, 0x100); wr16(SHARED_SEG, P + 0x14, REMAP_SEG)
  for (let i = 0; i < 0x200; i++) cpu.mem[(REMAP_SEG << 4) + i] = i < 0x100 ? rng.int(0x60) : rng.int(20)
  emu('BOBFontOpen', { bx: SYS, ax: 2, cx: FONT_H, si: P })
  return `type ${type} ${w}x${hh}`
}

/** world 2 re-opened with a random window (mode 2) */
function randomWorld(rng) {
  if (rng.chance(0.5)) return
  const P = G + 0x2600
  const ww = rng.pick([0x140, 0x280, rng.range(16, 0x300)])
  wr16(SHARED_SEG, P, ww); wr16(SHARED_SEG, P + 2, rng.pick([0xc8, rng.range(16, 0x200)]))
  wr16(SHARED_SEG, P + 4, rng.pick([0x8000, 0x8001]))
  wr16(SHARED_SEG, P + 6, rng.chance(0.5) ? 0 : rng.range(-40, 80) & 0xffff)
  wr16(SHARED_SEG, P + 8, rng.chance(0.5) ? 0 : rng.range(-40, 80) & 0xffff)
  wr16(SHARED_SEG, P + 0x0a, 0); wr16(SHARED_SEG, P + 0x0c, 0)
  emu('BOBWorldOpen', { bx: SYS, ax: 2, cx: WORLDS[2], si: P })
}

describe('BOBS256 font path: original vs JS', () => {
  it(`BOBFontOpen modes 0-3`, () => {
    // modes 1/2/3 on a scratch BobSystem with a 3-font pool
    const S2 = G + 0x1dd4 // inside GAL's WorkPalette - scratch
    emu('BOBInit', { si: S2, ax: 0, bx: 0, cx: 0, dx: 3 })
    const L = G + 0x25f0
    wr16(SHARED_SEG, L, G + 0x2516); wr16(SHARED_SEG, L + 2, G + 0x2516); wr16(SHARED_SEG, L + 4, 0)
    for (const regs of [{ ax: 1, si: L }, { ax: 2, cx: 0x1001, si: G + 0x2516 }, { ax: 3, si: L }, { ax: 0x100, si: G + 0x2516 }]) {
      h.sync()
      const c = emu('BOBFontOpen', { bx: S2, ...regs })
      const o = BOBFontOpen(h.b, { bx: S2, ...regs })
      expect(h.diff()).toBe('')
      if (o.ax !== undefined) expect(o.ax).toBe(c.ax)
      if (o.si !== undefined) expect(o.si).toBe(c.si)
    }
  })

  it(`BOBFontDraw: ${CASES} random strings`, () => {
    const rng = makeRng(0xf0e7)
    const cpu = h.cpu
    const P = G + 0x25ec
    const ARGS = G + 0x100 // GAL ProcessArray: BP-addressed argument words (SS)
    const fails = []
    for (let t = 0; t < CASES && fails.length < 3; t++) {
      const font = randomFont(rng)
      randomWorld(rng)
      const world = rng.pick(WORLDS)
      const { bytes, args } = makeText(rng)
      cpu.mem.set(bytes, (STR_SEG << 4) + 0x10)
      for (let i = 0; i < 0x100; i++) cpu.mem[(SUB_SEG << 4) + i] = (i & 0x1f) === 0x1f ? 0 : rng.range(0x20, 0x7e)
      for (let i = 0; i < 0x20; i++) wr16(SHARED_SEG, ARGS + 2 * i, i < args.length ? args[i] : rng.int(0x10000))
      const x = rng.pick([0, 4, rng.range(-40, 340), rng.range(280, 660), rng.range(0, 320)])
      const y = rng.pick([0, rng.range(-20, 220), rng.range(0, 190), rng.range(180, 230)])
      wr16(SHARED_SEG, P, 0); wr16(SHARED_SEG, P + 2, x & 0xffff); wr16(SHARED_SEG, P + 4, y & 0xffff)
      wr16(SHARED_SEG, P + 6, rng.int(0x10000)); wr16(SHARED_SEG, P + 8, 0x10); wr16(SHARED_SEG, P + 0x0a, STR_SEG)
      for (let p = 0; p < 4; p++) for (let i = 0; i < 0x10000; i += 97) h.emuVga.planes[p][i] = rng.int(256)
      const regs = { bx: SYS, ax: FONT_H, cx: world, si: P, bp: ARGS, es: rng.pick([SHARED_SEG, 0xa000, STR_SEG]) }
      h.sync()
      emu('BOBFontDraw', regs)
      BOBFontDraw(h.b, regs)
      const d = h.diff()
      if (d) fails.push(`case ${t} (${font}, world ${world.toString(16)}, x ${x} y ${y}, '${String.fromCharCode(...bytes.slice(0, bytes.indexOf(0)))}'): ${d}`)
    }
    expect(fails.join('\n')).toBe('')
  })


  it('BOBFontDraw with a glyph routine override (BOBRoutineDraw per glyph)', () => {
    const rng = makeRng(0x0e11)
    const cpu = h.cpu
    const STUB = 0x0700
    // AX/CX/DX at the far draw callback are bobs.js's BOBRoutineDraw register plumbing (the
    // original leaves AX = dstSeg and the address callback's CX/DX), not compared here
    const log = { emu: [], js: [] }
    cpu.addTrap(STUB, 0x10, (c) => { log.emu.push([c.si, c.di].join(',')) }, 'far')
    h.b.farCall = (seg, off, r) => { log.js.push([r.si, r.di].join(',')); return {} }
    const R = G + 0x2600
    wr16(SHARED_SEG, R, 0x10); wr16(SHARED_SEG, R + 2, STUB)
    for (let i = 4; i < 12; i += 2) wr16(SHARED_SEG, R + i, 0)
    h.sync()
    const routine = emu('BOBRoutineOpen', { bx: SYS, ax: 0, si: R }).ax
    const P = G + 0x25ec
    for (let t = 0; t < 60; t++) {
      randomFont(rng)
      randomWorld(rng)
      const { bytes, args } = makeText(rng)
      cpu.mem.set(bytes, (STR_SEG << 4) + 0x10)
      for (let i = 0; i < 0x20; i++) wr16(SHARED_SEG, G + 0x100 + 2 * i, i < args.length ? args[i] : rng.int(0x10000))
      wr16(SHARED_SEG, P, routine); wr16(SHARED_SEG, P + 2, rng.range(-20, 340) & 0xffff); wr16(SHARED_SEG, P + 4, rng.range(-20, 210) & 0xffff)
      wr16(SHARED_SEG, P + 6, rng.int(0x10000)); wr16(SHARED_SEG, P + 8, 0x10); wr16(SHARED_SEG, P + 0x0a, STR_SEG)
      const regs = { bx: SYS, ax: FONT_H, cx: rng.pick(WORLDS), si: P, bp: G + 0x100 }
      h.sync()
      log.emu.length = log.js.length = 0
      emu('BOBFontDraw', regs)
      BOBFontDraw(h.b, regs)
      expect(log.js, `case ${t}`).toEqual(log.emu)
      expect(h.diff(), `case ${t}`).toBe('')
    }
    h.b.farCall = undefined
  })

  it('coverage of the transcribed BOBS256 code', () => {
    // instruction starts of the font routines (0x30E-0x3D7, 0xCEA-0x159A) never executed
    const ranges = [[0x30e, 0x3d7], [0xcea, 0x159a]]
    const missing = []
    for (const [a, z] of ranges) {
      for (let ip = a; ip <= z; ip++) if (!cov.has(ip) && isInsnStart(ip)) missing.push(ip)
    }
    console.log(`font path: ${cov.size} BOBS256 instruction offsets executed; never executed in the font ranges: ${missing.map((v) => v.toString(16)).join(' ') || 'none'}`)
  })
})

let starts = null
/** instruction starts from the generated listing (asm/BOBS256.asm ';@offset' markers) */
function isInsnStart(ip) {
  if (!starts) {
    starts = new Set()
    const s = readFileSync(join(GAME_ROOT, '..', 'asm', 'BOBS256.asm'), 'utf8')
    for (const line of s.split('\n')) {
      const m = /^\s{4}[a-z].*;@([0-9a-f]+)$/.exec(line)
      if (m && !/^\s{4}d[bw] /.test(line)) starts.add(parseInt(m[1], 16))
    }
  }
  return starts.has(ip)
}
