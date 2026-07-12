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
