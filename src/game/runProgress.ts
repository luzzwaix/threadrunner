export interface RunProgressInput {
  distance: number
  elapsedSeconds: number
  deltaSeconds: number
  dailyComplete: boolean
}

export interface RunProgressSnapshot {
  advanced: boolean
  distance: number
  elapsedSeconds: number
  speed: number
  travel: number
}

/**
 * Advances the authoritative run clock and distance once per simulation frame.
 * A completed Daily Run is terminal: later frames must remain byte-stable for
 * distance and elapsed time while the completion UI is open.
 */
export function advanceRunProgress(input: RunProgressInput): RunProgressSnapshot {
  const distance = Number.isFinite(input.distance) ? Math.max(0, input.distance) : 0
  const elapsedSeconds = Number.isFinite(input.elapsedSeconds) ? Math.max(0, input.elapsedSeconds) : 0

  if (input.dailyComplete) {
    return { advanced: false, distance, elapsedSeconds, speed: 0, travel: 0 }
  }

  const deltaSeconds = Number.isFinite(input.deltaSeconds)
    ? Math.min(0.05, Math.max(0, input.deltaSeconds))
    : 0
  const speed = Math.min(18.8, 12.8 + distance * 0.008)
  const travel = speed * deltaSeconds
  return {
    advanced: true,
    distance: distance + travel,
    elapsedSeconds: elapsedSeconds + deltaSeconds,
    speed,
    travel,
  }
}
