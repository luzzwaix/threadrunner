import * as THREE from 'three'

export const MIN_FRACTURE_FRAGMENTS = 80
export const MAX_FRACTURE_FRAGMENTS = 160
export const DEFAULT_FRACTURE_FRAGMENTS = 112

export const FRACTURE_TIMELINE_MS = {
  impactEnd: 90,
  fractureEnd: 680,
  orbitEnd: 1380,
  reconstructEnd: 2540,
  completeEnd: 2780,
} as const

export const THREAD_CAT_CORE_POSITION = [0, 1.24, 0.43] as const

export type FracturePhase =
  | 'impact'
  | 'fracture'
  | 'orbit'
  | 'reconstruct'
  | 'complete'

export type FractureVector = Readonly<{ x: number; y: number; z: number }> | readonly [number, number, number]

export type FractureResetOptions = {
  seed: string | number
  cause?: string
  collisionDirection?: FractureVector
  /** Flat xyz positions sampled from the Thread Cat body geometry. */
  sourcePositions?: ArrayLike<number>
}

export type FractureFrameState = {
  phase: FracturePhase
  elapsedMs: number
  normalizedTime: number
  bodyVisibility: number
  fragmentVisibility: number
  coreIntensity: number
  mutationPulse: number
  complete: boolean
}

export type FracturePoolSelfTestResult = {
  passed: boolean
  fragmentCount: number
  deterministic: boolean
  finiteTransforms: boolean
  reusedBuffers: boolean
  reconstructed: boolean
  phasesVisited: readonly FracturePhase[]
}

const enum BodyZone {
  Pelvis,
  Torso,
  Head,
  Ear,
  Arm,
  Leg,
  Tail,
  Ribbon,
}

const ZONE_RECONSTRUCTION_ORDER: Readonly<Record<BodyZone, number>> = {
  [BodyZone.Pelvis]: 0,
  [BodyZone.Torso]: 0.04,
  [BodyZone.Head]: 0.19,
  [BodyZone.Ear]: 0.31,
  [BodyZone.Arm]: 0.25,
  [BodyZone.Leg]: 0.23,
  [BodyZone.Tail]: 0.52,
  [BodyZone.Ribbon]: 0.62,
}

const CORE_X = THREAD_CAT_CORE_POSITION[0]
const CORE_Y = THREAD_CAT_CORE_POSITION[1]
const CORE_Z = THREAD_CAT_CORE_POSITION[2]
const TAU = Math.PI * 2

function clampFragmentCount(count: number) {
  return Math.round(THREE.MathUtils.clamp(count, MIN_FRACTURE_FRAGMENTS, MAX_FRACTURE_FRAGMENTS))
}

function clamp01(value: number) {
  return Math.max(0, Math.min(1, value))
}

function easeOutCubic(value: number) {
  const inverse = 1 - clamp01(value)
  return 1 - inverse * inverse * inverse
}

function smoothstep(value: number) {
  const clamped = clamp01(value)
  return clamped * clamped * (3 - 2 * clamped)
}

