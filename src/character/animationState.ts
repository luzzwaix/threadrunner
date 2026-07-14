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
// The authoritative lane spring reaches its target in roughly 0.73 seconds.
// Finish the authored settle just ahead of it, then hold until lateral velocity
// confirms the root has arrived (see advanceAnimationPlayback).
export const LANE_CHANGE_DURATION = 0.68
export const CROSSFADE_DURATION = 0.1
const IDLE_CYCLE_DURATION = 6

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

const IDLE_LEFT_LOAD = pose({
  pelvis: ry(0.02, 0, 0.014, 0.696),
  spine: r(-0.03, 0, -0.006),
  chest: r(-0.04, 0, -0.008),
  upperArmL: r(-0.08, 0, 0.08),
  lowerArmL: r(-0.22, 0, 0),
  pawL: r(0.06, 0, 0),
  upperArmR: r(-0.08, 0, -0.08),
  lowerArmR: r(-0.22, 0, 0),
  pawR: r(0.06, 0, 0),
  thighL: r(0.06, 0, 0.032),
  shinL: r(0.105, 0, 0),
  footL: r(-0.04, 0, 0),
  thighR: r(0.03, 0, -0.028),
  shinR: r(0.075, 0, 0),
  footR: r(-0.04, 0, 0),
})

const IDLE_RIGHT_LOAD = mirrorPose(IDLE_LEFT_LOAD)
const IDLE_KEYS: readonly Keyframe[] = [
  { t: 0, pose: IDLE_POSE },
  { t: 0.24, pose: IDLE_LEFT_LOAD },
  { t: 0.5, pose: IDLE_POSE },
  { t: 0.74, pose: IDLE_RIGHT_LOAD },
  { t: 1, pose: IDLE_POSE },
]

// ─── Run cycle (0 left contact → 0.5 right contact → 1 left contact) ────────

/** Left plant: weight over left, right recovering forward from rear. */
const RUN_LEFT_CONTACT = pose({
  pelvis: ry(0.035, 0.035, -0.032, 0.666),
  spine: r(-0.045, -0.032, 0.014),
  chest: r(-0.055, 0.052, -0.014),
  upperArmL: r(0.42, 0.02, 0.07),
  lowerArmL: r(-0.38, 0, 0),
  pawL: r(0.1, 0, 0),
  upperArmR: r(-0.55, -0.02, -0.07),
  lowerArmR: r(-0.22, 0, 0),
  pawR: r(0.04, 0, 0),
  thighL: r(0.045, 0, -0.028),
  shinL: r(0.075, 0, -0.012),
  footL: r(-0.035, 0, -0.008),
  thighR: r(-0.44, 0, 0.035),
  shinR: r(0.78, 0, 0.012),
  footR: r(-0.28, 0, 0.018),
})

/** Passing: left swinging back, right swinging forward; pelvis rises slightly. */
const RUN_PASS_A = pose({
  pelvis: ry(0.008, 0.008, 0.014, 0.698),
  spine: r(-0.04, -0.014, 0),
  chest: r(-0.05, 0.026, 0),
  upperArmL: r(-0.18, 0, 0.06),
  lowerArmL: r(-0.3, 0, 0),
  pawL: r(0.08, 0, 0),
  upperArmR: r(0.22, 0, -0.06),
  lowerArmR: r(-0.34, 0, 0),
  pawR: r(0.08, 0, 0),
  thighL: r(-0.34, 0, -0.025),
  shinL: r(0.5, 0, -0.01),
  footL: r(-0.18, 0, -0.008),
  thighR: r(0.47, 0, 0.025),
  shinR: r(0.24, 0, 0.01),
  footR: r(-0.08, 0, 0.008),
})

const RUN_RIGHT_CONTACT = mirrorPose(RUN_LEFT_CONTACT)
const RUN_PASS_B = mirrorPose(RUN_PASS_A)

