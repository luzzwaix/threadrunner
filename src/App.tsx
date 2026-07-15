import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Float, RoundedBox } from '@react-three/drei'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { threadRunnerAudio, type AudioCue } from './audio/audio'
import { threadRunnerAdaptiveMusic } from './audio/adaptiveMusic'
import {
  HAZARD_KINDS,
  createDirectorState,
  nextDirectorBeat,
  type DirectorState,
  type HazardKind,
  type HazardSpawnDescriptor,
  type Lane,
} from './game/director'
import {
  LANE_CENTERS,
  gravityFieldAffectsPlayer,
  hazardDepthTolerance,
  hazardLateralDistance,
  hazardLateralTolerance,
  laneFloatToX,
} from './game/collision'
import type { ActiveTheme, DailyRunConfig } from './domain/dailyRun'
import {
  MUTATION_CATALOG,
  getMutationById,
  type MutationId,
} from './domain/mutations'
import {
  createDefaultProfile,
  recordCompletedRun,
  recordSuccessfulRun,
  type MutationChange,
  type RunMemory,
  type ThreadRunnerProfileV1,
} from './domain/profile'
import { advanceRunProgress } from './game/runProgress'
import { initialPickupKind, recycledPickupKind } from './game/themeInfluence'
import { ApiPlatformError } from './platform/apiPlatform'
import { createRuntimePlatform, type RuntimePlatformMode } from './platform/runtimePlatform'
import type { CommunityResults, LeaderboardEntry, PlatformUser, ThreadRunnerPlatform } from './platform/types'
import { ThreadCat, type ThreadCatAwareness, type ThreadCatPresentation } from './character/ThreadCat'
import { createRunPhasePlan, getRunPhaseSnapshot, type RunPhasePlan } from './experience/runPhases'
import { PhaseEnvironment } from './experience/PhaseEnvironment'
import {
  advanceBossEncounter,
  createBossEncounterState,
  createWatchingThreadBossPlan,
  getBossFrame,
  type BossEncounterPlan,
  type BossEncounterState,
  type BossFrame,
} from './boss/bossDirector'
import { WatchingThreadBoss } from './boss/WatchingThreadBoss'
import { ThreadCatFracture } from './effects/ThreadCatFracture'
import { FRACTURE_TIMELINE_MS, type FracturePhase } from './effects/fracturePool'
import { DeathEcho } from './memory/DeathEchoGhost'
import {
  captureDeathEchoSample,
  captureDeathEchoTerminalSample,
  createDeathEchoRecorder,
  finalizeDeathEcho,
  loadDeathEcho,
  sampleDeathEchoAtDistance,
  saveDeathEcho,
  type DeathEchoRecorder,
  type DeathEchoTrace,
} from './memory/deathEcho'

const LANES = [...LANE_CENTERS]
const PLAYER_Z = 2.45
type EmblemTile = 'cat' | 'drama' | 'alien'

const EMBLEM_ASSETS: Record<EmblemTile, string> = {
  cat: '/assets/cat-emblem.png',
  drama: '/assets/drama-emblem.png',
  alien: '/assets/alien-emblem.png',
}

const emblemTextures = new Map<EmblemTile, THREE.Texture>()
const emblemTexturePromises = new Map<EmblemTile, Promise<THREE.Texture>>()

function loadEmblemTexture(tile: EmblemTile) {
  const cached = emblemTextures.get(tile)
  if (cached) return Promise.resolve(cached)
  const pending = emblemTexturePromises.get(tile)
  if (pending) return pending

  const request = new Promise<THREE.Texture>((resolve, reject) => {
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d')
      if (!context) {
        reject(new Error(`Could not create canvas for ${tile} emblem`))
        return
      }
      context.clearRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0)
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
      const texture = new THREE.DataTexture(
        pixels.data,
        canvas.width,
        canvas.height,
        THREE.RGBAFormat,
        THREE.UnsignedByteType,
      )
      texture.flipY = true
      texture.colorSpace = THREE.SRGBColorSpace
      texture.magFilter = THREE.LinearFilter
      texture.minFilter = THREE.LinearMipmapLinearFilter
      texture.needsUpdate = true
      emblemTextures.set(tile, texture)
      resolve(texture)
    }
    image.onerror = () => reject(new Error(`Could not load ${tile} emblem`))
    image.src = EMBLEM_ASSETS[tile]
  })
  emblemTexturePromises.set(tile, request)
  return request
}

type AtlasBillboardProps = {
  tile: EmblemTile
  position: [number, number, number]
  size: [number, number]
  opacity?: number
  renderOrder?: number
}

function AtlasBillboardContent({ tile, position, size, opacity = 1, renderOrder = 2 }: AtlasBillboardProps) {
  const [texture, setTexture] = useState<THREE.Texture | null>(() => emblemTextures.get(tile) ?? null)
  useEffect(() => {
    let active = true
    loadEmblemTexture(tile).then((loaded) => {
      if (active) setTexture(loaded)
    }).catch((error) => console.error(`Failed to load ${tile} emblem`, error))
    return () => { active = false }
  }, [tile])

  if (!texture) return null

  return (
    <mesh position={position} renderOrder={renderOrder}>
      <planeGeometry args={size} />
      <meshBasicMaterial
        map={texture}
        transparent
        opacity={opacity}
        alphaTest={0.08}
        depthWrite={false}
        side={THREE.DoubleSide}
        toneMapped={false}
      />
    </mesh>
  )
}

function AtlasBillboard(props: AtlasBillboardProps) {
  return <AtlasBillboardContent {...props} />
}

type Mode = 'running' | 'dying' | 'dead' | 'restarting'
type PickupKind = 'echo' | 'thread_shield'
type GameEventKind =
  | 'hazard_warning'
  | 'hazard_action'
  | 'pickup'
  | 'combo'
  | 'near_miss'
  | 'shield_on'
  | 'shield_break'
  | 'takeoff'
  | 'landing'
  | 'milestone'
  | 'collision'
  | 'death'
  | 'restart'
  | 'boss_intro'
  | 'boss_warning'
  | 'boss_survived'
  | 'mutation_rebuild'

type GameEvent = {
  id: number
  kind: GameEventKind
  hazardKind?: HazardKind
  value?: number
}

type Hazard = HazardSpawnDescriptor & {
  poolId: number
  z: number
  warned: boolean
  acted: boolean
  resolved: boolean
  laneFloat: number
}

type Pickup = {
  id: number
  kind: PickupKind
  lane: number
  z: number
  active: boolean
  collectTimer: number
}

type GameModel = {
  mode: Mode
  seed: string
  lane: number
  targetX: number
  playerX: number
  laneV: number
  jumpBuffer: number
  jumpY: number
  jumpV: number
  takeoffPulse: number
  landingPulse: number
  mutationPulse: number
  nearMissPulse: number
  shieldPulse: number
  comboPulse: number
  switchPulse: number
  switchDirection: number
  restartPulse: number
  distortion: number
  lean: number
  speed: number
  distance: number
  echo: number
  echoesCollected: number
  echoGain: number
  comboCount: number
  comboMultiplier: number
  comboTimer: number
  nearMisses: number
  shieldTimer: number
  milestone: number
  milestonePulse: number
  nextMilestone: number
  mutation: number
  mutationIds: MutationId[]
  mutationDepths: Partial<Record<MutationId, number>>
  activeTheme: ActiveTheme
  deathCause: HazardKind | null
  deathTimer: number
  deathSequenceMs: number
  deathEventKey: number
  deathMutationReady: boolean
  mutationCuePlayed: boolean
  deathPlayerLane: number
  deathPlayerX: number
  deathFocusX: number
  deathFocusTimer: number
  hitStop: number
  restartTimer: number
  flash: number
  shake: number
  pop: number
  echoPulse: number
  popSide: number
  director: DirectorState
  pendingHazards: HazardSpawnDescriptor[]
  hazards: Hazard[]
  pickups: Pickup[]
  phasePlan: RunPhasePlan
  bossPlan: BossEncounterPlan
  bossState: BossEncounterState
  bossStarted: boolean
  bossCueKey: string | null
  bossProtectedWindowId: string | null
  dailyComplete: boolean
  runElapsedSeconds: number
  deathEchoRecorder: DeathEchoRecorder
  deathEchoTrace: DeathEchoTrace | null
  eventCounter: number
  events: GameEvent[]
  qaIndex: number
  qaFrozen: boolean
}

const HAZARD_POOL_SIZE = 16
const DEFAULT_GAMEPLAY_SEED = 'threadrunner-cats-drama-alien-2026-07-11'

function emitGameEvent(model: GameModel, kind: GameEventKind, detail: Omit<GameEvent, 'id' | 'kind'> = {}) {
  model.eventCounter += 1
  model.events.push({ id: model.eventCounter, kind, ...detail })
  if (model.events.length > 24) model.events.splice(0, model.events.length - 24)
}

function hydrateHazard(descriptor: HazardSpawnDescriptor, poolId: number, distance: number): Hazard {
  return {
    ...descriptor,
    poolId,
    z: PLAYER_Z - (descriptor.encounterDistance - distance),
    warned: false,
    acted: false,
    resolved: false,
    laneFloat: descriptor.primaryLane,
  }
}

function createDirectorRuntime(seed: string, activeTheme: ActiveTheme) {
  let director = createDirectorState(seed, { activeTheme })
  const pendingHazards: HazardSpawnDescriptor[] = []
  const takeNext = () => {
    while (pendingHazards.length === 0) {
      const advance = nextDirectorBeat(director)
      director = advance.state
      pendingHazards.push(...advance.beat.hazards)
    }
    const next = pendingHazards.shift()
    if (!next) throw new Error('Director did not produce a hazard')
    return next
  }
  const hazards = Array.from({ length: HAZARD_POOL_SIZE }, (_, poolId) => hydrateHazard(takeNext(), poolId, 0))
  return { director, pendingHazards, hazards }
}

function takeNextHazard(model: GameModel) {
  while (model.pendingHazards.length === 0) {
    const advance = nextDirectorBeat(model.director)
    model.director = advance.state
    model.pendingHazards.push(...advance.beat.hazards)
  }
  const next = model.pendingHazards.shift()
  if (!next) throw new Error('Director hazard queue was unexpectedly empty')
  return next
}

function makePickups(activeTheme: ActiveTheme): Pickup[] {
  const path = [1, 1, 2, 2, 1, 0, 0, 2, 2, 2, 1, 0, 1, 1, 2, 0, 1, 2]
  return path.map((lane, id) => ({
    id,
    kind: initialPickupKind(activeTheme, id),
    lane,
    z: -5.5 - id * 4.7,
    active: true,
    collectTimer: 0,
  }))
}

function createModel(seed = DEFAULT_GAMEPLAY_SEED, activeTheme: ActiveTheme = 'curse_cats'): GameModel {
  const mutation = 0
  const runtime = createDirectorRuntime(seed, activeTheme)
  const phasePlan = createRunPhasePlan(seed)
  return {
    mode: 'running', seed, lane: 1, targetX: 0, playerX: 0, laneV: 0, jumpBuffer: 0, jumpY: 0, jumpV: 0,
    takeoffPulse: 0, landingPulse: 0, mutationPulse: 0, nearMissPulse: 0, shieldPulse: 0,
    comboPulse: 0, switchPulse: 0, switchDirection: 0, restartPulse: 0, distortion: 0,
    lean: 0, speed: 12.8, distance: 0, echo: 0, echoesCollected: 0, echoGain: 1,
    comboCount: 0, comboMultiplier: 1, comboTimer: 0, nearMisses: 0, shieldTimer: 0,
    milestone: 0, milestonePulse: 0, nextMilestone: 100, mutation, mutationIds: [], mutationDepths: {}, activeTheme, deathCause: null, deathTimer: 0,
    deathSequenceMs: 0, deathEventKey: 0, deathMutationReady: false, mutationCuePlayed: false,
    deathPlayerLane: 1, deathPlayerX: 0, deathFocusX: 0, deathFocusTimer: 0,
    hitStop: 0, restartTimer: 0, flash: 0, shake: 0, pop: 0, echoPulse: 0, popSide: 0,
    director: runtime.director, pendingHazards: runtime.pendingHazards, hazards: runtime.hazards,
    pickups: makePickups(activeTheme), phasePlan, bossPlan: createWatchingThreadBossPlan(seed), bossState: createBossEncounterState(),
    bossStarted: false, bossCueKey: null, bossProtectedWindowId: null, dailyComplete: false,
    runElapsedSeconds: 0, deathEchoRecorder: createDeathEchoRecorder(seed), deathEchoTrace: loadDeathEcho(),
    eventCounter: 0, events: [], qaIndex: 0, qaFrozen: false,
  }
}

function restart(model: GameModel) {
  const runtime = createDirectorRuntime(model.seed, model.activeTheme)
  model.qaFrozen = false
  model.mode = 'running'
  model.lane = 1
  model.targetX = 0
  model.playerX = 0
  model.laneV = 0
  model.jumpBuffer = 0
  model.jumpY = 0
  model.jumpV = 0
  model.takeoffPulse = 0
  model.landingPulse = 0
  model.mutationPulse = 0
  model.nearMissPulse = 0
  model.shieldPulse = 0
  model.comboPulse = 0
  model.switchPulse = 0
  model.restartPulse = 1
  model.distortion = 0
  model.lean = 0
  model.speed = 12.8
  model.distance = 0
  model.echo = 0
  model.echoesCollected = 0
  model.echoGain = 1
  model.comboCount = 0
  model.comboMultiplier = 1
  model.comboTimer = 0
  model.nearMisses = 0
  model.shieldTimer = 0
  model.milestone = 0
  model.milestonePulse = 0
  model.nextMilestone = 100
  model.deathCause = null
  model.deathTimer = 0
  model.deathSequenceMs = 0
  model.deathEventKey = 0
  model.deathMutationReady = false
  model.mutationCuePlayed = false
  model.deathPlayerLane = 1
  model.deathPlayerX = 0
  model.deathFocusX = 0
  model.deathFocusTimer = 0
  model.hitStop = 0
  model.restartTimer = 0
  model.flash = 0
  model.shake = 0
  model.pop = 0
  model.echoPulse = 0
  model.director = runtime.director
  model.pendingHazards = runtime.pendingHazards
  model.hazards = runtime.hazards
  model.pickups = makePickups(model.activeTheme)
  model.phasePlan = createRunPhasePlan(model.seed)
  model.bossPlan = createWatchingThreadBossPlan(model.seed)
  model.bossState = createBossEncounterState()
  model.bossStarted = false
  model.bossCueKey = null
  model.bossProtectedWindowId = null
  model.dailyComplete = false
  model.runElapsedSeconds = 0
  model.deathEchoRecorder = createDeathEchoRecorder(model.seed)
  emitGameEvent(model, 'restart')
}

function finalizeRunDeathEcho(model: GameModel, cause: HazardKind | null) {
  captureDeathEchoTerminalSample(model.deathEchoRecorder, {
    elapsedSeconds: model.runElapsedSeconds,
    distance: model.distance,
    lane: model.lane,
    playerX: model.playerX,
    jumpY: model.jumpY,
  })
  const deathEcho = finalizeDeathEcho(model.deathEchoRecorder, {
    elapsedSeconds: model.runElapsedSeconds,
    distance: model.distance,
    deathCause: cause,
  })
  if (deathEcho) {
    model.deathEchoTrace = deathEcho
    saveDeathEcho(deathEcho)
  }
}

function kill(model: GameModel, cause: HazardKind, focusX: number) {
  if (model.mode !== 'running') return
  finalizeRunDeathEcho(model, cause)
  model.deathPlayerLane = model.lane
  model.deathPlayerX = model.playerX
  model.mode = 'dying'
  model.deathCause = cause
  model.deathTimer = 0.82
  model.deathSequenceMs = 0
  model.deathEventKey = model.eventCounter + 2
  model.deathMutationReady = false
  model.mutationCuePlayed = false
  model.deathFocusX = focusX
  model.deathFocusTimer = 0.24
  model.hitStop = 0.085
  model.flash = 0.22
  model.shake = 0.4
  model.mutationPulse = 0
  model.laneV *= 0.25
  if (model.bossStarted) {
    model.bossState = advanceBossEncounter(model.bossPlan, model.bossState, 0, { playerDied: true })
  }
  emitGameEvent(model, 'collision', { hazardKind: cause })
  emitGameEvent(model, 'death', { hazardKind: cause })
}

function beginRestart(model: GameModel) {
  if (model.mode !== 'dead') return
  model.mode = 'restarting'
  model.restartTimer = 0.24
}

function stageQaHazard(model: GameModel) {
  if (model.mode !== 'running') restart(model)
  model.qaFrozen = true
  const kind = HAZARD_KINDS[model.qaIndex % HAZARD_KINDS.length]
  model.qaIndex += 1
  const selected = model.hazards.find((hazard) => hazard.kind === kind)
  if (!selected) return
  model.hazards.forEach((hazard, index) => {
    hazard.z = -72 - index * 2
    hazard.encounterDistance = model.distance + 90 + index * 2
    hazard.telegraphAtDistance = model.distance + 80 + index * 2
    hazard.warned = false
    hazard.acted = false
    hazard.resolved = false
  })
  selected.encounterDistance = model.distance + 11.5
  selected.telegraphAtDistance = model.distance
  selected.spawnAtDistance = model.distance
  selected.z = PLAYER_Z - 11.5
  selected.warned = true
  selected.acted = false
  selected.resolved = false
  updateHazardMotion(selected, model.distance)
}

function smoothstep(value: number) {
  const clamped = THREE.MathUtils.clamp(value, 0, 1)
  return clamped * clamped * (3 - 2 * clamped)
}

function fracturePhaseAt(elapsedMs: number): FracturePhase {
  if (elapsedMs < FRACTURE_TIMELINE_MS.impactEnd) return 'impact'
  if (elapsedMs < FRACTURE_TIMELINE_MS.fractureEnd) return 'fracture'
  if (elapsedMs < FRACTURE_TIMELINE_MS.orbitEnd) return 'orbit'
  if (elapsedMs < FRACTURE_TIMELINE_MS.reconstructEnd) return 'reconstruct'
  return 'complete'
}

