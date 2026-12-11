/**
 * L2.RKO's game flow outside the level (asm/L2.asm): ColdStart 0x0 (setup, the main-menu
 * dispatcher, the exit path) and the frontend screens 0x741-0xED2 - each a .GAL script run through
 * GAL.RKO's `gal` around some bookkeeping of the progress record (12 tribes x 10 levels x
 * {saved, medal}), SAVE.DAT, the preferences and the level number.
 *
 * Every routine is a generator: `yield` = one displayed frame passes (inside gal, inside the
 * level, inside DO_THE_ANIM). The environment `fe` (frontend/index.js) supplies:
 *   fe.m                       the machine (l2/machine.js) - all state lives in its memory
 *   fe.gal(regs)               generator -> {cf}: GAL.RKO gal (AX script, BX screen, CX flags,
 *                              DX IFF, ES:DI parameter block)
 *   fe.playLevel()             generator: StartNewGame .. MLOut (the level, frame by frame)
 *   fe.vga.<name>(regs)        VGA.RKO far calls: InitVGA, ClearVRAM, GALSetMode, SetLevelColours
 *   fe.doTheAnim(es, di)       generator: VGA.RKO DO_THE_ANIM (ARK.ANM)
 *   fe.readFile / fe.writeFile / fe.fileExists   the DOS file layer (game files + SAVE.DAT)
 *   fe.int33(regs) -> regs, fe.getVector(n) / fe.setVector(n, {off, seg}), fe.dosKey(),
 *   fe.flushDosKeys()          mouse driver, interrupt vectors, DOS console input
 *   fe.hw                      machine fingerprint and retrace timing (see index.js HW_DEFAULTS)
 *   fe.driverLog               sound-driver calls ({drv, ah, al}, see l2/sound.js)
 * Quirks are kept and marked; offsets in comments are L2.RKO code offsets.
 */
import { FE, FE_CODE, P } from './layout.js'
import { AllocMemoryTable, FreeMemoryTable, LoadGlobalSpriteFiles } from '../l2/loaders.js'
import { PlayTune, EnableSoundDrivers, StopMusic } from '../l2/sound.js'
import { GameError } from '../l2/machine.js'
import { OpenedFile } from '../l2/files.js'
import { LoadIniFile } from './ini.js'
import { LoadSoundDrivers, ShutdownSoundDrivers, LoadIntroDriver, FreeIntroDriver } from './sound.js'
import { NumberToTwoDigitAscii, ReSetKInterrupt, SetSensitivity } from './publics.js'

const u16 = (v) => v & 0xffff
const s16 = (v) => (v << 16) >> 16

/** the parameter block every screen passes: DS:GALData */
const block = (m) => ({ es: m.S, di: m.L(FE.GALData) })
const pr = (m, o) => m.s16(m.L(FE.GALData + o))
const pw = (m, o, v) => m.ws16(m.L(FE.GALData + o), v)

/** gal with ES:DI = the block */
function* gal(fe, ax, bx, cx, dx) {
  const r = yield* fe.gal({ ax, bx, cx, dx, ...block(fe.m) })
  return r?.cf ? 1 : 0
}

/** record address of (tribe, level) in the progress record: 291Bh + 4*(tribe*10 + level) */
const recAddr = (m, tribe, level) => u16(u16(u16(u16(tribe * 10) + level) * 4) + m.L(FE.Progress))

// ------------------------------------------------------------------ progress record helpers

/** CountReachableLevels 0xE5E: 1 + leading levels with a saved count, max 10; 10 when IniCheat = 1 */
export function CountReachableLevels(m) {
  if (m.s16(m.L(FE.IniCheat)) === 1) return 10
  const tribe = m.s16(m.L(FE.CurrentTribe))
  for (let cx = 0; ;) {
    const bx = recAddr(m, tribe, cx)
    cx++
    if (cx === 10) return 10
    if (m.s16(bx) === 0) return cx
  }
}

/** LevelBestSaved 0xE91 */
export function LevelBestSaved(m) {
  return m.s16(recAddr(m, m.s16(m.L(FE.CurrentTribe)), m.s16(m.L(FE.LevelIndex))))
}

