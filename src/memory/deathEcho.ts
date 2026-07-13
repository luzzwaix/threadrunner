export const DEATH_ECHO_STORAGE_KEY = 'threadrunner.deathEcho.v1'
export const DEATH_ECHO_VERSION = 1 as const
export const DEATH_ECHO_WINDOW_SECONDS = 6.5
export const DEATH_ECHO_SAMPLE_INTERVAL_SECONDS = 0.1
export const DEATH_ECHO_MAX_SAMPLES = 68
export const DEATH_ECHO_COLLISION_PARTICIPATION = false as const

export type DeathEchoSample = {
  /** Seconds relative to death. The final sample is zero. */
  timeToDeath: number
  /** Run distance relative to the death location. The final sample is zero. */
  distanceToDeath: number
  lane: number
  playerX: number
  jumpY: number
}

export type DeathEchoTrace = {
  version: typeof DEATH_ECHO_VERSION
  runSeed: string
  deathCause: string | null
  deathDistance: number
  recordedAt: string
  samples: DeathEchoSample[]
}

export type DeathEchoCapture = {
  elapsedSeconds: number
  distance: number
  lane: number
  playerX: number
  jumpY: number
}

type RecorderSample = DeathEchoCapture

export type DeathEchoRecorder = {
  readonly runSeed: string
  readonly buffer: Array<RecorderSample | undefined>
  cursor: number
  count: number
  lastAcceptedAt: number
}

export type FinalizeDeathEchoOptions = {
  elapsedSeconds?: number
  distance?: number
  deathCause?: string | null
  recordedAt?: string
}

export type DeathEchoPlayback = {
  active: boolean
  complete: boolean
  lane: number
  playerX: number
  jumpY: number
  opacity: number
  progress: number
  distanceToDeath: number
}

export interface DeathEchoStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

type SerializedDeathEcho = {
  v: number
  s: string
  c: string | null
  d: number
  a: string
  /** Compact rows: time-to-death, distance-to-death, lane, playerX, jumpY. */
  p: number[][]
}

function finite(value: number, fallback = 0) {
  return Number.isFinite(value) ? value : fallback
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.max(minimum, Math.min(maximum, value))
}

function quantize(value: number, precision = 1000) {
  return Math.round(value * precision) / precision
}

function smoothstep(value: number) {
  const n = clamp(value, 0, 1)
  return n * n * (3 - 2 * n)
}

function browserStorage(): DeathEchoStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

export function createDeathEchoRecorder(runSeed: string): DeathEchoRecorder {
  return {
    runSeed: runSeed.trim() || 'local-run',
    buffer: new Array<RecorderSample | undefined>(DEATH_ECHO_MAX_SAMPLES),
    cursor: 0,
    count: 0,
    lastAcceptedAt: Number.NEGATIVE_INFINITY,
  }
}

/**
 * Capture may be called every simulation frame. It accepts at most ten samples
 * per second and overwrites a fixed ring buffer, so a long run cannot grow it.
 */
export function captureDeathEchoSample(recorder: DeathEchoRecorder, capture: DeathEchoCapture): boolean {
  if (
    !Number.isFinite(capture.elapsedSeconds)
    || !Number.isFinite(capture.distance)
    || !Number.isFinite(capture.playerX)
    || !Number.isFinite(capture.jumpY)
  ) return false

  if (capture.elapsedSeconds + 1e-6 < recorder.lastAcceptedAt) return false
  if (capture.elapsedSeconds - recorder.lastAcceptedAt + 1e-6 < DEATH_ECHO_SAMPLE_INTERVAL_SECONDS) return false

  recorder.buffer[recorder.cursor] = {
    elapsedSeconds: capture.elapsedSeconds,
    distance: Math.max(0, capture.distance),
    lane: Math.round(clamp(finite(capture.lane, 1), 0, 2)),
    playerX: clamp(capture.playerX, -3.25, 3.25),
    jumpY: clamp(capture.jumpY, 0, 4),
  }
  recorder.cursor = (recorder.cursor + 1) % DEATH_ECHO_MAX_SAMPLES
  recorder.count = Math.min(DEATH_ECHO_MAX_SAMPLES, recorder.count + 1)
  recorder.lastAcceptedAt = capture.elapsedSeconds
  return true
}

/**
 * Writes the exact terminal pose even when it lands inside the regular 100 ms
 * sampling interval. This keeps the replay aligned with visible contact.
 */