function updateHazardMotion(hazard: Hazard, distance: number) {
  const lead = Math.max(0.001, hazard.encounterDistance - hazard.telegraphAtDistance)
  const approach = THREE.MathUtils.clamp((distance - hazard.telegraphAtDistance) / lead, 0, 1)
  if (hazard.motion.type === 'roll_lane_change') {
    const laneMove = smoothstep((approach - hazard.motion.laneChangeProgress) / 0.34)
    hazard.laneFloat = THREE.MathUtils.lerp(hazard.motion.fromLane, hazard.motion.toLane, laneMove)
  } else if (hazard.motion.type === 'crouch_pounce') {
    const laneMove = smoothstep((approach - 0.54) / 0.34)
    hazard.laneFloat = THREE.MathUtils.lerp(hazard.motion.fromLane, hazard.motion.landingLane, laneMove)
  } else {
    hazard.laneFloat = hazard.primaryLane
  }
}

function currentBlockedLanes(hazard: Hazard): readonly Lane[] {
  if (hazard.motion.type === 'roll_lane_change' || hazard.motion.type === 'crouch_pounce') {
    return [THREE.MathUtils.clamp(Math.round(hazard.laneFloat), 0, 2) as Lane]
  }
  return hazard.blockedLanes
}

function jumpClearsHazard(hazard: Hazard, jumpY: number) {
  if (hazard.kind === 'yarn_ball') return jumpY > 0.82
  if (hazard.kind === 'laser_sweep') return jumpY > 0.92
  if (hazard.kind === 'argument_burst') return jumpY > 1.02
  if (hazard.kind === 'watching_eye') return jumpY > 1.08
  return false
}

function retireNormalHazards(model: GameModel) {
  model.hazards.forEach((hazard, index) => {
    hazard.z = -84 - index * 2.4
    hazard.encounterDistance = model.distance + 980 + index
    hazard.telegraphAtDistance = model.distance + 960 + index
    hazard.warned = true
    hazard.acted = true
    hazard.resolved = true
  })
}

function startBossEncounter(model: GameModel) {
  if (model.bossStarted) return
  model.bossStarted = true
  model.bossState = createBossEncounterState()
  model.bossCueKey = null
  model.bossProtectedWindowId = null
  model.milestonePulse = 0
  model.nearMissPulse = 0
  retireNormalHazards(model)

  model.pickups.forEach((pickup) => {
    pickup.active = false
    pickup.collectTimer = 0
  })
  const opening = model.bossPlan.attacks[0].windows[0]
  const shieldPickup = model.pickups.find((pickup) => pickup.kind === 'thread_shield')
  if (opening && shieldPickup) {
    shieldPickup.active = true
    shieldPickup.collectTimer = 0
    shieldPickup.lane = opening.safeLanes[0]
    shieldPickup.z = PLAYER_Z - 8.5
  }
  emitGameEvent(model, 'boss_intro')
}

function bossDeathCause(frame: BossFrame): HazardKind {
  if (frame.attack?.kind === 'gaze_sweep') return 'watching_eye'
  if (frame.attack?.kind === 'thread_grab') return 'thread_split'
  return frame.attack?.supportHazardKind ?? 'thread_split'
}

function updateBossEncounter(model: GameModel, dt: number) {
  if (!model.bossStarted && model.distance >= model.phasePlan.bossStartDistance) startBossEncounter(model)
  if (!model.bossStarted || model.mode !== 'running' || model.dailyComplete) return

  model.bossState = advanceBossEncounter(model.bossPlan, model.bossState, dt)
  const frame = getBossFrame(model.bossPlan, model.bossState)
  const cueKey = frame.attack ? `${frame.attack.id}:${frame.stage}` : frame.stage
  if (frame.stage === 'telegraph' && model.bossCueKey !== cueKey) {
    model.bossCueKey = cueKey
    emitGameEvent(model, 'boss_warning', { hazardKind: bossDeathCause(frame) })
  }

  const window = frame.dangerWindow
  const windowReactionSeconds = window ? frame.elapsedSeconds - window.startSeconds : 0
  if (frame.stage === 'attack' && window && windowReactionSeconds >= 0.48 && model.bossProtectedWindowId !== window.id) {
    const threat = window.laneThreats.find((candidate) => (
      Math.abs(LANES[candidate.lane] - model.playerX) < 0.72
    ))
    const jumpSafe = Boolean(threat?.jumpClearable && model.jumpY > 0.92)
    if (threat && !jumpSafe) {
      if (model.shieldTimer > 0) {
        model.shieldTimer = 0
        model.shieldPulse = 1
        model.flash = Math.max(model.flash, 0.1)
        model.shake = Math.max(model.shake, 0.1)
        model.bossProtectedWindowId = window.id
        emitGameEvent(model, 'shield_break', { hazardKind: bossDeathCause(frame) })
      } else {
        kill(model, bossDeathCause(frame), LANES[threat.lane])
        return
      }
    }
  }

  if (model.bossState.status === 'survived') {
    finalizeRunDeathEcho(model, null)
    model.dailyComplete = true
    model.speed = 0
    emitGameEvent(model, 'boss_survived')
  }
}

function stageQaPhase(model: GameModel, phaseIndex: 0 | 1 | 2) {
  restart(model)
  const distances = [
    24,
    model.phasePlan.calmEndDistance + 36,
    model.phasePlan.pressureEndDistance + 52,
  ] as const
  model.distance = distances[phaseIndex]
  model.speed = Math.min(18.8, 12.8 + model.distance * 0.008)
  retireNormalHazards(model)
  model.qaFrozen = true
}

function stageQaBoss(model: GameModel) {
  restart(model)
  model.distance = model.phasePlan.bossStartDistance + 0.1
  model.speed = 18.8
  startBossEncounter(model)
  model.qaFrozen = false
}

function updateModel(model: GameModel, rawDt: number) {
  const dt = Math.min(rawDt, 0.05)
  if (model.qaFrozen) return
  if (model.dailyComplete) {
    model.speed = 0
    return
  }
  if (model.mode === 'dying') model.deathSequenceMs += dt * 1000
  model.flash = Math.max(0, model.flash - dt * 1.85)
  model.shake = Math.max(0, model.shake - dt)
  model.pop = Math.max(0, model.pop - dt)
  model.jumpBuffer = Math.max(0, model.jumpBuffer - dt)
  model.takeoffPulse = Math.max(0, model.takeoffPulse - dt)
  model.landingPulse = Math.max(0, model.landingPulse - dt)
  model.mutationPulse = Math.max(0, model.mutationPulse - dt * 0.82)
  model.nearMissPulse = Math.max(0, model.nearMissPulse - dt * 1.7)
  model.shieldPulse = Math.max(0, model.shieldPulse - dt * 1.8)
  model.comboPulse = Math.max(0, model.comboPulse - dt * 2.2)
  model.switchPulse = Math.max(0, model.switchPulse - dt * 3.4)
  model.restartPulse = Math.max(0, model.restartPulse - dt * 2.8)
  model.milestonePulse = Math.max(0, model.milestonePulse - dt)
  model.deathFocusTimer = Math.max(0, model.deathFocusTimer - dt)
  model.shieldTimer = Math.max(0, model.shieldTimer - dt)
  model.comboTimer = Math.max(0, model.comboTimer - dt)
  if (model.comboTimer === 0 && model.comboCount > 0) {
    model.comboCount = 0
    model.comboMultiplier = 1
  }

  if (model.mode === 'restarting') {
    model.restartTimer -= dt
    if (model.restartTimer <= 0) restart(model)
    return
  }
  if (model.mode === 'dead') return
  if (model.hitStop > 0) {
    model.hitStop = Math.max(0, model.hitStop - dt)
    return
  }
  if (model.mode === 'dying') {
    model.deathTimer = Math.max(0, model.deathTimer - dt)
    model.lean += dt * 3.8
    model.jumpY = Math.max(0, model.jumpY - dt * 2.3)
    if (!model.mutationCuePlayed && model.deathSequenceMs >= 2200) {
      model.mutationCuePlayed = true
      model.mutationPulse = 1
      emitGameEvent(model, 'mutation_rebuild')
    }
    if (model.deathSequenceMs >= FRACTURE_TIMELINE_MS.completeEnd) model.mode = 'dead'
    return
  }

  const bossIntroSlowdown = model.bossStarted && model.bossState.elapsedSeconds < model.bossPlan.introSeconds ? 0.28 : 1
  const runProgress = advanceRunProgress({
    distance: model.distance,
    elapsedSeconds: model.runElapsedSeconds,
    deltaSeconds: dt,
    dailyComplete: model.dailyComplete,
  })
  model.runElapsedSeconds = runProgress.elapsedSeconds
  model.speed = runProgress.speed
  const distortionHazard = model.hazards.find((hazard) => gravityFieldAffectsPlayer(hazard, model.playerX, PLAYER_Z))
  model.distortion = THREE.MathUtils.damp(model.distortion, distortionHazard ? 1 : 0, 7, dt)
  if (distortionHazard?.motion.type === 'gravity_distortion') {
    const pullX = LANES[distortionHazard.motion.pullTowardLane]
    model.laneV += (pullX - model.playerX) * dt * 1.65
  }

  const dx = model.targetX - model.playerX
  const laneAcceleration = dx * 104 - model.laneV * 21.5
  model.laneV += laneAcceleration * dt
  model.laneV = THREE.MathUtils.clamp(model.laneV, -14, 14)
  model.playerX += model.laneV * dt
  if (Math.abs(dx) < 0.035 && Math.abs(model.laneV) < 0.22) {
    model.playerX = model.targetX
    model.laneV = 0
  }
  model.lean = THREE.MathUtils.lerp(model.lean, -model.laneV * 0.055, Math.min(1, dt * 13))
  if (model.jumpBuffer > 0 && model.jumpY === 0) {
    model.jumpV = 8.45
    model.takeoffPulse = 0.16
    model.jumpBuffer = 0
    emitGameEvent(model, 'takeoff')
  }
  if (model.jumpY > 0 || model.jumpV > 0) {
    const gravityScale = distortionHazard?.motion.type === 'gravity_distortion' ? distortionHazard.motion.gravityScale : 1
    model.jumpV -= 24 * gravityScale * dt
    model.jumpY += model.jumpV * dt
    if (model.jumpY <= 0) {
      model.jumpY = 0
      model.jumpV = 0
      model.landingPulse = 0.18
      emitGameEvent(model, 'landing')
    }
  }

  const travel = runProgress.travel * bossIntroSlowdown
  model.distance += travel
  captureDeathEchoSample(model.deathEchoRecorder, {
    elapsedSeconds: model.runElapsedSeconds,
    distance: model.distance,
    lane: model.lane,
    playerX: model.playerX,
    jumpY: model.jumpY,
  })
  if (!model.bossStarted && model.distance >= model.nextMilestone) {
    model.milestone = model.nextMilestone
    model.nextMilestone += 100
    model.milestonePulse = 2.2
    emitGameEvent(model, 'milestone', { value: model.milestone })
  }

  updateBossEncounter(model, dt)
  if (model.dailyComplete) return

  for (const hazard of model.hazards) {
    hazard.z += travel
    updateHazardMotion(hazard, model.distance)
    if (!hazard.warned && model.distance >= hazard.telegraphAtDistance) {
      hazard.warned = true
      emitGameEvent(model, 'hazard_warning', { hazardKind: hazard.kind })
    }
    if (!hazard.acted && model.distance >= hazard.encounterDistance - 3.2) {
      hazard.acted = true
      emitGameEvent(model, 'hazard_action', { hazardKind: hazard.kind })
    }
  }

  for (const pickup of model.pickups) {
    pickup.collectTimer = Math.max(0, pickup.collectTimer - dt)
    if (model.bossStarted) {
      if (pickup.active) {
        pickup.z += travel
        if (pickup.z > 8) pickup.active = false
      }
      continue
    }
    pickup.z += travel
    if (pickup.z > 8) {
      const minZ = Math.min(...model.pickups.map((item) => item.z))
      pickup.z = minZ - 4.7
      pickup.lane = (pickup.lane + pickup.id + 1) % 3
      pickup.kind = recycledPickupKind(model.activeTheme, pickup.id)
      pickup.active = true
      pickup.collectTimer = 0
    }
  }

  if (model.mode !== 'running') return
  for (const pickup of model.pickups) {
    if (!pickup.active) continue
    if (Math.abs(pickup.z - PLAYER_Z) < 0.72 && Math.abs(LANES[pickup.lane] - model.playerX) < 0.82 && model.jumpY < 2.3) {
      pickup.active = false
      pickup.collectTimer = 0.36
      model.pop = 0.4
      model.echoPulse += 1
      model.popSide = model.playerX
      if (pickup.kind === 'thread_shield') {
        model.shieldTimer = 10
        model.shieldPulse = 1
        emitGameEvent(model, 'shield_on')
      } else {
        model.comboCount = model.comboTimer > 0 ? model.comboCount + 1 : 1
        model.comboTimer = 2.65
        const previousMultiplier = model.comboMultiplier
        model.comboMultiplier = Math.min(4, 1 + Math.floor((model.comboCount - 1) / 4))
        model.echoGain = model.comboMultiplier
        model.echo += model.echoGain
        model.echoesCollected += 1
        emitGameEvent(model, 'pickup', { value: model.echoGain })
        if (model.comboMultiplier > previousMultiplier) {
          model.comboPulse = 1
          emitGameEvent(model, 'combo', { value: model.comboMultiplier })
        }
      }
    }
  }

  for (const hazard of model.hazards) {
    const closestLaneDistance = hazardLateralDistance(hazard, model.playerX)
    const lateralTolerance = hazardLateralTolerance(hazard.kind)
    const atCollisionPlane = Math.abs(hazard.z - PLAYER_Z) <= hazardDepthTolerance(hazard.kind)
    const threatened = closestLaneDistance < lateralTolerance
    const jumpedClear = jumpClearsHazard(hazard, model.jumpY)
    if (hazard.z >= PLAYER_Z - 0.08 && threatened && jumpedClear && !hazard.resolved) {
      model.nearMisses += 1
      model.nearMissPulse = 1
      hazard.resolved = true
      emitGameEvent(model, 'near_miss', { hazardKind: hazard.kind })
      continue
    }
    if (atCollisionPlane && threatened && !jumpedClear && !hazard.resolved) {
      if (model.shieldTimer > 0) {
        model.shieldTimer = 0
        model.shieldPulse = 1
        model.flash = Math.max(model.flash, 0.12)
        model.shake = Math.max(model.shake, 0.12)
        hazard.resolved = true
        emitGameEvent(model, 'shield_break', { hazardKind: hazard.kind })
      } else {
        hazard.resolved = true
        const focusX = hazard.motion.type === 'roll_lane_change' || hazard.motion.type === 'crouch_pounce'
          ? laneFloatToX(hazard.laneFloat)
          : LANES[hazard.primaryLane]
        kill(model, hazard.kind, focusX)
        break
      }
    }
    if (hazard.z > PLAYER_Z + 0.95 && !hazard.resolved) {
      if (jumpedClear || closestLaneDistance < lateralTolerance + 0.42) {
        model.nearMisses += 1
        model.nearMissPulse = 1
        emitGameEvent(model, 'near_miss', { hazardKind: hazard.kind })
      }
      hazard.resolved = true
    }
  }

  for (let index = 0; index < model.hazards.length; index += 1) {
    if (model.hazards[index].z <= 8) continue
    if (!model.bossStarted) {
      model.hazards[index] = hydrateHazard(takeNextHazard(model), model.hazards[index].poolId, model.distance)
    }
  }
}

type ScenePresentation = ThreadCatPresentation

function CameraRig({ model, presentation }: { model: GameModel; presentation: ScenePresentation }) {
  const { camera, size } = useThree()
  const look = useMemo(() => new THREE.Vector3(), [])
  useFrame((state, dt) => {
    const phase = getRunPhaseSnapshot(model.phasePlan, model.distance)
    const bossFrame = getBossFrame(model.bossPlan, model.bossState)
    if (camera instanceof THREE.PerspectiveCamera) {
      const bossFov = model.bossStarted && bossFrame.stage === 'intro' ? 1.5 : 0
      const targetFov = presentation === 'run' ? 56 + phase.visual.cameraFovOffset + bossFov : 56
      const nextFov = THREE.MathUtils.damp(camera.fov, targetFov, 3.8, dt)
      if (Math.abs(nextFov - camera.fov) > 0.001) {
        camera.fov = nextFov
        camera.updateProjectionMatrix()
      }
    }
    if (presentation !== 'run') {
      const orbit = presentation === 'memory' ? 0.16 + Math.sin(state.clock.elapsedTime * 0.24) * 0.04 : 0
      camera.position.x = THREE.MathUtils.damp(camera.position.x, orbit, 4.5, dt)
      camera.position.y = THREE.MathUtils.damp(camera.position.y, presentation === 'memory' ? 2.72 : 2.88, 4.5, dt)
      camera.position.z = THREE.MathUtils.damp(camera.position.z, presentation === 'memory' ? 7.05 : 7.45, 4.5, dt)
      look.set(0, 1.28, PLAYER_Z)
      camera.lookAt(look)
      return
    }
    const shake = model.shake > 0 ? model.shake * 0.12 : 0
    const jitterX = Math.sin(model.shake * 181) * shake
    const jitterY = Math.cos(model.shake * 147) * shake
    const causeFocus = THREE.MathUtils.clamp(model.deathFocusTimer / 0.24, 0, 1)
    const narrow = size.width / Math.max(1, size.height) < 0.7
    const speedPressure = THREE.MathUtils.clamp((model.speed - 12.8) / 6, 0, 1)
    const bossPullback = model.bossStarted ? (bossFrame.stage === 'intro' ? 0.82 : 0.38) : 0
    const followFactor = narrow ? 0.86 : 0.13
    const lookFactor = narrow ? 0.68 : 0.14
    const focusX = THREE.MathUtils.lerp(model.playerX * followFactor, model.deathFocusX * (narrow ? 0.72 : 0.24), causeFocus)
    camera.position.x = THREE.MathUtils.damp(camera.position.x, focusX + jitterX, 5, dt)
    camera.position.y = THREE.MathUtils.damp(camera.position.y, 3.72 + speedPressure * 0.08 + bossPullback * 0.18 + model.jumpY * 0.04 + jitterY, 5, dt)
    camera.position.z = THREE.MathUtils.damp(camera.position.z, 9.72 + speedPressure * 0.2 + bossPullback - causeFocus * 0.16, 5, dt)
    look.set(THREE.MathUtils.lerp(model.playerX * lookFactor, model.deathFocusX * (narrow ? 0.6 : 0.36), causeFocus), 1.15, THREE.MathUtils.lerp(-2.35, PLAYER_Z - 0.7, causeFocus))
    camera.lookAt(look)
  })
  return null
}