/**
 * TribeLowestMedal 0xEAD: unsigned min(3, the 10 medal words). Returns {ax, bx}: BX ends at the
 * NEXT tribe's first record (291Bh + 40*(tribe+1)) - TrophyScreenAndEnding's check relies on that.
 */
export function TribeLowestMedal(m, tribe) {
  let bx = u16(u16(u16(tribe * 10) * 4) + m.L(FE.Progress))
  let ax = 3
  for (let i = 0; i < 10; i++) {
    const md = m.s16(bx + 2)
    if (!(ax < md)) ax = md
    bx = u16(bx + 4)
  }
  return { ax, bx }
}

// ------------------------------------------------------------------ screens

/** RunMainMenuScript 0x741: gal(0Dh, 7, 3, 0Ah); {cf, ax = block word 0} */
export function* RunMainMenuScript(fe) {
  const cf = yield* gal(fe, 0x0d, 7, 3, 0x0a)
  return { cf, ax: pr(fe.m, 0) }
}

/** PracticeLevelSelectScreen 0xA9B: gal(10h, 5, 3, 0Dh) */
export function* PracticeLevelSelectScreen(fe) {
  const cf = yield* gal(fe, 0x10, 5, 3, 0x0d)
  return { cf, ax: cf ? undefined : pr(fe.m, 0) }
}

/** TribeMapScreen 0xD34: levels left per tribe in the block; MAP.GAL; 0Ch = trophy screen, else the tribe */
export function* TribeMapScreen(fe) {
  const { m } = fe
  const L = m.L
  for (;;) {
    const saved = m.s16(L(FE.CurrentTribe))
    m.ws16(L(FE.CurrentTribe), 0)
    let di = 0
    do {
      pw(m, di, u16(10 - CountReachableLevels(m)))
      di += 2
      m.ws16(L(FE.CurrentTribe), u16(m.s16(L(FE.CurrentTribe)) + 1))
    } while (m.s16(L(FE.CurrentTribe)) !== 0x0c)
    m.ws16(L(FE.CurrentTribe), saved)
    if (yield* gal(fe, 0x0b, 6, 3, 8)) return { cf: 1 }
    const ax = pr(m, 0)
    if (ax === 0x0c) {
      m.ws16(L(FE.TrophyFromMap), 0xff)
      yield* TrophyScreenAndEnding(fe)
      m.ws16(L(FE.TrophyFromMap), 0)
      continue
    }
    m.ws16(L(FE.CurrentTribe), ax)
    m.ws16(L(FE.TribeChosen), 0xff)
    return { cf: 0 }
  }
}

/** LevelSelectScreen 0xDA6: INFO.GAL; LevelIndex, CurrentStyle, LevelNum */
export function* LevelSelectScreen(fe) {
  const { m } = fe
  const L = m.L
  m.ws16(L(FE.CurrentStyle), 0xffff)
  if (m.s16(L(FE.TribeChosen)) !== 0) {
    m.ws16(L(FE.LevelIndex), 0)
    if (m.s16(L(FE.Restricted)) !== 0xff) {
      while (LevelBestSaved(m) !== 0) {
        m.ws16(L(FE.LevelIndex), u16(m.s16(L(FE.LevelIndex)) + 1))
        if (!(m.s16(L(FE.LevelIndex)) < 9)) break
      }
    }
  }
  m.ws16(L(FE.TribeChosen), 0)
  let max = 0
  if (m.s16(L(FE.Restricted)) !== 0xff) max = u16(CountReachableLevels(m) - 1)
  let tribe = m.s16(L(FE.CurrentTribe))
  if (tribe > 0x0b) tribe = 0
  pw(m, P.tribe, tribe)
  pw(m, P.level, m.s16(L(FE.LevelIndex)))
  pw(m, P.maxLevel, max)
  if (yield* gal(fe, 0x0a, 5, 3, 7)) return { cf: 1 }
  const lv = pr(m, P.tribe)
  m.ws16(L(FE.LevelIndex), lv)
  const t = m.s16(L(FE.CurrentTribe))
  m.ws16(L(FE.CurrentStyle), t)
  const n = NumberToTwoDigitAscii(u16(u16(t * 10) + lv))
  m.ws16(L(FE.LevelNum), u16(n.ax - 0x3030))
  m.ws8(L(FE.LevelNum + 2), (n.bl - 0x30) & 0xff)
  return { cf: 0 }
}

