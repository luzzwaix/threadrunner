import type { EligibleVote } from './voteEligibility'
import { THEME_KEYS, type ThemeKey } from './voteCommands'
import type { ThreadRunnerProfileV1 } from '../../domain/profile'
import type { LeaderboardEntry } from '../../platform/types'

const PREFIX = 'threadrunner'

export const voteKeys = {
  tally: (utcDay: string) => `${PREFIX}:votes:tally:${utcDay}`,
  voters: (utcDay: string) => `${PREFIX}:votes:voters:${utcDay}`,
  currentConfig: `${PREFIX}:run:config:current`,
  history: (utcDay: string) => `${PREFIX}:run:history:${utcDay}`,
  profile: (userId: string) => `${PREFIX}:profile:${userId}`,
  leaderboard: `${PREFIX}:leaderboard`,
  runId: (runId: string) => `${PREFIX}:run:${runId}`,
} as const

export interface StoredDailyRunConfig {
  date: string
  postId: string
  votingWindow: { opensAt: string; closesAt: string }
  commandWhitelist: ThemeKey[]
  /** Theme the game runs on this day: yesterday's winner or the curse_cats default. */
  activeTheme: ThemeKey
  voteTally: Record<ThemeKey, number>
  uniqueVoters: number
  winningTheme: string
  tieBreakApplied: boolean
  lockedAt: string
}

/** Fallback theme used when no config and no previous winner exist. */
export const DEFAULT_THEME: ThemeKey = 'curse_cats'

export async function getProfile(redis: Pick<VoteRedisLike, 'get'>, userId: string): Promise<ThreadRunnerProfileV1 | null> {
  const raw = await redis.get(voteKeys.profile(userId))
  if (!raw) return null
  return JSON.parse(raw) as ThreadRunnerProfileV1
}

export async function saveProfile(redis: Pick<VoteRedisLike, 'set'>, userId: string, profile: ThreadRunnerProfileV1): Promise<void> {
  await redis.set(voteKeys.profile(userId), JSON.stringify(profile))
}

export async function getLeaderboard(redis: Pick<VoteRedisLike, 'get'>, limit: number = 20): Promise<LeaderboardEntry[]> {
  const raw = await redis.get(voteKeys.leaderboard)
  if (!raw) return []
  const entries = JSON.parse(raw) as LeaderboardEntry[]
  return entries.slice(0, limit)
}

export async function addToLeaderboard(redis: Pick<VoteRedisLike, 'get' | 'set'>, entry: LeaderboardEntry): Promise<void> {
  const current = await getLeaderboard(redis, 100)
  const updated = [...current, entry].sort((a, b) => b.score - a.score).slice(0, 100)
  await redis.set(voteKeys.leaderboard, JSON.stringify(updated))
}

export async function markRunSubmitted(redis: Pick<VoteRedisLike, 'get' | 'set'>, runId: string): Promise<boolean> {
  const key = voteKeys.runId(runId)
  const exists = await redis.get(key)
  if (exists) return false
  await redis.set(key, '1')
  return true
}

export interface VoteTransaction {
  multi(): Promise<void>
  get(key: string): Promise<unknown>
  set(key: string, value: string): Promise<unknown>
  del(...keys: string[]): Promise<unknown>
  hGet(key: string, field: string): Promise<unknown>
  hGetAll(key: string): Promise<unknown>
  hSet(key: string, values: Record<string, string>): Promise<unknown>
  hIncrBy(key: string, field: string, amount: number): Promise<unknown>
  exec(): Promise<unknown[] | null>
  discard(): Promise<void>
}

/** Minimal Redis surface needed for race-free vote recording. */
export interface VoteRedisLike {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<unknown>
  del(...keys: string[]): Promise<unknown>
  hGet(key: string, field: string): Promise<string | undefined>
  hGetAll(key: string): Promise<Record<string, string>>
  watch(...keys: string[]): Promise<VoteTransaction>
}