export function captureDeathEchoTerminalSample(recorder: DeathEchoRecorder, capture: DeathEchoCapture): boolean {
  if (
    !Number.isFinite(capture.elapsedSeconds)
    || !Number.isFinite(capture.distance)
    || !Number.isFinite(capture.playerX)
    || !Number.isFinite(capture.jumpY)
    || capture.elapsedSeconds + 1e-6 < recorder.lastAcceptedAt
  ) return false

  recorder.buffer[recorder.cursor] = {
    elapsedSeconds: capture.elapsedSeconds,
    distance: Math.max(0, capture.distance),
    lane: Math.round(clamp(finite(capture.lane, 1), 0, 2)),
    playerX: clamp(capture.playerX, -3.25, 3.25),
    jumpY: clamp(capture.jumpY, 0, 4),
  }
  recorder.cursor = (recorder.cursor + 1) % DEATH_ECHO_MAX_SAMPLES
  recorder.count = Math.min(DEATH_ECHO_MAX_SAMPLES, recorder.count + 1)
  recorder.lastAcceptedAt = capture.elapsedSeconds
  return true
}

function orderedRecorderSamples(recorder: DeathEchoRecorder): RecorderSample[] {
  if (recorder.count === 0) return []
  const start = recorder.count === DEATH_ECHO_MAX_SAMPLES ? recorder.cursor : 0
  const result: RecorderSample[] = []
  for (let offset = 0; offset < recorder.count; offset += 1) {
    const sample = recorder.buffer[(start + offset) % DEATH_ECHO_MAX_SAMPLES]
    if (sample) result.push(sample)
  }
  return result
}

export function finalizeDeathEcho(
  recorder: DeathEchoRecorder,
  options: FinalizeDeathEchoOptions = {},
): DeathEchoTrace | null {
  const recorded = orderedRecorderSamples(recorder)
  const last = recorded.at(-1)
  if (!last) return null

  const deathTime = Number.isFinite(options.elapsedSeconds) ? options.elapsedSeconds as number : last.elapsedSeconds
  const deathDistance = Math.max(0, Number.isFinite(options.distance) ? options.distance as number : last.distance)
  const windowStart = deathTime - DEATH_ECHO_WINDOW_SECONDS
  const samples = recorded
    .filter((sample) => sample.elapsedSeconds >= windowStart - 1e-6 && sample.elapsedSeconds <= deathTime + 1e-6)
    .map<DeathEchoSample>((sample) => ({
      timeToDeath: quantize(Math.min(0, sample.elapsedSeconds - deathTime)),
      distanceToDeath: quantize(Math.min(0, sample.distance - deathDistance)),
      lane: sample.lane,
      playerX: quantize(sample.playerX),
      jumpY: quantize(sample.jumpY),
    }))

  if (samples.length === 0) return null
  const finalSample = samples[samples.length - 1]
  finalSample.timeToDeath = 0
  finalSample.distanceToDeath = 0

  return {
    version: DEATH_ECHO_VERSION,
    runSeed: recorder.runSeed,
    deathCause: options.deathCause?.trim() || null,
    deathDistance,
    recordedAt: options.recordedAt ?? new Date().toISOString(),
    samples,
  }
}

function isValidDate(value: string) {
  return value.length > 0 && Number.isFinite(Date.parse(value))
}

function normalizeDeathEcho(value: unknown): DeathEchoTrace | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Partial<DeathEchoTrace>
  if (
    candidate.version !== DEATH_ECHO_VERSION
    || typeof candidate.runSeed !== 'string'
    || !candidate.runSeed.trim()
    || !Number.isFinite(candidate.deathDistance)
    || typeof candidate.recordedAt !== 'string'
    || !isValidDate(candidate.recordedAt)
    || !Array.isArray(candidate.samples)
  ) return null

  const samples = candidate.samples.slice(-DEATH_ECHO_MAX_SAMPLES).map((sample) => {
    if (!sample || typeof sample !== 'object') return null
    const entry = sample as Partial<DeathEchoSample>
    if (
      !Number.isFinite(entry.timeToDeath)
      || !Number.isFinite(entry.distanceToDeath)
      || !Number.isFinite(entry.lane)
      || !Number.isFinite(entry.playerX)
      || !Number.isFinite(entry.jumpY)
    ) return null
    return {
      timeToDeath: quantize(Math.min(0, entry.timeToDeath as number)),
      distanceToDeath: quantize(Math.min(0, entry.distanceToDeath as number)),
      lane: Math.round(clamp(entry.lane as number, 0, 2)),
      playerX: quantize(clamp(entry.playerX as number, -3.25, 3.25)),
      jumpY: quantize(clamp(entry.jumpY as number, 0, 4)),
    }
  })

  if (samples.some((sample) => sample === null)) return null
  const validSamples = samples as DeathEchoSample[]
  if (validSamples.length === 0) return null
  validSamples.sort((left, right) => left.distanceToDeath - right.distanceToDeath || left.timeToDeath - right.timeToDeath)
  const finalSample = validSamples[validSamples.length - 1]
  finalSample.timeToDeath = 0
  finalSample.distanceToDeath = 0

  return {
    version: DEATH_ECHO_VERSION,
    runSeed: candidate.runSeed.trim(),
    deathCause: typeof candidate.deathCause === 'string' && candidate.deathCause.trim() ? candidate.deathCause.trim() : null,
    deathDistance: Math.max(0, candidate.deathDistance as number),
    recordedAt: candidate.recordedAt,
    samples: validSamples,
  }
}

