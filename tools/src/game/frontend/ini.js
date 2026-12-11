/**
 * L2.INI: LoadIniFile 0x41A4, SetIniDefaults 0x4237, ParseIniKeys 0x4290, FindSubstring 0x431C
 * (asm/L2.asm), transcribed on the machine's memory - the file is read into a kernel block that is
 * freed again (its bytes stay in the freed memory, as in the original).
 *
 * The game never writes L2.INI (L2.RKO has exactly one DOS create call, SaveGameScreen's
 * 'save.dat'; INSTALL.EXE writes the INI). `formatIni` is a port extension for keeping the
 * preferences across sessions: it writes the keys in the shipped file's layout.
 */
import { FE } from './layout.js'
import { OpenedFile } from '../l2/files.js'
import { allocMem, getMemPointer, freeMem } from '../l2/machine.js'
import { cstr } from '../l2/loaders.js'

const u16 = (v) => v & 0xffff

/**
 * FindSubstring 0x431C: NUL-terminated pattern at patSeg:si in the buffer es:di (cx bytes left).
 * The first byte is found with `repne scasb`, then `jcxz` gives up - also when the match was the
 * buffer's last byte; a mismatch further in rescans from the byte after the mismatching one.
 * @returns {{found: boolean, di: number, cx: number}}  di just past the match when found
 */
export function FindSubstring(m, patSeg, si, es, di, cx) {
  const dx = si
  for (;;) {
    si = dx
    const al = m.r8(patSeg, si); si = u16(si + 1)
    // repne scasb
    while (cx !== 0) {
      const b = m.r8(es, di); di = u16(di + 1); cx = u16(cx - 1)
      if (b === al) break
    }
    if (cx === 0) return { found: false, di, cx }
    let mismatch = false
    for (;;) {
      const c = m.r8(patSeg, si); si = u16(si + 1)
      if (c === 0) return { found: true, di, cx }
      const b = m.r8(es, di); di = u16(di + 1)
      if (b !== c) { mismatch = true; break }
      cx = u16(cx - 1)
      if (cx === 0) return { found: false, di, cx }
    }
    if (mismatch) {
      cx = u16(cx - 1)
      if (cx === 0) return { found: false, di, cx }
    }
  }
}

/** SetIniDefaults 0x4237 (IniIntroName is not cleared) */
export function SetIniDefaults(m) {
  const L = m.L
  m.ws16(L(FE.IniInput), 0)
  m.ws16(L(FE.IniSensitivity), 2)
  m.ws16(L(FE.IniMusic), 0xffff)
  m.ws16(L(FE.IniSoundFX), 0xffff)
  m.ws16(L(FE.IniCheat), 0xffff)
  m.ws16(L(FE.IniBios), 0xffff)
  m.ws16(L(FE.IniBoot), 0xffff)
  m.ws16(L(FE.IniSoundWord1), 0)
  m.ws16(L(FE.IniSoundWord2), 0)
  m.ws16(L(FE.MonoFlag), 0)
  m.fill(m.S, L(FE.IniSoundName), 0x1c, 0)
  m.fill(m.S, L(FE.IniFXName), 0x1c, 0)
}

const isBlank = (c) => c === 0x20 || c === 0x09

/**
 * ParseIniKeys 0x4290: every key of the table (DS:SI, 18-byte records) is searched in the whole
 * buffer es:di (cx bytes); 'key [blanks] = [blanks]' then a quoted string (copied up to the closing
 * quote, no limit, no NUL) or a decimal number (16-bit, stored at the first non-digit).
 */