/**
 * LevelResultsScreen 0xC8D: MEDALS.GAL with {TotalHome, tribeDone, available, toLose}; the
 * record of (tribe, level) keeps the best saved count and that run's medal (signed compare).
 * Returns {cf, ax = the script's action}.
 */
export function* LevelResultsScreen(fe) {
  const { m } = fe
  const L = m.L
  pw(m, P.saved, m.s16(m.at.TotalHome))
  pw(m, P.tribeDone, 0)
  if (m.s16(L(FE.LevelIndex)) === 9) {
    let done = m.s16(L(FE.IniCheat)) === 1
    if (!done) {
      done = true
      let bx = recAddr(m, m.s16(L(FE.CurrentTribe)), 0)
      for (let i = 0; i < 9; i++, bx = u16(bx + 4)) if (m.s16(bx + 2) === 0) { done = false; break }
    }
    if (done) pw(m, P.tribeDone, 1)
  }
  pw(m, P.available, m.s16(L(FE.LemmingsAvailable)))
  pw(m, P.toLose, m.s16(L(FE.LemmsToLose)))
  if (yield* gal(fe, 0x0c, 5, 3, 9)) return { cf: 1 }
  const bx = recAddr(m, m.s16(L(FE.CurrentTribe)), m.s16(L(FE.LevelIndex)))
  m.ws16(L(FE.ResultRecPtr), bx)
  const home = m.s16(m.at.TotalHome)
  if (s16(home) > s16(m.s16(bx))) {
    m.ws16(bx, home)
    m.ws16(bx + 2, pr(m, P.medal))
  }
  return { cf: 0, ax: pr(m, P.action) }
}

/**
 * TrophyScreenAndEnding 0xB6A: AWARD.GAL with the 12 tribes' lowest medals; CF when some level is
 * unplayed. All played: every tribe needs gold and its level 9 saved >= 30 - the original's check
 * (0xBD8) reads [BX-4] with BX left by TribeLowestMedal at the next tribe's first record, i.e.
 * exactly that tribe's level-9 record. Pass: PlayTune(0Ch), DO_THE_ANIM, SetLevelColours,
 * ClearVRAM, END1-5.GAL; fail: TOUGH.GAL.
 */
export function* TrophyScreenAndEnding(fe) {
  const { m } = fe
  const L = m.L
  const cur = TribeLowestMedal(m, m.s16(L(FE.CurrentTribe))).ax
  for (let t = 0; t < 12; t++) pw(m, 2 * t, TribeLowestMedal(m, t).ax)
  let ax = m.s16(L(FE.CurrentTribe))
  const fromMap = m.s16(L(FE.TrophyFromMap)) === 0xff
  if (fromMap) ax = 0xffff
  pw(m, 0x18, ax)
  pw(m, 0x1a, cur)
  if (!fromMap) m.ws16(u16(u16(ax * 2) + m.L(FE.GALData)), 0)
  yield* gal(fe, 0x0f, 8, 3, 0x0c) // CF not checked
  let bx = m.L(FE.Progress)
  for (let i = 0; i < 0x78; i++, bx = u16(bx + 4)) {
    if ((m.s16(bx + 2) | m.s16(bx)) === 0) return { cf: 1 }
  }
  let pass = true
  for (let t = 0; t < 12; t++) {
    const r = TribeLowestMedal(m, t)
    bx = r.bx
    if (r.ax !== 3 || m.s16(u16(bx - 4)) < 0x1e) { pass = false; break }
  }
  if (!pass) {
    yield* gal(fe, 0x1a, 5, 3, 0x10)
    return { cf: 0 }
  }
  PlayTune(fe, 0x0c)
  if (fe.doTheAnim) yield* fe.doTheAnim(block(m))
  fe.vga.SetLevelColours?.({})
  fe.vga.ClearVRAM?.({})
  for (let i = 0; i < 5; i++) {
    const r = FE_CODE.GalScriptTable5 + 6 * i
    yield* gal(fe, m.cs16('L2', r), m.cs16('L2', r + 2), 3, m.cs16('L2', r + 4))
  }
  return { cf: 0 }
}