const RUN_KEYS: readonly Keyframe[] = [
  { t: 0, pose: RUN_LEFT_CONTACT },
  // Brief contact holds give each planted paw a readable weight-bearing beat.
  { t: 0.12, pose: RUN_LEFT_CONTACT },
  { t: 0.25, pose: RUN_PASS_A },
  { t: 0.38, pose: RUN_RIGHT_CONTACT },
  { t: 0.5, pose: RUN_RIGHT_CONTACT },
  { t: 0.62, pose: RUN_RIGHT_CONTACT },
  { t: 0.75, pose: RUN_PASS_B },
  { t: 0.88, pose: RUN_LEFT_CONTACT },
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
      thighL: r(0.08, 0, -0.03),
      shinL: r(0.14, 0, -0.01),
      footL: r(-0.06, 0, -0.008),
      thighR: r(0.08, 0, 0.03),
      shinR: r(0.14, 0, 0.01),
      footR: r(-0.06, 0, 0.008),
    }),
  },
  {
    // anticipation: crouch, coil toward outside (right) push
    t: 0.14,
    pose: pose({
      pelvis: ry(0.1, 0.04, 0.055, 0.64),
      spine: r(-0.02, 0.05, 0.04),
      chest: r(-0.03, -0.04, 0.035),
      upperArmL: r(-0.28, 0.04, 0.12),
      lowerArmL: r(-0.34, 0, 0),
      pawL: r(0.1, 0, 0.04),
      upperArmR: r(0.18, -0.04, -0.1),
      lowerArmR: r(-0.3, 0, 0),
      pawR: r(0.08, 0, -0.03),
      thighL: r(0.22, 0, -0.035),
      shinL: r(0.42, 0, -0.01),
      footL: r(-0.14, 0, -0.01),
      thighR: r(-0.18, 0, 0.075),
      shinR: r(0.55, 0, 0.015),
      footR: r(-0.2, 0, 0.03),
    }),
  },
  {
    // outside-leg push (right plants and drives left)
    t: 0.32,
    pose: pose({
      pelvis: ry(0.06, 0.07, 0.08, 0.66),
      spine: r(-0.05, 0.07, 0.055),
      chest: r(-0.06, -0.07, 0.045),
      upperArmL: r(-0.42, 0.06, 0.14),
      lowerArmL: r(-0.28, 0, 0),
      pawL: r(0.06, 0, 0.05),
      upperArmR: r(0.35, -0.06, -0.12),
      lowerArmR: r(-0.36, 0, 0),
      pawR: r(0.1, 0, -0.04),
      thighL: r(0.45, 0, -0.055),
      shinL: r(0.32, 0, -0.02),
      footL: r(-0.12, 0, -0.02),
      thighR: r(-0.08, 0, 0.085),
      shinR: r(0.18, 0, 0.02),
      footR: r(-0.08, 0, 0.035),
    }),
  },
  {
    // travel pose: airborne lateral commitment
    t: 0.52,
    pose: pose({
      pelvis: ry(0.02, 0.08, 0.09, 0.7),
      spine: r(-0.06, 0.08, 0.06),
      chest: r(-0.07, -0.08, 0.05),
      upperArmL: r(-0.5, 0.05, 0.16),
      lowerArmL: r(-0.24, 0, 0),
      pawL: r(0.04, 0, 0.06),
      upperArmR: r(0.42, -0.05, -0.14),
      lowerArmR: r(-0.32, 0, 0),
      pawR: r(0.08, 0, -0.05),
      thighL: r(0.55, 0, -0.075),
      shinL: r(0.4, 0, -0.02),
      footL: r(-0.16, 0, -0.03),
      thighR: r(0.12, 0, 0.055),
      shinR: r(0.48, 0, 0.015),
      footR: r(-0.18, 0, 0.025),
    }),
  },
  {
    // inside-leg receive (left accepts weight)
    t: 0.74,
    pose: pose({
      pelvis: ry(0.08, 0.05, 0.065, 0.655),
      spine: r(-0.04, 0.045, 0.045),
      chest: r(-0.05, -0.045, 0.03),
      upperArmL: r(-0.2, 0.02, 0.1),
      lowerArmL: r(-0.32, 0, 0),
      pawL: r(0.08, 0, 0.03),
      upperArmR: r(0.12, -0.02, -0.1),
      lowerArmR: r(-0.28, 0, 0),
      pawR: r(0.07, 0, -0.03),
      thighL: r(0.1, 0, -0.075),
      shinL: r(0.22, 0, -0.02),
      footL: r(-0.08, 0, -0.035),
      thighR: r(0.28, 0, 0.035),
      shinR: r(0.45, 0, 0.01),
      footR: r(-0.16, 0, 0.015),
    }),
  },
  {
    // settle
    t: 1,
    pose: pose({
      pelvis: ry(0.03, 0.02, 0.025, 0.685),
      spine: r(-0.04, 0.02, 0.02),
      chest: r(-0.05, -0.02, 0.01),
      upperArmL: r(-0.1, 0, 0.08),
      lowerArmL: r(-0.24, 0, 0),
      pawL: r(0.07, 0, 0),
      upperArmR: r(-0.1, 0, -0.08),
      lowerArmR: r(-0.24, 0, 0),
      pawR: r(0.07, 0, 0),
      thighL: r(0.06, 0, -0.028),
      shinL: r(0.12, 0, -0.01),
      footL: r(-0.05, 0, -0.008),
      thighR: r(0.06, 0, 0.028),
      shinR: r(0.12, 0, 0.01),
      footR: r(-0.05, 0, 0.008),
    }),
  },
]

