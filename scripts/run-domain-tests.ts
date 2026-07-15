import assert from 'node:assert/strict'
import { MOCK_COMMUNITY_COMMENTS } from '../src/data/mockCommunity'
import {
  ACTIVE_THEME_KEYS,
  calculateTomorrowConfig,
  countCommandVotes,
  getDailySeed,
  getTodayRunConfig,
  parseCommunityCommands,
} from '../src/domain/dailyRun'
import {
  createDefaultProfile,
  loadProfile,
  migrateProfile,
  recordCompletedRun,
  recordSuccessfulRun,
  saveProfile,
} from '../src/domain/profile'
import { runDirectorSelfTest } from '../src/game/director.selftest'
import { generateDirectorPlan, validateDirectorPlan, type HazardKind } from '../src/game/director'
import {
  gravityFieldAffectsPlayer,
  hazardDepthTolerance,
  hazardLateralDistance,
  hazardLateralTolerance,
  laneFloatToX,
} from '../src/game/collision'
import { createLocalPlatform, MemoryStorage } from '../src/platform/localPlatform'
import { runPhaseDirectorSelfTest } from '../src/experience/runPhases.selftest'
import { runBossDirectorSelfTest } from '../src/boss/bossDirector.selftest'
import {
  MAX_FRACTURE_FRAGMENTS,
  MIN_FRACTURE_FRAGMENTS,
  ThreadCatFracturePool,
  runFracturePoolSelfTest,
} from '../src/effects/fracturePool'
import { runDeathEchoSelfTest } from '../src/memory/deathEcho'
import { runThreadCatRigSelfTest } from '../src/character/rig.selftest'
import { advanceRunProgress } from '../src/game/runProgress'
import { initialPickupKind, recycledPickupKind } from '../src/game/themeInfluence'
import { selectRuntimePlatformMode } from '../src/platform/runtimePlatform'

function testDirector() {
  const result = runDirectorSelfTest()
  assert.equal(result.ok, true, result.problems.join('\n'))
  assert.equal(result.checkedSeeds, 5)
  assert.equal(result.checkedBeats, 360)
  return `${result.checkedSeeds} seeds / ${result.checkedBeats} beats`
}

