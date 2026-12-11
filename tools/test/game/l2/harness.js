/**
 * The ORIGINAL level setup, run in the emulator (tools/src/lib/x86/emu.js + bind.js), as the
 * oracle for tools/src/game/l2/.
 *
 * What the harness supplies around the bound modules:
 *  - the kernel memory manager: src/game/l2/memory.js's KernelMemory (shared with the JS side,
 *    so both get the same handles and segments);
 *  - DOS INT 21h file I/O over game/ (AH=3Dh open, 3Fh read, 42h seek, 3Eh close), the way
 *    LOAD.RKO uses it; paths are case-insensitive with '\' or '/';
 *  - INT 21h AH=25h/35h (vector set/get: ignored / returns 0:0), INT 33h (mouse: ignored),
 *    INT 10h (video BIOS: ignored); port reads return all ones (emu.js default);
 *  - the music driver entry (L2 shared 5D24h, `pushf / call far`): a trap that IRETs.
 * Nothing of the game's code is replaced: the setup routines run as they are.
 */
import { bindModules, SHARED_SEG } from '../../../src/lib/x86/bind.js'
import { CpuError } from '../../../src/lib/x86/emu.js'
import { readAsset } from '../../testutil.js'
import { KernelMemory } from '../../../src/game/l2/memory.js'
import { L2V, L2_CODE } from '../../../src/game/l2/layout.js'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { GAME_ROOT } from '../../testutil.js'

export { SHARED_SEG }

/** game/-relative path for a DOS path ('styles\\classic.dat' -> 'STYLES/CLASSIC.DAT'), or null */
const dirCache = new Map()
export function resolveGamePath(dosPath) {
  const parts = dosPath.replace(/\\/g, '/').split('/').filter(Boolean)
  let rel = ''
  for (const p of parts) {
    const dir = join(GAME_ROOT, rel)
    if (!dirCache.has(dir)) {
      try { dirCache.set(dir, readdirSync(dir)) } catch { dirCache.set(dir, []) }
    }
    const hit = dirCache.get(dir).find((n) => n.toLowerCase() === p.toLowerCase())
    if (!hit) return null
    rel = rel ? `${rel}/${hit}` : hit
  }
  return rel
}

const fileCache = new Map()
export function readGameFile(dosPath) {
  const rel = resolveGamePath(dosPath)
  if (!rel) return null
  if (!fileCache.has(rel)) fileCache.set(rel, readAsset(rel))
  return fileCache.get(rel)
}

class StopAt extends Error {}

/** A fresh machine with the harness services installed (`readFile`: DOS path -> bytes | null, default game/). */
export function createMachine({ readFile = readGameFile } = {}) {
  const machine = bindModules({ readModule: (n) => readAsset(`${n}.RKO`) })
  const cpu = machine.cpu
  const mem = new KernelMemory(machine.heapSeg)
  mem.install(machine)
  const files = new Map() // DOS handle -> {data, pos}
  const opened = []
  let nextHandle = 5
  const cstr = (seg, off) => { let s = ''; for (let o = off; cpu.read8(seg, o); o++) s += String.fromCharCode(cpu.read8(seg, o)); return s }
  cpu.onInt = (n, c) => {
    if (n === 0x21) {
      switch (c.ah) {
        case 0x3d: {
          const name = cstr(c.ds, c.dx)
          const data = readFile(name)
          opened.push(name)
          if (!data) { c.ax = 2; c.cf = 1; return true }
          const h = nextHandle++
          files.set(h, { data, pos: 0 })
          c.ax = h; c.cf = 0; return true
        }
        case 0x3f: {
          const f = files.get(c.bx)
          if (!f) { c.ax = 6; c.cf = 1; return true }
          const k = Math.min(c.cx, f.data.length - f.pos)
          const base = (c.ds << 4) + c.dx // DOS writes linearly through the far pointer
          cpu.mem.set(f.data.subarray(f.pos, f.pos + k), base)
          f.pos += k; c.ax = k; c.cf = 0; return true
        }
        case 0x42: {
          const f = files.get(c.bx)
          if (!f) { c.ax = 6; c.cf = 1; return true }
          f.pos = [0, f.pos, f.data.length][c.al] + (((c.cx << 16) | c.dx) >>> 0)
          c.dx = f.pos >>> 16; c.ax = f.pos & 0xffff; c.cf = 0; return true
        }
        case 0x3e: files.delete(c.bx); c.cf = 0; return true
        case 0x25: return true
        case 0x35: c.es = 0; c.bx = 0; return true
        default: throw new CpuError(`INT 21h AH=${c.ah.toString(16)} not supported by the harness`)
      }
    }
    if (n === 0x33 || n === 0x10) return true
    return false
  }
  // music driver: `pushf / call dword ptr [5D24h]` -> a trap that irets, in unused low memory
  // (DRIVER_SEG) so the heap starts where the JS side's does
  cpu.addTrap(DRIVER_SEG, 0, () => {}, 'iret')
  const l2 = machine.modules.L2.sharedBase
  cpu.write16(SHARED_SEG, l2 + L2V.MusicDriver, 0)
  cpu.write16(SHARED_SEG, l2 + L2V.MusicDriver + 2, DRIVER_SEG)
  // DrawPanel (InitPanelDisplay's panel build) is not transcribed: stubbed (retf), see setup.js
  const dp = machine.sym('DrawPanel')
  cpu.addTrap(dp.seg, dp.off, () => {}, 'far')
  const call = (target, opts) => machine.call(target, { maxSteps: 400_000_000, ...opts, regs: { ds: SHARED_SEG, es: SHARED_SEG, ...(opts?.regs ?? {}) } })
  return { machine, cpu, mem, files, opened, call, l2 }
}

