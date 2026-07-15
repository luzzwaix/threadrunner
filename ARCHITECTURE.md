# ThreadRunner Backend Architecture

Backend for ThreadRunner, a Devvit Web game on Reddit. The React + Three.js + Vite
client is untouched; this document covers only the server side.

## Stack

- **Devvit Web** (`devvit` 0.13.x, `@devvit/web/server`) — Reddit app platform.
- **Hono** + `@hono/node-server` — HTTP routing inside the Devvit server bundle.
- **Redis** — via `@devvit/web/server` `redis` client (Devvit-managed).
- **Vite** — two builds: client (`dist/client`) and server SSR bundle (`dist/server/index.cjs`).

## Folder structure (server side)

```
devvit.json                  Devvit app manifest: builds, permissions, triggers, scheduler
vite.server.config.ts        Vite SSR build for the server entry -> dist/server/index.cjs
tsconfig.server.json         Typecheck config for src/server (node types)
src/
  server/
    index.ts                 Hono app + Devvit serve(); all endpoints registered here
    core/
      redisHealth.ts         Redis read/write roundtrip (platform-agnostic via RedisLike)
      voteCommands.ts        Strict closed-whitelist comment parser
      voteEligibility.ts     Payload-level voting rules
      voteStore.ts           Atomic Redis vote tally + DailyRunConfig persistence
      commentTrigger.ts      CommentCreate orchestration
      dailyScheduler.ts      UTC rollover, seven-day tie-break, archive/reset
    testing/
      memoryRedis.ts         In-memory Redis/transaction mock for tests / local dev
  domain/                    Pure game/domain logic (pre-existing, shared with client)
  platform/                  Client-side platform abstraction (pre-existing)
scripts/
  run-server-tests.ts        Server test runner (uses memoryRedis, no Devvit context)
```

## Endpoint layout

Devvit only allows the web view client to call `/api/*`; platform-invoked hooks
live under `/internal/*` and are wired in `devvit.json`:

| Route | Invoked by | Purpose |
|---|---|---|
| `GET /api/health` | game client | liveness check |
| `POST /internal/menu/redis-check` | moderator menu item | live Redis read/write verification, responds with toast |
| `POST /internal/triggers/on-comment-create` | Reddit `onCommentCreate` trigger | validates and atomically records one vote per author/day |
| `POST /internal/scheduler/daily-rollover` | Devvit cron `0 0 * * *` (UTC midnight) | daily voting rollover (stub — later checkpoint) |

## Planned data flow: Reddit comment → DailyRunConfig

1. User leaves a **top-level** comment with a whitelisted command
   (`!curse cats`, `!trap drama`, `!bless wholesome`, `!mutate alien`)
   on the daily post.
2. Reddit fires `onCommentCreate` → `/internal/triggers/on-comment-create`.
3. Parser validates: first recognized command only, no code blocks, top-level
   only, author not bot/AutoModerator/banned, one vote per author per UTC day.
4. Vote recorded atomically in Redis (tally + voter set).
5. At 00:00 UTC the scheduler closes voting, picks the winner (tie-break:
   least-winning theme over last 7 days, then deterministic PRNG seeded from
   `postId + date`), archives the old `DailyRunConfig`, creates the new one.
6. The game client fetches the current `DailyRunConfig` + player profile via `/api/*`.

## Redis keys

Prefix everything with `threadrunner:`.

| Key | Type | Purpose |
|---|---|---|
| `threadrunner:health:roundtrip` | string | health-check write/read timestamp |
| `threadrunner:health:counter` | int | health-check invocation counter |
| `threadrunner:votes:tally:<date>` | hash | per-theme vote tally for the UTC day |
| `threadrunner:votes:voters:<date>` | set-like hash | author id → immutable vote metadata; dedup source |
| `threadrunner:run:config:current` | json string | current DailyRunConfig + Reddit post/voting day |
| `threadrunner:run:history:<date>` | json string | archived DailyRunConfig per day |
| _planned:_ `threadrunner:winners:recent` | json string | last 7 winners for tie-break rotation |
| _planned:_ `threadrunner:profile:<userId>` | json string | player best score/distance/runs |
| _planned:_ `threadrunner:mutations:<userId>` | json string | player permanent mutations |

## Local dev / testing strategy

- `npm run dev` (Vite client) keeps working without any Reddit context: the
  client will use a mock/fallback DailyRunConfig (existing `src/platform`
  local platform; server fallback endpoint comes with the game-endpoint checkpoint).
- Server logic is written against the minimal `RedisLike` interface
  (`src/server/core/redisHealth.ts`), so tests run against
  `src/server/testing/memoryRedis.ts` with zero Devvit dependencies.
- `npm run test` = domain tests + server tests. `npm run check` = typecheck + both builds.
