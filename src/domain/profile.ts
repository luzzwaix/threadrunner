import { getDailySeed, normalizeActiveTheme, type DailyRunConfig } from './dailyRun'
import {
  MUTATION_CATALOG,
  getMutationById,
  getMutationIdForDeathCause,
  isMutationId,
  normalizeDeathCause,
  type MutationId,
} from './mutations'

export const PROFILE_VERSION = 1 as const
export const PROFILE_STORAGE_KEY = 'threadrunner.profile.v1'
export const LEGACY_PROFILE_STORAGE_KEY = 'threadrunner_profile'
export const LEGACY_MUTATION_STORAGE_KEY = 'threadrunner_mutation'
export const MAX_RUN_HISTORY = 50

export interface ProfileStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export interface MutationMemory {
  id: MutationId
  unlockedAt: string
  runDate: string
  deathCause: string
  runId: string
  depth: number
  lastChangedAt: string
  lastDeathCause: string
  lastRunId: string
}

export interface MutationChange {
  id: MutationId
  kind: 'unlocked' | 'deepened'
  previousDepth: number
  depth: number
  memory: MutationMemory
}

export interface RunMemory {
  id: string
  date: string
  score: number
  echo: number
  outcome: 'death' | 'survived'
  deathCause: string
  config: DailyRunConfig
  mutationUnlocked: MutationId | null
  mutationAffected: MutationId | null
  mutationDepth: number
  completedAt: string
}

export interface AudioPreferences {
  muted: boolean
  musicVolume: number
  sfxVolume: number
}

export interface ThreadRunnerProfileV1 {
  version: typeof PROFILE_VERSION
  bestScore: number
  totalRuns: number
  totalEcho: number
  currentStreak: number
  lastRunDate: string | null
  seenOnboarding: boolean
  mutations: MutationMemory[]
  runHistory: RunMemory[]
  /** Durable idempotency ledger: at most one successful record per deterministic Daily Run. */
  completedDailyRunIds: string[]
  audio: AudioPreferences
  createdAt: string
  updatedAt: string
}

export interface CompletedRunInput {
  id?: string
  date: string
  score: number
  echo: number
  deathCause: string
  config: DailyRunConfig
  completedAt?: string
  mutationOverride?: MutationId
}

export interface CompletedRunResult {
  profile: ThreadRunnerProfileV1
  /** Kept for compatibility with the first-unlock reveal flow. */
  mutationUnlocked: MutationMemory | null
  /** Present for both a first unlock and every unique repeat death. */
  mutationChanged: MutationChange | null
}

export interface SuccessfulRunInput {
  /** Stable deterministic Daily Run identifier used to make persistence idempotent. */
  id: string
  date: string
  score: number
  echo: number
  config: DailyRunConfig
  completedAt?: string
}

export interface SuccessfulRunResult {
  profile: ThreadRunnerProfileV1
  recorded: boolean
  memory: RunMemory | null
}

interface MigrationOptions {
  now?: Date
  legacyMutationCount?: number
}

function clamp01(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

function positiveCount(value: unknown, fallback = 1): number {
  const normalized = count(value)
  return normalized > 0 ? normalized : fallback
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function parseUnknown(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) as unknown } catch { return {} }
}

function isoDate(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : fallback
}

function isoTime(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || Number.isNaN(new Date(value).valueOf())) return fallback
  return new Date(value).toISOString()
}

function dailyConfig(value: unknown, fallbackDate: string): DailyRunConfig {
  const source = record(value)
  const date = isoDate(source.date, fallbackDate)
  const modifiers = {
    curse: 'cats',
    trap: 'drama',
    blessing: 'wholesome',
    mutation: 'alien',
    activeTheme: normalizeActiveTheme(source.activeTheme),
  } as const
  return {
    ...modifiers,
    date,
    seed: typeof source.seed === 'string' && source.seed.length > 0
      ? source.seed
      : getDailySeed(date, modifiers),
  }
}

