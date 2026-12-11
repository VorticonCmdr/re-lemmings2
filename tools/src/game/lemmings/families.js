/**
 * The family files that fill the registry (registry.js), with the planned scope of each.
 * Pre-populated for the parallel transcription waves: each family owns `states/<name>.js`
 * (its `register(reg)`) plus any files it adds under `states/<name>/` - nobody edits this file
 * or another family's files. See README.md "Families" for the plan and the hub owners.
 *
 * Plan fields (enforced by registry.js when registering):
 *  - states:      LemmStateDispatchTable entries (PROCESS 0x29A) this family registers - all
 *                 states that share one handler routine are listed together.
 *  - activations: SkillActivationTable entries (PROCESS 0x7C15) likewise.
 *  - routines:    named non-state routines (reg.ext) this family owns; registering a name
 *                 owned by another family throws. Names not listed anywhere are free.
 */
import * as core from './states/core.js'
import * as terrain from './states/terrain.js'
import * as projectile from './states/projectile.js'
import * as flyers from './states/flyers.js'
import * as slide from './states/slide.js'
import * as jump from './states/jump.js'
import * as misc from './states/misc.js'
import * as hubs from './states/hubs.js'
import * as top from './states/top.js'

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i)

export const FAMILIES = [
  {
    name: 'core',
    module: core,
    title: 'Phase D pilot: walk, fall, stunned, death animation, no-op states, TransitionLemmState and the activations it needed, DivertIf*, GetCollision/GetPureCollision',
    states: [0, 52, ...range(54, 64), 66, 78, 94, 95, ...range(96, 106), ...range(112, 122), 126, 127, 128, 138],
    activations: [0, 2, 18, 22, 40, 41, 42, 52, ...range(55, 66), 79, 94, 107, ...range(112, 122), 126, 127, 128],
    routines: ['GetCollision', 'GetPureCollision'],
  },
  {
    name: 'terrain',
    module: terrain,
    title: 'terrain removers/adders: Bomber, Scooper, Club Basher, Digger, Builder, Basher, Miner, Laser Blaster, Exploder, Fencer, Stomper, Stacker, Platformer, Flame Thrower, Planter, Filler/Sand/Glue Pourer',
    states: [3, 7, 8, 15, 17, ...range(19, 21), 23, 24, 28, 29, 31, 34, 36, 39, 47, 48],
    activations: [3, 7, 8, 15, 17, ...range(19, 21), 23, 24, 28, 29, 31, 34, 36, 39, 47, 48],
    routines: ['BlastNearbyLemmings', 'CheckLevelCollisionAlongDeltaTable', 'LemmState07BomberDetonateTail', 'LemmState23_ScanUp', 'TestLaserBox'],
  },
  {
    name: 'projectile',
    module: projectile,
    title: 'thrown and fired things: Archer, Thrower, Bazooka, Spearer, Mortar, Super Lemming, Roper (launch side + aim math)',
    states: [5, 16, 26, 27, 33, 37, 45],
    activations: [5, 16, 26, 27, 33, 37, 45],
    routines: ['TraceLineToPMaskHit', 'RoperAimFrame', 'ArcherAimFrame', 'ISqrt32', 'AsinLookup', 'WordVectorLength', 'IsSuperLemmingActive', 'ClaimObjSlot', 'ClaimRopeSlot', 'LaunchArrow', 'LaunchThrownObject', 'LaunchSpear', 'LaunchShell', 'LaunchRope', 'ExtendRopeTarget', 'DirectionBetweenPoints', 'AimLineProjectile', 'InitRopeSlot', 'LineProjectileStep', 'ShiftLeftDxAx', 'SplitSignAbs', 'VectorToDirection32', 'DirectionOffset', 'CheckWaterSplash'],
  },
  {
    name: 'flyers',
    module: flyers,
    title: 'fan-driven flight: Ballooner, Magic Carpet, Floater, Surfer, Parachuter, Jet Pack, Twister, Icarus Wings, Hang Glider',
    states: [4, 14, 22, 38, 40, 43, 46, 49, 50],
    activations: [4, 14, 38, 43, 46, 49, 50],
    routines: ['ScanPMaskOffsetList', 'MoveToPointStopAtPMask', 'BounceOffPMaskEdge', 'TraceToProbePoint', 'CountClearRowsDown', 'TwisterDigStep', 'ScaleBySinCos', 'AsinOfByteRatio', 'ByteVectorLength', 'FanDriftBallooner', 'FanDriftMagicCarpet', 'FanDriftJetPack', 'FanDriftIcarusWings', 'FanDriftHangGlider', 'FanDriftTwister', 'FanDriftParachuter', 'FanDriftSurfer'],
  },
  {
    name: 'slide',
    module: slide,
    title: 'momentum movers: Skater, Roller, Skier, Slider, ice turn/slide (109/111), skier/roller airborne (135/136)',
    states: [10, 13, 30, 41, 109, 111, 135, 136],
    activations: [10, 13, 30, 109, 111, 135, 136],
    routines: ['CheckPureLevelCollision', 'RollerInit', 'LemmState13TrajectoryMoveA', 'RollerAirborne', 'VelocityToFixed16', 'VelocityFromFixed16', 'RollerSlopeTest', 'RollerFrameFromFixedSpeed', 'RollerFrameFromSpeed', 'AdvanceRollFrame', 'SkierInit', 'LemmState30SkierTrajectoryMove', 'AlignVxWithFacing', 'SkierAirborne', 'ClampVelocityTo50h', 'ClampVelocityTo5', 'SkierVelocityToFixed16', 'SkierVelocityFromFixed16', 'GroundHeightAhead', 'SkierSlopeTest', 'SkierGroundFrame', 'SkierAirFrame', 'SkierTrailFromVelocity', 'SkierTrailNeutral', 'ScanCollisionAndTransition'],
  },
  {
    name: 'jump',
    module: jump,
    title: 'jumps and hops: Jumper, Runner, Hopper, Pole Vaulter, Diver, Shimmier, ballistic (65), launchers (92/110), hop/hang/ceiling (131-134)',
    states: [1, 2, 9, 32, 35, 44, 65, 92, 110, ...range(131, 134)],
    activations: [1, 9, 32, 35, 44, 92, 110, ...range(131, 134)],
    routines: ['StartHopImpulse', 'SetHopVelocity'],
  },
  {
    name: 'misc',
    module: misc,
    title: 'walkers and the rest: Attractor, Kayak, Swimmer, Climber, Magno Booter, Rock Climber, Blocker, idle/exit/drown/rise/pause/teleport/switch/trap states, chains',
    states: [6, 11, 12, 18, 25, 42, 51, 53, ...range(67, 77), ...range(79, 91), 93, 107, 108, ...range(123, 125), 129, 130, 137],
    activations: [6, 11, 12, 25, 51, 53, 54, ...range(67, 78), ...range(80, 91), 93, ...range(95, 106), 108, ...range(123, 125), 129, 130, 137, 138],
    routines: ['StampAttractorZone', 'RestampAllAttractors', 'ClearAttractorFlags', 'StampBlockerField', 'IsBlockerFieldCell', 'RebuildBlockerMap', 'ClearBlockerMap', 'IsWaterAt', 'MagnoApplyDirDelta', 'PMaskStepUpLeft', 'PMaskStepLeft', 'PMaskStepDownRight', 'PMaskStepRight', 'PMaskStepUpRight', 'PMaskStepUp', 'PMaskStepDownLeft', 'PMaskStepDown', 'PMaskPeekUp', 'PMaskPeekDown', 'PMaskPeekLeft', 'PMaskPeekRight', 'PMaskPeekDownLeft', 'PMaskPeekUpLeft', 'PMaskPeekUpRight', 'PMaskPeekDownRight', 'PlaceLemmingOnChainSegment', 'FindChainSegmentAtLemming'],
  },
  {
    name: 'hubs',
    module: hubs,
    title: 'cross-family routines: CheckLemmingTerrainTriggers (+ collision classes), ballistic stepping, ApplyChainReleaseImpulse, splashes, ObjSlots runtime (projectiles, ropes, balloons), NukeNextLemming',
    states: [],
    activations: [],
    routines: ['NukeNextLemming', 'CheckLemmingTerrainTriggers', 'CollisionType10Case0', 'TestTriggerSubcell', 'NextRandom', 'RefundFallDistance', 'BallisticStepTraceRaised', 'BallisticStepTrace', 'ProcessObjSlots', 'ObjSlotNoOp', 'UpdateSpear', 'UpdateShell', 'UpdateThrownObject', 'UpdateArrow', 'UpdateRopeHead', 'CheckLineProjectileReachedTarget', 'TraceProjectileTip', 'BallisticStepAndAim', 'InitBallistic', 'BallisticStep', 'TraceThickLineToPMaskHit', 'SpawnSplash', 'ProcessRopes', 'DrawRopes', 'RasterizeLine', 'BuildRopeChainCode', 'StepDirectionCode', 'CheckProjectilesVsBalloons', 'BalloonCheckNone', 'ProjectileHitsBalloon', 'ApplyChainReleaseImpulse', 'LemmingBallisticStep'],
  },
  {
    name: 'top',
    module: top,
    title: 'level-side code exports: InitProcess, InitALemming, chains (ResetChains, ChainInit, ProcessChains, ChainRelease + fan force), CheckCursor (+ hit test, skill click), DrawLemmSprites (+ object slots, splashes)',
    states: [],
    activations: [],
    routines: ['InitProcess', 'InitALemming', 'ResetChains', 'ChainInit', 'ProcessChains', 'ApplyFanToChains', 'ChainRelease', 'FanForceAtPoint', 'VectorLength32', 'AsinOfRatio16', 'CheckCursor', 'TryApplySkillAtCursor', 'FindLemmingsUnderCursor', 'DrawLemmSprites', 'DrawObjSlots', 'DrawSplashes', 'DrawArrow', 'DrawThrownObject', 'DrawSpear', 'DrawShell', 'DrawRopeHead', 'ObjSlotDrawNone'],
  },
]
