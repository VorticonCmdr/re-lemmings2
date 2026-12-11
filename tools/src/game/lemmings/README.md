# Lemming logic (Phase D transcriptions of PROCESS.RKO)

One JS function per original routine, original name, PROCESS code offset range in its comment.
Faithful first: same 16-bit integer arithmetic and wraparound, same order of side effects,
quirks kept (and called out in the comments). Restructuring into idiomatic code comes later,
once a routine is covered by its differential test.

| File | Routines |
|---|---|
| `record.js` | `Lemming` field offsets (hand copy of `docs/asm/structs.json`, asserted equal by a test), ability bits |
| `world.js` | memory model, the port's own binder (`bindImage`: all 8 modules bound and relocated exactly as `tools/src/lib/x86/bind.js` does for the emulator), shared-segment layout (`computeLayout`: chunk bases, PROCESS_VARS, every module's shared exports, `fLeavingIce`, the bound PROCESS code segment and initial shared segment), PROCESS variable offsets |
| `registry.js` | the registry: dispatch table, activation table, named routines; built from `families.js` |
| `families.js` | the family files and their planned scope (states, activations, owned routines) - see "Families" |
| `primitives.js` | TestTerrainBit 0xD2B, ProbeTerrainHeight 0x4E7F, ScanColumnUpForTerrain 0x7401, LookupLemmingAnim 0x7E60, RemoveLemming 0x3775 |
| `transition.js` | TransitionLemmState 0x7BD8, MagnoBootTransitionVeto 0x7D2B, LoadLemmStateInit 0x7D52, InitWalkerSprite 0x7E06, OnLeaveLemmState 0x7E3B, thunks 0x3724/0x372A/0x3730, DivertIfRockClimber/Climber/Slider/Swimmer 0x3736/0x3745/0x37C7/0x37D6, activations for states 0, 2, 18, 22, 40, 41, 42, 64, 65, 66 (+ its aliases), 79, 94, 107; helpers `isTick`, `setCategory`, `activationRefused` (loc_7E84) |
| `imports.js` | L2.RKO GetCollision 0x3688, GetPureCollision 0x36B0 |
| `states/walk.js` | LemmStateWalk 0x4E0A (state 0) |
| `states/fall.js` | LemmState64Fall 0x7419, landing tails loc_3754 / loc_7572, TryAttachLemmingToChain 0x9473 |
| `states/landing.js` | LemmState66Stunned 0x7584, LemmStateDeathAnim 0x3BD7 (states 94, 95, 127, 138) |
| `states/core.js` | registers all of the above (family `core`) |
| `states/<family>.js` | one registration file per family, see "Families"; transcriptions in `states/<family>/` (`hubs/`, `misc/`, `projectile/` sit one level up - same rules) |
| `process.js` | ProcessLemmings 0x253, DispatchLemmState (passes the loop's CX/DX), LemmStateNoOp 0x3EE |
| `top/*.js` | family `top` (registered by `states/top.js`): the level-side code exports - see "Family top" |

## State model

The routines run on the original's memory layout, not on JS objects:

- `world.shared` - the 64 KB shared segment as L2.EXE builds it (module chunks from 1000h in
  bind order). Every global is a named offset in `world.at` (`at.TotalReleased`,
  `at.CurrentStyle`, `at.FXNumber`, `at.DRAW`, `at.MAP`, `at.ObjList`, `at.ObjSlots`, ...); a
  lemming is identified by its offset `si` in this segment (`at.Lemmings + i * 0x42`), exactly
  as the original's SI. Accessors `rd8/rd16/wr8/wr16` wrap at 64 KB.
- `world.pmask` - the PMASK collision bitmap's own 64 KB segment, indexed with the original's
  16-bit `stride * y + x / 8` (row stride = word at PMASK+0).
- `world.far[seg]` - other 64 KB segments by segment value: animation data (far pointers in
  LemmingLoadList / Lemming.anim), terrain map cells (MAP.mapSeg), the Blocker field map
  (SpareBlockSeg). `farRd8/farRd16/farWr8/farWr16(seg, off)`; a segment nobody supplied throws.
- `world.code` - PROCESS's code segment as the bound game has it: 64 KB from its segment base,
  all relocations applied, L2's and BOBS256's code following where the binder puts them
  (`computeLayout(readModule).processCode`; `world.test.js` asserts it equals the emulator's
  memory byte for byte - 1490 bytes differ from the raw blob). Constant tables
  (LemmStateInitTable 7726h, StyleState6FxTable 7DF0h, ...) are read with `cs8/cs16`, not copied,
  so an unchecked index past a table reads exactly what the original reads.
- `world.trace(kind, n, si)` (optional): called with `'state'` on every dispatch and
  `'activation'` on every activation entered (after the Magno veto) - coverage reports.
- `world.registry` - `states` (LemmStateDispatchTable 0x29A), `activations`
  (SkillActivationTable 0x7C15), `routines` (named routines), see "Registry".
- `world.call(name, regs)` - calls a routine by its original name: `world.ext[name]` (test
  stubs) first, then `registry.routines`; a missing one throws `NotTranscribed`. Untranscribed
  states and activations are called as `LemmState_<n>` / `Activate_<n>`.

Why: it marshals byte-for-byte to and from the emulator (`tools/src/lib/x86/bind.js` lays the
segment out identically), so a differential test is "copy 64 KB, run both, compare 64 KB" and
catches any stray write; pointers stored in records (chain segments, carried objects) stay
meaningful. The port uses `computeLayout` (no emulator needed) and the same accessors; moving
to structured objects later only touches the accessors.

### Calling conventions

- State handler: `fn(w, si, regs)`. `regs` = `{cx, dx}`, ProcessLemmings' loop registers at the
  `call bx` (CX = slots left including this one, DX = slot number + 1); only ARCHER's phase-0 aim
  (0x4D5A) reads them. Handlers that ignore them just take `(w, si)`.
- Activation: `fn(w, si, dx, regs) -> CF` (1 = refused; DX = old state). `regs` = the caller's
  other registers, which TransitionLemmState passes through untouched:
  `TransitionLemmState(w, si, bx, {di, cx, ...})`. Activations 92, 110, 129, 130, 137, 138 read
  DI (the object that triggered them), 138 also CL (animation id). This was established by a
  register-sensitivity probe (each activation run on the original twice with one of
  AX/CX/DI/BP/ES changed): no other activation reads any of them. Callers that reach those six
  (CheckLemmingTerrainTriggers) pass `{cx, di}`; everybody else may omit `regs`.
- `w.ext['LemmState_<n>']` / `w.ext['Activate_<n>']` win over the registry: a test can stub a
  registered state or activation by name (they get `{...regs, si}` / `{...regs, si, dx}`).
- Routine called inside the own family: plain import, positional arguments, register outputs
  returned as `{al, ah, cx, dx, cf, zf, ...}` (as `TestTerrainBit`, `ProbeTerrainHeight`).
- Routine of ANOTHER family, of another module, or a hub: only by name,
  `w.call('ApplyChainReleaseImpulse', { si, cx, dx })` - input registers as an object, output
  registers/flags returned as an object (or undefined). Never import across families: tests
  stub it by name. (Corollary: stubbing a routine that its own family calls by plain import -
  e.g. hubs' ObjSlots runtime calling TraceThickLineToPMaskHit - only stubs the by-name callers
  on the JS side but every caller on the emulator; don't stub registered hubs in multi-routine
  runs.)
- A routine that abandons its caller (`pop ax; jmp ...`, e.g. DivertIfClimber) returns a
  truthy value when it did; the caller then returns at once.
- Core routines (`primitives.js`, `transition.js`, `imports.js`) may be imported by everybody.

## Registry

`registry.js` builds the tables from the family files listed in `families.js`. A family file
exports `register(reg)`:

```js
// states/terrain.js
import { LemmState17Digger } from './terrain/digger.js'
import { ActivateDigger } from './terrain/activate.js'
import { CheckLevelCollisionAlongDeltaTable } from './terrain/collision.js'
export function register(reg) {
  reg.state(17, LemmState17Digger)           // LemmStateDispatchTable[17]
  reg.activation(17, ActivateDigger)          // SkillActivationTable[17]
  reg.ext('CheckLevelCollisionAlongDeltaTable', (w, regs) => CheckLevelCollisionAlongDeltaTable(w, regs))
}
```

Registration is checked against the plan in `families.js`: only the family's own states and
activations, no routine name planned for another family, nothing twice
(`registry.test.js` also checks that all entries sharing one original routine get one JS
function). Unregistered entries keep the `NotTranscribed` behaviour. `getRegistry()` builds
the full registry once; `buildRegistry(families)` builds a partial one.

## Families

Each family owns `states/<family>.js` and its transcription directory; the scopes are fixed in
`families.js`. **Status (Phase D integration): all 139 LemmStateDispatchTable entries, all 139
SkillActivationTable entries and every PROCESS routine the lemming tick reaches are registered** -
nothing of PROCESS is stubbed any more; only other modules' imports (AddBOB,
TakeBOBFromBack, PutPixelInBack, DrawPointList, DrawExpPoints, AnimateObject, PlayTune,
MakeCursorBox/Cross, CheckBackCollision) stay harness stubs. Family `top` adds every remaining
reachable PROCESS code export (InitProcess, InitALemming, chains, CheckCursor, DrawLemmSprites)
and its helpers: a level can be set up, released, clicked on and drawn without the emulator.

