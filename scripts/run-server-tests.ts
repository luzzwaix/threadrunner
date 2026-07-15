import assert from 'node:assert/strict'
import { runRedisRoundtrip } from '../src/server/core/redisHealth'
import { parseVoteCommand, stripCodeBlocks, utcDayOf } from '../src/server/core/voteCommands'
import {
  evaluateCommentVote,
  type CommentCreateEvent,
} from '../src/server/core/voteEligibility'
import { processCommentCreate } from '../src/server/core/commentTrigger'
import {
  createOpenDailyRunConfig,
  runDailyRollover,
  selectWinningTheme,
} from '../src/server/core/dailyScheduler'
import {
  getCurrentDailyRunConfig,
  clampLeaderboardLimit,
  getVoteTallies,
  recordVote,
  setCurrentDailyRunConfig,
  voteKeys,
  requireAuthenticatedUserId,
  AuthenticationError,
  loadOwnedProfile,
  saveOwnedProfile,
  submitRunAtomically,
  getLeaderboard,
  type StoredDailyRunConfig,
} from '../src/server/core/voteStore'
import { validateRunSubmission } from '../src/server/core/runValidation'
import { createThreadRunnerApp, type RequestIdentity } from '../src/server/app'
import { createDefaultProfile } from '../src/domain/profile'
import { getTodayRunConfig, type DailyRunConfig } from '../src/domain/dailyRun'
import { createMemoryRedis } from '../src/server/testing/memoryRedis'

async function testRedisRoundtrip(): Promise<string> {
  const redis = createMemoryRedis()
  const fixedNow = () => new Date('2026-07-13T12:00:00.000Z')

  const first = await runRedisRoundtrip(redis, fixedNow)
  assert.equal(first.read, first.written)
  assert.equal(first.counter, 1)

  const second = await runRedisRoundtrip(redis, fixedNow)
  assert.equal(second.counter, 2, 'counter must persist between roundtrips')

  const state = redis.dump()
  assert.equal(state['threadrunner:health:roundtrip'], first.written)
  assert.equal(state['threadrunner:health:counter'], '2')
  return `roundtrip write/read verified, counter persisted (${second.counter})`
}

function testVoteCommandParser(): string {
  // The four whitelisted commands, exact form.
  assert.equal(parseVoteCommand('!curse cats'), 'curse_cats')
  assert.equal(parseVoteCommand('!trap drama'), 'trap_drama')
  assert.equal(parseVoteCommand('!bless wholesome'), 'bless_wholesome')
  assert.equal(parseVoteCommand('!mutate alien'), 'mutate_alien')

  // Case-insensitive, whitespace-tolerant, embedded in prose.
  assert.equal(parseVoteCommand('please !CURSE   Cats today'), 'curse_cats')

  // Only exact whitelist pairs are commands.
  assert.equal(parseVoteCommand('!curse drama'), null)
  assert.equal(parseVoteCommand('!bless cats'), null)
  assert.equal(parseVoteCommand('!banana split'), null)
  assert.equal(parseVoteCommand('curse cats'), null, 'missing ! prefix is not a command')
  assert.equal(parseVoteCommand(''), null)

  // First recognized command wins; later ones are ignored.
  assert.equal(parseVoteCommand('!trap drama and also !curse cats'), 'trap_drama')
  // Unknown "!x y" tokens do not block a later valid command.
  assert.equal(parseVoteCommand('!hello world then !mutate alien'), 'mutate_alien')

  // Code blocks are intentionally ignored.
  assert.equal(parseVoteCommand('```\n!curse cats\n```'), null)
  assert.equal(parseVoteCommand('```!trap drama``` but really !bless wholesome'), 'bless_wholesome')
  assert.equal(parseVoteCommand('```unterminated fence !curse cats'), null)
  assert.equal(stripCodeBlocks('a ```x``` b'), 'a   b')

  // UTC day derivation.
  assert.equal(utcDayOf(Date.UTC(2026, 6, 13, 23, 59, 59)), '2026-07-13')
  assert.equal(utcDayOf(Date.UTC(2026, 6, 14, 0, 0, 0)), '2026-07-14')

  return '16 parser cases (whitelist, first-wins, code blocks, utc day)'
}

function makeEvent(overrides: {
  body?: string
  parentId?: string
  authorName?: string
  banned?: boolean
  spam?: boolean
  suspended?: boolean
  deleted?: boolean
  commentSpam?: boolean
  postId?: string
}): CommentCreateEvent {
  const postId = overrides.postId ?? 't3_daily1'
  return {
    comment: {
      id: 't1_c1',
      parentId: overrides.parentId ?? postId,
      postId,
      body: overrides.body ?? '!curse cats',
      deleted: overrides.deleted,
      spam: overrides.commentSpam,
      createdAt: Date.UTC(2026, 6, 13, 10, 30, 0),
    },
    author: {
      id: 't2_author1',
      name: overrides.authorName ?? 'regular_user',
      banned: overrides.banned,
      spam: overrides.spam,
      suspended: overrides.suspended,
    },
    post: { id: postId },
  }
}