/** PreferencesScreen 0xAC2: the INI values to PREFS.GAL and back, then input device + sensitivity */
export function* PreferencesScreen(fe) {
  const { m } = fe
  const L = m.L
  pw(m, P.input, m.s16(L(FE.IniInput)))
  pw(m, P.sensitivity, m.s16(L(FE.IniSensitivity)))
  pw(m, P.music, m.s16(L(FE.IniMusic)))
  pw(m, P.soundFX, m.s16(L(FE.IniSoundFX)))
  pw(m, P.cheat, 0)
  pw(m, P.cheatShown, 0)
  pw(m, P.mono, m.s16(L(FE.MonoFlag)))
  if (m.s16(L(FE.IniCheat)) !== 0xffff) {
    pw(m, P.cheatShown, 1)
    pw(m, P.cheat, m.s16(L(FE.IniCheat)))
  }
  if (yield* gal(fe, 0x0e, 5, 3, 0x0b)) return
  if (m.s16(L(FE.IniInput)) !== 0xffff) m.ws16(L(FE.IniInput), pr(m, P.input))
  m.ws16(L(FE.IniSensitivity), pr(m, P.sensitivity))
  m.ws16(L(FE.IniMusic), pr(m, P.music))
  m.ws16(L(FE.IniSoundFX), pr(m, P.soundFX))
  m.ws16(L(FE.MonoFlag), pr(m, P.mono))
  if (m.s16(L(FE.IniCheat)) !== 0xffff) m.ws16(L(FE.IniCheat), pr(m, P.cheat))
  yield* InitInputDevice(fe)
  SetSensitivity(fe, { si: L(FE.IniInput) })
  fe.events?.push('prefs')
}

/** LoadSaveFile 0x8C7: SAVE.DAT (0FD8h bytes) into es:di, or the default image when it does not exist */
export function LoadSaveFile(fe, es, di) {
  const { m } = fe
  const name = saveName(m)
  if (fe.fileExists(name)) {
    const f = new OpenedFile(fe.readFile(name))
    f.read(m.mem, 0xfd8, es, di)
    return
  }
  m.copy(es, di, m.codeSeg.L2, FE_CODE.UnsavedPositionNames, 0xc8)
  di = u16(di + 0xc8)
  for (let s = 0; s < 8; s++) {
    for (let i = 0; i < 0xf0; i++) { m.w16(es, di, 0); di = u16(di + 2) }
    m.w16(es, di, 1); di = u16(di + 2)
  }
}

const saveName = (m) => { let s = ''; for (let o = m.L(FE.SaveName); m.s8(o); o++) s += String.fromCharCode(m.s8(o)); return s }

/** SaveGameScreen 0x803: SAVE.GAL; the progress record into slot P+64h; SAVE.DAT rewritten */
export function* SaveGameScreen(fe) {
  const { m } = fe
  const img = u16(m.L(FE.GALData) + P.saveImage)
  LoadSaveFile(fe, m.S, img)
  m.copy(m.S, m.L(FE.GALData + P.names), m.S, img, 0xc8)
  if (yield* gal(fe, 0x13, 5, 3, 0x0e)) return
  if (pr(m, P.confirmed) === 0) return
  LoadSaveFile(fe, m.S, img)
  m.copy(m.S, img, m.S, m.L(FE.GALData + P.names), 0xc8)
  const off = u16(u16((pr(m, P.slot) - 1) * 0x1e2) + 0xc8)
  m.copy(m.S, u16(off + img), m.S, m.L(FE.Progress), 0x1e2)
  const bytes = new Uint8Array(0xfd8)
  for (let i = 0; i < 0xfd8; i++) bytes[i] = m.s8(img + i)
  fe.writeFile(saveName(m), bytes) // INT 21h AH=3Ch / 40h / 3Eh; LOAD FreeFile(name)
  fe.events?.push('save')
}