/** segment of the music-driver stub (below the shared segment, unused by the kernel layout) */
export const DRIVER_SEG = 0x0500
/** harness-written bytes that the JS side does not reproduce: the driver far pointer (L2 5D24h) */
export const HARNESS_ONLY = [[L2V.MusicDriver, 4]]

/**
 * Differences between the emulator's memory and a JS setup machine's flat memory: everything
 * from the shared segment (1000:1000, above the kernel stack) to the end of conventional memory
 * (A000:0), except LOAD.RKO's shared chunk (file-layer scratch, see src/game/l2/files.js) and
 * HARNESS_ONLY. Returns [{lin, where, emu, js}] (at most `max`).
 */
export function diffMemory(h, jsMem, max = 10) {
  const emu = h.cpu.mem
  const skip = []
  const sb = SHARED_SEG << 4
  const load = h.machine.modules.LOAD
  skip.push([sb + load.sharedBase, sb + load.sharedBase + load.sharedSize])
  for (const [off, n] of HARNESS_ONLY) skip.push([sb + h.l2 + off, sb + h.l2 + off + n])
  const ranges = []
  let from = sb + 0x1000
  for (const [a, b] of skip.sort((x, y) => x[0] - y[0])) { ranges.push([from, a]); from = b }
  ranges.push([from, 0xa0000])
  const out = []
  const bases = Object.entries(h.machine.modules).map(([n, md]) => [n, md.sharedBase, md.sharedSize])
  const where = (lin) => {
    if ((lin >> 16) === 1) {
      const o = lin & 0xffff
      const b = bases.find(([, s, z]) => z && o >= s && o < s + z)
      return b ? `shared ${o.toString(16)} (${b[0]}+${(o - b[1]).toString(16)})` : `shared ${o.toString(16)}`
    }
    return `${(lin >> 4).toString(16)}:${(lin & 15).toString(16)}`
  }
  for (const [a, b] of ranges) {
    if (Buffer.from(emu.buffer, emu.byteOffset + a, b - a).equals(Buffer.from(jsMem.buffer, jsMem.byteOffset + a, b - a))) continue
    for (let i = a; i < b && out.length < max; i++) if (emu[i] !== jsMem[i]) out.push({ lin: i, where: where(i), emu: emu[i], js: jsMem[i] })
  }
  return out
}

/**
 * ColdStart's session part (asm/L2.asm ColdStart, @0x46-0xA1), the pieces the level setup
 * depends on: AllocMemoryTable(0), LoadGlobalSpriteFiles, AllocMemoryTable(1), InitVGA,
 * FreeMemoryTable(1).
 */
export function runSession(h) {
  h.call(['L2', L2_CODE.AllocMemoryTable], { far: false, regs: { ax: 0 } })
  h.call(['L2', L2_CODE.LoadGlobalSpriteFiles], { far: false })
  h.call(['L2', L2_CODE.AllocMemoryTable], { far: false, regs: { ax: 1 } })
  h.call('InitVGA')
  h.call(['L2', L2_CODE.FreeMemoryTable], { far: false, regs: { ax: 1 } })
}

/**
 * Runs the real StartNewGame (L2 0x244) until it reaches InitProcess (CALLF @0x3A7), where a
 * trap stops it. `level` = 0..999 (LEVELS\LEVELnnn.DAT), `lemmings` = shared 2B01h (lemmings
 * available), `practice` = 2AFDh.
 * @returns the machine (state = just before InitProcess runs)
 */
export function runStartNewGame(h, { level, lemmings = 60, practice = 0 }) {
  const { cpu, l2 } = h
  cpu.write8(SHARED_SEG, l2 + L2V.LevelNum, Math.floor(level / 100))
  cpu.write8(SHARED_SEG, l2 + L2V.LevelNum + 1, Math.floor(level / 10) % 10)
  cpu.write8(SHARED_SEG, l2 + L2V.LevelNum + 2, level % 10)
  cpu.write16(SHARED_SEG, l2 + L2V.LemmingsAvailable, lemmings)
  cpu.write16(SHARED_SEG, l2 + L2V.PracticeFlag, practice)
  const ip = h.machine.sym('InitProcess')
  const lin = cpu.lin(ip.seg, ip.off)
  const saved = cpu.traps.get(lin)
  cpu.addTrap(ip.seg, ip.off, () => { throw new StopAt('InitProcess') })
  try {
    h.call('StartNewGame')
    throw new Error('StartNewGame returned without reaching InitProcess')
  } catch (e) {
    if (!(e instanceof StopAt)) throw e
  } finally {
    if (saved) cpu.traps.set(lin, saved); else cpu.traps.delete(lin)
  }
  return h
}