function testVoteEligibility(): string {
  const options = { dailyPostId: 't3_daily1', blockedAuthorNames: ['threadrunner-bot'] }

  // Happy path: top-level valid command on the daily post.
  const ok = evaluateCommentVote(makeEvent({}), options)
  assert.ok(ok.eligible)
  assert.equal(ok.themeKey, 'curse_cats')
  assert.equal(ok.authorId, 't2_author1')
  assert.equal(ok.utcDay, '2026-07-13')

  const expectIneligible = (event: CommentCreateEvent, reason: string) => {
    const result = evaluateCommentVote(event, options)
    assert.ok(!result.eligible, `expected ineligible (${reason})`)
    assert.equal(result.reason, reason)
  }

  // Replies to comments are not votes.
  expectIneligible(makeEvent({ parentId: 't1_parent' }), 'not-top-level')
  // Votes on a different post do not count.
  expectIneligible(makeEvent({ postId: 't3_other' }), 'wrong-post')
  // The game bot and AutoModerator never vote.
  expectIneligible(makeEvent({ authorName: 'AutoModerator' }), 'author-is-bot')
  expectIneligible(makeEvent({ authorName: 'ThreadRunner-Bot' }), 'author-is-bot')
  // Banned / shadowbanned / suspended accounts never vote.
  expectIneligible(makeEvent({ banned: true }), 'author-not-in-good-standing')
  expectIneligible(makeEvent({ spam: true }), 'author-not-in-good-standing')
  expectIneligible(makeEvent({ suspended: true }), 'author-not-in-good-standing')
  // Removed/spam comments never vote.
  expectIneligible(makeEvent({ deleted: true }), 'comment-removed')
  expectIneligible(makeEvent({ commentSpam: true }), 'comment-removed')
  // No command, or command only inside a code block.
  expectIneligible(makeEvent({ body: 'nice run today!' }), 'no-command')
  expectIneligible(makeEvent({ body: '```\n!curse cats\n```' }), 'no-command')
  // Missing payload pieces.
  expectIneligible({ author: makeEvent({}).author }, 'missing-comment')
  expectIneligible({ comment: makeEvent({}).comment }, 'missing-author')

  return '15 eligibility cases (top-level, bots, standing, code blocks, payload)'
}

async function testVoteStore(): Promise<string> {
  const redis = createMemoryRedis()
  const baseVote = {
    eligible: true as const,
    themeKey: 'curse_cats' as const,
    authorId: 't2_author1',
    authorName: 'regular_user',
    commentId: 't1_c1',
    postId: 't3_daily1',
    utcDay: '2026-07-13',
  }

  const first = await recordVote(redis, baseVote)
  assert.deepEqual(first, { recorded: true, tally: 1 })
  const duplicate = await recordVote(redis, { ...baseVote, themeKey: 'trap_drama' })
  assert.deepEqual(duplicate, { recorded: false, reason: 'already-voted' })

  const secondAuthor = await recordVote(redis, {
    ...baseVote,
    authorId: 't2_author2',
    commentId: 't1_c2',
  })
  assert.deepEqual(secondAuthor, { recorded: true, tally: 2 })
  assert.deepEqual(await getVoteTallies(redis, baseVote.utcDay), {
    curse_cats: 2,
    trap_drama: 0,
    bless_wholesome: 0,
    mutate_alien: 0,
  })
  assert.equal(Object.keys(redis.dumpHash(voteKeys.voters(baseVote.utcDay))).length, 2)

  // Race test: many deliveries for one author must produce exactly one vote.
  const raced = await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      recordVote(redis, {
        ...baseVote,
        authorId: 't2_racer',
        commentId: `t1_race${index}`,
        themeKey: 'bless_wholesome',
      }),
    ),
  )
  assert.equal(raced.filter((result) => result.recorded).length, 1)
  assert.equal((await getVoteTallies(redis, baseVote.utcDay)).bless_wholesome, 1)

  return 'atomic voter claim + tally, duplicate and 12-way race verified'
}

async function testDailyConfigAndTrigger(): Promise<string> {
  const redis = createMemoryRedis()
  const config: StoredDailyRunConfig = createOpenDailyRunConfig('2026-07-13', 't3_daily1')
  await setCurrentDailyRunConfig(redis, config)
  assert.deepEqual(await getCurrentDailyRunConfig(redis), config)

  const recorded = await processCommentCreate(redis, makeEvent({}), ['threadrunner-bot'])
  assert.deepEqual(recorded, { status: 'recorded', themeKey: 'curse_cats', tally: 1 })
  assert.deepEqual(await processCommentCreate(redis, makeEvent({}), ['threadrunner-bot']), {
    status: 'duplicate',
    reason: 'already-voted',
  })
  assert.deepEqual(await processCommentCreate(redis, makeEvent({ parentId: 't1_parent' })), {
    status: 'ignored',
    reason: 'not-top-level',
  })

  // No bootstrap: with no config stored, the first comment is ignored.
  const noConfigRedis = createMemoryRedis()
  const bootstrapNow = new Date('2026-07-13T10:30:00.000Z')
  assert.deepEqual(
    await processCommentCreate(noConfigRedis, makeEvent({}), [], bootstrapNow),
    { status: 'ignored', reason: 'no-config-initialized' },
  )

  // Initialize via initializeOrReplaceVotingPost.
  const initializedConfig = await import('../src/server/core/dailyScheduler').then(m => m.initializeOrReplaceVotingPost(noConfigRedis, 't3_daily1', bootstrapNow))
  assert.ok(initializedConfig)
  assert.equal(initializedConfig.postId, 't3_daily1')
  assert.equal(initializedConfig.date, '2026-07-13')
  assert.equal(initializedConfig.activeTheme, 'curse_cats')
  assert.equal(initializedConfig.lockedAt, '')

  // Now that config is initialized, comment should be processed.
  const nowWithConfig = await processCommentCreate(noConfigRedis, makeEvent({}), [], bootstrapNow)
  assert.deepEqual(nowWithConfig, { status: 'recorded', themeKey: 'curse_cats', tally: 1 })

  return 'DailyRunConfig persistence, initialize flow and trigger-to-Redis verified'
}