/** LoadGameScreen 0x918: LOAD.GAL; slot P+64h of SAVE.DAT into the progress record */
export function* LoadGameScreen(fe) {
  const { m } = fe
  const name = saveName(m)
  if (fe.fileExists(name)) {
    const f = new OpenedFile(fe.readFile(name))
    f.read(m.mem, 0xc8, m.S, m.L(FE.GALData + P.names))
  } else {
    m.copy(m.S, m.L(FE.GALData + P.names), m.codeSeg.L2, FE_CODE.UnsavedPositionNames, 0xc8)
  }
  if (yield* gal(fe, 0x12, 5, 3, 0x0e)) return
  if (pr(m, P.confirmed) === 0) return
  const raw = fe.fileExists(name) ? fe.readFile(name) : null
  if (!raw) return // OpenFile CF
  const f = new OpenedFile(raw)
  const prod = (pr(m, P.slot) - 1) & 0xffff
  const pos = (((Math.imul(prod, 0x1e2) >>> 16) & 0xffff) * 0x10000) + u16(u16(prod * 0x1e2) + 0xc8)
  f.seek(pos)
  f.read(m.mem, 0x1e2, m.S, m.L(FE.Progress))
  fe.events?.push('load')
}

/** PlayIntroSequence 0x785: intro driver; the 8 intro scripts (CX = 83h), Escape ends early */
export function* PlayIntroSequence(fe) {
  const { m } = fe
  StopMusic(fe)
  LoadIntroDriver(fe)
  for (let i = 0; i < 8; i++) {
    const r = FE_CODE.GalScriptTable8 + 6 * i
    if (yield* gal(fe, m.cs16('L2', r), m.cs16('L2', r + 2), 0x83, m.cs16('L2', r + 4))) break
  }
  FreeIntroDriver(fe)
}

/**
 * InitInputDevice 0x2B09: IniInput -1 -> 0; 0 mouse (saved INT 33h vector restored, driver reset
 * must answer AX != 0, else ErrorHandler 4001h; InitMouseRange); 1 joystick (JOYSTICK.GAL; Esc
 * there -> mouse); others nothing.
 */
export function* InitInputDevice(fe) {
  const { m } = fe
  const L = m.L
  let ax = m.s16(L(FE.IniInput))
  if (ax === 1) {
    yield* gal(fe, 0x11, 5, 3, 0x0b) // RunJoystickSetupScript 0x766, CF not checked
    if (m.s16(L(FE.IniInput)) !== 0xffff) {
      fe.setVector(0x33, { off: 0x2b67, seg: m.codeSeg.L2 }) // JoystickInt33Handler
      return
    }
    ax = 0xffff
  }
  if (ax === 0xffff) { m.ws16(L(FE.IniInput), 0); ax = 0 }
  if (ax !== 0) return
  const seg = m.s16(L(FE.MouseVectorSeg))
  const off = m.s16(L(FE.MouseVectorOff))
  if ((seg | off) === 0) throw new GameError('no mouse driver (ErrorHandler 4001h)')
  fe.setVector(0x33, { off, seg })
  if ((fe.int33({ ax: 0 }).ax & 0xffff) === 0) throw new GameError('mouse reset failed (ErrorHandler 4001h)')
  InitMouseRange(fe)
}

/** InitMouseRange 0x2872 */
export function InitMouseRange(fe) {
  const { m } = fe
  fe.int33({ ax: 4, cx: 0x170, dx: 0xc0 })
  fe.int33({ ax: 7, cx: 0x30, dx: 0x2b0 })
  fe.int33({ ax: 8, cx: 0x10, dx: 0x1a0 })
  m.ws16(m.L(FE.INPUT), 0xb8)
  m.ws16(m.L(FE.INPUT + 2), 0x60)
  m.ws16(m.L(FE.INPUT + 4), 0)
}

// ------------------------------------------------------------------ ColdStart

/** SaveCodeChecksum 0x3716: byte sum of L2's code below 36FEh -> [545Ah] */
export function SaveCodeChecksum(m) {
  let bx = 0
  for (let i = 0; i < FE_CODE.ComputeCodeChecksumEnd; i++) bx = u16(bx + m.cs8('L2', i))
  m.ws16(m.L(FE.CodeChecksum), bx)
}

