import { serve } from '@hono/node-server'
import { context, createServer, getServerPort, reddit, redis } from '@devvit/web/server'
import { createThreadRunnerApp } from './app'

const app = createThreadRunnerApp({
  redis,
  getIdentity: () => ({ userId: context.userId, username: context.username }),
  getSubredditName: () => context.subredditName,
  createCustomPost: async ({ subredditName, title, entry }) => {
    const post = await reddit.submitCustomPost({
      subredditName,
      title,
      entry,
      runAs: 'APP',
    })
    return { id: post.id, url: post.url, permalink: post.permalink }
  },
})

serve({
  fetch: app.fetch,
  createServer,
  port: getServerPort(),
})