async function testDailyScheduler(): Promise<string> {
  const noTie = selectWinningTheme(
    { curse_cats: 4, trap_drama: 2, bless_wholesome: 1, mutate_alien: 0 },
    [],
    'seed',
  )
  assert.deepEqual(noTie, {
    winningTheme: 'curse_cats',
    tieBreakApplied: false,
    finalists: ['curse_cats'],
  })

  // Tied tally: the theme with fewer wins in the seven-day history wins.
  const rotation = selectWinningTheme(
    { curse_cats: 5, trap_drama: 5, bless_wholesome: 1, mutate_alien: 0 },
    ['curse_cats', 'curse_cats', 'trap_drama'],
    'seed',
  )
  assert.equal(rotation.winningTheme, 'trap_drama')
  assert.equal(rotation.tieBreakApplied, true)

  // Still tied: stable seed always returns the same finalist, never Math.random().
  const deterministicA = selectWinningTheme(
    { curse_cats: 0, trap_drama: 0, bless_wholesome: 0, mutate_alien: 0 },
    [],
    't3_daily12026-07-13',
  )
  const deterministicB = selectWinningTheme(
    { curse_cats: 0, trap_drama: 0, bless_wholesome: 0, mutate_alien: 0 },
    [],
    't3_daily12026-07-13',
  )
  assert.deepEqual(deterministicA, deterministicB)
  assert.ok(deterministicA.finalists.includes(deterministicA.winningTheme))

  const redis = createMemoryRedis()
  const current = createOpenDailyRunConfig('2026-07-13', 't3_daily1')
  await setCurrentDailyRunConfig(redis, current)
  await recordVote(redis, {
    eligible: true,
    themeKey: 'curse_cats',
    authorId: 't2_a',
    authorName: 'a',
    commentId: 't1_a',
    postId: current.postId,
    utcDay: current.date,
  })
  await recordVote(redis, {
    eligible: true,
    themeKey: 'curse_cats',
    authorId: 't2_b',
    authorName: 'b',
    commentId: 't1_b',
    postId: current.postId,
    utcDay: current.date,
  })

  const rollover = await runDailyRollover(redis, new Date('2026-07-14T00:00:00.000Z'))
  assert.equal(rollover.status, 'rolled-over')
  assert.equal(rollover.archived?.winningTheme, 'curse_cats')
  assert.equal(rollover.archived?.uniqueVoters, 2)
  assert.equal(rollover.archived?.voteTally.curse_cats, 2)
  assert.equal(rollover.archived?.lockedAt, '2026-07-14T00:00:00.000Z')
  assert.equal(rollover.current?.date, '2026-07-14')
  assert.equal(rollover.current?.winningTheme, '')
  assert.deepEqual(await getVoteTallies(redis, '2026-07-14'), {
    curse_cats: 0,
    trap_drama: 0,
    bless_wholesome: 0,
    mutate_alien: 0,
  })
  const archivedRaw = await redis.get(voteKeys.history('2026-07-13'))
  assert.ok(archivedRaw)
  assert.equal((JSON.parse(archivedRaw) as StoredDailyRunConfig).winningTheme, 'curse_cats')
  // The new day RUNS yesterday's winner.
  assert.equal(rollover.current?.activeTheme, 'curse_cats')

  // Idempotency BY DATE: a duplicate scheduler invocation on the same UTC day
  // must not lock the freshly opened day and skip ahead.
  const duplicate = await runDailyRollover(redis, new Date('2026-07-14T00:05:00.000Z'))
  assert.deepEqual(duplicate, { status: 'ignored', reason: 'day-not-finished' })
  const afterDuplicate = await getCurrentDailyRunConfig(redis)
  assert.equal(afterDuplicate?.date, '2026-07-14')
  assert.equal(afterDuplicate?.lockedAt, '')

  // Zero-vote day: previous winner keeps the crown, tie-break must not run.
  const zeroVotes = await runDailyRollover(redis, new Date('2026-07-15T00:00:00.000Z'))
  assert.equal(zeroVotes.status, 'rolled-over')
  assert.equal(zeroVotes.archived?.winningTheme, 'curse_cats')
  assert.equal(zeroVotes.archived?.tieBreakApplied, false)

  // Zero-vote day with NO history at all falls back to the default theme.
  const emptyRedis = createMemoryRedis()
  await setCurrentDailyRunConfig(emptyRedis, createOpenDailyRunConfig('2026-07-13', 't3_x'))
  const coldStart = await runDailyRollover(emptyRedis, new Date('2026-07-14T00:00:00.000Z'))
  assert.equal(coldStart.status, 'rolled-over')
  assert.equal(coldStart.archived?.winningTheme, 'curse_cats')
  assert.equal(coldStart.archived?.tieBreakApplied, false)

  return 'max tally, 7-day rotation, date idempotency, 0-vote fallback, archive and reset verified'
}

