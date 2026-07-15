import { Hono } from 'hono'
import type { UiResponse } from '@devvit/web/shared'
import {
  getTodayRunConfig,
  normalizeActiveTheme,
  normalizeDailyDate,
  type ActiveTheme,
  type CommandVoteCounts,
} from '../domain/dailyRun'
import type { RedisLike } from './core/redisHealth'
import { runRedisRoundtrip } from './core/redisHealth'
import { processCommentCreate } from './core/commentTrigger'
import type { CommentCreateEvent } from './core/voteEligibility'
import { initializeOrReplaceVotingPost, runDailyRollover } from './core/dailyScheduler'
import { getRecentWinners, selectDailyWinner } from './core/dailyScheduler'
import type { ThemeKey } from './core/voteCommands'
import { validateRunSubmission } from './core/runValidation'
import {
  AuthenticationError,
  clampLeaderboardLimit,
  getArchivedDailyRunConfig,
  getCurrentDailyRunConfig,
  getLeaderboard,
  getVoteTallies,
  loadOwnedProfile,
  requireAuthenticatedUserId,
  saveOwnedProfile,
  submitRunAtomically,
  voteKeys,
  type StoredDailyRunConfig,
  type VoteRedisLike,
} from './core/voteStore'

export interface RequestIdentity {
  userId?: string | null
  username?: string | null
}

export type ThreadRunnerServerRedis = VoteRedisLike & RedisLike

export interface CreateCustomPostInput {
  subredditName: string
  title: string
  entry: 'default'
}

export interface CreatedCustomPost {
  id: string
  url: string
  permalink?: string
}

export interface ThreadRunnerAppDependencies {
  redis: ThreadRunnerServerRedis
  getIdentity: () => RequestIdentity
  getSubredditName?: () => string | null | undefined
  createCustomPost?: (input: CreateCustomPostInput) => Promise<CreatedCustomPost>
  now?: () => Date
  blockedAuthorNames?: readonly string[]
}

interface ResolvedIdentity {
  userId: string
  username: string
}

interface ResolvedDailyConfig {
  stored: StoredDailyRunConfig | null
  isCurrent: boolean
  date: string
}

const EMPTY_VOTES: CommandVoteCounts = {
  curse: { cats: 0 },
  trap: { drama: 0 },
  bless: { wholesome: 0 },
  mutate: { alien: 0 },
  total: 0,
  uniqueVoters: 0,
}