const LANE_RIGHT_KEYS: readonly Keyframe[] = LANE_LEFT_KEYS.map((key) => ({
  t: key.t,
  pose: mirrorPose(key.pose),
}))

// ─── Jump phases (gameplay jumpY / jumpV / pulses remain authoritative) ─────

/** Crouch load before takeoff — readable compression without changing jump timing. */
const JUMP_ANTICIPATION_KEYS: readonly Keyframe[] = [
  {
    t: 0,
    pose: pose({
      pelvis: ry(0.04, 0, 0, 0.69),
      spine: r(-0.03, 0, 0),
      chest: r(-0.04, 0, 0),
      upperArmL: r(-0.1, 0, 0.08),
      lowerArmL: r(-0.26, 0, 0),
      pawL: r(0.07, 0, 0),
      upperArmR: r(-0.1, 0, -0.08),
      lowerArmR: r(-0.26, 0, 0),
      pawR: r(0.07, 0, 0),
      thighL: r(0.08, 0, -0.03),
      shinL: r(0.14, 0, -0.01),
      footL: r(-0.06, 0, -0.008),
      thighR: r(0.08, 0, 0.03),
      shinR: r(0.14, 0, 0.01),
      footR: r(-0.06, 0, 0.008),
    }),
  },
  {
    t: 1,
    pose: pose({
      pelvis: ry(0.2, 0, 0, 0.575),
      spine: r(0.12, 0, 0),
      chest: r(0.1, 0, 0),
      upperArmL: r(0.28, 0.04, 0.14),
      lowerArmL: r(-0.48, 0, 0),
      pawL: r(0.16, 0, 0.03),
      upperArmR: r(0.28, -0.04, -0.14),
      lowerArmR: r(-0.48, 0, 0),
      pawR: r(0.16, 0, -0.03),
      thighL: r(0.48, 0, -0.045),
      shinL: r(0.92, 0, -0.012),
      footL: r(-0.18, 0, -0.015),
      thighR: r(0.48, 0, 0.045),
      shinR: r(0.92, 0, 0.012),
      footR: r(-0.18, 0, 0.015),
    }),
  },
]

/** Forceful extension after takeoff (positive jumpV). */
const JUMP_RISE_KEYS: readonly Keyframe[] = [
  {
    t: 0,
    pose: JUMP_ANTICIPATION_KEYS[1].pose,
  },
  {
    t: 0.45,
    pose: pose({
      pelvis: ry(-0.1, 0, 0, 0.74),
      spine: r(-0.12, 0, 0),
      chest: r(-0.14, 0, 0),
      upperArmL: r(-0.62, 0.02, 0.1),
      lowerArmL: r(-0.12, 0, 0),
      pawL: r(-0.08, 0, 0),
      upperArmR: r(-0.62, -0.02, -0.1),
      lowerArmR: r(-0.12, 0, 0),
      pawR: r(-0.08, 0, 0),
      thighL: r(0.18, 0, -0.035),
      shinL: r(0.32, 0, -0.01),
      footL: r(-0.32, 0, -0.01),
      thighR: r(0.14, 0, 0.035),
      shinR: r(0.36, 0, 0.01),
      footR: r(-0.32, 0, 0.01),
    }),
  },
  {
    t: 1,
    pose: pose({
      pelvis: ry(-0.04, 0, 0, 0.72),
      spine: r(-0.08, 0, 0),
      chest: r(-0.09, 0, 0),
      upperArmL: r(-0.48, 0, 0.09),
      lowerArmL: r(-0.16, 0, 0),
      pawL: r(-0.04, 0, 0),
      upperArmR: r(-0.48, 0, -0.09),
      lowerArmR: r(-0.16, 0, 0),
      pawR: r(-0.04, 0, 0),
      thighL: r(0.32, 0, -0.035),
      shinL: r(0.48, 0, -0.01),
      footL: r(-0.3, 0, -0.01),
      thighR: r(0.28, 0, 0.035),
      shinR: r(0.52, 0, 0.01),
      footR: r(-0.3, 0, 0.01),
    }),
  },
]