function testRequireAuthenticatedUserId(): string {
  assert.throws(() => requireAuthenticatedUserId(undefined), AuthenticationError)
  assert.throws(() => requireAuthenticatedUserId(null), AuthenticationError)
  assert.throws(() => requireAuthenticatedUserId(''), AuthenticationError)
  assert.equal(requireAuthenticatedUserId('t2_abc'), 't2_abc')
  return 'missing/empty authenticated user id rejected; valid id passed through unchanged'
}

async function testProfileOwnership(): Promise<string> {
  const redis = createMemoryRedis()

  // No stored profile yet -> default profile, not an error.
  const defaultForA = await loadOwnedProfile(redis, 't2_userA')
  assert.equal(defaultForA.totalRuns, 0)
  assert.equal(defaultForA.bestScore, 0)

  // User A saves their own profile.
  const savedA = await saveOwnedProfile(redis, 't2_userA', {
    ...createDefaultProfile(),
    bestScore: 42,
    totalRuns: 3,
  })
  assert.equal(savedA.bestScore, 42)

  // A route only ever passes the AUTHENTICATED id into these helpers (never
  // a query/body userId), so simulating "user B's own authenticated
  // request" here means calling with a different userId string. B must see
  // their own empty default profile, never A's data — this is what makes
  // "?userId=B" impossible to use as a cross-user read/write in the route.
  const defaultForB = await loadOwnedProfile(redis, 't2_userB')
  assert.equal(defaultForB.bestScore, 0, 'user B must not see user A profile data')

  const reloadedA = await loadOwnedProfile(redis, 't2_userA')
  assert.equal(reloadedA.bestScore, 42, 'user A profile persists under their own key')

  await redis.set(voteKeys.profile('t2_legacy'), JSON.stringify({
    bestScore: 77,
    mutations: [],
    runHistory: [],
  }))
  const migratedOnRead = await loadOwnedProfile(redis, 't2_legacy')
  assert.equal(migratedOnRead.bestScore, 77)
  assert.equal(migratedOnRead.version, 1)
  assert.deepEqual(migratedOnRead.audio, createDefaultProfile().audio)
  assert.equal(migratedOnRead.totalRuns, 0)

  // Malformed/partial input is migrated into a valid shape, not stored raw.
  const migrated = await saveOwnedProfile(redis, 't2_userC', { bestScore: -5, totalRuns: 'nope' })
  assert.equal(migrated.bestScore, 0, 'negative bestScore in raw input is normalized by migrateProfile')
  assert.equal(migrated.totalRuns, 0, 'non-numeric totalRuns in raw input is normalized by migrateProfile')

  return 'profiles isolated per authenticated userId; default and legacy profiles migrated; malformed input normalized'
}

function testRunValidation(): string {
  const validBody = {
    runId: 'run-1',
    score: 1000,
    echo: 50,
    date: '2026-07-14',
    displayName: 'Spoofed Runner',
  }

  const fixedNow = () => new Date('2026-07-14T12:34:56.000Z')
  const ok = validateRunSubmission(validBody, 't2_userA', 'AuthenticatedAlice', fixedNow)
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.value.userId, 't2_userA')
    assert.equal(ok.value.id, 'run-1')
    assert.equal(ok.value.displayName, 'AuthenticatedAlice')
    assert.equal(ok.value.createdAt, fixedNow().toISOString())
  }

  // Identity spoofing: whatever userId the client sends in the body is
  // ignored entirely; the authenticated id always wins.
  const spoofed = validateRunSubmission(
    { ...validBody, userId: 't2_attacker', displayName: 'Attacker' },
    't2_userA',
    'AuthenticatedAlice',
    fixedNow,
  )
  assert.equal(spoofed.ok, true)
  if (spoofed.ok) {
    assert.equal(spoofed.value.userId, 't2_userA')
    assert.equal(spoofed.value.displayName, 'AuthenticatedAlice')
  }

  const validate = (body: unknown) => validateRunSubmission(body, 't2_userA', 'AuthenticatedAlice', fixedNow)
  assert.equal(validate({ ...validBody, score: -5 }).ok, false, 'negative score')
  assert.equal(validate({ ...validBody, score: 50_000_000 }).ok, false, 'huge score')
  assert.equal(validate({ ...validBody, score: Number.NaN }).ok, false, 'NaN score')
  assert.equal(
    validate({ ...validBody, echo: Number.POSITIVE_INFINITY }).ok,
    false,
    'Infinity echo',
  )
  assert.equal(validate({ ...validBody, runId: '' }).ok, false, 'empty runId')
  assert.equal(validate({ ...validBody, date: '2026-13-40' }).ok, false, 'invalid date')
  assert.equal(validate({ ...validBody, score: 1.5 }).ok, false, 'non-integer score')

  return (
    'valid payload accepted with authenticated userId, username and timestamp enforced regardless of ' +
    'spoofed body identity; negative/huge/NaN/Infinity/non-integer score, empty runId, ' +
    'invalid date all rejected'
  )
}

