import * as THREE from 'three'
import type { ThreadCatBoneName } from './rig'
import type {
  AnimationPlaybackState,
  AnimationStateId,
  AnimationStateSnapshot,
  BonePose,
  EulerPose,
  PoseMap,
  ThreadCatPresentation,
  ThreadCatRuntime,
} from './types'

/** Bones owned exclusively by authored primary motion. */
export const PRIMARY_BONES = [
  'pelvis',
  'spine',
  'chest',
  'upperArmL',
  'lowerArmL',
  'pawL',
  'upperArmR',
  'lowerArmR',
  'pawR',
  'thighL',
  'shinL',
  'footL',
  'thighR',
  'shinR',
  'footR',
] as const satisfies readonly ThreadCatBoneName[]

export type PrimaryBoneName = (typeof PRIMARY_BONES)[number]

/** Bones owned exclusively by procedural secondary overlays. */
export const SECONDARY_BONES = [
  'neck',
  'head',
  'earL',
  'earR',
  'tailBase',
  'tailMid',
  'tailTip',
  'ribbonBase',
  'ribbonMid',
  'ribbonTip',
] as const satisfies readonly ThreadCatBoneName[]

export const RUN_CYCLE_DURATION = 0.72
export const LANE_CHANGE_DURATION = 0.52
export const CROSSFADE_DURATION = 0.1

const DEATH_TIMER_MAX = 0.82

type Keyframe = {
  readonly t: number
  readonly pose: PoseMap
}

function r(x: number, y: number, z: number): BonePose {
  return { rotation: [x, y, z] }
}

function ry(x: number, y: number, z: number, positionY: number): BonePose {
  return { rotation: [x, y, z], positionY }
}

function pose(entries: Partial<Record<PrimaryBoneName, BonePose>>): PoseMap {
  return entries
}

function mirrorPose(source: PoseMap): PoseMap {
  const out: PoseMap = {}
  const swap: Record<string, string> = {
    upperArmL: 'upperArmR',
    upperArmR: 'upperArmL',
    lowerArmL: 'lowerArmR',
    lowerArmR: 'lowerArmL',
    pawL: 'pawR',
    pawR: 'pawL',
    thighL: 'thighR',
    thighR: 'thighL',
    shinL: 'shinR',
    shinR: 'shinL',
    footL: 'footR',
    footR: 'footL',
  }
  for (const [name, bonePose] of Object.entries(source) as [ThreadCatBoneName, BonePose][]) {
    const target = (swap[name] ?? name) as ThreadCatBoneName
    const [x, y, z] = bonePose.rotation
    out[target] = {
      rotation: [x, -y, -z],
      positionY: bonePose.positionY,
    }
  }
  return out
}

// ─── Idle ───────────────────────────────────────────────────────────────────

const IDLE_POSE = pose({
  pelvis: ry(0.02, 0, 0, 0.7),
  spine: r(-0.03, 0, 0),
  chest: r(-0.04, 0, 0),
  upperArmL: r(-0.08, 0, 0.08),
  lowerArmL: r(-0.22, 0, 0),
  pawL: r(0.06, 0, 0),
  upperArmR: r(-0.08, 0, -0.08),
  lowerArmR: r(-0.22, 0, 0),
  pawR: r(0.06, 0, 0),
  thighL: r(0.04, 0, 0.03),
  shinL: r(0.08, 0, 0),
  footL: r(-0.04, 0, 0),
  thighR: r(0.04, 0, -0.03),
  shinR: r(0.08, 0, 0),
  footR: r(-0.04, 0, 0),
})

// ─── Run cycle (0 left contact → 0.5 right contact → 1 left contact) ────────

/** Left plant: weight over left, right recovering forward from rear. */
const RUN_LEFT_CONTACT = pose({
  pelvis: ry(0.04, 0.06, -0.05, 0.675),
  spine: r(-0.045, -0.05, 0.02),
  chest: r(-0.055, 0.07, -0.02),
  upperArmL: r(0.42, 0.02, 0.07),
  lowerArmL: r(-0.38, 0, 0),
  pawL: r(0.1, 0, 0),
  upperArmR: r(-0.55, -0.02, -0.07),
  lowerArmR: r(-0.22, 0, 0),
  pawR: r(0.04, 0, 0),
  thighL: r(0.06, 0, 0.045),
  shinL: r(0.1, 0, 0),
  footL: r(-0.06, 0, 0.01),
  thighR: r(-0.48, 0, -0.04),
  shinR: r(0.82, 0, 0),
  footR: r(-0.32, 0, -0.02),
})