| Family | States (handler) | Activations | Registered | Notes |
|---|---|---|---|---|
| `core` | 0, 64, 66, 94/95/127/138, no-op states | 0, 2, 18, 22, 40, 41, 42, 64, 65, 66 + aliases, 79, 94, 107 | all | |
| `terrain` | 3/47/48 0x50F9, 7 0x52BF, 8 0x5305, 15 0x5992, 17 0x5B97, 19 0x5C15, 20 0x5CB1, 21 0x5DBC, 23 0x5EF6, 24 0x5FCC, 28 0x6496, 29 0x6579, 31 0x6B41, 34 0x6C06, 36 0x6DB8, 39 0x4C25 | same 18 indices | all | 3/47/48 write through the FillTable slot ActivateFiller claims; 21/34 index phase tables by an unchecked frame |
| `projectile` | 5 0x4D3A, 16 0x4297, 26 0x4250, 27 0x4093, 33 0x41FE, 37 0x43CE, 45 0x473E | 5, 16, 26, 27, 33, 37, 45 | all | 5/45 unchecked phase tables; 16/27/37 write through the claimed object slot |
| `flyers` | 4 0x51CA, 14 0x5913, 22 0x5E69, 38 0x6DF3, 40 0x6E59, 43 0x6EAF, 46 0x6F6F, 49 0x6FD3, 50 0x7016 | 4, 14, 38, 43, 46, 49, 50 | all | FanDrift* DIV overflow for FanPower's high word >= the distance term (#DE) |
| `slide` | 10 0x54C4, 13 0x5534, 30 0x65D7, 41 0x7167, 109 0x7629, 111 0x75AF, 135 0x678A, 136 0x56E2 | 10, 13, 30, 109, 111, 135, 136 | all | |
| `jump` | 1 0x4F11, 2 0x5059, 9 0x53DC, 32 0x488A, 35 0x6D2C, 44 0x71E3, 65 0x7488, 92 0x3D87, 110 0x3F11, 131 0x3C39, 132 0x3C7A, 133 0x3CDF, 134 0x5414 | 1, 9, 32, 35, 44, 92, 110, 131-134 | all | 92/110 take the launcher object in DI |
| `misc` | 6 0x3B0D, 11 0x4C58, 12 0x4B95, 18 0x403E, 25 0x6034, 42 0x7056, 51 0x381A, 53/67-77 0x3B33, 79 0x7676, 80-91 0x3AF2, 93 0x3B98, 107 0x3B67, 108 0x3B88, 123 0x3C1F, 124 0x3C05, 125 0x3BEB, 129 0x3D2E, 130 0x3D0A, 137 0x3722 | 6/96-106, 11, 12, 25, 51, 53/67-77, 54, 78, 80-91, 93, 95, 108, 123-125, 129, 130, 137, 138 | all (incl. the map/chain hubs MISC_HUBS) | 129/130/137/138 take the object in DI; RebuildBlockerMap's wrapped scan (below) |
| `hubs` | - | - | all, incl. CheckLemmingTerrainTriggers and ProcessObjSlots | unbounded collision-class tables (below) |
| `top` | - | - | all: InitProcess 0x0, InitALemming 0xED, DrawLemmSprites 0xA53, ResetChains 0x90F6, ChainInit 0x914D, ProcessChains 0x91F1, ChainRelease 0x948B, CheckCursor 0xB9F2 + helpers | the level-side exports, see "Family top" |

