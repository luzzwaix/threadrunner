import * as THREE from 'three'
import type { ThreadCatBones } from './rig'
import type { ThreadCatPresentation, ThreadCatRuntime } from './types'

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

export type ThreadCatPoseMetrics = {
  phase: number
  bob: number
  grounded: boolean
  runWeight: number
}

export function applyThreadCatFoundationPose(
  bones: ThreadCatBones,
  model: ThreadCatRuntime,
  presentation: ThreadCatPresentation,
  elapsed: number,
  dt: number,
): ThreadCatPoseMetrics {
  const showcase = presentation !== 'run'
  const running = !showcase && model.mode === 'running'
  const grounded = model.jumpY <= 0.001
  const phase = model.distance * (1.56 + Math.min(0.36, model.speed * 0.012))
  const runWeight = running ? (grounded ? 1 : 0.32) : 0
  const stride = Math.sin(phase) * runWeight
  const doubleStep = Math.abs(Math.sin(phase * 2))
  const breath = Math.sin(elapsed * 1.65)
  const bob = running && grounded ? doubleStep * 0.04 : showcase ? breath * 0.018 : 0

  bones.pelvis.position.y = damp(bones.pelvis.position.y, 0.7 - doubleStep * runWeight * 0.025 + breath * (showcase ? 0.008 : 0), 14, dt)
  dampRotation(bones.pelvis, [0, -stride * 0.09, 0], 15, dt)
  dampRotation(bones.spine, [-0.035, stride * 0.065, -model.lean * 0.08], 14, dt)
  dampRotation(bones.chest, [-0.045, stride * 0.09, -model.lean * 0.12], 14, dt)
  dampRotation(bones.neck, [0.035, -stride * 0.04, 0], 12, dt)
  dampRotation(bones.head, [showcase ? breath * 0.012 : 0, -stride * 0.045, showcase ? breath * 0.008 : 0], 12, dt)

  const armSwing = stride * 0.78
  dampRotation(bones.upperArmL, [-armSwing, 0, 0.07], 16, dt)
  dampRotation(bones.upperArmR, [armSwing, 0, -0.07], 16, dt)
  dampRotation(bones.lowerArmL, [-0.28 - Math.max(0, stride) * 0.2, 0, 0.02], 16, dt)
  dampRotation(bones.lowerArmR, [-0.28 + Math.min(0, stride) * 0.2, 0, -0.02], 16, dt)
  dampRotation(bones.pawL, [0.08, 0, 0], 18, dt)
  dampRotation(bones.pawR, [0.08, 0, 0], 18, dt)

  const leftKnee = 0.08 + Math.max(0, -stride) * 0.72
  const rightKnee = 0.08 + Math.max(0, stride) * 0.72
  dampRotation(bones.thighL, [stride * 0.73, 0, 0.04], 18, dt)
  dampRotation(bones.thighR, [-stride * 0.73, 0, -0.04], 18, dt)
  dampRotation(bones.shinL, [leftKnee, 0, 0], 19, dt)
  dampRotation(bones.shinR, [rightKnee, 0, 0], 19, dt)
  dampRotation(bones.footL, [-leftKnee * 0.48 - Math.max(0, stride) * 0.18, 0, 0], 20, dt)
  dampRotation(bones.footR, [-rightKnee * 0.48 + Math.min(0, stride) * 0.18, 0, 0], 20, dt)

  const tailSway = Math.sin(elapsed * 2.2 + phase * 0.15)
  dampRotation(bones.tailBase, [-0.04 + doubleStep * runWeight * 0.04, 0.08, 0.1 + tailSway * 0.14 - model.lean * 0.34], 7, dt)
  dampRotation(bones.tailMid, [0.02, -0.06, 0.12 + tailSway * 0.2 - model.lean * 0.2], 6, dt)
  dampRotation(bones.tailTip, [0.04, -0.04, 0.14 + tailSway * 0.28], 5, dt)
  dampRotation(bones.ribbonBase, [-0.08 + doubleStep * runWeight * 0.035, 0.03, -0.08 - model.lean * 0.22], 7, dt)
  dampRotation(bones.ribbonMid, [0.08, -0.04, -0.12 + tailSway * 0.12], 6, dt)
  dampRotation(bones.ribbonTip, [0.12, -0.04, -0.14 + tailSway * 0.2], 5, dt)

  return { phase, bob, grounded, runWeight }
}

export type ThreadCatActionMetrics = ThreadCatPoseMetrics & {
  airborne: number
  anticipation: number
  landing: number
  deathProgress: number
  collisionSide: number
  switchIntent: number
}