function addUtcDays(day: string, amount: number): string {
  const date = new Date(`${day}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + amount)
  return date.toISOString().slice(0, 10)
}

function resolveIdentity(getIdentity: () => RequestIdentity): ResolvedIdentity {
  const identity = getIdentity()
  const userId = requireAuthenticatedUserId(identity.userId)
  const suppliedUsername = typeof identity.username === 'string' ? identity.username.trim() : ''
  return {
    userId,
    username: suppliedUsername ? suppliedUsername.slice(0, 64) : userId,
  }
}

async function resolveDailyConfig(
  redis: Pick<VoteRedisLike, 'get'>,
  requestedDate: string | undefined,
  now: Date,
): Promise<ResolvedDailyConfig> {
  const current = await getCurrentDailyRunConfig(redis)
  const date = requestedDate
    ? normalizeDailyDate(requestedDate)
    : current?.date ?? normalizeDailyDate(now)

  if (current?.date === date) return { stored: current, isCurrent: true, date }
  const archived = await getArchivedDailyRunConfig(redis, date)
  return { stored: archived, isCurrent: false, date }
}

function storedTheme(config: StoredDailyRunConfig | null): ActiveTheme {
  return normalizeActiveTheme(config?.activeTheme)
}

async function liveVoteCounts(
  redis: Pick<VoteRedisLike, 'hGetAll'>,
  date: string,
): Promise<CommandVoteCounts> {
  const tally = await getVoteTallies(redis, date)
  const voters = await redis.hGetAll(voteKeys.voters(date))
  return {
    curse: { cats: tally.curse_cats },
    trap: { drama: tally.trap_drama },
    bless: { wholesome: tally.bless_wholesome },
    mutate: { alien: tally.mutate_alien },
    total: Object.values(tally).reduce((sum, count) => sum + count, 0),
    uniqueVoters: Object.keys(voters).length,
  }
}

function archivedVoteCounts(config: StoredDailyRunConfig): CommandVoteCounts {
  return {
    curse: { cats: config.voteTally.curse_cats ?? 0 },
    trap: { drama: config.voteTally.trap_drama ?? 0 },
    bless: { wholesome: config.voteTally.bless_wholesome ?? 0 },
    mutate: { alien: config.voteTally.mutate_alien ?? 0 },
    total: Object.values(config.voteTally).reduce((sum, count) => sum + count, 0),
    uniqueVoters: config.uniqueVoters,
  }
}

function commandCountsToThemeTally(votes: CommandVoteCounts): Record<ThemeKey, number> {
  return {
    curse_cats: votes.curse.cats,
    trap_drama: votes.trap.drama,
    bless_wholesome: votes.bless.wholesome,
    mutate_alien: votes.mutate.alien,
  }
}

function parseLeaderboardLimit(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 20
  return clampLeaderboardLimit(Number(value))
}

/**
 * Builds the complete Hono server without importing Devvit request globals.
 * Tests inject Redis, identity and time, while index.ts supplies the real
 * request-scoped Devvit context.
 */
export function createThreadRunnerApp(dependencies: ThreadRunnerAppDependencies): Hono {
  const {
    redis,
    getIdentity,
    getSubredditName,
    createCustomPost,
    now = () => new Date(),
    blockedAuthorNames = ['threadrunner-bot'],
  } = dependencies
  const app = new Hono()

  const authenticate = (): ResolvedIdentity | null => {
    try {
      return resolveIdentity(getIdentity)
    } catch (error) {
      if (error instanceof AuthenticationError) return null
      throw error
    }
  }

  app.get('/api/health', (c) =>
    c.json({ status: 'ok', service: 'threadrunner-server', now: now().toISOString() }),
  )

  app.get('/api/me', (c) => {
    const identity = authenticate()
    if (!identity) return c.json({ error: 'Missing authenticated Devvit user' }, 401)
    return c.json({ id: identity.userId, displayName: identity.username })
  })

  app.get('/api/daily-run', async (c) => {
    try {
      const resolved = await resolveDailyConfig(redis, c.req.query('date'), now())
      return c.json(getTodayRunConfig(resolved.date, storedTheme(resolved.stored)))
    } catch (error) {
      if (error instanceof RangeError) return c.json({ error: error.message }, 400)
      throw error
    }
  })

  app.get('/api/community-results', async (c) => {
    try {
      const resolved = await resolveDailyConfig(redis, c.req.query('date'), now())
      const votes = resolved.stored
        ? resolved.isCurrent
          ? await liveVoteCounts(redis, resolved.date)
          : archivedVoteCounts(resolved.stored)
        : EMPTY_VOTES
      let nextTheme = resolved.stored?.winningTheme
        ? normalizeActiveTheme(resolved.stored.winningTheme)
        : storedTheme(resolved.stored)
      if (resolved.isCurrent && resolved.stored && !resolved.stored.winningTheme) {
        const recentWinners = await getRecentWinners(redis, resolved.date)
        nextTheme = selectDailyWinner(
          commandCountsToThemeTally(votes),
          recentWinners,
          `${resolved.stored.postId}${resolved.date}`,
        ).winningTheme
      }

      return c.json({
        sourceDate: resolved.date,
        votes,
        winners: { curse: 'cats', trap: 'drama', blessing: 'wholesome', mutation: 'alien' },
        tomorrow: getTodayRunConfig(addUtcDays(resolved.date, 1), nextTheme),
      })
    } catch (error) {
      if (error instanceof RangeError) return c.json({ error: error.message }, 400)
      throw error
    }
  })

  app.get('/api/profile', async (c) => {
    const identity = authenticate()
    if (!identity) return c.json({ error: 'Missing authenticated Devvit user' }, 401)
    return c.json(await loadOwnedProfile(redis, identity.userId))
  })

  app.post('/api/profile', async (c) => {
    const identity = authenticate()
    if (!identity) return c.json({ error: 'Missing authenticated Devvit user' }, 401)
    try {
      return c.json(await saveOwnedProfile(redis, identity.userId, await c.req.json()))
    } catch (error) {
      if (error instanceof SyntaxError) return c.json({ error: 'Invalid JSON body' }, 400)
      throw error
    }
  })

  app.post('/api/run', async (c) => {
    const identity = authenticate()
    if (!identity) return c.json({ error: 'Missing authenticated Devvit user' }, 401)

    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400)
    }

    const validation = validateRunSubmission(
      body,
      identity.userId,
      identity.username,
      now,
    )
    if (!validation.ok) {
      return c.json({ error: 'Invalid run submission', details: validation.errors }, 400)
    }

    const result = await submitRunAtomically(redis, validation.value)
    if (result.status === 'duplicate') return c.json({ error: 'Run already submitted' }, 409)
    return c.json({ status: 'ok', leaderboard: result.leaderboard })
  })

  app.get('/api/leaderboard', async (c) =>
    c.json(await getLeaderboard(redis, parseLeaderboardLimit(c.req.query('limit')))),
  )

  // Devvit-owned internal endpoints remain available to menu actions,
  // CommentCreate triggers and the daily scheduler.
  app.post('/internal/menu/create-daily-run-post', async (c) => {
    try {
      if (!getSubredditName || !createCustomPost) {
        throw new Error('Devvit custom-post service is unavailable')
      }

      const subredditName = getSubredditName()?.trim()
      if (!subredditName) throw new Error('Current subreddit is unavailable')

      const post = await createCustomPost({
        subredditName,
        title: 'ThreadRunner — Daily Run',
        entry: 'default',
      })
      const postId = post.id.trim()
      const postUrl = post.url.trim()
      if (!postId || !postUrl) throw new Error('Devvit returned an invalid custom post')

      await initializeOrReplaceVotingPost(redis, postId, now())

      const response = {
        showToast: {
          text: 'ThreadRunner Daily Run post created and voting initialized.',
          appearance: 'success',
        },
        navigateTo: post.permalink
          ? { url: postUrl, permalink: post.permalink }
          : { url: postUrl },
      } satisfies UiResponse
      return c.json(response)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const response = {
        showToast: {
          text: `ThreadRunner post creation failed: ${message}`,
          appearance: 'neutral',
        },
      } satisfies UiResponse
      return c.json(response)
    }
  })

  app.post('/internal/menu/redis-check', async (c) => {
    try {
      const result = await runRedisRoundtrip(redis, now)
      return c.json({
        showToast: { text: `ThreadRunner Redis OK: ${result.summary}`, appearance: 'success' },
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return c.json({
        showToast: { text: `ThreadRunner Redis check failed: ${message}`, appearance: 'error' },
      })
    }
  })

  app.post('/internal/menu/initialize-voting-post', async (c) => {
    try {
      const body = await c.req.json()
      const postId = typeof body === 'object' && body !== null
        ? (body as { postId?: string }).postId
        : undefined
      if (!postId) throw new Error('No postId provided')
      const config = await initializeOrReplaceVotingPost(redis, postId, now())
      return c.json({
        showToast: {
          text: `ThreadRunner voting post initialized: ${config.postId}`,
          appearance: 'success',
        },
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return c.json({
        showToast: { text: `ThreadRunner init failed: ${message}`, appearance: 'error' },
      })
    }
  })

  app.post('/internal/triggers/on-comment-create', async (c) => {
    const event = await c.req.json<CommentCreateEvent>()
    return c.json(await processCommentCreate(redis, event, blockedAuthorNames, now()))
  })

  app.post('/internal/scheduler/daily-rollover', async (c) =>
    c.json(await runDailyRollover(redis, now())),
  )

  return app
}