/** ChecksumBiosDate 0x722: byte sum of the 11 BIOS date bytes at F000:FFF5 (fe.hw.biosDate, or the sum fe.hw.biosSum) */
export function ChecksumBiosDate(fe) {
  const { m, hw } = fe
  const sum = hw.biosDate ? hw.biosDate.slice(0, 11).reduce((a, b) => (a + b) & 0xffff, 0) : hw.biosSum
  m.ws16(m.L(FE.BiosSum), sum & 0xffff)
}

/**
 * ChecksumBootSector 0x6DA: INT 25h reads drive C's boot sector into DS:GALData; word sum of its
 * first 24 words. fe.hw.bootSector (512 bytes) or just the sum fe.hw.bootSum.
 */
export function ChecksumBootSector(fe) {
  const { m, hw } = fe
  let sum = hw.bootSum
  if (hw.bootSector) {
    const at = m.L(FE.GALData)
    hw.bootSector.forEach((b, i) => m.ws8(at + i, b))
    sum = 0
    for (let i = 0; i < 48; i += 2) sum = (sum + m.s16(at + i)) & 0xffff
  }
  m.ws16(m.L(FE.BootSum), sum & 0xffff)
}

/** CalibrateRetraceTimer 0x2765 with the measured retrace/display lengths from fe.hw */
export function CalibrateRetraceTimer(fe) {
  const { m } = fe
  const L = m.L
  const { retraceTicks, displayTicks, overheadTicks } = fe.hw
  m.ws16(L(FE.RetraceTicks), u16(retraceTicks - overheadTicks))
  m.ws16(L(FE.DisplayTicks), u16(displayTicks - overheadTicks))
  const d = m.s16(L(FE.DisplayTicks))
  const ax = u16(Math.floor(d / 0x190) * 32)
  m.ws16(L(FE.PitPeriod), u16(u16(d + m.s16(L(FE.RetraceTicks))) - ax))
}

/**
 * ColdStart 0x0 as a generator. Ends (returns) when Exit is chosen or the menu script is aborted;
 * fe.exit() is the retf to the kernel.
 */
