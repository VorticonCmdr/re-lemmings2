/**
 * VGA side of the differential harness (tools/test/game/lemmings/harness): attaches what the
 * VGA.RKO terrain-edit routines need to a setup() machine + JS world, on both sides:
 *  - sprite banks (INTERN.DAT, MASKS.DAT, a style's special sprites) built as L2.RKO's loaders
 *    build them, all three in one 64 KB segment BANK_SEG (each bank's offsets start where the
 *    previous one ends; the routines only ever use seg:offset, so this is the original's
 *    lookup on the original data),
 *  - the tile graphics: 1024 x 128 bytes at TILE_SEG (MAP.tileSeg), the first tiles real style
 *    tiles (L2BL), the rest random,
 *  - VGA hardware: a hw.js model per side; the emulator's port I/O and every CPU write to
 *    A0000h-AFFFFh are routed into its model (instance hooks - emu.js is not modified),
 *  - BIOS 0040:0063 = 3D4h, SCREEN as InitVGA sets it, DirtyMapPtrs, the block allocator.
 * Both tile and bank regions sit above the VRAM window (B000h/D000h: flat RAM in the emulator)
 * because the test heap below A000h has no 192 KB left.
 *
 * h.sync() / h.diffs() are extended to copy / compare the tile region, the bank segment, the
 * VRAM planes, the VGA registers and the port log. With `h.vgaAuto` (default true; the VGA
 * tests turn it off) sync() first re-establishes the invariants the lemming scenes do not know
 * about: the fixed segments, a free block pool (wBlockAlloc reset when within 40h of
 * MaxBlockAlloc) and, when the map geometry changed, a scroll position inside the level plus
 * PrepareForDraw - so lemming tests run the real terrain edits on sane VGA state.
 */
import { readAsset } from '../../testutil.js'
import { gscmDecompress } from '../../../src/lib/gscm.js'
import { parseForm } from '../../../src/lib/iff.js'
import { buildSpriteBank } from '../../../src/game/vga/sprites.js'
import { createVgaHw } from '../../../src/game/vga/hw.js'
import { PrepareForDraw } from '../../../src/game/vga/draw.js'
import { V, MAPF, SCRF } from '../../../src/game/vga/layout.js'

export const TILE_SEG = 0xb000
export const TILE_BYTES = 0x20000
export const BANK_SEG = 0xd000
export const VRAM_LIN = 0xa0000

let banksCache = null
/** The three banks merged into one 64 KB image: {bytes, intern, masks, style} (index offsets). */
export function spriteBanks() {
  if (banksCache) return banksCache
  const intern = buildSpriteBank(readAsset('INTERN.DAT'), 0)
  const masks = buildSpriteBank(readAsset('MASKS.DAT'), intern.end)
  const style = buildSpriteBank(readAsset('STYLES/MEDIEVAL.DAT'), masks.end)
  const bytes = new Uint8Array(0x10000)
  bytes.set(intern.bytes.subarray(0, intern.end), 0)
  bytes.set(masks.bytes.subarray(intern.end, masks.end), intern.end)
  bytes.set(style.bytes.subarray(masks.end, style.end), masks.end)
  banksCache = { bytes, intern, masks, style }
  return banksCache
}

let tilesCache = null
/** Raw L2BL tile bytes (planar 128-byte tiles) of a style. */
export function styleTiles(file = 'STYLES/MEDIEVAL.DAT') {
  if (tilesCache) return tilesCache
  const { sections } = parseForm(gscmDecompress(readAsset(file)))
  const bl = sections.get('L2BL')
  tilesCache = bl.subarray(2, 2 + (bl[0] | (bl[1] << 8)) * 128)
  return tilesCache
}

/**
 * Attaches the VGA state to a lemmings-harness machine (idempotent). Returns h.
 * @param {object} h  tools/test/game/lemmings/harness setup()
 */
