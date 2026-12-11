/**
 * Family "flyers" - registration entry point. Scope (states, activations, owned routines):
 * families.js and README.md "Families". The transcriptions live in states/flyers/*.js:
 *  - states.js    handlers 4, 14, 22, 38, 40, 43, 46, 49, 50 + TwisterDigStep
 *  - activate.js  activations 4, 14, 38, 43, 46, 49, 50 (22 and 40 are core's)
 *  - fandrift.js  FanDrift{Ballooner,MagicCarpet,JetPack,IcarusWings,HangGlider,Twister,Parachuter,Surfer}
 *  - math.js      ScaleBySinCos, AsinOfByteRatio, ByteVectorLength
 *  - pmask.js     ScanPMaskOffsetList, MoveToPointStopAtPMask, BounceOffPMaskEdge,
 *                 TraceToProbePoint (hub), CountClearRowsDown, and unregistered stand-ins for
 *                 TraceLineToPMaskHit (projectile) / CheckLevelCollisionAlongDeltaTable (terrain)
 */
import {
  LemmState04EnterAngleMove, LemmState14AimAndLaunch, LemmState22CyclicPhaseDispatch, LemmState38HoldAndRetry,
  LemmState40TargetSeekOrRespawn, LemmState43JetPackGroundFollow, LemmState46ScanAheadShort, LemmState49ProbeMove,
  LemmState50ProbeMoveVariant, TwisterDigStep,
} from './flyers/states.js'
import {
  ActivateBallooner, ActivateMagicCarpet, ActivateSurfer, ActivateJetPack, ActivateTwister, ActivateIcarusWings, ActivateHangGlider,
} from './flyers/activate.js'
import * as fan from './flyers/fandrift.js'
import { ScaleBySinCos, AsinOfByteRatio, ByteVectorLength } from './flyers/math.js'
import { ScanPMaskOffsetList, MoveToPointStopAtPMask, BounceOffPMaskEdge, TraceToProbePoint, CountClearRowsDown } from './flyers/pmask.js'

/** @param {import('../registry.js').Registrar} reg */
export function register(reg) {
  reg.state(4, LemmState04EnterAngleMove)
  reg.state(14, LemmState14AimAndLaunch)
  reg.state(22, LemmState22CyclicPhaseDispatch)
  reg.state(38, LemmState38HoldAndRetry)
  reg.state(40, LemmState40TargetSeekOrRespawn)
  reg.state(43, LemmState43JetPackGroundFollow)
  reg.state(46, LemmState46ScanAheadShort)
  reg.state(49, LemmState49ProbeMove)
  reg.state(50, LemmState50ProbeMoveVariant)

  reg.activation(4, ActivateBallooner)
  reg.activation(14, ActivateMagicCarpet)
  reg.activation(38, ActivateSurfer)
  reg.activation(43, ActivateJetPack)
  reg.activation(46, ActivateTwister)
  reg.activation(49, ActivateIcarusWings)
  reg.activation(50, ActivateHangGlider)

  // named routines: register object in, output registers/flags out
  reg.ext('TraceToProbePoint', (w, r) => TraceToProbePoint(w, r.cx, r.dx, r.ax))
  reg.ext('ScanPMaskOffsetList', (w, r) => ScanPMaskOffsetList(w, r.bx, r.cx, r.dx))
  reg.ext('MoveToPointStopAtPMask', (w, r) => MoveToPointStopAtPMask(w, r.si, r.cx, r.dx, r.bx, r.bp))
  reg.ext('BounceOffPMaskEdge', (w, r) => BounceOffPMaskEdge(w, r.si, r.cx, r.dx))
  reg.ext('CountClearRowsDown', (w, r) => CountClearRowsDown(w, r.cx, r.dx, r.bx))
  reg.ext('TwisterDigStep', (w, r) => { TwisterDigStep(w, r.si, r.cx, r.dx); return { cx: r.cx, dx: r.dx } })
  reg.ext('ScaleBySinCos', (w, r) => ScaleBySinCos(w, r.ax, r.bp))
  reg.ext('AsinOfByteRatio', (w, r) => AsinOfByteRatio(w, r.al ?? r.ax & 0xff, r.cl ?? r.cx & 0xff))
  reg.ext('ByteVectorLength', (w, r) => ByteVectorLength(w, r.al ?? r.ax & 0xff, r.ah ?? r.ax >> 8))
  for (const name of ['FanDriftBallooner', 'FanDriftMagicCarpet', 'FanDriftJetPack', 'FanDriftIcarusWings', 'FanDriftHangGlider', 'FanDriftTwister', 'FanDriftParachuter', 'FanDriftSurfer']) {
    const fn = fan[name]
    reg.ext(name, (w, r) => fn(w, r.si, r.ax, r.bx))
  }
}
