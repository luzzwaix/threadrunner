import { serve } from '@hono/node-server'
import { createServer, getServerPort, redis } from '@devvit/web/server'
import { Hono } from 'hono'
import { runRedisRoundtrip } from './core/redisHealth'

const app = new Hono()

// Client-facing API. The Devvit web view may only fetch `/api/*` routes.
app.get('/api/health', (c) =>
  c.json({ status: 'ok', service: 'threadrunner-server', now: new Date().toISOString() }),
)

// Moderator menu action verifying live Redis read/write inside Devvit.
app.post('/internal/menu/redis-check', async (c) => {
  try {
    const result = await runRedisRoundtrip(redis)
    return c.json({ showToast: `ThreadRunner Redis OK: ${result.summary}` })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return c.json({ showToast: `ThreadRunner Redis check failed: ${message}` })
  }
})

// Stub: comment-vote parsing is implemented in the comment-trigger checkpoint.
app.post('/internal/triggers/on-comment-create', (c) => c.json({ status: 'accepted' }))

// Stub: daily voting rollover is implemented in the scheduler checkpoint.
app.post('/internal/scheduler/daily-rollover', (c) => c.json({ status: 'accepted' }))

serve({
  fetch: app.fetch,
  createServer,
  port: getServerPort(),
})
