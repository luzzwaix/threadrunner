import type { MutationId } from '../domain/mutations'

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