/** Passing: left swinging back, right swinging forward; pelvis rises slightly. */
const RUN_PASS_A = pose({
  pelvis: ry(0.01, 0.01, 0.02, 0.695),
  spine: r(-0.04, -0.02, 0),
  chest: r(-0.05, 0.03, 0),
  upperArmL: r(-0.18, 0, 0.06),
  lowerArmL: r(-0.3, 0, 0),
  pawL: r(0.08, 0, 0),
  upperArmR: r(0.22, 0, -0.06),
  lowerArmR: r(-0.34, 0, 0),
  pawR: r(0.08, 0, 0),
  thighL: r(-0.38, 0, 0.03),
  shinL: r(0.55, 0, 0),
  footL: r(-0.22, 0, 0),
  thighR: r(0.52, 0, -0.03),
  shinR: r(0.28, 0, 0),
  footR: r(-0.12, 0, 0),
})

const RUN_RIGHT_CONTACT = mirrorPose(RUN_LEFT_CONTACT)
const RUN_PASS_B = mirrorPose(RUN_PASS_A)

const RUN_KEYS: readonly Keyframe[] = [
  { t: 0, pose: RUN_LEFT_CONTACT },
  { t: 0.25, pose: RUN_PASS_A },
  { t: 0.5, pose: RUN_RIGHT_CONTACT },
  { t: 0.75, pose: RUN_PASS_B },
  { t: 1, pose: RUN_LEFT_CONTACT },
]

// ─── Lane change left (anticipation → push → travel → receive → settle) ─────

const LANE_LEFT_KEYS: readonly Keyframe[] = [
  {
    t: 0,
    pose: pose({
      pelvis: ry(0.02, 0.02, 0.02, 0.69),
      spine: r(-0.04, 0.02, 0.01),
      chest: r(-0.05, -0.02, -0.01),
      upperArmL: r(-0.12, 0, 0.08),
      lowerArmL: r(-0.26, 0, 0),
      pawL: r(0.07, 0, 0),
      upperArmR: r(-0.12, 0, -0.08),
      lowerArmR: r(-0.26, 0, 0),
      pawR: r(0.07, 0, 0),
      thighL: r(0.08, 0, 0.04),
      shinL: r(0.14, 0, 0),
      footL: r(-0.06, 0, 0),
      thighR: r(0.08, 0, -0.04),
      shinR: r(0.14, 0, 0),
      footR: r(-0.06, 0, 0),
    }),
  },
  {
    // anticipation: crouch, coil toward outside (right) push
    t: 0.14,
    pose: pose({
      pelvis: ry(0.1, 0.04, 0.08, 0.64),
      spine: r(-0.02, 0.05, 0.06),
      chest: r(-0.03, -0.04, 0.05),
      upperArmL: r(-0.28, 0.04, 0.12),
      lowerArmL: r(-0.34, 0, 0),
      pawL: r(0.1, 0, 0.04),
      upperArmR: r(0.18, -0.04, -0.1),
      lowerArmR: r(-0.3, 0, 0),
      pawR: r(0.08, 0, -0.03),
      thighL: r(0.22, 0, 0.05),
      shinL: r(0.42, 0, 0),
      footL: r(-0.14, 0, 0.02),
      thighR: r(-0.18, 0, -0.09),
      shinR: r(0.55, 0, 0),
      footR: r(-0.2, 0, -0.05),
    }),
  },
  {
    // outside-leg push (right plants and drives left)
    t: 0.32,
    pose: pose({
      pelvis: ry(0.06, 0.08, 0.14, 0.66),
      spine: r(-0.05, 0.08, 0.1),
      chest: r(-0.06, -0.08, 0.08),
      upperArmL: r(-0.42, 0.06, 0.14),
      lowerArmL: r(-0.28, 0, 0),
      pawL: r(0.06, 0, 0.05),
      upperArmR: r(0.35, -0.06, -0.12),
      lowerArmR: r(-0.36, 0, 0),
      pawR: r(0.1, 0, -0.04),
      thighL: r(0.45, 0, 0.07),
      shinL: r(0.32, 0, 0.02),
      footL: r(-0.12, 0, 0.04),
      thighR: r(-0.08, 0, -0.1),
      shinR: r(0.18, 0, -0.03),
      footR: r(-0.08, 0, -0.06),
    }),
  },
  {
    // travel pose: airborne lateral commitment
    t: 0.52,
    pose: pose({
      pelvis: ry(0.02, 0.1, 0.18, 0.7),
      spine: r(-0.06, 0.1, 0.12),
      chest: r(-0.07, -0.1, 0.1),
      upperArmL: r(-0.5, 0.05, 0.16),
      lowerArmL: r(-0.24, 0, 0),
      pawL: r(0.04, 0, 0.06),
      upperArmR: r(0.42, -0.05, -0.14),
      lowerArmR: r(-0.32, 0, 0),
      pawR: r(0.08, 0, -0.05),
      thighL: r(0.55, 0, 0.08),
      shinL: r(0.4, 0, 0.03),
      footL: r(-0.16, 0, 0.05),
      thighR: r(0.12, 0, -0.08),
      shinR: r(0.48, 0, -0.02),
      footR: r(-0.18, 0, -0.04),
    }),
  },
  {
    // inside-leg receive (left accepts weight)
    t: 0.74,
    pose: pose({
      pelvis: ry(0.08, 0.06, 0.1, 0.655),
      spine: r(-0.04, 0.05, 0.07),
      chest: r(-0.05, -0.05, 0.05),
      upperArmL: r(-0.2, 0.02, 0.1),
      lowerArmL: r(-0.32, 0, 0),
      pawL: r(0.08, 0, 0.03),
      upperArmR: r(0.12, -0.02, -0.1),
      lowerArmR: r(-0.28, 0, 0),
      pawR: r(0.07, 0, -0.03),
      thighL: r(0.1, 0, 0.06),
      shinL: r(0.22, 0, 0.02),
      footL: r(-0.08, 0, 0.03),
      thighR: r(0.28, 0, -0.05),
      shinR: r(0.45, 0, 0),
      footR: r(-0.16, 0, -0.02),
    }),
  },
  {
    // settle
    t: 1,
    pose: pose({
      pelvis: ry(0.03, 0.02, 0.03, 0.685),
      spine: r(-0.04, 0.02, 0.02),
      chest: r(-0.05, -0.02, 0.01),
      upperArmL: r(-0.1, 0, 0.08),
      lowerArmL: r(-0.24, 0, 0),
      pawL: r(0.07, 0, 0),
      upperArmR: r(-0.1, 0, -0.08),
      lowerArmR: r(-0.24, 0, 0),
      pawR: r(0.07, 0, 0),
      thighL: r(0.06, 0, 0.04),
      shinL: r(0.12, 0, 0),
      footL: r(-0.05, 0, 0.01),
      thighR: r(0.06, 0, -0.03),
      shinR: r(0.12, 0, 0),
      footR: r(-0.05, 0, 0),
    }),
  },
]

