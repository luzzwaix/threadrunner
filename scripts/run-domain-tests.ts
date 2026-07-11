import assert from 'node:assert/strict'
import { MOCK_COMMUNITY_COMMENTS } from '../src/data/mockCommunity'
import {
  calculateTomorrowConfig,
  countCommandVotes,
  getDailySeed,
  getTodayRunConfig,
  parseCommunityCommands,
} from '../src/domain/dailyRun'
import { createDefaultProfile, migrateProfile, recordCompletedRun } from '../src/domain/profile'
import { runDirectorSelfTest } from '../src/game/director.selftest'
import { createLocalPlatform, MemoryStorage } from '../src/platform/localPlatform'

function testDirector() {
  const result = runDirectorSelfTest()
  assert.equal(result.ok, true, result.problems.join('\n'))
  assert.equal(result.checkedSeeds, 5)
  assert.equal(result.checkedBeats, 360)
  return `${result.checkedSeeds} seeds / ${result.checkedBeats} beats`
}

function testCommunityDomain() {
  const commands = parseCommunityCommands(MOCK_COMMUNITY_COMMENTS)
  const votes = countCommandVotes(commands)
  assert.deepEqual(votes, {
    curse: { cats: 3 },
    trap: { drama: 4 },
    bless: { wholesome: 2 },
    mutate: { alien: 3 },
    total: 12,
    uniqueVoters: 8,
  })
  assert.deepEqual(
    parseCommunityCommands([
      { id: 'bad-1', author: 'noise', body: '!curse dogs\n!trap drama please\nI vote !mutate alien' },
    ]),
    [],
  )
  const sameVoter = countCommandVotes(parseCommunityCommands([
    { id: 'one', authorId: 'same', body: '!curse cats\n!curse cats\n!bless wholesome' },
    { id: 'two', authorId: 'same', body: '!trap drama\n!mutate alien' },
  ]))
  assert.equal(sameVoter.curse.cats, 1)
  assert.equal(sameVoter.uniqueVoters, 1)
  assert.equal(sameVoter.total, 4)

  const today = getTodayRunConfig('2026-07-12')
  assert.equal(today.blessing, 'wholesome')
  assert.equal(today.seed, getDailySeed('2026-07-12', today))
  assert.equal(today.seed, getTodayRunConfig('2026-07-12').seed)
  const tomorrow = calculateTomorrowConfig(votes, '2026-07-12')
  assert.equal(tomorrow.date, '2026-07-13')
  assert.equal(tomorrow.blessing, 'wholesome')
  return `${votes.total} valid commands / ${votes.uniqueVoters} voices`
}

function testProfileDomain() {
  const config = getTodayRunConfig('2026-07-12')
  const profile = createDefaultProfile(new Date('2026-07-12T10:00:00.000Z'))
  const run = {
    id: 'run-idempotent',
    date: config.date,
    score: 420,
    echo: 7,
    deathCause: 'cat-pounce',
    config,
    completedAt: '2026-07-12T10:04:00.000Z',
  }
  const first = recordCompletedRun(profile, run)
  const repeated = recordCompletedRun(first.profile, run)
  assert.equal(repeated.profile.totalRuns, 1)
  assert.equal(repeated.profile.totalEcho, 7)
  assert.equal(repeated.profile.runHistory.length, 1)
  assert.equal(repeated.mutationUnlocked, null)

  const second = recordCompletedRun(first.profile, {
    ...run,
    id: 'run-next',
    completedAt: '2026-07-12T10:08:00.000Z',
  })
  assert.equal(second.profile.totalRuns, 2)
  assert.equal(second.profile.mutations.length, 1, 'same death family must not duplicate its mutation')

  const migrated = migrateProfile({
    runHistory: [{
      id: 'legacy',
      date: '2026-07-10',
      score: 12,
      echo: 1,
      deathCause: 'reply-wall',
      config: { curse: 'cats', trap: 'drama', mutation: 'alien', date: '2026-07-10', seed: 'legacy-seed' },
      completedAt: '2026-07-10T12:00:00.000Z',
    }],
  }, { now: new Date('2026-07-12T10:00:00.000Z') })
  assert.equal(migrated.runHistory[0]?.config.blessing, 'wholesome')
  assert.equal(migrated.runHistory[0]?.config.seed, 'legacy-seed')
  return 'idempotency / mutation dedupe / legacy config migration'
}

async function testPlatformFallback() {
  const storage = new MemoryStorage()
  const platform = createLocalPlatform({
    storage,
    now: () => new Date('2026-07-12T10:00:00.000Z'),
  })
  const results = await platform.getCommunityResults('2026-07-11')
  assert.equal(results.votes.total, 12)
  assert.equal(results.winners.blessing, 'wholesome')
  assert.equal(results.tomorrow.date, '2026-07-12')
  const snapshot = await platform.getVoteSnapshot('2026-07-11')
  assert.equal(snapshot?.votes.uniqueVoters, 8)
  return 'mock comments / vote snapshot / tomorrow config'
}

const results = [
  ['director', testDirector()],
  ['community', testCommunityDomain()],
  ['profile', testProfileDomain()],
  ['platform', await testPlatformFallback()],
]

for (const [name, detail] of results) console.log(`PASS ${name}: ${detail}`)
console.log(`PASS all domain checks (${results.length} groups)`)
