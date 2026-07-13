import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import {
  DEFAULT_FRACTURE_FRAGMENTS,
  THREAD_CAT_CORE_POSITION,
  ThreadCatFracturePool,
  type FracturePhase,
  type FractureVector,
} from './fracturePool'

const DEFAULT_COLLISION_DIRECTION = [1, 0.12, 0.18] as const
const DEFAULT_POSITION = [0, 0, 0] as const

export type ThreadCatFractureProps = {
  active: boolean
  eventKey: string | number
  seed: string | number
  cause?: string
  collisionDirection?: FractureVector
  sourcePositions?: ArrayLike<number>
  fragmentCount?: number
  playbackRate?: number
  /** Optional model-authoritative clock used by deterministic gameplay and QA. */
  timelineMs?: number
  position?: readonly [number, number, number]
  scale?: number
  onPhaseChange?: (phase: FracturePhase) => void
  onComplete?: () => void
}

/**
 * One-draw-call pooled Thread Cat fracture renderer. The Echo Core intentionally
 * remains a separate mesh so reconstruction can keep a stable visual anchor.
 */
export function ThreadCatFracture({
  active,
  eventKey,
  seed,
  cause = 'unknown',
  collisionDirection = DEFAULT_COLLISION_DIRECTION,
  sourcePositions,
  fragmentCount = DEFAULT_FRACTURE_FRAGMENTS,
  playbackRate = 1,
  timelineMs,
  position = DEFAULT_POSITION,
  scale = 1,
  onPhaseChange,
  onComplete,
}: ThreadCatFractureProps) {
  const directionX = 'x' in collisionDirection ? collisionDirection.x : collisionDirection[0]
  const directionY = 'y' in collisionDirection ? collisionDirection.y : collisionDirection[1]
  const directionZ = 'z' in collisionDirection ? collisionDirection.z : collisionDirection[2]
  const pool = useMemo(() => new ThreadCatFracturePool(fragmentCount, { seed: 0 }), [fragmentCount])
  const fragmentMeshRef = useRef<THREE.InstancedMesh>(null)
  const coreRef = useRef<THREE.Mesh>(null)
  const lastPhaseRef = useRef<FracturePhase>('impact')
  const completedRef = useRef(false)
  const onPhaseChangeRef = useRef(onPhaseChange)
  const onCompleteRef = useRef(onComplete)
  onPhaseChangeRef.current = onPhaseChange
  onCompleteRef.current = onComplete

  useEffect(() => {
    pool.reset({
      seed,
      cause,
      collisionDirection: [directionX, directionY, directionZ],
      sourcePositions,
    })
    lastPhaseRef.current = 'impact'
    completedRef.current = false
    const mesh = fragmentMeshRef.current
    if (mesh) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      pool.applyTo(mesh)
    }
  }, [pool, eventKey, seed, cause, directionX, directionY, directionZ, sourcePositions])

  useEffect(() => {
    const mesh = fragmentMeshRef.current
    if (!mesh) return
    const color = new THREE.Color()
    for (let index = 0; index < pool.count; index += 1) {
      const zone = pool.bodyZones[index]
      color.set(zone === 2 || zone === 3 ? '#52617f' : zone === 7 ? '#c06b55' : '#2c3856')
      mesh.setColorAt(index, color)
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }, [pool])

  useFrame((_, delta) => {
    if (!active) return
    const state = timelineMs === undefined
      ? pool.advance(delta * 1000 * Math.max(0, playbackRate))
      : pool.seek(timelineMs)
    if (fragmentMeshRef.current) pool.applyTo(fragmentMeshRef.current)
    if (coreRef.current) {
      const pulse = 1 + Math.sin(state.elapsedMs * 0.018) * 0.06 + state.mutationPulse * 0.18
      coreRef.current.scale.setScalar(pulse)
    }
    if (state.phase !== lastPhaseRef.current) {
      lastPhaseRef.current = state.phase
      onPhaseChangeRef.current?.(state.phase)
    }
    if (state.complete && !completedRef.current) {
      completedRef.current = true
      onCompleteRef.current?.()
    }
  })

  return (
    <group position={position} scale={scale} visible={active}>
      <instancedMesh ref={fragmentMeshRef} args={[undefined, undefined, pool.count]} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial
          color="#ffffff"
          emissive="#273f5e"
          emissiveIntensity={0.68}
          roughness={0.52}
          metalness={0.08}
          vertexColors
        />
      </instancedMesh>
      <mesh ref={coreRef} position={THREAD_CAT_CORE_POSITION} frustumCulled={false}>
        <icosahedronGeometry args={[0.17, 2]} />
        <meshStandardMaterial
          color="#c6ffff"
          emissive="#55e7f0"
          emissiveIntensity={3.2}
          roughness={0.22}
          toneMapped={false}
        />
      </mesh>
    </group>
  )
}
