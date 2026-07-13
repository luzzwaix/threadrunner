import {
  ALL_LANES,
  hashSeed,
  nextRandom,
  type HazardKind,
  type Lane,
} from '../game/director'

export const BOSS_ATTACK_KINDS = ['gaze_sweep', 'thread_grab', 'collapse_pattern'] as const

export type BossAttackKind = (typeof BOSS_ATTACK_KINDS)[number]
export type BossEncounterStatus = 'running' | 'survived' | 'failed'
export type BossFrameStage =
  | 'intro'
  | 'telegraph'
  | 'attack'
  | 'recovery'
  | 'finale'
  | 'survived'
  | 'failed'
export type BossDangerSource = 'gaze' | 'thread_arm' | 'road_fracture' | 'support_hazard'

export interface BossLaneThreat {
  lane: Lane
  source: BossDangerSource
  jumpClearable: boolean
}

export interface BossDangerWindow {
  id: string
  attackKind: BossAttackKind
  startSeconds: number
  endSeconds: number
  blockedLanes: readonly Lane[]
  safeLanes: readonly Lane[]
  laneThreats: readonly BossLaneThreat[]
  /** Lanes that are dangerous on the ground but may be cleared by a jump. */
  jumpClearableLanes: readonly Lane[]
}

export interface BossAttackDescriptor {
  id: string
  kind: BossAttackKind
  order: 0 | 1 | 2
  startSeconds: number
  telegraphSeconds: number
  activeStartSeconds: number
  activeSeconds: number
  activeEndSeconds: number
  recoverySeconds: number
  endSeconds: number
  warningCue: 'gaze_charge' | 'thread_reach' | 'tunnel_crack'
  response: 'change_lane' | 'choose_open_lane' | 'lane_or_jump'
  windows: readonly BossDangerWindow[]
  safeRoute: readonly Lane[]
  /** Collapse reuses one normal hazard vocabulary without spawning a random combo. */
  supportHazardKind: HazardKind | null
}

export interface BossEncounterPlan {
  seed: string
  title: 'THE WATCHING THREAD'
  introSeconds: number
  attacks: readonly [BossAttackDescriptor, BossAttackDescriptor, BossAttackDescriptor]
  finaleStartSeconds: number
  finaleSeconds: number
  survivalAtSeconds: number
}

export interface BossEncounterState {
  elapsedSeconds: number
  status: BossEncounterStatus
  failedAtSeconds: number | null
}

export interface BossAdvanceOptions {
  playerDied?: boolean
}

export interface BossFrame {
  status: BossEncounterStatus
  stage: BossFrameStage
  elapsedSeconds: number
  encounterProgress: number
  secondsRemaining: number
  title: 'THE WATCHING THREAD' | 'THREAD SURVIVED' | 'THE RUN REMEMBERS' | null
  attack: BossAttackDescriptor | null
  attackProgress: number
  dangerWindow: BossDangerWindow | null
  safeLanes: readonly Lane[]
  blockedLanes: readonly Lane[]
}

type RandomCursor = { state: number }

function random(cursor: RandomCursor): number {
  const sample = nextRandom(cursor.state)
  cursor.state = sample.state
  return sample.value
}