const LANE_RIGHT_KEYS: readonly Keyframe[] = LANE_LEFT_KEYS.map((key) => ({
  t: key.t,
  pose: mirrorPose(key.pose),
}))

// ─── Jump phases (refined in checkpoint 2; finite placeholders here) ────────

const JUMP_ANTICIPATION = pose({
  pelvis: ry(0.16, 0, 0, 0.6),
  spine: r(0.08, 0, 0),
  chest: r(0.06, 0, 0),
  upperArmL: r(0.2, 0, 0.1),
  lowerArmL: r(-0.4, 0, 0),
  pawL: r(0.12, 0, 0),
  upperArmR: r(0.2, 0, -0.1),
  lowerArmR: r(-0.4, 0, 0),
  pawR: r(0.12, 0, 0),
  thighL: r(0.35, 0, 0.04),
  shinL: r(0.72, 0, 0),
  footL: r(-0.2, 0, 0),
  thighR: r(0.35, 0, -0.04),
  shinR: r(0.72, 0, 0),
  footR: r(-0.2, 0, 0),
})

const JUMP_RISE = pose({
  pelvis: ry(-0.06, 0, 0, 0.72),
  spine: r(-0.08, 0, 0),
  chest: r(-0.1, 0, 0),
  upperArmL: r(-0.55, 0, 0.08),
  lowerArmL: r(-0.18, 0, 0),
  pawL: r(-0.05, 0, 0),
  upperArmR: r(-0.55, 0, -0.08),
  lowerArmR: r(-0.18, 0, 0),
  pawR: r(-0.05, 0, 0),
  thighL: r(0.28, 0, 0.04),
  shinL: r(0.45, 0, 0),
  footL: r(-0.28, 0, 0),
  thighR: r(0.22, 0, -0.04),
  shinR: r(0.5, 0, 0),
  footR: r(-0.28, 0, 0),
})

