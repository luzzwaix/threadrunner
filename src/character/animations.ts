import * as THREE from 'three'
import {
  advanceAnimationPlayback,
  createAnimationPlaybackState,
  PRIMARY_BONES,
  samplePrimaryPose,
  type PrimaryBoneName,
} from './animationState'
import type { ThreadCatBones } from './rig'
import type {
  AnimationPlaybackState,
  AnimationStateSnapshot,
  ThreadCatAwareness,
  ThreadCatPresentation,
  ThreadCatRuntime,
} from './types'

function damp(current: number, target: number, smoothing: number, dt: number) {
  return THREE.MathUtils.damp(current, target, smoothing, dt)
}

function dampRotation(
  bone: THREE.Bone,
  target: readonly [number, number, number],
  smoothing: number,
  dt: number,
) {
  bone.rotation.set(
    damp(bone.rotation.x, target[0], smoothing, dt),
    damp(bone.rotation.y, target[1], smoothing, dt),
    damp(bone.rotation.z, target[2], smoothing, dt),
  )
}

export type ThreadCatActionMetrics = {
  phase: number
  bob: number
  grounded: boolean
  runWeight: number
  airborne: number
  anticipation: number
  landing: number
  deathProgress: number
  collisionSide: number
  switchIntent: number
  stateId: AnimationStateSnapshot['id']
  normalized: number
}

export { createAnimationPlaybackState }
export type { AnimationPlaybackState }

/**
 * Applies one resolved pose per bone per frame.
 * Primary body uses authored curves; secondary chains stay procedural.
 * Gameplay transforms (playerX, jumpY, lane) are never written here.
 */