export function* ColdStart(fe) {
  const { m } = fe
  const L = m.L
  SaveCodeChecksum(m)
  ChecksumBiosDate(fe)
  ChecksumBootSector(fe)
  // INT 10h text mode / cursor (0x15-0x27); CRTC ports into BIOS+2/+4 (0x29-0x3D)
  m.ws16(m.at.BIOS + 2, 0x3d4)
  m.ws16(m.at.BIOS + 4, 0x3da)
  CalibrateRetraceTimer(fe)
  AllocMemoryTable(m, 0)
  LoadIniFile(m, fe.readFile)
  m.ws16(L(FE.Restricted), 0)
  if (m.s16(L(FE.BiosSum)) !== m.s16(L(FE.IniBios)) || m.s16(L(FE.BootSum)) !== m.s16(L(FE.IniBoot))) {
    m.ws16(L(FE.Restricted), 0xff)
    m.ws16(L(FE.IniCheat), 0xffff)
  }
  LoadSoundDrivers(fe)
  LoadGlobalSpriteFiles(m)
  // SaveMouseVector / SaveKeyboardVector / SaveTimerVector (INT 21h AH=35h)
  const v33 = fe.getVector(0x33)
  m.ws16(L(FE.MouseVectorOff), v33.off); m.ws16(L(FE.MouseVectorSeg), v33.seg)
  const v09 = fe.getVector(9)
  m.ws16(L(FE.KbdVector + 2), v09.seg); m.ws16(L(FE.KbdVector), v09.off)
  const v08 = fe.getVector(8)
  m.ws16(L(FE.TimerVector + 2), v08.seg); m.ws16(L(FE.TimerVector), v08.off)
  // InstallTimerISR 0x25EA (PIT programming and the retrace sync are hardware)
  m.ws16(L(FE.IsrBusy), 0)
  fe.setVector(8, { off: 0x26b0, seg: m.codeSeg.L2 })
  m.ws16(L(FE.TimerPhase), 2)
  m.ws16(L(FE.TimerTick), 0)
  AllocMemoryTable(m, 1)
  fe.vga.InitVGA({})
  FreeMemoryTable(m, 1)
  m.ws16(L(FE.CurrentTribe), 1)
  m.fill(m.S, L(FE.Progress), 0x1e0, 0)
  fe.vga.ClearVRAM?.({})
  // INT 10h AX=13h
  fe.vga.GALSetMode?.({})
  yield* InitInputDevice(fe)
  SetSensitivity(fe, { si: L(FE.IniInput) })

  const restricted = () => m.s16(L(FE.Restricted)) === 0xff
  let at = 'CF'
  for (;;) {
    if (at === 'CF') { PlayTune(fe, 0x0d); at = 'D7' }
    if (at === 'D7') {
      const r = yield* RunMainMenuScript(fe)
      if (r.cf) break
      m.ws16(L(FE.TribeChosen), 0xff)
      const ax = r.ax
      if (ax === 5) { at = '138'; continue }
      if (ax === 0x0a) break
      if (ax === 7) { EnableSoundDrivers(fe); yield* PreferencesScreen(fe); at = 'CF'; continue }
      if (ax === 6) { at = '12E'; continue }
      if (restricted()) continue
      if (ax === 0x0b) { at = 'practice'; continue }
      if (ax === 8) { yield* LoadGameScreen(fe); continue }
      if (ax === 9) { yield* SaveGameScreen(fe); continue }
      if (ax === 0x0d) { at = 'intro'; continue }
      continue
    }
    if (at === '12E') {
      const r = yield* TribeMapScreen(fe)
      at = r.cf ? 'D7' : '138'
      continue
    }
    if (at === '138') {
      const r = yield* LevelSelectScreen(fe)
      if (r.cf) { at = 'D7'; continue }
      m.ws16(L(FE.PracticeFlag), 0)
      EnableSoundDrivers(fe)
      yield* fe.playLevel()
      fe.vga.GALSetMode?.({})
      const res = yield* LevelResultsScreen(fe)
      if (res.cf || restricted()) { at = 'CF'; continue }
      if (res.ax === 2) { at = '138'; continue }
      if (res.ax === 1) { at = 'CF'; continue }
      if (res.ax === 4) {
        EnableSoundDrivers(fe)
        const t = yield* TrophyScreenAndEnding(fe)
        at = t.cf ? '12E' : 'D7'
        continue
      }
      m.ws16(L(FE.LevelIndex), u16(m.s16(L(FE.LevelIndex)) + 1))
      at = '138'
      continue
    }
    if (at === 'practice') {
      const r = yield* PracticeLevelSelectScreen(fe)
      if (r.cf) { at = 'D7'; continue }
      m.ws8(L(FE.LevelNum), 9)
      m.ws8(L(FE.LevelNum + 1), 0)
      m.ws8(L(FE.LevelNum + 2), 0)
      let ax = u16(pr(m, P.practiceLevel) - 10)
      if (ax & 0x8000) ax = u16(ax + 10)
      else m.ws8(L(FE.LevelNum + 1), (m.s8(L(FE.LevelNum + 1)) + 1) & 0xff)
      m.ws8(L(FE.LevelNum + 2), (m.s8(L(FE.LevelNum + 2)) + ax) & 0xff)
      m.ws16(L(FE.PracticeFlag), 0xff)
      m.ws16(L(FE.LemmingsAvailable), 0x3c)
      EnableSoundDrivers(fe)
      yield* fe.playLevel()
      fe.vga.GALSetMode?.({})
      at = 'CF'
      continue
    }
    if (at === 'intro') {
      FreeMemoryTable(m, 0)
      yield* PlayIntroSequence(fe)
      AllocMemoryTable(m, 0)
      LoadGlobalSpriteFiles(m)
      at = 'CF'
      continue
    }
    throw new Error(`ColdStart: bad state ${at}`)
  }
  // 0x188: NoOpInputHook, ReSetKInterrupt, RestoreTimer, ShutdownSoundDrivers, PIT back to 18.2 Hz
  ReSetKInterrupt(fe)
  fe.setVector(8, { off: m.s16(L(FE.TimerVector)), seg: m.s16(L(FE.TimerVector + 2)) })
  ShutdownSoundDrivers(fe)
  return 'exit'
}