const JUMP_APEX = pose({
  pelvis: ry(0.04, 0, 0, 0.7),
  spine: r(-0.05, 0, 0),
  chest: r(-0.06, 0, 0),
  upperArmL: r(-0.42, 0, 0.1),
  lowerArmL: r(-0.12, 0, 0),
  pawL: r(-0.08, 0, 0),
  upperArmR: r(-0.42, 0, -0.1),
  lowerArmR: r(-0.12, 0, 0),
  pawR: r(-0.08, 0, 0),
  thighL: r(0.48, 0, 0.05),
  shinL: r(0.7, 0, 0),
  footL: r(-0.35, 0, 0),
  thighR: r(0.48, 0, -0.05),
  shinR: r(0.7, 0, 0),
  footR: r(-0.35, 0, 0),
})

const JUMP_FALL = pose({
  pelvis: ry(-0.02, 0, 0, 0.71),
  spine: r(-0.04, 0, 0),
  chest: r(-0.05, 0, 0),
  upperArmL: r(-0.3, 0, 0.08),
  lowerArmL: r(-0.22, 0, 0),
  pawL: r(0.02, 0, 0),
  upperArmR: r(-0.3, 0, -0.08),
  lowerArmR: r(-0.22, 0, 0),
  pawR: r(0.02, 0, 0),
  thighL: r(0.12, 0, 0.04),
  shinL: r(0.35, 0, 0),
  footL: r(-0.4, 0, 0),
  thighR: r(0.12, 0, -0.04),
  shinR: r(0.35, 0, 0),
  footR: r(-0.4, 0, 0),
})

const JUMP_LAND = pose({
  pelvis: ry(0.18, 0, 0, 0.58),
  spine: r(0.1, 0, 0),
  chest: r(0.08, 0, 0),
  upperArmL: r(0.15, 0, 0.12),
  lowerArmL: r(-0.45, 0, 0),
  pawL: r(0.14, 0, 0),
  upperArmR: r(0.15, 0, -0.12),
  lowerArmR: r(-0.45, 0, 0),
  pawR: r(0.14, 0, 0),
  thighL: r(0.4, 0, 0.04),
  shinL: r(0.85, 0, 0),
  footL: r(-0.15, 0, 0),
  thighR: r(0.4, 0, -0.04),
  shinR: r(0.85, 0, 0),
  footR: r(-0.15, 0, 0),
})

// ─── Hit / balance / death / reconstruction ─────────────────────────────────

function hitPose(side: 1 | -1): PoseMap {
  const s = side
  return pose({
    pelvis: ry(0.08, -0.06 * s, -0.22 * s, 0.66),
    spine: r(0.05, -0.04 * s, -0.14 * s),
    chest: r(0.1, -0.08 * s, -0.2 * s),
    upperArmL: r(-0.2 - 0.25 * s, 0, 0.15 + 0.2 * Math.max(0, -s)),
    lowerArmL: r(-0.3, 0, 0.08),
    pawL: r(0.1, 0, 0),
    upperArmR: r(-0.2 + 0.25 * s, 0, -0.15 - 0.2 * Math.max(0, s)),
    lowerArmR: r(-0.3, 0, -0.08),
    pawR: r(0.1, 0, 0),
    thighL: r(0.2, 0, 0.06 + 0.08 * s),
    shinL: r(0.35, 0, 0.04 * s),
    footL: r(-0.1, 0, 0.03 * s),
    thighR: r(0.2, 0, -0.06 + 0.08 * s),
    shinR: r(0.35, 0, -0.04 * s),
    footR: r(-0.1, 0, -0.03 * s),
  })
}

const BALANCE_LOSS = pose({
  pelvis: ry(0.14, 0.04, 0.06, 0.62),
  spine: r(0.12, 0.03, 0.04),
  chest: r(0.22, 0.05, 0.05),
  upperArmL: r(-0.55, 0.1, 0.35),
  lowerArmL: r(-0.2, 0, 0.1),
  pawL: r(0.05, 0, 0.05),
  upperArmR: r(-0.5, -0.1, -0.35),
  lowerArmR: r(-0.2, 0, -0.1),
  pawR: r(0.05, 0, -0.05),
  thighL: r(0.45, 0, 0.12),
  shinL: r(0.7, 0, 0.06),
  footL: r(-0.12, 0, 0.04),
  thighR: r(0.35, 0, -0.14),
  shinR: r(0.65, 0, -0.05),
  footR: r(-0.12, 0, -0.04),
})

