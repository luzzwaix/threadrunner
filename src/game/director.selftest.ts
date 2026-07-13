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
  const seeds = [
    'cats-drama-alien',
    '2026-07-11',
    'threadrunner',
    '0',
    '4294967295',
    'baseline-2026-07-13',
    'pressure-pack',
    'collapse-route',
  ]
  const problems: string[] = []
  let checkedBeats = 0
  const expectedOpening = [
    'yarn_ball',
    'cat_pounce',
    'laser_sweep',
    'reply_wall',
    'watching_eye',
    'argument_burst',
    'thread_split',
    'orbiting_shards',
    'gravity_distortion',
  ]

  for (const seed of seeds) {
    const first = generateDirectorPlan(seed, 80)
    const second = generateDirectorPlan(seed, 80)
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
    const openingKinds = first.slice(0, 9).map((beat) => beat.hazards[0]?.kind)
    if (openingKinds.join(',') !== expectedOpening.join(',')) {
      problems.push(`${seed}: authored opening sequence changed (${openingKinds.join(',')})`)
    }

    // Safe-path guarantee across a long plan and multiple recovery cycles.
    for (const beat of first) {
      if (beat.phase === 'recovery') continue
      if (beat.safeLanes.length === 0) {
        problems.push(`${seed}/${beat.id}: no safe path`)
      }
      for (const hazard of beat.hazards) {
        if (hazard.safeLanes.length === 0) {
          problems.push(`${seed}/${hazard.id}: no counterplay`)
        }
        if (
          (hazard.motion.type === 'roll_lane_change' || hazard.motion.type === 'crouch_pounce')
          && hazard.safeLanes.includes(1)
        ) {
          const from = hazard.motion.fromLane
          const to = hazard.motion.type === 'roll_lane_change'
            ? hazard.motion.toLane
            : hazard.motion.landingLane
          if (Math.abs(from - to) === 2) {
            problems.push(`${seed}/${hazard.id}: crosses declared center safe lane`)
          }
        }
      }
    }

    // Consecutive outer-lane-only demands should never force a two-lane cut.
    let previousSafe: number | null = null
    for (const beat of first) {
      if (beat.phase === 'recovery' || beat.safeLanes.length === 0) {
        previousSafe = null
        continue
      }
      const preferred = beat.rewardLane
      if (previousSafe !== null && Math.abs(preferred - previousSafe) === 2) {
        problems.push(`${seed}/${beat.id}: consecutive outer-to-outer safe demand`)
      }
      previousSafe = preferred
    }
  }

  return {
    ok: problems.length === 0,
    checkedSeeds: seeds.length,
    checkedBeats,
    problems,
  }
}
