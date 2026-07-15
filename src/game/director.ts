import type { ActiveTheme } from '../domain/dailyRun'

/**
 * Deterministic, renderer-agnostic obstacle planning for ThreadRunner.
 *
 * Distances are measured along the run. `encounterDistance` is where the
 * obstacle reaches the player, while `spawnAtDistance` and
 * `telegraphAtDistance` tell the integration when to create and warn for it.
 * The module has no browser or Three.js dependencies and every state advance
 * returns a new serializable state.
 */

export const HAZARD_KINDS = [
  'yarn_ball',
  'cat_pounce',
  'laser_sweep',
  'reply_wall',
  'argument_burst',
  'thread_split',
  'watching_eye',
  'gravity_distortion',
  'orbiting_shards',
] as const

export type HazardKind = (typeof HAZARD_KINDS)[number]
export type HazardTheme = 'cats' | 'drama' | 'alien'
export type Lane = 0 | 1 | 2
export type DifficultyTier = 'intro' | 'flow' | 'pressure' | 'surge'
export type DirectorPhase = 'opening' | 'build' | 'peak' | 'recovery'
export type HazardResponse =
  | 'change_lane'
  | 'jump_or_change_lane'
  | 'choose_open_lane'
  | 'time_the_opening'

export const ALL_LANES: readonly Lane[] = [0, 1, 2]

export interface TelegraphDescriptor {
  /** Seconds between the authored warning cue and contact with the player. */
  leadSeconds: number
  /** Distance equivalent of `leadSeconds` at the tier's nominal speed. */
  leadDistance: number
  cue:
    | 'wobble_then_shift'
    | 'eyes_flash_then_pounce'
    | 'warning_line_then_sweep'
    | 'reply_blocks_unlock'
    | 'bubble_inhale_then_burst'
    | 'center_crack_then_split'
    | 'iris_charge_then_fire'
    | 'space_warp_ripple'
    | 'shards_align_then_open'
  /** Stable key for a later audio bank. Every hazard has its own cue. */
  soundCue: `${HazardKind}_warning`
}

export type HazardMotion =
  | {
      type: 'roll_lane_change'
      fromLane: Lane
      toLane: Lane
      anticipationSeconds: number
      laneChangeProgress: number
      rotationsPerSecond: number
    }
  | {
      type: 'crouch_pounce'
      fromLane: Lane
      landingLane: Lane
      crouchSeconds: number
      eyeFlashSeconds: number
      airborneSeconds: number
    }
  | {
      type: 'laser_sweep'
      direction: -1 | 1
      warningLineSeconds: number
      sweepSeconds: number
      jumpClearance: number
    }
  | {
      type: 'reply_wall_open'
      openingLane: Lane
      unlockSeconds: number
      snapSeconds: number
    }
  | {
      type: 'argument_expand'
      originLane: Lane
      warningPulses: number
      expansionSeconds: number
      holdSeconds: number
    }
  | {
      type: 'thread_split'
      leftBlockLane: Lane
      rightBlockLane: Lane
      openingLane: Lane
      splitSeconds: number
    }
  | {
      type: 'watching_eye'
      targetLane: Lane
      pulseCount: number
      chargeSeconds: number
      zoneSeconds: number
    }
  | {
      type: 'gravity_distortion'
      pullTowardLane: Lane
      gravityScale: number
      warningRipples: number
      effectSeconds: number
    }
  | {
      type: 'orbiting_shards'
      openingLane: Lane
      shardCount: number
      rotationsPerSecond: number
      openingSeconds: number
    }