function Road({ model }: { model: GameModel }) {
  const strips = useRef<THREE.Group>(null)
  const dashes = useRef<THREE.Group>(null)
  useFrame(() => {
    if (!strips.current || !dashes.current) return
    strips.current.children.forEach((child, index) => {
      child.position.z = ((-index * 7 + model.distance + 3 + 126) % 126) - 119
    })
    dashes.current.children.forEach((child, index) => {
      child.position.z = ((-index * 5.2 + model.distance + 5 + 125) % 125) - 118
    })
  })
  return (
    <group>
      <mesh position={[0, -0.11, -55]} receiveShadow>
        <boxGeometry args={[8.15, 0.18, 132]} />
        <meshStandardMaterial color="#0c1027" roughness={0.72} metalness={0.35} />
      </mesh>
      <group ref={strips}>
        {Array.from({ length: 18 }, (_, i) => (
          <group key={i}>
            <mesh position={[0, 0, 0]} receiveShadow>
              <boxGeometry args={[7.8, 0.035, 6.55]} />
              <meshStandardMaterial color={i % 2 ? '#111936' : '#151d3f'} roughness={0.6} metalness={0.35} />
            </mesh>
            <mesh position={[0, 0.025, 2.97]}>
              <boxGeometry args={[7.4, 0.018, 0.045]} />
              <meshBasicMaterial color="#263461" transparent opacity={0.8} />
            </mesh>
          </group>
        ))}
      </group>
      <group ref={dashes}>
        {Array.from({ length: 24 }, (_, i) => (
          <group key={i}>
            {[-1.125, 1.125].map((x) => (
              <mesh key={x} position={[x, 0.055, 0]}>
                <boxGeometry args={[0.045, 0.025, 2.2]} />
                <meshBasicMaterial color="#63e6ff" transparent opacity={0.44} />
              </mesh>
            ))}
          </group>
        ))}
      </group>
      {[-4.32, 4.32].map((x) => (
        <group key={x} position={[x, 0.18, -53]}>
          <mesh receiveShadow>
            <boxGeometry args={[0.38, 0.55, 126]} />
            <meshStandardMaterial color="#232750" metalness={0.7} roughness={0.32} />
          </mesh>
          <mesh position={[x < 0 ? 0.2 : -0.2, 0.33, 0]}>
            <boxGeometry args={[0.045, 0.06, 126]} />
            <meshBasicMaterial color={x < 0 ? '#7657ff' : '#ff4d8d'} toneMapped={false} />
          </mesh>
        </group>
      ))}
    </group>
  )
}

function TunnelArchitecture() {
  return (
    <group>
      {Array.from({ length: 13 }, (_, i) => {
        const z = 5 - i * 10
        return (
          <group key={i} position={[0, 0, z]}>
            <mesh position={[-5.25, 3.5, 0]} rotation={[0, 0, -0.24]}>
              <boxGeometry args={[0.24, 7.8, 0.3]} />
              <meshStandardMaterial color="#24234d" metalness={0.75} roughness={0.3} />
            </mesh>
            <mesh position={[5.25, 3.5, 0]} rotation={[0, 0, 0.24]}>
              <boxGeometry args={[0.24, 7.8, 0.3]} />
              <meshStandardMaterial color="#24234d" metalness={0.75} roughness={0.3} />
            </mesh>
            <mesh position={[0, 7.2, 0]}>
              <boxGeometry args={[9.4, 0.18, 0.3]} />
              <meshBasicMaterial color={i % 3 === 0 ? '#714fff' : '#273062'} />
            </mesh>
          </group>
        )
      })}
      {Array.from({ length: 18 }, (_, i) => {
        const side = i % 2 === 0 ? -1 : 1
        return (
          <Float key={i} speed={0.8 + (i % 3) * 0.2} rotationIntensity={0.15} floatIntensity={0.4}>
            <group position={[side * (5.1 + (i % 3) * 0.4), 1.4 + (i % 5) * 0.95, -4 - i * 6.4]} rotation={[0, side * -0.28, side * 0.05]}>
              <RoundedBox args={[2.1 + (i % 2) * 0.7, 0.78, 0.16]} radius={0.12} smoothness={3}>
                <meshStandardMaterial color={i % 4 === 0 ? '#411d46' : '#1e2449'} emissive={i % 4 === 0 ? '#7a183d' : '#141c52'} emissiveIntensity={0.35} />
              </RoundedBox>
              <mesh position={[-0.55, 0.12, 0.1]}>
                <sphereGeometry args={[0.09, 8, 8]} />
                <meshBasicMaterial color={i % 4 === 0 ? '#ff5b79' : '#6ce6ff'} />
              </mesh>
              {[0, 1, 2].map((line) => (
                <mesh key={line} position={[0.22, 0.18 - line * 0.18, 0.1]}>
                  <boxGeometry args={[1.12 - line * 0.16, 0.045, 0.02]} />
                  <meshBasicMaterial color="#9ba4d4" transparent opacity={0.62} />
                </mesh>
              ))}
            </group>
          </Float>
        )
      })}
    </group>
  )
}

type HazardVisualFamily = 'low' | 'tall' | 'timed'

function hazardVisualFamily(hazard: Hazard): HazardVisualFamily {
  if (hazard.kind === 'yarn_ball' || hazard.kind === 'laser_sweep') return 'low'
  if (hazard.kind === 'reply_wall' || hazard.kind === 'thread_split' || hazard.kind === 'cat_pounce') return 'tall'
  return 'timed'
}

function hazardWarningColor(family: HazardVisualFamily) {
  if (family === 'low') return '#ffad52'
  if (family === 'tall') return '#ff315f'
  return '#b65cff'
}

function HazardTelegraph({ hazard }: { hazard: Hazard }) {
  const root = useRef<THREE.Group>(null)
  useFrame((state) => {
    if (!root.current) return
    root.current.visible = hazard.z > -23 && hazard.z < PLAYER_Z + 2
    const pulse = 1 + Math.sin(state.clock.elapsedTime * 8 + hazard.poolId) * (hazard.warned ? 0.045 : 0.018)
    root.current.scale.set(pulse, 1, 1)
  })
  const lanes = hazard.motion.type === 'roll_lane_change'
    ? [...new Set([hazard.motion.fromLane, hazard.motion.toLane])]
    : hazard.motion.type === 'crouch_pounce'
      ? [...new Set([hazard.motion.fromLane, hazard.motion.landingLane])]
      : [...hazard.blockedLanes]
  const family = hazardVisualFamily(hazard)
  const warningColor = hazardWarningColor(family)
  const warningOpacity = hazard.warned ? 0.9 : 0.24
  return (
    <group ref={root}>
      {lanes.map((lane) => (
        <group key={lane} position={[LANES[lane], 0, 0]}>
          {family === 'low' && (
            <group>
              <mesh position={[0, 0.065, 0.18]}>
                <boxGeometry args={[1.62, 0.07, 0.2]} />
                <meshBasicMaterial color={warningColor} transparent opacity={warningOpacity} toneMapped={false} />
              </mesh>
              {[-0.58, 0.58].map((z) => (
                <mesh key={z} position={[0, 0.042, z]}>
                  <boxGeometry args={[1.1, 0.025, 0.055]} />
                  <meshBasicMaterial color={warningColor} transparent opacity={warningOpacity * 0.58} toneMapped={false} />
                </mesh>
              ))}
            </group>
          )}
          {family === 'tall' && (
            <group>
              {[-0.7, 0.7].map((x) => (
                <mesh key={x} position={[x, 0.68, 0]}>
                  <boxGeometry args={[0.055, 1.34, 0.07]} />
                  <meshBasicMaterial color={warningColor} transparent opacity={warningOpacity} toneMapped={false} />
                </mesh>
              ))}
              <mesh position={[0, 1.34, 0]}>
                <boxGeometry args={[1.46, 0.055, 0.07]} />
                <meshBasicMaterial color={warningColor} transparent opacity={warningOpacity} toneMapped={false} />
              </mesh>
            </group>
          )}
          {family === 'timed' && (
            <group position={[0, 0.045, 0]} rotation={[-Math.PI / 2, 0, 0]}>
              <mesh>
                <ringGeometry args={[0.45, 0.57, 20]} />
                <meshBasicMaterial color={warningColor} transparent opacity={warningOpacity * 0.72} depthWrite={false} side={THREE.DoubleSide} toneMapped={false} />
              </mesh>
              {[0, Math.PI / 2, Math.PI, Math.PI * 1.5].map((rotation) => (
                <mesh key={rotation} position={[Math.cos(rotation) * 0.78, Math.sin(rotation) * 0.78, 0]} rotation={[0, 0, rotation]}>
                  <boxGeometry args={[0.3, 0.045, 0.025]} />
                  <meshBasicMaterial color={warningColor} transparent opacity={warningOpacity} toneMapped={false} />
                </mesh>
              ))}
            </group>
          )}
        </group>
      ))}
      {(hazard.motion.type === 'roll_lane_change' || hazard.motion.type === 'crouch_pounce') && (
        <mesh
          position={[(laneFloatToX(hazard.motion.fromLane) + laneFloatToX(hazard.motion.type === 'roll_lane_change' ? hazard.motion.toLane : hazard.motion.landingLane)) / 2, 0.055, 0.95]}
          rotation={[-Math.PI / 2, 0, Math.PI]}
          scale={[1.4, 1, 1]}
        >
          <coneGeometry args={[0.19, 0.5, 3]} />
          <meshBasicMaterial color={warningColor} transparent opacity={0.92} depthWrite={false} toneMapped={false} />
        </mesh>
      )}
    </group>
  )
}

function CatPounceHazard({ hazard }: { hazard: Hazard }) {
  const root = useRef<THREE.Group>(null)
  const body = useRef<THREE.Group>(null)
  const head = useRef<THREE.Group>(null)
  const tail = useRef<THREE.Group>(null)
  const eyes = useRef<THREE.Group>(null)
  const paws = useRef<THREE.Group>(null)
  useFrame((state) => {
    if (!root.current || !body.current || !head.current || !tail.current || !eyes.current || !paws.current) return
    const approach = THREE.MathUtils.clamp((hazard.z + 11.5) / (PLAYER_Z + 11.5), 0, 1)
    const crouch = hazard.warned ? smoothstep(approach / 0.42) * (1 - smoothstep((approach - 0.42) / 0.18)) : 0
    const launch = smoothstep((approach - 0.48) / 0.34)
    const landing = smoothstep((approach - 0.84) / 0.16)
    const arc = Math.sin(launch * Math.PI) * 1.18
    const recoil = Math.sin(landing * Math.PI) * 0.13
    const flash = hazard.warned ? Math.max(0, 1 - Math.abs(approach - 0.42) / 0.16) : 0
    root.current.position.x = laneFloatToX(hazard.laneFloat)
    body.current.position.y = arc - crouch * 0.16 - recoil
    body.current.rotation.x = -launch * 0.34 + landing * 0.16
    body.current.scale.set(1 + crouch * 0.14 + landing * 0.08, 1 - crouch * 0.25 + landing * 0.1, 1 + crouch * 0.08)
    head.current.rotation.x = 0.08 + crouch * 0.18 - launch * 0.25 + landing * 0.12
    tail.current.rotation.z = -0.28 + Math.sin(state.clock.elapsedTime * 4.2) * 0.19 - crouch * 0.32 + launch * 0.2
    eyes.current.scale.set(1 + flash * 0.34, 0.86 + flash * 0.48, 1)
    paws.current.position.z = 0.32 + launch * 0.22
    paws.current.scale.y = 1 - crouch * 0.2 + landing * 0.16
  })
  return (
    <group ref={root}>
      <group ref={body}>
        <mesh position={[0, 0.54, 0]} scale={[0.82, 0.78, 1.02]} castShadow>
          <dodecahedronGeometry args={[0.62, 0]} />
          <meshStandardMaterial color="#29245d" emissive="#171239" emissiveIntensity={0.55} roughness={0.62} />
        </mesh>
        <group ref={head} position={[0, 1.12, 0.2]}>
          <mesh scale={[1, 0.86, 0.76]} castShadow>
            <icosahedronGeometry args={[0.7, 1]} />
            <meshStandardMaterial color="#3c3278" emissive="#21174f" emissiveIntensity={0.65} roughness={0.44} />
          </mesh>
          {[-0.4, 0.4].map((x) => (
            <mesh key={x} position={[x, 0.47, -0.02]} rotation={[0.02, 0, x < 0 ? -0.2 : 0.2]} castShadow>
              <coneGeometry args={[0.22, 0.58, 4]} />
              <meshStandardMaterial color="#4d3b89" emissive="#2c155f" emissiveIntensity={0.72} roughness={0.46} />
            </mesh>
          ))}
          {[-0.22, 0.22].map((x) => (
            <mesh key={x} position={[x, -0.16, 0.54]} scale={[0.28, 0.19, 0.12]}>
              <dodecahedronGeometry args={[0.42, 0]} />
              <meshStandardMaterial color="#c84d35" emissive="#7d1e2b" emissiveIntensity={0.72} roughness={0.5} />
            </mesh>
          ))}
          <group ref={eyes} position={[0, 0.08, 0.61]}>
            {[-0.25, 0.25].map((x) => (
              <group key={x} position={[x, 0, 0]}>
                <mesh scale={[0.19, 0.075, 0.045]} rotation={[0, 0, x < 0 ? 0.08 : -0.08]}>
                  <octahedronGeometry args={[1, 0]} />
                  <meshBasicMaterial color="#ffb14c" toneMapped={false} />
                </mesh>
                <mesh position={[0, 0, 0.045]} scale={[0.035, 0.09, 0.025]}>
                  <boxGeometry args={[1, 1, 1]} />
                  <meshBasicMaterial color="#170e2e" />
                </mesh>
                <mesh position={[0, 0.2, 0]} rotation={[0, 0, x < 0 ? -0.18 : 0.18]}>
                  <boxGeometry args={[0.36, 0.07, 0.08]} />
                  <meshStandardMaterial color="#f06439" emissive="#a32432" emissiveIntensity={1.05} toneMapped={false} />
                </mesh>
              </group>
            ))}
          </group>
          <mesh position={[0, -0.18, 0.67]} rotation={[0, 0, Math.PI / 4]} scale={[0.12, 0.09, 0.08]}>
            <octahedronGeometry args={[1, 0]} />
            <meshStandardMaterial color="#ff7951" emissive="#b82838" emissiveIntensity={1.1} toneMapped={false} />
          </mesh>
        </group>
        <group ref={paws} position={[0, 0.16, 0.32]}>
          {[-0.4, 0.4].map((x) => (
            <mesh key={x} position={[x, 0, 0.28]} scale={[0.5, 0.24, 0.72]} castShadow>
              <dodecahedronGeometry args={[0.42, 0]} />
              <meshStandardMaterial color="#d05238" emissive="#6d1d32" emissiveIntensity={0.56} roughness={0.6} />
            </mesh>
          ))}
        </group>
        <group ref={tail} position={[0.48, 0.68, -0.15]} rotation={[0.18, 0, -0.28]}>
          {[0, 1, 2, 3].map((segment) => (
            <mesh key={segment} position={[0.18 + segment * 0.21, 0.08 + segment * 0.11, -segment * 0.03]} rotation={[0, 0, -0.76 + segment * 0.18]} castShadow>
              <capsuleGeometry args={[0.075 - segment * 0.008, 0.28, 4, 7]} />
              <meshStandardMaterial color={segment > 2 ? '#d45a3d' : '#443276'} emissive={segment > 2 ? '#762035' : '#241647'} emissiveIntensity={0.58} roughness={0.58} />
            </mesh>
          ))}
        </group>
      </group>
      <mesh position={[0, 0.025, 0.12]} rotation={[-Math.PI / 2, 0, 0]} scale={[1.1, 0.72, 1]}>
        <circleGeometry args={[0.72, 18]} />
        <meshBasicMaterial color="#04030d" transparent opacity={0.58} depthWrite={false} />
      </mesh>
    </group>
  )
}

