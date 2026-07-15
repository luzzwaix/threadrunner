import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { LANE_CENTERS } from '../game/collision'
import type { Lane } from '../game/director'
import type {
  BossAttackKind,
  BossDangerWindow,
  BossFrame,
  BossLaneThreat,
} from './bossDirector'
import { BOSS_WINDOW_PREVIEW_SECONDS } from './bossDirector'

export interface WatchingThreadBossProps {
  frame: BossFrame
  playerZ: number
  visible: boolean
}

interface BossResources {
  geometry: {
    orb: THREE.SphereGeometry
    cube: THREE.BoxGeometry
    cylinder: THREE.CylinderGeometry
    outerLoop: THREE.TorusGeometry
    grabArc: THREE.TorusGeometry
    chevron: THREE.ConeGeometry
  }
  material: {
    shell: THREE.MeshStandardMaterial
    thread: THREE.MeshStandardMaterial
    threadBright: THREE.MeshStandardMaterial
    iris: THREE.MeshStandardMaterial
    pupil: THREE.MeshBasicMaterial
    comment: THREE.MeshStandardMaterial
    commentLine: THREE.MeshBasicMaterial
    warning: THREE.MeshBasicMaterial
    warningEdge: THREE.MeshBasicMaterial
    safe: THREE.MeshBasicMaterial
    safeEdge: THREE.MeshBasicMaterial
    finaleSafe: THREE.MeshBasicMaterial
    finaleSafeEdge: THREE.MeshBasicMaterial
    finaleCore: THREE.MeshBasicMaterial
    fracture: THREE.MeshStandardMaterial
  }
}

const ALL_LANES: readonly Lane[] = [0, 1, 2]
const COMMENT_FRAGMENT_COUNT = 6

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

function smoothstep(value: number): number {
  const clamped = clamp01(value)
  return clamped * clamped * (3 - 2 * clamped)
}

function useBossResources(): BossResources {
  const resources = useMemo<BossResources>(() => ({
    geometry: {
      orb: new THREE.SphereGeometry(1, 20, 12),
      cube: new THREE.BoxGeometry(1, 1, 1),
      cylinder: new THREE.CylinderGeometry(1, 1, 1, 8, 1),
      outerLoop: new THREE.TorusGeometry(3.3, 0.12, 8, 48),
      grabArc: new THREE.TorusGeometry(0.68, 0.105, 7, 22, Math.PI * 1.42),
      chevron: new THREE.ConeGeometry(1, 1, 3),
    },
    material: {
      shell: new THREE.MeshStandardMaterial({
        color: '#17112f', emissive: '#281258', emissiveIntensity: 0.68,
        metalness: 0.32, roughness: 0.42,
      }),
      thread: new THREE.MeshStandardMaterial({
        color: '#51419a', emissive: '#2d1a76', emissiveIntensity: 0.86,
        metalness: 0.48, roughness: 0.32,
      }),
      threadBright: new THREE.MeshStandardMaterial({
        color: '#b271ff', emissive: '#6922ca', emissiveIntensity: 1.55,
        metalness: 0.34, roughness: 0.28, toneMapped: false,
      }),
      iris: new THREE.MeshStandardMaterial({
        color: '#bb6cff', emissive: '#7a2de0', emissiveIntensity: 1.65,
        metalness: 0.24, roughness: 0.25, toneMapped: false,
      }),
      pupil: new THREE.MeshBasicMaterial({ color: '#080516', toneMapped: false }),
      comment: new THREE.MeshStandardMaterial({
        color: '#252346', emissive: '#13193f', emissiveIntensity: 0.34,
        metalness: 0.38, roughness: 0.43,
      }),
      commentLine: new THREE.MeshBasicMaterial({
        color: '#9e9bd7', transparent: true, opacity: 0.44,
      }),
      warning: new THREE.MeshBasicMaterial({
        color: '#ff3f8e', transparent: true, opacity: 0.12,
        depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
      }),
      warningEdge: new THREE.MeshBasicMaterial({
        color: '#ff77aa', transparent: true, opacity: 0.62,
        depthWrite: false, toneMapped: false,
      }),
      safe: new THREE.MeshBasicMaterial({
        color: '#55e8f5', transparent: true, opacity: 0.08,
        depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
      }),
      safeEdge: new THREE.MeshBasicMaterial({
        color: '#d9fbff', transparent: true, opacity: 0.78,
        depthWrite: false, toneMapped: false,
      }),
      finaleSafe: new THREE.MeshBasicMaterial({
        color: '#55e8f5', transparent: true, opacity: 0,
        depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
      }),
      finaleSafeEdge: new THREE.MeshBasicMaterial({
        color: '#e9ffff', transparent: true, opacity: 0,
        depthWrite: false, toneMapped: false,
      }),
      finaleCore: new THREE.MeshBasicMaterial({
        color: '#e9ffff', transparent: true, opacity: 0,
        depthWrite: false, toneMapped: false,
      }),
      fracture: new THREE.MeshStandardMaterial({
        color: '#7d273f', emissive: '#8e1539', emissiveIntensity: 0.94,
        metalness: 0.28, roughness: 0.46,
      }),
    },
  }), [])

  useEffect(() => () => {
    Object.values(resources.geometry).forEach((geometry) => geometry.dispose())
    Object.values(resources.material).forEach((material) => material.dispose())
  }, [resources])

  return resources
}