export function attachVga(h) {
  if (h.vga) return h
  const { cpu, at, world } = h
  const A = at.VGA
  const S = h.machine.sharedSeg ?? 0x1000
  const w16 = (off, v) => cpu.write16(S, off, v)
  const r16 = (off) => cpu.read16(S, off)

  // emulator: VGA model behind ports and A000h writes
  const emuVga = createVgaHw()
  cpu.onPortOut = (port, value, size) => emuVga.out(port, value, size)
  cpu.onPortIn = (port, size) => emuVga.in(port, size)
  const write8 = cpu.write8.bind(cpu)
  const TILE_LIN = TILE_SEG << 4
  const BANK_LIN = BANK_SEG << 4
  const emuTileDirty = new Set()
  let emuBankDirty = false
  cpu.write8 = (seg, off, v) => {
    const a = (seg << 4) + (off & 0xffff)
    if (a >= VRAM_LIN && a < VRAM_LIN + 0x10000) { emuVga.write(a - VRAM_LIN, v); return }
    if (a >= TILE_LIN && a < TILE_LIN + TILE_BYTES) emuTileDirty.add((a - TILE_LIN) >> 7)
    else if (a >= BANK_LIN && a < BANK_LIN + 0x10000) emuBankDirty = true
    write8(seg, off, v)
  }
  cpu.mem[0x463] = 0xd4; cpu.mem[0x464] = 0x03

  // regions
  const banks = spriteBanks()
  cpu.mem.set(banks.bytes, BANK_SEG << 4)
  const tiles = cpu.mem.subarray(TILE_SEG << 4, (TILE_SEG << 4) + TILE_BYTES)
  const st = styleTiles()
  tiles.set(st, 0)
  let seed = 0x1234567
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed >>> 16 }
  for (let i = st.length; i < TILE_BYTES; i++) tiles[i] = rnd() % 3 === 0 ? 0 : rnd() & 0xff
  const emuBank = cpu.mem.subarray(BANK_SEG << 4, (BANK_SEG << 4) + 0x10000)

  // JS world
  world.vga = createVgaHw()
  world.linear = [{ seg: TILE_SEG, bytes: new Uint8Array(TILE_BYTES), dirty: new Set() }]
  world.far[BANK_SEG] = new Uint8Array(0x10000)
  const jsTiles = world.linear[0]
  jsTiles.bytes.set(tiles)
  world.far[BANK_SEG].set(emuBank)

  const fixed = () => {
    w16(A + V.MaskSeg, BANK_SEG); w16(A + V.InternSeg, BANK_SEG); w16(A + V.SpriteShapeSeg, BANK_SEG)
    w16(at.InternIndex, banks.intern.index); w16(at.MaskIndex, banks.masks.index); w16(at.SpriteIndex, banks.style.index)
    w16(at.MAP + MAPF.tileSeg, TILE_SEG)
    w16(A + V.DirtyMapPtrs, A + V.DirtyMapA); w16(A + V.DirtyMapPtrs + 2, A + V.DirtyMapB)
  }
  fixed()
  w16(at.MaxBlockAlloc, 0x400)
  w16(A + V.wMaxUniqueBlock, st.length / 128)
  w16(A + V.wBlockAlloc, st.length / 128)
  // SCREEN as InitVGA (0x3286) leaves it
  const SC = A + V.SCREEN
  w16(SC + SCRF.pageRowSel, 0xd0); w16(SC + SCRF.spare10, 0xd0); w16(SC + SCRF.lineBytes, 0x60); w16(SC + SCRF.spare12, 0xf960)
  w16(SC + SCRF.pageBase0, 0x5d60); w16(SC + SCRF.pageBase1, 0x0f60); w16(SC + SCRF.pageBase2, 0xab60)

  let geometry = ''
  let scrollRng = 0x9e3779b9
  /** lemming scenes: keep the VGA invariants (see the file comment) */
  const sanitize = () => {
    fixed()
    if (r16(A + V.wBlockAlloc) + 0x40 > r16(at.MaxBlockAlloc) || r16(A + V.wBlockAlloc) < r16(A + V.wMaxUniqueBlock)) w16(A + V.wBlockAlloc, r16(A + V.wMaxUniqueBlock))
    const M = at.MAP
    const g = [4, 6, 0x10, 0x14, 0x16, 0x18, 0x1a].map((o) => r16(M + o)).join(',')
    if (g !== geometry) {
      geometry = g
      scrollRng = (Math.imul(scrollRng, 1103515245) + 12345) >>> 0
      const span = (lo, hi) => (hi > lo ? lo + ((scrollRng >>> 8) % (hi - lo + 1)) : lo)
      w16(M + MAPF.scrollX, span(r16(M + MAPF.scrollMinX), r16(M + MAPF.scrollMaxX)) & 0xfff8)
      w16(M + MAPF.scrollY, span(r16(M + MAPF.scrollMinY), r16(M + MAPF.scrollMaxY)) & 0xfff8)
      w16(A + V.SCREEN + SCRF.xByte, r16(M + MAPF.scrollX) >>> 2)
      PrepareForDraw(h.emuMem)
    }
  }

  const baseSync = h.sync
  const baseDiffs = h.diffs
  h.vgaAuto = true
  h.sync = () => {
    if (h.vgaAuto) sanitize()
    baseSync()
    // only what changed since the last sync (on either side) is copied
    for (const set of [emuTileDirty, jsTiles.dirty]) {
      for (const t of set) jsTiles.bytes.set(tiles.subarray(t * 128, t * 128 + 128), t * 128)
      set.clear()
    }
    if (emuBankDirty) { world.far[BANK_SEG].set(emuBank); emuBankDirty = false }
    emuVga.log.length = 0
    const planes = emuVga.dirty || world.vga.dirty
    world.vga.copyFrom(emuVga, planes)
    emuVga.dirty = false
    world.vga.dirty = false
  }
  h.diffs = (max = 8) => {
    const out = baseDiffs(max)
    const cmp = (where, a, b) => {
      if (Buffer.from(a.buffer, a.byteOffset, a.length).equals(Buffer.from(b.buffer, b.byteOffset, b.length))) return
      for (let i = 0; i < a.length && out.length < max; i++) if (a[i] !== b[i]) out.push({ where, off: i, name: `+${i.toString(16)}`, emu: a[i], js: b[i] })
    }
    for (const t of new Set([...emuTileDirty, ...jsTiles.dirty])) {
      if (out.length < max) cmp(`tile ${t.toString(16)}`, tiles.subarray(t * 128, t * 128 + 128), jsTiles.bytes.subarray(t * 128, t * 128 + 128))
    }
    // the banks are read-only; JS writes into them are not tracked (they would need a write
    // through a garbage segment, which throws in the JS world unless it hits a supplied one)
    if (emuBankDirty) cmp('bank', emuBank, world.far[BANK_SEG])
    if (emuVga.dirty || world.vga.dirty) for (let p = 0; p < 4; p++) cmp(`VRAM plane ${p}`, emuVga.planes[p], world.vga.planes[p])
    const fmt = (l) => l.map((e) => e.map((v) => (typeof v === 'number' ? v.toString(16) : v)).join(' ')).join('; ')
    const a = fmt(emuVga.log)
    const b = fmt(world.vga.log)
    if (a !== b && out.length < max) out.push({ where: 'ports', off: 0, name: `emu [${a.slice(0, 300)}] js [${b.slice(0, 300)}]`, emu: emuVga.log.length, js: world.vga.log.length })
    const regs = (v) => [...v.seq, ...v.gc, ...v.attr, v.attrFlip].join(',')
    if (regs(emuVga) !== regs(world.vga) && out.length < max) out.push({ where: 'VGA registers', off: 0, name: '', emu: 0, js: 1 })
    return out
  }
  /** generators that write h.vga.tiles directly mark the tiles they touched */
  const markTile = (t) => emuTileDirty.add(t)
  h.vga = { emu: emuVga, tiles, emuBank, banks, sanitize, markTile }
  return h
}