export function createDefaultProfile(now: Date = new Date()): ThreadRunnerProfileV1 {
  const timestamp = now.toISOString()
  return {
    version: PROFILE_VERSION,
    bestScore: 0,
    totalRuns: 0,
    totalEcho: 0,
    currentStreak: 0,
    lastRunDate: null,
    seenOnboarding: false,
    mutations: [],
    runHistory: [],
    completedDailyRunIds: [],
    audio: { muted: false, musicVolume: 0.4, sfxVolume: 0.86 },
    createdAt: timestamp,
    updatedAt: timestamp,
  }
}

export function migrateProfile(input: unknown, options: MigrationOptions = {}): ThreadRunnerProfileV1 {
  const now = options.now ?? new Date()
  const timestamp = now.toISOString()
  const today = timestamp.slice(0, 10)
  const source = record(parseUnknown(input))
  const fallback = createDefaultProfile(now)
  const seenMutations = new Set<MutationId>()
  const mutations: MutationMemory[] = []

  if (Array.isArray(source.mutations)) {
    for (const candidate of source.mutations) {
      const item = record(candidate)
      if (!isMutationId(item.id) || seenMutations.has(item.id)) continue
      seenMutations.add(item.id)
      const unlockedAt = isoTime(item.unlockedAt, timestamp)
      const deathCause = normalizeDeathCause(typeof item.deathCause === 'string' ? item.deathCause : 'legacy-run')
      const runId = typeof item.runId === 'string' && item.runId.length > 0 ? item.runId : `migrated-${item.id}`
      mutations.push({
        id: item.id,
        unlockedAt,
        runDate: isoDate(item.runDate, today),
        deathCause,
        runId,
        depth: positiveCount(item.depth),
        lastChangedAt: isoTime(item.lastChangedAt, unlockedAt),
        lastDeathCause: normalizeDeathCause(typeof item.lastDeathCause === 'string' ? item.lastDeathCause : deathCause),
        lastRunId: typeof item.lastRunId === 'string' && item.lastRunId.length > 0 ? item.lastRunId : runId,
      })
    }
  }

  const legacyCount = Math.max(
    count(options.legacyMutationCount),
    count(source.mutation),
    typeof source.mutations === 'number' ? count(source.mutations) : 0,
  )
  for (const definition of MUTATION_CATALOG.slice(0, legacyCount)) {
    if (seenMutations.has(definition.id)) continue
    seenMutations.add(definition.id)
    mutations.push({
      id: definition.id,
      unlockedAt: timestamp,
      runDate: today,
      deathCause: 'legacy-run',
      runId: `legacy-${definition.id}`,
      depth: 1,
      lastChangedAt: timestamp,
      lastDeathCause: 'legacy-run',
      lastRunId: `legacy-${definition.id}`,
    })
  }

  const history: RunMemory[] = []
  if (Array.isArray(source.runHistory)) {
    for (const candidate of source.runHistory) {
      const run = record(candidate)
      if (typeof run.id !== 'string' || typeof run.date !== 'string' || typeof run.config !== 'object') continue
      const date = isoDate(run.date, today)
      const deathCause = normalizeDeathCause(typeof run.deathCause === 'string' ? run.deathCause : 'legacy-run')
      const mutationUnlocked = isMutationId(run.mutationUnlocked) ? run.mutationUnlocked : null
      const mutationAffected = isMutationId(run.mutationAffected) ? run.mutationAffected : mutationUnlocked
      history.push({
        id: run.id,
        date,
        score: count(run.score),
        echo: count(run.echo),
        outcome: run.outcome === 'survived' || deathCause === 'thread-survived' ? 'survived' : 'death',
        deathCause,
        config: dailyConfig(run.config, date),
        mutationUnlocked,
        mutationAffected,
        mutationDepth: mutationAffected ? positiveCount(run.mutationDepth) : 0,
        completedAt: isoTime(run.completedAt, timestamp),
      })
      if (history.length >= MAX_RUN_HISTORY) break
    }
  }
  const completedDailyRunIds: string[] = []
  const seenCompletedDailyRunIds = new Set<string>()
  if (Array.isArray(source.completedDailyRunIds)) {
    for (const candidate of source.completedDailyRunIds) {
      if (typeof candidate !== 'string' || candidate.length === 0 || seenCompletedDailyRunIds.has(candidate)) continue
      seenCompletedDailyRunIds.add(candidate)
      completedDailyRunIds.push(candidate)
    }
  }
  for (const run of history) {
    if (run.outcome !== 'survived' || seenCompletedDailyRunIds.has(run.id)) continue
    seenCompletedDailyRunIds.add(run.id)
    completedDailyRunIds.push(run.id)
  }
  const audio = record(source.audio)

  return {
    version: PROFILE_VERSION,
    bestScore: count(source.bestScore),
    totalRuns: count(source.totalRuns),
    totalEcho: count(source.totalEcho),
    currentStreak: count(source.currentStreak),
    lastRunDate: typeof source.lastRunDate === 'string' ? isoDate(source.lastRunDate, today) : null,
    seenOnboarding: source.seenOnboarding === true,
    mutations,
    runHistory: history,
    completedDailyRunIds,
    audio: {
      muted: typeof audio.muted === 'boolean' ? audio.muted : fallback.audio.muted,
      musicVolume: clamp01(audio.musicVolume, fallback.audio.musicVolume),
      sfxVolume: clamp01(audio.sfxVolume, fallback.audio.sfxVolume),
    },
    createdAt: isoTime(source.createdAt, timestamp),
    updatedAt: isoTime(source.updatedAt, timestamp),
  }
}