async function testRunIdempotency(): Promise<string> {
  const redis = createMemoryRedis()
  const entry = {
    id: 'run-concurrent-1',
    userId: 't2_userA',
    displayName: 'Runner',
    score: 500,
    echo: 10,
    date: '2026-07-14',
    createdAt: new Date().toISOString(),
  }

  const [first, second] = await Promise.all([
    submitRunAtomically(redis, entry),
    submitRunAtomically(redis, entry),
  ])
  const statuses = [first.status, second.status].sort()
  assert.deepEqual(statuses, ['duplicate', 'submitted'])

  const leaderboard = await getLeaderboard(redis, 100)
  const matches = leaderboard.filter((row) => row.id === entry.id)
  assert.equal(matches.length, 1, 'exactly one leaderboard record for a duplicated runId')

  // A later, distinct runId is unaffected and can still be submitted.
  const distinct = await submitRunAtomically(redis, { ...entry, id: 'run-distinct-2', score: 10 })
  assert.equal(distinct.status, 'submitted')

  // Run ids are client-generated and only idempotent within one authenticated
  // account. Another Reddit user may legitimately generate the same id.
  const otherUser = await submitRunAtomically(redis, {
    ...entry,
    userId: 't2_userB',
    displayName: 'OtherRunner',
  })
  assert.equal(otherUser.status, 'submitted')
  const sharedIdRows = (await getLeaderboard(redis, 100)).filter((row) => row.id === entry.id)
  assert.equal(sharedIdRows.length, 2)
  assert.deepEqual(new Set(sharedIdRows.map((row) => row.userId)), new Set(['t2_userA', 't2_userB']))

  return (
    'two concurrent submissions with the same runId: exactly one submitted, ' +
    'one duplicate, exactly one same-user leaderboard record; distinct runIds and other users unaffected'
  )
}

async function responseJson<T>(response: Response): Promise<T> {
  return await response.json() as T
}

