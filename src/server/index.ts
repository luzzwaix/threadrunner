import { serve } from '@hono/node-server'
import { createServer, getServerPort, redis, context } from '@devvit/web/server'
import { Hono } from 'hono'
import { runRedisRoundtrip } from './core/redisHealth'
import { processCommentCreate } from './core/commentTrigger'
import type { CommentCreateEvent } from './core/voteEligibility'
import { runDailyRollover, initializeOrReplaceVotingPost } from './core/dailyScheduler'
import {
  getCurrentDailyRunConfig,
  getVoteTallies,
  getLeaderboard,
  loadOwnedProfile,
  saveOwnedProfile,
  submitRunAtomically,
  requireAuthenticatedUserId,
  AuthenticationError,
  voteKeys,
  type VoteRedisLike,
} from './core/voteStore'
import { validateRunSubmission } from './core/runValidation'
import { getTodayRunConfig as getLocalTodayRunConfig, getDailySeed, normalizeDailyDate } from '../domain/dailyRun'
import type { DailyRunConfig, CommandVoteCounts } from '../domain/dailyRun'

const app = new Hono()

interface StoredConfigLike {
  date?: string
}

function convertBackendConfigToFrontend(stored: StoredConfigLike, date?: string): DailyRunConfig {
  const day = date || stored.date || normalizeDailyDate()
  const modifiers = { curse: 'cats', trap: 'drama', blessing: 'wholesome', mutation: 'alien' } as const
  return {
    ...modifiers,
    date: day,
    seed: getDailySeed(day, modifiers),
  }
}

async function convertVoteTallyToCommandCounts(
  redisLike: Pick<VoteRedisLike, 'hGetAll'>,
  date: string
): Promise<CommandVoteCounts> {
  const tally = await getVoteTallies(redisLike, date)
  const voters = await redisLike.hGetAll(voteKeys.voters(date))
  return {
    curse: { cats: tally.curse_cats || 0 },
    trap: { drama: tally.trap_drama || 0 },
    bless: { wholesome: tally.bless_wholesome || 0 },
    mutate: { alien: tally.mutate_alien || 0 },
    total: Object.values(tally).reduce((a, b) => (a as number) + (b as number), 0),
    uniqueVoters: Object.keys(voters).length,
  }
}

/** Returns the current request's authenticated Devvit user id, or a 401 Response to return as-is. */
function resolveAuthenticatedUserId(): { userId: string } | { errorResponse: { error: string } } {
  try {
    return { userId: requireAuthenticatedUserId(context.userId) }
  } catch (error) {
    if (error instanceof AuthenticationError) return { errorResponse: { error: error.message } }
    throw error
  }
}

// Client-facing API. The Devvit web view may only fetch `/api/*` routes.
app.get('/api/health', (c) =>
  c.json({ status: 'ok', service: 'threadrunner-server', now: new Date().toISOString() }),
)

app.get('/api/daily-run', async (c) => {
  const dateParam = c.req.query('date')
  const date = dateParam ? normalizeDailyDate(dateParam) : normalizeDailyDate()
  const storedConfig = await getCurrentDailyRunConfig(redis)
  if (storedConfig) {
    return c.json(convertBackendConfigToFrontend(storedConfig, date))
  }
  return c.json(getLocalTodayRunConfig(date))
})

app.get('/api/community-results', async (c) => {
  const dateParam = c.req.query('date')
  const date = dateParam ? normalizeDailyDate(dateParam) : normalizeDailyDate()
  const storedConfig = await getCurrentDailyRunConfig(redis)
  const votes = storedConfig
    ? await convertVoteTallyToCommandCounts(redis, storedConfig.date)
    : {
        curse: { cats: 0 },
        trap: { drama: 0 },
        bless: { wholesome: 0 },
        mutate: { alien: 0 },
        total: 0,
        uniqueVoters: 0,
      }
  const tomorrow = getLocalTodayRunConfig(normalizeDailyDate(new Date(Date.now() + 86400000)))
  return c.json({
    sourceDate: date,
    votes,
    winners: { curse: 'cats', trap: 'drama', blessing: 'wholesome', mutation: 'alien' },
    tomorrow,
  })
})

// Identity always comes from Devvit's authenticated request context.
// ?userId= is never read — a query override can never select someone
// else's profile because the route does not look at it at all.
app.get('/api/profile', async (c) => {
  const auth = resolveAuthenticatedUserId()
  if ('errorResponse' in auth) return c.json(auth.errorResponse, 401)
  const profile = await loadOwnedProfile(redis, auth.userId)
  return c.json(profile)
})

app.post('/api/profile', async (c) => {
  const auth = resolveAuthenticatedUserId()
  if ('errorResponse' in auth) return c.json(auth.errorResponse, 401)

  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400)
  }

  const saved = await saveOwnedProfile(redis, auth.userId, body)
  return c.json(saved)
})

app.post('/api/run', async (c) => {
  const auth = resolveAuthenticatedUserId()
  if ('errorResponse' in auth) return c.json(auth.errorResponse, 401)

  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400)
  }

  // Validation happens BEFORE any Redis write, and userId is always forced
  // to the authenticated identity — a spoofed body.userId is ignored, never
  // trusted. The runId is only claimed after the payload passes validation.
  const validation = validateRunSubmission(body, auth.userId)
  if (!validation.ok) {
    return c.json({ error: 'Invalid run submission', details: validation.errors }, 400)
  }

  const result = await submitRunAtomically(redis, validation.value)
  if (result.status === 'duplicate') {
    return c.json({ error: 'Run already submitted' }, 409)
  }
  return c.json({ status: 'ok', leaderboard: result.leaderboard })
})

app.get('/api/leaderboard', async (c) => {
  const limit = Number(c.req.query('limit')) || 20
  const entries = await getLeaderboard(redis, limit)
  return c.json(entries)
})

// Moderator menu action verifying live Redis read/write inside Devvit.
app.post('/internal/menu/redis-check', async (c) => {
  try {
    const result = await runRedisRoundtrip(redis)
    return c.json({ showToast: { text: `ThreadRunner Redis OK: ${result.summary}`, appearance: 'success' } })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return c.json({ showToast: { text: `ThreadRunner Redis check failed: ${message}`, appearance: 'error' } })
  }
})

// Moderator menu action initializing the voting post.
app.post('/internal/menu/initialize-voting-post', async (c) => {
  try {
    const body = await c.req.json()
    const postId = typeof body === 'object' && body !== null ? (body as { postId?: string }).postId : undefined
    if (!postId) throw new Error('No postId provided')
    const config = await initializeOrReplaceVotingPost(redis, postId, new Date())
    return c.json({
      showToast: { text: `ThreadRunner voting post initialized: ${config.postId}`, appearance: 'success' }
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return c.json({ showToast: { text: `ThreadRunner init failed: ${message}`, appearance: 'error' } })
  }
})

// Immutable CommentCreate events only; edits cannot re-count because no
// CommentUpdate trigger is registered in devvit.json.
app.post('/internal/triggers/on-comment-create', async (c) => {
  const event = await c.req.json<CommentCreateEvent>()
  const result = await processCommentCreate(redis, event, ['threadrunner-bot'])
  return c.json(result)
})

app.post('/internal/scheduler/daily-rollover', async (c) => {
  const result = await runDailyRollover(redis)
  return c.json(result)
})

serve({
  fetch: app.fetch,
  createServer,
  port: getServerPort(),
})
