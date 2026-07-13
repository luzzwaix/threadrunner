import * as THREE from 'three'
import type { ThreadCatBones } from './rig'
import type { ThreadCatAwareness, ThreadCatPresentation, ThreadCatRuntime } from './types'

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

function pulse(value: number, start: number, end: number) {
  return THREE.MathUtils.smoothstep(value, start, end)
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
}

/**
 * Applies one authored target to every bone per frame. Keeping this as a single
 * pass prevents the earlier foundation/action double damping that produced
 * skating, crossed feet, and delayed settles during rapid lane changes.
 */
export function applyThreadCatPose(
  bones: ThreadCatBones,
  model: ThreadCatRuntime,
  presentation: ThreadCatPresentation,
  elapsed: number,
  dt: number,
  awareness?: ThreadCatAwareness | null,
): ThreadCatActionMetrics {
  const showcase = presentation !== 'run'
  const running = !showcase && model.mode === 'running'
  const grounded = model.jumpY <= 0.001
  const cadence = 1.38 + Math.min(0.48, model.speed * 0.017)
  const phase = model.distance * cadence
  const strideWave = Math.sin(phase)
  const runWeight = running ? (grounded ? 1 : 0.24) : 0
  const stride = strideWave * runWeight
  const contact = Math.abs(Math.cos(phase)) * runWeight
  const leftContact = Math.max(0, Math.cos(phase)) * runWeight
  const rightContact = Math.max(0, -Math.cos(phase)) * runWeight

  const airborne = !showcase && model.jumpY > 0.001 ? 1 : 0
  const flight = airborne * pulse(model.jumpY, 0.06, 0.44)
  const apex = airborne * (1 - THREE.MathUtils.clamp(Math.abs(model.jumpV) / 5.6, 0, 1))
  const secondaryLift = airborne * pulse(model.jumpY, 0.28, 0.82)
  const anticipation = showcase ? 0 : THREE.MathUtils.clamp(model.takeoffPulse / 0.16, 0, 1) * (1 - flight * 0.84)
  const landing = showcase ? 0 : THREE.MathUtils.clamp(model.landingPulse / 0.18, 0, 1)
  const pickup = showcase ? 0 : THREE.MathUtils.clamp(model.pop / 0.4, 0, 1)
  const nearMiss = showcase ? 0 : THREE.MathUtils.clamp(model.nearMissPulse, 0, 1)
  const switchIntent = showcase ? 0 : model.switchPulse * model.switchDirection
  const lateralDrive = showcase ? 0 : THREE.MathUtils.clamp(model.laneV / 9, -1, 1)
  const deathProgress = !showcase && (model.mode === 'dying' || model.mode === 'dead')
    ? THREE.MathUtils.clamp(1 - model.deathTimer / 0.82, 0, 1)
    : 0
  const collisionSide = Math.sign(model.deathFocusX - model.playerX) || 1
  const recoil = Math.sin(Math.min(1, deathProgress * 3.1) * Math.PI) * (model.mode === 'dying' ? 1 : 0)
  const balanceAttempt = Math.sin(Math.min(1, deathProgress * 1.65) * Math.PI) * (1 - pulse(deathProgress, 0.44, 0.78))
  const collapse = pulse(deathProgress, 0.38, 0.9)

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
  const runBob = running && grounded ? contact * 0.036 : 0
  const idleBob = showcase ? breath * 0.014 : 0
  const bob = runBob + idleBob
  const recoveryStep = landing * (strideWave >= 0 ? 1 : -1)

  bones.pelvis.position.y = damp(
    bones.pelvis.position.y,
    0.7 - contact * 0.02 - anticipation * 0.1 - landing * 0.13 - collapse * 0.12 + idleBob * 0.45,
    18,
    dt,
  )

  // Core body: restrained lean, opposing hips/shoulders, stable head.
  dampRotation(bones.pelvis, [
    anticipation * 0.12 - landing * 0.15 + collapse * 0.18,
    -stride * 0.085 + switchIntent * 0.075,
    -lateralDrive * 0.075 - recoil * collisionSide * 0.22 + balanceAttempt * collisionSide * 0.08,
  ], 18, dt)
  dampRotation(bones.spine, [
    -0.035 - flight * 0.075 + landing * 0.1 + collapse * 0.28 + (showcase ? breath * 0.012 : 0),
    stride * 0.06 + switchIntent * 0.045,
    -model.lean * 0.055 - recoil * collisionSide * 0.13,
  ], 16, dt)
  dampRotation(bones.chest, [
    -0.045 - flight * 0.09 - pickup * 0.06 + landing * 0.08 + collapse * 0.47 + (showcase ? breath * 0.018 : 0),
    -stride * 0.085 + switchIntent * 0.065 + search * 0.22,
    -model.lean * 0.075 - recoil * collisionSide * 0.22,
  ], 16, dt)
  dampRotation(bones.neck, [
    0.035 + flight * 0.075 - landing * 0.065 - collapse * 0.15,
    search * 0.42 + headAwareness * 0.44 - stride * 0.012,
    nearMiss * collisionSide * 0.055,
  ], 14, dt)
  dampRotation(bones.head, [
    showcase ? breath * 0.01 : -flight * 0.075 - pickup * 0.06 + landing * 0.045 + collapse * 0.19,
    search + headAwareness - stride * 0.016 - nearMiss * collisionSide * 0.095,
    nearMiss * collisionSide * 0.07 + recoil * collisionSide * 0.18,
  ], 15, dt)
  dampRotation(bones.earL, [
    0.012 + recoil * 0.06,
    0,
    -0.024 + earFlickLeft + warningReaction * (awarenessSide <= 0 ? 0.09 : 0.045) + nearMiss * 0.07,
  ], 12, dt)
  dampRotation(bones.earR, [
    0.012 + recoil * 0.06,
    0,
    0.024 - earFlickRight - warningReaction * (awarenessSide >= 0 ? 0.09 : 0.045) - nearMiss * 0.04,
  ], 12, dt)

  // Arms counter the legs and open only after the body has visibly lost balance.
  const airborneArm = flight * (0.34 + apex * 0.13)
  dampRotation(bones.upperArmL, [-stride * 0.72 - airborneArm - recoil * 0.34, 0, 0.065 + collapse * 0.48], 18, dt)
  dampRotation(bones.upperArmR, [stride * 0.72 - airborneArm + recoil * 0.24, 0, -0.065 - collapse * 0.48], 18, dt)
  dampRotation(bones.lowerArmL, [-0.28 - Math.max(0, stride) * 0.18 + flight * 0.34, 0, collapse * 0.14], 18, dt)
  dampRotation(bones.lowerArmR, [-0.28 + Math.min(0, stride) * 0.18 + flight * 0.34, 0, -collapse * 0.14], 18, dt)
  dampRotation(bones.pawL, [0.075 - flight * 0.2, 0, nearMiss * 0.06], 20, dt)
  dampRotation(bones.pawR, [0.075 - flight * 0.2, 0, -nearMiss * 0.06], 20, dt)

  // Contact windows keep the feet separated; lateral push is expressed by the
  // outside ankle/hip without moving either knee across the body center line.
  const leftKnee = grounded
    ? 0.09 + (1 - leftContact) * Math.max(0, -stride) * 0.64 + landing * 0.55 + anticipation * 0.38
    : 0.6 + apex * 0.22 - model.jumpV * 0.014
  const rightKnee = grounded
    ? 0.09 + (1 - rightContact) * Math.max(0, stride) * 0.64 + landing * 0.55 + anticipation * 0.38
    : 0.6 + apex * 0.22 + model.jumpV * 0.014
  const outsidePushLeft = Math.max(0, switchIntent)
  const outsidePushRight = Math.max(0, -switchIntent)
  const insideReceiveLeft = Math.max(0, -switchIntent) * (1 - Math.abs(lateralDrive))
  const insideReceiveRight = Math.max(0, switchIntent) * (1 - Math.abs(lateralDrive))
  dampRotation(bones.thighL, [
    stride * 0.67 + flight * (0.26 + apex * 0.11) - landing * 0.1 + recoveryStep * 0.07,
    0,
    0.035 - outsidePushLeft * 0.07 + insideReceiveLeft * 0.045 + collapse * 0.2,
  ], 21, dt)
  dampRotation(bones.thighR, [
    -stride * 0.67 + flight * (0.26 + apex * 0.11) - landing * 0.1 - recoveryStep * 0.07,
    0,
    -0.035 + outsidePushRight * 0.07 - insideReceiveRight * 0.045 - collapse * 0.2,
  ], 21, dt)
  dampRotation(bones.shinL, [leftKnee, 0, collapse * 0.09], 22, dt)
  dampRotation(bones.shinR, [rightKnee, 0, -collapse * 0.09], 22, dt)
  dampRotation(bones.footL, [
    grounded ? -leftKnee * 0.44 - leftContact * 0.12 + landing * 0.14 : -0.44 + apex * 0.1,
    0,
    -outsidePushLeft * 0.055 + insideReceiveLeft * 0.035,
  ], 23, dt)
  dampRotation(bones.footR, [
    grounded ? -rightKnee * 0.44 - rightContact * 0.12 + landing * 0.14 : -0.44 + apex * 0.1,
    0,
    outsidePushRight * 0.055 - insideReceiveRight * 0.035,
  ], 23, dt)

  // Tail anticipates lane changes. Ribbon and tip follow later than the torso,
  // producing authored overlap rather than identical procedural oscillation.
  const tailLag = -model.lean * 0.3 - switchIntent * 0.18 - lateralDrive * 0.07
  const tailWave = running ? Math.sin(elapsed * 2.02 + phase * 0.11) * 0.11 : idleTail
  const preSwitchTail = -model.switchDirection * model.switchPulse * 0.16
  dampRotation(bones.tailBase, [
    -0.035 + secondaryLift * 0.2 - landing * 0.09 + collapse * 0.24,
    0.075,
    0.1 + tailWave + tailLag + preSwitchTail + recoil * collisionSide * 0.2,
  ], 7.4, dt)
  dampRotation(bones.tailMid, [0.02 + secondaryLift * 0.13, -0.055, 0.12 + tailWave * 1.5 + tailLag * 0.58], 5.9, dt)
  dampRotation(bones.tailTip, [0.04 + secondaryLift * 0.08, -0.04, 0.14 + tailWave * 2.05 + tailLag * 0.36], 4.6, dt)
  dampRotation(bones.ribbonBase, [
    -0.075 + secondaryLift * 0.17 - landing * 0.1,
    0.025,
    -0.08 + tailLag * 0.46 + recoil * collisionSide * 0.13,
  ], 6.6, dt)
  dampRotation(bones.ribbonMid, [0.08 + secondaryLift * 0.14, -0.035, -0.12 + tailWave * 0.92 + tailLag * 0.32], 5.3, dt)
  dampRotation(bones.ribbonTip, [0.12 + secondaryLift * 0.1, -0.035, -0.14 + tailWave * 1.35 + tailLag * 0.23], 4.3, dt)

  return {
    phase,
    bob,
    grounded,
    runWeight,
    airborne,
    anticipation,
    landing,
    deathProgress,
    collisionSide,
    switchIntent,
  }
}
