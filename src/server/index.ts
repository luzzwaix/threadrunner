import { serve } from '@hono/node-server'
import { createServer, getServerPort, redis } from '@devvit/web/server'
import { Hono } from 'hono'
import { runRedisRoundtrip } from './core/redisHealth'
import { processCommentCreate } from './core/commentTrigger'
import type { CommentCreateEvent } from './core/voteEligibility'
import { runDailyRollover, ensureCurrentDailyRunConfig } from './core/dailyScheduler'

const app = new Hono()

// Client-facing API. The Devvit web view may only fetch `/api/*` routes.
app.get('/api/health', (c) =>
  c.json({ status: 'ok', service: 'threadrunner-server', now: new Date().toISOString() }),
)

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
    const config = await ensureCurrentDailyRunConfig(redis, postId, new Date())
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
