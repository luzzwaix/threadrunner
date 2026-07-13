import { hashSeed, nextRandom } from '../game/director'

export const RUN_PHASE_IDS = ['calm', 'pressure', 'collapse'] as const

export type RunPhaseId = (typeof RUN_PHASE_IDS)[number]
export type RunPhaseLabel = 'CALM' | 'PRESSURE' | 'COLLAPSE'
export type RunMusicLayer = 'ambient_thread' | 'comment_pressure' | 'collapse_bass'

export interface RunPhaseVisualProfile {
  environmentDensity: number
  threadActivity: number
  architectureInstability: number
  lightingReactivity: number
  speedFeedback: number
  cameraFovOffset: number
  bossPresence: number
  music: Readonly<{
    ambient: number
    pressure: number
    collapse: number
  }>
}

export interface RunPhaseDescriptor {
  id: RunPhaseId
  label: RunPhaseLabel
  index: 0 | 1 | 2
  startDistance: number
  endDistance: number
  musicLayer: RunMusicLayer
  visual: RunPhaseVisualProfile
}

export interface RunPhasePlan {
  seed: string
  phases: readonly [RunPhaseDescriptor, RunPhaseDescriptor, RunPhaseDescriptor]
  calmEndDistance: number
  pressureEndDistance: number
  bossStartDistance: number
  transitionDistance: number
}

export interface RunPhaseSnapshot {
  phase: RunPhaseId
  label: RunPhaseLabel
  index: 0 | 1 | 2
  phaseProgress: number
  transitionProgress: number
  distanceToNextPhase: number
  distanceToBoss: number
  bossReady: boolean
  musicLayer: RunMusicLayer
  visual: RunPhaseVisualProfile
}

export interface RunPhaseOptions {
  calmEndDistance?: number
  pressureEndDistance?: number
  bossStartDistance?: number
  boundaryJitter?: number
  transitionDistance?: number
}

const PHASE_LABELS: Record<RunPhaseId, RunPhaseLabel> = {
  calm: 'CALM',
  pressure: 'PRESSURE',
  collapse: 'COLLAPSE',
}

const PHASE_MUSIC: Record<RunPhaseId, RunMusicLayer> = {
  calm: 'ambient_thread',
  pressure: 'comment_pressure',
  collapse: 'collapse_bass',
}

/**
 * Authored targets produce roughly 45 seconds of running before the boss at
 * the existing 12.8-18.8 unit speed curve (~15s Calm / ~16s Pressure / ~15s
 * Collapse). Boss duration stays authored separately (~17s). Full success
 * lands near 60–65 seconds. Small seeded offsets keep daily routes distinct.
 */
const DEFAULT_OPTIONS: Required<RunPhaseOptions> = {
  calmEndDistance: 205,
  pressureEndDistance: 440,
  bossStartDistance: 700,
  boundaryJitter: 10,
  transitionDistance: 22,
}