### Original paths that cannot be reproduced (or that the game cannot produce)

The integration run keeps its data inside what the game produces; these are the paths outside
it, each documented at its routine. A real game never takes them unless noted.

- **Unchecked jump tables** (index past the table: the original jumps into the middle of other
  code; the JS throws `OutOfTable`/an "is not a code target" error instead of guessing):
  CollisionClassJumpTable (CollIndex class > 12; 13 happens to land on an instruction and is
  transcribed), CollisionClass7SubJumpTable (trap phase +6 > 5), CollisionType10JumpTable
  (terrain sub-type > 3), LemmState21/34 phase tables (frame), LemmState05/45 phase tables (vy),
  LemmState22 step table, LemmState37 object-type table. Found by the integration run: one
  level object used under two roles (a switch's valve that is also a class-7 trap: the switch
  toggles the phase word to FFh, the trap then jumps into L2's code) - impossible in a real
  level, so the generator gives every object one role (`gen.js sanitizeObjectRoles`).
- **RebuildBlockerMap's wrapped scan reads the kernel stack** (Classic tribe, a blocker leaving
  while another one stands - a real game path): after a successful StampBlockerField the
  `loop` counter wraps and the scan walks 65535 records round the whole shared segment, incl.
  the stack below 1000h, stamping a field wherever a word 33h sits at +10h. The stack's stale
  contents exist only on the emulator. The JS keeps the bug (same scan over `w.shared`); it
  matches whenever the stack bytes do. The integration run avoids blockers on Classic (a 40-seed
  stress run with them allowed happened to agree, but nothing guarantees it).