export interface HazardSpawnDescriptor {
  id: string
  kind: HazardKind
  theme: HazardTheme
  tier: DifficultyTier
  phase: Exclude<DirectorPhase, 'recovery'>
  encounterIndex: number
  slot: number
  primaryLane: Lane
  /** Lanes occupied during the dangerous part of this encounter. */
  blockedLanes: readonly Lane[]
  /** Clear lanes for this hazard. A whole beat always has at least one. */
  safeLanes: readonly Lane[]
  response: HazardResponse
  /** Run distance at which the object should be added at the far spawn point. */
  spawnAtDistance: number
  /** Run distance at which its warning animation/audio begins. */
  telegraphAtDistance: number
  /** Run distance at which it reaches the player's collision plane. */
  encounterDistance: number
  telegraph: TelegraphDescriptor
  activeSeconds: number
  recoverySeconds: number
  motion: HazardMotion
}

export interface DirectorBeat {
  id: string
  index: number
  phase: DirectorPhase
  tier: DifficultyTier
  encounterDistance: number
  /** Recommended distance before the following beat. */
  spacingAfter: number
  /** Clear path across every hazard in this beat. */
  safeLanes: readonly Lane[]
  /** Lane where Echoes or a reward can reinforce the intended route. */
  rewardLane: Lane
  /** Zero for recovery beats, one normally, two only in controlled peaks. */
  hazards: readonly HazardSpawnDescriptor[]
  intensity: number
}

export interface DirectorOptions {
  /** No hazard can reach the player before this run distance. */
  safeOpeningDistance?: number
  /** First beats stay single, slow, and generously telegraphed. */
  openingBeats?: number
  /** Hazard beats between recovery beats. */
  recoveryEvery?: number
  /** Base speed used only to convert warning seconds to run distance. */
  nominalSpeed?: number
  /** Community winner biases an existing hazard family without changing fairness rules. */
  activeTheme?: ActiveTheme
}

export interface DirectorConfig {
  safeOpeningDistance: number
  openingBeats: number
  recoveryEvery: number
  nominalSpeed: number
  activeTheme: ActiveTheme
}

export interface DirectorState {
  seed: string
  rngState: number
  beatIndex: number
  hazardCursor: number
  nextEncounterDistance: number
  lastSafeLane: Lane
  lastKind: HazardKind | null
  kindBag: readonly HazardKind[]
  kindBagCursor: number
  config: DirectorConfig
}

export interface DirectorAdvance {
  beat: DirectorBeat
  state: DirectorState
}

export interface DifficultySettings {
  name: DifficultyTier
  /** Distance after the safe opening at which this tier begins. */
  minDistance: number
  nominalSpeed: number
  minSpacing: number
  maxSpacing: number
  telegraphAdjustment: number
  peakComboChance: number
  maxHazards: 1 | 2
}

export const DIFFICULTY_TIERS: readonly DifficultySettings[] = [
  {
    name: 'intro', minDistance: 0, nominalSpeed: 12.8,
    minSpacing: 15.5, maxSpacing: 18.5, telegraphAdjustment: 0.16,
    peakComboChance: 0, maxHazards: 1,
  },
  {
    name: 'flow', minDistance: 105, nominalSpeed: 14.4,
    minSpacing: 13.2, maxSpacing: 16.2, telegraphAdjustment: 0.08,
    peakComboChance: 0, maxHazards: 1,
  },
  {
    name: 'pressure', minDistance: 255, nominalSpeed: 16.1,
    minSpacing: 11.4, maxSpacing: 14.1, telegraphAdjustment: 0,
    peakComboChance: 0.32, maxHazards: 2,
  },
  {
    name: 'surge', minDistance: 470, nominalSpeed: 17.8,
    minSpacing: 10.2, maxSpacing: 12.8, telegraphAdjustment: -0.05,
    peakComboChance: 0.46, maxHazards: 2,
  },
]

type HazardMeta = {
  theme: HazardTheme
  baseTelegraphSeconds: number
  activeSeconds: number
  recoverySeconds: number
  response: HazardResponse
  cue: TelegraphDescriptor['cue']
}