function hashSeed(seed: string | number, cause: string) {
  const input = `${seed}:${cause}`
  let hash = 2166136261
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function nextRandom(state: { value: number }) {
  state.value = (state.value + 0x6d2b79f5) >>> 0
  let value = state.value
  value = Math.imul(value ^ (value >>> 15), value | 1)
  value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
  return ((value ^ (value >>> 14)) >>> 0) / 4294967296
}

function readVector(vector: FractureVector | undefined, target: Float32Array) {
  if (vector && !('x' in vector)) {
    target[0] = vector[0]
    target[1] = vector[1]
    target[2] = vector[2]
  } else if (vector) {
    target[0] = vector.x
    target[1] = vector.y
    target[2] = vector.z
  } else {
    target[0] = 1
    target[1] = 0.12
    target[2] = 0.18
  }
  const length = Math.hypot(target[0], target[1], target[2]) || 1
  target[0] /= length
  target[1] /= length
  target[2] /= length
}

function inferZone(x: number, y: number, z: number): BodyZone {
  if (z > 0.42 && x < -0.28) return BodyZone.Ribbon
  if (z > 0.38 && x > 0.22 && y < 1) return BodyZone.Tail
  if (y > 2.2 && Math.abs(x) > 0.16) return BodyZone.Ear
  if (y > 1.66) return BodyZone.Head
  if (Math.abs(x) > 0.42 && y > 0.45 && y < 1.72) return BodyZone.Arm
  if (y < 0.45) return BodyZone.Leg
  if (y < 0.88) return BodyZone.Pelvis
  return BodyZone.Torso
}

function authoredZone(index: number, count: number): BodyZone {
  const fraction = index / count
  if (fraction < 0.12) return BodyZone.Pelvis
  if (fraction < 0.32) return BodyZone.Torso
  if (fraction < 0.48) return BodyZone.Head
  if (fraction < 0.54) return BodyZone.Ear
  if (fraction < 0.66) return BodyZone.Arm
  if (fraction < 0.84) return BodyZone.Leg
  if (fraction < 0.93) return BodyZone.Tail
  return BodyZone.Ribbon
}

function writeAuthoredSource(
  target: Float32Array,
  offset: number,
  zone: BodyZone,
  random: () => number,
) {
  const side = random() < 0.5 ? -1 : 1
  const angle = random() * TAU
  const radius = Math.sqrt(random())
  let x = 0
  let y = 0
  let z = 0

  switch (zone) {
    case BodyZone.Pelvis:
      x = Math.cos(angle) * radius * 0.44
      y = 0.52 + random() * 0.4
      z = Math.sin(angle) * radius * 0.36
      break
    case BodyZone.Torso:
      x = Math.cos(angle) * radius * (0.4 + random() * 0.12)
      y = 0.9 + random() * 0.72
      z = Math.sin(angle) * radius * 0.4
      break
    case BodyZone.Head:
      x = Math.cos(angle) * radius * 0.53
      y = 1.68 + random() * 0.66
      z = -0.1 + Math.sin(angle) * radius * 0.46
      break
    case BodyZone.Ear:
      x = side * (0.2 + random() * 0.28)
      y = 2.2 + random() * 0.48
      z = -0.08 + (random() - 0.5) * 0.2
      break
    case BodyZone.Arm:
      x = side * (0.42 + random() * 0.18)
      y = 0.55 + random() * 1.05
      z = (random() - 0.5) * 0.32
      break
    case BodyZone.Leg:
      x = side * (0.13 + random() * 0.22)
      y = -0.82 + random() * 1.48
      z = -0.1 + (random() - 0.5) * 0.38
      break
    case BodyZone.Tail: {
      const progress = random()
      x = 0.2 + progress * 0.9
      y = 0.72 - Math.sin(progress * Math.PI) * 0.36
      z = 0.25 + progress * 0.3
      break
    }
    case BodyZone.Ribbon: {
      const progress = random()
      x = -0.3 - progress * 0.7
      y = 1.54 - progress * 0.88
      z = 0.32 + progress * 0.46
      break
    }
  }

  target[offset] = x
  target[offset + 1] = y
  target[offset + 2] = z
}

/**
 * Fixed-capacity deterministic fragment simulation for Thread Cat death/rebuild.
 * All frame-time work writes into preallocated typed arrays and scratch objects.
 */
export class ThreadCatFracturePool {
  readonly count: number
  readonly matrices: Float32Array
  readonly sourcePositions: Float32Array
  readonly bodyZones: Uint8Array

  private readonly direction = new Float32Array(3)
  private readonly scatterDirection: Float32Array
  private readonly orbitRadius: Float32Array
  private readonly orbitAngle: Float32Array
  private readonly orbitHeight: Float32Array
  private readonly spinAxis: Float32Array
  private readonly spinRate: Float32Array
  private readonly fragmentScale: Float32Array
  private readonly fractureDelay: Float32Array
  private readonly reconstructDelay: Float32Array
  private readonly scratchPosition = new THREE.Vector3()
  private readonly scratchScale = new THREE.Vector3()
  private readonly scratchQuaternion = new THREE.Quaternion()
  private readonly scratchEuler = new THREE.Euler()
  private readonly scratchMatrix = new THREE.Matrix4()
  private readonly frameState: FractureFrameState = {
    phase: 'impact',
    elapsedMs: 0,
    normalizedTime: 0,
    bodyVisibility: 1,
    fragmentVisibility: 0,
    coreIntensity: 1,
    mutationPulse: 0,
    complete: false,
  }
  private elapsedMs = 0

  constructor(count = DEFAULT_FRACTURE_FRAGMENTS, options: FractureResetOptions = { seed: 1 }) {
    this.count = clampFragmentCount(count)
    this.matrices = new Float32Array(this.count * 16)
    this.sourcePositions = new Float32Array(this.count * 3)
    this.bodyZones = new Uint8Array(this.count)
    this.scatterDirection = new Float32Array(this.count * 3)
    this.orbitRadius = new Float32Array(this.count)
    this.orbitAngle = new Float32Array(this.count)
    this.orbitHeight = new Float32Array(this.count)
    this.spinAxis = new Float32Array(this.count * 3)
    this.spinRate = new Float32Array(this.count)
    this.fragmentScale = new Float32Array(this.count * 3)
    this.fractureDelay = new Float32Array(this.count)
    this.reconstructDelay = new Float32Array(this.count)
    this.reset(options)
  }

  reset(options: FractureResetOptions) {
    this.elapsedMs = 0
    readVector(options.collisionDirection, this.direction)
    const randomState = { value: hashSeed(options.seed, options.cause ?? 'unknown') }
    const random = () => nextRandom(randomState)
    const externalPositions = options.sourcePositions
    const externalPointCount = externalPositions ? Math.floor(externalPositions.length / 3) : 0

    for (let index = 0; index < this.count; index += 1) {
      const offset = index * 3
      const reservedRibbon = index >= Math.floor(this.count * 0.94)
      if (externalPositions && externalPointCount > 0 && !reservedRibbon) {
        const sourceIndex = Math.floor(random() * externalPointCount) * 3
        this.sourcePositions[offset] = Number(externalPositions[sourceIndex]) || 0
        this.sourcePositions[offset + 1] = Number(externalPositions[sourceIndex + 1]) || 0
        this.sourcePositions[offset + 2] = Number(externalPositions[sourceIndex + 2]) || 0
        this.bodyZones[index] = inferZone(
          this.sourcePositions[offset],
          this.sourcePositions[offset + 1],
          this.sourcePositions[offset + 2],
        )
      } else {
        const zone = reservedRibbon ? BodyZone.Ribbon : authoredZone(index, this.count)
        this.bodyZones[index] = zone
        writeAuthoredSource(this.sourcePositions, offset, zone, random)
      }

      const jitterX = (random() - 0.5) * 1.7
      const jitterY = (random() - 0.34) * 1.35
      const jitterZ = (random() - 0.42) * 1.5
      const directionalWeight = 1.2 + random() * 0.75
      let scatterX = jitterX + this.direction[0] * directionalWeight
      let scatterY = jitterY + this.direction[1] * directionalWeight + 0.35
      let scatterZ = jitterZ + this.direction[2] * directionalWeight
      const scatterLength = Math.hypot(scatterX, scatterY, scatterZ) || 1
      scatterX /= scatterLength
      scatterY /= scatterLength
      scatterZ /= scatterLength
      this.scatterDirection[offset] = scatterX
      this.scatterDirection[offset + 1] = scatterY
      this.scatterDirection[offset + 2] = scatterZ

      this.orbitRadius[index] = 0.42 + random() * 1.05
      this.orbitAngle[index] = random() * TAU
      this.orbitHeight[index] = (random() - 0.5) * 1.55

      let axisX = random() - 0.5
      let axisY = random() - 0.5
      let axisZ = random() - 0.5
      const axisLength = Math.hypot(axisX, axisY, axisZ) || 1
      axisX /= axisLength
      axisY /= axisLength
      axisZ /= axisLength
      this.spinAxis[offset] = axisX
      this.spinAxis[offset + 1] = axisY
      this.spinAxis[offset + 2] = axisZ
      this.spinRate[index] = (2.2 + random() * 5.2) * (random() < 0.5 ? -1 : 1)

      const baseScale = 0.085 + random() * 0.05
      this.fragmentScale[offset] = baseScale * (0.72 + random() * 0.5)
      this.fragmentScale[offset + 1] = baseScale * (0.65 + random() * 0.68)
      this.fragmentScale[offset + 2] = baseScale * (0.7 + random() * 0.55)

      const sourceAlongImpact =
        this.sourcePositions[offset] * this.direction[0]
        + (this.sourcePositions[offset + 1] - CORE_Y) * this.direction[1]
        + (this.sourcePositions[offset + 2] - CORE_Z) * this.direction[2]
      this.fractureDelay[index] = clamp01(0.28 + sourceAlongImpact * 0.18 + random() * 0.16)
      this.reconstructDelay[index] = clamp01(ZONE_RECONSTRUCTION_ORDER[this.bodyZones[index] as BodyZone] + random() * 0.08)
    }

    this.updateFrameState(0)
    this.writeMatrices()
  }

  advance(deltaMs: number) {
    this.elapsedMs = Math.min(
      FRACTURE_TIMELINE_MS.completeEnd,
      Math.max(0, this.elapsedMs + (Number.isFinite(deltaMs) ? deltaMs : 0)),
    )
    this.updateFrameState(this.elapsedMs)
    this.writeMatrices()
    return this.frameState
  }

  seek(elapsedMs: number) {
    this.elapsedMs = THREE.MathUtils.clamp(
      Number.isFinite(elapsedMs) ? elapsedMs : 0,
      0,
      FRACTURE_TIMELINE_MS.completeEnd,
    )
    this.updateFrameState(this.elapsedMs)
    this.writeMatrices()
    return this.frameState
  }

  getState(): Readonly<FractureFrameState> {
    return this.frameState
  }

  applyTo(mesh: THREE.InstancedMesh) {
    const attribute = mesh.instanceMatrix
    const target = attribute.array
    if (target.length < this.matrices.length) {
      throw new Error(`Fracture InstancedMesh capacity ${mesh.count} is below pool size ${this.count}`)
    }
    target.set(this.matrices)
    mesh.count = this.count
    attribute.needsUpdate = true
  }

  private updateFrameState(elapsedMs: number) {
    let phase: FracturePhase
    if (elapsedMs < FRACTURE_TIMELINE_MS.impactEnd) phase = 'impact'
    else if (elapsedMs < FRACTURE_TIMELINE_MS.fractureEnd) phase = 'fracture'
    else if (elapsedMs < FRACTURE_TIMELINE_MS.orbitEnd) phase = 'orbit'
    else if (elapsedMs < FRACTURE_TIMELINE_MS.reconstructEnd) phase = 'reconstruct'
    else phase = 'complete'

    this.frameState.phase = phase
    this.frameState.elapsedMs = elapsedMs
    this.frameState.normalizedTime = clamp01(elapsedMs / FRACTURE_TIMELINE_MS.reconstructEnd)
    this.frameState.complete = phase === 'complete'

    if (phase === 'impact') {
      this.frameState.bodyVisibility = 1
      this.frameState.fragmentVisibility = 0
      this.frameState.coreIntensity = 1.2
      this.frameState.mutationPulse = 0
    } else if (phase === 'fracture') {
      const progress = (elapsedMs - FRACTURE_TIMELINE_MS.impactEnd)
        / (FRACTURE_TIMELINE_MS.fractureEnd - FRACTURE_TIMELINE_MS.impactEnd)
      this.frameState.bodyVisibility = 1 - smoothstep(progress * 1.35)
      this.frameState.fragmentVisibility = smoothstep(progress * 1.8)
      this.frameState.coreIntensity = 1.2 + progress * 0.8
      this.frameState.mutationPulse = 0
    } else if (phase === 'orbit') {
      this.frameState.bodyVisibility = 0
      this.frameState.fragmentVisibility = 1
      this.frameState.coreIntensity = 2 + Math.sin(elapsedMs * 0.018) * 0.32
      this.frameState.mutationPulse = 0
    } else if (phase === 'reconstruct') {
      const progress = (elapsedMs - FRACTURE_TIMELINE_MS.orbitEnd)
        / (FRACTURE_TIMELINE_MS.reconstructEnd - FRACTURE_TIMELINE_MS.orbitEnd)
      this.frameState.bodyVisibility = smoothstep((progress - 0.7) / 0.3)
      this.frameState.fragmentVisibility = 1 - smoothstep((progress - 0.78) / 0.22)
      this.frameState.coreIntensity = 2.05 - progress * 0.75
      this.frameState.mutationPulse = smoothstep((progress - 0.72) / 0.13) * (1 - smoothstep((progress - 0.91) / 0.09))
    } else {
      this.frameState.bodyVisibility = 1
      this.frameState.fragmentVisibility = 0
      this.frameState.coreIntensity = 1.1
      this.frameState.mutationPulse = 0
    }
  }

  private writeMatrices() {
    const elapsedSeconds = this.elapsedMs / 1000
    const fractureProgress = clamp01(
      (this.elapsedMs - FRACTURE_TIMELINE_MS.impactEnd)
      / (FRACTURE_TIMELINE_MS.fractureEnd - FRACTURE_TIMELINE_MS.impactEnd),
    )
    const orbitProgress = clamp01(
      (this.elapsedMs - FRACTURE_TIMELINE_MS.fractureEnd)
      / (FRACTURE_TIMELINE_MS.orbitEnd - FRACTURE_TIMELINE_MS.fractureEnd),
    )
    const reconstructProgress = clamp01(
      (this.elapsedMs - FRACTURE_TIMELINE_MS.orbitEnd)
      / (FRACTURE_TIMELINE_MS.reconstructEnd - FRACTURE_TIMELINE_MS.orbitEnd),
    )

    for (let index = 0; index < this.count; index += 1) {
      const offset = index * 3
      const matrixOffset = index * 16
      const sourceX = this.sourcePositions[offset]
      const sourceY = this.sourcePositions[offset + 1]
      const sourceZ = this.sourcePositions[offset + 2]
      let x = sourceX
      let y = sourceY
      let z = sourceZ
      let visibility = 0

      if (this.frameState.phase === 'fracture') {
        const localProgress = easeOutCubic((fractureProgress - this.fractureDelay[index] * 0.6) / 0.4)
        const distance = localProgress * (0.45 + this.orbitRadius[index] * 0.85)
        const curl = localProgress * localProgress * 1.2
        x += this.scatterDirection[offset] * distance + Math.sin(this.orbitAngle[index] + curl * 2.3) * curl * 0.2
        y += this.scatterDirection[offset + 1] * distance + localProgress * localProgress * 0.24
        z += this.scatterDirection[offset + 2] * distance + Math.cos(this.orbitAngle[index] + curl * 2.3) * curl * 0.2
        visibility = localProgress > 0 ? 1 : 0
      } else if (this.frameState.phase === 'orbit') {
        const angle = this.orbitAngle[index] + orbitProgress * TAU * (0.65 + (index % 5) * 0.06)
        const radius = this.orbitRadius[index] * (1 - orbitProgress * 0.18)
        x = CORE_X + Math.cos(angle) * radius
        y = CORE_Y + this.orbitHeight[index] + Math.sin(angle * 1.7) * 0.18
        z = CORE_Z + Math.sin(angle) * radius * 0.76
        visibility = 1
      } else if (this.frameState.phase === 'reconstruct') {
        const localProgress = smoothstep(
          (reconstructProgress - this.reconstructDelay[index])
          / Math.max(0.16, 1 - this.reconstructDelay[index]),
        )
        const angle = this.orbitAngle[index] + TAU * (0.8 + reconstructProgress * 1.35)
        const radius = this.orbitRadius[index] * (1 - localProgress)
        const orbitX = CORE_X + Math.cos(angle) * radius
        const orbitY = CORE_Y + this.orbitHeight[index] * (1 - localProgress) + Math.sin(angle * 1.7) * 0.12
        const orbitZ = CORE_Z + Math.sin(angle) * radius * 0.76
        x = THREE.MathUtils.lerp(orbitX, sourceX, localProgress)
        y = THREE.MathUtils.lerp(orbitY, sourceY, localProgress)
        z = THREE.MathUtils.lerp(orbitZ, sourceZ, localProgress)
        visibility = localProgress < 0.965 ? 1 : 1 - smoothstep((localProgress - 0.965) / 0.035)
      }

      const scaleMultiplier = visibility * this.frameState.fragmentVisibility
      this.scratchPosition.set(x, y, z)
      this.scratchEuler.set(
        this.spinAxis[offset] * this.spinRate[index] * elapsedSeconds,
        this.spinAxis[offset + 1] * this.spinRate[index] * elapsedSeconds,
        this.spinAxis[offset + 2] * this.spinRate[index] * elapsedSeconds,
      )
      this.scratchQuaternion.setFromEuler(this.scratchEuler)
      this.scratchScale.set(
        this.fragmentScale[offset] * scaleMultiplier,
        this.fragmentScale[offset + 1] * scaleMultiplier,
        this.fragmentScale[offset + 2] * scaleMultiplier,
      )
      this.scratchMatrix.compose(this.scratchPosition, this.scratchQuaternion, this.scratchScale)
      this.scratchMatrix.toArray(this.matrices, matrixOffset)
    }
  }
}

function arraysEqual(left: Float32Array, right: Float32Array, epsilon = 1e-6) {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (Math.abs(left[index] - right[index]) > epsilon) return false
  }
  return true
}

