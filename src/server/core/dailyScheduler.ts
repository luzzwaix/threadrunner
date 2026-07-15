import { THEME_KEYS, utcDayOf, type ThemeKey } from './voteCommands'
import {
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

/** Shared final selection used by both the preview route and the rollover write. */
export function selectDailyWinner(
  voteTally: Record<ThemeKey, number>,
  recentWinners: readonly string[],
  seed: string,
): WinnerSelection {
  const totalVotes = THEME_KEYS.reduce((sum, key) => sum + (voteTally[key] ?? 0), 0)
  if (totalVotes > 0) return selectWinningTheme(voteTally, recentWinners, seed)
  return {
    winningTheme: THEME_KEYS.includes(recentWinners[0] as ThemeKey)
      ? recentWinners[0] as ThemeKey
      : DEFAULT_THEME,
    tieBreakApplied: false,
    finalists: [],
  }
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
  reason?: 'no-active-daily-run' | 'already-locked' | 'day-not-finished'
  archived?: StoredDailyRunConfig
  current?: StoredDailyRunConfig
}

/**
 * Closes the finished voting day and opens the following UTC day.
 *
 * Idempotent BY DATE, not by invocation: a config is only rolled over once
 * its UTC day has ended (now is past the voting window). Re-running the job
 * on the same day is a no-op because the freshly opened config's date equals
 * the current UTC day — this prevents a duplicate scheduler invocation from
 * skipping a day ahead.
 */
export async function runDailyRollover(
  redis: VoteRedisLike,
  now: Date = new Date(),
  maxAttemptsPerDay = 5,
): Promise<RolloverResult> {
  let lastArchived: StoredDailyRunConfig | undefined
  let currentConfig = await getCurrentDailyRunConfig(redis)
  if (!currentConfig) return { status: 'ignored', reason: 'no-active-daily-run' }

  const todayUtc = utcDayOf(now.getTime())
  while (currentConfig.date < todayUtc) {
    if (currentConfig.lockedAt) break
    const dayToArchive = currentConfig.date
    const tallyKey = voteKeys.tally(dayToArchive)
    const votersKey = voteKeys.voters(dayToArchive)
    let succeeded = false

    for (let attempt = 0; attempt < maxAttemptsPerDay; attempt += 1) {
      const transaction = await redis.watch(voteKeys.currentConfig, tallyKey, votersKey)
      const watchedConfig = await getCurrentDailyRunConfig(redis)
      
      // Check if config changed since we started
      if (!watchedConfig || watchedConfig.date !== dayToArchive || watchedConfig.lockedAt) {
        await transaction.discard()
        // Refresh currentConfig and continue loop
        currentConfig = await getCurrentDailyRunConfig(redis)
        if (!currentConfig) return { status: 'ignored', reason: 'no-active-daily-run' }
        break
      }

      // Read tally/voters AFTER watch to ensure atomicity
      const voteTally = await getVoteTallies(redis, dayToArchive)
      const voters = await redis.hGetAll(votersKey)
      const recentWinners = await getRecentWinners(redis, dayToArchive)

      const selection = selectDailyWinner(
        voteTally,
        recentWinners,
        `${watchedConfig.postId}${dayToArchive}`,
      )
      const archived: StoredDailyRunConfig = {
        ...watchedConfig,
        voteTally,
        uniqueVoters: Object.keys(voters).length,
        winningTheme: selection.winningTheme,
        tieBreakApplied: selection.tieBreakApplied,
        lockedAt: now.toISOString(),
      }
      const nextDate = addUtcDays(dayToArchive, 1)
      const nextConfig = createOpenDailyRunConfig(nextDate, watchedConfig.postId, selection.winningTheme)

      await transaction.multi()
      await transaction.set(voteKeys.history(archived.date), JSON.stringify(archived))
      await transaction.del(voteKeys.tally(nextDate), voteKeys.voters(nextDate))
      await transaction.set(voteKeys.currentConfig, JSON.stringify(nextConfig))

      try {
        const replies = await transaction.exec()
        if (replies === null || replies.length === 0) continue // Watch conflict, retry
        succeeded = true
        lastArchived = archived
        currentConfig = nextConfig
        break
      } catch (error) {
        if (attempt === maxAttemptsPerDay - 1) throw error
      }
    }
    if (!succeeded) throw new Error(`Failed to rollover day ${dayToArchive} after ${maxAttemptsPerDay} attempts`)
  }

  return lastArchived 
    ? { status: 'rolled-over', archived: lastArchived, current: currentConfig } 
    : { status: 'ignored', reason: currentConfig.date >= todayUtc ? 'day-not-finished' : 'already-locked' }
}

/**
 * Initializes OR replaces the current voting post with a new one.
 * Creates a new current config for today's UTC day with the new postId,
 * keeping the current active theme if a config already exists.
 */
export async function initializeOrReplaceVotingPost(
  redis: VoteRedisLike,
  postId: string,
  now: Date = new Date(),
): Promise<StoredDailyRunConfig> {
  const todayUtc = utcDayOf(now.getTime())
  const existingConfig = await getCurrentDailyRunConfig(redis)
  const activeTheme = existingConfig?.activeTheme ?? DEFAULT_THEME
  const newConfig = createOpenDailyRunConfig(todayUtc, postId, activeTheme)
  await setCurrentDailyRunConfig(redis, newConfig)
  return newConfig
}