export function applyThreadCatPose(
  bones: ThreadCatBones,
  model: ThreadCatRuntime,
  presentation: ThreadCatPresentation,
  elapsed: number,
  dt: number,
): ThreadCatActionMetrics {
  const metrics = applyThreadCatFoundationPose(bones, model, presentation, elapsed, dt)
  const showcase = presentation !== 'run'
  const stride = Math.sin(metrics.phase) * metrics.runWeight
  const airborne = !showcase && model.jumpY > 0.001 ? 1 : 0
  const flight = airborne * THREE.MathUtils.smoothstep(model.jumpY, 0.06, 0.42)
  const apex = airborne * (1 - THREE.MathUtils.clamp(Math.abs(model.jumpV) / 5.6, 0, 1))
  const anticipation = showcase ? 0 : THREE.MathUtils.clamp(model.takeoffPulse / 0.16, 0, 1) * (1 - flight * 0.82)
  const landing = showcase ? 0 : THREE.MathUtils.clamp(model.landingPulse / 0.18, 0, 1)
  const pickup = showcase ? 0 : THREE.MathUtils.clamp(model.pop / 0.4, 0, 1)
  const nearMiss = showcase ? 0 : THREE.MathUtils.clamp(model.nearMissPulse, 0, 1)
  const switchIntent = showcase ? 0 : model.switchPulse * model.switchDirection
  const lateralDrive = showcase ? 0 : THREE.MathUtils.clamp(model.laneV / 8, -1, 1)
  const deathProgress = !showcase && (model.mode === 'dying' || model.mode === 'dead')
    ? THREE.MathUtils.clamp(1 - model.deathTimer / 0.82, 0, 1)
    : 0
  const hitRecoil = Math.sin(Math.min(1, deathProgress * 2.7) * Math.PI) * (model.mode === 'dying' ? 1 : 0)
  const collisionSide = Math.sign(model.deathFocusX - model.playerX) || 1
  const breath = Math.sin(elapsed * 1.65)

  bones.pelvis.position.y = damp(
    bones.pelvis.position.y,
    0.7 - anticipation * 0.11 - landing * 0.14 - deathProgress * 0.12 + (showcase ? breath * 0.008 : 0),
    18,
    dt,
  )
  dampRotation(bones.pelvis, [
    anticipation * 0.12 - landing * 0.16 + deathProgress * 0.2,
    -stride * 0.1 + switchIntent * 0.12,
    -lateralDrive * 0.13 - hitRecoil * collisionSide * 0.26,
  ], 18, dt)
  dampRotation(bones.spine, [
    -0.04 - flight * 0.08 + landing * 0.12 + deathProgress * 0.32,
    stride * 0.07 + switchIntent * 0.08,
    -model.lean * 0.1 - hitRecoil * collisionSide * 0.16,
  ], 16, dt)
  dampRotation(bones.chest, [
    -0.05 - flight * 0.1 - pickup * 0.07 + landing * 0.1 + deathProgress * 0.55,
    stride * 0.1 + switchIntent * 0.13,
    -model.lean * 0.16 - hitRecoil * collisionSide * 0.28,
  ], 16, dt)
  dampRotation(bones.neck, [
    0.04 + flight * 0.08 - landing * 0.08 - deathProgress * 0.18,
    -stride * 0.045 - switchIntent * 0.08,
    nearMiss * collisionSide * 0.08,
  ], 14, dt)
  dampRotation(bones.head, [
    showcase ? breath * 0.012 : -flight * 0.1 + pickup * -0.08 + landing * 0.06 + deathProgress * 0.22,
    -stride * 0.045 - switchIntent * 0.1 - nearMiss * collisionSide * 0.12,
    nearMiss * collisionSide * 0.09 + hitRecoil * collisionSide * 0.22,
  ], 14, dt)

  const earIdle = showcase ? Math.sin(elapsed * 1.1) * 0.025 : Math.pow(Math.max(0, Math.sin(elapsed * 0.71 + 1.4)), 24) * 0.08
  dampRotation(bones.earL, [0.015 + hitRecoil * 0.08, 0, -0.025 + earIdle + nearMiss * 0.08], 11, dt)
  dampRotation(bones.earR, [0.015 + hitRecoil * 0.08, 0, 0.025 - earIdle - nearMiss * 0.04], 11, dt)

  const airborneArm = flight * (0.38 + apex * 0.14)
  dampRotation(bones.upperArmL, [
    -stride * 0.8 - airborneArm - hitRecoil * 0.4,
    0,
    0.07 + deathProgress * 0.58,
  ], 18, dt)
  dampRotation(bones.upperArmR, [
    stride * 0.8 - airborneArm + hitRecoil * 0.28,
    0,
    -0.07 - deathProgress * 0.58,
  ], 18, dt)
  dampRotation(bones.lowerArmL, [-0.3 - Math.max(0, stride) * 0.2 + flight * 0.38, 0, deathProgress * 0.18], 18, dt)
  dampRotation(bones.lowerArmR, [-0.3 + Math.min(0, stride) * 0.2 + flight * 0.38, 0, -deathProgress * 0.18], 18, dt)
  dampRotation(bones.pawL, [0.08 - flight * 0.22, 0, nearMiss * 0.08], 20, dt)
  dampRotation(bones.pawR, [0.08 - flight * 0.22, 0, -nearMiss * 0.08], 20, dt)

  const leftKnee = metrics.grounded
    ? 0.08 + Math.max(0, -stride) * 0.74 + landing * 0.68 + anticipation * 0.42
    : 0.64 + apex * 0.24 - model.jumpV * 0.016
  const rightKnee = metrics.grounded
    ? 0.08 + Math.max(0, stride) * 0.74 + landing * 0.68 + anticipation * 0.42
    : 0.64 + apex * 0.24 + model.jumpV * 0.016
  const outsidePushLeft = Math.max(0, switchIntent)
  const outsidePushRight = Math.max(0, -switchIntent)
  dampRotation(bones.thighL, [
    stride * 0.75 + flight * (0.28 + apex * 0.13) - landing * 0.12,
    0,
    0.04 - lateralDrive * 0.14 - outsidePushLeft * 0.16 + deathProgress * 0.24,
  ], 20, dt)
  dampRotation(bones.thighR, [
    -stride * 0.75 + flight * (0.28 + apex * 0.13) - landing * 0.12,
    0,
    -0.04 - lateralDrive * 0.14 + outsidePushRight * 0.16 - deathProgress * 0.24,
  ], 20, dt)
  dampRotation(bones.shinL, [leftKnee, 0, deathProgress * 0.12], 21, dt)
  dampRotation(bones.shinR, [rightKnee, 0, -deathProgress * 0.12], 21, dt)
  dampRotation(bones.footL, [
    metrics.grounded ? -leftKnee * 0.5 - Math.max(0, stride) * 0.2 + landing * 0.18 : -0.48 + apex * 0.12,
    0,
    -outsidePushLeft * 0.12,
  ], 22, dt)
  dampRotation(bones.footR, [
    metrics.grounded ? -rightKnee * 0.5 + Math.min(0, stride) * 0.2 + landing * 0.18 : -0.48 + apex * 0.12,
    0,
    outsidePushRight * 0.12,
  ], 22, dt)

  const tailLag = -model.lean * 0.64 - switchIntent * 0.2 - lateralDrive * 0.1
  const tailWave = Math.sin(elapsed * 2.15 + metrics.phase * 0.13)
  dampRotation(bones.tailBase, [
    -0.04 + flight * 0.28 - landing * 0.12 + deathProgress * 0.28,
    0.08,
    0.1 + tailWave * 0.12 + tailLag + hitRecoil * collisionSide * 0.24,
  ], 7, dt)
  dampRotation(bones.tailMid, [0.02 + flight * 0.14, -0.06, 0.12 + tailWave * 0.21 + tailLag * 0.62], 5.8, dt)
  dampRotation(bones.tailTip, [0.04 + flight * 0.08, -0.04, 0.14 + tailWave * 0.3 + tailLag * 0.42], 4.8, dt)
  dampRotation(bones.ribbonBase, [
    -0.08 + flight * 0.22 - landing * 0.14,
    0.03,
    -0.08 + tailLag * 0.54 + hitRecoil * collisionSide * 0.16,
  ], 6.8, dt)
  dampRotation(bones.ribbonMid, [0.08 + flight * 0.16, -0.04, -0.12 + tailWave * 0.14 + tailLag * 0.38], 5.6, dt)
  dampRotation(bones.ribbonTip, [0.12 + flight * 0.12, -0.04, -0.14 + tailWave * 0.22 + tailLag * 0.28], 4.6, dt)

  return {
    ...metrics,
    airborne,
    anticipation,
    landing,
    deathProgress,
    collisionSide,
    switchIntent,
  }
}