function attackColor(kind: BossAttackKind | undefined): THREE.ColorRepresentation {
  if (kind === 'thread_grab') return '#ff486f'
  if (kind === 'collapse_pattern') return '#ff6559'
  return '#ff3f8e'
}

function telegraphThreats(frame: BossFrame): readonly BossLaneThreat[] {
  if (frame.stage === 'attack') return frame.dangerWindow?.laneThreats ?? []
  if (frame.stage === 'telegraph') return frame.attack?.windows[0]?.laneThreats ?? []
  return []
}

function telegraphSafeLanes(frame: BossFrame): readonly Lane[] {
  if (frame.stage === 'attack') return frame.safeLanes
  if (frame.stage === 'telegraph') return frame.attack?.windows[0]?.safeLanes ?? frame.safeLanes
  return []
}

function CommentFragment({
  index,
  resources,
}: {
  index: number
  resources: BossResources
}) {
  const angle = (index / COMMENT_FRAGMENT_COUNT) * Math.PI * 2
  const radiusX = 4.2 + (index % 2) * 0.18
  const radiusY = 2.65 + (index % 2) * 0.12
  const x = Math.cos(angle) * radiusX
  const y = Math.sin(angle) * radiusY
  const width = 0.82 + (index % 3) * 0.2
  return (
    <group position={[x, y, index % 2 ? -0.18 : 0.2]} rotation={[0, 0, angle + Math.PI / 2]}>
      <mesh geometry={resources.geometry.cube} material={resources.material.comment} scale={[width, 0.42, 0.15]} />
      <mesh
        geometry={resources.geometry.cube}
        material={resources.material.commentLine}
        position={[-0.08, 0.08, 0.09]}
        scale={[width * 0.62, 0.035, 0.018]}
      />
      <mesh
        geometry={resources.geometry.cube}
        material={resources.material.commentLine}
        position={[0.06, -0.08, 0.09]}
        scale={[width * 0.42, 0.035, 0.018]}
      />
    </group>
  )
}

