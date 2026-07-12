import {
  HAZARD_KINDS,
  generateDirectorPlan,
  validateDirectorPlan,
  type HazardKind,
} from './director'

export interface DirectorSelfTestResult {
  ok: boolean
  checkedSeeds: number
  checkedBeats: number
  problems: string[]
}

/** Lightweight invariant test that can run in Node or a browser without a test framework. */
export function runDirectorSelfTest(): DirectorSelfTestResult {
  const seeds = ['cats-drama-alien', '2026-07-11', 'threadrunner', '0', '4294967295']
  const problems: string[] = []
  let checkedBeats = 0

  for (const seed of seeds) {
    const first = generateDirectorPlan(seed, 72)
    const second = generateDirectorPlan(seed, 72)
    checkedBeats += first.length

    if (JSON.stringify(first) !== JSON.stringify(second)) {
      problems.push(`${seed}: repeated generation was not deterministic`)
    }
    for (const problem of validateDirectorPlan(first)) {
      problems.push(`${seed}: ${problem}`)
    }

    const present = new Set<HazardKind>(first.flatMap((beat) => beat.hazards.map((hazard) => hazard.kind)))
    for (const kind of HAZARD_KINDS) {
      if (!present.has(kind)) problems.push(`${seed}: missing hazard kind ${kind}`)
    }
    if (!first.some((beat) => beat.phase === 'recovery')) {
      problems.push(`${seed}: plan has no recovery beat`)
    }
    if ((first[0]?.encounterDistance ?? 0) < 38) {
      problems.push(`${seed}: plan violates the default safe opening`)
    }
    const openingKinds = first.slice(0, 5).map((beat) => beat.hazards[0]?.kind)
    const expectedOpening = ['yarn_ball', 'cat_pounce', 'laser_sweep', 'reply_wall', 'watching_eye']
    if (openingKinds.join(',') !== expectedOpening.join(',')) {
      problems.push(`${seed}: authored opening sequence changed (${openingKinds.join(',')})`)
    }
  }

  return {
    ok: problems.length === 0,
    checkedSeeds: seeds.length,
    checkedBeats,
    problems,
  }
}
