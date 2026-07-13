import { useFrame } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import {
  DEATH_ECHO_COLLISION_PARTICIPATION,
  sampleDeathEchoAtDistance,
  type DeathEchoTrace,
} from './deathEcho'

type GhostPart = {
  position: [number, number, number]
  scale: [number, number, number]
  rotation?: [number, number, number]
}

const GHOST_PARTS: readonly GhostPart[] = [
  { position: [0, 1.48, 0], scale: [0.74, 0.56, 0.58] },
  { position: [-0.28, 1.91, 0], scale: [0.24, 0.42, 0.26], rotation: [0, 0, -0.42] },
  { position: [0.28, 1.91, 0], scale: [0.24, 0.42, 0.26], rotation: [0, 0, 0.42] },
  { position: [0, 0.83, 0], scale: [0.65, 0.82, 0.48] },
  { position: [-0.46, 0.88, 0], scale: [0.2, 0.72, 0.2], rotation: [0, 0, -0.18] },
  { position: [0.46, 0.88, 0], scale: [0.2, 0.72, 0.2], rotation: [0, 0, 0.18] },
  { position: [-0.22, 0.18, 0], scale: [0.24, 0.72, 0.28], rotation: [0, 0, 0.08] },
  { position: [0.22, 0.18, 0], scale: [0.24, 0.72, 0.28], rotation: [0, 0, -0.08] },
  { position: [-0.14, 1.07, 0.33], scale: [0.18, 0.12, 0.14] },
  { position: [0.14, 1.07, 0.33], scale: [0.18, 0.12, 0.14] },
  { position: [-0.52, 1.27, 0.05], scale: [0.44, 0.13, 0.1], rotation: [0.08, 0.1, 0.34] },
  { position: [-0.79, 1.06, 0.03], scale: [0.42, 0.11, 0.09], rotation: [0.1, 0.18, 0.58] },
  { position: [0.42, 0.63, -0.08], scale: [0.16, 0.52, 0.16], rotation: [0.2, 0, -0.68] },
  { position: [0.69, 0.83, -0.08], scale: [0.14, 0.46, 0.14], rotation: [0.22, 0, -1.02] },
] as const

export type DeathEchoProps = {
  trace: DeathEchoTrace | null
  currentDistance: number | (() => number)
  playerZ?: number
  playbackLeadDistance?: number
  visualLeadDistance?: number
  baseY?: number
  color?: THREE.ColorRepresentation
  enabled?: boolean
}

/** Restrained two-draw-call memory silhouette with no collision or ray authority. */
export function DeathEcho({
  trace,
  currentDistance,
  playerZ = 2.45,
  playbackLeadDistance = 6,
  visualLeadDistance = 5.4,
  baseY = 0.72,
  color: _color = '#70e9ff',
  enabled = true,
}: DeathEchoProps) {
  void _color
  const group = useRef<THREE.Group>(null)
  const body = useRef<THREE.InstancedMesh>(null)
  const previousX = useRef(0)
  const boxGeometry = useMemo(() => new THREE.BoxGeometry(1, 1, 1), [])
  const coreGeometry = useMemo(() => new THREE.IcosahedronGeometry(0.18, 1), [])
  // Ghost body stays cooler/softer than the live cyan Thread Cat so it never
  // competes as a second player or enemy silhouette.
  const bodyMaterial = useMemo(() => new THREE.MeshBasicMaterial({
    color: '#4a8fa8',
    transparent: true,
    opacity: 0,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.NormalBlending,
  }), [])
  const coreMaterial = useMemo(() => new THREE.MeshBasicMaterial({
    color: '#8fd8e8',
    transparent: true,
    opacity: 0,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.NormalBlending,
  }), [])

  useLayoutEffect(() => {
    if (!body.current) return
    const matrix = new THREE.Matrix4()
    const position = new THREE.Vector3()
    const scale = new THREE.Vector3()
    const quaternion = new THREE.Quaternion()
    const euler = new THREE.Euler()
    GHOST_PARTS.forEach((part, index) => {
      position.set(...part.position)
      scale.set(...part.scale)
      euler.set(...(part.rotation ?? [0, 0, 0]))
      quaternion.setFromEuler(euler)
      matrix.compose(position, quaternion, scale)
      body.current?.setMatrixAt(index, matrix)
    })
    body.current.instanceMatrix.needsUpdate = true
  }, [])

  useEffect(() => () => {
    boxGeometry.dispose()
    coreGeometry.dispose()
    bodyMaterial.dispose()
    coreMaterial.dispose()
  }, [bodyMaterial, boxGeometry, coreGeometry, coreMaterial])

  useFrame(({ clock }, dt) => {
    if (!group.current) return
    const distance = typeof currentDistance === 'function' ? currentDistance() : currentDistance
    const playback = trace && enabled
      ? sampleDeathEchoAtDistance(trace, distance, playbackLeadDistance)
      : null

    if (!playback?.active) {
      group.current.visible = false
      bodyMaterial.opacity = 0
      coreMaterial.opacity = 0
      return
    }

    group.current.visible = true
    group.current.position.set(playback.playerX, baseY + playback.jumpY, playerZ - visualLeadDistance)
    const lateralVelocity = (playback.playerX - previousX.current) / Math.max(dt, 1 / 120)
    group.current.rotation.z = THREE.MathUtils.damp(
      group.current.rotation.z,
      THREE.MathUtils.clamp(-lateralVelocity * 0.018, -0.16, 0.16),
      12,
      dt,
    )
    group.current.rotation.y = Math.sin(clock.elapsedTime * 1.7) * 0.025
    previousX.current = playback.playerX

    // Keep ghost quieter than the live runner at all times.
    const restrainedOpacity = playback.opacity * 0.14
    bodyMaterial.opacity = restrainedOpacity
    coreMaterial.opacity = playback.opacity * (0.12 + Math.sin(clock.elapsedTime * 4.2) * 0.02)
  })

  return (
    <group
      ref={group}
      visible={false}
      renderOrder={1}
      userData={{ collisionParticipation: DEATH_ECHO_COLLISION_PARTICIPATION }}
    >
      <instancedMesh
        ref={body}
        args={[boxGeometry, bodyMaterial, GHOST_PARTS.length]}
        count={GHOST_PARTS.length}
        frustumCulled={false}
        raycast={() => null}
      />
      <mesh
        geometry={coreGeometry}
        material={coreMaterial}
        position={[0, 0.92, 0.33]}
        frustumCulled={false}
        raycast={() => null}
      />
    </group>
  )
}