export type RecordVoteResult =
  | { recorded: true; tally: number }
  | { recorded: false; reason: 'already-voted' }

/**
 * Records a vote exactly once per author and UTC day.
 *
 * Both the voter claim and tally increment execute in one WATCH/MULTI/EXEC
 * transaction. If another trigger changes either hash after WATCH, Devvit
 * Redis aborts EXEC and this function retries from a fresh read.
 */
export async function recordVote(
  redis: VoteRedisLike,
  vote: EligibleVote,
  maxAttempts = 5,
): Promise<RecordVoteResult> {
  const votersKey = voteKeys.voters(vote.utcDay)
  const tallyKey = voteKeys.tally(vote.utcDay)

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const transaction = await redis.watch(votersKey, tallyKey)
    const existingVote = await redis.hGet(votersKey, vote.authorId)
    if (existingVote !== undefined) {
      await transaction.discard()
      return { recorded: false, reason: 'already-voted' }
    }

    await transaction.multi()
    await transaction.hSet(votersKey, {
      [vote.authorId]: JSON.stringify({
        themeKey: vote.themeKey,
        commentId: vote.commentId,
        authorName: vote.authorName,
        recordedAt: new Date().toISOString(),
      }),
    })
    await transaction.hIncrBy(tallyKey, vote.themeKey, 1)

    try {
      const replies = await transaction.exec()
      // Redis EXEC may represent a WATCH abort as null or empty array, retry in either case.
      if (replies === null || replies.length === 0) {
        if (attempt === maxAttempts - 1) throw new Error('Vote transaction exhausted retries')
        continue
      }
      const tally = Number(replies.at(-1))
      if (!Number.isFinite(tally)) throw new Error('Vote transaction returned an invalid tally')
      return { recorded: true, tally }
    } catch (error) {
      if (attempt === maxAttempts - 1) throw error
    }
  }

  throw new Error('Vote transaction exhausted retries')
}

export async function getVoteTallies(
  redis: Pick<VoteRedisLike, 'hGetAll'>,
  utcDay: string,
): Promise<Record<ThemeKey, number>> {
  const raw = await redis.hGetAll(voteKeys.tally(utcDay))
  return Object.fromEntries(
    THEME_KEYS.map((themeKey) => {
      const value = Number(raw[themeKey] ?? 0)
      return [themeKey, Number.isFinite(value) && value >= 0 ? value : 0]
    }),
  ) as Record<ThemeKey, number>
}

export async function getCurrentDailyRunConfig(
  redis: Pick<VoteRedisLike, 'get'>,
): Promise<StoredDailyRunConfig | null> {
  const raw = await redis.get(voteKeys.currentConfig)
  if (!raw) return null
  const parsed = JSON.parse(raw) as StoredDailyRunConfig
  if (
    !parsed.postId ||
    !parsed.date ||
    !parsed.votingWindow?.opensAt ||
    !parsed.votingWindow?.closesAt ||
    !Array.isArray(parsed.commandWhitelist) ||
    !parsed.voteTally
  ) {
    throw new Error('Stored DailyRunConfig is invalid')
  }
  // Configs written before activeTheme existed default to the fallback theme.
  if (!parsed.activeTheme || !THEME_KEYS.includes(parsed.activeTheme)) {
    parsed.activeTheme = DEFAULT_THEME
  }
  return parsed
}

export async function setCurrentDailyRunConfig(
  redis: Pick<VoteRedisLike, 'set'>,
  config: StoredDailyRunConfig,
): Promise<void> {
  await redis.set(voteKeys.currentConfig, JSON.stringify(config))
}

export async function archiveDailyRunConfig(
  redis: Pick<VoteRedisLike, 'set'>,
  config: StoredDailyRunConfig,
): Promise<void> {
  await redis.set(voteKeys.history(config.date), JSON.stringify(config))
}
