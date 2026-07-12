import type { HazardKind, HazardSpawnDescriptor, Lane } from './director'

export const LANE_CENTERS = [-2.25, 0, 2.25] as const

type RuntimeHazardShape = Pick<HazardSpawnDescriptor, 'kind' | 'motion' | 'blockedLanes'> & {
  laneFloat: number
  z: number
}

export function laneFloatToX(laneFloat: number): number {
  const clamped = Math.min(2, Math.max(0, laneFloat))
  if (clamped <= 1) return LANE_CENTERS[0] + (LANE_CENTERS[1] - LANE_CENTERS[0]) * clamped
  return LANE_CENTERS[1] + (LANE_CENTERS[2] - LANE_CENTERS[1]) * (clamped - 1)
}

export function hazardLateralTolerance(kind: HazardKind): number {
  switch (kind) {
    case 'yarn_ball': return 0.68
    case 'cat_pounce': return 0.74
    case 'orbiting_shards': return 0.66
    case 'gravity_distortion': return 0.7
    case 'reply_wall': return 0.78
    case 'thread_split': return 0.76
    case 'laser_sweep': return 0.76
    case 'argument_burst': return 0.74
    case 'watching_eye': return 0.72
  }
}

export function hazardDepthTolerance(kind: HazardKind): number {
  switch (kind) {
    case 'yarn_ball':
    case 'cat_pounce': return 0.62
    case 'orbiting_shards':
    case 'gravity_distortion': return 0.64
    case 'reply_wall':
    case 'thread_split': return 0.72
    default: return 0.68
  }
}

export function hazardLateralDistance(hazard: RuntimeHazardShape, playerX: number): number {
  if (hazard.motion.type === 'roll_lane_change' || hazard.motion.type === 'crouch_pounce') {
    return Math.abs(laneFloatToX(hazard.laneFloat) - playerX)
  }
  return Math.min(...hazard.blockedLanes.map((lane: Lane) => Math.abs(LANE_CENTERS[lane] - playerX)))
}

export function gravityFieldAffectsPlayer(
  hazard: RuntimeHazardShape,
  playerX: number,
  playerZ: number,
): boolean {
  if (hazard.kind !== 'gravity_distortion') return false
  const insideDepthWindow = hazard.z >= playerZ - 5.2 && hazard.z <= playerZ + 0.45
  return insideDepthWindow && hazardLateralDistance(hazard, playerX) < hazardLateralTolerance(hazard.kind) + 0.5
}