const HAZARD_META: Record<HazardKind, HazardMeta> = {
  yarn_ball: {
    theme: 'cats', baseTelegraphSeconds: 0.78, activeSeconds: 1.05,
    recoverySeconds: 0.42, response: 'change_lane', cue: 'wobble_then_shift',
  },
  cat_pounce: {
    theme: 'cats', baseTelegraphSeconds: 0.9, activeSeconds: 0.82,
    recoverySeconds: 0.5, response: 'change_lane', cue: 'eyes_flash_then_pounce',
  },
  laser_sweep: {
    theme: 'cats', baseTelegraphSeconds: 1.06, activeSeconds: 0.92,
    recoverySeconds: 0.5, response: 'jump_or_change_lane', cue: 'warning_line_then_sweep',
  },
  reply_wall: {
    theme: 'drama', baseTelegraphSeconds: 0.96, activeSeconds: 1.18,
    recoverySeconds: 0.56, response: 'choose_open_lane', cue: 'reply_blocks_unlock',
  },
  argument_burst: {
    theme: 'drama', baseTelegraphSeconds: 0.94, activeSeconds: 1.08,
    recoverySeconds: 0.52, response: 'change_lane', cue: 'bubble_inhale_then_burst',
  },
  thread_split: {
    theme: 'drama', baseTelegraphSeconds: 1, activeSeconds: 1.14,
    recoverySeconds: 0.56, response: 'choose_open_lane', cue: 'center_crack_then_split',
  },
  watching_eye: {
    theme: 'alien', baseTelegraphSeconds: 0.92, activeSeconds: 1.05,
    recoverySeconds: 0.52, response: 'change_lane', cue: 'iris_charge_then_fire',
  },
  gravity_distortion: {
    theme: 'alien', baseTelegraphSeconds: 1.12, activeSeconds: 1.32,
    recoverySeconds: 0.62, response: 'choose_open_lane', cue: 'space_warp_ripple',
  },
  orbiting_shards: {
    theme: 'alien', baseTelegraphSeconds: 1.02, activeSeconds: 1.22,
    recoverySeconds: 0.58, response: 'time_the_opening', cue: 'shards_align_then_open',
  },
}

function hazardThemeFor(activeTheme: ActiveTheme): HazardTheme | null {
  if (activeTheme === 'curse_cats') return 'cats'
  if (activeTheme === 'trap_drama') return 'drama'
  if (activeTheme === 'mutate_alien') return 'alien'
  return null
}

function hazardBagFor(activeTheme: ActiveTheme): HazardKind[] {
  const biasedTheme = hazardThemeFor(activeTheme)
  if (!biasedTheme) return [...HAZARD_KINDS]
  const matching = HAZARD_KINDS.filter((kind) => HAZARD_META[kind].theme === biasedTheme)
  return [...HAZARD_KINDS, ...matching, ...matching]
}

const DEFAULT_CONFIG: DirectorConfig = {
  safeOpeningDistance: 38,
  openingBeats: 3,
  recoveryEvery: 5,
  nominalSpeed: 12.8,
  activeTheme: 'curse_cats',
}

/**
 * The demo-facing opening teaches one vocabulary at a time before the seeded
 * bag takes over: physical Cat movement, a readable Drama opening, then Alien
 * timing. Lanes and later ordering remain seed-driven.
 */
const AUTHORED_OPENING_KINDS: readonly HazardKind[] = [
  'yarn_ball',
  'cat_pounce',
  'laser_sweep',
  'reply_wall',
  'watching_eye',
]

const UINT32_RANGE = 0x1_0000_0000

/** Stable string/number seed hashing (FNV-1a with a final avalanche). */
export function hashSeed(seed: string | number): number {
  const text = String(seed)
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x7feb352d)
  hash ^= hash >>> 15
  hash = Math.imul(hash, 0x846ca68b)
  hash ^= hash >>> 16
  return hash >>> 0 || 0x6d2b79f5
}

export interface RandomSample {
  value: number
  state: number
}

/** One pure Mulberry32 step. Persist `state` to continue the sequence. */
export function nextRandom(state: number): RandomSample {
  const nextState = (state + 0x6d2b79f5) >>> 0
  let value = nextState
  value = Math.imul(value ^ (value >>> 15), value | 1)
  value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
  return {
    value: ((value ^ (value >>> 14)) >>> 0) / UINT32_RANGE,
    state: nextState,
  }
}