/**
 * Reads localStorage via `globalThis` (not the DOM-typed `window` global) so
 * this file has no compile-time dependency on DOM lib types. That lets the
 * server TypeScript project include this file without pulling in browser
 * globals it can never actually use — the runtime behavior is identical.
 */
function browserStorage(): ProfileStorage | null {
  try {
    const globalObject = globalThis as unknown as { localStorage?: ProfileStorage }
    return typeof globalObject.localStorage === 'undefined' ? null : globalObject.localStorage
  } catch {
    return null
  }
}

export function loadProfile(storage: ProfileStorage | null = browserStorage()): ThreadRunnerProfileV1 {
  if (!storage) return createDefaultProfile()
  try {
    const current = storage.getItem(PROFILE_STORAGE_KEY)
    const legacy = current ?? storage.getItem(LEGACY_PROFILE_STORAGE_KEY)
    const legacyMutationCount = Number(storage.getItem(LEGACY_MUTATION_STORAGE_KEY) ?? 0)
    const profile = migrateProfile(legacy, { legacyMutationCount })
    storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile))
    return profile
  } catch {
    return createDefaultProfile()
  }
}

export function saveProfile(profile: ThreadRunnerProfileV1, storage: ProfileStorage | null = browserStorage()): boolean {
  if (!storage) return false
  try {
    storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(migrateProfile(profile)))
    return true
  } catch {
    return false
  }
}

