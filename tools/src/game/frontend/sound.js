/**
 * L2.RKO's sound-driver management outside the level (asm/L2.asm 0x433A-0x47BB): LoadSoundDrivers,
 * ShutdownSoundDrivers, LoadIntroDriver, FreeIntroDriver, IntroPlayFX. The level-side glue
 * (PlayTune, PlayFX, StopMusic, ...) is l2/sound.js; these use the same `ctx.driverLog`.
 *
 * Drivers are not executed: a driver call (`pushf / call far [entry]`) is logged as
 * `{drv, ah, al}` and answered by `fe.driverInit(drv, bytes)` for AH=0 (the init call, whose AH
 * result decides success; default: a loaded driver initialises, AH=1). The driver file is still
 * loaded into kernel memory exactly as the original does (same allocations, same bytes), so the
 * memory image matches. `fe.print(text)` receives the DOS AH=9 messages.
 */
import { FE, FE_CODE } from './layout.js'
import { OpenedFile } from '../l2/files.js'
import { cstr } from '../l2/loaders.js'
import { driverCall, DRIVER_AL_SERVICES, IntroPlayFX as L2IntroPlayFX } from '../l2/sound.js'

const u16 = (v) => v & 0xffff

const MSG = {
  0x4522: 'Sound Loading', 0x4532: 'Sound Initialising', 0x4547: 'Sound Failed to Load', 0x455e: 'Sound Failed to Initialise',
  0x457b: 'FX Loading', 0x4588: 'FX Initialising', 0x459a: 'FX Failed to Load', 0x45ae: 'FX Failed to Initialise',
}
const print = (fe, off) => fe.print?.(MSG[off])

/** AllocMem without the ErrorHandler jump: {ok, handle} (the callers here test CF themselves) */
function tryAlloc(m, size, type) {
  const r = m.kmem.alloc(size >>> 0, type)
  return r.ok ? { ok: true, handle: r.handle } : { ok: false }
}

/** a driver entry is the dummy (L2:477Eh, a lone iret) */
function isDummy(m, entry) {
  return m.s16(m.L(entry)) === FE_CODE.DummyDriverEntry && m.s16(m.L(entry + 2)) === m.codeSeg.L2
}

/** `pushf / call far [entry]` with AX; returns the AH the driver hands back */
export function callDriver(fe, drv, entry, ax, extra = {}) {
  const { m } = fe
  driverCall(fe, drv, ax)
  if (isDummy(m, entry)) return (ax >> 8) & 0xff // iret: AX unchanged
  if (((ax >> 8) & 0xff) === 0) return fe.driverInit ? fe.driverInit(drv, extra) & 0xff : 1
  return (ax >> 8) & 0xff
}

/** OpenFile + AllocMem(type) + GetMemPointer + ReadBytes(size) + CloseFile; null on any CF */
function loadToHandle(fe, name, type, handleVar, entryVar, sizeVar) {
  const { m } = fe
  const raw = fe.readFile(name)
  if (!raw) return null
  const f = new OpenedFile(raw)
  m.ws16(m.L(sizeVar), f.length & 0xffff); m.ws16(m.L(sizeVar + 2), f.length >>> 16)
  const a = tryAlloc(m, f.length, type)
  if (!a.ok) return null
  m.ws16(m.L(handleVar), a.handle)
  const p = m.kmem.pointer(a.handle, 0)
  if (!p.ok) return null
  m.ws16(m.L(entryVar), p.di); m.ws16(m.L(entryVar + 2), p.es)
  f.read(m.mem, f.length, p.es, p.di)
  return { raw, f }
}

function setDummy(m, entry) {
  m.ws16(m.L(entry), FE_CODE.DummyDriverEntry)
  m.ws16(m.L(entry + 2), m.codeSeg.L2)
}

/**
 * LoadSoundDrivers 0x433A. Returns CF (1 = failure). The FX path: driver file IniFXName, then the
 * same name with the extension replaced by 'voc' (in place, in IniFXName): 200h-byte offset table
 * to SampleOffsets, the rest by LoadFileTailToHandle.
 */