export function serializeDeathEcho(trace: DeathEchoTrace): string {
  const normalized = normalizeDeathEcho(trace)
  if (!normalized) throw new Error('Cannot serialize an invalid Death Echo trace')
  const compact: SerializedDeathEcho = {
    v: DEATH_ECHO_VERSION,
    s: normalized.runSeed,
    c: normalized.deathCause,
    d: quantize(normalized.deathDistance),
    a: normalized.recordedAt,
    p: normalized.samples.map((sample) => [
      sample.timeToDeath,
      sample.distanceToDeath,
      sample.lane,
      sample.playerX,
      sample.jumpY,
    ]),
  }
  return JSON.stringify(compact)
}

export function deserializeDeathEcho(serialized: string): DeathEchoTrace | null {
  try {
    const compact = JSON.parse(serialized) as Partial<SerializedDeathEcho>
    if (!compact || compact.v !== DEATH_ECHO_VERSION || !Array.isArray(compact.p)) return null
    return normalizeDeathEcho({
      version: compact.v,
      runSeed: compact.s,
      deathCause: compact.c,
      deathDistance: compact.d,
      recordedAt: compact.a,
      samples: compact.p.map((row) => ({
        timeToDeath: row[0],
        distanceToDeath: row[1],
        lane: row[2],
        playerX: row[3],
        jumpY: row[4],
      })),
    })
  } catch {
    return null
  }
}

export function loadDeathEcho(storage: DeathEchoStorage | null = browserStorage()): DeathEchoTrace | null {
  if (!storage) return null
  try {
    const serialized = storage.getItem(DEATH_ECHO_STORAGE_KEY)
    return serialized ? deserializeDeathEcho(serialized) : null
  } catch {
    return null
  }
}

export function saveDeathEcho(trace: DeathEchoTrace, storage: DeathEchoStorage | null = browserStorage()): boolean {
  if (!storage) return false
  try {
    storage.setItem(DEATH_ECHO_STORAGE_KEY, serializeDeathEcho(trace))
    return true
  } catch {
    return false
  }
}

export function clearDeathEcho(storage: DeathEchoStorage | null = browserStorage()): boolean {
  if (!storage?.removeItem) return false
  try {
    storage.removeItem(DEATH_ECHO_STORAGE_KEY)
    return true
  } catch {
    return false
  }
}

/**
 * Distance-authoritative playback. The lead makes the ghost run ahead while
 * still disappearing exactly when it reaches its stored death distance.
 */