const DEATH_COLLAPSE = pose({
  pelvis: ry(0.32, 0.08, 0.12, 0.52),
  spine: r(0.35, 0.06, 0.08),
  chest: r(0.55, 0.1, 0.12),
  upperArmL: r(-0.7, 0.15, 0.55),
  lowerArmL: r(-0.15, 0, 0.12),
  pawL: r(0.08, 0, 0.06),
  upperArmR: r(-0.65, -0.12, -0.55),
  lowerArmR: r(-0.15, 0, -0.12),
  pawR: r(0.08, 0, -0.06),
  thighL: r(0.55, 0, 0.18),
  shinL: r(0.95, 0, 0.08),
  footL: r(-0.08, 0, 0.05),
  thighR: r(0.5, 0, -0.2),
  shinR: r(0.9, 0, -0.08),
  footR: r(-0.08, 0, -0.05),
})

const RECONSTRUCTION_POSE = pose({
  pelvis: ry(0.04, 0, 0, 0.7),
  spine: r(-0.02, 0, 0),
  chest: r(-0.03, 0, 0),
  upperArmL: r(-0.1, 0, 0.09),
  lowerArmL: r(-0.24, 0, 0),
  pawL: r(0.06, 0, 0),
  upperArmR: r(-0.1, 0, -0.09),
  lowerArmR: r(-0.24, 0, 0),
  pawR: r(0.06, 0, 0),
  thighL: r(0.05, 0, 0.03),
  shinL: r(0.1, 0, 0),
  footL: r(-0.05, 0, 0),
  thighR: r(0.05, 0, -0.03),
  shinR: r(0.1, 0, 0),
  footR: r(-0.05, 0, 0),
})

// ─── Sampling utilities ─────────────────────────────────────────────────────

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t
}

function lerpEuler(a: EulerPose, b: EulerPose, t: number): EulerPose {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
}

function lerpBonePose(a: BonePose | undefined, b: BonePose | undefined, t: number): BonePose {
  const ar = a?.rotation ?? [0, 0, 0]
  const br = b?.rotation ?? [0, 0, 0]
  const ay = a?.positionY
  const by = b?.positionY
  const positionY = ay !== undefined || by !== undefined
    ? lerp(ay ?? by ?? 0.7, by ?? ay ?? 0.7, t)
    : undefined
  return { rotation: lerpEuler(ar, br, t), positionY }
}

/** Blend two pose maps. Missing bones treat as identity rotation. */
export function blendPoses(a: PoseMap, b: PoseMap, t: number): PoseMap {
  const amount = THREE.MathUtils.clamp(t, 0, 1)
  const out: PoseMap = {}
  const names = new Set<ThreadCatBoneName>([
    ...Object.keys(a) as ThreadCatBoneName[],
    ...Object.keys(b) as ThreadCatBoneName[],
  ])
  for (const name of names) {
    out[name] = lerpBonePose(a[name], b[name], amount)
  }
  return out
}

function sampleKeyframes(keys: readonly Keyframe[], normalized: number): PoseMap {
  const u = THREE.MathUtils.clamp(normalized, 0, 1)
  if (keys.length === 0) return {}
  if (u <= keys[0].t) return keys[0].pose
  if (u >= keys[keys.length - 1].t) return keys[keys.length - 1].pose
  for (let i = 0; i < keys.length - 1; i += 1) {
    const a = keys[i]
    const b = keys[i + 1]
    if (u >= a.t && u <= b.t) {
      const span = Math.max(1e-6, b.t - a.t)
      const local = (u - a.t) / span
      // smoothstep for less mechanical linear blends between authored keys
      const eased = local * local * (3 - 2 * local)
      return blendPoses(a.pose, b.pose, eased)
    }
  }
  return keys[keys.length - 1].pose
}

export function sampleAnimationPose(id: AnimationStateId, normalized: number, collisionSide = 1): PoseMap {
  const u = THREE.MathUtils.clamp(normalized, 0, 1)
  switch (id) {
    case 'idle':
      return IDLE_POSE
    case 'run':
      return sampleKeyframes(RUN_KEYS, u)
    case 'laneLeft':
      return sampleKeyframes(LANE_LEFT_KEYS, u)
    case 'laneRight':
      return sampleKeyframes(LANE_RIGHT_KEYS, u)
    case 'jumpAnticipation':
      return JUMP_ANTICIPATION
    case 'jumpRise':
      return blendPoses(JUMP_ANTICIPATION, JUMP_RISE, Math.min(1, u * 1.4))
    case 'jumpApex':
      return JUMP_APEX
    case 'jumpFall':
      return blendPoses(JUMP_APEX, JUMP_FALL, u)
    case 'jumpLand':
      return blendPoses(JUMP_LAND, RUN_LEFT_CONTACT, u * 0.35)
    case 'hitLeft':
      return hitPose(-1)
    case 'hitRight':
      return hitPose(1)
    case 'balanceLoss':
      return blendPoses(hitPose(collisionSide >= 0 ? 1 : -1), BALANCE_LOSS, Math.min(1, u * 1.2))
    case 'death':
      return blendPoses(BALANCE_LOSS, DEATH_COLLAPSE, u)
    case 'reconstruction':
      return blendPoses(DEATH_COLLAPSE, RECONSTRUCTION_POSE, Math.min(1, 0.35 + u * 0.65))
    default:
      return IDLE_POSE
  }
}