function allFinite(values: Float32Array) {
  for (let index = 0; index < values.length; index += 1) {
    if (!Number.isFinite(values[index])) return false
  }
  return true
}

/** Pure runtime invariant check used by the domain-test harness. */
export function runFracturePoolSelfTest(): FracturePoolSelfTestResult {
  const options: FractureResetOptions = {
    seed: 'threadrunner-fracture-self-test',
    cause: 'watching-thread',
    collisionDirection: [-1, 0.2, 0.35],
  }
  const first = new ThreadCatFracturePool(DEFAULT_FRACTURE_FRAGMENTS, options)
  const second = new ThreadCatFracturePool(DEFAULT_FRACTURE_FRAGMENTS, options)
  const originalMatrices = first.matrices
  const originalSources = first.sourcePositions
  const phasesVisited: FracturePhase[] = []
  let finiteTransforms = true
  let deterministic = true

  for (const time of [0, 120, 420, 790, 1320, 1600, 2100, 2580, FRACTURE_TIMELINE_MS.completeEnd]) {
    first.seek(time)
    second.seek(time)
    const phase = first.getState().phase
    if (!phasesVisited.includes(phase)) phasesVisited.push(phase)
    finiteTransforms = finiteTransforms && allFinite(first.matrices)
    deterministic = deterministic && arraysEqual(first.matrices, second.matrices)
  }

  first.reset({ ...options, seed: 'threadrunner-fracture-reuse' })
  const reusedBuffers = first.matrices === originalMatrices && first.sourcePositions === originalSources
  first.seek(FRACTURE_TIMELINE_MS.completeEnd)
  const reconstructed = first.getState().phase === 'complete'
    && first.getState().bodyVisibility === 1
    && first.getState().fragmentVisibility === 0
  const bounded = first.count >= MIN_FRACTURE_FRAGMENTS && first.count <= MAX_FRACTURE_FRAGMENTS

  return {
    passed: bounded && deterministic && finiteTransforms && reusedBuffers && reconstructed,
    fragmentCount: first.count,
    deterministic,
    finiteTransforms,
    reusedBuffers,
    reconstructed,
    phasesVisited,
  }
}