export const PHASE_VISUAL_PROFILES: Readonly<Record<RunPhaseId, RunPhaseVisualProfile>> = {
  // Calm: stable structure, negative space, player silhouette wins.
  calm: {
    environmentDensity: 0.16,
    threadActivity: 0.1,
    architectureInstability: 0,
    lightingReactivity: 0.08,
    speedFeedback: 0.08,
    cameraFovOffset: 0,
    bossPresence: 0,
    music: { ambient: 1, pressure: 0, collapse: 0 },
  },
  // Pressure: directional motion + controlled density, not more purple.
  pressure: {
    environmentDensity: 0.52,
    threadActivity: 0.7,
    architectureInstability: 0.22,
    lightingReactivity: 0.62,
    speedFeedback: 0.58,
    cameraFovOffset: 1.1,
    bossPresence: 0.06,
    music: { ambient: 0.72, pressure: 0.88, collapse: 0 },
  },
  // Collapse: structural failure, fractured spacing, readable safe path.
  collapse: {
    environmentDensity: 0.74,
    threadActivity: 0.86,
    architectureInstability: 0.88,
    lightingReactivity: 0.84,
    speedFeedback: 0.95,
    cameraFovOffset: 2.0,
    bossPresence: 1,
    music: { ambient: 0.42, pressure: 0.68, collapse: 1 },
  },
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

function round(value: number, digits = 3): number {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

function smoothstep(value: number): number {
  const clamped = clamp01(value)
  return clamped * clamped * (3 - 2 * clamped)
}

function lerp(start: number, end: number, progress: number): number {
  return start + (end - start) * progress
}

function lerpVisual(
  from: RunPhaseVisualProfile,
  to: RunPhaseVisualProfile,
  progress: number,
): RunPhaseVisualProfile {
  const mix = smoothstep(progress)
  return {
    environmentDensity: round(lerp(from.environmentDensity, to.environmentDensity, mix)),
    threadActivity: round(lerp(from.threadActivity, to.threadActivity, mix)),
    architectureInstability: round(lerp(from.architectureInstability, to.architectureInstability, mix)),
    lightingReactivity: round(lerp(from.lightingReactivity, to.lightingReactivity, mix)),
    speedFeedback: round(lerp(from.speedFeedback, to.speedFeedback, mix)),
    cameraFovOffset: round(lerp(from.cameraFovOffset, to.cameraFovOffset, mix)),
    bossPresence: round(lerp(from.bossPresence, to.bossPresence, mix)),
    music: {
      ambient: round(lerp(from.music.ambient, to.music.ambient, mix)),
      pressure: round(lerp(from.music.pressure, to.music.pressure, mix)),
      collapse: round(lerp(from.music.collapse, to.music.collapse, mix)),
    },
  }
}

function resolveOptions(options: RunPhaseOptions): Required<RunPhaseOptions> {
  return {
    calmEndDistance: Math.max(150, options.calmEndDistance ?? DEFAULT_OPTIONS.calmEndDistance),
    pressureEndDistance: Math.max(330, options.pressureEndDistance ?? DEFAULT_OPTIONS.pressureEndDistance),
    bossStartDistance: Math.max(560, options.bossStartDistance ?? DEFAULT_OPTIONS.bossStartDistance),
    boundaryJitter: Math.max(0, Math.min(24, options.boundaryJitter ?? DEFAULT_OPTIONS.boundaryJitter)),
    transitionDistance: Math.max(12, Math.min(42, options.transitionDistance ?? DEFAULT_OPTIONS.transitionDistance)),
  }
}

/** Builds stable daily phase boundaries. No wall-clock state is consulted. */
export function createRunPhasePlan(
  seed: string | number,
  options: RunPhaseOptions = {},
): RunPhasePlan {
  const resolved = resolveOptions(options)
  const seedText = String(seed)
  let rngState = hashSeed(`${seedText}:run-phases:v1`)
  const sampleOffset = (): number => {
    const sample = nextRandom(rngState)
    rngState = sample.state
    return (sample.value * 2 - 1) * resolved.boundaryJitter
  }

  const calmEndDistance = round(resolved.calmEndDistance + sampleOffset())
  const pressureEndDistance = round(Math.max(
    calmEndDistance + 170,
    resolved.pressureEndDistance + sampleOffset(),
  ))
  const bossStartDistance = round(Math.max(
    pressureEndDistance + 190,
    resolved.bossStartDistance + sampleOffset(),
  ))

  const makePhase = (
    id: RunPhaseId,
    index: 0 | 1 | 2,
    startDistance: number,
    endDistance: number,
  ): RunPhaseDescriptor => ({
    id,
    label: PHASE_LABELS[id],
    index,
    startDistance,
    endDistance,
    musicLayer: PHASE_MUSIC[id],
    visual: PHASE_VISUAL_PROFILES[id],
  })

  return {
    seed: seedText,
    phases: [
      makePhase('calm', 0, 0, calmEndDistance),
      makePhase('pressure', 1, calmEndDistance, pressureEndDistance),
      makePhase('collapse', 2, pressureEndDistance, bossStartDistance),
    ],
    calmEndDistance,
    pressureEndDistance,
    bossStartDistance,
    transitionDistance: resolved.transitionDistance,
  }
}

export function getRunPhaseAtDistance(plan: RunPhasePlan, distance: number): RunPhaseDescriptor {
  const normalizedDistance = Number.isFinite(distance) ? Math.max(0, distance) : 0
  if (normalizedDistance < plan.calmEndDistance) return plan.phases[0]
  if (normalizedDistance < plan.pressureEndDistance) return plan.phases[1]
  return plan.phases[2]
}

/**
 * Returns authored render/audio values and a short blend near each boundary.
 * The phase identity switches only at its deterministic distance boundary.
 */
export function getRunPhaseSnapshot(plan: RunPhasePlan, distance: number): RunPhaseSnapshot {
  const normalizedDistance = Number.isFinite(distance) ? Math.max(0, distance) : 0
  const phase = getRunPhaseAtDistance(plan, normalizedDistance)
  const phaseLength = Math.max(1, phase.endDistance - phase.startDistance)
  const phaseProgress = clamp01((normalizedDistance - phase.startDistance) / phaseLength)
  const next = plan.phases[phase.index + 1]
  const transitionStart = phase.endDistance - plan.transitionDistance
  const transitionProgress = next === undefined
    ? 0
    : clamp01((normalizedDistance - transitionStart) / plan.transitionDistance)
  const visual = next === undefined
    ? {
        ...phase.visual,
        bossPresence: round(Math.max(
          phase.visual.bossPresence * phaseProgress,
          smoothstep((phaseProgress - 0.35) / 0.65),
        )),
      }
    : lerpVisual(phase.visual, next.visual, transitionProgress)

  return {
    phase: phase.id,
    label: phase.label,
    index: phase.index,
    phaseProgress: round(phaseProgress),
    transitionProgress: round(transitionProgress),
    distanceToNextPhase: round(Math.max(0, phase.endDistance - normalizedDistance)),
    distanceToBoss: round(Math.max(0, plan.bossStartDistance - normalizedDistance)),
    bossReady: normalizedDistance >= plan.bossStartDistance,
    musicLayer: phase.musicLayer,
    visual,
  }
}

export function validateRunPhasePlan(plan: RunPhasePlan): string[] {
  const problems: string[] = []
  if (plan.phases.length !== 3) problems.push('plan must contain exactly three phases')
  if (plan.phases.map((phase) => phase.id).join(',') !== RUN_PHASE_IDS.join(',')) {
    problems.push('phase order must be calm, pressure, collapse')
  }

  let previousEnd = 0
  for (const phase of plan.phases) {
    if (!Number.isFinite(phase.startDistance) || !Number.isFinite(phase.endDistance)) {
      problems.push(`${phase.id} has a non-finite boundary`)
    }
    if (phase.startDistance !== previousEnd) problems.push(`${phase.id} does not meet the previous phase`)
    if (phase.endDistance <= phase.startDistance) problems.push(`${phase.id} has no positive distance`)
    previousEnd = phase.endDistance
  }
  if (plan.pressureEndDistance - plan.calmEndDistance < 170) {
    problems.push('pressure phase is shorter than the authored minimum')
  }
  if (plan.bossStartDistance - plan.pressureEndDistance < 190) {
    problems.push('collapse phase is shorter than the authored minimum')
  }
  if (plan.bossStartDistance !== plan.phases[2].endDistance) {
    problems.push('boss boundary does not end the collapse phase')
  }
  if (plan.transitionDistance <= 0) problems.push('transition distance must be positive')
  return problems
}