export function createAnimationPlaybackState(): AnimationPlaybackState {
  return {
    activeId: 'idle',
    activeTime: 0,
    runPhase: 0,
    laneDirection: 0,
    prevSwitchPulse: 0,
    prevSwitchDirection: 0,
    blendFrom: null,
    blend: 1,
    blendDuration: CROSSFADE_DURATION,
    lastSampledPose: { ...IDLE_POSE },
    lockedDeath: false,
  }
}

function runCycleDuration(speed: number) {
  // Base 0.72s, speed-scaled within safe bounds (~0.52–0.82s).
  const ref = 16
  const scale = THREE.MathUtils.clamp(ref / Math.max(speed, 6), 0.72, 1.14)
  return THREE.MathUtils.clamp(RUN_CYCLE_DURATION * scale, 0.52, 0.82)
}

function deathProgressOf(model: ThreadCatRuntime) {
  return THREE.MathUtils.clamp(1 - model.deathTimer / DEATH_TIMER_MAX, 0, 1)
}

/**
 * Pure state resolution from gameplay model + playback clocks.
 * Never mutates playerX / jumpY / lane / collision timing.
 */
export function resolveAnimationState(
  model: ThreadCatRuntime,
  presentation: ThreadCatPresentation,
  playback: AnimationPlaybackState,
): AnimationStateSnapshot {
  const showcase = presentation !== 'run'
  const grounded = model.jumpY <= 0.001
  const airborne = !showcase && model.jumpY > 0.001 ? 1 : 0
  const anticipation = showcase ? 0 : THREE.MathUtils.clamp(model.takeoffPulse / 0.16, 0, 1)
  const landing = showcase ? 0 : THREE.MathUtils.clamp(model.landingPulse / 0.18, 0, 1)
  const deathProgress = !showcase && (model.mode === 'dying' || model.mode === 'dead' || playback.lockedDeath)
    ? (model.mode === 'dead' ? 1 : deathProgressOf(model))
    : 0
  const collisionSide = Math.sign(model.deathFocusX - model.playerX) || 1
  const switchIntent = showcase ? 0 : model.switchPulse * model.switchDirection

  let id: AnimationStateId = 'idle'
  let time = 0
  let normalized = 0
  let duration = 1
  let runWeight = 0

  // Priority: death/reconstruction > hit > jump > lane > run > idle
  if (!showcase && (model.mode === 'dying' || model.mode === 'dead' || playback.lockedDeath)) {
    playback.lockedDeath = true
    if (deathProgress < 0.22) {
      id = collisionSide >= 0 ? 'hitRight' : 'hitLeft'
      normalized = deathProgress / 0.22
      duration = 0.18
    } else if (deathProgress < 0.45) {
      id = 'balanceLoss'
      normalized = (deathProgress - 0.22) / 0.23
      duration = 0.19
    } else {
      id = 'death'
      normalized = (deathProgress - 0.45) / 0.55
      duration = 0.45
    }
    time = normalized * duration
  } else if (!showcase && (model.mode === 'restarting' || model.restartPulse > 0.02)) {
    id = 'reconstruction'
    duration = 0.36
    normalized = THREE.MathUtils.clamp(1 - model.restartPulse, 0, 1)
    time = normalized * duration
  } else if (!showcase && (airborne || anticipation > 0.04 || landing > 0.04)) {
    if (landing > 0.04 && grounded) {
      id = 'jumpLand'
      duration = 0.18
      normalized = 1 - landing
      time = normalized * duration
    } else if (anticipation > 0.04 && grounded && model.jumpY <= 0.001) {
      id = 'jumpAnticipation'
      duration = 0.16
      normalized = anticipation
      time = normalized * duration
    } else if (airborne) {
      if (model.jumpV > 1.2) {
        id = 'jumpRise'
        duration = 0.28
        normalized = THREE.MathUtils.clamp(1 - model.jumpV / 8.45, 0, 1)
      } else if (model.jumpV < -1.2) {
        id = 'jumpFall'
        duration = 0.28
        normalized = THREE.MathUtils.clamp((-model.jumpV) / 8, 0, 1)
      } else {
        id = 'jumpApex'
        duration = 0.12
        normalized = 1 - THREE.MathUtils.clamp(Math.abs(model.jumpV) / 1.2, 0, 1)
      }
      time = normalized * duration
    } else {
      id = 'run'
      duration = runCycleDuration(model.speed)
      normalized = playback.runPhase
      time = normalized * duration
      runWeight = 1
    }
  } else if (!showcase && (playback.activeId === 'laneLeft' || playback.activeId === 'laneRight')) {
    id = playback.activeId
    duration = LANE_CHANGE_DURATION
    time = playback.activeTime
    normalized = THREE.MathUtils.clamp(time / duration, 0, 1)
  } else if (!showcase && model.mode === 'running' && grounded) {
    id = 'run'
    duration = runCycleDuration(model.speed)
    normalized = playback.runPhase
    time = normalized * duration
    runWeight = 1
  } else {
    id = 'idle'
    duration = 1
    normalized = 0
    time = 0
  }

  const runBob = runWeight > 0
    ? (Math.abs(Math.cos(playback.runPhase * Math.PI * 2)) * 0.03)
    : 0
  const idleBob = showcase ? Math.sin(playback.activeTime * 1.47) * 0.01 : 0

  return {
    id,
    time,
    normalized,
    duration,
    runPhase: playback.runPhase,
    collisionSide,
    laneDirection: playback.laneDirection,
    grounded,
    airborne,
    anticipation,
    landing,
    deathProgress,
    runWeight,
    switchIntent,
    bob: runBob + idleBob,
    phase: playback.runPhase * Math.PI * 2,
  }
}