function WatchingEntity({
  frame,
  playerZ,
  resources,
}: {
  frame: BossFrame
  playerZ: number
  resources: BossResources
}) {
  const entity = useRef<THREE.Group>(null)
  const shell = useRef<THREE.Mesh>(null)
  const iris = useRef<THREE.Mesh>(null)
  const pupil = useRef<THREE.Mesh>(null)
  const loop = useRef<THREE.Mesh>(null)
  const fragments = useRef<THREE.Group>(null)
  const ribs = useRef<THREE.Group>(null)
  const finaleCore = useRef<THREE.Mesh>(null)

  useFrame((state, dt) => {
    if (!entity.current || !shell.current || !iris.current || !pupil.current || !fragments.current || !ribs.current || !finaleCore.current) return
    const time = state.clock.elapsedTime
    const intro = frame.stage === 'intro' ? smoothstep(frame.attackProgress) : 1
    const finale = frame.stage === 'finale' || frame.stage === 'survived'
      ? smoothstep(frame.attackProgress)
      : 0
    const finaleReveal = smoothstep(finale / 0.35)
    const failed = frame.stage === 'failed' ? 1 : 0
    const finaleCollapse = smoothstep((finale - 0.56) / 0.44)
    const targetScale = (0.32 + intro * 0.68) * (1 + finale * 0.12) * (1 - finaleCollapse * 0.56) * (1 - failed * 0.08)
    const dampedScale = THREE.MathUtils.damp(entity.current.scale.x, targetScale, 5.4, dt)
    entity.current.scale.setScalar(dampedScale)
    entity.current.position.y = THREE.MathUtils.damp(
      entity.current.position.y,
      -1.1 + intro * 1.1 + finale * 0.55,
      4.8,
      dt,
    )
    entity.current.position.z = THREE.MathUtils.damp(
      entity.current.position.z,
      playerZ - 34 + finale * 8.5,
      4.8,
      dt,
    )

    const kind = frame.attack?.kind
    const active = frame.stage === 'attack' ? 1 : 0
    const telegraph = frame.stage === 'telegraph' ? 1 : 0
    const collapse = kind === 'collapse_pattern' ? active + telegraph * 0.35 : 0
    entity.current.rotation.z = THREE.MathUtils.damp(
      entity.current.rotation.z,
      Math.sin(time * (finale ? 18 : 13)) * (0.018 * collapse + finale * 0.055) + finaleCollapse * 0.28,
      8,
      dt,
    )

    if (loop.current) {
      const presentationRate = frame.stage === 'intro' ? 0.22 : 1
      loop.current.rotation.z += dt * 0.075 * presentationRate
      loop.current.rotation.y = Math.sin(time * 0.35) * 0.055 + collapse * 0.06
      const loopPulse = 1 + Math.sin(time * 2.1) * 0.012 + telegraph * 0.018
      loop.current.scale.setScalar(loopPulse)
    }

    const firstBlockedLane = (frame.stage === 'telegraph'
      ? frame.attack?.windows[0]?.blockedLanes[0]
      : frame.blockedLanes[0]) ?? 1
    const gazeTarget = LANE_CENTERS[firstBlockedLane] / 2.25
    pupil.current.position.x = THREE.MathUtils.damp(
      pupil.current.position.x,
      kind === 'gaze_sweep' ? gazeTarget * 0.32 : Math.sin(time * 0.55) * 0.11,
      kind === 'gaze_sweep' ? 8 : 2.2,
      dt,
    )
    const eyeOpen = finale ? Math.max(0.08, 1 - finale * 0.92) : 1
    shell.current.scale.y = THREE.MathUtils.damp(shell.current.scale.y, eyeOpen, 7, dt)
    iris.current.scale.y = THREE.MathUtils.damp(iris.current.scale.y, eyeOpen, 7, dt)
    pupil.current.scale.y = THREE.MathUtils.damp(
      pupil.current.scale.y,
      eyeOpen * (1 + (telegraph + active) * (kind === 'gaze_sweep' ? 0.2 : 0.06)),
      8,
      dt,
    )
    const eyePulse = 1 + Math.sin(time * (telegraph ? 9 : active ? 6 : 2.2)) * (telegraph ? 0.07 : 0.025)
    iris.current.scale.x = eyePulse
    iris.current.scale.z = eyePulse

    fragments.current.rotation.z += dt * (frame.stage === 'intro' ? 0.008 : 0.025 + collapse * 0.04 + finale * 0.72)
    const fragmentScale = 0.74 + intro * 0.14 + collapse * 0.05 + finale * 0.48
    fragments.current.scale.setScalar(fragmentScale)
    ribs.current.rotation.z = Math.sin(time * 0.7) * 0.012 + collapse * Math.sin(time * 11) * 0.012 + finale * Math.sin(time * 16) * 0.08
    ribs.current.scale.x = 1 + finale * 0.42
    ribs.current.scale.y = 1 - finaleCollapse * 0.52
    const corePulse = 0.2 + finale * (1.08 + Math.sin(time * 11) * 0.08)
    finaleCore.current.scale.setScalar(corePulse)
    finaleCore.current.position.x = THREE.MathUtils.damp(
      finaleCore.current.position.x,
      (LANE_CENTERS[frame.finaleLane] / Math.max(0.3, dampedScale)) * finaleReveal,
      14,
      dt,
    )
    resources.material.finaleSafe.opacity = finaleReveal * (1 - finaleCollapse * 0.58) * 0.16
    resources.material.finaleSafeEdge.opacity = finaleReveal * (1 - finaleCollapse * 0.35) * 0.92
    resources.material.finaleCore.opacity = finaleReveal * (1 - finaleCollapse * 0.64)
    resources.material.iris.emissiveIntensity = THREE.MathUtils.damp(
      resources.material.iris.emissiveIntensity,
      1.4 + telegraph * 1.1 + active * (kind === 'gaze_sweep' ? 1.35 : 0.45),
      7,
      dt,
    )
    resources.material.shell.emissiveIntensity = THREE.MathUtils.damp(
      resources.material.shell.emissiveIntensity,
      0.68 * (1 - finale * 0.82),
      6,
      dt,
    )
  })

  const bossZ = playerZ - 34
  return (
    <group ref={entity} position={[0, 0, bossZ]}>
      <group ref={ribs}>
        {[-1, 1].map((side) => (
          <group key={side}>
            <mesh
              geometry={resources.geometry.cylinder}
              material={resources.material.thread}
              position={[side * 4.25, 4.15, -0.35]}
              rotation={[0, 0, side * -0.77]}
              scale={[0.13, 4.7, 0.13]}
            />
            <mesh
              geometry={resources.geometry.cylinder}
              material={resources.material.thread}
              position={[side * 5.1, 1.5, -0.55]}
              rotation={[0, 0, side * -0.28]}
              scale={[0.16, 5.2, 0.16]}
            />
          </group>
        ))}
      </group>

      <mesh
        ref={loop}
        geometry={resources.geometry.outerLoop}
        material={resources.material.threadBright}
        position={[0, 4.65, -0.35]}
        scale={[1.2, 0.79, 1]}
        rotation={[0.08, 0, 0.08]}
      />

      <mesh
        ref={shell}
        geometry={resources.geometry.orb}
        material={resources.material.shell}
        position={[0, 4.65, 0.12]}
        scale={[3.18, 1.42, 0.66]}
        castShadow
      />
      <mesh
        ref={iris}
        geometry={resources.geometry.orb}
        material={resources.material.iris}
        position={[0, 4.65, 0.72]}
        scale={[1.16, 1.08, 0.3]}
      />
      <mesh
        ref={pupil}
        geometry={resources.geometry.orb}
        material={resources.material.pupil}
        position={[0, 4.65, 1.01]}
        scale={[0.22, 0.69, 0.12]}
      />
      <mesh
        ref={finaleCore}
        geometry={resources.geometry.orb}
        material={resources.material.finaleCore}
        position={[0, 4.65, 1.22]}
        scale={0.2}
      />

      <group ref={fragments} position={[0, 4.65, 0]}>
        {Array.from({ length: COMMENT_FRAGMENT_COUNT }, (_, index) => (
          <CommentFragment key={index} index={index} resources={resources} />
        ))}
      </group>
    </group>
  )
}

