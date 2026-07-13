import {
  RUN_PHASE_IDS,
  createRunPhasePlan,
  getRunPhaseSnapshot,
  validateRunPhasePlan,
  type RunPhaseId,
} from './runPhases'

export interface RunPhaseSelfTestResult {
  ok: boolean
  checkedSeeds: number
  checkedSnapshots: number
  problems: string[]
}

/** Browser/Node-safe invariants for the deterministic distance phase model. */
export function runPhaseDirectorSelfTest(): RunPhaseSelfTestResult {
  const seeds = ['cats-drama-alien', '2026-07-13', 'threadrunner', '0', 'collapse-test']
  const problems: string[] = []
  let checkedSnapshots = 0

  for (const seed of seeds) {
    const first = createRunPhasePlan(seed)
    const second = createRunPhasePlan(seed)
    if (JSON.stringify(first) !== JSON.stringify(second)) {
      problems.push(`${seed}: repeated phase generation was not deterministic`)
    }
    for (const problem of validateRunPhasePlan(first)) problems.push(`${seed}: ${problem}`)

    const boundarySnapshots = [
      getRunPhaseSnapshot(first, 0),
      getRunPhaseSnapshot(first, first.calmEndDistance - 0.001),
      getRunPhaseSnapshot(first, first.calmEndDistance),
      getRunPhaseSnapshot(first, first.pressureEndDistance - 0.001),
      getRunPhaseSnapshot(first, first.pressureEndDistance),
      getRunPhaseSnapshot(first, first.bossStartDistance),
    ]
    checkedSnapshots += boundarySnapshots.length
    const actualOrder = [
      boundarySnapshots[0]?.phase,
      boundarySnapshots[2]?.phase,
      boundarySnapshots[4]?.phase,
    ]
    if (actualOrder.join(',') !== RUN_PHASE_IDS.join(',')) {
      problems.push(`${seed}: invalid boundary transition order (${actualOrder.join(',')})`)
    }
    if (boundarySnapshots[5]?.bossReady !== true) {
      problems.push(`${seed}: boss was not ready at the boss boundary`)
    }

    let previousIndex = 0
    for (let distance = 0; distance <= first.bossStartDistance; distance += 2) {
      const snapshot = getRunPhaseSnapshot(first, distance)
      checkedSnapshots += 1
      if (snapshot.index < previousIndex || snapshot.index > previousIndex + 1) {
        problems.push(`${seed}: invalid phase transition at distance ${distance}`)
        break
      }
      if (!Number.isFinite(snapshot.visual.bossPresence)) {
        problems.push(`${seed}: non-finite visual profile at distance ${distance}`)
        break
      }
      previousIndex = snapshot.index
    }
  }

  const phasesSeen = new Set<RunPhaseId>()
  const samplePlan = createRunPhasePlan('phase-coverage')
  for (const distance of [0, samplePlan.calmEndDistance, samplePlan.pressureEndDistance]) {
    phasesSeen.add(getRunPhaseSnapshot(samplePlan, distance).phase)
  }
  for (const phase of RUN_PHASE_IDS) {
    if (!phasesSeen.has(phase)) problems.push(`coverage: missing phase ${phase}`)
  }

  return {
    ok: problems.length === 0,
    checkedSeeds: seeds.length,
    checkedSnapshots,
    problems,
  }
}
