import { THEME_KEYS, utcDayOf, type ThemeKey } from './voteCommands'
import {
  archiveDailyRunConfig,
  DEFAULT_THEME,
  getCurrentDailyRunConfig,
  getVoteTallies,
  setCurrentDailyRunConfig,
  voteKeys,
  type StoredDailyRunConfig,
  type VoteRedisLike,
} from './voteStore'

function addUtcDays(day: string, amount: number): string {
  const date = new Date(`${day}T00:00:00.000Z`)
  if (Number.isNaN(date.valueOf())) throw new RangeError(`Invalid UTC day: ${day}`)
  date.setUTCDate(date.getUTCDate() + amount)
  return date.toISOString().slice(0, 10)
}

/** FNV-1a: stable across runtimes and deployments. */
export function deterministicHash(value: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

export interface WinnerSelection {
  winningTheme: ThemeKey
  tieBreakApplied: boolean
  finalists: ThemeKey[]
}

/** Max tally → least wins in last 7 days → deterministic seeded choice. */
export function selectWinningTheme(
  voteTally: Record<ThemeKey, number>,
  recentWinners: readonly string[],
  seed: string,
): WinnerSelection {
  const maximum = Math.max(...THEME_KEYS.map((key) => voteTally[key]))
  const leaders = THEME_KEYS.filter((key) => voteTally[key] === maximum)
  if (leaders.length === 1) {
    return { winningTheme: leaders[0], tieBreakApplied: false, finalists: [...leaders] }
  }

  const winCounts = new Map(leaders.map((key) => [key, 0]))
  for (const winner of recentWinners.slice(0, 7)) {
    if (winCounts.has(winner as ThemeKey)) {
      const key = winner as ThemeKey
      winCounts.set(key, (winCounts.get(key) ?? 0) + 1)
    }
  }
  const leastWins = Math.min(...leaders.map((key) => winCounts.get(key) ?? 0))
  const finalists = leaders.filter((key) => (winCounts.get(key) ?? 0) === leastWins)
  const winningTheme = finalists[deterministicHash(seed) % finalists.length]
  return { winningTheme, tieBreakApplied: true, finalists }
}

export async function getRecentWinners(
  redis: Pick<VoteRedisLike, 'get'>,
  beforeDay: string,
): Promise<string[]> {
  const winners: string[] = []
  for (let offset = 1; offset <= 7; offset += 1) {
    const raw = await redis.get(voteKeys.history(addUtcDays(beforeDay, -offset)))
    if (!raw) continue
    const config = JSON.parse(raw) as StoredDailyRunConfig
    if (config.winningTheme) winners.push(config.winningTheme)
  }
  return winners
}

export function createOpenDailyRunConfig(
  date: string,
  postId: string,
  activeTheme: ThemeKey = DEFAULT_THEME,
): StoredDailyRunConfig {
  const opensAt = `${date}T00:00:00.000Z`
  const closesAt = `${addUtcDays(date, 1)}T00:00:00.000Z`
  return {
    date,
    postId,
    votingWindow: { opensAt, closesAt },
    commandWhitelist: [...THEME_KEYS],
    activeTheme,
    voteTally: Object.fromEntries(THEME_KEYS.map((key) => [key, 0])) as Record<ThemeKey, number>,
    uniqueVoters: 0,
    winningTheme: '',
    tieBreakApplied: false,
    lockedAt: '',
  }
}

/**
 * Returns the current DailyRunConfig, bootstrapping a default one when none
 * exists yet. Without this, the very first real comment (or client fetch)
 * before any moderator/scheduler setup would have nothing to match against.
 * The bootstrap config runs the default theme (curse_cats) and opens voting
 * for the current UTC day.
 */
export async function ensureCurrentDailyRunConfig(
  redis: VoteRedisLike,
  postId: string,
  now: Date = new Date(),
): Promise<StoredDailyRunConfig> {
  const existing = await getCurrentDailyRunConfig(redis)
  if (existing) return existing
  const bootstrap = createOpenDailyRunConfig(utcDayOf(now.getTime()), postId, DEFAULT_THEME)
  await setCurrentDailyRunConfig(redis, bootstrap)
  return bootstrap
}

export interface RolloverResult {
  status: 'rolled-over' | 'ignored'
  reason?: 'no-active-daily-run' | 'already-locked'
  archived?: StoredDailyRunConfig
  current?: StoredDailyRunConfig
}

/** Closes today's vote and opens the following UTC day. Safe to retry after lock. */
export async function runDailyRollover(
  redis: VoteRedisLike,
  now: Date = new Date(),
): Promise<RolloverResult> {
  const current = await getCurrentDailyRunConfig(redis)
  if (!current) return { status: 'ignored', reason: 'no-active-daily-run' }
  if (current.lockedAt) return { status: 'ignored', reason: 'already-locked' }

  const voteTally = await getVoteTallies(redis, current.date)
  const voters = await redis.hGetAll(voteKeys.voters(current.date))
  const recentWinners = await getRecentWinners(redis, current.date)
  const selection = selectWinningTheme(
    voteTally,
    recentWinners,
    `${current.postId}${current.date}`,
  )
  const archived: StoredDailyRunConfig = {
    ...current,
    voteTally,
    uniqueVoters: Object.keys(voters).length,
    winningTheme: selection.winningTheme,
    tieBreakApplied: selection.tieBreakApplied,
    lockedAt: now.toISOString(),
  }

  await archiveDailyRunConfig(redis, archived)
  const nextDate = addUtcDays(current.date, 1)
  // The backend does not create Reddit posts: until an external post bootstrap
  // supplies a new fullname, the configured daily voting post is carried over.
  const next = createOpenDailyRunConfig(nextDate, current.postId)
  await redis.del(voteKeys.tally(nextDate), voteKeys.voters(nextDate))
  await setCurrentDailyRunConfig(redis, next)

  return { status: 'rolled-over', archived, current: next }
}
