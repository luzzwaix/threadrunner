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
  getVoteTallies,
  recordVote,
  setCurrentDailyRunConfig,
  voteKeys,
  type StoredDailyRunConfig,
} from '../src/server/core/voteStore'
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

async function main() {
  const results: Array<[string, string]> = []
  results.push(['redis roundtrip', await testRedisRoundtrip()])
  results.push(['vote command parser', testVoteCommandParser()])
  results.push(['vote eligibility', testVoteEligibility()])
  results.push(['vote store', await testVoteStore()])
  results.push(['daily config + trigger', await testDailyConfigAndTrigger()])
  results.push(['daily scheduler', await testDailyScheduler()])

  for (const [name, detail] of results) {
    console.log(`PASS server:${name} — ${detail}`)
  }
}

main().catch((error) => {
  console.error('SERVER TESTS FAILED')
  console.error(error)
  process.exit(1)
})