export function LoadSoundDrivers(fe) {
  const { m } = fe
  const L = m.L
  m.ws16(L(FE.IntroActive), 0)
  setDummy(m, FE.MusicDriver)
  setDummy(m, FE.FxDriver)
  m.ws16(L(FE.FxHandle), 0)
  m.ws16(L(FE.MusicHandle), 0)
  print(fe, 0x4522)
  const music = loadToHandle(fe, cstr(m, m.S, L(FE.IniSoundName)), 2, FE.MusicHandle, FE.MusicDriver, FE.MusicSize)
  if (!music) { print(fe, 0x459a); return 1 }
  print(fe, 0x4532)
  if (callDriver(fe, 'music', FE.MusicDriver, 0x0000, { name: cstr(m, m.S, L(FE.IniSoundName)), bytes: music.raw }) === 0) {
    if (m.s16(L(FE.IniMusic)) === 0xffff) return 0
    print(fe, 0x455e)
    setDummy(m, FE.FxDriver)
    return 1
  }
  m.ws16(L(FE.FxDriver), m.s16(L(FE.MusicDriver)))
  m.ws16(L(FE.FxDriver + 2), m.s16(L(FE.MusicDriver + 2)))
  if (m.s16(L(FE.IniFXName)) === 0) return 0
  print(fe, 0x457b)
  const fxFail = () => { print(fe, 0x459a); setDummy(m, FE.FxDriver); return 1 }
  const fx = loadToHandle(fe, cstr(m, m.S, L(FE.IniFXName)), 2, FE.FxHandle, FE.FxDriver, FE.FxSize)
  if (!fx) return fxFail()
  // extension -> 'voc' (scan from IniFXName for '.', unbounded)
  let si = L(FE.IniFXName - 1)
  do si = u16(si + 1); while (m.s8(si) !== 0x2e)
  si = u16(si + 1)
  m.ws8(si, 0x76); m.ws8(si + 1, 0x6f); m.ws8(si + 2, 0x63)
  const vocName = cstr(m, m.S, L(FE.IniFXName))
  const vraw = fe.readFile(vocName)
  if (!vraw) return fxFail()
  const vf = new OpenedFile(vraw)
  m.ws16(L(FE.SampleSize), vf.length & 0xffff); m.ws16(L(FE.SampleSize + 2), vf.length >>> 16)
  const a = tryAlloc(m, vf.length, 1)
  if (!a.ok) return fxFail()
  m.ws16(L(FE.SampleHandle), a.handle)
  if (!m.kmem.pointer(a.handle, 0).ok) return fxFail()
  vf.read(m.mem, 0x200, m.S, L(FE.SampleOffsets))
  LoadFileTailToHandle(fe, vraw, a.handle, ((vf.length - 0x200) >>> 0))
  print(fe, 0x4588)
  if (callDriver(fe, 'fx', FE.FxDriver, 0x0000, { name: cstr(m, m.S, L(FE.IniFXName)), bytes: fx.raw }) === 0) {
    print(fe, 0x45ae)
    setDummy(m, FE.FxDriver)
    return 1
  }
  m.ws16(L(FE.StagingHandle), 0xffff)
  const s = tryAlloc(m, 0x6400, 2)
  if (s.ok) {
    const p = m.kmem.pointer(s.handle, 0)
    if (p.ok) {
      m.ws16(L(FE.StagingHandle), s.handle)
      m.ws16(L(FE.StagingPtr), p.di)
      m.ws16(L(FE.StagingPtr + 2), p.es)
    }
  }
  return 0
}

/** LoadFileTailToHandle 0x46E9: raw DOS reads of the file from offset 200h, 8000h-byte chunks */
function LoadFileTailToHandle(fe, raw, handle, count) {
  const { m } = fe
  let pos = 0x200
  let dest = 0
  const chunk = (n) => {
    const p = m.kmem.pointer(handle, dest)
    const k = Math.max(0, Math.min(n, raw.length - pos))
    m.mem.set(raw.subarray(pos, pos + k), (p.es << 4) + p.di)
    pos += k
  }
  while (count > 0x8000) { chunk(0x8000); dest += 0x8000; count -= 0x8000 }
  if (count & 0xffff) chunk(count & 0xffff)
}

/** ShutdownSoundDrivers 0x477F: music AH=1, FreeMem of the four handles (CF ignored) */
export function ShutdownSoundDrivers(fe) {
  const { m } = fe
  const L = m.L
  callDriver(fe, 'music', FE.MusicDriver, 0x0100)
  for (const h of [FE.MusicHandle, FE.FxHandle, FE.SampleHandle]) {
    const bx = m.s16(L(h))
    if (bx) m.kmem.free(bx)
  }
  const bx = m.s16(L(FE.StagingHandle))
  if (bx !== 0xffff) m.kmem.free(bx)
}

/** LoadIntroDriver 0x45D3: CF (1 = failure); the active flag is set either way once AH=0 ran */
export function LoadIntroDriver(fe) {
  const { m } = fe
  const L = m.L
  setDummy(m, FE.IntroDriver)
  const name = cstr(m, m.S, L(FE.IniIntroName))
  const raw = fe.readFile(name)
  if (!raw) return 1
  const f = new OpenedFile(raw)
  m.ws16(L(FE.IntroSize), f.length & 0xffff); m.ws16(L(FE.IntroSize + 2), f.length >>> 16)
  const a = tryAlloc(m, f.length, 2)
  if (!a.ok) return 1
  m.ws16(L(FE.IntroHandle), a.handle)
  const p = m.kmem.pointer(a.handle, 0)
  if (!p.ok) return 1
  m.ws16(L(FE.IntroDriver), p.di); m.ws16(L(FE.IntroDriver + 2), p.es)
  f.read(m.mem, f.length, p.es, p.di)
  const ah = callDriver(fe, 'intro', FE.IntroDriver, 0x0000, { name, bytes: raw })
  m.ws16(L(FE.IntroActive), 0xff)
  return ah === 0 ? 1 : 0
}

/** FreeIntroDriver 0x4638 */
export function FreeIntroDriver(fe) {
  const { m } = fe
  const L = m.L
  const h = m.s16(L(FE.IntroHandle))
  if (h !== 0) {
    callDriver(fe, 'intro', FE.IntroDriver, 0x0400)
    callDriver(fe, 'intro', FE.IntroDriver, 0x0300)
    m.kmem.free(h)
  }
  m.ws16(L(FE.IntroActive), 0)
}

/**
 * IntroPlayFX 0x465D (GAL named call 'introplayfx', DS:SI -> FX id): l2/sound.js's IntroPlayFX -
 * the intro driver's AH=0Eh (AL = id - 36h) without an FX driver; with one (L2.INI FXName =
 * music\sblast.bin, loaded by LoadSoundDrivers above) the digitized trigger: the SBLAST.VOC file
 * of sample `id` resolved in the bank, copied to the staging buffer when 2400h..63FFh bytes, then
 * the FX driver's AH=0Eh with CX:BX -> it (TriggerSample). Returns the CX it leaves: `{ cx }` =
 * the sample's segment after a digitized trigger, else `{}` (CX untouched).
 */
export function IntroPlayFX(fe, { si }) {
  return L2IntroPlayFX(fe, fe.m.s16(si))
}

export { DRIVER_AL_SERVICES }