export function sampleDeathEchoAtDistance(
  trace: DeathEchoTrace,
  currentRunDistance: number,
  playbackLeadDistance = 6,
): DeathEchoPlayback {
  const samples = trace.samples
  const first = samples[0]
  const last = samples[samples.length - 1]
  const inactive: DeathEchoPlayback = {
    active: false,
    complete: false,
    lane: first?.lane ?? 1,
    playerX: first?.playerX ?? 0,
    jumpY: first?.jumpY ?? 0,
    opacity: 0,
    progress: 0,
    distanceToDeath: Number.NEGATIVE_INFINITY,
  }
  if (!first || !last || !Number.isFinite(currentRunDistance)) return inactive

  const relativeDistance = currentRunDistance + Math.max(0, playbackLeadDistance) - trace.deathDistance
  if (relativeDistance < first.distanceToDeath) return { ...inactive, distanceToDeath: relativeDistance }
  if (relativeDistance > last.distanceToDeath + 1e-6) {
    return { ...inactive, complete: true, progress: 1, distanceToDeath: relativeDistance }
  }

  let rightIndex = samples.findIndex((sample) => sample.distanceToDeath >= relativeDistance)
  if (rightIndex < 0) rightIndex = samples.length - 1
  const right = samples[rightIndex]
  const left = samples[Math.max(0, rightIndex - 1)]
  const span = Math.max(1e-6, right.distanceToDeath - left.distanceToDeath)
  const mix = rightIndex === 0 ? 0 : clamp((relativeDistance - left.distanceToDeath) / span, 0, 1)
  const totalDistance = Math.max(1e-6, last.distanceToDeath - first.distanceToDeath)
  const progress = clamp((relativeDistance - first.distanceToDeath) / totalDistance, 0, 1)
  const fadeIn = smoothstep(progress / 0.12)
  const fadeOut = smoothstep((1 - progress) / 0.16)

  return {
    active: true,
    complete: false,
    lane: mix < 0.5 ? left.lane : right.lane,
    playerX: left.playerX + (right.playerX - left.playerX) * mix,
    jumpY: left.jumpY + (right.jumpY - left.jumpY) * mix,
    opacity: Math.min(fadeIn, fadeOut),
    progress,
    distanceToDeath: relativeDistance,
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Death Echo self-test failed: ${message}`)
}

export function runDeathEchoSelfTest() {
  const recorder = createDeathEchoRecorder('self-test-seed')
  for (let frame = 0; frame <= 20 * 60; frame += 1) {
    const elapsedSeconds = frame / 60
    captureDeathEchoSample(recorder, {
      elapsedSeconds,
      distance: elapsedSeconds * 13,
      lane: Math.floor(elapsedSeconds / 1.5) % 3,
      playerX: Math.sin(elapsedSeconds) * 2.05,
      jumpY: Math.max(0, Math.sin(elapsedSeconds * 2.1)),
    })
  }

  assert(recorder.count <= DEATH_ECHO_MAX_SAMPLES, 'recorder exceeded its fixed capacity')
  const trace = finalizeDeathEcho(recorder, {
    elapsedSeconds: 20,
    distance: 260,
    deathCause: 'watching_eye',
    recordedAt: '2026-07-13T00:00:00.000Z',
  })
  assert(trace, 'finalization returned no trace')
  assert(trace.samples.length <= DEATH_ECHO_MAX_SAMPLES, 'trace exceeded maximum sample count')
  assert(trace.samples[0].timeToDeath >= -DEATH_ECHO_WINDOW_SECONDS - 0.11, 'trace exceeded time window')
  assert(trace.samples.every((sample) => Object.values(sample).every(Number.isFinite)), 'trace contains non-finite values')

  const serialized = serializeDeathEcho(trace)
  const restored = deserializeDeathEcho(serialized)
  assert(restored?.samples.length === trace.samples.length, 'compact storage round-trip changed the sample count')
  assert(serialized.length < 7000, 'compact trace unexpectedly exceeded seven kilobytes')

  const startDistance = trace.deathDistance + trace.samples[0].distanceToDeath - 6
  const start = sampleDeathEchoAtDistance(trace, startDistance, 6)
  const middle = sampleDeathEchoAtDistance(trace, trace.deathDistance - 6 - 20, 6)
  const complete = sampleDeathEchoAtDistance(trace, trace.deathDistance - 6 + 0.01, 6)
  assert(start.active, 'playback did not begin at the first recorded distance')
  assert(middle.active && Number.isFinite(middle.playerX) && Number.isFinite(middle.jumpY), 'interpolation is invalid')
  assert(complete.complete && !complete.active, 'playback did not complete after the stored death point')
  assert(DEATH_ECHO_COLLISION_PARTICIPATION === false, 'Death Echo must never participate in collision')

  const terminalRecorder = createDeathEchoRecorder('terminal-pose')
  captureDeathEchoSample(terminalRecorder, {
    elapsedSeconds: 1,
    distance: 13,
    lane: 0,
    playerX: -2.25,
    jumpY: 0,
  })
  captureDeathEchoTerminalSample(terminalRecorder, {
    elapsedSeconds: 1.05,
    distance: 13.65,
    lane: 2,
    playerX: 2.1,
    jumpY: 0.72,
  })
  const terminalTrace = finalizeDeathEcho(terminalRecorder, {
    elapsedSeconds: 1.05,
    distance: 13.65,
    deathCause: 'cat-pounce',
    recordedAt: '2026-07-13T00:00:01.000Z',
  })
  const terminal = terminalTrace?.samples.at(-1)
  assert(terminal?.lane === 2 && terminal.playerX === 2.1 && terminal.jumpY === 0.72, 'terminal pose was not preserved')

  return {
    samples: trace.samples.length,
    serializedBytes: new TextEncoder().encode(serialized).byteLength,
    windowSeconds: -trace.samples[0].timeToDeath,
    collisionParticipation: DEATH_ECHO_COLLISION_PARTICIPATION,
    terminalPosePreserved: true,
  }
}
