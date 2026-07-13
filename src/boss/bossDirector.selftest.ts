import {
  BOSS_ATTACK_KINDS,
  advanceBossEncounter,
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
    let previousSafe: number | null = null
    for (const attack of first.attacks) {
      // Teaching cycle: one attack language, one primary window family.
      if (attack.windows.length === 0) problems.push(`${seed}: ${attack.id} has no windows`)
      if (attack.telegraphSeconds < 0.9) problems.push(`${seed}: ${attack.id} telegraph too short`)
      if (attack.recoverySeconds < 0.45) problems.push(`${seed}: ${attack.id} recovery too short`)
      // No support hazard during teaching collapse.
      if (attack.kind === 'collapse_pattern' && attack.supportHazardKind !== null) {
        problems.push(`${seed}: teaching collapse must not use support hazards`)
      }
      for (const window of attack.windows) {
        if (window.safeLanes.length === 0) problems.push(`${seed}: ${window.id} has no safe lane`)
        if (window.blockedLanes.length >= 3) problems.push(`${seed}: ${window.id} blocks every lane`)
        const safe = window.safeLanes[0]
        if (safe !== undefined && previousSafe !== null && Math.abs(safe - previousSafe) > 1) {
          problems.push(`${seed}: ${window.id} demands unreachable outer-to-outer cut`)
        }
        // Reachability: at 0.55s active with ~0.35s lane travel, one-step is always OK.
        if (safe !== undefined) previousSafe = safe
      }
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