async function testApiRoutes(): Promise<string> {
  const redis = createMemoryRedis()
  const fixedNow = () => new Date('2026-07-14T12:34:56.000Z')
  let identity: RequestIdentity = { userId: 't2_userA', username: 'AuthenticatedAlice' }
  const app = createThreadRunnerApp({ redis, getIdentity: () => identity, now: fixedNow })

  const current = createOpenDailyRunConfig('2026-07-14', 't3_current', 'trap_drama')
  await setCurrentDailyRunConfig(redis, current)
  await recordVote(redis, {
    eligible: true,
    themeKey: 'trap_drama',
    authorId: 't2_voter',
    authorName: 'voter',
    commentId: 't1_vote',
    postId: current.postId,
    utcDay: current.date,
  })

  const archived: StoredDailyRunConfig = {
    ...createOpenDailyRunConfig('2026-07-13', 't3_history', 'curse_cats'),
    voteTally: {
      curse_cats: 1,
      trap_drama: 2,
      bless_wholesome: 3,
      mutate_alien: 4,
    },
    uniqueVoters: 7,
    winningTheme: 'mutate_alien',
    lockedAt: '2026-07-14T00:00:00.000Z',
  }
  await redis.set(voteKeys.history(archived.date), JSON.stringify(archived))

  const meResponse = await app.request('/api/me')
  assert.equal(meResponse.status, 200)
  assert.deepEqual(await responseJson(meResponse), {
    id: 't2_userA',
    displayName: 'AuthenticatedAlice',
  })

  const dailyResponse = await app.request('/api/daily-run')
  assert.equal(dailyResponse.status, 200)
  const daily = await responseJson<DailyRunConfig>(dailyResponse)
  assert.equal(daily.date, '2026-07-14')
  assert.equal(daily.activeTheme, 'trap_drama')
  assert.deepEqual(daily, getTodayRunConfig('2026-07-14', 'trap_drama'))
  assert.notEqual(
    daily.seed,
    getTodayRunConfig('2026-07-14', 'curse_cats').seed,
    'activeTheme must participate in the public deterministic seed',
  )

  const historicalDaily = await responseJson<DailyRunConfig>(
    await app.request('/api/daily-run?date=2026-07-13'),
  )
  assert.equal(historicalDaily.activeTheme, 'curse_cats')

  const currentResults = await responseJson<{
    sourceDate: string
    votes: { trap: { drama: number }; total: number; uniqueVoters: number }
    tomorrow: DailyRunConfig
  }>(await app.request('/api/community-results?date=2026-07-14'))
  assert.equal(currentResults.sourceDate, '2026-07-14')
  assert.equal(currentResults.votes.trap.drama, 1)
  assert.equal(currentResults.votes.total, 1)
  assert.equal(currentResults.votes.uniqueVoters, 1)
  assert.equal(currentResults.tomorrow.date, '2026-07-15')

  const historyResults = await responseJson<{
    sourceDate: string
    votes: { mutate: { alien: number }; total: number; uniqueVoters: number }
    tomorrow: DailyRunConfig
  }>(await app.request('/api/community-results?date=2026-07-13'))
  assert.equal(historyResults.sourceDate, '2026-07-13')
  assert.equal(historyResults.votes.mutate.alien, 4)
  assert.equal(historyResults.votes.total, 10)
  assert.equal(historyResults.votes.uniqueVoters, 7)
  assert.equal(historyResults.tomorrow.date, '2026-07-14')
  assert.equal(historyResults.tomorrow.activeTheme, 'mutate_alien')
  assert.equal((await app.request('/api/daily-run?date=not-a-day')).status, 400)

  const defaultProfile = await responseJson<ReturnType<typeof createDefaultProfile>>(
    await app.request('/api/profile'),
  )
  assert.equal(defaultProfile.totalRuns, 0)
  const profileToSave = { ...defaultProfile, totalRuns: 4, bestScore: 321 }
  const savedProfileResponse = await app.request('/api/profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profileToSave),
  })
  assert.equal(savedProfileResponse.status, 200)
  const reloadedProfile = await responseJson<typeof profileToSave>(await app.request('/api/profile'))
  assert.equal(reloadedProfile.totalRuns, 4)
  assert.equal(reloadedProfile.bestScore, 321)

  const runBody = {
    runId: 'shared-client-run-id',
    userId: 't2_spoofed',
    displayName: 'Spoofed Name',
    score: 999,
    echo: 12,
    date: '2026-07-14',
  }
  const submitRunRequest = () => app.request('/api/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(runBody),
  })
  const sameUserRace = await Promise.all([submitRunRequest(), submitRunRequest()])
  assert.deepEqual(sameUserRace.map((response) => response.status).sort(), [200, 409])
  const submittedRun = sameUserRace.find((response) => response.status === 200)
  assert.ok(submittedRun)
  const firstLeaderboard = (await responseJson<{ leaderboard: Array<{ userId: string; displayName: string }> }>(submittedRun)).leaderboard
  assert.equal(firstLeaderboard[0].userId, 't2_userA')
  assert.equal(firstLeaderboard[0].displayName, 'AuthenticatedAlice')

  identity = { userId: 't2_userB', username: 'AuthenticatedBob' }
  const otherUserRun = await app.request('/api/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(runBody),
  })
  assert.equal(otherUserRun.status, 200)
  const sharedRows = (await responseJson<Array<{ id: string; userId: string; displayName: string }>>(
    await app.request('/api/leaderboard?limit=9999'),
  )).filter((row) => row.id === runBody.runId)
  assert.equal(sharedRows.length, 2)
  assert.deepEqual(new Set(sharedRows.map((row) => row.displayName)), new Set(['AuthenticatedAlice', 'AuthenticatedBob']))
  assert.equal(clampLeaderboardLimit(9999), 100)
  assert.equal(clampLeaderboardLimit(-1), 20)

  await redis.set(voteKeys.leaderboard, JSON.stringify(
    Array.from({ length: 105 }, (_, index) => ({
      id: `public-${index}`,
      userId: `t2_public${index}`,
      displayName: `Runner ${index}`,
      score: 105 - index,
      echo: index,
      date: '2026-07-14',
      createdAt: fixedNow().toISOString(),
    })),
  ))
  const clampedPublicBoard = await responseJson<unknown[]>(
    await app.request('/api/leaderboard?limit=9999'),
  )
  assert.equal(clampedPublicBoard.length, 100)

  identity = {}
  for (const protectedPath of ['/api/me', '/api/profile']) {
    assert.equal((await app.request(protectedPath)).status, 401, `${protectedPath} must reject logged-out access`)
  }
  assert.equal((await app.request('/api/profile', { method: 'POST', body: '{}' })).status, 401)
  assert.equal((await app.request('/api/run', { method: 'POST', body: '{}' })).status, 401)
  assert.equal((await app.request('/api/daily-run')).status, 200)
  assert.equal((await app.request('/api/community-results')).status, 200)
  assert.equal((await app.request('/api/leaderboard')).status, 200)

  return 'injectable Hono routes verify auth, profile, daily/history reads, server-bound runs, scoped idempotency and public clamped leaderboard'
}

async function testInternalRoutesRemainConnected(): Promise<string> {
  const redis = createMemoryRedis()
  let currentTime = new Date('2026-07-13T12:00:00.000Z')
  const app = createThreadRunnerApp({
    redis,
    getIdentity: () => ({}),
    now: () => currentTime,
  })

  const health = await responseJson<{ showToast: { appearance: string } }>(
    await app.request('/internal/menu/redis-check', { method: 'POST' }),
  )
  assert.equal(health.showToast.appearance, 'success')

  const initialized = await responseJson<{ showToast: { appearance: string } }>(
    await app.request('/internal/menu/initialize-voting-post', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ postId: 't3_daily1' }),
    }),
  )
  assert.equal(initialized.showToast.appearance, 'success')

  const triggered = await responseJson<{ status: string }>(
    await app.request('/internal/triggers/on-comment-create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeEvent({})),
    }),
  )
  assert.equal(triggered.status, 'recorded')

  currentTime = new Date('2026-07-14T00:00:00.000Z')
  const rollover = await responseJson<{ status: string }>(
    await app.request('/internal/scheduler/daily-rollover', { method: 'POST' }),
  )
  assert.equal(rollover.status, 'rolled-over')

  return 'menu health/init, CommentCreate trigger and scheduler remain wired through the extracted Hono app'
}

