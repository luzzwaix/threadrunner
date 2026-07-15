import { serve } from '@hono/node-server'
import { context, createServer, getServerPort, redis } from '@devvit/web/server'
import { createThreadRunnerApp } from './app'

const app = createThreadRunnerApp({
  redis,
  getIdentity: () => ({ userId: context.userId, username: context.username }),
})

serve({
  fetch: app.fetch,
  createServer,
  port: getServerPort(),
})