function YarnBallHazard({ hazard }: { hazard: Hazard }) {
  const root = useRef<THREE.Group>(null)
  const tailCurve = useMemo(() => new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.38, 0.22, 0.16),
    new THREE.Vector3(0.78, 0.08, 0.28),
    new THREE.Vector3(1.14, 0.045, 0.04),
    new THREE.Vector3(1.5, 0.035, 0.22),
  ]), [])
  useFrame((state) => {
    if (!root.current) return
    const approach = THREE.MathUtils.clamp((hazard.z + 11.5) / (PLAYER_Z + 11.5), 0, 1)
    const shiftPoint = hazard.motion.type === 'roll_lane_change' ? hazard.motion.laneChangeProgress : 0.5
    const anticipation = Math.max(0, 1 - Math.abs(approach - (shiftPoint - 0.08)) / 0.12)
    root.current.position.x = laneFloatToX(hazard.laneFloat)
    root.current.rotation.x = state.clock.elapsedTime * 4.2
    root.current.rotation.z = state.clock.elapsedTime * 2.45 + Math.sin(state.clock.elapsedTime * 18) * anticipation * 0.18
    root.current.position.y = 0.04 + Math.abs(Math.sin(state.clock.elapsedTime * 6.4)) * 0.055
    root.current.scale.set(1 + anticipation * 0.12, 1 - anticipation * 0.08, 1 + anticipation * 0.08)
  })
  return (
    <group ref={root}>
      <mesh position={[0, 0.58, 0]} castShadow>
        <icosahedronGeometry args={[0.6, 2]} />
        <meshStandardMaterial color="#8b2759" emissive="#50143d" emissiveIntensity={0.7} roughness={0.86} />
      </mesh>
      {[0, 0.48, 0.96, 1.44, 1.92, 2.4].map((rotation, index) => (
        <mesh key={rotation} position={[0, 0.58, 0]} rotation={[rotation, rotation * 0.58 + 0.2, rotation * 0.84]}>
          <torusGeometry args={[0.605 + (index % 2) * 0.022, 0.034, 6, 24]} />
          <meshStandardMaterial color={index % 3 === 0 ? '#ffb16c' : '#f06183'} emissive={index % 3 === 0 ? '#b44b32' : '#9e234f'} emissiveIntensity={0.88} roughness={0.68} />
        </mesh>
      ))}
      <mesh>
        <tubeGeometry args={[tailCurve, 18, 0.055, 6, false]} />
        <meshStandardMaterial color="#ffac70" emissive="#a43a3f" emissiveIntensity={0.82} roughness={0.7} />
      </mesh>
      <mesh position={[0, 0.025, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={[1.05, 0.68, 1]}>
        <circleGeometry args={[0.64, 18]} />
        <meshBasicMaterial color="#04030d" transparent opacity={0.5} depthWrite={false} />
      </mesh>
    </group>
  )
}

function LaserSweepHazard({ hazard }: { hazard: Hazard }) {
  const beamRoots = useRef<(THREE.Group | null)[]>([])
  useFrame((state) => {
    const approach = THREE.MathUtils.clamp((hazard.z + 12) / (PLAYER_Z + 12), 0, 1)
    const direction = hazard.motion.type === 'laser_sweep' ? hazard.motion.direction : 1
    const sweep = hazard.warned ? smoothstep((approach - 0.38) / 0.48) : 0
    beamRoots.current.forEach((beamRoot, index) => {
      if (!beamRoot) return
      beamRoot.position.x = THREE.MathUtils.lerp(-0.72 * direction, 0.72 * direction, sweep)
      beamRoot.position.y = hazard.warned ? 0.04 + Math.sin(state.clock.elapsedTime * 14 + index) * 0.025 : -0.74
      beamRoot.scale.y = hazard.warned ? 1 : 0.18
      beamRoot.rotation.z = (sweep - 0.5) * 0.18 * direction
    })
  })
  return (
    <group>
      {hazard.blockedLanes.map((lane, laneIndex) => (
        <group key={lane} position={[LANES[lane], 0, 0]}>
          <group ref={(node) => { beamRoots.current[laneIndex] = node }}>
            <mesh position={[0, 0.88, 0]} castShadow>
              <boxGeometry args={[2.05, 0.11, 0.18]} />
              <meshBasicMaterial color="#ff4d6e" toneMapped={false} />
            </mesh>
            <mesh position={[0, 0.88, 0]}>
              <boxGeometry args={[2.18, 0.035, 0.08]} />
              <meshBasicMaterial color="#fff3aa" toneMapped={false} />
            </mesh>
          </group>
          {[-0.92, 0.92].map((x) => (
            <group key={x} position={[x, 0.88, 0]}>
              <mesh rotation={[Math.PI / 2, 0, 0]}>
                <torusGeometry args={[0.22, 0.08, 8, 18]} />
                <meshStandardMaterial color="#d67b2a" emissive="#8c2918" emissiveIntensity={0.9} />
              </mesh>
              <mesh scale={[0.1, 0.2, 0.1]}>
                <sphereGeometry args={[1, 10, 8]} />
                <meshBasicMaterial color="#caff4a" toneMapped={false} />
              </mesh>
            </group>
          ))}
          <mesh position={[0, 0.04, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[2.1, 0.08]} />
            <meshBasicMaterial color="#ff315f" transparent opacity={hazard.warned ? 0.8 : 0.32} side={THREE.DoubleSide} toneMapped={false} />
          </mesh>
        </group>
      ))}
    </group>
  )
}

function ReplyWallHazard({ hazard }: { hazard: Hazard }) {
  const root = useRef<THREE.Group>(null)
  const panels = useRef<(THREE.Group | null)[]>([])
  useFrame((state) => {
    if (!root.current) return
    root.current.rotation.z = hazard.warned ? Math.sin(state.clock.elapsedTime * 13) * 0.022 : 0
    const approach = THREE.MathUtils.clamp((hazard.z + 13) / (PLAYER_Z + 13), 0, 1)
    const openingLane = hazard.motion.type === 'reply_wall_open' ? hazard.motion.openingLane : hazard.safeLanes[0]
    const unlock = hazard.warned ? smoothstep((approach - 0.08) / 0.46) : 0
    panels.current.forEach((panel, index) => {
      if (!panel) return
      const lane = hazard.blockedLanes[index]
      const direction = Math.sign(LANES[lane] - LANES[openingLane]) || 1
      panel.position.x = LANES[lane] - direction * (1 - unlock) * 0.28
      panel.position.y = 1.28 + (hazard.warned ? Math.sin(state.clock.elapsedTime * 7 + index) * 0.05 : 0)
      panel.rotation.z = (1 - unlock) * direction * -0.1
    })
  })
  return (
    <group ref={root}>
      {hazard.safeLanes.slice(0, 1).map((lane) => (
        <group key={`opening-${lane}`} position={[LANES[lane], 0.045, 0.1]}>
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[1.72, 2.22]} />
            <meshBasicMaterial color="#091126" transparent opacity={0.92} depthWrite={false} side={THREE.DoubleSide} />
          </mesh>
          {[-0.78, 0.78].map((x) => (
            <mesh key={x} position={[x, 0.025, 0]}>
              <boxGeometry args={[0.045, 0.035, 2.16]} />
              <meshBasicMaterial color="#63e9ff" transparent opacity={hazard.warned ? 0.88 : 0.42} toneMapped={false} />
            </mesh>
          ))}
          <mesh position={[0, 0.04, 0.66]} rotation={[-Math.PI / 2, 0, Math.PI]}>
            <coneGeometry args={[0.22, 0.54, 3]} />
            <meshBasicMaterial color="#63e9ff" transparent opacity={hazard.warned ? 0.9 : 0.5} toneMapped={false} />
          </mesh>
        </group>
      ))}
      {hazard.blockedLanes.map((lane, index) => (
        <group key={lane} ref={(node) => { panels.current[index] = node }} position={[LANES[lane], 1.28, 0]}>
          <RoundedBox args={[1.84, 2.52, 0.5]} radius={0.17} smoothness={3} castShadow>
            <meshStandardMaterial color="#681b35" emissive="#571026" emissiveIntensity={0.74} metalness={0.18} roughness={0.5} />
          </RoundedBox>
          <RoundedBox position={[0, 0.08, 0.29]} args={[1.34, 0.92, 0.13]} radius={0.1} smoothness={2}>
            <meshStandardMaterial color="#3b1730" emissive="#7b153d" emissiveIntensity={0.62} roughness={0.46} />
          </RoundedBox>
          {[0.3, 0.05, -0.2].map((y, line) => (
            <mesh key={y} position={[-0.08, y, 0.38]}>
              <boxGeometry args={[0.92 - line * 0.16, 0.055, 0.035]} />
              <meshBasicMaterial color={line === 0 ? '#ff7892' : '#c9496c'} toneMapped={false} />
            </mesh>
          ))}
          {[-0.62, 0.62].map((x) => (
            <RoundedBox key={x} position={[x, index % 2 ? 0.48 : -0.46, 0.24]} args={[0.42, 0.34, 0.24]} radius={0.07} smoothness={2} castShadow>
              <meshStandardMaterial color="#e2385b" emissive="#9b163c" emissiveIntensity={0.76} />
            </RoundedBox>
          ))}
        </group>
      ))}
    </group>
  )
}

function ArgumentBurstHazard({ hazard }: { hazard: Hazard }) {
  const roots = useRef<(THREE.Group | null)[]>([])
  useFrame((state) => {
    roots.current.forEach((root, index) => {
      if (!root) return
      const inhale = hazard.warned ? 1 + Math.sin(state.clock.elapsedTime * 10 + index) * 0.12 : 0.72
      root.scale.setScalar(inhale)
      root.rotation.z = Math.sin(state.clock.elapsedTime * 5 + index) * 0.08
    })
  })
  return (
    <>
      {hazard.blockedLanes.map((lane, laneIndex) => (
        <group key={lane} ref={(node) => { roots.current[laneIndex] = node }} position={[LANES[lane], 1.06, 0]}>
          <mesh rotation={[Math.PI / 2, 0, 0]} castShadow>
            <cylinderGeometry args={[0.82, 0.82, 0.3, 10]} />
            <meshStandardMaterial color="#c42752" emissive="#77112e" emissiveIntensity={0.92} />
          </mesh>
          {Array.from({ length: 8 }, (_, index) => {
            const angle = (index / 8) * Math.PI * 2
            return (
              <mesh key={index} rotation={[0, 0, angle]} position={[Math.cos(angle) * 0.93, Math.sin(angle) * 0.93, 0]}>
                <coneGeometry args={[0.18, 0.6, 4]} />
                <meshBasicMaterial color="#ff5579" toneMapped={false} />
              </mesh>
            )
          })}
          <RoundedBox position={[0.13, 0.14, 0.24]} args={[0.88, 0.5, 0.14]} radius={0.08} smoothness={2}>
            <meshStandardMaterial color="#4c1731" emissive="#8e173f" emissiveIntensity={0.72} />
          </RoundedBox>
          <RoundedBox position={[-0.18, -0.17, 0.29]} args={[0.68, 0.38, 0.13]} radius={0.07} smoothness={2}>
            <meshStandardMaterial color="#751b3c" emissive="#b5234f" emissiveIntensity={0.68} />
          </RoundedBox>
          {[0.24, 0.08, -0.12].map((y, line) => (
            <mesh key={y} position={[line === 2 ? -0.14 : 0.18, y, 0.37]}>
              <boxGeometry args={[line === 2 ? 0.36 : 0.56 - line * 0.08, 0.045, 0.03]} />
              <meshBasicMaterial color="#ff7892" toneMapped={false} />
            </mesh>
          ))}
        </group>
      ))}
    </>
  )
}

function ThreadSplitHazard({ hazard }: { hazard: Hazard }) {
  const root = useRef<THREE.Group>(null)
  const blocks = useRef<(THREE.Group | null)[]>([])
  useFrame((state) => {
    if (!root.current) return
    const approach = THREE.MathUtils.clamp((hazard.z + 13) / (PLAYER_Z + 13), 0, 1)
    const splitProgress = hazard.warned ? smoothstep((approach - 0.14) / 0.46) : 0
    const sourceLane = hazard.motion.type === 'thread_split' ? hazard.motion.openingLane : 1
    blocks.current.forEach((block, index) => {
      if (!block) return
      const lane = hazard.blockedLanes[index]
      block.position.x = THREE.MathUtils.lerp(LANES[sourceLane], LANES[lane], splitProgress)
      block.rotation.z = (index ? 0.1 : -0.1) * splitProgress
      block.scale.setScalar(0.72 + splitProgress * 0.28 + Math.sin(state.clock.elapsedTime * 8 + index) * 0.018)
    })
  })
  return (
    <group ref={root}>
      {hazard.blockedLanes.map((lane, index) => (
        <group key={lane} ref={(node) => { blocks.current[index] = node }} position={[LANES[lane], 1.02, 0]}>
          <RoundedBox args={[1.76, 1.92, 0.56]} radius={0.13} smoothness={3} castShadow>
            <meshStandardMaterial color={index % 2 ? '#7d1835' : '#93203e'} emissive="#5f102c" emissiveIntensity={0.8} roughness={0.48} />
          </RoundedBox>
          <mesh position={[lane < 1 ? 0.58 : -0.58, 0, 0.34]} rotation={[0, 0, lane < 1 ? -0.48 : 0.48]}>
            <coneGeometry args={[0.24, 0.88, 3]} />
            <meshBasicMaterial color="#ff5b74" toneMapped={false} />
          </mesh>
          {[0.42, 0.08, -0.26].map((y, line) => (
            <mesh key={y} position={[0, y, 0.31]}>
              <boxGeometry args={[1.08 - line * 0.14, 0.05, 0.04]} />
              <meshBasicMaterial color="#ff8ea0" transparent opacity={0.72} />
            </mesh>
          ))}
        </group>
      ))}
    </group>
  )
}

function WatchingEyeHazard({ hazard }: { hazard: Hazard }) {
  const root = useRef<THREE.Group>(null)
  const ring = useRef<THREE.Mesh>(null)
  const orbit = useRef<THREE.Group>(null)
  const attackZone = useRef<THREE.Group>(null)
  useFrame((state) => {
    if (!root.current || !ring.current || !orbit.current || !attackZone.current) return
    root.current.position.x = LANES[hazard.primaryLane]
    root.current.position.y = 1.28 + Math.sin(state.clock.elapsedTime * 2.8) * 0.12
    const approach = THREE.MathUtils.clamp((hazard.z + 12) / (PLAYER_Z + 12), 0, 1)
    const fire = hazard.warned ? smoothstep((approach - 0.48) / 0.34) : 0
    const pulse = 1 + Math.sin(state.clock.elapsedTime * (hazard.warned ? 9 : 4.4)) * (hazard.warned ? 0.13 : 0.06)
    ring.current.rotation.z = state.clock.elapsedTime * 0.55
    ring.current.scale.setScalar(pulse)
    orbit.current.rotation.z = -state.clock.elapsedTime * 0.92
    attackZone.current.visible = fire > 0.02
    attackZone.current.scale.set(0.72 + fire * 0.28, Math.max(0.02, fire), 0.72 + fire * 0.28)
  })
  return (
    <group ref={root}>
      <mesh position={[0, 0, 0.02]} rotation={[Math.PI / 2, 0, 0]} scale={[1, 1, 0.42]} castShadow>
        <cylinderGeometry args={[0.82, 0.9, 0.18, 10]} />
        <meshStandardMaterial color="#2a1452" emissive="#3f1677" emissiveIntensity={0.85} metalness={0.22} roughness={0.42} />
      </mesh>
      <mesh ref={ring} position={[0, 0, 0.16]} castShadow>
        <torusGeometry args={[0.76, 0.13, 9, 28]} />
        <meshStandardMaterial color="#9552e8" emissive="#6720bd" emissiveIntensity={1.5} metalness={0.32} roughness={0.3} toneMapped={false} />
      </mesh>
      <AtlasBillboard tile="alien" position={[0, 0, 0.24]} size={[1.34, 1.34]} renderOrder={4} />
      <mesh position={[0, 0, 0.3]} scale={[0.11, 0.35, 0.07]}>
        <sphereGeometry args={[1, 12, 8]} />
        <meshBasicMaterial color="#160b2d" />
      </mesh>
      <group ref={orbit} position={[0, 0, 0.28]}>
        {Array.from({ length: 3 }, (_, index) => {
          const angle = (index / 3) * Math.PI * 2
          return (
            <mesh key={index} position={[Math.cos(angle) * 1.02, Math.sin(angle) * 1.02, 0]} rotation={[index, index * 0.7, angle]}>
              <tetrahedronGeometry args={[0.18]} />
              <meshStandardMaterial color="#c678ff" emissive="#7a2bd1" emissiveIntensity={1.25} toneMapped={false} />
            </mesh>
          )
        })}
      </group>
      <group ref={attackZone} position={[0, -0.72, 0.04]}>
        <mesh>
          <cylinderGeometry args={[0.18, 0.62, 1.45, 12, 1, true]} />
          <meshBasicMaterial color="#b860ff" transparent opacity={0.34} depthWrite={false} side={THREE.DoubleSide} toneMapped={false} />
        </mesh>
        <mesh position={[0, -0.73, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.42, 0.72, 24]} />
          <meshBasicMaterial color="#c86fff" transparent opacity={0.72} side={THREE.DoubleSide} toneMapped={false} />
        </mesh>
      </group>
    </group>
  )
}

function GravityDistortionHazard({ hazard }: { hazard: Hazard }) {
  const roots = useRef<(THREE.Group | null)[]>([])
  useFrame((state) => {
    roots.current.forEach((root, index) => {
      if (!root) return
      const pulse = 1 + Math.sin(state.clock.elapsedTime * 5 + index) * 0.055
      root.rotation.y = Math.sin(state.clock.elapsedTime * 1.9 + index) * 0.18
      root.scale.set(pulse, 1 / pulse, pulse)
    })
  })
  return (
    <>
      {hazard.blockedLanes.map((lane, index) => (
        <group key={lane} ref={(node) => { roots.current[index] = node }} position={[LANES[lane], 0.85, 0]}>
          {[-0.62, -0.24, 0.24, 0.62].map((x, finIndex) => (
            <mesh key={x} position={[x, (finIndex % 2 ? 0.18 : -0.08), 0]} rotation={[0, 0, x * -0.48]} castShadow>
              <tetrahedronGeometry args={[0.32 + (finIndex % 2) * 0.08]} />
              <meshStandardMaterial color={finIndex % 2 ? '#a957e4' : '#5342a8'} emissive={finIndex % 2 ? '#5d2095' : '#272171'} emissiveIntensity={1.08} roughness={0.36} />
            </mesh>
          ))}
          <mesh position={[0, 0.08, 0.18]} rotation={[0, 0, Math.PI / 4]} castShadow>
            <octahedronGeometry args={[0.42, 0]} />
            <meshStandardMaterial color="#c666ef" emissive="#7128bd" emissiveIntensity={1.36} roughness={0.3} toneMapped={false} />
          </mesh>
          {[-0.62, 0.62].map((x) => (
            <mesh key={x} position={[x, -0.78, 0.18]} rotation={[-Math.PI / 2, 0, x < 0 ? Math.PI / 2 : -Math.PI / 2]}>
              <coneGeometry args={[0.15, 0.5, 3]} />
              <meshBasicMaterial color="#c36cff" transparent opacity={0.88} toneMapped={false} />
            </mesh>
          ))}
          <mesh position={[0, -0.79, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[1.72, 1.28]} />
            <meshBasicMaterial color="#7f36b5" transparent opacity={hazard.warned ? 0.18 : 0.07} depthWrite={false} side={THREE.DoubleSide} />
          </mesh>
        </group>
      ))}
    </>
  )
}

function OrbitingShardsHazard({ hazard }: { hazard: Hazard }) {
  const roots = useRef<(THREE.Group | null)[]>([])
  useFrame((state) => {
    const approach = THREE.MathUtils.clamp((hazard.z + 13) / (PLAYER_Z + 13), 0, 1)
    const lock = hazard.warned ? smoothstep((approach - 0.22) / 0.34) : 0
    roots.current.forEach((root, index) => {
      if (!root) return
      const direction = index % 2 ? -1 : 1
      root.position.y = 1.04 + Math.sin(state.clock.elapsedTime * 3.2 + index) * 0.055
      root.rotation.z = Math.sin(state.clock.elapsedTime * 2.2 + index) * 0.08 * (1 - lock)
      root.children.forEach((child, shardIndex) => {
        const column = shardIndex % 2
        const row = Math.floor(shardIndex / 2)
        const spread = 0.38 + lock * 0.26
        child.position.set((column ? 1 : -1) * spread, (row - 1) * 0.58, 0.04 + (column ? 0.05 : -0.03))
        child.rotation.set(row * 0.46, direction * (0.3 + row * 0.2), (column ? -1 : 1) * (0.34 + lock * 0.28))
      })
    })
  })
  return (
    <>
      {hazard.blockedLanes.map((lane, laneIndex) => (
        <group key={lane} ref={(node) => { roots.current[laneIndex] = node }} position={[LANES[lane], 1.04, 0]}>
          {Array.from({ length: 6 }, (_, index) => (
            <mesh key={index} castShadow>
              <tetrahedronGeometry args={[index < 2 ? 0.38 : 0.32]} />
              <meshStandardMaterial
                color={index % 2 ? '#b865ff' : '#6f58dc'}
                emissive={index % 2 ? '#5b1fa8' : '#35218c'}
                emissiveIntensity={0.86}
                metalness={0.32}
                roughness={0.34}
                transparent
                opacity={0.76}
                toneMapped={false}
              />
            </mesh>
          ))}
        </group>
      ))}
    </>
  )
}

function Hazards({ model }: { model: GameModel }) {
  const refs = useRef<(THREE.Group | null)[]>([])
  useFrame((state) => {
    model.hazards.forEach((hazard, index) => {
      const group = refs.current[index]
      if (!group) return
      group.position.set(0, 0, hazard.z)
      group.visible = hazard.z > -72 && hazard.z < PLAYER_Z + 1.15
      const alienFloat = hazard.theme === 'alien' ? Math.sin(state.clock.elapsedTime * 2.1 + hazard.poolId) * 0.035 : 0
      group.position.y = alienFloat
      const contactScale = hazard.z > -8 && hazard.kind !== 'orbiting_shards' ? 1.055 : 1
      group.scale.setScalar(contactScale)
    })
  })
  return (
    <>
      {model.hazards.map((hazard, index) => (
        <group key={hazard.poolId} ref={(node) => { refs.current[index] = node }}>
          <HazardTelegraph hazard={hazard} />
          {hazard.kind === 'yarn_ball' && <YarnBallHazard hazard={hazard} />}
          {hazard.kind === 'cat_pounce' && <CatPounceHazard hazard={hazard} />}
          {hazard.kind === 'laser_sweep' && <LaserSweepHazard hazard={hazard} />}
          {hazard.kind === 'reply_wall' && <ReplyWallHazard hazard={hazard} />}
          {hazard.kind === 'argument_burst' && <ArgumentBurstHazard hazard={hazard} />}
          {hazard.kind === 'thread_split' && <ThreadSplitHazard hazard={hazard} />}
          {hazard.kind === 'watching_eye' && <WatchingEyeHazard hazard={hazard} />}
          {hazard.kind === 'gravity_distortion' && <GravityDistortionHazard hazard={hazard} />}
          {hazard.kind === 'orbiting_shards' && <OrbitingShardsHazard hazard={hazard} />}
        </group>
      ))}
    </>
  )
}

function EchoPickups({ model }: { model: GameModel }) {
  const refs = useRef<(THREE.Group | null)[]>([])
  useFrame((state) => {
    model.pickups.forEach((pickup, i) => {
      const group = refs.current[i]
      if (!group) return
      const collecting = !pickup.active && pickup.collectTimer > 0
      const collectProgress = collecting ? 1 - pickup.collectTimer / 0.36 : 0
      const distanceFade = collecting ? 1 : THREE.MathUtils.smoothstep(pickup.z, -48, -24)
      group.visible = collecting || (pickup.active && pickup.z < PLAYER_Z + 1 && distanceFade > 0.015)
      group.position.set(
        THREE.MathUtils.lerp(LANES[pickup.lane], model.playerX, collectProgress),
        0.98 + Math.sin(state.clock.elapsedTime * 4 + i) * 0.12 + collectProgress * 1.15,
        pickup.z + collectProgress * 0.35,
      )
      group.rotation.y += 0.04
      const scale = collecting ? Math.max(0.05, 1.18 * (1 - collectProgress)) : 1.08 + Math.sin(state.clock.elapsedTime * 5 + i) * 0.06
      group.scale.setScalar(scale * distanceFade)
    })
  })
  return (
    <>
      {model.pickups.map((pickup, i) => (
        <group key={pickup.id} ref={(node) => { refs.current[i] = node }}>
          {pickup.kind === 'thread_shield' ? (
            <>
              <mesh rotation={[0, 0, Math.PI / 4]}>
                <dodecahedronGeometry args={[0.42, 0]} />
                <meshStandardMaterial color="#ffc45b" emissive="#d47722" emissiveIntensity={1.8} metalness={0.34} roughness={0.24} toneMapped={false} />
              </mesh>
              {[-0.58, 0.58].map((x) => (
                <mesh key={x} position={[x, 0, 0]} rotation={[0, 0, Math.PI / 4]}>
                  <octahedronGeometry args={[0.12, 0]} />
                  <meshBasicMaterial color="#fff0a1" toneMapped={false} />
                </mesh>
              ))}
            </>
          ) : (
            <>
              <mesh rotation={[0, 0, Math.PI / 4]}>
                <octahedronGeometry args={[0.34, 0]} />
                <meshStandardMaterial color="#9af8ff" emissive="#20cfff" emissiveIntensity={1.7} metalness={0.4} roughness={0.18} toneMapped={false} />
              </mesh>
              <mesh position={[0, -0.42, 0]} rotation={[0, 0, Math.PI]}>
                <coneGeometry args={[0.08, 0.34, 4]} />
                <meshBasicMaterial color="#55eaff" transparent opacity={0.74} toneMapped={false} />
              </mesh>
            </>
          )}
        </group>
      ))}
    </>
  )
}

function PlayerGuide({ model, presentation }: { model: GameModel; presentation: ScenePresentation }) {
  const guide = useRef<THREE.Group>(null)
  const shadow = useRef<THREE.Mesh>(null)
  useFrame((_, dt) => {
    if (!guide.current || !shadow.current) return
    const playerX = presentation === 'run'
      ? (model.mode === 'dying' || model.mode === 'dead' ? model.deathPlayerX : model.playerX)
      : 0
    guide.current.position.x = THREE.MathUtils.damp(guide.current.position.x, playerX, 18, dt)
    const heightFade = THREE.MathUtils.clamp(model.jumpY / 2, 0, 1)
    shadow.current.scale.setScalar(1 + heightFade * 0.34)
    ;(shadow.current.material as THREE.MeshBasicMaterial).opacity = 0.46 - heightFade * 0.32
  })
  return (
    <group ref={guide} position={[0, 0.045, PLAYER_Z]}>
      <mesh ref={shadow} position={[0, -0.018, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.68, 28]} />
        <meshBasicMaterial color="#03040e" transparent opacity={0.46} depthWrite={false} />
      </mesh>
      <mesh position={[0, 0.008, 0.42]} rotation={[-Math.PI / 2, 0, Math.PI]}>
        <coneGeometry args={[0.09, 0.24, 3]} />
        <meshBasicMaterial color="#63eaff" transparent opacity={0.36} depthWrite={false} toneMapped={false} />
      </mesh>
    </group>
  )
}

function SpeedLines({ model }: { model: GameModel }) {
  const root = useRef<THREE.Group>(null)
  useFrame(() => {
    if (!root.current) return
    root.current.children.forEach((line, i) => {
      line.position.z = ((-i * 7.3 + model.distance * 1.75 + 90) % 90) - 78
    })
  })
  return (
    <group ref={root}>
      {Array.from({ length: 12 }, (_, i) => {
        const side = i % 2 ? -1 : 1
        return (
          <mesh key={i} position={[side * (4.65 + (i % 3) * 0.24), 0.8 + (i % 5) * 0.83, -i * 7.3]}>
            <boxGeometry args={[0.025, 0.025, 2.8 + (i % 3)]} />
            <meshBasicMaterial color={i % 4 === 0 ? '#ff4f9b' : '#6eeaff'} transparent opacity={0.52} />
          </mesh>
        )
      })}
    </group>
  )
}

function ImpactEffects({ model, deathAnchorX }: { model: GameModel; deathAnchorX: number }) {
  const echoBurst = useRef<THREE.Group>(null)
  const burst = useRef<THREE.Group>(null)
  useFrame(() => {
    if (echoBurst.current) {
      echoBurst.current.visible = model.pop > 0
      const p = THREE.MathUtils.clamp(1 - model.pop / 0.4, 0, 1)
      echoBurst.current.position.set(model.popSide, 1.22, PLAYER_Z - 0.45)
      echoBurst.current.children.forEach((child, i) => {
        const a = (i / echoBurst.current!.children.length) * Math.PI * 2
        child.position.set(Math.cos(a) * p * 1.2, Math.sin(a) * p * 0.95, -p * 0.25)
        child.scale.setScalar(1 - p * 0.72)
      })
    }
    if (burst.current) {
      burst.current.visible = model.mode === 'dying' && model.deathTimer > 0.48
      const p = Math.min(1, (0.82 - model.deathTimer) / 0.58)
      burst.current.position.set(deathAnchorX, 1.15, PLAYER_Z)
      burst.current.children.forEach((child, i) => {
        const a = (i / burst.current!.children.length) * Math.PI * 2
        child.position.set(Math.cos(a) * p * 1.8, Math.sin(a) * p * 1.6, -p * (i % 3) * 0.4)
        child.scale.setScalar(1 - p * 0.45)
      })
    }
  })
  return (
    <>
      <group ref={echoBurst}>
        {Array.from({ length: 10 }, (_, i) => (
          <mesh key={i} rotation={[i * 0.7, i * 0.45, i]}>
            <octahedronGeometry args={[0.09 + (i % 2) * 0.035, 0]} />
            <meshBasicMaterial color={i % 3 === 0 ? '#ffffff' : '#5feaff'} toneMapped={false} />
          </mesh>
        ))}
      </group>
      <group ref={burst}>
        {Array.from({ length: 14 }, (_, i) => (
          <mesh key={i} rotation={[i, i * 0.4, i * 0.8]}>
            <tetrahedronGeometry args={[0.12 + (i % 3) * 0.04]} />
            <meshBasicMaterial color={i % 2 ? '#ff3f83' : '#8d5cff'} transparent opacity={0.58} toneMapped={false} />
          </mesh>
        ))}
      </group>
    </>
  )
}

function MemoryStage() {
  return (
    <group position={[0, 0.03, PLAYER_Z]}>
      <mesh position={[0, 0.08, 0]} receiveShadow>
        <cylinderGeometry args={[1.34, 1.58, 0.18, 10]} />
        <meshStandardMaterial color="#141936" emissive="#152b48" emissiveIntensity={0.55} metalness={0.5} roughness={0.4} />
      </mesh>
      {Array.from({ length: 6 }, (_, index) => {
        const angle = (index / 6) * Math.PI * 2
        return (
          <mesh key={index} position={[Math.cos(angle) * 1.1, 0.21, Math.sin(angle) * 1.1]} rotation={[0, -angle, 0]}>
            <boxGeometry args={[0.28, 0.025, 0.055]} />
            <meshBasicMaterial color={index % 2 ? '#4a3c91' : '#4fd8ef'} transparent opacity={0.54} toneMapped={false} />
          </mesh>
        )
      })}
    </group>
  )
}

function getThreadCatAwareness(model: GameModel): ThreadCatAwareness | null {
  const nearest = model.hazards
    .filter((hazard) => !hazard.resolved && hazard.z > -18 && hazard.z < PLAYER_Z + 1)
    .reduce<Hazard | null>((current, hazard) => {
      if (!current) return hazard
      return Math.abs(hazard.z - PLAYER_Z) < Math.abs(current.z - PLAYER_Z) ? hazard : current
    }, null)
  if (!nearest) return null
  const hazardX = nearest.motion.type === 'roll_lane_change' || nearest.motion.type === 'crouch_pounce'
    ? laneFloatToX(nearest.laneFloat)
    : LANES[nearest.primaryLane]
  return {
    relativeX: THREE.MathUtils.clamp((hazardX - model.playerX) / 2.25, -1, 1),
    proximity: THREE.MathUtils.clamp((nearest.z + 18) / (PLAYER_Z + 18), 0, 1),
    kind: nearest.kind === 'laser_sweep'
      ? 'laser'
      : nearest.theme === 'cats'
        ? 'cat'
        : nearest.theme === 'drama'
          ? 'drama'
          : nearest.theme === 'alien'
            ? 'alien'
            : 'other',
  }
}

function GameScene({
  model,
  publish,
  presentation,
  active,
  selectedMutationId,
}: {
  model: GameModel
  publish: () => void
  presentation: ScenePresentation
  active: boolean
  selectedMutationId?: MutationId | null
}) {
  const accumulator = useRef(0)
  const phaseSnapshot = getRunPhaseSnapshot(model.phasePlan, model.distance)
  const bossFrame = getBossFrame(model.bossPlan, model.bossState)
  const worldColors = phaseSnapshot.phase === 'calm'
    ? { background: '#070718', fog: '#0b0a22', key: '#d9e6ff', accent: '#4bdcff' }
    : phaseSnapshot.phase === 'pressure'
      ? { background: '#090619', fog: '#130a24', key: '#d7d5ff', accent: '#a45cff' }
      : { background: '#100611', fog: '#1b0819', key: '#ffd6e0', accent: '#ff436f' }
  const showIntactThreadCat = presentation !== 'run'
    || model.mode !== 'dying'
    || model.deathSequenceMs < 430
    || model.deathSequenceMs >= 2250
  const threadCatPresentation: ScenePresentation = presentation === 'run'
    && model.mode === 'dying'
    && model.deathSequenceMs >= 2250
    ? 'reveal'
    : presentation
  const deathAnchorX = model.mode === 'dying' || model.mode === 'dead' ? model.deathPlayerX : model.playerX
  const threadCatOffsetX = presentation === 'run' ? deathAnchorX - model.playerX : -model.playerX
  useFrame((_, dt) => {
    if (active) updateModel(model, dt)
    if (!active) return
    accumulator.current += dt
    if (accumulator.current > 0.08 || (active && model.mode !== 'running')) {
      accumulator.current = 0
      publish()
    }
  })
  return (
    <>
      <color attach="background" args={[worldColors.background]} />
      <fog attach="fog" args={[worldColors.fog, 18, phaseSnapshot.phase === 'collapse' ? 70 : 78]} />
      <ambientLight intensity={0.56} color="#7873bd" />
      <hemisphereLight args={['#8c7fff', '#090818', 1.15]} />
      <directionalLight position={[-4, 8, 6]} intensity={2.4} color={worldColors.key} castShadow shadow-mapSize={[1024, 1024]} shadow-camera-far={35} />
      <pointLight position={[4, 2.5, 1]} color="#ff3686" intensity={6} distance={13} />
      <pointLight position={[-4, 3, -10]} color={worldColors.accent} intensity={7} distance={20} />
      <pointLight position={[0, 3.2, 5.8]} color="#c7faff" intensity={4.2} distance={10} />
      <CameraRig model={model} presentation={presentation} />
      <Road model={model} />
      {presentation !== 'run' && <TunnelArchitecture />}
      {presentation === 'run' && <PhaseEnvironment snapshot={phaseSnapshot} distance={model.distance} bossActive={model.bossStarted} />}
      {presentation === 'run' && (
        <WatchingThreadBoss frame={bossFrame} playerZ={PLAYER_Z} visible={model.bossStarted} />
      )}
      {presentation === 'run' && !model.bossStarted && <SpeedLines model={model} />}
      {presentation === 'run' && model.mode === 'running' && <EchoPickups model={model} />}
      {presentation === 'run' && model.mode === 'running' && !model.bossStarted && (
        <DeathEcho trace={model.deathEchoTrace} currentDistance={() => model.distance} playerZ={PLAYER_Z} />
      )}
      {presentation === 'run' && !model.bossStarted && <Hazards model={model} />}
      {presentation !== 'run' && <MemoryStage />}
      <PlayerGuide model={model} presentation={presentation} />
      <group visible={showIntactThreadCat} position={[threadCatOffsetX, 0, 0]}>
        <ThreadCat
          model={model}
          presentation={threadCatPresentation}
          selectedMutationId={selectedMutationId}
          playerZ={PLAYER_Z}
          awareness={threadCatPresentation === 'run' ? getThreadCatAwareness(model) : null}
        />
      </group>
      {presentation === 'run' && (
        <ThreadCatFracture
          active={model.mode === 'dying'}
          eventKey={model.deathEventKey}
          seed={`${model.seed}:${model.deathEventKey}`}
          cause={model.deathCause ?? 'unknown'}
          collisionDirection={[Math.sign(deathAnchorX - model.deathFocusX) || Math.sign(deathAnchorX) || 1, 0.12, 0.18]}
          fragmentCount={112}
          timelineMs={model.deathSequenceMs}
          position={[deathAnchorX, 0.72 + model.jumpY, PLAYER_Z]}
          scale={0.62}
        />
      )}
      <ImpactEffects model={model} deathAnchorX={deathAnchorX} />
    </>
  )
}

type AppView = 'today' | 'playing' | 'reveal' | 'memory' | 'community'

const HAZARD_LABELS: Record<HazardKind, string> = {
  yarn_ball: 'Yarn Ball',
  cat_pounce: 'Cat Pounce',
  laser_sweep: 'Laser Sweep',
  reply_wall: 'Reply Wall',
  argument_burst: 'Argument Burst',
  thread_split: 'Thread Split',
  watching_eye: 'Watching Eye',
  gravity_distortion: 'Gravity Distortion',
  orbiting_shards: 'Orbiting Shards',
}

const BOSS_STAGE_PRESENTATION = [
  { label: 'GAZE', instruction: 'FOLLOW THE OPEN LANE' },
  { label: 'GRAB', instruction: 'MOVE, THEN JUMP' },
  { label: 'COLLAPSE', instruction: 'LANE → JUMP → LANE' },
] as const

function deathPresentationLabel(model: GameModel) {
  if (model.bossStarted && model.bossState.status === 'failed') {
    const failedAtSeconds = model.bossState.failedAtSeconds ?? model.bossState.elapsedSeconds
    const failureFrame = getBossFrame(model.bossPlan, {
      ...model.bossState,
      elapsedSeconds: failedAtSeconds,
      status: 'running',
    })
    if (failureFrame.attack) {
      return `WATCHING THREAD — ${failureFrame.attack.kind.replaceAll('_', ' ').toUpperCase()}`
    }
  }
  return model.deathCause ? HAZARD_LABELS[model.deathCause] : 'The Thread'
}

function audioCueForEvent(event: GameEvent): AudioCue | null {
  switch (event.kind) {
    case 'pickup': return 'echo'
    case 'combo': return 'combo'
    case 'near_miss': return 'near_miss'
    case 'shield_on': return 'shield'
    case 'shield_break': return 'shield_break'
    case 'takeoff': return 'jump'
    case 'landing': return 'land'
    case 'milestone': return 'combo'
    case 'collision': return 'collision'
    case 'death': return 'death'
    case 'restart': return 'restart'
    case 'boss_intro': return 'alien_pulse'
    case 'boss_warning':
      if (event.hazardKind === 'thread_split') return 'drama_burst'
      if (event.hazardKind === 'laser_sweep') return 'laser_warn'
      return 'alien_pulse'
    case 'boss_survived': return 'combo'
    case 'mutation_rebuild': return 'mutation'
    case 'hazard_warning':
      if (event.hazardKind === 'laser_sweep') return 'laser_warn'
      if (event.hazardKind === 'yarn_ball' || event.hazardKind === 'cat_pounce') return 'cat_warn'
      if (event.hazardKind === 'reply_wall') return 'drama_burst'
      if (event.hazardKind === 'argument_burst' || event.hazardKind === 'thread_split') return 'drama_burst'
      return 'alien_pulse'
    case 'hazard_action':
      if (event.hazardKind === 'cat_pounce' || event.hazardKind === 'yarn_ball') return 'cat_pounce'
      if (event.hazardKind === 'laser_sweep') return 'laser_sweep'
      if (event.hazardKind === 'reply_wall') return 'reply_impact'
      if (event.hazardKind === 'argument_burst' || event.hazardKind === 'thread_split') return 'drama_burst'
      return 'alien_pulse'
    default: return null
  }
}

function chooseMutationOverride(profile: ThreadRunnerProfileV1, model: GameModel): MutationId | undefined {
  const owned = new Set(profile.mutations.map((entry) => entry.id))
  if (model.echoesCollected >= 8 && !owned.has('echo-core')) return 'echo-core'
  if (profile.currentStreak >= 2 && profile.mutations.length >= 4 && profile.totalRuns % 5 === 4 && !owned.has('wholesome-halo')) {
    return 'wholesome-halo'
  }
  return undefined
}

function formatRunDate(date: string) {
  const parsed = new Date(`${date}T00:00:00Z`)
  return Number.isNaN(parsed.valueOf())
    ? date
    : parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).toUpperCase()
}

function previousUtcDate(date: string) {
  const parsed = new Date(`${date}T00:00:00.000Z`)
  parsed.setUTCDate(parsed.getUTCDate() - 1)
  return parsed.toISOString().slice(0, 10)
}

type PersistenceStatus = 'ready' | 'signed-out' | 'unavailable'
type CommunityStatus = 'loading' | 'ready' | 'unavailable'

interface LoadedThreadRunnerProps {
  platform: ThreadRunnerPlatform
  platformMode: RuntimePlatformMode
  dailyConfig: DailyRunConfig
  initialProfile: ThreadRunnerProfileV1
  initialUser: PlatformUser | null
  initialCommunityResults: CommunityResults | null
  initialCommunityStatus: CommunityStatus
  initialLeaderboard: LeaderboardEntry[]
  initialPersistenceStatus: PersistenceStatus
  initialPlatformNotice: string | null
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiPlatformError && error.status === 401
}

function LoadedThreadRunner({
  platform,
  platformMode,
  dailyConfig,
  initialProfile,
  initialUser,
  initialCommunityResults,
  initialCommunityStatus,
  initialLeaderboard,
  initialPersistenceStatus,
  initialPlatformNotice,
}: LoadedThreadRunnerProps) {
  const boot = useMemo(() => {
    const model = createModel(dailyConfig.seed, dailyConfig.activeTheme)
    model.mutationIds = initialProfile.mutations.map((entry) => entry.id)
    model.mutationDepths = Object.fromEntries(initialProfile.mutations.map((entry) => [entry.id, entry.depth]))
    model.mutation = model.mutationIds.length
    return { profile: initialProfile, model }
  }, [dailyConfig, initialProfile])
  const model = boot.model
  const [profile, setProfile] = useState(boot.profile)
  const profileRef = useRef(boot.profile)
  const [appView, setAppView] = useState<AppView>('today')
  const [revealedMutation, setRevealedMutation] = useState<MutationChange | null>(null)
  const [selectedMutationId, setSelectedMutationId] = useState<MutationId | null>(() => boot.profile.mutations[0]?.id ?? null)
  const [communityResults] = useState<CommunityResults | null>(initialCommunityResults)
  const [platformUser] = useState<PlatformUser | null>(initialUser)
  const [communityStatus] = useState<CommunityStatus>(initialCommunityStatus)
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>(initialLeaderboard)
  const [persistenceStatus, setPersistenceStatus] = useState<PersistenceStatus>(initialPersistenceStatus)
  const [platformNotice, setPlatformNotice] = useState<string | null>(initialPlatformNotice)
  const profileSaveQueue = useRef<Promise<void>>(Promise.resolve())
  const [sceneReady, setSceneReady] = useState(false)
  const [muted, setMuted] = useState(() => threadRunnerAudio.getPreferences().muted)
  const communityReturnView = useRef<AppView>('today')
  const runCommunityCount = useRef<number | null>(null)
  const memoryReturnView = useRef<'today' | 'reveal'>('today')
  const finalizedDeathEvent = useRef(0)
  const finalizedSuccessEvent = useRef(0)
  const consumedAudioEvent = useRef(0)
  const [hud, setHud] = useState({
    echo: 0,
    echoGain: 1,
    echoPulse: 0,
    mode: model.mode,
    mutation: model.mutation,
    speed: model.speed,
    distance: model.distance,
    comboCount: 0,
    comboMultiplier: 1,
    comboPulse: 0,
    shieldTimer: 0,
    nearMisses: 0,
    nearMissPulse: 0,
    milestone: 0,
    milestonePulse: 0,
    deathCause: model.deathCause,
    deathSequenceMs: 0,
    dailyComplete: model.dailyComplete,
  })

  const persistProfile = useCallback((nextProfile: ThreadRunnerProfileV1) => {
    if (persistenceStatus !== 'ready') return
    profileSaveQueue.current = profileSaveQueue.current
      .then(() => platform.saveProfile(nextProfile))
      .catch((error) => {
        setPersistenceStatus(isUnauthorized(error) ? 'signed-out' : 'unavailable')
      })
  }, [persistenceStatus, platform])

  const submitRunMemory = useCallback((memory: RunMemory) => {
    if (persistenceStatus !== 'ready' || !platformUser) return
    const entry: LeaderboardEntry = {
      id: memory.id,
      userId: platformUser.id,
      displayName: platformUser.displayName,
      score: memory.score,
      echo: memory.echo,
      date: memory.date,
      createdAt: memory.completedAt,
    }
    void platform.submitScore(entry)
      .then(() => {
        void platform.getLeaderboard(10)
          .then(setLeaderboard)
          .catch(() => setPlatformNotice('LEADERBOARD UNAVAILABLE'))
      })
      .catch((error) => {
        if (isUnauthorized(error)) setPersistenceStatus('signed-out')
        setPlatformNotice(isUnauthorized(error) ? 'SIGN IN TO SUBMIT RUNS' : 'RUN SUBMISSION UNAVAILABLE')
      })
  }, [persistenceStatus, platform, platformUser])

  useEffect(() => {
    const removeGestureUnlock = threadRunnerAudio.installGestureUnlock(window)
    const preferences = threadRunnerAudio.getPreferences()
    if (!preferences.muted) threadRunnerAdaptiveMusic.start()
    const storedProfile = profileRef.current
    if (
      storedProfile.audio.muted !== preferences.muted
      || storedProfile.audio.musicVolume !== preferences.musicVolume
      || storedProfile.audio.sfxVolume !== preferences.sfxVolume
    ) {
      const synchronizedProfile = { ...storedProfile, audio: { ...preferences }, updatedAt: new Date().toISOString() }
      profileRef.current = synchronizedProfile
      setProfile(synchronizedProfile)
      persistProfile(synchronizedProfile)
    }
    return () => {
      removeGestureUnlock()
      threadRunnerAdaptiveMusic.stop()
    }
  }, [persistProfile])
  const touchStart = useRef<[number, number] | null>(null)
  const publish = useCallback(() => {
    setHud({
      echo: model.echo,
      echoGain: model.echoGain,
      echoPulse: model.echoPulse,
      mode: model.mode,
      mutation: model.mutation,
      speed: model.speed,
      distance: model.distance,
      comboCount: model.comboCount,
      comboMultiplier: model.comboMultiplier,
      comboPulse: model.comboPulse,
      shieldTimer: model.shieldTimer,
      nearMisses: model.nearMisses,
      nearMissPulse: model.nearMissPulse,
      milestone: model.milestone,
      milestonePulse: model.milestonePulse,
      deathCause: model.deathCause,
      deathSequenceMs: model.deathSequenceMs,
      dailyComplete: model.dailyComplete,
    })
  }, [model])

  const playInputCue = useCallback((cue: AudioCue) => {
    if (threadRunnerAudio.play(cue)) return
    void threadRunnerAudio.unlock().then((ready) => {
      if (ready) threadRunnerAudio.play(cue)
    })
  }, [])

  const playButtonCue = useCallback(() => playInputCue('button'), [playInputCue])

  useEffect(() => {
    for (const event of model.events) {
      if (event.id <= consumedAudioEvent.current) continue
      consumedAudioEvent.current = event.id
      const cue = audioCueForEvent(event)
      if (cue) threadRunnerAudio.play(cue, event.value ? Math.min(1.25, 0.8 + event.value * 0.1) : 1)
      if (event.kind === 'boss_warning') threadRunnerAdaptiveMusic.pulseBossAttack(0.9)
      if (event.kind === 'death') threadRunnerAdaptiveMusic.triggerDeath()
      if (event.kind === 'mutation_rebuild') threadRunnerAdaptiveMusic.triggerReconstruction()
      if (event.kind === 'boss_survived') threadRunnerAdaptiveMusic.triggerCompletion()
    }
  }, [hud, model])

  useEffect(() => {
    const phase = getRunPhaseSnapshot(model.phasePlan, model.distance)
    threadRunnerAdaptiveMusic.setPhaseWeights(phase.visual.music)
    threadRunnerAdaptiveMusic.setBoss(model.bossStarted && model.bossState.status === 'running' ? 1 : 0)
    let deathMix = 0
    if (model.mode === 'dying') {
      const elapsed = model.deathSequenceMs
      if (elapsed < FRACTURE_TIMELINE_MS.fractureEnd) {
        deathMix = 1
      } else if (elapsed < FRACTURE_TIMELINE_MS.orbitEnd) {
        const progress = (elapsed - FRACTURE_TIMELINE_MS.fractureEnd)
          / (FRACTURE_TIMELINE_MS.orbitEnd - FRACTURE_TIMELINE_MS.fractureEnd)
        deathMix = THREE.MathUtils.lerp(1, 0.62, progress)
      } else if (elapsed < FRACTURE_TIMELINE_MS.reconstructEnd) {
        const progress = (elapsed - FRACTURE_TIMELINE_MS.orbitEnd)
          / (FRACTURE_TIMELINE_MS.reconstructEnd - FRACTURE_TIMELINE_MS.orbitEnd)
        deathMix = THREE.MathUtils.lerp(0.48, 0.12, progress)
      } else {
        deathMix = 0.08
      }
    }
    threadRunnerAdaptiveMusic.setDeath(deathMix)
  }, [hud, model])

  useEffect(() => {
    if (hud.deathSequenceMs < FRACTURE_TIMELINE_MS.orbitEnd || model.deathMutationReady || !model.deathCause) return
    let deathEvent: GameEvent | undefined
    for (let index = model.events.length - 1; index >= 0; index -= 1) {
      if (model.events[index].kind === 'death') {
        deathEvent = model.events[index]
        break
      }
    }
    if (!deathEvent || deathEvent.id <= finalizedDeathEvent.current) return
    finalizedDeathEvent.current = deathEvent.id

    const currentProfile = profileRef.current
    const completedAt = new Date().toISOString()
    const score = Math.floor(model.distance) + model.echo * 10 + model.nearMisses * 25
    const runId = `${dailyConfig.date}-${currentProfile.totalRuns + 1}-${deathEvent.id}`
    const result = recordCompletedRun(currentProfile, {
      id: runId,
      date: dailyConfig.date,
      score,
      echo: model.echoesCollected,
      deathCause: model.deathCause,
      config: dailyConfig,
      completedAt,
      mutationOverride: chooseMutationOverride(currentProfile, model),
    })
    profileRef.current = result.profile
    setProfile(result.profile)
    persistProfile(result.profile)
    const runMemory = result.profile.runHistory.find((run) => run.id === runId)
    if (runMemory) submitRunMemory(runMemory)
    setRevealedMutation(result.mutationChanged)
    model.mutationIds = result.profile.mutations.map((entry) => entry.id)
    model.mutationDepths = Object.fromEntries(result.profile.mutations.map((entry) => [entry.id, entry.depth]))
    model.mutation = model.mutationIds.length
    model.deathMutationReady = true
    if (result.mutationChanged) {
      setSelectedMutationId(result.mutationChanged.id)
    }
  }, [dailyConfig, hud.deathSequenceMs, model, persistProfile, submitRunMemory])

  useEffect(() => {
    if (!hud.dailyComplete) return
    let successEvent: GameEvent | undefined
    for (let index = model.events.length - 1; index >= 0; index -= 1) {
      if (model.events[index].kind === 'boss_survived') {
        successEvent = model.events[index]
        break
      }
    }
    if (!successEvent || successEvent.id <= finalizedSuccessEvent.current) return
    const currentProfile = profileRef.current
    const result = recordSuccessfulRun(currentProfile, {
      id: `${dailyConfig.date}-${dailyConfig.seed}-survived`,
      date: dailyConfig.date,
      score: Math.floor(model.distance) + model.echo * 10 + model.nearMisses * 25,
      echo: model.echoesCollected,
      config: dailyConfig,
      completedAt: new Date().toISOString(),
    })
    if (!result.recorded) {
      finalizedSuccessEvent.current = successEvent.id
      return
    }
    finalizedSuccessEvent.current = successEvent.id
    profileRef.current = result.profile
    setProfile(result.profile)
    persistProfile(result.profile)
    if (result.memory) submitRunMemory(result.memory)
  }, [dailyConfig, hud.dailyComplete, model, persistProfile, submitRunMemory])

  useEffect(() => {
    if (hud.mode === 'dead' && model.deathMutationReady) setAppView('reveal')
  }, [hud.mode, model])

  const moveLane = useCallback((dir: number) => {
    if (appView !== 'playing' || model.mode !== 'running' || model.dailyComplete) return
    const nextLane = THREE.MathUtils.clamp(model.lane + dir, 0, 2)
    if (nextLane === model.lane) return
    model.lane = nextLane
    model.targetX = LANES[model.lane]
    model.switchPulse = 1
    model.switchDirection = Math.sign(dir)
    playInputCue('lane')
  }, [appView, model, playInputCue])

  const jump = useCallback(() => {
    if (appView !== 'playing' || model.mode !== 'running' || model.dailyComplete) return
    model.jumpBuffer = 0.12
  }, [appView, model])

  const doRestart = useCallback(() => {
    const voterCount = communityStatus === 'ready' ? communityResults?.votes.uniqueVoters : null
    runCommunityCount.current = typeof voterCount === 'number' && Number.isSafeInteger(voterCount) && voterCount > 0
      ? voterCount
      : null
    if (model.dailyComplete) restart(model)
    else beginRestart(model)
    setRevealedMutation(null)
    setAppView('playing')
    publish()
  }, [communityResults, communityStatus, model, publish])

  const startRun = useCallback(() => {
    playButtonCue()
    const voterCount = communityStatus === 'ready' ? communityResults?.votes.uniqueVoters : null
    runCommunityCount.current = typeof voterCount === 'number' && Number.isSafeInteger(voterCount) && voterCount > 0
      ? voterCount
      : null
    if (model.mode === 'dead') beginRestart(model)
    else if (model.distance > 0 || model.mode === 'restarting') restart(model)
    if (!profileRef.current.seenOnboarding) {
      const nextProfile = { ...profileRef.current, seenOnboarding: true, updatedAt: new Date().toISOString() }
      profileRef.current = nextProfile
      setProfile(nextProfile)
      persistProfile(nextProfile)
    }
    setRevealedMutation(null)
    setAppView('playing')
    publish()
  }, [communityResults, communityStatus, model, persistProfile, playButtonCue, publish])

  const openCommunity = useCallback((returnView: AppView) => {
    playButtonCue()
    communityReturnView.current = returnView
    setAppView('community')
  }, [playButtonCue])

  const openMemory = useCallback((returnView: 'today' | 'reveal') => {
    playButtonCue()
    memoryReturnView.current = returnView
    if (!selectedMutationId) setSelectedMutationId(profileRef.current.mutations[0]?.id ?? null)
    setAppView('memory')
  }, [playButtonCue, selectedMutationId])

  const returnFromMemory = useCallback(() => {
    playButtonCue()
    setAppView(memoryReturnView.current)
  }, [playButtonCue])

  const toggleAudio = useCallback(() => {
    const nextMuted = threadRunnerAudio.toggleMuted()
    if (nextMuted) threadRunnerAdaptiveMusic.stop(true)
    setMuted(nextMuted)
    const preferences = threadRunnerAudio.getPreferences()
    const synchronizedProfile = { ...profileRef.current, audio: { ...preferences }, updatedAt: new Date().toISOString() }
    profileRef.current = synchronizedProfile
    setProfile(synchronizedProfile)
    persistProfile(synchronizedProfile)
    if (!nextMuted) {
      void threadRunnerAudio.unlock().then((ready) => {
        if (ready) {
          threadRunnerAdaptiveMusic.start()
          threadRunnerAudio.play('button')
        }
      })
    }
  }, [persistProfile])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return
      if (event.code === 'Enter' && appView === 'today') {
        startRun()
        return
      }
      if (event.code === 'Escape' && appView === 'community') {
        setAppView(communityReturnView.current)
        return
      }
      if (event.code === 'ArrowLeft' || event.code === 'KeyA') moveLane(-1)
      if (event.code === 'ArrowRight' || event.code === 'KeyD') moveLane(1)
      if (event.code === 'Space' || event.code === 'ArrowUp' || event.code === 'KeyW') {
        event.preventDefault()
        jump()
      }
      if ((event.code === 'Enter' || event.code === 'KeyR') && model.mode === 'dead') doRestart()
      if (event.code === 'KeyB' && import.meta.env.DEV && new URLSearchParams(window.location.search).has('qa')) {
        stageQaHazard(model)
        publish()
      }
      if (event.code === 'KeyS' && import.meta.env.DEV && new URLSearchParams(window.location.search).has('qa')) {
        model.shieldTimer = 10
        model.shieldPulse = 1
        publish()
      }
      if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('qa')) {
        if (event.code === 'Digit1') {
          stageQaPhase(model, 0)
          publish()
        }
        if (event.code === 'Digit2') {
          stageQaPhase(model, 1)
          publish()
        }
        if (event.code === 'Digit3') {
          stageQaPhase(model, 2)
          publish()
        }
        if (event.code === 'Digit4') {
          stageQaBoss(model)
          publish()
        }
      }
      if (event.code === 'KeyF') {
        if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => undefined)
        else document.exitFullscreen().catch(() => undefined)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [appView, doRestart, jump, model, moveLane, publish, startRun])

  useEffect(() => {
    window.advanceTime = (ms: number) => {
      if (appView !== 'playing') {
        publish()
        return
      }
      const frames = Math.max(1, Math.round(ms / (1000 / 60)))
      for (let i = 0; i < frames && !model.dailyComplete; i += 1) updateModel(model, 1 / 60)
      publish()
    }
    window.render_game_to_text = () => JSON.stringify({
      coordinateSystem: 'Three.js world units; lanes x=-2.25,0,2.25; player z=2.45; hazards move toward increasing z/camera.',
      view: appView,
      mode: model.mode,
      player: {
        lane: model.lane,
        x: Number(model.playerX.toFixed(2)),
        laneVelocity: Number(model.laneV.toFixed(2)),
        jumpY: Number(model.jumpY.toFixed(2)),
        jumpVelocity: Number(model.jumpV.toFixed(2)),
        mutation: model.mutation,
      },
      echo: model.echo,
      echoesCollected: model.echoesCollected,
      combo: { count: model.comboCount, multiplier: model.comboMultiplier, timer: Number(model.comboTimer.toFixed(2)) },
      nearMisses: model.nearMisses,
      shieldSeconds: Number(model.shieldTimer.toFixed(2)),
      distance: Number(model.distance.toFixed(1)),
      milestone: model.milestone,
      deathCause: model.deathCause,
      deathPosition: model.mode === 'dying' || model.mode === 'dead'
        ? { lane: model.deathPlayerLane, x: Number(model.deathPlayerX.toFixed(2)) }
        : null,
      speed: Number(model.speed.toFixed(1)),
      phase: (() => {
        const phase = getRunPhaseSnapshot(model.phasePlan, model.distance)
        return {
          id: phase.phase,
          label: phase.label,
          progress: phase.phaseProgress,
          distanceToBoss: phase.distanceToBoss,
          boundaries: {
            calmEnd: model.phasePlan.calmEndDistance,
            pressureEnd: model.phasePlan.pressureEndDistance,
            bossStart: model.phasePlan.bossStartDistance,
          },
        }
      })(),
      boss: (() => {
        const frame = getBossFrame(model.bossPlan, model.bossState)
        return {
          started: model.bossStarted,
          status: model.bossState.status,
          stage: frame.stage,
          attack: frame.attack?.kind ?? null,
          safeLanes: frame.safeLanes,
          blockedLanes: frame.blockedLanes,
          finaleLane: frame.finaleLane,
          secondsRemaining: frame.secondsRemaining,
          dailyComplete: model.dailyComplete,
        }
      })(),
      effects: {
        hitStop: Number(model.hitStop.toFixed(3)),
        flash: Number(model.flash.toFixed(2)),
        pickupPop: Number(model.pop.toFixed(2)),
        distortion: Number(model.distortion.toFixed(2)),
        deathFocus: Number(model.deathFocusTimer.toFixed(2)),
        fracture: {
          eventKey: model.deathEventKey,
          elapsedMs: Math.round(model.deathSequenceMs),
          phase: fracturePhaseAt(model.deathSequenceMs),
          mutationReady: model.deathMutationReady,
        },
      },
      visibleHazards: model.hazards.filter((h) => h.z > -45 && h.z < 7).map((h) => ({
        kind: h.kind,
        lane: Number(h.laneFloat.toFixed(2)),
        blockedLanes: currentBlockedLanes(h),
        safeLanes: h.safeLanes,
        telegraphed: h.warned,
        z: Number(h.z.toFixed(1)),
      })),
      visiblePickups: model.pickups.filter((p) => p.active && p.z > -25 && p.z < 7).map((p) => ({ kind: p.kind, lane: p.lane, z: Number(p.z.toFixed(1)) })),
      recentEvents: model.events.slice(-8),
      dailyConfig,
      community: {
        status: communityStatus,
        acceptedCommands: communityResults?.votes.total ?? null,
        voices: communityResults?.votes.uniqueVoters ?? null,
        winners: communityResults ? {
          curseCats: communityResults.votes.curse.cats,
          trapDrama: communityResults.votes.trap.drama,
          mutateAlien: communityResults.votes.mutate.alien,
        } : null,
      },
      platform: {
        mode: platformMode,
        persistence: persistenceStatus,
        user: platformUser?.displayName ?? null,
        leaderboardEntries: leaderboard.length,
        notice: platformNotice,
      },
      audio: (() => {
        const adaptive = threadRunnerAdaptiveMusic.getSnapshot()
        return { muted, unlocked: threadRunnerAudio.unlocked, musicRequested: adaptive.requested, adaptive }
      })(),
      deathEcho: (() => {
        const trace = model.deathEchoTrace
        const playback = trace ? sampleDeathEchoAtDistance(trace, model.distance) : null
        return {
          stored: Boolean(trace),
          samples: trace?.samples.length ?? 0,
          deathDistance: trace?.deathDistance ?? null,
          active: playback?.active ?? false,
          complete: playback?.complete ?? false,
          collisionParticipation: false,
        }
      })(),
      revealedMutation,
      profile: {
        bestScore: profile.bestScore,
        totalRuns: profile.totalRuns,
        totalEcho: profile.totalEcho,
        currentStreak: profile.currentStreak,
        mutations: profile.mutations.map((entry) => ({ id: entry.id, depth: entry.depth })),
        recentRunCount: profile.runHistory.length,
        latestRunOutcome: profile.runHistory[0]?.outcome ?? null,
      },
      controls: 'Left/Right or A/D switch lanes; Space/Up/W jumps; R/Enter restarts after death; F toggles fullscreen.',
    })
  }, [appView, communityResults, communityStatus, dailyConfig, leaderboard.length, model, muted, persistenceStatus, platformMode, platformNotice, platformUser, profile, publish, revealedMutation])

  const onTouchEnd = (event: React.TouchEvent) => {
    if (appView !== 'playing') {
      touchStart.current = null
      return
    }
    const start = touchStart.current
    if (!start) return
    const end = event.changedTouches[0]
    if (!end) {
      touchStart.current = null
      return
    }
    const dx = end.clientX - start[0]
    const dy = end.clientY - start[1]
    if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 30) moveLane(dx > 0 ? 1 : -1)
    else if (dy < -25) jump()
    touchStart.current = null
  }

  const revealedDefinition = revealedMutation ? getMutationById(revealedMutation.id) : null
  const selectedMemory = selectedMutationId ? profile.mutations.find((entry) => entry.id === selectedMutationId) ?? null : null
  const selectedDefinition = selectedMutationId ? getMutationById(selectedMutationId) : null
  const latestRun = profile.runHistory[0]
  const pixelRatioCap = typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches ? 1.4 : 1.65
  const phaseSnapshot = getRunPhaseSnapshot(model.phasePlan, model.distance)
  const bossFrame = getBossFrame(model.bossPlan, model.bossState)
  const bossRailStage = bossFrame.stage === 'intro'
    ? 0
    : bossFrame.attack?.order ?? (bossFrame.stage === 'finale' || bossFrame.stage === 'survived' ? 3 : -1)
  const bossInstruction = bossFrame.stage === 'intro'
    ? BOSS_STAGE_PRESENTATION[0]
    : bossFrame.stage === 'telegraph' && bossFrame.attack
      ? BOSS_STAGE_PRESENTATION[bossFrame.attack.order]
      : bossFrame.stage === 'finale'
        ? { label: 'CORE EXPOSED', instruction: 'RUN THE OPEN THREAD' }
        : null
  const presentedDeathCause = deathPresentationLabel(model)
  const communityCalloutElapsed = model.runElapsedSeconds
  const showCommunityCallout = appView === 'playing'
    && hud.mode === 'running'
    && !model.dailyComplete
    && profile.seenOnboarding
    && communityCalloutElapsed >= 0.35
    && communityCalloutElapsed < 2.15
  const communityCalloutOpacity = showCommunityCallout
    ? Math.max(0, Math.min(
      1,
      (communityCalloutElapsed - 0.35) / 0.14,
      (2.15 - communityCalloutElapsed) / 0.24,
    ))
    : 0
  const bossIntroOpacity = bossFrame.stage === 'intro'
    ? Math.max(0, Math.min(
      1,
      bossFrame.elapsedSeconds / 0.14,
      (model.bossPlan.introSeconds - bossFrame.elapsedSeconds) / 0.2,
    ))
    : 0

  return (
    <main
      className="game-shell"
      data-view={appView}
      data-run-state={model.dailyComplete ? 'complete' : hud.mode}
      onTouchStart={(event) => {
        if (appView !== 'playing' || !event.touches[0]) return
        touchStart.current = [event.touches[0].clientX, event.touches[0].clientY]
      }}
      onTouchEnd={onTouchEnd}
      onTouchCancel={() => { touchStart.current = null }}
    >
      <Canvas
        shadows
        dpr={[1, pixelRatioCap]}
        camera={{ position: [0, 3.72, 9.45], fov: 56, near: 0.1, far: 150 }}
        gl={{ antialias: true, powerPreference: 'high-performance', toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.12 }}
        fallback={<div className="webgl-fallback"><strong>THE THREAD COULD NOT OPEN</strong><span>WebGL is required to enter today's run.</span></div>}
        onCreated={() => setSceneReady(true)}
      >
        <GameScene
          model={model}
          publish={publish}
          presentation={appView === 'memory' ? 'memory' : appView === 'reveal' ? 'reveal' : appView === 'playing' ? 'run' : 'idle'}
          active={appView === 'playing' && !(import.meta.env.DEV && new URLSearchParams(window.location.search).has('threadcatFreeze'))}
          selectedMutationId={selectedMutationId}
        />
      </Canvas>

      <div className="vignette" />
      <div className={`impact-flash ${model.flash > 0 ? 'is-active' : ''}`} />
      <div className={`restart-flash ${hud.mode === 'restarting' ? 'is-active' : ''}`} />
      {!sceneReady && <div className="loading-curtain"><span className="loading-mark">TR</span><strong>WEAVING TODAY'S THREAD</strong><i /></div>}

      <button
        type="button"
        className={`audio-toggle ${muted ? 'is-muted' : ''}`}
        aria-label={muted ? 'Unmute ThreadRunner audio' : 'Mute ThreadRunner audio'}
        aria-pressed={muted}
        onClick={toggleAudio}
      >
        <i /> {muted ? 'SOUND OFF' : 'SOUND ON'}
      </button>

      {appView === 'today' && (
        <section className="today-screen" data-testid="today-screen">
          <header className="today-header">
            <div className="brand-lockup">
              <span className="brand-mark">TR</span>
              <div><div className="eyebrow">COMMUNITY-SHAPED DAILY RUNNER</div><div className="brand">THREADRUNNER</div></div>
            </div>
            <div className="today-user"><span>{platformUser?.displayName ?? (platformMode === 'local' ? 'LOCAL RUNNER' : persistenceStatus === 'signed-out' ? 'SIGNED OUT' : 'IDENTITY UNAVAILABLE')}</span><i /></div>
          </header>
          {(platformNotice || persistenceStatus !== 'ready') && (
            <div className={`platform-status is-${persistenceStatus}`}>
              {platformNotice ?? (persistenceStatus === 'signed-out' ? 'SIGN IN TO SAVE RUNS' : 'PROFILE SYNC UNAVAILABLE')}
            </div>
          )}

          <div className="today-copy">
            <div className="eyebrow">TODAY // {formatRunDate(dailyConfig.date)} // SEED {dailyConfig.seed.slice(-4).toUpperCase()}</div>
            <h1>TODAY'S<br />RUN</h1>
            <p>Yesterday's comments built the tunnel. Survive what the community chose—or carry the failure forever.</p>

            <div className="today-modifiers" aria-label="Today's modifiers: Cats, Drama, Alien">
              <div><i className="modifier-icon cat" /><span>CURSE</span><strong>Cats</strong><small>pounces · yarn · lasers</small></div>
              <div><i className="modifier-icon drama" /><span>TRAP</span><strong>Drama</strong><small>walls · bursts · splits</small></div>
              <div><i className="modifier-icon alien" /><span>MUTATION</span><strong>Alien</strong><small>eyes · gravity · shards</small></div>
            </div>

            <div className={`onboarding-strip ${profile.seenOnboarding ? 'is-seen' : ''}`}>
              <span><b>01</b> ← → / SWIPE</span>
              <span><b>02</b> SPACE / SWIPE UP</span>
              <span><b>03</b> COLLECT ECHO</span>
              <span><b>04</b> DEATH MUTATES YOU</span>
            </div>

            <div className="today-actions">
              <button id="start-run" data-testid="start-run" type="button" className="primary-action today-play" onClick={startRun}>ENTER THE THREAD <span>↵</span></button>
              <button type="button" className="text-action" onClick={() => openMemory('today')}>AVATAR MEMORY {String(profile.mutations.length).padStart(2, '0')}</button>
              <button type="button" className="text-action" onClick={() => openCommunity('today')}>COMMUNITY RESULTS</button>
            </div>
          </div>

          <div className="community-hook">
            <span>YESTERDAY'S COMMENTS SHAPED TODAY'S RUN</span>
            <div className="community-command-row"><code>!curse cats</code><b>{communityResults?.votes.curse.cats ?? '—'} VOTES</b><em>CATS</em></div>
            <div className="community-command-row"><code>!trap drama</code><b>{communityResults?.votes.trap.drama ?? '—'} VOTES</b><em>DRAMA</em></div>
            <div className="community-command-row"><code>!mutate alien</code><b>{communityResults?.votes.mutate.alien ?? '—'} VOTES</b><em>ALIEN</em></div>
            <small>{communityStatus === 'ready' ? `${communityResults?.votes.uniqueVoters ?? 0} COMMUNITY VOICES // WHITELISTED COMMANDS ONLY` : communityStatus === 'loading' ? 'COUNTING YESTERDAY\'S COMMANDS' : 'COMMUNITY RESULTS UNAVAILABLE'}</small>
          </div>
        </section>
      )}

      {appView === 'community' && (
        <section className="community-screen" data-testid="community-screen">
          <header className="memory-header">
            <div className="brand-lockup"><span className="brand-mark">TR</span><div><div className="eyebrow">COMMUNITY INFLUENCE</div><div className="brand">RESULTS</div></div></div>
            <button type="button" className="text-action" onClick={() => { playButtonCue(); setAppView(communityReturnView.current) }}>BACK</button>
          </header>
          <div className="community-intro">
            <div className="eyebrow">YESTERDAY SPOKE // TODAY'S TUNNEL LISTENED</div>
            <h1>Yesterday's comments became today's danger.</h1>
            <p className="community-rules">
              <span>Duplicate supported commands count once.</span>
              <span>Each person's first supported command of the day is used.</span>
              <span>Tomorrow the community shapes a new run.</span>
            </p>
          </div>
          <div className="vote-ledger">
            <div className="eyebrow">WINNING COMMANDS</div>
            <div><code>!curse cats</code><span>{communityResults ? communityResults.votes.curse.cats : '—'} VOTES</span><strong>CAT HAZARDS</strong></div>
            <div><code>!trap drama</code><span>{communityResults ? communityResults.votes.trap.drama : '—'} VOTES</span><strong>REPLY TRAPS</strong></div>
            <div><code>!bless wholesome</code><span>{communityResults ? communityResults.votes.bless.wholesome : '—'} VOTES</span><strong>RARE HALO</strong></div>
            <div><code>!mutate alien</code><span>{communityResults ? communityResults.votes.mutate.alien : '—'} VOTES</span><strong>ALIEN SCARS</strong></div>
          </div>
          <aside className="tomorrow-preview">
            <div className="eyebrow">TODAY'S RESULT // {communityResults ? formatRunDate(communityResults.tomorrow.date) : 'CALCULATING'}</div>
            <h2>Cats<br />Drama<br />Alien</h2>
            <p>{communityStatus === 'ready' ? `${communityResults?.votes.total ?? 0} accepted commands from ${communityResults?.votes.uniqueVoters ?? 0} community voices.` : communityStatus === 'loading' ? 'Counting the latest valid command in each category.' : 'The run remains playable; live community results are unavailable.'}</p>
            <div className="blessing-line">BLESSING <span>WHOLESOME // RARE HALO</span></div>
            <div className="seed-line">DAILY SEED <span>{communityResults?.tomorrow.seed.slice(-8).toUpperCase() ?? 'PENDING'}</span></div>
            <button type="button" className="primary-action" onClick={startRun}>PLAY TODAY</button>
          </aside>
        </section>
      )}

      {appView === 'playing' && (
        <>
      <header className="hud-top">
        <div className="brand-lockup">
          <span className="brand-mark">TR</span>
          <div>
            <div className="eyebrow">DAILY RUN // {formatRunDate(dailyConfig.date)}</div>
            <div className="brand">THREADRUNNER</div>
          </div>
          {showCommunityCallout && (
            <div
              className="run-community-callout"
              data-testid="run-community-callout"
              style={{ opacity: communityCalloutOpacity }}
            >
              <strong>{runCommunityCount.current ? `SHAPED BY ${runCommunityCount.current} REDDITORS` : 'COMMUNITY SHAPED THIS RUN'}</strong>
              <span>YESTERDAY'S COMMENTS ARE LIVE</span>
            </div>
          )}
        </div>
        <div className={`score-lockup ${model.pop > 0 ? 'is-popping' : ''}`} aria-label={`Echo score ${hud.echo}`}>
          <span className="echo-gem" />
          <div>
            <div className="eyebrow">ECHO</div>
            <strong>{String(hud.echo).padStart(3, '0')}</strong>
          </div>
          {hud.echoPulse > 0 && <span key={hud.echoPulse} className="score-plus">+{hud.echoGain}</span>}
        </div>
      </header>

      {hud.comboCount > 1 && (
        <div className={`combo-lockup ${hud.comboPulse > 0 ? 'is-leveling' : ''}`}>
          <strong>×{hud.comboMultiplier}</strong>
          <span>{hud.comboCount} ECHO CHAIN</span>
        </div>
      )}

      {hud.shieldTimer > 0 && (
        <div className="power-lockup"><i /> THREAD SHIELD <span>{Math.ceil(hud.shieldTimer)}s</span></div>
      )}

      {hud.nearMissPulse > 0 && (
        <div className="near-miss-callout" key={hud.nearMisses}>THREAD THE NEEDLE <span>NEAR MISS {String(hud.nearMisses).padStart(2, '0')}</span></div>
      )}

      {hud.milestonePulse > 0 && (
        <div className="milestone-callout" key={hud.milestone}>DEPTH {hud.milestone} <span>THE THREAD TIGHTENS</span></div>
      )}

      <aside className={`modifier-panel ${model.bossStarted ? 'is-boss' : ''}`}>
        <div className="eyebrow">TODAY'S THREAD</div>
        <div className="modifier-title">Cats + Drama + Alien</div>
        <div className="modifier-row">
          <span><i className="modifier-icon cat" /> CATS</span>
          <span><i className="modifier-icon drama" /> DRAMA</span>
          <span><i className="modifier-icon alien" /> ALIEN</span>
        </div>
      </aside>

      <div className="run-status">
        <span>{model.bossStarted ? 'WATCHING THREAD' : phaseSnapshot.label}</span>
        <div className="speed-meter"><i style={{ width: `${Math.min(100, (hud.speed / 18.8) * 100)}%` }} /></div>
      </div>

      {model.bossStarted && !model.dailyComplete && hud.mode === 'running' && bossRailStage >= 0 && (
        <div className={`boss-status is-${bossFrame.stage}`}>
          <div className="boss-progress-rail" data-testid="boss-progress-rail">
            {BOSS_STAGE_PRESENTATION.map((stage, index) => (
              <span
                key={stage.label}
                className={index < bossRailStage ? 'is-complete' : index === bossRailStage ? 'is-current' : ''}
              >
                <i />{stage.label}
              </span>
            ))}
          </div>
          <div className={`boss-instruction ${bossInstruction ? 'is-visible' : ''}`}>
            <small>{bossInstruction?.label ?? 'THE WATCHING THREAD'}</small>
            <strong>{bossInstruction?.instruction ?? `${Math.ceil(bossFrame.secondsRemaining)}s SURVIVE`}</strong>
          </div>
        </div>
      )}

      <div className="controls-hint"><span>← →</span> SWITCH <span>SPACE</span> JUMP <span>F</span> FULLSCREEN</div>

      {hud.mutation > 0 && hud.mode === 'running' && (
        <div className="mutation-tag"><i className="mutation-eye-icon" /> MUTATION {String(hud.mutation).padStart(2, '0')} ACTIVE</div>
      )}

      {hud.mode === 'running' && !model.dailyComplete && (
        <nav className="touch-controls" aria-label="Runner controls" onTouchStart={(event) => event.stopPropagation()} onTouchEnd={(event) => event.stopPropagation()}>
          <button type="button" aria-label="Move left" onPointerDown={() => moveLane(-1)}><span>←</span><small>LEFT</small></button>
          <button type="button" className="jump-control" aria-label="Jump" onPointerDown={jump}><span>↑</span><small>JUMP</small></button>
          <button type="button" aria-label="Move right" onPointerDown={() => moveLane(1)}><span>→</span><small>RIGHT</small></button>
        </nav>
      )}
        </>
      )}

      {appView === 'playing' && hud.mode === 'dying' && hud.deathSequenceMs >= 100 && hud.deathSequenceMs < 680 && (
        <section className="death-overlay death-moment death-cause-stage">
          <div className="death-kicker">{presentedDeathCause.toUpperCase()}</div>
        </section>
      )}

      {appView === 'playing' && hud.mode === 'dying' && hud.deathSequenceMs >= 760 && hud.deathSequenceMs < 1500 && (
        <section className="death-overlay death-moment death-title-stage">
          <h1>THE RUN<br />REMEMBERS.</h1>
        </section>
      )}

      {appView === 'playing' && model.bossStarted && bossFrame.stage === 'intro' && (
        <section className="boss-intro" aria-label="Boss encounter" style={{ opacity: bossIntroOpacity }}>
          <span>DAILY THREAD // FINAL PRESSURE</span>
          <h2>THE WATCHING THREAD</h2>
          <p>FOLLOW THE OPEN LANE</p>
          <div className="boss-intro-controls"><b>MOVE ← →</b><b>JUMP ↑ / SPACE</b></div>
        </section>
      )}

      {appView === 'playing' && model.dailyComplete && (
        <section className="completion-overlay" data-testid="daily-complete">
          <div className="completion-mark" aria-hidden="true"><i /><i /><i /></div>
          <div className="eyebrow">DAILY RUN COMPLETE // {formatRunDate(dailyConfig.date)}</div>
          <h1>THREAD<br />SURVIVED.</h1>
          <p>The collapse could not rewrite you today.</p>
          <div className="completion-stats">
            <span><small>DEPTH</small>{Math.floor(model.distance)}</span>
            <span><small>ECHO</small>{model.echoesCollected}</span>
            <span><small>NEAR MISS</small>{model.nearMisses}</span>
          </div>
          <div className="reveal-actions">
            <button type="button" className="secondary-action" onClick={() => openMemory('today')}>OPEN MEMORY</button>
            <button type="button" className="primary-action" onClick={doRestart}>RUN AGAIN <span>↵</span></button>
          </div>
        </section>
      )}

      {appView === 'reveal' && (
        <section className="mutation-reveal" data-testid="mutation-reveal">
          <div className="reveal-cause">
            <span className="eyebrow">RUN {String(profile.totalRuns).padStart(3, '0')} // CAUSE OF DEATH</span>
            <strong>{presentedDeathCause}</strong>
            <p>Depth {Math.floor(model.distance)} · {model.echoesCollected} Echoes · {model.nearMisses} near misses</p>
          </div>
          <div className="reveal-copy">
            <div className="death-kicker mutation-kicker"><i className="mutation-eye-icon" /> {revealedMutation?.kind === 'unlocked' ? 'NEW MUTATION' : 'SCAR DEEPENED'}</div>
            <h2>{revealedDefinition?.name ?? 'Thread Fracture'}</h2>
            <p>{revealedDefinition?.description ?? 'The failure remains written into the body.'}{revealedMutation?.kind === 'deepened' ? ` Memory reinforced to depth ${revealedMutation.depth}.` : ' The run changed your silhouette.'}</p>
            <div className="reveal-index">DEPTH {String(revealedMutation?.depth ?? 1).padStart(2, '0')} // {String(profile.mutations.length).padStart(2, '0')} / {String(MUTATION_CATALOG.length).padStart(2, '0')} MEMORIES VISIBLE</div>
            <div className="reveal-actions">
              <button type="button" className="secondary-action" onClick={() => openMemory('reveal')}>INSPECT AVATAR</button>
              <button type="button" className="primary-action" onClick={doRestart}>RUN AGAIN <span>↵</span></button>
            </div>
          </div>
        </section>
      )}

      {appView === 'memory' && (
        <section className="memory-screen" data-testid="memory-screen">
          <header className="memory-header">
            <div className="brand-lockup">
              <span className="brand-mark">TR</span>
              <div><div className="eyebrow">AVATAR // PERMANENT RECORD</div><div className="brand">MEMORY</div></div>
            </div>
            <div className="memory-actions">
              <button type="button" className="text-action" onClick={returnFromMemory}>{memoryReturnView.current === 'today' ? 'BACK TO TODAY' : 'BACK TO RESULT'}</button>
              <button type="button" className="primary-action compact" onClick={doRestart}>RUN AGAIN</button>
            </div>
          </header>

          <aside className="memory-stats">
            <div className="eyebrow">THE RUN REMEMBERS YOU</div>
            <h1>Every failure<br />changed the body.</h1>
            <dl>
              <div><dt>BEST</dt><dd>{String(profile.bestScore).padStart(4, '0')}</dd></div>
              <div><dt>RUNS</dt><dd>{String(profile.totalRuns).padStart(3, '0')}</dd></div>
              <div><dt>STREAK</dt><dd>{profile.currentStreak}D</dd></div>
              <div><dt>ECHO</dt><dd>{String(profile.totalEcho).padStart(3, '0')}</dd></div>
            </dl>
          </aside>

          <aside className="mutation-ledger">
            <div className="eyebrow">VISIBLE MUTATIONS</div>
            <div className="mutation-list">
              {MUTATION_CATALOG.map((definition) => {
                const memory = profile.mutations.find((entry) => entry.id === definition.id)
                return (
                  <button
                    key={definition.id}
                    type="button"
                    disabled={!memory}
                    aria-pressed={selectedMutationId === definition.id}
                    className={`mutation-entry ${memory ? 'is-owned' : 'is-locked'} ${selectedMutationId === definition.id ? 'is-selected' : ''}`}
                    onClick={() => memory && setSelectedMutationId(definition.id)}
                  >
                    <i style={{ '--mutation-color': definition.accent } as React.CSSProperties} />
                    <div><strong>{definition.name}</strong><span>{memory ? `DEPTH ${memory.depth} · ${formatRunDate(memory.runDate)} · ${memory.lastDeathCause.replaceAll('-', ' ')}` : definition.rarity}</span></div>
                  </button>
                )
              })}
            </div>
            {selectedMemory && selectedDefinition && (
              <div className="mutation-detail" style={{ '--mutation-color': selectedDefinition.accent } as React.CSSProperties}>
                <span>FOCUS // {selectedDefinition.bodyRegion.toUpperCase()}</span>
                <strong>{selectedDefinition.name} // DEPTH {selectedMemory.depth}</strong>
                <p>{selectedDefinition.description}</p>
                <small>UNLOCKED {formatRunDate(selectedMemory.unlockedAt.slice(0, 10))} BY {selectedMemory.deathCause.replaceAll('-', ' ').toUpperCase()}</small>
                <small>LAST REINFORCED {formatRunDate(selectedMemory.lastChangedAt.slice(0, 10))} BY {selectedMemory.lastDeathCause.replaceAll('-', ' ').toUpperCase()}</small>
              </div>
            )}
          </aside>

          <div className="memory-history">
            <div className="eyebrow">RECENT THREADS</div>
            <div className="history-line">
              {profile.runHistory.slice(0, 5).map((run) => (
                <div key={run.id}>
                  <span>{formatRunDate(run.date)}</span>
                  <strong>{run.outcome === 'survived' ? 'THREAD SURVIVED' : run.deathCause.replaceAll('-', ' ')}</strong>
                  <small>{run.score} SCORE · {run.echo} ECHO{run.mutationAffected ? ` · DEPTH ${run.mutationDepth}` : ''}</small>
                </div>
              ))}
              {profile.runHistory.length === 0 && <p>No runs remembered yet.</p>}
            </div>
            {latestRun && <p className="memory-caption">Today: {latestRun.config.curse} + {latestRun.config.trap} + {latestRun.config.mutation}. {latestRun.config.blessing} blessing active. Shaped by the thread; carried by you.</p>}
          </div>
        </section>
      )}
    </main>
  )
}

type AppBootstrapState =
  | { status: 'loading' }
  | { status: 'unavailable'; message: string }
  | ({ status: 'ready' } & Omit<LoadedThreadRunnerProps, 'platform' | 'platformMode'>)

function App() {
  const runtime = useMemo(() => createRuntimePlatform(), [])
  const [bootstrap, setBootstrap] = useState<AppBootstrapState>({ status: 'loading' })

  useEffect(() => {
    let active = true
    const load = async () => {
      let dailyConfig: DailyRunConfig
      try {
        dailyConfig = await runtime.platform.getTodayRunConfig()
      } catch {
        if (active) setBootstrap({
          status: 'unavailable',
          message: runtime.mode === 'api'
            ? 'TODAY\'S RUN IS TEMPORARILY UNAVAILABLE'
            : 'LOCAL RUN DATA COULD NOT BE LOADED',
        })
        return
      }

      const [communityResult, userResult, profileResult, leaderboardResult] = await Promise.allSettled([
        runtime.platform.getCommunityResults(previousUtcDate(dailyConfig.date)),
        runtime.platform.getCurrentUser(),
        runtime.platform.loadProfile(),
        runtime.platform.getLeaderboard(10),
      ])
      if (!active) return

      const user = userResult.status === 'fulfilled' ? userResult.value : null
      const initialProfile = profileResult.status === 'fulfilled'
        ? profileResult.value
        : createDefaultProfile()
      const profileAuthRejected = profileResult.status === 'rejected' && isUnauthorized(profileResult.reason)
      const initialPersistenceStatus: PersistenceStatus = profileResult.status === 'fulfilled'
        ? 'ready'
        : runtime.mode === 'api' && profileAuthRejected
          ? 'signed-out'
          : 'unavailable'
      const notices = [
        leaderboardResult.status === 'rejected' ? 'LEADERBOARD UNAVAILABLE' : null,
        userResult.status === 'rejected' && !isUnauthorized(userResult.reason) ? 'IDENTITY UNAVAILABLE' : null,
        initialPersistenceStatus === 'signed-out'
          ? 'SIGN IN TO SAVE RUNS'
          : initialPersistenceStatus === 'unavailable'
            ? 'PROFILE SYNC UNAVAILABLE'
            : null,
      ].filter((value): value is string => Boolean(value))

      setBootstrap({
        status: 'ready',
        dailyConfig,
        initialProfile,
        initialUser: user,
        initialCommunityResults: communityResult.status === 'fulfilled' ? communityResult.value : null,
        initialCommunityStatus: communityResult.status === 'fulfilled' ? 'ready' : 'unavailable',
        initialLeaderboard: leaderboardResult.status === 'fulfilled' ? leaderboardResult.value : [],
        initialPersistenceStatus,
        initialPlatformNotice: notices.join(' // ') || null,
      })
    }
    void load()
    return () => { active = false }
  }, [runtime])

  if (bootstrap.status !== 'ready') {
    return (
      <main className="platform-gate" data-testid={`platform-${bootstrap.status}`}>
        <span className="brand-mark">TR</span>
        <div className="eyebrow">THREADRUNNER // DEVVIT WEB</div>
        <strong>{bootstrap.status === 'loading' ? 'LOADING TODAY\'S THREAD' : bootstrap.message}</strong>
        <small>{bootstrap.status === 'loading' ? 'Connecting to the daily run.' : 'Try again when the thread reconnects.'}</small>
      </main>
    )
  }

  return (
    <LoadedThreadRunner
      platform={runtime.platform}
      platformMode={runtime.mode}
      {...bootstrap}
    />
  )
}

export default App