type RandomCursor = { state: number }

function random(cursor: RandomCursor): number {
  const sample = nextRandom(cursor.state)
  cursor.state = sample.state
  return sample.value
}

function randomInt(cursor: RandomCursor, maxExclusive: number): number {
  return Math.floor(random(cursor) * maxExclusive)
}

function choose<T>(cursor: RandomCursor, values: readonly T[]): T {
  const selected = values[randomInt(cursor, values.length)]
  if (selected === undefined) throw new Error('Cannot choose from an empty list')
  return selected
}

function shuffle<T>(cursor: RandomCursor, values: readonly T[]): T[] {
  const shuffled = [...values]
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(cursor, index + 1)
    const value = shuffled[index]
    shuffled[index] = shuffled[swapIndex] as T
    shuffled[swapIndex] = value as T
  }
  return shuffled
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round(value: number, digits = 3): number {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

function lanesExcept(excluded: Lane): Lane[] {
  return ALL_LANES.filter((lane) => lane !== excluded)
}

function clearLanes(blocked: readonly Lane[]): Lane[] {
  const blockedSet = new Set<Lane>(blocked)
  return ALL_LANES.filter((lane) => !blockedSet.has(lane))
}

function uniqueLanes(lanes: readonly Lane[]): Lane[] {
  return [...new Set<Lane>(lanes)].sort((a, b) => a - b)
}

function resolveConfig(options: DirectorOptions = {}): DirectorConfig {
  return {
    safeOpeningDistance: Math.max(24, options.safeOpeningDistance ?? DEFAULT_CONFIG.safeOpeningDistance),
    openingBeats: Math.max(1, Math.floor(options.openingBeats ?? DEFAULT_CONFIG.openingBeats)),
    recoveryEvery: Math.max(3, Math.floor(options.recoveryEvery ?? DEFAULT_CONFIG.recoveryEvery)),
    nominalSpeed: Math.max(8, options.nominalSpeed ?? DEFAULT_CONFIG.nominalSpeed),
    activeTheme: options.activeTheme ?? 'curse_cats',
  }
}

function difficultyAt(distance: number, config: DirectorConfig): DifficultySettings {
  const progressDistance = Math.max(0, distance - config.safeOpeningDistance)
  let result = DIFFICULTY_TIERS[0] as DifficultySettings
  for (const tier of DIFFICULTY_TIERS) {
    if (progressDistance >= tier.minDistance) result = tier
  }
  return {
    ...result,
    nominalSpeed: result.nominalSpeed * (config.nominalSpeed / DEFAULT_CONFIG.nominalSpeed),
  }
}

function phaseAt(beatIndex: number, config: DirectorConfig): DirectorPhase {
  if (beatIndex < config.openingBeats) return 'opening'
  const cycleLength = config.recoveryEvery + 1
  const cyclePosition = (beatIndex - config.openingBeats) % cycleLength
  if (cyclePosition === config.recoveryEvery) return 'recovery'
  if (cyclePosition >= config.recoveryEvery - 2) return 'peak'
  return 'build'
}

function chooseSafeLane(cursor: RandomCursor, previous: Lane, phase: DirectorPhase): Lane {
  if (phase === 'opening' && random(cursor) < 0.62) return previous
  if (random(cursor) < 0.38) return previous

  // Never demand a direct outer-lane-to-outer-lane cut on consecutive beats.
  const candidates = ALL_LANES.filter((lane) => Math.abs(lane - previous) <= 1)
  return choose(cursor, candidates)
}

function blockedLanesFor(
  kind: HazardKind,
  safeLane: Lane,
  tier: DifficultySettings,
  cursor: RandomCursor,
): Lane[] {
  const candidates = lanesExcept(safeLane)
  const oneLane = (): Lane[] => [choose(cursor, candidates)]

  switch (kind) {
    case 'yarn_ball':
    case 'cat_pounce':
    case 'reply_wall':
    case 'thread_split':
    case 'orbiting_shards':
      return candidates
    case 'laser_sweep':
      return tier.name === 'intro' || random(cursor) < 0.42 ? oneLane() : candidates
    case 'argument_burst':
      return tier.name === 'intro' || random(cursor) < 0.58 ? oneLane() : candidates
    case 'watching_eye':
      return oneLane()
    case 'gravity_distortion':
      return tier.name === 'intro' || tier.name === 'flow' ? oneLane() : candidates
  }
}

function motionFor(
  kind: HazardKind,
  blockedLanes: readonly Lane[],
  safeLane: Lane,
  tier: DifficultySettings,
  cursor: RandomCursor,
): HazardMotion {
  const first = blockedLanes[0] ?? lanesExcept(safeLane)[0] ?? 1
  const second = blockedLanes[1] ?? lanesExcept(first)[0] ?? 1

  switch (kind) {
    case 'yarn_ball':
      return {
        type: 'roll_lane_change', fromLane: first, toLane: second,
        anticipationSeconds: 0.46, laneChangeProgress: round(0.48 + random(cursor) * 0.12),
        rotationsPerSecond: round(2.2 + random(cursor) * 0.8),
      }
    case 'cat_pounce':
      return {
        type: 'crouch_pounce', fromLane: first, landingLane: second,
        crouchSeconds: 0.5, eyeFlashSeconds: 0.22,
        airborneSeconds: round(0.42 + random(cursor) * 0.08),
      }
    case 'laser_sweep':
      return {
        type: 'laser_sweep', direction: random(cursor) < 0.5 ? -1 : 1,
        warningLineSeconds: 0.54, sweepSeconds: tier.name === 'surge' ? 0.56 : 0.68,
        jumpClearance: 0.9,
      }
    case 'reply_wall':
      return {
        type: 'reply_wall_open', openingLane: safeLane,
        unlockSeconds: 0.52, snapSeconds: 0.24,
      }
    case 'argument_burst':
      return {
        type: 'argument_expand', originLane: first,
        warningPulses: tier.name === 'intro' ? 3 : 2,
        expansionSeconds: 0.38, holdSeconds: 0.5,
      }
    case 'thread_split':
      return {
        type: 'thread_split', leftBlockLane: first, rightBlockLane: second,
        openingLane: safeLane, splitSeconds: 0.44,
      }
    case 'watching_eye':
      return {
        type: 'watching_eye', targetLane: first,
        pulseCount: tier.name === 'surge' ? 2 : 3,
        chargeSeconds: 0.56, zoneSeconds: 0.54,
      }
    case 'gravity_distortion':
      return {
        type: 'gravity_distortion', pullTowardLane: first,
        gravityScale: tier.name === 'surge' ? 0.68 : 0.76,
        warningRipples: 3, effectSeconds: 1.15,
      }
    case 'orbiting_shards':
      return {
        type: 'orbiting_shards', openingLane: safeLane,
        shardCount: tier.name === 'intro' ? 4 : 6,
        rotationsPerSecond: round(0.62 + random(cursor) * 0.14),
        openingSeconds: 0.46,
      }
  }
}

function createHazard(
  kind: HazardKind,
  beatIndex: number,
  hazardIndex: number,
  slot: number,
  phase: Exclude<DirectorPhase, 'recovery'>,
  tier: DifficultySettings,
  safeLane: Lane,
  baseEncounterDistance: number,
  cursor: RandomCursor,
): HazardSpawnDescriptor {
  const meta = HAZARD_META[kind]
  const blockedLanes = uniqueLanes(blockedLanesFor(kind, safeLane, tier, cursor))
  const hazardSafeLanes = clearLanes(blockedLanes)
  const slotDelaySeconds = slot === 0 ? 0 : round(0.3 + random(cursor) * 0.12)
  const nominalSpeed = tier.nominalSpeed
  const encounterDistance = baseEncounterDistance + slotDelaySeconds * nominalSpeed
  const telegraphSeconds = clamp(
    meta.baseTelegraphSeconds + tier.telegraphAdjustment + (random(cursor) - 0.5) * 0.06,
    0.68,
    1.28,
  )
  const leadDistance = telegraphSeconds * nominalSpeed
  const telegraphAtDistance = encounterDistance - leadDistance
  const approachDistance = Math.max(30, leadDistance + 12)
  const spawnAtDistance = Math.max(0, Math.min(telegraphAtDistance - 5, encounterDistance - approachDistance))

  return {
    id: `hazard-${beatIndex}-${slot}-${hazardIndex}`,
    kind,
    theme: meta.theme,
    tier: tier.name,
    phase,
    encounterIndex: beatIndex,
    slot,
    primaryLane: blockedLanes[0] ?? safeLane,
    blockedLanes,
    safeLanes: hazardSafeLanes,
    response: meta.response,
    spawnAtDistance: round(spawnAtDistance),
    telegraphAtDistance: round(telegraphAtDistance),
    encounterDistance: round(encounterDistance),
    telegraph: {
      leadSeconds: round(telegraphSeconds),
      leadDistance: round(leadDistance),
      cue: meta.cue,
      soundCue: `${kind}_warning`,
    },
    activeSeconds: meta.activeSeconds,
    recoverySeconds: meta.recoverySeconds,
    motion: motionFor(kind, blockedLanes, safeLane, tier, cursor),
  }
}

function calculateIntensity(
  tier: DifficultySettings,
  phase: DirectorPhase,
  hazardCount: number,
): number {
  const tierBase: Record<DifficultyTier, number> = {
    intro: 0.2,
    flow: 0.42,
    pressure: 0.65,
    surge: 0.82,
  }
  if (phase === 'recovery') return round(tierBase[tier.name] * 0.22)
  const phaseBoost = phase === 'peak' ? 0.1 : phase === 'opening' ? -0.06 : 0
  return round(clamp(tierBase[tier.name] + phaseBoost + (hazardCount - 1) * 0.09, 0, 1))
}

export function createDirectorState(
  seed: string | number,
  options: DirectorOptions = {},
): DirectorState {
  const config = resolveConfig(options)
  const seedText = String(seed)
  const cursor: RandomCursor = { state: hashSeed(seedText) }
  const kindBag = shuffle(cursor, hazardBagFor(config.activeTheme))
  return {
    seed: seedText,
    rngState: cursor.state,
    beatIndex: 0,
    hazardCursor: 0,
    nextEncounterDistance: config.safeOpeningDistance,
    lastSafeLane: 1,
    lastKind: null,
    kindBag,
    kindBagCursor: 0,
    config,
  }
}

/**
 * Produces one beat and the next immutable state. Calling it with the same
 * input state always produces an identical result.
 */
export function nextDirectorBeat(state: DirectorState): DirectorAdvance {
  const cursor: RandomCursor = { state: state.rngState }
  let kindBag = [...state.kindBag]
  let kindBagCursor = state.kindBagCursor
  let lastKind = state.lastKind
  let hazardCursor = state.hazardCursor

  const consumeKind = (): HazardKind => {
    if (kindBagCursor >= kindBag.length) {
      kindBag = shuffle(cursor, hazardBagFor(state.config.activeTheme))
      if (lastKind !== null && kindBag[0] === lastKind && kindBag.length > 1) {
        const first = kindBag[0] as HazardKind
        kindBag[0] = kindBag[1] as HazardKind
        kindBag[1] = first
      }
      kindBagCursor = 0
    }
    const kind = kindBag[kindBagCursor]
    if (kind === undefined) throw new Error('Hazard bag unexpectedly empty')
    kindBagCursor += 1
    lastKind = kind
    return kind
  }

  const tier = difficultyAt(state.nextEncounterDistance, state.config)
  const phase = phaseAt(state.beatIndex, state.config)
  let commonSafeLane = chooseSafeLane(cursor, state.lastSafeLane, phase)
  const hazards: HazardSpawnDescriptor[] = []

  if (phase !== 'recovery') {
    const previousKind = lastKind
    let bagKind = consumeKind()
    if (state.beatIndex >= AUTHORED_OPENING_KINDS.length && bagKind === previousKind) {
      bagKind = consumeKind()
    }
    const primaryKind = AUTHORED_OPENING_KINDS[state.beatIndex] ?? bagKind
    lastKind = primaryKind
    // Moving lane-to-lane hazards need two adjacent danger lanes; keeping an
    // outer lane clear prevents their interpolation from crossing the safe path.
    if ((primaryKind === 'yarn_ball' || primaryKind === 'cat_pounce') && commonSafeLane === 1) {
      commonSafeLane = state.lastSafeLane === 2 ? 2 : state.lastSafeLane === 0 ? 0 : choose(cursor, [0, 2])
    }
    hazards.push(createHazard(
      primaryKind,
      state.beatIndex,
      hazardCursor,
      0,
      phase,
      tier,
      commonSafeLane,
      state.nextEncounterDistance,
      cursor,
    ))
    hazardCursor += 1

    const shouldCombo = phase === 'peak'
      && tier.maxHazards === 2
      && random(cursor) < tier.peakComboChance
    if (shouldCombo) {
      // Primary kinds come from the nine-hazard shuffle bag. Peak support is
      // selected independently so it cannot consume or hide a primary variant.
      const supportChoices = HAZARD_KINDS.filter((kind) => (
        kind !== primaryKind
        && (commonSafeLane !== 1 || (kind !== 'yarn_ball' && kind !== 'cat_pounce'))
      ))
      const supportKind = choose(cursor, supportChoices)
      hazards.push(createHazard(
        supportKind,
        state.beatIndex,
        hazardCursor,
        1,
        phase,
        tier,
        commonSafeLane,
        state.nextEncounterDistance,
        cursor,
      ))
      hazardCursor += 1
    }
  }

  const unionBlocked = uniqueLanes(hazards.flatMap((hazard) => hazard.blockedLanes))
  const beatSafeLanes = hazards.length === 0 ? [...ALL_LANES] : clearLanes(unionBlocked)
  const baseSpacing = tier.minSpacing + random(cursor) * (tier.maxSpacing - tier.minSpacing)
  const spacingMultiplier = phase === 'recovery'
    ? 1.68
    : phase === 'opening'
      ? 1.16
      : phase === 'peak'
        ? 0.94
        : 1
  const spacingAfter = round(baseSpacing * spacingMultiplier)

  const beat: DirectorBeat = {
    id: `beat-${state.beatIndex}`,
    index: state.beatIndex,
    phase,
    tier: tier.name,
    encounterDistance: round(state.nextEncounterDistance),
    spacingAfter,
    safeLanes: beatSafeLanes,
    rewardLane: phase === 'recovery' ? state.lastSafeLane : commonSafeLane,
    hazards,
    intensity: calculateIntensity(tier, phase, hazards.length),
  }

  const problems = validateDirectorBeat(beat)
  if (problems.length > 0) {
    throw new Error(`Generated unfair director beat ${beat.id}: ${problems.join('; ')}`)
  }

  return {
    beat,
    state: {
      ...state,
      rngState: cursor.state,
      beatIndex: state.beatIndex + 1,
      hazardCursor,
      nextEncounterDistance: round(state.nextEncounterDistance + spacingAfter),
      lastSafeLane: phase === 'recovery' ? state.lastSafeLane : commonSafeLane,
      lastKind,
      kindBag,
      kindBagCursor,
    },
  }
}

export function generateDirectorPlan(
  seed: string | number,
  beatCount: number,
  options: DirectorOptions = {},
): DirectorBeat[] {
  let state = createDirectorState(seed, options)
  const beats: DirectorBeat[] = []
  for (let index = 0; index < Math.max(0, Math.floor(beatCount)); index += 1) {
    const advance = nextDirectorBeat(state)
    beats.push(advance.beat)
    state = advance.state
  }
  return beats
}

/** Flat, spawn-time-sorted descriptors for integrations that do not need beats. */
export function flattenHazardSpawns(beats: readonly DirectorBeat[]): HazardSpawnDescriptor[] {
  return beats
    .flatMap((beat) => beat.hazards)
    .sort((left, right) => left.spawnAtDistance - right.spawnAtDistance || left.id.localeCompare(right.id))
}

export function validateDirectorBeat(beat: DirectorBeat): string[] {
  const problems: string[] = []
  const ids = new Set<string>()

  if (beat.phase === 'recovery' && beat.hazards.length !== 0) {
    problems.push('recovery beat contains hazards')
  }
  if (beat.phase !== 'recovery' && beat.hazards.length === 0) {
    problems.push('active beat has no hazards')
  }
  if (beat.hazards.length > 2) problems.push('beat exceeds the two-hazard readability limit')

  for (const hazard of beat.hazards) {
    if (ids.has(hazard.id)) problems.push(`duplicate hazard id ${hazard.id}`)
    ids.add(hazard.id)
    if (hazard.blockedLanes.length === 0) problems.push(`${hazard.id} blocks no lane`)
    if (uniqueLanes(hazard.blockedLanes).length !== hazard.blockedLanes.length) {
      problems.push(`${hazard.id} repeats a blocked lane`)
    }
    if (hazard.spawnAtDistance > hazard.telegraphAtDistance) {
      problems.push(`${hazard.id} spawns after its telegraph begins`)
    }
    if (hazard.telegraphAtDistance >= hazard.encounterDistance) {
      problems.push(`${hazard.id} has no telegraph lead`)
    }
    const expectedSafe = clearLanes(hazard.blockedLanes)
    if (expectedSafe.join(',') !== uniqueLanes(hazard.safeLanes).join(',')) {
      problems.push(`${hazard.id} safe-lane descriptor is inconsistent`)
    }
    if (
      (hazard.motion.type === 'roll_lane_change' || hazard.motion.type === 'crouch_pounce')
      && Math.abs(hazard.motion.fromLane - (
        hazard.motion.type === 'roll_lane_change'
          ? hazard.motion.toLane
          : hazard.motion.landingLane
      )) === 2
      && hazard.safeLanes.includes(1)
    ) {
      problems.push(`${hazard.id} crosses its declared center safe lane`)
    }
  }

  const unionBlocked = uniqueLanes(beat.hazards.flatMap((hazard) => hazard.blockedLanes))
  const expectedBeatSafe = beat.hazards.length === 0 ? [...ALL_LANES] : clearLanes(unionBlocked)
  if (expectedBeatSafe.length === 0) problems.push('no lane stays safe across the beat')
  if (expectedBeatSafe.join(',') !== uniqueLanes(beat.safeLanes).join(',')) {
    problems.push('beat safe lanes do not match its hazards')
  }
  if (!beat.safeLanes.includes(beat.rewardLane)) {
    problems.push('reward lane is not safe')
  }

  return problems
}

export function validateDirectorPlan(
  beats: readonly DirectorBeat[],
  options: DirectorOptions = {},
): string[] {
  const config = resolveConfig(options)
  const problems: string[] = []
  let previousDistance = -Infinity

  for (const beat of beats) {
    for (const problem of validateDirectorBeat(beat)) {
      problems.push(`${beat.id}: ${problem}`)
    }
    if (beat.encounterDistance <= previousDistance) {
      problems.push(`${beat.id}: encounter distances are not increasing`)
    }
    previousDistance = beat.encounterDistance
    for (const hazard of beat.hazards) {
      if (hazard.encounterDistance < config.safeOpeningDistance) {
        problems.push(`${hazard.id}: violates the safe opening distance`)
      }
    }
  }

  return problems
}