function testCollisionFairness() {
  const yarn = {
    kind: 'yarn_ball',
    blockedLanes: [0],
    motion: { type: 'roll_lane_change', fromLane: 0, toLane: 1, laneChangeProgress: 0.5, anticipationSeconds: 0.4 },
    laneFloat: 0.5,
    z: 2.45,
  } as const
  assert.equal(laneFloatToX(0.5), -1.125)
  assert.equal(hazardLateralDistance(yarn, -1.125), 0, 'moving Yarn hitbox must follow its visible midpoint')
  assert.equal(hazardLateralDistance(yarn, -2.25), 1.125, 'moving Yarn must not snap its hitbox back to a lane')
  assert.ok(hazardLateralTolerance('yarn_ball') < 0.7)
  assert.ok(hazardDepthTolerance('orbiting_shards') <= 0.64)

  const orbit = {
    kind: 'orbiting_shards',
    blockedLanes: [0, 2],
    motion: { type: 'orbiting_shards', openingLane: 1, angularSpeed: 1 },
    laneFloat: 0,
    z: 2.45,
  } as const
  assert.equal(hazardLateralDistance(orbit, 0), 2.25, 'Orbit opening must leave its declared safe lane untouched')

  const gravity = {
    kind: 'gravity_distortion',
    blockedLanes: [2],
    motion: { type: 'gravity_distortion', pullTowardLane: 2, gravityScale: 0.72, durationSeconds: 1.2 },
    laneFloat: 2,
    z: 0,
  } as const
  assert.equal(gravityFieldAffectsPlayer(gravity, 2.25, 2.45), true)
  assert.equal(gravityFieldAffectsPlayer(gravity, 0, 2.45), false, 'Gravity must not pull the safe center lane')
  assert.equal(gravityFieldAffectsPlayer({ ...gravity, z: 3.2 }, 2.25, 2.45), false, 'Gravity must release after the collision plane')
  return 'continuous moving hitboxes / safe openings / scoped gravity'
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

function testActiveThemeInfluence() {
  const families: Record<Exclude<(typeof ACTIVE_THEME_KEYS)[number], 'bless_wholesome'>, ReadonlySet<HazardKind>> = {
    curse_cats: new Set(['yarn_ball', 'cat_pounce', 'laser_sweep']),
    trap_drama: new Set(['reply_wall', 'argument_burst', 'thread_split']),
    mutate_alien: new Set(['watching_eye', 'gravity_distortion', 'orbiting_shards']),
  }
  const seed = 'theme-influence-regression'
  const serializedPlans = new Set<string>()

  for (const [activeTheme, family] of Object.entries(families) as Array<[
    keyof typeof families,
    ReadonlySet<HazardKind>,
  ]>) {
    const first = generateDirectorPlan(seed, 180, { activeTheme })
    const second = generateDirectorPlan(seed, 180, { activeTheme })
    assert.deepEqual(first, second, `${activeTheme} plan must be deterministic`)
    assert.deepEqual(validateDirectorPlan(first), [], `${activeTheme} plan must preserve fairness`)
    serializedPlans.add(JSON.stringify(first))

    const primaryKinds = first.slice(5).flatMap((beat) => beat.hazards[0]?.kind ?? [])
    const matching = primaryKinds.filter((kind) => family.has(kind)).length
    const nonMatchingFamilies = ACTIVE_THEME_KEYS
      .filter((theme): theme is keyof typeof families => theme !== 'bless_wholesome' && theme !== activeTheme)
      .map((theme) => primaryKinds.filter((kind) => families[theme].has(kind)).length)
    assert.ok(
      nonMatchingFamilies.every((count) => matching > count),
      `${activeTheme} must visibly bias its primary hazard family`,
    )
  }

  assert.equal(serializedPlans.size, 3, 'different active hazard themes must change deterministic run output')
  const catConfig = getTodayRunConfig('2026-07-12', 'curse_cats')
  const wholesomeConfig = getTodayRunConfig('2026-07-12', 'bless_wholesome')
  assert.notEqual(catConfig.seed, wholesomeConfig.seed, 'blessing winner must participate in the Daily seed')
  const defaultOpeningShields = Array.from({ length: 18 }, (_, id) => initialPickupKind('curse_cats', id))
    .filter((kind) => kind === 'thread_shield').length
  const wholesomeOpeningShields = Array.from({ length: 18 }, (_, id) => initialPickupKind('bless_wholesome', id))
    .filter((kind) => kind === 'thread_shield').length
  assert.equal(defaultOpeningShields, 1)
  assert.equal(wholesomeOpeningShields, 3)
  assert.equal(recycledPickupKind('curse_cats', 3), 'echo')
  assert.equal(recycledPickupKind('bless_wholesome', 3), 'thread_shield')
  return '3 deterministic hazard biases / fairness retained / Wholesome adds shield support'
}

function testRuntimePlatformSelection() {
  assert.equal(selectRuntimePlatformMode('localhost', true), 'local')
  assert.equal(selectRuntimePlatformMode('127.0.0.1', true), 'local')
  assert.equal(selectRuntimePlatformMode('::1', true), 'local')
  assert.equal(selectRuntimePlatformMode('localhost', false), 'api', 'production localhost must not use mocks')
  assert.equal(selectRuntimePlatformMode('threadrunner.reddit.com', true), 'api', 'non-loopback dev host must use API')
  assert.equal(selectRuntimePlatformMode('localhost', true, true), 'api', 'forced API QA must not use mocks')
  return 'loopback development only / deployed and forced modes use API'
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
  assert.equal(first.mutationChanged?.kind, 'unlocked')
  assert.equal(first.mutationChanged?.depth, 1)
  assert.equal(first.mutationUnlocked?.id, 'cat-scratch')
  const repeated = recordCompletedRun(first.profile, run)
  assert.equal(repeated.profile.totalRuns, 1)
  assert.equal(repeated.profile.totalEcho, 7)
  assert.equal(repeated.profile.runHistory.length, 1)
  assert.equal(repeated.mutationUnlocked, null)
  assert.equal(repeated.mutationChanged, null)
  assert.equal(repeated.profile.mutations[0]?.depth, 1, 'an exact duplicate run must not deepen a mutation')

  const second = recordCompletedRun(first.profile, {
    ...run,
    id: 'run-next',
    completedAt: '2026-07-12T10:08:00.000Z',
  })
  assert.equal(second.profile.totalRuns, 2)
  assert.equal(second.profile.mutations.length, 1, 'same death family must not duplicate its mutation')
  assert.equal(second.mutationUnlocked, null)
  assert.equal(second.mutationChanged?.kind, 'deepened')
  assert.equal(second.mutationChanged?.previousDepth, 1)
  assert.equal(second.mutationChanged?.depth, 2)
  assert.equal(second.mutationChanged?.memory.lastRunId, 'run-next')
  assert.equal(second.mutationChanged?.memory.lastDeathCause, 'cat-pounce')
  assert.equal(second.profile.runHistory[0]?.mutationAffected, 'cat-scratch')
  assert.equal(second.profile.runHistory[0]?.mutationDepth, 2)

  const persisted = migrateProfile(second.profile, { now: new Date('2026-07-12T10:12:00.000Z') })
  assert.equal(persisted.mutations.length, 1)
  assert.equal(persisted.mutations[0]?.depth, 2)
  assert.equal(persisted.mutations[0]?.lastRunId, 'run-next')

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
  assert.equal(migrated.runHistory[0]?.config.activeTheme, 'curse_cats')
  assert.equal(migrated.runHistory[0]?.config.seed, 'legacy-seed')
  assert.equal(migrated.runHistory[0]?.mutationAffected, null)
  assert.equal(migrated.runHistory[0]?.outcome, 'death', 'legacy run memories must migrate as deaths')

  const migratedMutation = migrateProfile({
    mutations: [{
      id: 'reply-burn',
      unlockedAt: '2026-07-10T12:00:00.000Z',
      runDate: '2026-07-10',
      deathCause: 'reply-wall',
      runId: 'legacy-mutation',
    }],
  }, { now: new Date('2026-07-12T10:00:00.000Z') }).mutations[0]
  assert.equal(migratedMutation?.depth, 1)
  assert.equal(migratedMutation?.lastChangedAt, '2026-07-10T12:00:00.000Z')
  assert.equal(migratedMutation?.lastDeathCause, 'reply-wall')
  assert.equal(migratedMutation?.lastRunId, 'legacy-mutation')
  return 'idempotency / mutation depth / legacy config migration'
}

function testVictorySimulationFreeze() {
  const completed = {
    distance: 951.625,
    elapsedSeconds: 72.4,
    deltaSeconds: 1 / 60,
    dailyComplete: true,
  }
  let snapshot = advanceRunProgress(completed)
  for (let frame = 0; frame < 3_600; frame += 1) {
    snapshot = advanceRunProgress({
      distance: snapshot.distance,
      elapsedSeconds: snapshot.elapsedSeconds,
      deltaSeconds: 1 / 60,
      dailyComplete: true,
    })
  }
  assert.equal(snapshot.advanced, false)
  assert.equal(snapshot.distance, completed.distance)
  assert.equal(snapshot.elapsedSeconds, completed.elapsedSeconds)
  assert.equal(snapshot.speed, 0)
  assert.equal(snapshot.travel, 0)

  const active = advanceRunProgress({ ...completed, dailyComplete: false })
  assert.equal(active.advanced, true)
  assert.ok(active.distance > completed.distance)
  assert.ok(active.elapsedSeconds > completed.elapsedSeconds)
  return '3,600 post-victory frames remain frozen / active frame advances'
}

function testSuccessfulRunPersistence() {
  const storage = new MemoryStorage()
  const config = getTodayRunConfig('2026-07-12')
  const profile = createDefaultProfile(new Date('2026-07-12T10:00:00.000Z'))
  const run = {
    id: '2026-07-12-survived-42',
    date: config.date,
    score: 1_240,
    echo: 16,
    config,
    completedAt: '2026-07-12T10:02:00.000Z',
  }
  const first = recordSuccessfulRun(profile, run)
  assert.equal(first.recorded, true)
  assert.equal(first.profile.totalRuns, 1)
  assert.equal(first.profile.totalEcho, 16)
  assert.equal(first.profile.bestScore, 1_240)
  assert.equal(first.profile.currentStreak, 1)
  assert.equal(first.profile.runHistory.length, 1)
  assert.deepEqual(first.profile.completedDailyRunIds, [run.id])
  assert.equal(first.memory?.outcome, 'survived')
  assert.equal(first.memory?.deathCause, 'thread-survived')
  assert.equal(first.memory?.mutationAffected, null)
  assert.equal(first.memory?.mutationDepth, 0)
  assert.equal(first.profile.mutations.length, 0, 'survival must not manufacture a death mutation')

  const duplicate = recordSuccessfulRun(first.profile, run)
  assert.equal(duplicate.recorded, false)
  assert.equal(duplicate.memory, null)
  assert.equal(duplicate.profile.totalRuns, 1)
  assert.equal(duplicate.profile.totalEcho, 16)
  assert.equal(duplicate.profile.runHistory.length, 1)

  assert.equal(saveProfile(duplicate.profile, storage), true)
  const reloaded = loadProfile(storage)
  assert.equal(reloaded.totalRuns, 1)
  assert.equal(reloaded.runHistory.length, 1)
  assert.equal(reloaded.runHistory[0]?.outcome, 'survived')
  assert.deepEqual(reloaded.completedDailyRunIds, [run.id])
  assert.equal(reloaded.mutations.length, 0)

  let retained = reloaded
  for (let index = 0; index < 55; index += 1) {
    retained = recordSuccessfulRun(retained, {
      ...run,
      id: `later-daily-run-${index}`,
      completedAt: `2026-07-12T11:${String(index).padStart(2, '0')}:00.000Z`,
    }).profile
  }
  assert.equal(retained.runHistory.some((memory) => memory.id === run.id), false, 'old run should leave capped history')
  const afterEvictionReplay = recordSuccessfulRun(retained, run)
  assert.equal(afterEvictionReplay.recorded, false, 'durable Daily Run ledger must outlive visible history')
  assert.equal(afterEvictionReplay.profile.totalRuns, 56)
  return 'success recorded once / reload + history eviction remain idempotent'
}

async function testPlatformFallback() {
  const storage = new MemoryStorage()
  const platform = createLocalPlatform({
    storage,
    now: () => new Date('2026-07-12T10:00:00.000Z'),
  })
  const results = await platform.getCommunityResults('2026-07-11')
  const today = await platform.getTodayRunConfig('2026-07-12')
  assert.equal(results.votes.total, 12)
  assert.equal(results.winners.blessing, 'wholesome')
  assert.equal(results.tomorrow.date, '2026-07-12')
  assert.deepEqual(today, results.tomorrow, 'local Today config must reflect the same previous-day mock vote result')
  const snapshot = await platform.getVoteSnapshot('2026-07-11')
  assert.equal(snapshot?.votes.uniqueVoters, 8)
  return 'mock comments / vote snapshot / tomorrow config'
}

function testRunPhases() {
  const result = runPhaseDirectorSelfTest()
  assert.equal(result.ok, true, result.problems.join('\n'))
  assert.equal(result.checkedSeeds, 5)
  assert.ok(result.checkedSnapshots > 100)
  return `${result.checkedSeeds} seeds / ${result.checkedSnapshots} distance snapshots`
}

function testBossDirector() {
  const result = runBossDirectorSelfTest()
  assert.equal(result.ok, true, result.problems.join('\n'))
  assert.equal(result.checkedSeeds, 5)
  assert.equal(result.checkedAttacks, 15)
  assert.equal(result.checkedWindows, 40)
  return `${result.checkedSeeds} seeds / ${result.checkedAttacks} attacks / ${result.checkedWindows} safe windows`
}

function testFracturePool() {
  const result = runFracturePoolSelfTest()
  assert.equal(result.passed, true)
  assert.equal(result.fragmentCount, 112)
  assert.equal(result.deterministic, true)
  assert.equal(result.finiteTransforms, true)
  assert.equal(result.reusedBuffers, true)
  assert.equal(result.reconstructed, true)
  assert.deepEqual(result.phasesVisited, ['impact', 'fracture', 'orbit', 'reconstruct', 'complete'])
  assert.equal(new ThreadCatFracturePool(1).count, MIN_FRACTURE_FRAGMENTS)
  assert.equal(new ThreadCatFracturePool(999).count, MAX_FRACTURE_FRAGMENTS)
  return `${result.fragmentCount} pooled fragments / deterministic / finite / reusable`
}

function testDeathEcho() {
  const result = runDeathEchoSelfTest()
  assert.ok(result.samples > 0 && result.samples <= 68)
  assert.ok(result.serializedBytes < 7000)
  assert.ok(result.windowSeconds <= 6.61)
  assert.equal(result.collisionParticipation, false)
  assert.equal(result.terminalPosePreserved, true)
  return `${result.samples} samples / ${result.serializedBytes} bytes / non-colliding`
}

function testThreadCatRig() {
  const result = runThreadCatRigSelfTest()
  assert.equal(result.boneCount, 26)
  assert.equal(result.normalizedSkinning, true)
  assert.equal(result.validMutationSockets, 6)
  assert.equal(result.visibleMutationLayers, 6)
  assert.equal(result.distinctDepthStates, 5)
  assert.equal(result.animation.statesSampled, 14)
  assert.equal(result.animation.finitePoses, true)
  assert.equal(result.animation.ownershipValid, true)
  assert.equal(result.animation.contactWindowsValid, true)
  assert.equal(result.animation.laneReversalAccepted, true)
  assert.equal(result.animation.jumpStatesValid, true)
  assert.equal(result.animation.deathLockHolds, true)
  assert.equal(result.animation.reconstructionStable, true)
  assert.equal(result.animation.deterministic, true)
  return '26 bones / authored animation states / contact + reversal + death lock'
}

const results = [
  ['director', testDirector()],
  ['collision', testCollisionFairness()],
  ['community', testCommunityDomain()],
  ['active theme', testActiveThemeInfluence()],
  ['runtime platform', testRuntimePlatformSelection()],
  ['profile', testProfileDomain()],
  ['victory freeze', testVictorySimulationFreeze()],
  ['successful run', testSuccessfulRunPersistence()],
  ['platform', await testPlatformFallback()],
  ['run phases', testRunPhases()],
  ['boss director', testBossDirector()],
  ['fracture pool', testFracturePool()],
  ['death echo', testDeathEcho()],
  ['Thread Cat rig', testThreadCatRig()],
]

for (const [name, detail] of results) console.log(`PASS ${name}: ${detail}`)
console.log(`PASS all domain checks (${results.length} groups)`)