function GazeGeometry({
  lane,
  playerZ,
  active,
  resources,
}: {
  lane: Lane
  playerZ: number
  active: boolean
  resources: BossResources
}) {
  return (
    <group position={[LANE_CENTERS[lane], 0, playerZ - 5]}>
      <mesh
        geometry={resources.geometry.cylinder}
        material={resources.material.warningEdge}
        position={[0, active ? 1.35 : 0.08, 0]}
        scale={[active ? 0.1 : 0.045, active ? 2.7 : 0.08, active ? 0.1 : 0.045]}
      />
    </group>
  )
}

function GrabGeometry({
  lane,
  playerZ,
  active,
  resources,
}: {
  lane: Lane
  playerZ: number
  active: boolean
  resources: BossResources
}) {
  return (
    <group position={[LANE_CENTERS[lane], 0, playerZ - 5]}>
      {[-2.3, 0, 2.3].map((z, index) => (
        <mesh
          key={z}
          geometry={resources.geometry.grabArc}
          material={active ? resources.material.warningEdge : resources.material.thread}
          position={[0, active ? 0.7 + (index % 2) * 0.14 : 0.16, z]}
          rotation={[Math.PI / 2, index % 2 ? Math.PI : 0, 0]}
          scale={[active ? 1 : 0.82, active ? 1 : 0.82, 1]}
        />
      ))}
    </group>
  )
}