/** Compact apex tuck near jumpV ≈ 0. */
const JUMP_APEX_KEYS: readonly Keyframe[] = [
  {
    t: 0,
    pose: pose({
      pelvis: ry(0.02, 0, 0, 0.7),
      spine: r(-0.05, 0, 0),
      chest: r(-0.06, 0, 0),
      upperArmL: r(-0.4, 0, 0.1),
      lowerArmL: r(-0.14, 0, 0),
      pawL: r(-0.06, 0, 0),
      upperArmR: r(-0.4, 0, -0.1),
      lowerArmR: r(-0.14, 0, 0),
      pawR: r(-0.06, 0, 0),
      thighL: r(0.42, 0, -0.045),
      shinL: r(0.62, 0, -0.012),
      footL: r(-0.34, 0, -0.012),
      thighR: r(0.42, 0, 0.045),
      shinR: r(0.62, 0, 0.012),
      footR: r(-0.34, 0, 0.012),
    }),
  },
  {
    t: 1,
    pose: pose({
      pelvis: ry(0.08, 0, 0, 0.68),
      spine: r(-0.02, 0, 0),
      chest: r(-0.03, 0, 0),
      upperArmL: r(-0.36, 0.03, 0.12),
      lowerArmL: r(-0.1, 0, 0),
      pawL: r(-0.1, 0, 0.02),
      upperArmR: r(-0.36, -0.03, -0.12),
      lowerArmR: r(-0.1, 0, 0),
      pawR: r(-0.1, 0, -0.02),
      thighL: r(0.58, 0, -0.055),
      shinL: r(0.82, 0, -0.015),
      footL: r(-0.4, 0, -0.018),
      thighR: r(0.58, 0, 0.055),
      shinR: r(0.82, 0, 0.015),
      footR: r(-0.4, 0, 0.018),
    }),
  },
]

/** Pre-contact extension from negative jumpV. */
const JUMP_FALL_KEYS: readonly Keyframe[] = [
  {
    t: 0,
    pose: JUMP_APEX_KEYS[1].pose,
  },
  {
    t: 0.55,
    pose: pose({
      pelvis: ry(-0.02, 0, 0, 0.71),
      spine: r(-0.05, 0, 0),
      chest: r(-0.06, 0, 0),
      upperArmL: r(-0.28, 0, 0.08),
      lowerArmL: r(-0.24, 0, 0),
      pawL: r(0.04, 0, 0),
      upperArmR: r(-0.28, 0, -0.08),
      lowerArmR: r(-0.24, 0, 0),
      pawR: r(0.04, 0, 0),
      thighL: r(0.08, 0, -0.035),
      shinL: r(0.28, 0, -0.012),
      footL: r(-0.45, 0, -0.014),
      thighR: r(0.08, 0, 0.035),
      shinR: r(0.28, 0, 0.012),
      footR: r(-0.45, 0, 0.014),
    }),
  },
  {
    t: 1,
    pose: pose({
      pelvis: ry(0.04, 0, 0, 0.69),
      spine: r(-0.02, 0, 0),
      chest: r(-0.03, 0, 0),
      upperArmL: r(-0.18, 0, 0.09),
      lowerArmL: r(-0.28, 0, 0),
      pawL: r(0.08, 0, 0),
      upperArmR: r(-0.18, 0, -0.09),
      lowerArmR: r(-0.28, 0, 0),
      pawR: r(0.08, 0, 0),
      thighL: r(0.02, 0, -0.035),
      shinL: r(0.18, 0, -0.012),
      footL: r(-0.48, 0, -0.014),
      thighR: r(0.02, 0, 0.035),
      shinR: r(0.18, 0, 0.012),
      footR: r(-0.48, 0, 0.014),
    }),
  },
]

