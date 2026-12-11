/**
 * Named offsets for the frontend transcription (L2.RKO outside the level, asm/L2.asm).
 *
 * FE: L2.RKO shared-chunk variables RELATIVE to L2's chunk (`m.L(FE.x)`), as the `reloc fixup
 * mode 1` operands of asm/L2.asm. FE_CODE: L2.RKO code offsets (routines the harness calls,
 * constant tables read from the bound code). GAL_SCRIPT: GAL.RKO's GalScriptFileNames indices.
 */
export const FE = Object.freeze({
  INPUT: 0x0000,
  GALData: 0x0035, // the GAL parameter block P every frontend screen passes (DS:GALData)
  LevelIndex: 0x283d, // level 0..9 within the tribe
  LemmsToLose: 0x2846,
  ResultRecPtr: 0x2848, // last LevelResultsScreen record pointer (shared offset)
  SaveName: 0x284a, // 'save.dat'
  Progress: 0x291b, // 12 tribes x 10 levels x {saved, medal} + last-tribe word = 1E2h bytes
  CurrentTribe: 0x2afb,
  PracticeFlag: 0x2afd,
  LemmingsAvailable: 0x2b01,
  LevelMedal: 0x2b03, // medal of the level being previewed (CreateSmallMap)
  TrophyFromMap: 0x2b05, // 0FFh while TrophyScreenAndEnding runs from the tribe map
  BiosSum: 0x2b07,
  BootSum: 0x2b09,
  Restricted: 0x2b0b, // 0FFh = machine fingerprint mismatch (Load/Save/Practice/Intro refused)
  TribeChosen: 0x2b0d,
  DiskIo: 0x2b0f, // INT 25h large-partition packet
  CurrentStyle: 0x2cb4,
  LevelNum: 0x2cb7,
  LevelName: 0x2cba, // 'levels\levelNNN.dat'
  LevelAscii: 0x2cc6,
  pSmallBlocks: 0x4071, // L2BS preview pixels (CreateSmallMap's style preview)
  KbdVector: 0x4876, // old INT 09h offset, segment
  TimerVector: 0x493e, // old INT 08h offset, segment
  TimerTick: 0x4942,
  IsrBusy: 0x494a,
  PitPeriod: 0x494c,
  DisplayTicks: 0x494e,
  RetraceTicks: 0x4950,
  TimerPhase: 0x4952,
  VBCallback1: 0x4b5c,
  VBCallback2: 0x4b60,
  MouseVectorSeg: 0x4b64,
  MouseVectorOff: 0x4b66,
  CodeChecksum: 0x545a,
  IniName: 0x5b9e, // 'l2.ini'
  IniSection: 0x5ba5, // '[l2prefs]'
  IniCheat: 0x5baf,
  IniInput: 0x5bb1,
  IniSensitivity: 0x5bb3,
  IniMusic: 0x5bb5,
  IniSoundFX: 0x5bb7,
  MonoFlag: 0x5bb9,
  IniBios: 0x5bbb,
  IniBoot: 0x5bbd,
  IniSoundWord1: 0x5bbf,
  IniSoundWord2: 0x5bc1,
  IniSoundName: 0x5bc3, // 1Ch bytes
  IniFXName: 0x5bdf, // 1Ch bytes
  IniIntroName: 0x5bfb,
  IniKeyTable: 0x5c17, // 18-byte {key[16], pValue}
  BeepName: 0x5d13, // 'music\beep.bin'
  MusicHandle: 0x5d22,
  MusicDriver: 0x5d24, // far entry
  MusicSize: 0x5d28, // dword
  FxHandle: 0x5d2c,
  FxDriver: 0x5d2e, // far entry
  FxSize: 0x5d32,
  StagingHandle: 0x5d36,
  StagingPtr: 0x5d38,
  IntroHandle: 0x5d3c,
  IntroDriver: 0x5d3e,
  IntroSize: 0x5d42,
  SampleHandle: 0x5d46,
  SampleSize: 0x5d48,
  IntroActive: 0x5d4c,
  SampleOffsets: 0x5d4e, // 200h bytes: the .voc index
})

/** GAL parameter block field offsets (docs/asm/structs.l2.json) */
export const P = Object.freeze({
  choice: 0x00,
  // GalLevelSelBlock
  tribe: 0x00, level: 0x02, maxLevel: 0x04,
  // GalResultsBlock
  saved: 0x00, tribeDone: 0x02, available: 0x04, toLose: 0x06, medal: 0x08, action: 0x0a,
  // GalPrefsBlock
  input: 0x00, sensitivity: 0x02, music: 0x04, soundFX: 0x06, cheat: 0x08, cheatShown: 0x0a, mono: 0x0c,
  // GalPracticeBlock
  practiceLevel: 0x10,
  // GalSaveBlock
  slot: 0x64, confirmed: 0x6e, names: 0x3e8, saveImage: 0x1000,
})

export const FE_CODE = Object.freeze({
  ColdStart: 0x0000,
  MenuLoop: 0x00cf,
  StartNewGame: 0x0244,
  GalScriptTable8: 0x07d3,
  UnsavedPositionNames: 0x09d2,
  GalScriptTable5: 0x0c58,
  FanFareFXTable: 0x0c85,
  CreateSmallMap: 0x0ed3,
  NumberToTwoDigitAscii: 0x1141,
  GetStyleFileName: 0x1a34,
  StyleFileNames: 0x1a40,
  GetInput: 0x2482,
  SetSensitivity: 0x2ae1,
  MouseSensitivityTable: 0x2afd,
  SetJoyValue: 0x2bd7,
  ComputeCodeChecksumEnd: 0x36fe,
  LoadIniFile: 0x41a4,
  DummyDriverEntry: 0x477e,
  IntroPlayFX: 0x465d,
})

/** GAL.RKO GalScriptFileNames indices (gal's AX) */
export const GAL_SCRIPT = Object.freeze({
  logo: 1, intro: 2, waking: 3, dayvill: 4, talisman: 5, catast: 6, middle: 7, endscene: 8, talis2: 9,
  info: 0x0a, map: 0x0b, medals: 0x0c, menu: 0x0d, prefs: 0x0e, award: 0x0f, practice: 0x10, joystick: 0x11,
  load: 0x12, save: 0x13, end1: 0x14, end2: 0x15, end3: 0x16, end4: 0x17, end5: 0x18, end0: 0x19, tough: 0x1a,
})

/** main-menu choices (word 0 of the block after MENU.GAL) */
export const MENU = Object.freeze({ Play: 5, Map: 6, Prefs: 7, Load: 8, Save: 9, Exit: 0x0a, Practice: 0x0b, Intro: 0x0d })

export const TRIBES = Object.freeze(['Classic', 'Beach', 'Cavelems', 'Circus', 'Egyptian', 'Highland', 'Medieval', 'Outdoor', 'Polar', 'Shadow', 'Space', 'Sports'])