async function testCreateDailyRunPostMenuRoute(): Promise<string> {
  const fixedNow = () => new Date('2026-07-15T09:30:00.000Z')
  const redis = createMemoryRedis()
  await setCurrentDailyRunConfig(
    redis,
    createOpenDailyRunConfig('2026-07-15', 't3_previous', 'trap_drama'),
  )

  let creationInput: {
    subredditName: string
    title: string
    entry: 'default'
  } | null = null
  const app = createThreadRunnerApp({
    redis,
    getIdentity: () => ({}),
    getSubredditName: () => ' threadrunner_game_dev ',
    createCustomPost: async (input) => {
      creationInput = input
      return {
        id: 't3_created',
        url: 'https://www.reddit.com/r/threadrunner_game_dev/comments/created/threadrunner_daily_run/',
        permalink: '/r/threadrunner_game_dev/comments/created/threadrunner_daily_run/',
      }
    },
    now: fixedNow,
  })

  const created = await responseJson<{
    showToast: { text: string; appearance: string }
    navigateTo: { url: string; permalink?: string }
  }>(await app.request('/internal/menu/create-daily-run-post', { method: 'POST' }))
  assert.deepEqual(creationInput, {
    subredditName: 'threadrunner_game_dev',
    title: 'ThreadRunner — Daily Run',
    entry: 'default',
  })
  assert.deepEqual(created, {
    showToast: {
      text: 'ThreadRunner Daily Run post created and voting initialized.',
      appearance: 'success',
    },
    navigateTo: {
      url: 'https://www.reddit.com/r/threadrunner_game_dev/comments/created/threadrunner_daily_run/',
      permalink: '/r/threadrunner_game_dev/comments/created/threadrunner_daily_run/',
    },
  })
  const activeConfig = await getCurrentDailyRunConfig(redis)
  assert.equal(activeConfig?.postId, 't3_created')
  assert.equal(activeConfig?.activeTheme, 'trap_drama', 'replacing the voting post must preserve today\'s theme')

  const failingRedis = createMemoryRedis()
  await setCurrentDailyRunConfig(
    failingRedis,
    createOpenDailyRunConfig('2026-07-15', 't3_still-active', 'mutate_alien'),
  )
  const configBeforeFailure = await failingRedis.get(voteKeys.currentConfig)
  const failingApp = createThreadRunnerApp({
    redis: failingRedis,
    getIdentity: () => ({}),
    getSubredditName: () => 'threadrunner_game_dev',
    createCustomPost: async () => {
      throw new Error('Reddit API unavailable')
    },
    now: fixedNow,
  })

  const failed = await responseJson<{
    showToast: { text: string; appearance: string }
    navigateTo?: unknown
  }>(await failingApp.request('/internal/menu/create-daily-run-post', { method: 'POST' }))
  assert.deepEqual(failed, {
    showToast: {
      text: 'ThreadRunner post creation failed: Reddit API unavailable',
      appearance: 'neutral',
    },
  })
  assert.equal(failed.navigateTo, undefined)
  assert.equal(
    await failingRedis.get(voteKeys.currentConfig),
    configBeforeFailure,
    'failed post creation must not replace the active voting configuration',
  )

  return 'moderator menu creates a default-entry custom post, activates its ID, navigates with a success toast, and preserves voting config on creation failure'
}

async function testApiThreadRunnerPlatformContract(): Promise<string> {
  const { ApiThreadRunnerPlatform } = await import('../src/platform/apiPlatform')
  const platform = new ApiThreadRunnerPlatform('/api')
  const profile = createDefaultProfile(new Date('2026-07-14T12:00:00.000Z'))
  const daily = getTodayRunConfig('2026-07-14', 'mutate_alien')
  const calls: Array<{ url: string; method: string; body: unknown }> = []
  const originalFetch = globalThis.fetch

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : null
      calls.push({ url, method, body })
      const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
        status,
        headers: { 'Content-Type': 'application/json' },
      })

      if (url === '/api/me') return json({ id: 't2_userA', displayName: 'AuthenticatedAlice' })
      if (url === '/api/daily-run?date=2026-07-14') return json(daily)
      if (url === '/api/community-results?date=2026-07-13') return json({
        sourceDate: '2026-07-13',
        votes: {
          curse: { cats: 0 },
          trap: { drama: 0 },
          bless: { wholesome: 0 },
          mutate: { alien: 0 },
          total: 0,
          uniqueVoters: 0,
        },
        winners: { curse: 'cats', trap: 'drama', blessing: 'wholesome', mutation: 'alien' },
        tomorrow: daily,
      })
      if (url === '/api/profile' && method === 'GET') return json(profile)
      if (url === '/api/profile' && method === 'POST') return json(profile)
      if (url === '/api/leaderboard?limit=7') return json([])
      if (url === '/api/run' && method === 'POST') return json({ error: 'Run already submitted' }, 409)
      return json({ error: 'Unexpected test endpoint' }, 404)
    }) as typeof fetch

    assert.deepEqual(await platform.getCurrentUser(), { id: 't2_userA', displayName: 'AuthenticatedAlice' })
    assert.deepEqual(await platform.getTodayRunConfig('2026-07-14'), daily)
    assert.equal((await platform.getCommunityResults('2026-07-13')).tomorrow.activeTheme, 'mutate_alien')
    assert.deepEqual(await platform.loadProfile(), profile)
    await platform.saveProfile(profile)
    assert.deepEqual(await platform.getLeaderboard(7), [])
    await platform.submitScore({
      id: 'run-contract-1',
      userId: 't2_spoofed-client',
      displayName: 'Spoofed Client Name',
      score: 444,
      echo: 9,
      date: '2026-07-14',
      createdAt: '2026-07-14T12:01:00.000Z',
    })

    const profilePost = calls.find((call) => call.url === '/api/profile' && call.method === 'POST')
    assert.deepEqual(profilePost?.body, profile)
    const runPost = calls.find((call) => call.url === '/api/run' && call.method === 'POST')
    assert.deepEqual(runPost?.body, {
      runId: 'run-contract-1',
      score: 444,
      echo: 9,
      date: '2026-07-14',
    })
    assert.equal(
      calls.some((call) => JSON.stringify(call.body).includes('t2_spoofed-client')),
      false,
      'API client must not send identity fields that the server owns',
    )
  } finally {
    globalThis.fetch = originalFetch
  }

  return 'client URLs and payloads match API; identity omitted; duplicate 409 resolves idempotently'
}

