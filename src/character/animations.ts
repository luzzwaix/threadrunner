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
  PoseMap,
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

function captureDisplayedPrimaryPose(bones: ThreadCatBones): PoseMap {
  const displayed: PoseMap = {}
  for (const name of PRIMARY_BONES) {
    const bone = bones[name]
    displayed[name] = {
      rotation: [bone.rotation.x, bone.rotation.y, bone.rotation.z],
      positionY: name === 'pelvis' ? bone.position.y : undefined,
    }
  }
  return displayed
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
  const activeDirection = playback.activeId === 'laneLeft'
    ? -1
    : playback.activeId === 'laneRight'
      ? 1
      : 0
  const reversingLane = activeDirection !== 0
    && model.switchDirection !== 0
    && model.switchDirection !== activeDirection
    && model.switchPulse > 0.2
  if (reversingLane) {
    // Rebase from what is actually displayed, not the ahead-of-damping target.
    // Authoritative playerX/laneV continue uninterrupted in the controller.
    playback.lastSampledPose = captureDisplayedPrimaryPose(bones)
  }

  const snapshot = advanceAnimationPlayback(model, presentation, playback, dt)
  const primaryPose = samplePrimaryPose(snapshot, playback)
  const showcase = presentation !== 'run'
  const safeDt = Number.isFinite(dt) ? Math.max(0, Math.min(dt, 0.05)) : 0.016
  const primarySmoothing = snapshot.id === 'jumpAnticipation'
    ? 46
    : snapshot.id === 'jumpLand'
      ? 42
      : snapshot.id === 'laneLeft' || snapshot.id === 'laneRight'
        ? 34
        : snapshot.id.startsWith('jump')
          ? 34
          : snapshot.id === 'run'
            ? 30
            : 28
  const pelvisSmoothing = snapshot.id === 'jumpAnticipation'
    ? 44
    : snapshot.id === 'jumpLand'
      ? 40
      : snapshot.id === 'laneLeft' || snapshot.id === 'laneRight'
        ? 32
        : 26

  // Primary authored body — one write per bone.
  for (const name of PRIMARY_BONES) {
    const bonePose = primaryPose[name as PrimaryBoneName]
    if (!bonePose) continue
    const bone = bones[name]
    dampRotation(bone, bonePose.rotation, primarySmoothing, safeDt)
    if (name === 'pelvis' && bonePose.positionY !== undefined) {
      bone.position.y = damp(bone.position.y, bonePose.positionY, pelvisSmoothing, safeDt)
    }
  }

  // ── Procedural secondary overlays (never write primary bones) ─────────────
  const breath = Math.sin(elapsed * 1.47) * 0.72 + Math.sin(elapsed * 0.83 + 0.9) * 0.28
  const presentationIdle = presentation === 'idle'
  const search = presentationIdle
    ? Math.sin(elapsed * 0.37 + Math.sin(elapsed * 0.13)) * 0.05 + Math.sin(elapsed * 0.19 + 1.8) * 0.02
    : 0
  const awarenessWeight = showcase ? 0 : THREE.MathUtils.clamp(awareness?.proximity ?? 0, 0, 1)
  const awarenessSide = THREE.MathUtils.clamp(awareness?.relativeX ?? 0, -1, 1)
  const warningReaction = awareness?.kind === 'cat' || awareness?.kind === 'laser' ? awarenessWeight : 0
  const headAwareness = awarenessSide * awarenessWeight * 0.11
  const earFlickLeft = presentationIdle ? Math.pow(Math.max(0, Math.sin(elapsed * 0.61 + 1.7)), 34) * 0.075 : 0
  const earFlickRight = presentationIdle ? Math.pow(Math.max(0, Math.sin(elapsed * 0.47 + 4.2)), 38) * 0.065 : 0
  const idleTail = Math.sin(elapsed * 1.13) * 0.06 + Math.sin(elapsed * 0.43 + 0.8) * 0.035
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
    ? Math.cos(snapshot.phase - 0.15) * 0.07
    : idleTail
  const preSwitchTail = -model.switchDirection * model.switchPulse * 0.16
  // Reconstruction settle order: torso is authored primary; head mid; ears/tail/ribbon last.
  const reconstruction = snapshot.id === 'reconstruction' ? snapshot.normalized : 0
  const headResolve = reconstruction > 0 ? THREE.MathUtils.smoothstep(reconstruction, 0.28, 0.78) : 1
  const extremitySettle = reconstruction > 0 ? THREE.MathUtils.smoothstep(reconstruction, 0.55, 1) : 1
  const collapseHold = reconstruction > 0 ? (1 - headResolve) : 1

  // Head / neck hazard awareness + near-miss glance (secondary only).
  // During reconstruction, head resolves after the upright torso primary pose.
  dampRotation(bones.neck, [
    (0.035 + flight * 0.075 - snapshot.landing * 0.065 - collapse * 0.15 * collapseHold
      + breath * (showcase ? 0.01 : 0.004)) * (0.35 + 0.65 * headResolve)
      + (1 - headResolve) * 0.22,
    (search * 0.42 + headAwareness * 0.44 - snapshot.runWeight * Math.sin(snapshot.phase) * 0.012) * headResolve,
    nearMiss * snapshot.collisionSide * 0.055 * headResolve,
  ], reconstruction > 0 ? 9 : 14, safeDt)
  dampRotation(bones.head, [
    showcase
      ? breath * 0.01
      : (-flight * 0.075 - pickup * 0.06 + snapshot.landing * 0.045 + collapse * 0.19 * collapseHold
        + mutationPulse * 0.03) * (0.3 + 0.7 * headResolve)
        + (1 - headResolve) * 0.28,
    (search + headAwareness - snapshot.runWeight * Math.sin(snapshot.phase) * 0.016
      - nearMiss * snapshot.collisionSide * 0.095) * headResolve,
    (nearMiss * snapshot.collisionSide * 0.07 + recoil * snapshot.collisionSide * 0.18 + mutationPulse * 0.02)
      * headResolve,
  ], reconstruction > 0 ? 8 : 15, safeDt)

  // Asymmetric ear flicks — settle last during reconstruction.
  dampRotation(bones.earL, [
    0.012 + recoil * 0.06 * collapseHold,
    0,
    (-0.024 + earFlickLeft + warningReaction * (awarenessSide <= 0 ? 0.09 : 0.045) + nearMiss * 0.07)
      * extremitySettle
      + (1 - extremitySettle) * 0.14,
  ], reconstruction > 0 ? 6 : 12, safeDt)
  dampRotation(bones.earR, [
    0.012 + recoil * 0.06 * collapseHold,
    0,
    (0.024 - earFlickRight - warningReaction * (awarenessSide >= 0 ? 0.09 : 0.045) - nearMiss * 0.04)
      * extremitySettle
      + (1 - extremitySettle) * -0.12,
  ], reconstruction > 0 ? 6 : 12, safeDt)

  // Tail follow-through — delayed settle after torso lock-in.
  dampRotation(bones.tailBase, [
    -0.035 + secondaryLift * 0.2 - snapshot.landing * 0.09 + collapse * 0.24 * collapseHold,
    0.075 * extremitySettle,
    (0.1 + tailWave + tailLag + preSwitchTail + recoil * snapshot.collisionSide * 0.2) * extremitySettle
      + (1 - extremitySettle) * 0.28,
  ], reconstruction > 0 ? 4.2 : 7.4, safeDt)
  dampRotation(bones.tailMid, [
    0.02 + secondaryLift * 0.13,
    -0.055 * extremitySettle,
    (0.12 + tailWave * 1.5 + tailLag * 0.58) * extremitySettle + (1 - extremitySettle) * 0.32,
  ], reconstruction > 0 ? 3.6 : 5.9, safeDt)
  dampRotation(bones.tailTip, [
    0.04 + secondaryLift * 0.08,
    -0.04 * extremitySettle,
    (0.14 + tailWave * 2.05 + tailLag * 0.36) * extremitySettle + (1 - extremitySettle) * 0.38,
  ], reconstruction > 0 ? 3.0 : 4.6, safeDt)

  // Ribbon follow-through — last extremity settle.
  dampRotation(bones.ribbonBase, [
    -0.075 + secondaryLift * 0.17 - snapshot.landing * 0.1,
    0.025 * extremitySettle,
    (-0.08 + tailLag * 0.46 + recoil * snapshot.collisionSide * 0.13) * extremitySettle
      + (1 - extremitySettle) * -0.22,
  ], reconstruction > 0 ? 3.8 : 6.6, safeDt)
  dampRotation(bones.ribbonMid, [
    0.08 + secondaryLift * 0.14,
    -0.035 * extremitySettle,
    (-0.12 + tailWave * 0.92 + tailLag * 0.32) * extremitySettle + (1 - extremitySettle) * -0.28,
  ], reconstruction > 0 ? 3.2 : 5.3, safeDt)
  dampRotation(bones.ribbonTip, [
    0.12 + secondaryLift * 0.1,
    -0.035 * extremitySettle,
    (-0.14 + tailWave * 1.35 + tailLag * 0.23) * extremitySettle + (1 - extremitySettle) * -0.34,
  ], reconstruction > 0 ? 2.7 : 4.3, safeDt)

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