function beginCrossfade(playback: AnimationPlaybackState, nextId: AnimationStateId, duration = CROSSFADE_DURATION) {
  playback.blendFrom = clonePose(playback.lastSampledPose)
  playback.blend = 0
  playback.blendDuration = duration
  playback.activeId = nextId
  playback.activeTime = 0
}

function clonePose(source: PoseMap): PoseMap {
  const out: PoseMap = {}
  for (const [name, bonePose] of Object.entries(source) as [ThreadCatBoneName, BonePose][]) {
    out[name] = {
      rotation: [bonePose.rotation[0], bonePose.rotation[1], bonePose.rotation[2]],
      positionY: bonePose.positionY,
    }
  }
  return out
}

/**
 * Advance playback clocks from gameplay signals. Lane reversals always accept
 * immediately and crossfade from the currently sampled pose.
 */
export function advanceAnimationPlayback(
  model: ThreadCatRuntime,
  presentation: ThreadCatPresentation,
  playback: AnimationPlaybackState,
  dt: number,
): AnimationStateSnapshot {
  const showcase = presentation !== 'run'
  const safeDt = Number.isFinite(dt) ? Math.max(0, Math.min(dt, 0.05)) : 0

  if (showcase) {
    playback.lockedDeath = false
    playback.activeId = 'idle'
    playback.activeTime += safeDt
    playback.laneDirection = 0
    playback.blend = 1
    playback.blendFrom = null
    return resolveAnimationState(model, presentation, playback)
  }

  // Death lock: never return to locomotion from death without reconstruction/restart.
  if (model.mode === 'dying' || model.mode === 'dead') {
    playback.lockedDeath = true
  }
  if (model.mode === 'restarting' || model.restartPulse > 0.5) {
    // Reconstruction unlocks death lock so a new run can locomote again.
    if (model.restartPulse > 0.85) playback.lockedDeath = false
  }
  if (model.mode === 'running' && model.restartPulse <= 0 && model.deathTimer <= 0) {
    playback.lockedDeath = false
  }

  // Run phase integrates with speed-scaled cycle duration (distance-stable).
  if (model.mode === 'running' && model.jumpY <= 0.001 && !playback.lockedDeath) {
    const duration = runCycleDuration(model.speed)
    const cycleDistance = Math.max(model.speed, 0.01) * duration
    // Prefer distance-derived phase for determinism across dt variance.
    playback.runPhase = ((model.distance / cycleDistance) % 1 + 1) % 1
  }

  // Lane input: switchPulse spikes to 1 on each accepted lane command.
  const pulseRising = model.switchPulse > playback.prevSwitchPulse + 0.12
  const directionChanged = model.switchDirection !== 0
    && model.switchDirection !== playback.prevSwitchDirection
    && model.switchPulse > 0.2

  if (!playback.lockedDeath && model.mode === 'running' && model.jumpY <= 0.001 && (pulseRising || directionChanged)) {
    const dir = model.switchDirection || playback.laneDirection || 1
    const nextId: AnimationStateId = dir < 0 ? 'laneLeft' : 'laneRight'
    const reversing = (playback.activeId === 'laneLeft' || playback.activeId === 'laneRight')
      && nextId !== playback.activeId

    beginCrossfade(playback, nextId, reversing ? CROSSFADE_DURATION * 0.85 : CROSSFADE_DURATION)
    playback.laneDirection = dir
  }

  // Advance active lane timer; complete into run with a short settle crossfade.
  if (playback.activeId === 'laneLeft' || playback.activeId === 'laneRight') {
    playback.activeTime += safeDt
    if (playback.activeTime >= LANE_CHANGE_DURATION) {
      beginCrossfade(playback, 'run', CROSSFADE_DURATION * 0.75)
      playback.laneDirection = 0
    }
  } else {
    playback.activeTime += safeDt
  }

  // Jump / death / reconstruction force state ownership without consuming input.
  const snapshot = resolveAnimationState(model, presentation, playback)

  // When resolver picks a higher-priority id than playback lane clock, align id.
  if (snapshot.id !== playback.activeId
    && snapshot.id !== 'laneLeft'
    && snapshot.id !== 'laneRight'
    && (snapshot.id.startsWith('jump') || snapshot.id === 'death' || snapshot.id === 'balanceLoss'
      || snapshot.id === 'hitLeft' || snapshot.id === 'hitRight' || snapshot.id === 'reconstruction'
      || snapshot.id === 'run' || snapshot.id === 'idle')) {
    if (playback.activeId !== snapshot.id && playback.blend >= 0.99) {
      // Soft crossfade into jump/hit/death from locomotion.
      if (snapshot.id !== 'run' || playback.activeId === 'idle') {
        beginCrossfade(playback, snapshot.id, snapshot.id.startsWith('jump') ? 0.06 : CROSSFADE_DURATION)
        playback.activeTime = snapshot.time
      } else {
        playback.activeId = snapshot.id
      }
    } else if (playback.blend >= 0.99) {
      playback.activeId = snapshot.id
      playback.activeTime = snapshot.time
    }
  }

  // Advance crossfade
  if (playback.blend < 1) {
    playback.blend = Math.min(1, playback.blend + safeDt / Math.max(1e-4, playback.blendDuration))
    if (playback.blend >= 1) playback.blendFrom = null
  }

  playback.prevSwitchPulse = model.switchPulse
  playback.prevSwitchDirection = model.switchDirection

  return resolveAnimationState(model, presentation, playback)
}

