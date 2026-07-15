# AGENT_PROGRESS

Memory file for the Devvit backend task. Read this first in every new session.
Task spec: build Devvit Web backend (comment-vote parsing, Redis storage,
daily scheduler, game endpoints) for ThreadRunner. Branch: `feature/devvit-voting`
(based on `completion/showcase-pass`).

## Session checklist (current topics)

1. [x] Merge fresh `completion/showcase-pass` into `feature/devvit-voting` — `b54d1f7`
   (clean merge, no conflicts; brought Thread Cat visual commits `052e0dd`, `4ee5731`)
2. [x] Bootstrap first DailyRunConfig — `ensureCurrentDailyRunConfig` in
   `dailyScheduler.ts`; the first CommentCreate on any post creates a default
   config (activeTheme: curse_cats) keyed to that post and UTC day, so real
   comments always match. Added `activeTheme` to `StoredDailyRunConfig`
   (legacy configs normalize to curse_cats on read).
3. [x] Fix scheduler — rollover now refuses to run while `current.date >=`
   today's UTC day (`day-not-finished`), so a duplicate invocation cannot skip
   a day ahead. 0-vote day: previous winner keeps the crown (tie-break never
   runs on an all-zero tally); no history at all → curse_cats. The new day's
   config carries `activeTheme` = yesterday's winner. Tests cover all paths.
4. [ ] Redis transactions — use official Devvit trigger types instead of the
   hand-rolled `CommentCreateEvent`; atomic vote writes (atomics already done in `f1aca63`)
5. [ ] API endpoints — current daily run, player profile, mutations; then
   devvit build && playtest manual verification
6. [ ] `npm run check` clean (was green after items 1-2)
7. [ ] Push branch + Draft PR into `completion/showcase-pass` (NO merge)

## Earlier checkpoints (previous sessions)

**Checkpoint 1 (Devvit skeleton) — DONE, pushed as `f8ecf18`.**
**Vote command parsing + eligibility (spec section 2) — DONE, pushed as `2618445`.**
**Atomic Redis vote storage + trigger wiring (spec section 3) — DONE, pushed as `f1aca63`.**
**Daily scheduler + exact backend DailyRunConfig schema (spec section 4) — DONE, `11a2c1b`.**

- `src/server/core/voteCommands.ts`: closed whitelist parser
  (`!curse cats`/`!trap drama`/`!bless wholesome`/`!mutate alien`),
  first-recognized-command-wins, fenced code blocks stripped,
  case-insensitive but only exact whitelist pairs valid, `utcDayOf` helper.
- `src/server/core/voteEligibility.ts`: `evaluateCommentVote` applies all
  payload-level rules: top-level only (`parentId === postId`), daily-post
  check, bot/AutoModerator block list, banned/spam/suspended authors
  rejected, removed comments rejected. Structural `CommentCreateEvent`
  type mirrors devvit.events.v1alpha.CommentCreate — no Devvit imports,
  fully unit-tested (31 cases in scripts/run-server-tests.ts).
- `src/server/core/voteStore.ts`: Redis keys, `StoredDailyRunConfig`, config
  persistence, tally reads, and race-free vote recording. `WATCH` covers both
  voters + tally hashes; voter claim and `hIncrBy` execute together in one
  `MULTI/EXEC`; conflicts retry up to five times. Duplicate author/day votes
  are rejected before transaction. A 12-way concurrency test proves one count.
- `src/server/core/commentTrigger.ts` + route in `src/server/index.ts`: loads
  active config, applies eligibility, verifies payload UTC day equals active
  `votingDay`, then records atomically. No config and invalid events are ignored.
  Edit re-count is impossible: only CommentCreate is subscribed.
- `memoryRedis` now models strings, hashes, WATCH versions, transactions and
  atomic EXEC for deterministic race tests.
- Corrected `StoredDailyRunConfig` to the exact task schema: date, postId,
  votingWindow, commandWhitelist, voteTally, uniqueVoters, winningTheme,
  tieBreakApplied, lockedAt.
- `dailyScheduler.ts`: max tally winner; ties prefer themes with the fewest
  wins in seven archived days; remaining tie uses stable FNV-1a seeded by
  `postId + date` (never Math.random). Rollover locks/archives the old config,
  opens the next UTC window, and clears next-day tally/voter keys. The backend
  carries postId forward because the task does not specify creating Reddit posts.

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

Game endpoints + local dev fallback (spec sections 5-6).

## Next steps

1. **Game endpoints + player persistence**: current DailyRunConfig, Reddit
   user, best score/distance/run count, permanent mutations.
2. **Local browser fallback**: preserve `npm run dev` without Reddit context;
   then final check, docs, commit and push.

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
