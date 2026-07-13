import { serve } from '@hono/node-server'
import { createServer, getServerPort, redis } from '@devvit/web/server'
import { Hono } from 'hono'
import { runRedisRoundtrip } from './core/redisHealth'
import { processCommentCreate } from './core/commentTrigger'
import type { CommentCreateEvent } from './core/voteEligibility'
import { runDailyRollover, initializeOrReplaceVotingPost } from './core/dailyScheduler'
import { getCurrentDailyRunConfig, getVoteTallies, getProfile, saveProfile, getLeaderboard, addToLeaderboard, markRunSubmitted, voteKeys } from './core/voteStore'
import { getTodayRunConfig as getLocalTodayRunConfig, getDailySeed, normalizeDailyDate } from '../domain/dailyRun'
import { defaultProfile } from '../domain/profile'
import type { DailyRunConfig, CommandVoteCounts } from '../domain/dailyRun'
import type { ThreadRunnerProfileV1 } from '../domain/profile'
import type { LeaderboardEntry } from '../platform/types'

const app = new Hono()

function convertBackendConfigToFrontend(stored: any, date?: string): DailyRunConfig {
  const day = date || stored.date || normalizeDailyDate()
  const modifiers = { curse: 'cats', trap: 'drama', blessing: 'wholesome', mutation: 'alien' } as const
  return {
    ...modifiers,
    date: day,
    seed: getDailySeed(day, modifiers),
  }
}

async function convertVoteTallyToCommandCounts(
  redis: Pick<typeof import('./core/voteStore'), 'hGetAll'>,
  date: string
): Promise<CommandVoteCounts> {
  const tally = await getVoteTallies(redis, date)
  const voters = await redis.hGetAll(voteKeys.voters(date))
  return {
    curse: { cats: tally.curse_cats || 0 },
    trap: { drama: tally.trap_drama || 0 },
    bless: { wholesome: tally.bless_wholesome || 0 },
    mutate: { alien: tally.mutate_alien || 0 },
    total: Object.values(tally).reduce((a, b) => (a as number) + (b as number), 0),
    uniqueVoters: Object.keys(voters).length,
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

app.get('/api/profile', async (c) => {
  // TODO: get user from Devvit context! For now use mock user id
  const userId = c.req.query('userId') || 'mock-user-123'
  let profile = await getProfile(redis, userId)
  if (!profile) {
    profile = defaultProfile
  }
  return c.json(profile)
})

app.post('/api/profile', async (c) => {
  const userId = c.req.query('userId') || 'mock-user-123'
  const profile = await c.req.json<ThreadRunnerProfileV1>()
  await saveProfile(redis, userId, profile)
  return c.json(profile)
})

app.post('/api/run', async (c) => {
  const entry = await c.req.json<LeaderboardEntry & { runId: string }>()
  const submitted = await markRunSubmitted(redis, entry.runId)
  if (!submitted) {
    return c.json({ error: 'Run already submitted' }, 409)
  }
  await addToLeaderboard(redis, entry)
  // TODO: update user's profile with new run!
  return c.json({ status: 'ok' })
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
    const postId = body.postId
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