/**
 * Sample primary authored pose for the current snapshot, applying any crossfade.
 */
export function samplePrimaryPose(
  snapshot: AnimationStateSnapshot,
  playback: AnimationPlaybackState,
): PoseMap {
  const sampled = sampleAnimationPose(snapshot.id, snapshot.normalized, snapshot.collisionSide)
  const blended = playback.blendFrom && playback.blend < 1
    ? blendPoses(playback.blendFrom, sampled, playback.blend)
    : sampled
  playback.lastSampledPose = clonePose(blended)
  return blended
}

/** Left foot contact window in run cycle normalized time (wraps across 0). */
export function runContactWindows(normalized: number) {
  const u = ((normalized % 1) + 1) % 1
  // Left plant around 0, right plant around 0.5. Width keeps feet from crossing center.
  const left = u < 0.18 || u > 0.82
  const right = u > 0.32 && u < 0.68
  return { left, right, u }
}

export function assertPoseFinite(poseMap: PoseMap, label = 'pose') {
  for (const [name, bonePose] of Object.entries(poseMap) as [string, BonePose][]) {
    const [x, y, z] = bonePose.rotation
    if (![x, y, z].every(Number.isFinite)) {
      throw new Error(`${label}: non-finite rotation on ${name}`)
    }
    if (bonePose.positionY !== undefined && !Number.isFinite(bonePose.positionY)) {
      throw new Error(`${label}: non-finite positionY on ${name}`)
    }
  }
}

export function primaryBoneOwnershipValid() {
  const primary = new Set<string>(PRIMARY_BONES)
  const secondary = new Set<string>(SECONDARY_BONES)
  for (const bone of primary) {
    if (secondary.has(bone)) return false
  }
  // root is neither primary motion nor secondary overlay
  if (primary.has('root') || secondary.has('root')) return false
  return primary.size === 15 && secondary.size === 10
}
