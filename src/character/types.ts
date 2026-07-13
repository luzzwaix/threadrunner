import type { MutationId } from '../domain/mutations'
import type { ThreadCatBoneName } from './rig'

export type ThreadCatPresentation = 'run' | 'reveal' | 'memory' | 'idle'
export type ThreadCatMode = 'running' | 'dying' | 'dead' | 'restarting'
export type ThreadCatHazardReaction = 'cat' | 'laser' | 'drama' | 'alien' | 'other'

export interface ThreadCatAwareness {
  readonly relativeX: number
  readonly proximity: number
  readonly kind: ThreadCatHazardReaction
}

export interface ThreadCatRuntime {
  readonly mode: ThreadCatMode
  readonly playerX: number
  readonly jumpY: number
  readonly jumpV: number
  readonly distance: number
  readonly speed: number
  readonly laneV: number
  readonly lean: number
  readonly takeoffPulse: number
  readonly landingPulse: number
  readonly pop: number
  readonly nearMissPulse: number
  readonly switchPulse: number
  readonly switchDirection: number
  readonly restartPulse: number
  readonly distortion: number
  readonly deathTimer: number
  readonly deathFocusX: number
  readonly mutationPulse: number
  readonly shieldPulse: number
  readonly shieldTimer: number
  readonly mutationIds: readonly MutationId[]
  readonly mutationDepths: Readonly<Partial<Record<MutationId, number>>>
}

export interface ThreadCatProps {
  readonly model: ThreadCatRuntime
  readonly presentation?: ThreadCatPresentation
  readonly selectedMutationId?: MutationId | null
  readonly playerZ: number
  readonly awareness?: ThreadCatAwareness | null
}

/** Authored primary locomotion / action states. Priority is resolved separately. */
export type AnimationStateId =
  | 'idle'
  | 'run'
  | 'laneLeft'
  | 'laneRight'
  | 'jumpAnticipation'
  | 'jumpRise'
  | 'jumpApex'
  | 'jumpFall'
  | 'jumpLand'
  | 'hitLeft'
  | 'hitRight'
  | 'balanceLoss'
  | 'death'
  | 'reconstruction'

export type EulerPose = readonly [number, number, number]

export type BonePose = {
  readonly rotation: EulerPose
  readonly positionY?: number
}

/** Primary-body pose map. Secondary bones are owned by procedural overlays. */
export type PoseMap = Partial<Record<ThreadCatBoneName, BonePose>>

export type AnimationStateSnapshot = {
  readonly id: AnimationStateId
  readonly time: number
  readonly normalized: number
  readonly duration: number
  readonly runPhase: number
  readonly collisionSide: number
  readonly laneDirection: number
  readonly grounded: boolean
  readonly airborne: number
  readonly anticipation: number
  readonly landing: number
  readonly deathProgress: number
  readonly runWeight: number
  readonly switchIntent: number
  readonly bob: number
  readonly phase: number
}

export type AnimationPlaybackState = {
  activeId: AnimationStateId
  activeTime: number
  runPhase: number
  laneDirection: number
  prevSwitchPulse: number
  prevSwitchDirection: number
  blendFrom: PoseMap | null
  blend: number
  blendDuration: number
  lastSampledPose: PoseMap
  lockedDeath: boolean
}
