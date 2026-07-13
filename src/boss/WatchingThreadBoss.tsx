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
    innerLoop: THREE.TorusGeometry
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
    fracture: THREE.MeshStandardMaterial
  }
}

const ALL_LANES: readonly Lane[] = [0, 1, 2]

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
      innerLoop: new THREE.TorusGeometry(2.2, 0.09, 7, 40),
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
        color: '#292653', emissive: '#161f53', emissiveIntensity: 0.54,
        metalness: 0.38, roughness: 0.43,
      }),
      commentLine: new THREE.MeshBasicMaterial({
        color: '#9e9bd7', transparent: true, opacity: 0.7,
      }),
      // Telegraph: soft upcoming color — never solid collider-like.
      warning: new THREE.MeshBasicMaterial({
        color: '#b060ff', transparent: true, opacity: 0.1,
        depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
      }),
      warningEdge: new THREE.MeshBasicMaterial({
        color: '#d9a0ff', transparent: true, opacity: 0.42,
        depthWrite: false, toneMapped: false,
      }),
      // Safe: quiet cyan authority — consistent across all attacks.
      safe: new THREE.MeshBasicMaterial({
        color: '#2ad8ec', transparent: true, opacity: 0.08,
        depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
      }),
      safeEdge: new THREE.MeshBasicMaterial({
        color: '#7cf4ff', transparent: true, opacity: 0.72,
        depthWrite: false, toneMapped: false,
      }),
      fracture: new THREE.MeshStandardMaterial({
        color: '#7d273f', emissive: '#8e1539', emissiveIntensity: 0.82,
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
  if (kind === 'collapse_pattern') return '#ff8358'
  return '#b45cff'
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
  const angle = (index / 10) * Math.PI * 2
  const radiusX = 4.05 + (index % 3) * 0.25
  const radiusY = 2.55 + (index % 2) * 0.18
  const x = Math.cos(angle) * radiusX
  const y = Math.sin(angle) * radiusY
  const width = 0.9 + (index % 3) * 0.26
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
  const loops = useRef<(THREE.Mesh | null)[]>([])
  const fragments = useRef<THREE.Group>(null)
  const ribs = useRef<THREE.Group>(null)

  useFrame((state, dt) => {
    if (!entity.current || !shell.current || !iris.current || !pupil.current || !fragments.current || !ribs.current) return
    const time = state.clock.elapsedTime
    const intro = frame.stage === 'intro' ? smoothstep(frame.attackProgress) : 1
    const finale = frame.stage === 'finale' || frame.stage === 'survived'
      ? smoothstep(frame.attackProgress)
      : 0
    const failed = frame.stage === 'failed' ? 1 : 0
    const targetScale = (0.32 + intro * 0.68) * (1 + finale * 0.09) * (1 - failed * 0.08)
    const dampedScale = THREE.MathUtils.damp(entity.current.scale.x, targetScale, 5.4, dt)
    entity.current.scale.setScalar(dampedScale)
    entity.current.position.y = THREE.MathUtils.damp(
      entity.current.position.y,
      -1.1 + intro * 1.1 + finale * 0.55,
      4.8,
      dt,
    )

    const kind = frame.attack?.kind
    const active = frame.stage === 'attack' ? 1 : 0
    const telegraph = frame.stage === 'telegraph' ? 1 : 0
    const collapse = kind === 'collapse_pattern' ? active + telegraph * 0.35 : 0
    entity.current.rotation.z = THREE.MathUtils.damp(
      entity.current.rotation.z,
      Math.sin(time * 13) * 0.018 * collapse,
      8,
      dt,
    )

    loops.current.forEach((loop, index) => {
      if (!loop) return
      const direction = index % 2 === 0 ? 1 : -1
      loop.rotation.z = time * (0.055 + index * 0.025) * direction
      loop.rotation.y = Math.sin(time * 0.35 + index) * 0.08 + collapse * direction * 0.08
      const loopPulse = 1 + Math.sin(time * (2.1 + index * 0.35)) * 0.014 + telegraph * 0.025
      loop.scale.setScalar(loopPulse)
    })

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
    const eyeOpen = finale ? Math.max(0.12, 1 - finale * 0.88) : 1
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

    fragments.current.rotation.z = time * (0.025 + collapse * 0.06)
    const fragmentScale = 0.82 + intro * 0.18 + collapse * 0.08
    fragments.current.scale.setScalar(fragmentScale)
    ribs.current.rotation.z = Math.sin(time * 0.7) * 0.012 + collapse * Math.sin(time * 11) * 0.012
    resources.material.iris.emissiveIntensity = THREE.MathUtils.damp(
      resources.material.iris.emissiveIntensity,
      1.4 + telegraph * 1.1 + active * (kind === 'gaze_sweep' ? 1.35 : 0.45),
      7,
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
            <mesh
              geometry={resources.geometry.cylinder}
              material={resources.material.threadBright}
              position={[side * 3.6, 2.05, 0.1]}
              rotation={[0, 0, side * 0.84]}
              scale={[0.075, 3.5, 0.075]}
            />
          </group>
        ))}
      </group>

      <mesh
        ref={(node) => { loops.current[0] = node }}
        geometry={resources.geometry.outerLoop}
        material={resources.material.thread}
        position={[0, 4.65, -0.35]}
        scale={[1.18, 0.77, 1]}
        rotation={[0.08, 0, 0.08]}
      />
      <mesh
        ref={(node) => { loops.current[1] = node }}
        geometry={resources.geometry.outerLoop}
        material={resources.material.threadBright}
        position={[0, 4.65, -0.1]}
        scale={[1.04, 0.7, 1]}
        rotation={[-0.06, 0.12, -0.1]}
      />
      <mesh
        ref={(node) => { loops.current[2] = node }}
        geometry={resources.geometry.innerLoop}
        material={resources.material.thread}
        position={[0, 4.65, 0.12]}
        scale={[1.28, 0.72, 1]}
        rotation={[0.02, -0.16, 0.04]}
      />

      <mesh
        ref={shell}
        geometry={resources.geometry.orb}
        material={resources.material.shell}
        position={[0, 4.65, 0.12]}
        scale={[3.05, 1.34, 0.62]}
        castShadow
      />
      <mesh
        ref={iris}
        geometry={resources.geometry.orb}
        material={resources.material.iris}
        position={[0, 4.65, 0.72]}
        scale={[1.08, 1.04, 0.3]}
      />
      <mesh
        ref={pupil}
        geometry={resources.geometry.orb}
        material={resources.material.pupil}
        position={[0, 4.65, 1.01]}
        scale={[0.22, 0.69, 0.12]}
      />

      <group ref={fragments} position={[0, 4.65, 0]}>
        {Array.from({ length: 10 }, (_, index) => (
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
  // Gaze Sweep: thin vertical telegraph → solid column on activation. Never a full wall.
  return (
    <group position={[LANE_CENTERS[lane], 0, playerZ - 5.5]}>
      <mesh
        geometry={resources.geometry.cylinder}
        material={resources.material.warningEdge}
        position={[0, active ? 1.15 : 0.1, 0]}
        scale={[active ? 0.09 : 0.038, active ? 2.2 : 0.1, active ? 0.09 : 0.038]}
      />
      {!active && (
        <mesh
          geometry={resources.geometry.orb}
          material={resources.material.warning}
          position={[0, 0.04, 0]}
          scale={[0.42, 0.02, 2.4]}
        />
      )}
      {active && (
        <mesh
          geometry={resources.geometry.orb}
          material={resources.material.warning}
          position={[0, 0.04, 0]}
          scale={[0.58, 0.028, 3.2]}
        />
      )}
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
  // Thread Grab: low arcs on telegraph; rise on activation. Keep height below cat torso.
  return (
    <group position={[LANE_CENTERS[lane], 0, playerZ - 5.5]}>
      {[-1.8, 0, 1.8].map((z, index) => (
        <mesh
          key={z}
          geometry={resources.geometry.grabArc}
          material={active ? resources.material.threadBright : resources.material.thread}
          position={[0, active ? 0.55 + (index % 2) * 0.1 : 0.14, z]}
          rotation={[Math.PI / 2, index % 2 ? Math.PI : 0, 0]}
          scale={[active ? 0.92 : 0.72, active ? 0.92 : 0.72, 1]}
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
  // Collapse Pattern: low floor fractures — not tall red walls that hide the cat.
  const support = threat.source === 'support_hazard'
  return (
    <group position={[LANE_CENTERS[threat.lane], 0, playerZ - 5.5]}>
      {[-2.1, -0.7, 0.7, 2.1].map((z, index) => (
        <mesh
          key={z}
          geometry={support ? resources.geometry.chevron : resources.geometry.cube}
          material={support ? resources.material.threadBright : resources.material.fracture}
          position={[
            index % 2 ? 0.22 : -0.22,
            active ? 0.1 + (index % 2) * 0.05 : 0.04,
            z,
          ]}
          rotation={support
            ? [-Math.PI / 2, 0, index % 2 ? 0.34 : -0.34]
            : [0.05, index % 2 ? 0.1 : -0.1, index % 2 ? 0.1 : -0.1]}
          scale={support
            ? [0.22, 0.42, 0.22]
            : [0.58, active ? 0.12 : 0.045, 1.15]}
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

  useFrame((state) => {
    // Safe stays calm/cyan; danger pulse is stronger only when active.
    const pulse = 0.84 + Math.sin(state.clock.elapsedTime * (active ? 8 : 4.5)) * (active ? 0.16 : 0.08)
    const color = attackColor(kind)
    resources.material.warning.color.set(color)
    resources.material.warningEdge.color.set(color)
    resources.material.warning.opacity = (active ? 0.2 : 0.08) * pulse
    resources.material.warningEdge.opacity = (active ? 0.64 : 0.34) * pulse
    resources.material.safe.opacity = active ? 0.07 : 0.09
    resources.material.safeEdge.opacity = active ? 0.58 : 0.78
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
              position={[LANE_CENTERS[lane], 0.022, playerZ - 5.2]}
              scale={[safe ? 1.85 : 1.55, 0.016, safe ? 7.4 : 6.6]}
            />
            {[-0.78, 0.78].map((x) => (
              <mesh
                key={x}
                geometry={resources.geometry.cube}
                material={safe ? resources.material.safeEdge : resources.material.warningEdge}
                position={[LANE_CENTERS[lane] + x, 0.04, playerZ - 5.2]}
                scale={[safe ? 0.055 : 0.04, 0.022, safe ? 7.2 : 6.4]}
              />
            ))}
            {safe && [-2.0, 0, 2.0].map((z) => (
              <mesh
                key={z}
                geometry={resources.geometry.chevron}
                material={resources.material.safeEdge}
                position={[LANE_CENTERS[lane], 0.06, playerZ - 5.2 + z]}
                rotation={[-Math.PI / 2, 0, Math.PI]}
                scale={[0.16, 0.34, 0.16]}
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
    </group>
  )
}

export type { BossDangerWindow }
