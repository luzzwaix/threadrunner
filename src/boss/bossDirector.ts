import {
  ALL_LANES,
  hashSeed,
  nextRandom,
  type HazardKind,
  type Lane,
} from '../game/director'

export const BOSS_ATTACK_KINDS = ['gaze_sweep', 'thread_grab', 'collapse_pattern'] as const
export const BOSS_INTRO_SECONDS = 1.65
export const BOSS_MIN_WARNING_SECONDS = 0.9
export const BOSS_WINDOW_PREVIEW_SECONDS = 0.92
export const BOSS_MIN_LANE_RESPONSE_SECONDS = 1.2
export const BOSS_SURVIVAL_SECONDS = 17.4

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
  /** Final authored route used only by the run-through presentation. */
  finaleLane: Lane
}

const SUPPORT_HAZARDS: readonly HazardKind[] = [
  'laser_sweep',
  'argument_burst',
  'orbiting_shards',
]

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
 * Produces the complete 17.4 second survival encounter. Attack order is fixed
 * for learnability while grabs, collapse lanes, and support family are seeded.
 * The opening gaze is deliberately a one-rule teaching beat: reach and hold
 * the cyan centre lane while the magenta outer lanes activate.
 */
export function createWatchingThreadBossPlan(seed: string | number): BossEncounterPlan {
  const seedText = String(seed)
  const cursor: RandomCursor = { state: hashSeed(`${seedText}:watching-thread:v1`) }
  const introSeconds = BOSS_INTRO_SECONDS

  const gazeSafeRoute: Lane[] = [1, 1, 1]
  const gazeStart = introSeconds
  const gazeTelegraph = 1.2
  const gazeActiveStart = gazeStart + gazeTelegraph
  const gazeWindowSeconds = 1.2
  const gazeWindows = gazeSafeRoute.map((safeLane, index) => makeWindow(
    'gaze_sweep',
    index,
    gazeActiveStart + gazeWindowSeconds * index,
    gazeWindowSeconds,
    safeLane,
    threatsForSafeLane(safeLane, 'gaze'),
  ))
  const gaze = makeAttack(
    'gaze_sweep',
    0,
    gazeStart,
    gazeTelegraph,
    gazeWindowSeconds * gazeWindows.length,
    0.45,
    gazeWindows,
  )

  const gazeExitLane = gazeSafeRoute[gazeSafeRoute.length - 1] as Lane
  const grabSafeLane = choose(cursor, lanesWithinOne(gazeExitLane))
  const grabStart = gaze.endSeconds
  const grabTelegraph = 1
  const grabActiveStart = grabStart + grabTelegraph
  const grabWindowSeconds = 1.2
  const grabWindows = [0, 1].map((index) => makeWindow(
    'thread_grab',
    index,
    grabActiveStart + grabWindowSeconds * index,
    grabWindowSeconds,
    grabSafeLane,
    threatsForSafeLane(grabSafeLane, 'thread_arm'),
  ))
  const grab = makeAttack(
    'thread_grab',
    1,
    grabStart,
    grabTelegraph,
    grabWindowSeconds * grabWindows.length,
    0.55,
    grabWindows,
  )

  const collapseFirstLane = choose(cursor, lanesWithinOne(grabSafeLane))
  const collapseSecondLane: Lane = collapseFirstLane === 1
    ? choose(cursor, [0, 2])
    : 1
  const collapseThirdLane = choose(cursor, lanesWithinOne(collapseSecondLane))
  const collapseSafeRoute: Lane[] = [collapseFirstLane, collapseSecondLane, collapseThirdLane]
  const supportHazardKind = choose(cursor, SUPPORT_HAZARDS)
  const collapseStart = grab.endSeconds
  const collapseTelegraph = 1.05
  const collapseActiveStart = collapseStart + collapseTelegraph
  const collapseWindowSeconds = 1.2
  const collapseWindows = collapseSafeRoute.map((safeLane, index) => {
    const blocked = clearLanes([safeLane])
    const fractureLane = blocked[index % blocked.length] as Lane
    const supportLane = blocked.find((lane) => lane !== fractureLane) as Lane
    return makeWindow(
      'collapse_pattern',
      index,
      collapseActiveStart + collapseWindowSeconds * index,
      collapseWindowSeconds,
      safeLane,
      [
        { lane: fractureLane, source: 'road_fracture', jumpClearable: false },
        { lane: supportLane, source: 'support_hazard', jumpClearable: true },
      ],
    )
  })
  const collapse = makeAttack(
    'collapse_pattern',
    2,
    collapseStart,
    collapseTelegraph,
    collapseWindowSeconds * collapseWindows.length,
    0.4,
    collapseWindows,
    supportHazardKind,
  )

  const finaleStartSeconds = collapse.endSeconds
  const finaleSeconds = 1.5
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
    finaleLane: plan.attacks[2].safeRoute[plan.attacks[2].safeRoute.length - 1] ?? 1,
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
  if (plan.introSeconds < 1.4 || plan.introSeconds > 1.8) {
    problems.push('boss introduction must stay within 1.4-1.8 seconds')
  }
  if (plan.survivalAtSeconds !== BOSS_SURVIVAL_SECONDS) {
    problems.push(`encounter duration must remain ${BOSS_SURVIVAL_SECONDS} seconds`)
  }

  let previousEnd = plan.introSeconds
  let previousSafeLane: Lane | null = null
  for (const attack of plan.attacks) {
    if (attack.startSeconds !== previousEnd) problems.push(`${attack.id} does not follow the previous stage`)
    if (attack.activeStartSeconds <= attack.startSeconds) problems.push(`${attack.id} has no telegraph`)
    if (attack.telegraphSeconds < BOSS_MIN_WARNING_SECONDS) {
      problems.push(`${attack.id} warning is shorter than ${BOSS_MIN_WARNING_SECONDS} seconds`)
    }
    if (attack.activeEndSeconds <= attack.activeStartSeconds) problems.push(`${attack.id} has no active time`)
    if (attack.endSeconds <= attack.activeEndSeconds) problems.push(`${attack.id} has no recovery time`)
    if (attack.windows.length === 0) problems.push(`${attack.id} has no danger windows`)
    if (attack.safeRoute.length !== attack.windows.length) problems.push(`${attack.id} safe route is incomplete`)

    for (const [windowIndex, window] of attack.windows.entries()) {
      const uniqueBlocked = [...new Set(window.blockedLanes)]
      const expectedSafe = clearLanes(uniqueBlocked)
      if (!Number.isFinite(window.startSeconds) || !Number.isFinite(window.endSeconds)) {
        problems.push(`${window.id} has non-finite timing`)
      }
      if (window.startSeconds < attack.activeStartSeconds || window.endSeconds > attack.activeEndSeconds + 0.001) {
        problems.push(`${window.id} falls outside its active attack`)
      }
      if (window.endSeconds <= window.startSeconds) problems.push(`${window.id} has no duration`)
      if (window.endSeconds - window.startSeconds + 0.001 < BOSS_MIN_LANE_RESPONSE_SECONDS) {
        problems.push(`${window.id} is shorter than the minimum lane response window`)
      }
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

      const nextWindow = attack.windows[windowIndex + 1]
      const nextSafeLane = nextWindow?.safeLanes[0]
      if (
        safeLane !== undefined
        && nextSafeLane !== undefined
        && safeLane !== nextSafeLane
        && window.endSeconds - window.startSeconds + 0.001 < BOSS_WINDOW_PREVIEW_SECONDS
      ) {
        problems.push(`${window.id} cannot preview its next safe lane in time`)
      }
    }
    previousEnd = attack.endSeconds
  }

  if (plan.finaleStartSeconds !== previousEnd) problems.push('finale does not follow the last attack')
  if (plan.survivalAtSeconds !== round(plan.finaleStartSeconds + plan.finaleSeconds)) {
    problems.push('survival boundary does not end the finale')
  }
  if (plan.attacks[2].supportHazardKind === null) problems.push('collapse has no support hazard family')
  const opening = plan.attacks[0]
  if (opening.windows.some((window) => window.safeLanes.join(',') !== '1')) {
    problems.push('opening gaze must teach one stable centre safe lane')
  }
  if (opening.windows.some((window) => window.laneThreats.some((threat) => threat.jumpClearable))) {
    problems.push('opening gaze must not combine lane choice with jumping')
  }
  return problems
}