function dayDistance(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

export function recordCompletedRun(profileInput: ThreadRunnerProfileV1, run: CompletedRunInput): CompletedRunResult {
  const completedAt = run.completedAt ? new Date(run.completedAt).toISOString() : new Date().toISOString()
  const profile = migrateProfile(profileInput, { now: new Date(completedAt) })
  const date = isoDate(run.date, completedAt.slice(0, 10))
  const deathCause = normalizeDeathCause(run.deathCause)
  const runId = run.id ?? `${date}-${profile.totalRuns + 1}-${Math.max(0, Math.floor(run.score))}`
  if (run.id && profile.runHistory.some((memory) => memory.id === run.id)) {
    return { profile, mutationUnlocked: null, mutationChanged: null }
  }
  const mutationId = run.mutationOverride ?? getMutationIdForDeathCause(deathCause)
  const definition = getMutationById(mutationId)
  const existingIndex = profile.mutations.findIndex((entry) => entry.id === definition.id)
  const existing = existingIndex >= 0 ? profile.mutations[existingIndex] : null
  const previousDepth = existing?.depth ?? 0
  const changedMemory: MutationMemory = existing
    ? {
        ...existing,
        depth: previousDepth + 1,
        lastChangedAt: completedAt,
        lastDeathCause: deathCause,
        lastRunId: runId,
      }
    : {
        id: definition.id,
        unlockedAt: completedAt,
        runDate: date,
        deathCause,
        runId,
        depth: 1,
        lastChangedAt: completedAt,
        lastDeathCause: deathCause,
        lastRunId: runId,
      }
  if (existingIndex >= 0) profile.mutations[existingIndex] = changedMemory
  else profile.mutations.push(changedMemory)
  const mutationUnlocked = existing ? null : changedMemory
  const mutationChanged: MutationChange = {
    id: changedMemory.id,
    kind: existing ? 'deepened' : 'unlocked',
    previousDepth,
    depth: changedMemory.depth,
    memory: changedMemory,
  }

  const nextStreak = profile.lastRunDate === null
    ? 1
    : profile.lastRunDate === date
      ? profile.currentStreak
      : dayDistance(profile.lastRunDate, date) === 1 ? profile.currentStreak + 1 : 1
  const memory: RunMemory = {
    id: runId,
    date,
    score: count(run.score),
    echo: count(run.echo),
    outcome: 'death',
    deathCause,
    config: run.config,
    mutationUnlocked: mutationUnlocked?.id ?? null,
    mutationAffected: mutationChanged.id,
    mutationDepth: mutationChanged.depth,
    completedAt,
  }
  profile.bestScore = Math.max(profile.bestScore, memory.score)
  profile.totalRuns += 1
  profile.totalEcho += memory.echo
  profile.currentStreak = nextStreak
  profile.lastRunDate = date
  profile.runHistory = [memory, ...profile.runHistory.filter((item) => item.id !== runId)].slice(0, MAX_RUN_HISTORY)
  profile.updatedAt = completedAt
  return { profile, mutationUnlocked, mutationChanged }
}

export function recordSuccessfulRun(
  profileInput: ThreadRunnerProfileV1,
  run: SuccessfulRunInput,
): SuccessfulRunResult {
  const completedAt = run.completedAt ? new Date(run.completedAt).toISOString() : new Date().toISOString()
  const profile = migrateProfile(profileInput, { now: new Date(completedAt) })
  if (profile.completedDailyRunIds.includes(run.id) || profile.runHistory.some((memory) => memory.id === run.id)) {
    return { profile, recorded: false, memory: null }
  }

  const date = isoDate(run.date, completedAt.slice(0, 10))
  const nextStreak = profile.lastRunDate === null
    ? 1
    : profile.lastRunDate === date
      ? profile.currentStreak
      : dayDistance(profile.lastRunDate, date) === 1 ? profile.currentStreak + 1 : 1
  const memory: RunMemory = {
    id: run.id,
    date,
    score: count(run.score),
    echo: count(run.echo),
    outcome: 'survived',
    deathCause: 'thread-survived',
    config: run.config,
    mutationUnlocked: null,
    mutationAffected: null,
    mutationDepth: 0,
    completedAt,
  }

  profile.bestScore = Math.max(profile.bestScore, memory.score)
  profile.totalRuns += 1
  profile.totalEcho += memory.echo
  profile.currentStreak = nextStreak
  profile.lastRunDate = date
  profile.runHistory = [memory, ...profile.runHistory].slice(0, MAX_RUN_HISTORY)
  profile.completedDailyRunIds = [...profile.completedDailyRunIds, run.id]
  profile.updatedAt = completedAt
  return { profile, recorded: true, memory }
}