export function ParseIniKeys(m, si, es, di, cx) {
  for (;; si = u16(si + 0x12)) {
    const pv = m.s16(si + 0x10)
    if (pv === 0) return
    const r = FindSubstring(m, m.S, si, es, di, cx)
    if (!r.found) continue
    let d = r.di
    let ok = false
    for (;;) {
      const al = m.r8(es, d); d = u16(d + 1)
      if (al === 0x3d) { ok = true; break }
      if (!isBlank(al)) break
    }
    if (!ok) continue
    while (isBlank(m.r8(es, d))) d = u16(d + 1)
    if (m.r8(es, d) === 0x22) {
      d = u16(d + 1)
      let bx = pv
      for (let n = 0; ; n++) {
        if (n > 0x10000) throw new Error('ParseIniKeys: no closing quote in 64 KB (the original runs on)')
        const al = m.r8(es, d)
        if (al === 0x22) break
        d = u16(d + 1)
        m.ws8(bx, al)
        bx = u16(bx + 1)
      }
    } else {
      let bx = 0
      for (;;) {
        const al = m.r8(es, d); d = u16(d + 1)
        if (al < 0x30 || al > 0x39) break
        bx = u16(bx * 10 + (al - 0x30))
      }
      m.ws16(pv, bx)
    }
  }
}

/**
 * LoadIniFile 0x41A4. `readFile(dosPath)` gives the file bytes or null (missing: defaults only).
 * Allocation failure is the kernel's ErrorHandler (allocMem throws GameError).
 */
export function LoadIniFile(m, readFile = m.readFile) {
  const L = m.L
  SetIniDefaults(m)
  const raw = readFile(cstr(m, m.S, L(FE.IniName)))
  if (!raw) return { loaded: false }
  const f = new OpenedFile(raw)
  const size = f.length >>> 0
  const h = allocMem(m, size, 2)
  const { es, di } = getMemPointer(m, h, 0)
  f.read(m.mem, size, es, di)
  const cx = size & 0xffff
  let section = false
  if (FindSubstring(m, m.S, L(FE.IniSection), es, di, cx).found) {
    section = true
    ParseIniKeys(m, L(FE.IniKeyTable), es, di, cx)
    if (FindSubstring(m, m.S, L(FE.BeepName), m.S, L(FE.IniSoundName), 0x1c).found) m.ws16(L(FE.IniMusic), 0xffff)
  }
  freeMem(m, h)
  return { loaded: true, section }
}

/** the preference values as the game holds them (signed where -1 means "not set") */
export function readPrefs(m) {
  const L = m.L
  const w = (o) => { const v = m.s16(L(o)); return v === 0xffff ? -1 : v }
  const s = (o) => { let t = ''; for (let i = 0; i < 0x1c; i++) { const c = m.s8(L(o) + i); if (!c) break; t += String.fromCharCode(c) } return t }
  return {
    Bios: w(FE.IniBios), Boot: w(FE.IniBoot), Music: w(FE.IniMusic), SoundFX: w(FE.IniSoundFX), Mono: w(FE.MonoFlag),
    SoundName: s(FE.IniSoundName), FXName: s(FE.IniFXName), IntroName: s(FE.IniIntroName),
    Input: w(FE.IniInput), Sensitivity: w(FE.IniSensitivity), Cheat: w(FE.IniCheat),
    SoundWord1: w(FE.IniSoundWord1), SoundWord2: w(FE.IniSoundWord2),
  }
}

/**
 * Port extension (the original never writes L2.INI): the file text for `prefs` in the shipped
 * layout (CRLF, '[l2prefs]', 'Key = value'). Values of -1 are left out (they are the defaults the
 * game uses for a missing key); Cheat is written only when set.
 */
export function formatIni(prefs) {
  const lines = ['[l2prefs]']
  const num = (k) => { if (prefs[k] !== undefined && prefs[k] !== -1) lines.push(`${k} = ${prefs[k] & 0xffff}`) }
  const str = (k) => { if (prefs[k] !== undefined) lines.push(`${k} = "${prefs[k]}"`) }
  num('Bios'); num('Boot'); num('Music'); num('SoundFX'); num('Mono')
  str('SoundName'); if (prefs.FXName) str('FXName'); str('IntroName')
  num('Input'); num('Sensitivity'); num('Cheat')
  if (prefs.SoundWord1) num('SoundWord1')
  if (prefs.SoundWord2) num('SoundWord2')
  return new TextEncoder().encode(lines.map((l) => `${l}\r\n`).join(''))
}