function choose<T>(cursor: RandomCursor, values: readonly T[]): T {
  const selected = values[Math.floor(random(cursor) * values.length)]
  if (selected === undefined) throw new Error('Cannot choose from an empty boss pattern list')
  return selected
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

function round(value: number, digits = 3): number {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

function clearLanes(blockedLanes: readonly Lane[]): Lane[] {
  const blocked = new Set(blockedLanes)
  return ALL_LANES.filter((lane) => !blocked.has(lane))
}

function lanesWithinOne(lane: Lane): Lane[] {
  return ALL_LANES.filter((candidate) => Math.abs(candidate - lane) <= 1)
}

function makeWindow(
  attackKind: BossAttackKind,
  index: number,
  startSeconds: number,
  durationSeconds: number,
  safeLane: Lane,
  threats: readonly BossLaneThreat[],
): BossDangerWindow {
  const blockedLanes = threats.map((threat) => threat.lane).sort((left, right) => left - right)
  return {
    id: `${attackKind}-window-${index}`,
    attackKind,
    startSeconds: round(startSeconds),
    endSeconds: round(startSeconds + durationSeconds),
    blockedLanes,
    safeLanes: [safeLane],
    laneThreats: threats,
    jumpClearableLanes: threats.filter((threat) => threat.jumpClearable).map((threat) => threat.lane),
  }
}

function threatsForSafeLane(
  safeLane: Lane,
  source: BossDangerSource,
  jumpClearable = false,
): BossLaneThreat[] {
  return clearLanes([safeLane]).map((lane) => ({ lane, source, jumpClearable }))
}

function makeAttack(
  kind: BossAttackKind,
  order: 0 | 1 | 2,
  startSeconds: number,
  telegraphSeconds: number,
  activeSeconds: number,
  recoverySeconds: number,
  windows: readonly BossDangerWindow[],
  supportHazardKind: HazardKind | null = null,
): BossAttackDescriptor {
  const activeStartSeconds = round(startSeconds + telegraphSeconds)
  const activeEndSeconds = round(activeStartSeconds + activeSeconds)
  const warningCue: BossAttackDescriptor['warningCue'] = kind === 'gaze_sweep'
    ? 'gaze_charge'
    : kind === 'thread_grab'
      ? 'thread_reach'
      : 'tunnel_crack'
  const response: BossAttackDescriptor['response'] = kind === 'gaze_sweep'
    ? 'change_lane'
    : kind === 'thread_grab'
      ? 'choose_open_lane'
      : 'lane_or_jump'

  return {
    id: `boss-attack-${order}-${kind}`,
    kind,
    order,
    startSeconds: round(startSeconds),
    telegraphSeconds,
    activeStartSeconds,
    activeSeconds,
    activeEndSeconds,
    recoverySeconds,
    endSeconds: round(activeEndSeconds + recoverySeconds),
    warningCue,
    response,
    windows,
    safeRoute: windows.map((window) => window.safeLanes[0] as Lane),
    supportHazardKind,
  }
}

/**
 * Teaching-first boss plan (~16–18s).
 *
 * Global rule: CYAN = safe. Soft color = telegraph. Solid = active danger.
 * Each attack teaches ONE language with long telegraph + recovery.
 * No support hazards. Safe routes never require outer-to-outer cuts.
 */
export function createWatchingThreadBossPlan(seed: string | number): BossEncounterPlan {
  const seedText = String(seed)
  const cursor: RandomCursor = { state: hashSeed(`${seedText}:watching-thread:v2`) }
  const introSeconds = 2.6

  const TELEGRAPH = 1.25
  const WIN = 0.6
  const BETWEEN = 0.4
  const RECOVERY = 0.85

  // 1) Gaze Sweep — three slow beats teaching safe-lane reading.
  const gazeA: Lane = choose(cursor, ALL_LANES)
  const gazeB = choose(cursor, lanesWithinOne(gazeA))
  const gazeC = choose(cursor, lanesWithinOne(gazeB))
  const gazeStart = introSeconds
  const gazeActiveStart = gazeStart + TELEGRAPH
  const gazeRoute = [gazeA, gazeB, gazeC]
  const gazeWindows = gazeRoute.map((safeLane, index) => makeWindow(
    'gaze_sweep',
    index,
    gazeActiveStart + (WIN + BETWEEN) * index,
    WIN,
    safeLane,
    threatsForSafeLane(safeLane, 'gaze'),
  ))
  const gazeActive = WIN * 3 + BETWEEN * 2
  const gaze = makeAttack('gaze_sweep', 0, gazeStart, TELEGRAPH, gazeActive, RECOVERY, gazeWindows)

  // 2) Thread Grab — two clear beats on one low grab language.
  const grabSafe = choose(cursor, lanesWithinOne(gazeC))
  const grabStart = gaze.endSeconds
  const grabActiveStart = grabStart + TELEGRAPH
  const grabWindows = [0, 1].map((index) => makeWindow(
    'thread_grab',
    index,
    grabActiveStart + (WIN + 0.05 + BETWEEN) * index,
    WIN + 0.05,
    grabSafe,
    threatsForSafeLane(grabSafe, 'thread_arm'),
  ))
  const grabActive = (WIN + 0.05) * 2 + BETWEEN
  const grab = makeAttack('thread_grab', 1, grabStart, TELEGRAPH, grabActive, RECOVERY, grabWindows)

  // 3) Collapse — floor fractures only, no support hazard, two readable beats.
  const collapseA = choose(cursor, lanesWithinOne(grabSafe))
  const collapseB = choose(cursor, lanesWithinOne(collapseA))
  const collapseStart = grab.endSeconds
  const collapseActiveStart = collapseStart + TELEGRAPH
  const collapseWindows = [collapseA, collapseB].map((safeLane, index) => {
    const blocked = clearLanes([safeLane])
    return makeWindow(
      'collapse_pattern',
      index,
      collapseActiveStart + (WIN + 0.08 + BETWEEN) * index,
      WIN + 0.08,
      safeLane,
      blocked.map((lane) => ({ lane, source: 'road_fracture' as const, jumpClearable: false })),
    )
  })
  const collapseActive = (WIN + 0.08) * 2 + BETWEEN
  const collapse = makeAttack(
    'collapse_pattern',
    2,
    collapseStart,
    TELEGRAPH,
    collapseActive,
    RECOVERY + 0.1,
    collapseWindows,
    null,
  )

  const finaleStartSeconds = collapse.endSeconds
  const finaleSeconds = 1.7
  return {
    seed: seedText,
    title: 'THE WATCHING THREAD',
    introSeconds,
    attacks: [gaze, grab, collapse],
    finaleStartSeconds,
    finaleSeconds,
    survivalAtSeconds: round(finaleStartSeconds + finaleSeconds),
  }
}

export function createBossEncounterState(): BossEncounterState {
  return { elapsedSeconds: 0, status: 'running', failedAtSeconds: null }
}

/** Pure immutable boss state advance; player collision remains externally authoritative. */
export function advanceBossEncounter(
  plan: BossEncounterPlan,
  state: BossEncounterState,
  deltaSeconds: number,
  options: BossAdvanceOptions = {},
): BossEncounterState {
  if (state.status !== 'running') return state
  const safeDelta = Number.isFinite(deltaSeconds) ? Math.max(0, deltaSeconds) : 0
  const elapsedSeconds = round(Math.min(plan.survivalAtSeconds, state.elapsedSeconds + safeDelta))
  if (options.playerDied) {
    return { elapsedSeconds, status: 'failed', failedAtSeconds: elapsedSeconds }
  }
  if (elapsedSeconds >= plan.survivalAtSeconds) {
    return { elapsedSeconds: plan.survivalAtSeconds, status: 'survived', failedAtSeconds: null }
  }
  return { ...state, elapsedSeconds }
}

export function getBossFrame(plan: BossEncounterPlan, state: BossEncounterState): BossFrame {
  const elapsedSeconds = Math.min(plan.survivalAtSeconds, Math.max(0, state.elapsedSeconds))
  const encounterProgress = clamp01(elapsedSeconds / plan.survivalAtSeconds)
  const base = {
    status: state.status,
    elapsedSeconds: round(elapsedSeconds),
    encounterProgress: round(encounterProgress),
    secondsRemaining: round(Math.max(0, plan.survivalAtSeconds - elapsedSeconds)),
  }

  if (state.status === 'failed') {
    return {
      ...base,
      stage: 'failed',
      title: 'THE RUN REMEMBERS',
      attack: null,
      attackProgress: 0,
      dangerWindow: null,
      safeLanes: ALL_LANES,
      blockedLanes: [],
    }
  }
  if (state.status === 'survived') {
    return {
      ...base,
      stage: 'survived',
      title: 'THREAD SURVIVED',
      attack: null,
      attackProgress: 1,
      dangerWindow: null,
      safeLanes: ALL_LANES,
      blockedLanes: [],
    }
  }
  if (elapsedSeconds < plan.introSeconds) {
    return {
      ...base,
      stage: 'intro',
      title: 'THE WATCHING THREAD',
      attack: null,
      attackProgress: clamp01(elapsedSeconds / plan.introSeconds),
      dangerWindow: null,
      safeLanes: ALL_LANES,
      blockedLanes: [],
    }
  }

  const attack = plan.attacks.find((candidate) => (
    elapsedSeconds >= candidate.startSeconds && elapsedSeconds < candidate.endSeconds
  )) ?? null
  if (attack === null) {
    return {
      ...base,
      stage: 'finale',
      title: null,
      attack: null,
      attackProgress: clamp01(
        (elapsedSeconds - plan.finaleStartSeconds) / Math.max(0.001, plan.finaleSeconds),
      ),
      dangerWindow: null,
      safeLanes: ALL_LANES,
      blockedLanes: [],
    }
  }

  const attackProgress = clamp01(
    (elapsedSeconds - attack.startSeconds) / Math.max(0.001, attack.endSeconds - attack.startSeconds),
  )
  if (elapsedSeconds < attack.activeStartSeconds) {
    const firstWindow = attack.windows[0]
    return {
      ...base,
      stage: 'telegraph',
      title: null,
      attack,
      attackProgress,
      dangerWindow: null,
      safeLanes: firstWindow?.safeLanes ?? ALL_LANES,
      blockedLanes: [],
    }
  }
  if (elapsedSeconds >= attack.activeEndSeconds) {
    return {
      ...base,
      stage: 'recovery',
      title: null,
      attack,
      attackProgress,
      dangerWindow: null,
      safeLanes: ALL_LANES,
      blockedLanes: [],
    }
  }

  const dangerWindow = attack.windows.find((window) => (
    elapsedSeconds >= window.startSeconds && elapsedSeconds < window.endSeconds
  )) ?? attack.windows[attack.windows.length - 1] ?? null
  return {
    ...base,
    stage: 'attack',
    title: null,
    attack,
    attackProgress,
    dangerWindow,
    safeLanes: dangerWindow?.safeLanes ?? ALL_LANES,
    blockedLanes: dangerWindow?.blockedLanes ?? [],
  }
}

/** Closest authored ground-safe route, suitable for bots and deterministic QA. */
export function chooseBossSafeLane(window: BossDangerWindow, currentLane: Lane): Lane {
  return [...window.safeLanes].sort((left, right) => (
    Math.abs(left - currentLane) - Math.abs(right - currentLane) || left - right
  ))[0] ?? currentLane
}

export function validateBossPlan(plan: BossEncounterPlan): string[] {
  const problems: string[] = []
  if (plan.attacks.map((attack) => attack.kind).join(',') !== BOSS_ATTACK_KINDS.join(',')) {
    problems.push('attack order must be gaze, grab, collapse')
  }
  if (plan.survivalAtSeconds < 15 || plan.survivalAtSeconds > 20) {
    problems.push('encounter duration must stay within 15-20 seconds')
  }

  let previousEnd = plan.introSeconds
  let previousSafeLane: Lane | null = null
  for (const attack of plan.attacks) {
    if (attack.startSeconds !== previousEnd) problems.push(`${attack.id} does not follow the previous stage`)
    if (attack.activeStartSeconds <= attack.startSeconds) problems.push(`${attack.id} has no telegraph`)
    if (attack.activeEndSeconds <= attack.activeStartSeconds) problems.push(`${attack.id} has no active time`)
    if (attack.endSeconds <= attack.activeEndSeconds) problems.push(`${attack.id} has no recovery time`)
    if (attack.windows.length === 0) problems.push(`${attack.id} has no danger windows`)
    if (attack.safeRoute.length !== attack.windows.length) problems.push(`${attack.id} safe route is incomplete`)

    for (const window of attack.windows) {
      const uniqueBlocked = [...new Set(window.blockedLanes)]
      const expectedSafe = clearLanes(uniqueBlocked)
      if (!Number.isFinite(window.startSeconds) || !Number.isFinite(window.endSeconds)) {
        problems.push(`${window.id} has non-finite timing`)
      }
      if (window.startSeconds < attack.activeStartSeconds || window.endSeconds > attack.activeEndSeconds + 0.001) {
        problems.push(`${window.id} falls outside its active attack`)
      }
      if (window.endSeconds <= window.startSeconds) problems.push(`${window.id} has no duration`)
      if (uniqueBlocked.length !== window.blockedLanes.length) problems.push(`${window.id} repeats a blocked lane`)
      if (uniqueBlocked.length === 0 || uniqueBlocked.length > 2) problems.push(`${window.id} has an illegal blocked-lane count`)
      if (expectedSafe.length === 0) problems.push(`${window.id} has no safe solution`)
      if (expectedSafe.join(',') !== window.safeLanes.join(',')) problems.push(`${window.id} safe lanes are inconsistent`)
      if (window.laneThreats.map((threat) => threat.lane).sort().join(',') !== uniqueBlocked.sort().join(',')) {
        problems.push(`${window.id} threats do not match its blocked lanes`)
      }
      const safeLane = window.safeLanes[0]
      if (safeLane !== undefined && previousSafeLane !== null && Math.abs(safeLane - previousSafeLane) > 1) {
        problems.push(`${window.id} demands an outer-to-outer lane cut`)
      }
      if (safeLane !== undefined) previousSafeLane = safeLane
    }
    previousEnd = attack.endSeconds
  }

  if (plan.finaleStartSeconds !== previousEnd) problems.push('finale does not follow the last attack')
  if (plan.survivalAtSeconds !== round(plan.finaleStartSeconds + plan.finaleSeconds)) {
    problems.push('survival boundary does not end the finale')
  }
  // Teaching cycle intentionally omits support hazards so each attack teaches
  // one danger language. Support may appear only if explicitly authored later.
  for (const attack of plan.attacks) {
    if (attack.telegraphSeconds < 0.9) problems.push(`${attack.id} telegraph is too short for fair reading`)
    if (attack.recoverySeconds < 0.45) problems.push(`${attack.id} recovery is too short`)
    if (attack.windows.length > 1 && attack.supportHazardKind) {
      problems.push(`${attack.id} multi-window support combos are not allowed in the teaching plan`)
    }
  }
  // Ensure total encounter stays in the 15–20s target band.
  if (plan.survivalAtSeconds < 14 || plan.survivalAtSeconds > 20.5) {
    problems.push(`encounter duration ${plan.survivalAtSeconds}s outside 15–20s target band`)
  }
  return problems
}
