# AGENT_PROGRESS

Memory file for the Devvit backend task. Read this first in every new session.
Task spec: build Devvit Web backend (comment-vote parsing, Redis storage,
daily scheduler, game endpoints) for ThreadRunner. Branch: `feature/devvit-voting`
(based on `completion/showcase-pass`).

## Current status

**Checkpoint 1 (Devvit skeleton) — DONE, pending push.**

Implemented and verified:
- Devvit deps installed: `devvit@0.13.7`, `@devvit/web`, `hono`, `@hono/node-server`.
- `devvit.json` created (schema-validated fields): client build in `dist/client`,
  server bundle `dist/server/index.cjs`, permissions `redis` + `reddit`,
  `onCommentCreate` trigger and daily cron `0 0 * * *` wired to `/internal/*`
  stub endpoints, moderator menu item for Redis health check.
- Server entry `src/server/index.ts`: Hono app served via `@devvit/web/server`
  `createServer`/`getServerPort`.
- Redis read/write verified two ways:
  - unit test `scripts/run-server-tests.ts` against in-memory mock — PASS
  - live path: moderator menu → `POST /internal/menu/redis-check` →
    `runRedisRoundtrip(redis)` (usable once app is uploaded to Reddit).
- `npm run check` (tsc -b + client build + server build) — PASS.
- `npm run test` (domain + server) — PASS.

## Doing now

Committing checkpoint 1 and pushing to `feature/devvit-voting`.

## Next steps

1. **Comment trigger + command parsing** (spec section 2): whitelist
   `!curse cats | !trap drama | !bless wholesome | !mutate alien`;
   first-command-only, top-level-only, one vote per author per UTC day,
   ignore code blocks / bots / AutoModerator / banned, no edit re-count.
   Build as a pure parser module + trigger handler; unit-test the parser hard.
2. **Redis vote storage + DailyRunConfig** (spec section 3): atomic writes
   (redis.watch/multi or incrBy-based design that is race-free), schema as specified.
3. **Scheduler rollover** (spec section 4): winner selection with 7-day
   rotation tie-break, then deterministic PRNG seeded from `postId + date`.

## Key decisions (do not re-litigate)

- **Hono + @hono/node-server** for routing (matches current Devvit Web
  templates; `serve({ fetch, createServer, port: getServerPort() })`).
- **`RedisLike` interface** (`src/server/core/redisHealth.ts`): all server
  logic is written against this minimal interface so it is testable with
  `src/server/testing/memoryRedis.ts` without Devvit context. Keep doing this
  for vote storage.
- **Endpoint convention**: client-facing under `/api/*` (Devvit restriction),
  platform hooks under `/internal/*` referenced from `devvit.json`.
- **Two Vite builds**: `vite.config.ts` (client → `dist/client`),
  `vite.server.config.ts` (SSR → `dist/server/index.cjs`). `npm run check`
  runs typecheck + both builds; keep it green.
- Client/visuals (App.tsx, Three.js scene, `src/platform` local mode) are
  NOT to be modified except for wiring the game endpoint later.
- Vote-day boundary = UTC date. All scheduler logic at 00:00 UTC.

## Files created/changed in this task

| File | Purpose |
|---|---|
| `devvit.json` | Devvit manifest (builds, permissions, trigger, scheduler, menu) |
| `src/server/index.ts` | server entry: Hono routes + Devvit serve |
| `src/server/core/redisHealth.ts` | RedisLike interface + roundtrip health check |
| `src/server/testing/memoryRedis.ts` | in-memory RedisLike mock for tests |
| `scripts/run-server-tests.ts` | server test runner (redis roundtrip test) |
| `vite.server.config.ts` | SSR build config for the server bundle |
| `tsconfig.server.json` | typecheck for `src/server` (node types) |
| `tsconfig.json` / `tsconfig.app.json` / `tsconfig.node.json` | added server project ref; excluded server dir from app config |
| `vite.config.ts` | client build outDir → `dist/client` |
| `package.json` | deps + scripts: `build:client`, `build:server`, `check`, extended `test` |
| `ARCHITECTURE.md` | backend architecture, endpoints, Redis key map |

## Last known commit

(see `git log -1` on `feature/devvit-voting`; updated after each push)

## Known issues / notes

- The paste in the original spec says `feature/devvit-voding` in two places —
  that's a typo; the real branch is `feature/devvit-voting`.
- Client bundle is >500 kB (pre-existing Three.js weight) — Vite warning only,
  not a regression, do not chase it.
- `devvit playtest` / upload to Reddit hasn't been run from this environment
  (requires Reddit auth); Redis verified via mock test + the moderator menu
  endpoint is ready for live verification.