async function testApiThreadRunnerPlatformErrorHandling(): Promise<string> {
  const { ApiThreadRunnerPlatform } = await import('../src/platform/apiPlatform')
  const platform = new ApiThreadRunnerPlatform('/api')
  const originalFetch = globalThis.fetch

  try {
    globalThis.fetch = (async () => new Response('boom', { status: 500 })) as typeof fetch
    await assert.rejects(() => platform.loadProfile(), /HTTP 500/, 'GET failure must reject, not resolve fake JSON')

    let postWasAttempted = false
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      postWasAttempted = init?.method === 'POST'
      return new Response('nope', { status: 500 })
    }) as typeof fetch
    await assert.rejects(
      () => platform.saveProfile(createDefaultProfile()),
      /HTTP 500/,
      'POST failure must reject, not silently succeed',
    )
    assert.equal(postWasAttempted, true, 'the POST request must actually be attempted')
  } finally {
    globalThis.fetch = originalFetch
  }

  return 'ApiThreadRunnerPlatform rejects on non-2xx GET and POST responses instead of resolving fake success'
}

import { context as devvitContext, runWithContext } from '@devvit/web/server'

async function testAuthenticatedUserIdAgainstRealDevvitContextProxy(): Promise<string> {
  // context is an AsyncLocalStorage-backed Proxy (see @devvit/server/context.js):
  // reading ANY property outside of runWithContext() throws, and within it,
  // a missing userId reads as `undefined` (not a throw). Both branches must
  // reach the correct outcome through requireAuthenticatedUserId().
  const loggedInContext = {
    subredditId: 't5_test',
    subredditName: 'threadrunner-test',
    userId: 't2_userA',
    appName: 'threadrunner',
    appSlug: 'threadrunner',
    appVersion: '0.0.0-test',
    loid: undefined,
    postId: undefined,
    commentId: undefined,
    postData: undefined,
    snoovatar: undefined,
    username: 'tester',
    metadata: {},
  } as Parameters<typeof runWithContext>[0]

  const loggedOutContext = { ...loggedInContext, userId: undefined }

  const resolvedForLoggedIn = await runWithContext(loggedInContext, async () =>
    requireAuthenticatedUserId(devvitContext.userId),
  )
  assert.equal(resolvedForLoggedIn, 't2_userA')

  await assert.rejects(
    () => runWithContext(loggedOutContext, async () => requireAuthenticatedUserId(devvitContext.userId)),
    AuthenticationError,
    'logged-out Devvit context (userId undefined) must resolve to AuthenticationError, not a crash',
  )

  // Outside any runWithContext() call, the Proxy itself throws — this is why
  // production adapter reads it only inside a real Devvit request. Route
  // tests use createThreadRunnerApp's injected identity seam instead.
  assert.throws(
    () => devvitContext.userId,
    /No context found/,
    'reading context outside runWithContext throws, confirming why routes need real Devvit request scope',
  )

  return 'requireAuthenticatedUserId resolves correctly through the real AsyncLocalStorage-backed context Proxy for both logged-in and logged-out requests'
}

async function main() {
  const results: Array<[string, string]> = []
  results.push(['redis roundtrip', await testRedisRoundtrip()])
  results.push(['vote command parser', testVoteCommandParser()])
  results.push(['vote eligibility', testVoteEligibility()])
  results.push(['vote store', await testVoteStore()])
  results.push(['daily config + trigger', await testDailyConfigAndTrigger()])
  results.push(['daily scheduler', await testDailyScheduler()])
  results.push(['require authenticated user id', testRequireAuthenticatedUserId()])
  results.push(['profile ownership', await testProfileOwnership()])
  results.push(['run submission validation', testRunValidation()])
  results.push(['run submission idempotency', await testRunIdempotency()])
  results.push(['Hono API routes', await testApiRoutes()])
  results.push(['internal Hono routes', await testInternalRoutesRemainConnected()])
  results.push(['custom post menu route', await testCreateDailyRunPostMenuRoute()])
  results.push(['auth against real Devvit context proxy', await testAuthenticatedUserIdAgainstRealDevvitContextProxy()])
  results.push(['ApiThreadRunnerPlatform contract', await testApiThreadRunnerPlatformContract()])
  results.push(['ApiThreadRunnerPlatform error handling', await testApiThreadRunnerPlatformErrorHandling()])

  for (const [name, detail] of results) {
    console.log(`PASS server:${name} — ${detail}`)
  }
}

main().catch((error) => {
  console.error('SERVER TESTS FAILED')
  console.error(error)
  process.exit(1)
})