function CollapseGeometry({
  threat,
  playerZ,
  active,
  resources,
}: {
  threat: BossLaneThreat
  playerZ: number
  active: boolean
  resources: BossResources
}) {
  const support = threat.source === 'support_hazard'
  return (
    <group position={[LANE_CENTERS[threat.lane], 0, playerZ - 5]}>
      {(support ? [-1.35, 1.35] : [-2.7, -0.9, 0.9, 2.7]).map((z, index) => (
        <mesh
          key={z}
          geometry={support ? resources.geometry.chevron : resources.geometry.cube}
          material={support && active ? resources.material.warningEdge : support ? resources.material.thread : resources.material.fracture}
          position={[
            index % 2 ? 0.3 : -0.3,
            active ? 0.13 + (index % 2) * 0.07 : 0.045,
            z,
          ]}
          rotation={support
            ? [-Math.PI / 2, 0, index % 2 ? 0.34 : -0.34]
            : [0.05, index % 2 ? 0.12 : -0.12, index % 2 ? 0.13 : -0.13]}
          scale={support
            ? [0.2, 0.36, 0.2]
            : [0.7, active ? 0.18 : 0.06, 1.45]}
        />
      ))}
    </group>
  )
}

function FinaleRunway({
  lane,
  progress,
  playerZ,
  resources,
}: {
  lane: Lane
  progress: number
  playerZ: number
  resources: BossResources
}) {
  const reveal = smoothstep(progress / 0.38)
  const collapse = smoothstep((progress - 0.7) / 0.3)
  return (
    <group position={[LANE_CENTERS[lane], 0, playerZ - 8]}>
      <mesh
        geometry={resources.geometry.cube}
        material={resources.material.finaleSafe}
        position={[0, 0.028, -2.7]}
        scale={[1.58 * reveal, 0.02, 10.4 * reveal * (1 - collapse * 0.24)]}
      />
      {[-5.8, -2.4, 1, 4.4].map((z) => (
        <mesh
          key={z}
          geometry={resources.geometry.chevron}
          material={resources.material.finaleSafeEdge}
          position={[0, 0.064, z]}
          rotation={[-Math.PI / 2, 0, Math.PI]}
          scale={[0.24 * reveal * (1 - collapse * 0.35), 0.5, 0.24 * reveal * (1 - collapse * 0.35)]}
        />
      ))}
    </group>
  )
}