/** Landing compression → short recovery toward run. */
const JUMP_LAND_COMPRESSION = pose({
  pelvis: ry(0.22, 0, 0, 0.54),
  spine: r(0.14, 0, 0),
  chest: r(0.12, 0, 0),
  upperArmL: r(0.22, 0.04, 0.14),
  lowerArmL: r(-0.5, 0, 0),
  pawL: r(0.16, 0, 0.02),
  upperArmR: r(0.22, -0.04, -0.14),
  lowerArmR: r(-0.5, 0, 0),
  pawR: r(0.16, 0, -0.02),
  thighL: r(0.5, 0, -0.05),
  shinL: r(0.98, 0, -0.015),
  footL: r(-0.12, 0, -0.018),
  thighR: r(0.5, 0, 0.05),
  shinR: r(0.98, 0, 0.015),
  footR: r(-0.12, 0, 0.018),
})

const JUMP_LAND_KEYS: readonly Keyframe[] = [
  { t: 0, pose: JUMP_LAND_COMPRESSION },
  { t: 0.18, pose: JUMP_LAND_COMPRESSION },
  {
    t: 0.55,
    pose: pose({
      pelvis: ry(0.1, 0.02, -0.02, 0.63),
      spine: r(0.02, -0.02, 0.01),
      chest: r(0.0, 0.03, -0.01),
      upperArmL: r(0.05, 0, 0.1),
      lowerArmL: r(-0.34, 0, 0),
      pawL: r(0.1, 0, 0),
      upperArmR: r(-0.15, 0, -0.1),
      lowerArmR: r(-0.28, 0, 0),
      pawR: r(0.08, 0, 0),
      thighL: r(0.18, 0, -0.035),
      shinL: r(0.4, 0, -0.012),
      footL: r(-0.1, 0, -0.012),
      thighR: r(-0.12, 0, 0.035),
      shinR: r(0.55, 0, 0.012),
      footR: r(-0.18, 0, 0.012),
    }),
  },
  {
    t: 1,
    pose: RUN_LEFT_CONTACT,
  },
]

// ─── Hit / balance / death / reconstruction ─────────────────────────────────