- **StampAttractorZone for x in 8080h..FF70h** walks ~64K cells (correct, just slow): positions
  stay inside the level (`sanePos`, `terrain.pos`).
- **FanDrift* DIV overflow** (#DE, a crash in the original) when FanPower's high word is not
  below the squared distance term: the game keeps the high word 0.
- **Ropes with 0 points / line flights with huge steps or far tips** rasterize across the whole
  segment (the emulator's stack included): `hubs-gen.js fixRopes/sanitizeSlots`.
- **Teleporters must come in pairs** (partner = index ^ 1; an odd count gives partner 0 and the
  teleport writes shared [6], in the stack): `sanitizeObjectRoles`.
- **fLeavingIce** is imported by PROCESS but exported by nobody: the kernel binds it to
  UnresolvedExternalTrap's offset, so the game toggles shared byte 1158h inside VGA.RKO's chunk.
  Reproduced (`at.fLeavingIce`).
- **FanForceAtPoint's DIV** (#DE) when FanPower's low word is non-zero and its high word is not
  below the divisor, or when the low word is 0 and the high word is >= 8000h (the guard `cmp
  di,dx; jg` at 0x9BB5 is signed): thrown. The game keeps the high word 0; the divisor
  (|d|^2 + 1, low word) is never 0.
- **ObjSlotTypeCallTable_B31F** (DrawObjSlots) is unchecked: objType > 6 calls into the code after
  it (thrown, `OutOfTable`); the game makes types 1..6.
- **Chains**: a negative segCount makes ProcessChains' owner copy loop run 65535 times round the
  segment (the game's ChainInit clamps to 4..9). L2's ObjInitChain passes ChainInit its running
  record pointer and stores the returned DI back, while ChainInit adds ChainBaseOffsets[slot]:
  the k-th chain lands at the sum of the offsets (0, 146h, 3D2h, 7A4h, 0C3Ch), so a third chain
  sits in slot 3 (slot 2 stays empty, ProcessChains with ChainCount 3 never swings it) and a
  fourth lies past the 5 records, in L2's data - the level integration uses at most 3 chains.

### Owned routines per family

Owned helper routines and local tables (names as in `asm/PROCESS.asm`; `families.js` has the
exact routine lists):

- **terrain** (diggers, builders, bombers, fillers): BlastNearbyLemmings 0xC93,
  LemmState07BomberDetonateTail 0x52CC, LemmState23_ScanUp 0x5F76, TestLaserBox 0x5F9D,
  **hub CheckLevelCollisionAlongDeltaTable 0x3835** (also used by flyers/Twister). Tables
  LemmState15/20/21/28/31/34PhaseJumpTable, LemmState29DyTable. Imports AddBOB, GetCollision,
  PutBOBInBack, TakeBOBFromBack. Uses hubs ApplyChainReleaseImpulse.
- **projectile** (Archer, Thrower, Bazooka, Spearer, Mortar, Super Lemming, Roper - launch
  side): ArcherAimFrame, RoperAimFrame, IsSuperLemmingActive, ClaimObjSlot 0xA5F5,
  ClaimRopeSlot, Launch{Arrow,ThrownObject,Spear,Shell,Rope}, ExtendRopeTarget, InitRopeSlot,
  aim math (AimLineProjectile 0xA7AE, ISqrt32 0x9C36, WordVectorLength, AsinLookup,
  DirectionBetweenPoints, ShiftLeftDxAx, SplitSignAbs, SignQuadrant table), and **hubs
  TraceLineToPMaskHit 0x3A25** (flyers), **LineProjectileStep 0xAC2E, VectorToDirection32
  0xAE2B, DirectionOffset 0xAEB6, CheckWaterSplash 0xB419** (hubs' ObjSlots runtime). Tables
  AngleToDirTable, AsinTable (shared read-only with flyers), LemmState05/45AimPhaseTable,
  LemmState05/45PhaseJumpTable, LemmState37DeltaTable/RiseTable/ObjTypeJumpTable,
  ObjCarryOffsetTableA/B. Uses hubs InitBallistic, TraceThickLineToPMaskHit, SpawnSplash,
  ApplyChainReleaseImpulse.
- **flyers** (fan-driven flight): FanDrift{Ballooner,MagicCarpet,JetPack,IcarusWings,
  HangGlider,Twister,Parachuter,Surfer} 0x9FA1-0xA505, ScaleBySinCos, AsinOfByteRatio,
  ByteVectorLength, ScanPMaskOffsetList, MoveToPointStopAtPMask, BounceOffPMaskEdge,
  CountClearRowsDown, TwisterDigStep, **hub TraceToProbePoint 0x3A79** (jump, hubs). Tables
  SineTable256, SquareTable, LemmState22StepTable/StepJumpTable. Reads FanPower/FanVector.
  Uses projectile TraceLineToPMaskHit, terrain CheckLevelCollisionAlongDeltaTable.
- **slide** (Skater, Roller, Skier, Slider, ice): RollerInit/RollerAirborne/Roller* and
  SkierInit/SkierAirborne/Skier* helpers, Velocity{To,From}Fixed16, ClampVelocityTo50h/To5,
  GroundHeightAhead, AlignVxWithFacing, ScanCollisionAndTransition, CheckPureLevelCollision.
  Tables LemmState10FrameTable, LemmState41DyTable, SpeedPhaseStepTable, VelocityFrameGrid.
  Uses hubs BallisticStepTraceRaised, RefundFallDistance, CollisionType10Case0,
  ApplyChainReleaseImpulse.
- **jump** (Jumper, Runner, Hopper, Pole Vaulter, Diver, Shimmier, ballistic 65, launchers,
  hop/hang/ceiling): StartHopImpulse, SetHopVelocity. Tables LemmState32VaultTable,
  LemmState44PhaseJumpTable, LemmState92/110PathTable, LemmState131DyTable,
  LemmState134FrameSeq. Uses flyers TraceToProbePoint; hubs BallisticStepTrace(Raised),
  RefundFallDistance, CheckLemmingTerrainTriggers, ApplyChainReleaseImpulse.
- **misc** (Attractor, Kayak, Swimmer, Climber, Magno Booter, Rock Climber, Blocker, idle/exit/
  drown/rise/pause/teleport/switch/trap states): MagnoApplyDirDelta + PMaskStep*/PMaskPeek*
  (MagnoDir* tables), IsWaterAt, and the **hubs ClearAttractorFlags 0x97E,
  RestampAllAttractors 0x95C, StampAttractorZone 0x8BA, ClearBlockerMap 0xA36,
  RebuildBlockerMap 0xA0A, StampBlockerField 0x997, IsBlockerFieldCell, FindChainSegmentAtLemming
  0x93D5, PlaceLemmingOnChainSegment 0x767F** (core's OnLeaveLemmState and
  TryAttachLemmingToChain call them). Table ChainSegmentOffsets. Imports AnimateObject,
  GetCollision, GetPureCollision. Uses hubs ApplyChainReleaseImpulse.
- **hubs** (one agent): CheckLemmingTerrainTriggers 0x3EF with TestTriggerSubcell 0x823,
  NextRandom 0xA44, CollisionType10Case0 0x752 and the collision-class tables
  (CollisionClassJumpTable, CollisionClass7SubJumpTable, CollisionType10JumpTable,
  CollisionSubcellJumpTable, LemmDirJumpTable_69E); ballistic stepping RefundFallDistance
  0x3AD9, BallisticStepTrace 0x5042, BallisticStepTraceRaised 0x502A, LemmingBallisticStep
  0xB903; ApplyChainReleaseImpulse 0xB8B3; SpawnSplash 0xB433; the ObjSlots runtime
  ProcessObjSlots 0xA8DB (Update{Arrow,ThrownObject,Spear,Shell,RopeHead}, BallisticStep,
  BallisticStepAndAim, InitBallistic 0xACCD, TraceProjectileTip,
  CheckLineProjectileReachedTarget, TraceThickLineToPMaskHit 0xB08D, ProcessRopes/DrawRopes/
  RasterizeLine/BuildRopeChainCode/StepDirectionCode, ObjSlotTypeCallTable_A91A),
  CheckProjectilesVsBalloons 0xB69A (+ ObjSlotTypeCallTable_B6DE), NukeNextLemming 0x3B0.
  Suggested order: the small ballistic hubs and ApplyChainReleaseImpulse first (slide and jump
  wait for them), then CheckLemmingTerrainTriggers, then the ObjSlots runtime.

### Hub routines (used by several families) and their owner

| Hub | Owner | Used by |
|---|---|---|
| CheckLemmingTerrainTriggers 0x3EF (+ CollisionType10Case0, TestTriggerSubcell, NextRandom) | hubs | ProcessLemmings, jump (state 2), slide (CollisionType10Case0) |
| ApplyChainReleaseImpulse 0xB8B3 | hubs | terrain, projectile, slide, jump, misc, hubs |
| RefundFallDistance 0x3AD9, BallisticStepTrace 0x5042, BallisticStepTraceRaised 0x502A, LemmingBallisticStep 0xB903 | hubs | slide, jump |
| SpawnSplash 0xB433, InitBallistic 0xACCD, TraceThickLineToPMaskHit 0xB08D | hubs | projectile, hubs |
| ProcessObjSlots 0xA8DB, CheckProjectilesVsBalloons 0xB69A, NukeNextLemming 0x3B0 | hubs | ProcessLemmings |
| CheckLevelCollisionAlongDeltaTable 0x3835 | terrain | terrain, flyers |
| TraceLineToPMaskHit 0x3A25 | projectile | projectile, flyers |
| LineProjectileStep 0xAC2E, VectorToDirection32 0xAE2B, DirectionOffset 0xAEB6, CheckWaterSplash 0xB419 | projectile | projectile, hubs |
| TraceToProbePoint 0x3A79 | flyers | flyers, jump, hubs |
| Attractor/Blocker maps (ClearAttractorFlags, RestampAllAttractors, StampAttractorZone, ClearBlockerMap, RebuildBlockerMap, StampBlockerField) | misc | core (OnLeaveLemmState), misc |
| FindChainSegmentAtLemming 0x93D5, PlaceLemmingOnChainSegment 0x767F | misc | core (TryAttachLemmingToChain: states 64, 1, 44, 134) |
| DivertIfRockClimber/Climber/Slider/Swimmer, TransitionLemmState & thunks, TestTerrainBit, ProbeTerrainHeight, ScanColumnUpForTerrain, LookupLemmingAnim, RemoveLemming, GetCollision, GetPureCollision | core (done) | everybody |
| VGA/L2 imports AddBOB, DrawPointList, DrawExpPoints (logged without AX: it holds PROCESS's code segment), AnimateObject, PlayTune, MakeCursorBox/Cross, CheckBackCollision | not this wave | stubbed in all tests (`STD_STUBS`) |

### Family top

The level-side code exports (what L2.RKO calls besides ProcessLemmings) and their private
helpers, in `top/`:

- `level.js`: **InitProcess** 0x0 (hatch list from ObjList, counters, ClipBounds from MAP, Classic
  Blocker-map segment), **InitALemming** 0xED (hatch opening, release rate, spawn). Tables
  StyleHatchTuneTable 0x171, StyleSpawnOffsetTable 0x20B, StyleHatchOpenFrames 0x23B.
- `chains.js`: **ResetChains** 0x90F6, **ChainInit** 0x914D, **ProcessChains** 0x91F1 with
  ApplyFanToChains 0x9356, FanForceAtPoint 0x9B81, VectorLength32 0x9C12, AsinOfRatio16 0x9E6B,
  **ChainRelease** 0x948B. Tables ChainSineTable, ChainTypeSpeedTable, ChainAngleVectors,
  ChainBaseOffsets, ChainTypeLengthTable, AsinTable. Uses projectile ISqrt32, flyers
  ScaleBySinCos, hubs ApplyChainReleaseImpulse (by name).
- `cursor.js`: **CheckCursor** 0xB9F2, TryApplySkillAtCursor 0xBA2B, FindLemmingsUnderCursor
  0xBAA9 (StateCursorPriority, RuleTable). Imports MakeCursorBox/Cross (VGA), CheckBackCollision
  (L2), by name.
- `draw.js`: **DrawLemmSprites** 0xA53 (Bomber fuse included), DrawObjSlots 0xB2F4 with
  DrawArrow/DrawThrownObject/DrawSpear/DrawShell/ObjSlotDrawNone/DrawRopeHead, DrawSplashes
  0xB462. Imports AddBOB, DrawPointList, DrawExpPoints (VGA); uses terrain
  LemmState07BomberDetonateTail and hubs DrawRopes by name.

Signatures for port code: `InitProcess(w)`, `InitALemming(w)`, `ResetChains(w, ax)`,
`ChainInit(w, {ax, bx, cx, dx, si, di}) -> {cf, di, ...}`, `ProcessChains(w)`,
`ChainRelease(w, bx)`, `CheckCursor(w)`, `DrawLemmSprites(w)`; all are also registered by
name. Original bugs kept (documented at the routines): InitALemming's PlayTune branch stores the
hatch timer to shared [2*CurrentStyle+6] (BX reused at 0x159, store at 0x169); FindLemmingsUnderCursor
reuses BX (the cursor y) for the slot index (0xBB1F), so after the first hit later lemmings are
tested against y = 2*slot, and it does not skip free records; DrawLemmSprites still draws a
lemming's state extras after its fuse removed it.

Not transcribed (no caller, table entry or fall-through reaches them - dead or orphan code, see
their headers in asm/PROCESS.asm): StyleTimedExit_36E4, DeadTail_3763, ScanTerrainUp_37E5,
DeadTail_41D7 (+ 0x41F1), loc_4F83, loc_6276, loc_642A, loc_6A32, DeadActivationTail_83D7,
ActivateStyleState42h, ActivateStyleState6Fh, ChainSetAmplitude_91CB, ChainAttachLemmings_93A4,
DeadEpilogue_A46E, DeadZeroForceExit_A4A4, ShiftRightDxAx_AE09, ObjSlotDraw_B36A,
ChainImpulseHelper_B89F, ChainSegmentsToSprites_B973.

## Verification

`tools/test/game/lemmings/` runs each routine on the emulated original and on the JS with
identical memory and compares the shared segment from 1000h up, PMASK, the far segments,
register outputs, and the sequence of stubbed calls. The shared harness is
`tools/test/game/lemmings/harness/` (import from `./harness/index.js`):

- `setup()` - bound emulator + JS world (one per test file, cached), `h.sync()`,
  `h.callEmu(routine, regs, far)`, `h.diffs()` (first differing bytes with symbolic names:
  `Lemmings[3].y`, `ObjSlots[1].state`, `ChainBase[1].segs[1].lemming`,
  `ObjList#0(2cd1).objType`, PMASK row/x), `h.calls()`, `h.installStubs(specs)`,
  `h.stubSet({stubs, stubStates})`, `h.callEmuAbandoning`.
- Generators (`gen.js`, all write the EMULATOR's memory; `h.sync()` copies to JS):
  `makeRng(seed)`, `fillTerrain` (noise / height fields with ledges, walls, gaps),
  `pickPos`, `sanePos` (pickPos inside what a level allows), `randomLemming` (raw record),
  **`makeLemming(h, rng, slot, {state, x, y, frame, fields, regs, strict})`** (a lemming put
  into `state` by the ORIGINAL TransitionLemmState, so the activation and LoadLemmStateInit set
  the per-state fields; `regs` = DI/CX for the activations that take them; a refusal forces
  the state with random fields unless `strict` - fine for single-routine tests, wrong for
  multi-tick runs), **`spawnLemming(h, rng, slot, {x, y, state, regs, dual})`** (as the game
  makes one: released, falling, maybe walking, then a click or tick transition into `state`;
  nothing forced; `dual` runs every step on both sides), `randomGlobals`,
  `randomLevel` (MapSizeTable geometry, row tables by L2's own SetUpMapTable, map cells with
  object/terrain/exit/water/ice classes, attractor bits and trigger sub-cells, ObjList +
  CollIndex, valves, teleporters, ClipBounds, Blocker field map), `randomChains`,
  `randomObjSlots`, `randomRopes`, `randomSplashes`, `randomCursor`, and `randomScene` (all
  of them). Random data deliberately leaves the game's ranges (edge cases for single
  routines). **`realisticScene`** (+ `realisticTick` per tick) is the scene for multi-tick runs:
  PMASK stride = width/8, InitProcess's ClipBounds, a sparse map (`sanitizeCells`), level data
  inside the trigger tables (`hubs-gen.js sanitizeLevel`), one role per object
  (`sanitizeObjectRoles`: consistent CollIndex classes, valves, teleporter pairs), sane object
  slots/ropes (`sanitizeSlots`), chains (`sanitizeChains`: <= 9 segments, angle history
  0..3Fh), globals (`sanitizeGlobals`: <= 32 LemmingLoadList ids, FanPower high word 0, FillTable
  free); `terrain.pos(rng)` picks positions inside the level near the ground.
- `compareRoutine(h, {routine, js, setup, cases, outputs, preserve, stubs, realistic, ...})` -
  runs `cases` random cases (a new `randomScene`, or `realisticScene` with `realistic`, every
  `sceneEvery`), fails on the first
  difference with the case number, seed, registers and the call sequences; returns an
  outcome histogram and the executed instructions.
- `expectOutcomes(res, keys, min)` - each outcome (default: the lemming's state after the
  tick, hex, or `removed`) reached; `expectCoverage(res, {allowMissed, also})` - every
  instruction of the routine body executed by the original, i.e. every branch taken (counts
  code the generators ran too, so it is exact for state handlers, lenient for activations).

Stubs: on the emulator a trap replaces the routine, in the JS world `w.ext[name]` overrides the
registry; both log `[name, ...inputs]` and run the same oracle on their own memory. By default
(`stubSet`) these are stubbed while they are not registered: the `STD_STUBS` (see
`harness/machine.js`) and every unregistered activation (`Activate_<n>`: sets state n,
category 0, CF 0). Everything of PROCESS is registered now, so only the other modules' imports
(VGA/L2: AddBOB, AnimateObject, ...) are stubbed by default; PutBOBInBack, TakeBOBFromBack and PutPixelInBack run for real on both sides (`tools/src/game/vga/`, attached by `attachVga` in `harness/machine.js`); tests that want a
PROCESS hub stubbed (e.g. the core state tests keep the chain/trigger hubs stubbed so their
random scenes stay meaningful) say so with `stubs: { Name: true }`. A test adds stubs for other names (any PROCESS label or
code export) with `stubs: { Name: { in: ['si', 'cx'], fn(m, regs) { ...; return { cf: 1 } } } }`
or forces real code with `stubs: { Name: false }`.

Family top's tests live in `tools/test/game/lemmings/top/` (stub specs in
`harness/top-stubs.js`). `top/integration.test.js` plays levels from their start without ever
re-syncing the JS world: ResetChains(0), ResetChains(1), ChainInit per chain object (as L2's
ObjInitChain calls it), InitProcess, then per frame CheckCursor (cursor moves and clicks, mostly
onto lemmings), InitALemming/ProcessChains/ProcessLemmings (x3 in fast forward, none when
paused), occasional ChainRelease and a nuke, DrawLemmSprites - memory and stub calls compared
after every routine (6 seeds x 2 levels x 500 frames; `TOP_SEEDS=n` for stress runs, 60 seeds
clean). Its generator constraints are listed in its header.

`integration.test.js` is the end-to-end check: 10 seeds x 500 ticks of ProcessLemmings
(realistic scenes of 50 ticks, 10/40/100 lemmings made by `spawnLemming`, a random skill or
internal state each - the spawning transitions themselves compared on both sides), nothing of
PROCESS stubbed. Its last test is the coverage report (`world.trace`): every reachable state
handler dispatched and every one of the 139 activations entered (the 57 states no activation
produces are listed there with the reason: SkillActivationTable aliases). Last result: 82/82
reachable states, 139/139 activations, ~200K lemming-ticks, zero differences (and a
scratch stress run of 40 seeds x 500 ticks, scenes of 100 and of 500 ticks, also clean). The family
`*-integration.test.js` files run the same kind of loop narrowed to one family's states
(also on realistic scenes now).

### How to add a state

1. Transcribe the handler (and activation) in `states/<family>/<name>.js`; call other families'
   and hub routines by name (`w.call`).
2. Register them in `states/<family>.js`.
3. Add `tools/test/game/lemmings/<family>/<name>.test.js`:

```js
import { describe, it } from 'vitest'
import { setup, compareRoutine, expectOutcomes, expectCoverage, makeLemming, pickPos } from '../harness/index.js'
import { L } from '../../../../src/game/lemmings/record.js'
import { LemmState66Stunned } from '../../../../src/game/lemmings/states/landing.js'

describe('stunned', () => {
  const h = setup()
  it('LemmState66Stunned (0x7584)', () => {
    const res = compareRoutine(h, {
      routine: 'LemmState66Stunned',
      js: (w, { si }) => LemmState66Stunned(w, si),
      cases: 1500,
      setup: ({ rng, terrain }) => {
        const { x, y } = pickPos(rng, terrain)
        const si = makeLemming(h, rng, rng.int(100), { state: 0x42, x, y, frame: rng.pick([0x15, 0x22, 8]) })
        h.emuShared[si + L.vx] = rng.pick([0, 1, 2, rng.int(256)]) // loop count byte
        return { si }
      },
      // stubs: { ApplyChainReleaseImpulse: { in: ['si', 'cx', 'dx'], fn: (m, r) => { m.wr16(r.si + L.vx, r.cx) } } },
    })
    expectOutcomes(res, ['0', '40', '42'], 5)
    expectCoverage(res)
  })
})
```

`harness.test.js` has this and other worked examples (a custom setup, a routine that abandons
its caller, an L2.RKO routine with register outputs). Keep each family's tests under ~2 s
(1000-2000 cases per routine is plenty; the whole `test/game/lemmings` suite must stay under
~30 s; it runs in ~9 s wall on 8 cores, the integration file ~5 s).
