/**
 * Named offsets for the level-setup transcription (tools/src/game/l2/).
 *
 * L2V: L2.RKO shared-chunk variables, RELATIVE to L2's chunk (the `reloc fixup mode 1` operands
 * of asm/L2.asm; names = asm/L2.shared.asm labels or exports where they exist, else descriptive).
 * VGAV: the same for VGA.RKO's chunk (asm/VGA.asm). Exports that other modules import are used
 * through `at.<Name>` (world.js computeLayout) instead.
 * L2_CODE / VGA_CODE / PROCESS_CODE_TABLES: code offsets (routines called by the harness, constant
 * tables the transcription reads from the bound code segments).
 */
export const L2V = Object.freeze({
  INPUT: 0x0000, // x, y, buttons
  pTopStack: 0x000e,
  GALData: 0x0035, // L2OB section (count word, then definitions); +800h block pool; +1100h icon ptrs
  IconsTypeShadow: 0x0035, // practice mode: the level's skills are read here instead
  LevelTime: 0x2835, // 3 ASCII bytes
  LevelTimeSaved: 0x283f,
  LevelTimeSaved2: 0x2841,
  MapScrollSaved: 0x2842, // MAP+0/+2 for RestartGame
  LemmsToLose: 0x2846,
  ProgressRecord: 0x291b,
  LastTribe: 0x2afb,
  PracticeFlag: 0x2afd,
  QSFlag: 0x2aff,
  LemmingsAvailable: 0x2b01,
  MEM: 0x2b1a, // handles: +0 sprites/tiles (20C00h), +4 lemming anims (15000h), +8 map (3D98h),
  //            +0Ch PMASK (7B00h), +0Eh cursor shapes, +10h panel, +14h masks, +16h intern
  SpriteMemHandle: 0x2b36,
  VlemmsName: 0x2b38,
  PointerName: 0x2b43,
  PanelName: 0x2b4f,
  MasksName: 0x2b59,
  InternName: 0x2b63,
  IconsName: 0x2b6e,
  BlockPoolPtr: 0x2b78,
  L2BFBase: 0x2b7a,
  L2BABase: 0x2b7c,
  BlockIndex: 0x2b7e,
  SpriteAlloc: 0x2b80,
  L2SSBase: 0x2b82,
  L2SFBase: 0x2b84,
  L2SABase: 0x2b86,
  SpriteIndex: 0x2b88,
  MaskIndex: 0x2b8a,
  InternIndex: 0x2b8c,
  MaxBlockAlloc: 0x2b8e,
  SpriteSize: 0x2b90,
  VlemmsLoadOffset: 0x2b92, // dword
  VlemmsNextPtr: 0x2b96,
  SectionCount: 0x2b98,
  LemmingIFFTable: 0x2b9a,
  ActualLevelName: 0x2c9a,
  CurrentMapSize: 0x2cb2,
  CurrentStyle: 0x2cb4,
  Edited: 0x2cb6,
  LevelNum: 0x2cb7, // 3 digit bytes
  LevelName: 0x2cba,
  LevelAscii: 0x2cc6,
  MinsNum: 0x2cce,
  ObjList: 0x2cd1,
  CollIndex: 0x3cd1,
  wCollNum: 0x3dd1,
  pObjList: 0x3dd3,
  pCollIndex: 0x3dd5,
  ObjX: 0x3dd7,
  ObjY: 0x3dd9,
  ObjRepX: 0x3ddb,
  ObjRepY: 0x3ddd,
  PieceMapFlags: 0x3ddf, // map cell word 0 (flags) for the piece being stamped
  PieceMapTile: 0x3de1, // map cell word 1 (byte-swapped piece word 4)
  ObjBuff: 0x3de3, // 64 x 10-byte L2BO placements
  CurObjHeader: 0x4063,
  CurObjPieces: 0x4065,
  EditBlock: 0x4067, // {x, y, tile}
  pCurrentObject: 0x406d, // far pointer
  MapRowTable: 0x4671,
  PieceFrame: 0x4871,
  PieceFrameMode: 0x4873, // 0FFh = frame 0 for every piece; 0 = cycle (object type 6)
  VBCallback1: 0x4b5c,
  VBCallback2: 0x4b60,
  TimerTick: 0x4942,
  Keys: 0x4882,
  SelectedIcon: 0x4c27,
  PanelFlag: 0x4c31,
  IconValsLive: 0x4c36,
  IconValsSaved: 0x4c3e,
  FillTable: 0x4cba, // 4 x 1E8h
  SCROLLflags: 0x545c,
  SCROLLflags1: 0x545d,
  SCREEN1: 0x545e,
  MAP1: 0x5480,
  SwapFlag: 0x54a2,
  ChainAllocCount: 0x54a4,
  ChainAllocPtr: 0x54a6,
  ChainRecords: 0x54a8,
  ObjSeqCounter: 0x5b9c,
  IniCheat: 0x5baf,
  MusicDriver: 0x5d24, // far entry points of the three driver slots (5D24h/5D28h/5D2Ch)
})

export const VGAV = Object.freeze({
  BlockDataSegVar: 0x0ca0,
  CursorX: 0x0cc6,
  CursorY: 0x0cc8,
  CursorShapes: 0x0cce,
  CursorFlag: 0x0cda,
  CursorSaveArea: 0x0cfe,
  CursorCounter: 0x0d00,
  PanelRowTable: 0x0e50,
  SpriteShapeSegVar: 0x0efe,
  BOBListPtr: 0x0f00,
  BOBList: 0x0f02,
  CrtcPort: 0x2dcc,
  StatusPort: 0x2dce,
  MAP: 0x2dd0,
  SCREEN: 0x2dec,
  DirtyMapPtrs: 0x381a,
  DirtyMapA: 0x38ae,
  DirtyMapB: 0x3e1e,
})

/** L2.RKO code offsets */
export const L2_CODE = Object.freeze({
  StartNewGame: 0x244,
  AllocMemoryTable: 0x1168,
  SessionAllocTable: 0x11a2,
  LevelAllocTable: 0x11d2,
  FreeMemoryTable: 0x11f2,
  LevelInit: 0x1221,
  LoadLevel: 0x1341,
  MapSizeTable: 0x1637,
  SetUpMapTable: 0x1661,
  CreateObjectList: 0x16a7,
  LoadStyle: 0x19f1,
  StyleFileNames: 0x1a40,
  LoadGlobalSpriteFiles: 0x1b36,
  SpriteFileLoadList: 0x1be3,
  LoadLemmings: 0x1c58,
  SpriteSetDependencies: 0x1de2,
  ObjectTypeSpriteSet: 0x1ef0,
  LoadLemmingSection: 0x1f00,
  InitLevelObjects: 0x3c77,
})

/** PROCESS.RKO code tables read by ResetChains/ChainInit */
export const PROCESS_CODE_TABLES = Object.freeze({
  ChainTypeSpeedTable: 0x8cd8,
  ChainBaseOffsets: 0x90e2,
  ChainTypeLengthTable: 0x90ec,
})
