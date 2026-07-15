import {
  BOSS_ATTACK_KINDS,
  BOSS_INTRO_SECONDS,
  BOSS_MIN_LANE_RESPONSE_SECONDS,
  BOSS_MIN_WARNING_SECONDS,
  BOSS_SURVIVAL_SECONDS,
  BOSS_WINDOW_PREVIEW_SECONDS,
  advanceBossEncounter,
  chooseBossSafeLane,
  createBossEncounterState,
  createWatchingThreadBossPlan,
  getBossFrame,
  validateBossPlan,
  type BossEncounterState,
} from './bossDirector'

export interface BossDirectorSelfTestResult {
  ok: boolean
  checkedSeeds: number
  checkedAttacks: number
  checkedWindows: number
  problems: string[]
}

/** Browser/Node-safe invariants for the complete survival encounter. */
export function runBossDirectorSelfTest(): BossDirectorSelfTestResult {
  const seeds = ['cats-drama-alien', '2026-07-13', 'threadrunner', '0', 'boss-retry']
  const problems: string[] = []
  let checkedAttacks = 0
  let checkedWindows = 0

  for (const seed of seeds) {
    const first = createWatchingThreadBossPlan(seed)
    const second = createWatchingThreadBossPlan(seed)
    if (JSON.stringify(first) !== JSON.stringify(second)) {
      problems.push(`${seed}: repeated boss generation was not deterministic`)
    }
    for (const problem of validateBossPlan(first)) problems.push(`${seed}: ${problem}`)
    checkedAttacks += first.attacks.length
    checkedWindows += first.attacks.reduce((sum, attack) => sum + attack.windows.length, 0)

    if (first.attacks.map((attack) => attack.kind).join(',') !== BOSS_ATTACK_KINDS.join(',')) {
      problems.push(`${seed}: required attack order changed`)
    }
    if (first.introSeconds !== BOSS_INTRO_SECONDS) {
      problems.push(`${seed}: protected introduction timing changed`)
    }
    if (first.survivalAtSeconds !== BOSS_SURVIVAL_SECONDS) {
      problems.push(`${seed}: encounter no longer ends at the established victory boundary`)
    }

    const introFrame = getBossFrame(first, {
      elapsedSeconds: first.introSeconds - 0.001,
      status: 'running',
      failedAtSeconds: null,
    })
    if (introFrame.stage !== 'intro' || introFrame.dangerWindow !== null || introFrame.blockedLanes.length > 0) {
      problems.push(`${seed}: damaging boss state leaked into the protected introduction`)
    }

    let routeLane: 0 | 1 | 2 = 1
    let previousWindowStart = Number.NEGATIVE_INFINITY
    for (const attack of first.attacks) {
      if (attack.telegraphSeconds < BOSS_MIN_WARNING_SECONDS) {
        problems.push(`${seed}: ${attack.id} warning is too short`)
      }
      const warningFrame = getBossFrame(first, {
        elapsedSeconds: attack.startSeconds + 0.001,
        status: 'running',
        failedAtSeconds: null,
      })
      if (warningFrame.stage !== 'telegraph' || warningFrame.dangerWindow !== null || warningFrame.blockedLanes.length > 0) {
        problems.push(`${seed}: ${attack.id} warning activates collision early`)
      }

      for (const [windowIndex, window] of attack.windows.entries()) {
        if (window.safeLanes.length === 0) problems.push(`${seed}: ${window.id} has no safe lane`)
        if (window.blockedLanes.length >= 3) problems.push(`${seed}: ${window.id} blocks every lane`)
        if (window.endSeconds - window.startSeconds + 0.001 < BOSS_MIN_LANE_RESPONSE_SECONDS) {
          problems.push(`${seed}: ${window.id} has too little response time`)
        }
        const selectedLane = chooseBossSafeLane(window, routeLane)
        if (!window.safeLanes.includes(selectedLane) || window.blockedLanes.includes(selectedLane)) {
          problems.push(`${seed}: ${window.id} has no valid ground-safe route`)
        }
        if (Math.abs(selectedLane - routeLane) > 1) {
          problems.push(`${seed}: ${window.id} requires an outer-to-outer cut`)
        }
        if (selectedLane !== routeLane && window.startSeconds - previousWindowStart + 0.001 < BOSS_MIN_LANE_RESPONSE_SECONDS) {
          problems.push(`${seed}: ${window.id} requires lane changes too close together`)
        }
        if (window.laneThreats.some((threat) => threat.lane === selectedLane)) {
          problems.push(`${seed}: ${window.id} marks its declared safe lane as dangerous`)
        }

        const nextWindow = attack.windows[windowIndex + 1]
        if (
          nextWindow
          && nextWindow.safeLanes[0] !== window.safeLanes[0]
          && window.endSeconds - window.startSeconds + 0.001 < BOSS_WINDOW_PREVIEW_SECONDS
        ) {
          problems.push(`${seed}: ${window.id} cannot preview the next safe-lane change`)
        }
        routeLane = selectedLane
        previousWindowStart = window.startSeconds
      }
    }

    const opening = first.attacks[0]
    if (opening.safeRoute.some((lane) => lane !== 1)) {
      problems.push(`${seed}: first attack does not hold one easy centre safe lane`)
    }
    if (opening.windows.some((window) => window.jumpClearableLanes.length > 0)) {
      problems.push(`${seed}: first attack incorrectly teaches a simultaneous jump response`)
    }

    const finaleFrame = getBossFrame(first, {
      elapsedSeconds: first.finaleStartSeconds + 0.1,
      status: 'running',
      failedAtSeconds: null,
    })
    const expectedFinaleLane = first.attacks[2].safeRoute[first.attacks[2].safeRoute.length - 1]
    if (finaleFrame.stage !== 'finale' || finaleFrame.finaleLane !== expectedFinaleLane) {
      problems.push(`${seed}: finale presentation does not preserve the final authored lane`)
    }

    let survived = createBossEncounterState()
    for (let index = 0; index < 200 && survived.status === 'running'; index += 1) {
      survived = advanceBossEncounter(first, survived, 0.1)
      const frame = getBossFrame(first, survived)
      if (!Number.isFinite(frame.encounterProgress) || !Number.isFinite(frame.secondsRemaining)) {
        problems.push(`${seed}: boss frame became non-finite`)
        break
      }
    }
    if (survived.status !== 'survived') problems.push(`${seed}: boss did not finish on survival`)
    if (getBossFrame(first, survived).title !== 'THREAD SURVIVED') {
      problems.push(`${seed}: survival frame has no completion title`)
    }

    const running: BossEncounterState = { elapsedSeconds: 7.25, status: 'running', failedAtSeconds: null }
    const failed = advanceBossEncounter(first, running, 0.016, { playerDied: true })
    if (failed.status !== 'failed' || failed.failedAtSeconds === null) {
      problems.push(`${seed}: player death did not fail the encounter`)
    }
    const stillFailed = advanceBossEncounter(first, failed, 20)
    if (stillFailed !== failed) problems.push(`${seed}: failed state was not terminal`)
    if (getBossFrame(first, failed).title !== 'THE RUN REMEMBERS') {
      problems.push(`${seed}: failed frame has no remembrance title`)
    }
  }

  return {
    ok: problems.length === 0,
    checkedSeeds: seeds.length,
    checkedAttacks,
    checkedWindows,
    problems,
  }
}