function LaneTelegraphs({
  frame,
  playerZ,
  resources,
}: {
  frame: BossFrame
  playerZ: number
  resources: BossResources
}) {
  const threats = telegraphThreats(frame)
  const safeLanes = telegraphSafeLanes(frame)
  const active = frame.stage === 'attack'
  const kind = frame.attack?.kind
  const windowIndex = frame.attack && frame.dangerWindow
    ? frame.attack.windows.findIndex((window) => window.id === frame.dangerWindow?.id)
    : -1
  const nextWindow = windowIndex >= 0 ? frame.attack?.windows[windowIndex + 1] : undefined
  const nextSafeLane = nextWindow?.safeLanes[0]
  const timeUntilNextWindow = nextWindow ? nextWindow.startSeconds - frame.elapsedSeconds : Number.POSITIVE_INFINITY
  const showNextSafeLane = (
    nextSafeLane !== undefined
    && nextSafeLane !== frame.safeLanes[0]
    && timeUntilNextWindow <= BOSS_WINDOW_PREVIEW_SECONDS
    && timeUntilNextWindow > 0
  )

  useFrame((state) => {
    const pulse = 0.78 + Math.sin(state.clock.elapsedTime * (active ? 9 : 6)) * 0.22
    const color = attackColor(kind)
    resources.material.warning.color.set(color)
    resources.material.warningEdge.color.set(color)
    resources.material.warning.opacity = (active ? 0.15 : 0.085) * pulse
    resources.material.warningEdge.opacity = (active ? 0.82 : 0.52) * pulse
    resources.material.safe.opacity = active ? 0.18 : 0.13
    resources.material.safeEdge.opacity = active ? 1 : 0.9
  })

  if (threats.length === 0 && safeLanes.length === 0) return null
  return (
    <group>
      {ALL_LANES.map((lane) => {
        const threat = threats.find((candidate) => candidate.lane === lane)
        const safe = safeLanes.includes(lane)
        if (!threat && !safe) return null
        return (
          <group key={lane}>
            <mesh
              geometry={resources.geometry.cube}
              material={safe ? resources.material.safe : resources.material.warning}
              position={[LANE_CENTERS[lane], 0.024, playerZ - 5]}
              scale={[safe ? 1.64 : 1.42, 0.018, safe ? 7.7 : 7.2]}
            />
            {safe && [-2.45, 0, 2.45].map((z) => (
              <mesh
                key={z}
                geometry={resources.geometry.chevron}
                material={resources.material.safeEdge}
                position={[LANE_CENTERS[lane], 0.055, playerZ - 5 + z]}
                rotation={[-Math.PI / 2, 0, Math.PI]}
                scale={[0.21, 0.44, 0.21]}
              />
            ))}
            {threat && kind === 'gaze_sweep' && (
              <GazeGeometry lane={lane} playerZ={playerZ} active={active} resources={resources} />
            )}
            {threat && kind === 'thread_grab' && (
              <GrabGeometry lane={lane} playerZ={playerZ} active={active} resources={resources} />
            )}
            {threat && kind === 'collapse_pattern' && (
              <CollapseGeometry threat={threat} playerZ={playerZ} active={active} resources={resources} />
            )}
          </group>
        )
      })}
      {showNextSafeLane && nextSafeLane !== undefined && (
        <group position={[0, 0, -3.7]}>
          <mesh
            geometry={resources.geometry.cube}
            material={resources.material.safe}
            position={[LANE_CENTERS[nextSafeLane], 0.03, playerZ - 5]}
            scale={[1.58, 0.02, 2.5]}
          />
          <mesh
            geometry={resources.geometry.chevron}
            material={resources.material.safeEdge}
            position={[LANE_CENTERS[nextSafeLane], 0.065, playerZ - 5]}
            rotation={[-Math.PI / 2, 0, Math.PI]}
            scale={[0.24, 0.5, 0.24]}
          />
        </group>
      )}
    </group>
  )
}

/**
 * Original, geometry-only boss presentation. Collision and encounter authority
 * remain in the caller; this component only renders the supplied BossFrame.
 */
export function WatchingThreadBoss({ frame, playerZ, visible }: WatchingThreadBossProps) {
  const root = useRef<THREE.Group>(null)
  const resources = useBossResources()

  useFrame(() => {
    if (root.current) root.current.visible = visible
  })

  return (
    <group ref={root} visible={visible}>
      <WatchingEntity frame={frame} playerZ={playerZ} resources={resources} />
      <LaneTelegraphs frame={frame} playerZ={playerZ} resources={resources} />
      {(frame.stage === 'finale' || frame.stage === 'survived') && (
        <FinaleRunway lane={frame.finaleLane} progress={frame.attackProgress} playerZ={playerZ} resources={resources} />
      )}
    </group>
  )
}

export type { BossDangerWindow }