export function applyThreadCatPose(
  bones: ThreadCatBones,
  model: ThreadCatRuntime,
  presentation: ThreadCatPresentation,
  elapsed: number,
  dt: number,
  awareness?: ThreadCatAwareness | null,
  playback: AnimationPlaybackState = createAnimationPlaybackState(),
): ThreadCatActionMetrics {
  const snapshot = advanceAnimationPlayback(model, presentation, playback, dt)
  const primaryPose = samplePrimaryPose(snapshot, playback)
  const showcase = presentation !== 'run'
  const safeDt = Number.isFinite(dt) ? Math.max(0, Math.min(dt, 0.05)) : 0.016

  // Primary authored body — one write per bone.
  for (const name of PRIMARY_BONES) {
    const bonePose = primaryPose[name as PrimaryBoneName]
    if (!bonePose) continue
    const bone = bones[name]
    dampRotation(bone, bonePose.rotation, 28, safeDt)
    if (name === 'pelvis' && bonePose.positionY !== undefined) {
      bone.position.y = damp(bone.position.y, bonePose.positionY, 24, safeDt)
    }
  }

  // ── Procedural secondary overlays (never write primary bones) ─────────────
  const breath = Math.sin(elapsed * 1.47) * 0.72 + Math.sin(elapsed * 0.83 + 0.9) * 0.28
  const search = showcase
    ? Math.sin(elapsed * 0.37 + Math.sin(elapsed * 0.13)) * 0.075 + Math.sin(elapsed * 0.19 + 1.8) * 0.035
    : 0
  const awarenessWeight = showcase ? 0 : THREE.MathUtils.clamp(awareness?.proximity ?? 0, 0, 1)
  const awarenessSide = THREE.MathUtils.clamp(awareness?.relativeX ?? 0, -1, 1)
  const warningReaction = awareness?.kind === 'cat' || awareness?.kind === 'laser' ? awarenessWeight : 0
  const headAwareness = awarenessSide * awarenessWeight * 0.11
  const earFlickLeft = Math.pow(Math.max(0, Math.sin(elapsed * 0.61 + 1.7)), 34) * 0.11
  const earFlickRight = Math.pow(Math.max(0, Math.sin(elapsed * 0.47 + 4.2)), 38) * 0.09
  const idleTail = Math.sin(elapsed * 1.13) * 0.11 + Math.sin(elapsed * 0.43 + 0.8) * 0.07
  const nearMiss = showcase ? 0 : THREE.MathUtils.clamp(model.nearMissPulse, 0, 1)
  const pickup = showcase ? 0 : THREE.MathUtils.clamp(model.pop / 0.4, 0, 1)
  const mutationPulse = THREE.MathUtils.clamp(model.mutationPulse, 0, 1)
  const flight = snapshot.airborne * THREE.MathUtils.smoothstep(model.jumpY, 0.06, 0.44)
  const secondaryLift = snapshot.airborne * THREE.MathUtils.smoothstep(model.jumpY, 0.28, 0.82)
  const collapse = THREE.MathUtils.smoothstep(snapshot.deathProgress, 0.38, 0.9)
  const recoil = Math.sin(Math.min(1, snapshot.deathProgress * 3.1) * Math.PI) * (model.mode === 'dying' ? 1 : 0)
  const lateralDrive = showcase ? 0 : THREE.MathUtils.clamp(model.laneV / 9, -1, 1)
  const tailLag = -model.lean * 0.3 - snapshot.switchIntent * 0.18 - lateralDrive * 0.07
  const tailWave = snapshot.runWeight > 0
    ? Math.sin(elapsed * 2.02 + snapshot.phase * 0.11) * 0.11
    : idleTail
  const preSwitchTail = -model.switchDirection * model.switchPulse * 0.16
  const reconstruction = snapshot.id === 'reconstruction' ? snapshot.normalized : 0
  const settle = 1 - reconstruction * 0.85

  // Head / neck hazard awareness + near-miss glance (secondary only).
  dampRotation(bones.neck, [
    0.035 + flight * 0.075 - snapshot.landing * 0.065 - collapse * 0.15 + breath * (showcase ? 0.01 : 0.004),
    search * 0.42 + headAwareness * 0.44 - snapshot.runWeight * Math.sin(snapshot.phase) * 0.012,
    nearMiss * snapshot.collisionSide * 0.055,
  ], 14, safeDt)
  dampRotation(bones.head, [
    showcase ? breath * 0.01 : -flight * 0.075 - pickup * 0.06 + snapshot.landing * 0.045 + collapse * 0.19,
    search + headAwareness - snapshot.runWeight * Math.sin(snapshot.phase) * 0.016 - nearMiss * snapshot.collisionSide * 0.095,
    nearMiss * snapshot.collisionSide * 0.07 + recoil * snapshot.collisionSide * 0.18 + mutationPulse * 0.02,
  ], 15, safeDt)

  // Asymmetric ear flicks
  dampRotation(bones.earL, [
    0.012 + recoil * 0.06 - reconstruction * 0.02,
    0,
    (-0.024 + earFlickLeft + warningReaction * (awarenessSide <= 0 ? 0.09 : 0.045) + nearMiss * 0.07) * settle,
  ], 12, safeDt)
  dampRotation(bones.earR, [
    0.012 + recoil * 0.06 - reconstruction * 0.02,
    0,
    (0.024 - earFlickRight - warningReaction * (awarenessSide >= 0 ? 0.09 : 0.045) - nearMiss * 0.04) * settle,
  ], 12, safeDt)

  // Tail follow-through
  dampRotation(bones.tailBase, [
    -0.035 + secondaryLift * 0.2 - snapshot.landing * 0.09 + collapse * 0.24,
    0.075,
    (0.1 + tailWave + tailLag + preSwitchTail + recoil * snapshot.collisionSide * 0.2) * settle,
  ], 7.4, safeDt)
  dampRotation(bones.tailMid, [
    0.02 + secondaryLift * 0.13,
    -0.055,
    (0.12 + tailWave * 1.5 + tailLag * 0.58) * settle,
  ], 5.9, safeDt)
  dampRotation(bones.tailTip, [
    0.04 + secondaryLift * 0.08,
    -0.04,
    (0.14 + tailWave * 2.05 + tailLag * 0.36) * settle,
  ], 4.6, safeDt)

  // Ribbon follow-through
  dampRotation(bones.ribbonBase, [
    -0.075 + secondaryLift * 0.17 - snapshot.landing * 0.1,
    0.025,
    (-0.08 + tailLag * 0.46 + recoil * snapshot.collisionSide * 0.13) * settle,
  ], 6.6, safeDt)
  dampRotation(bones.ribbonMid, [
    0.08 + secondaryLift * 0.14,
    -0.035,
    (-0.12 + tailWave * 0.92 + tailLag * 0.32) * settle,
  ], 5.3, safeDt)
  dampRotation(bones.ribbonTip, [
    0.12 + secondaryLift * 0.1,
    -0.035,
    (-0.14 + tailWave * 1.35 + tailLag * 0.23) * settle,
  ], 4.3, safeDt)

  // Light breathing on chest is already authored for idle; secondary only nudges neck/head above.
  // Mutation pulse remains a material concern in ThreadCat; head gets a tiny secondary tilt.

  return {
    phase: snapshot.phase,
    bob: snapshot.bob,
    grounded: snapshot.grounded,
    runWeight: snapshot.runWeight,
    airborne: snapshot.airborne,
    anticipation: snapshot.anticipation,
    landing: snapshot.landing,
    deathProgress: snapshot.deathProgress,
    collisionSide: snapshot.collisionSide,
    switchIntent: snapshot.switchIntent,
    stateId: snapshot.id,
    normalized: snapshot.normalized,
  }
}