function hitPoseKeys(side: 1 | -1): readonly Keyframe[] {
  const s = side
  return [
    {
      t: 0,
      pose: pose({
        pelvis: ry(0.04, 0, 0, 0.69),
        spine: r(-0.03, 0, 0),
        chest: r(-0.04, 0, 0),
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
      // directional recoil peak
      t: 0.4,
      pose: pose({
        pelvis: ry(0.1, -0.08 * s, -0.28 * s, 0.64),
        spine: r(0.08, -0.06 * s, -0.18 * s),
        chest: r(0.14, -0.1 * s, -0.26 * s),
        upperArmL: r(-0.15 - 0.35 * s, 0.05 * s, 0.18 + 0.28 * Math.max(0, -s)),
        lowerArmL: r(-0.28, 0, 0.1),
        pawL: r(0.12, 0, 0.04),
        upperArmR: r(-0.15 + 0.35 * s, -0.05 * s, -0.18 - 0.28 * Math.max(0, s)),
        lowerArmR: r(-0.28, 0, -0.1),
        pawR: r(0.12, 0, -0.04),
        thighL: r(0.28, 0, 0.08 + 0.1 * s),
        shinL: r(0.42, 0, 0.05 * s),
        footL: r(-0.12, 0, 0.04 * s),
        thighR: r(0.28, 0, -0.08 + 0.1 * s),
        shinR: r(0.42, 0, -0.05 * s),
        footR: r(-0.12, 0, -0.04 * s),
      }),
    },
    {
      t: 1,
      pose: pose({
        pelvis: ry(0.12, -0.04 * s, -0.16 * s, 0.62),
        spine: r(0.1, -0.03 * s, -0.1 * s),
        chest: r(0.16, -0.05 * s, -0.14 * s),
        upperArmL: r(-0.35 - 0.15 * s, 0.04 * s, 0.22),
        lowerArmL: r(-0.22, 0, 0.08),
        pawL: r(0.08, 0, 0.03),
        upperArmR: r(-0.35 + 0.15 * s, -0.04 * s, -0.22),
        lowerArmR: r(-0.22, 0, -0.08),
        pawR: r(0.08, 0, -0.03),
        thighL: r(0.35, 0, 0.1 + 0.06 * s),
        shinL: r(0.55, 0, 0.04 * s),
        footL: r(-0.1, 0, 0.03 * s),
        thighR: r(0.3, 0, -0.1 + 0.06 * s),
        shinR: r(0.5, 0, -0.04 * s),
        footR: r(-0.1, 0, -0.03 * s),
      }),
    },
  ]
}

const HIT_LEFT_KEYS = hitPoseKeys(-1)
const HIT_RIGHT_KEYS = hitPoseKeys(1)

/** Brief attempt to regain balance before weight fully drops. */
const BALANCE_LOSS_KEYS: readonly Keyframe[] = [
  {
    t: 0,
    pose: HIT_RIGHT_KEYS[2].pose,
  },
  {
    t: 0.35,
    pose: pose({
      pelvis: ry(0.08, 0.06, 0.1, 0.64),
      spine: r(0.04, 0.05, 0.06),
      chest: r(0.08, 0.04, 0.05),
      upperArmL: r(-0.7, 0.12, 0.42),
      lowerArmL: r(-0.16, 0, 0.12),
      pawL: r(0.04, 0, 0.06),
      upperArmR: r(-0.62, -0.1, -0.4),
      lowerArmR: r(-0.16, 0, -0.12),
      pawR: r(0.04, 0, -0.06),
      thighL: r(0.32, 0, 0.1),
      shinL: r(0.5, 0, 0.04),
      footL: r(-0.14, 0, 0.03),
      thighR: r(0.22, 0, -0.12),
      shinR: r(0.45, 0, -0.04),
      footR: r(-0.14, 0, -0.03),
    }),
  },
  {
    t: 1,
    pose: pose({
      pelvis: ry(0.18, 0.05, 0.08, 0.58),
      spine: r(0.16, 0.04, 0.05),
      chest: r(0.28, 0.06, 0.07),
      upperArmL: r(-0.52, 0.1, 0.38),
      lowerArmL: r(-0.18, 0, 0.1),
      pawL: r(0.06, 0, 0.05),
      upperArmR: r(-0.48, -0.1, -0.38),
      lowerArmR: r(-0.18, 0, -0.1),
      pawR: r(0.06, 0, -0.05),
      thighL: r(0.5, 0, 0.14),
      shinL: r(0.78, 0, 0.07),
      footL: r(-0.1, 0, 0.04),
      thighR: r(0.42, 0, -0.16),
      shinR: r(0.72, 0, -0.06),
      footR: r(-0.1, 0, -0.04),
    }),
  },
]

/** Knees + pelvis collapse into fracture-compatible terminal pose. */
const DEATH_COLLAPSE_KEYS: readonly Keyframe[] = [
  {
    t: 0,
    pose: BALANCE_LOSS_KEYS[2].pose,
  },
  {
    t: 0.45,
    pose: pose({
      pelvis: ry(0.28, 0.08, 0.12, 0.54),
      spine: r(0.3, 0.06, 0.08),
      chest: r(0.45, 0.1, 0.1),
      upperArmL: r(-0.68, 0.14, 0.5),
      lowerArmL: r(-0.14, 0, 0.12),
      pawL: r(0.08, 0, 0.06),
      upperArmR: r(-0.62, -0.12, -0.5),
      lowerArmR: r(-0.14, 0, -0.12),
      pawR: r(0.08, 0, -0.06),
      thighL: r(0.58, 0, 0.16),
      shinL: r(0.92, 0, 0.08),
      footL: r(-0.08, 0, 0.05),
      thighR: r(0.52, 0, -0.18),
      shinR: r(0.88, 0, -0.07),
      footR: r(-0.08, 0, -0.05),
    }),
  },
  {
    t: 1,
    pose: pose({
      pelvis: ry(0.36, 0.1, 0.14, 0.5),
      spine: r(0.4, 0.08, 0.1),
      chest: r(0.58, 0.12, 0.14),
      upperArmL: r(-0.72, 0.16, 0.58),
      lowerArmL: r(-0.12, 0, 0.14),
      pawL: r(0.1, 0, 0.07),
      upperArmR: r(-0.68, -0.14, -0.58),
      lowerArmR: r(-0.12, 0, -0.14),
      pawR: r(0.1, 0, -0.07),
      thighL: r(0.62, 0, 0.2),
      shinL: r(1.02, 0, 0.1),
      footL: r(-0.06, 0, 0.06),
      thighR: r(0.56, 0, -0.22),
      shinR: r(0.96, 0, -0.09),
      footR: r(-0.06, 0, -0.06),
    }),
  },
]

/**
 * Reconstruction lock-in: major body upright first. Head/ears/tail/ribbon settle
 * through secondary procedural overlays in animations.ts — no root translation.
 */
const RECONSTRUCTION_KEYS: readonly Keyframe[] = [
  {
    t: 0,
    pose: DEATH_COLLAPSE_KEYS[2].pose,
  },
  {
    // torso / pelvis upright while limbs still recovering
    t: 0.4,
    pose: pose({
      pelvis: ry(0.12, 0.04, 0.04, 0.64),
      spine: r(0.08, 0.03, 0.03),
      chest: r(0.12, 0.04, 0.04),
      upperArmL: r(-0.35, 0.06, 0.28),
      lowerArmL: r(-0.2, 0, 0.06),
      pawL: r(0.08, 0, 0.03),
      upperArmR: r(-0.35, -0.06, -0.28),
      lowerArmR: r(-0.2, 0, -0.06),
      pawR: r(0.08, 0, -0.03),
      thighL: r(0.28, 0, 0.08),
      shinL: r(0.45, 0, 0.04),
      footL: r(-0.08, 0, 0.02),
      thighR: r(0.28, 0, -0.08),
      shinR: r(0.45, 0, -0.04),
      footR: r(-0.08, 0, -0.02),
    }),
  },
  {
    t: 0.75,
    pose: pose({
      pelvis: ry(0.05, 0.01, 0.01, 0.69),
      spine: r(-0.01, 0.01, 0),
      chest: r(0.0, 0.01, 0),
      upperArmL: r(-0.14, 0.02, 0.12),
      lowerArmL: r(-0.24, 0, 0),
      pawL: r(0.07, 0, 0),
      upperArmR: r(-0.14, -0.02, -0.12),
      lowerArmR: r(-0.24, 0, 0),
      pawR: r(0.07, 0, 0),
      thighL: r(0.1, 0, 0.04),
      shinL: r(0.16, 0, 0),
      footL: r(-0.06, 0, 0),
      thighR: r(0.1, 0, -0.04),
      shinR: r(0.16, 0, 0),
      footR: r(-0.06, 0, 0),
    }),
  },
  {
    t: 1,
    pose: pose({
      pelvis: ry(0.03, 0, 0, 0.7),
      spine: r(-0.025, 0, 0),
      chest: r(-0.035, 0, 0),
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
    }),
  },
]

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
      return sampleKeyframes(IDLE_KEYS, u)
    case 'run':
      return sampleKeyframes(RUN_KEYS, u)
    case 'laneLeft':
      return sampleKeyframes(LANE_LEFT_KEYS, u)
    case 'laneRight':
      return sampleKeyframes(LANE_RIGHT_KEYS, u)
    case 'jumpAnticipation':
      return sampleKeyframes(JUMP_ANTICIPATION_KEYS, u)
    case 'jumpRise':
      return sampleKeyframes(JUMP_RISE_KEYS, u)
    case 'jumpApex':
      return sampleKeyframes(JUMP_APEX_KEYS, u)
    case 'jumpFall':
      return sampleKeyframes(JUMP_FALL_KEYS, u)
    case 'jumpLand':
      return sampleKeyframes(JUMP_LAND_KEYS, u)
    case 'hitLeft':
      return sampleKeyframes(HIT_LEFT_KEYS, u)
    case 'hitRight':
      return sampleKeyframes(HIT_RIGHT_KEYS, u)
    case 'balanceLoss': {
      const base = sampleKeyframes(BALANCE_LOSS_KEYS, u)
      return collisionSide < 0 ? mirrorPose(base) : base
    }
    case 'death': {
      const base = sampleKeyframes(DEATH_COLLAPSE_KEYS, u)
      return collisionSide < 0 ? mirrorPose(base) : base
    }
    case 'reconstruction':
      return sampleKeyframes(RECONSTRUCTION_KEYS, u)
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
  const inDeathMode = !showcase && (model.mode === 'dying' || model.mode === 'dead')
  const inRebuild = !showcase && (model.mode === 'restarting' || model.restartPulse > 0.02)
  const deathProgress = inDeathMode
    ? (model.mode === 'dead' ? 1 : deathProgressOf(model))
    : (!showcase && playback.lockedDeath && !inRebuild ? 1 : 0)
  const collisionSide = Math.sign(model.deathFocusX - model.playerX) || 1
  const switchIntent = showcase ? 0 : model.switchPulse * model.switchDirection
  // Physics starts on the accepted input frame. Keep the lower body loaded for
  // the first few centimetres of lift so anticipation remains visible without
  // delaying or taking authority from the jump controller.
  const takeoffLoad = !showcase && anticipation > 0.68 && model.jumpY < 0.3

  let id: AnimationStateId = 'idle'
  let time = 0
  let normalized = 0
  let duration = 1
  let runWeight = 0

  // Priority: active death > reconstruction > death-lock hold > jump > lane > run > idle
  // Reconstruction outranks lockedDeath so restart can rebuild; locomotion never does.
  if (inDeathMode) {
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
      normalized = model.mode === 'dead' ? 1 : (deathProgress - 0.45) / 0.55
      duration = 0.45
    }
    time = normalized * duration
  } else if (inRebuild) {
    id = 'reconstruction'
    duration = 0.36
    normalized = THREE.MathUtils.clamp(1 - model.restartPulse, 0, 1)
    time = normalized * duration
  } else if (!showcase && playback.lockedDeath) {
    // Hold terminal collapse — never fall through into locomotion without reconstruction.
    id = 'death'
    duration = 0.45
    normalized = 1
    time = duration
  } else if (!showcase && (airborne || anticipation > 0.04 || landing > 0.04)) {
    // Jump phases are derived only from existing model fields — never drive physics.
    if (landing > 0.04 && grounded) {
      id = 'jumpLand'
      duration = 0.18
      // landingPulse starts at 0.18 and decays; map high pulse → early compression.
      normalized = THREE.MathUtils.clamp(1 - model.landingPulse / 0.18, 0, 1)
      time = normalized * duration
    } else if (takeoffLoad) {
      id = 'jumpAnticipation'
      duration = 0.07
      normalized = anticipation
      time = normalized * duration
    } else if (airborne) {
      if (model.jumpV > 1.15) {
        id = 'jumpRise'
        duration = 0.28
        // High positive jumpV → early rise; as velocity drops, approach apex pose.
        normalized = THREE.MathUtils.clamp(1 - (model.jumpV - 1.15) / (8.45 - 1.15), 0, 1)
      } else if (model.jumpV < -1.15) {
        id = 'jumpFall'
        duration = 0.28
        // More negative jumpV and lower jumpY deepen pre-contact extension.
        const speedFall = THREE.MathUtils.clamp((-model.jumpV - 1.15) / 6.5, 0, 1)
        const heightFall = 1 - THREE.MathUtils.smoothstep(model.jumpY, 0.05, 0.85)
        normalized = THREE.MathUtils.clamp(speedFall * 0.55 + heightFall * 0.45, 0, 1)
      } else {
        id = 'jumpApex'
        duration = 0.12
        // Near zero vertical velocity — tuck deepest at jumpV ≈ 0.
        normalized = 1 - THREE.MathUtils.clamp(Math.abs(model.jumpV) / 1.15, 0, 1)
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
    duration = IDLE_CYCLE_DURATION
    normalized = presentation === 'idle'
      ? (playback.activeTime % IDLE_CYCLE_DURATION) / IDLE_CYCLE_DURATION
      : 0
    time = normalized * duration
  }

  const runBob = runWeight > 0
    // Contact is a restrained compression; passing is a restrained lift.
    // Keeping this centred avoids the always-upward float of the old cycle.
    ? ((0.5 - Math.abs(Math.cos(playback.runPhase * Math.PI * 2))) * 0.012)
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

  // Death lock: never return to locomotion without a reconstruction pass.
  if (model.mode === 'dying' || model.mode === 'dead') {
    playback.lockedDeath = true
  }
  // Unlock only as reconstruction finishes — not merely because mode is running.
  if ((model.mode === 'restarting' || model.restartPulse > 0.02) && model.restartPulse <= 0.12) {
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

  // Advance active lane timer. The pose reaches neutral just before the
  // authoritative root; hold it there until lateral velocity confirms arrival.
  if (playback.activeId === 'laneLeft' || playback.activeId === 'laneRight') {
    playback.activeTime += safeDt
    const poseReady = playback.activeTime >= LANE_CHANGE_DURATION
    const rootSettled = Math.abs(model.laneV) < 0.24
    const hardTimeout = playback.activeTime >= LANE_CHANGE_DURATION + 0.12
    if ((poseReady && rootSettled) || hardTimeout) {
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
      if (snapshot.id === 'run' && playback.activeId === 'jumpLand') {
        beginCrossfade(playback, 'run', 0.06)
      } else if (snapshot.id !== 'run' || playback.activeId === 'idle') {
        beginCrossfade(playback, snapshot.id, snapshot.id.startsWith('jump') ? 0.045 : CROSSFADE_DURATION)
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
