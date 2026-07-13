import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { applyThreadCatPose, createAnimationPlaybackState } from './animations'
import { THREAD_CAT_MUTATION_SOCKETS } from './mutations'
import { createThreadCatRig, disposeThreadCatRig } from './rig'
import type { AnimationPlaybackState, ThreadCatProps, ThreadCatRuntime } from './types'

type ThreadCatQaPose = 'run' | 'lane-left' | 'lane-right' | 'jump-anticipation' | 'jump-apex' | 'landing' | 'hit' | 'death'

type ThreadCatQaWindow = Window & {
  __threadCatStats?: Record<string, number>
  __threadCatQaPose?: ThreadCatQaPose | null
}

function qaRuntime(model: ThreadCatRuntime, pose: ThreadCatQaPose | null | undefined, elapsed: number): ThreadCatRuntime {
  if (!pose) return model
  const base = { ...model, mode: 'running' as const, distance: elapsed * 15, speed: 18 }
  switch (pose) {
    case 'lane-left': return { ...base, switchPulse: 1, switchDirection: -1, laneV: -6.2, lean: -0.28 }
    case 'lane-right': return { ...base, switchPulse: 1, switchDirection: 1, laneV: 6.2, lean: 0.28 }
    case 'jump-anticipation': return { ...base, takeoffPulse: 0.16, jumpY: 0, jumpV: 8.45 }
    case 'jump-apex': return { ...base, takeoffPulse: 0, jumpY: 1.48, jumpV: 0 }
    case 'landing': return { ...base, landingPulse: 0.18, jumpY: 0, jumpV: 0 }
    case 'hit': return { ...base, mode: 'dying', deathTimer: 0.68, deathFocusX: model.playerX + 1 }
    case 'death': return { ...base, mode: 'dying', deathTimer: 0.06, deathFocusX: model.playerX + 1 }
    case 'run':
    default: return base
  }
}

export function ThreadCat({ model, presentation = 'run', selectedMutationId, playerZ, awareness }: ThreadCatProps) {
  const root = useRef<THREE.Group>(null)
  const playbackRef = useRef<AnimationPlaybackState>(createAnimationPlaybackState())
  const query = import.meta.env.DEV ? new URLSearchParams(window.location.search) : null
  const noGlow = Boolean(query?.has('threadcatNoGlow'))
  const qaMode = Boolean(query?.has('qa'))
  const qaYawValue = query?.get('threadcatYaw')
  const qaYaw = qaYawValue == null ? Number.NaN : Number(qaYawValue)
  const bodyMaterial = useMemo(() => new THREE.MeshStandardMaterial({
    name: 'ThreadCat_Body_Material',
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.74,
    metalness: 0.025,
    emissive: '#050a16',
    emissiveIntensity: 0.025,
  }), [])
  const accentMaterial = useMemo(() => new THREE.MeshStandardMaterial({
    name: noGlow ? 'ThreadCat_Accent_Material_NoGlow' : 'ThreadCat_Accent_Material',
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.44,
    metalness: 0.035,
    emissive: noGlow ? '#000000' : '#061216',
    emissiveIntensity: noGlow ? 0 : 0.09,
  }), [noGlow])
  const rig = useMemo(() => createThreadCatRig(
    bodyMaterial,
    accentMaterial,
    model.mutationIds,
    model.mutationDepths,
  ), [accentMaterial, bodyMaterial, model.mutationDepths, model.mutationIds])
  const coreLight = useMemo(() => {
    const light = new THREE.PointLight('#67edf6', 0.28, 1.15, 2)
    light.name = 'ThreadCat_Core_Light'
    return light
  }, [])
  const mutationFocusLight = useMemo(() => {
    const light = new THREE.PointLight('#ffffff', 0, 0.92, 2)
    light.name = 'ThreadCat_Mutation_Focus'
    return light
  }, [])

  useEffect(() => {
    const stats = rig.scene.userData.threadCatStats as Record<string, number>
    if (import.meta.env.DEV) (window as ThreadCatQaWindow).__threadCatStats = stats
    return () => disposeThreadCatRig(rig)
  }, [rig])

  useEffect(() => () => {
    bodyMaterial.dispose()
    accentMaterial.dispose()
  }, [accentMaterial, bodyMaterial])

  useEffect(() => {
    const chest = rig.bones.chest
    chest.add(coreLight)
    coreLight.position.set(0, -0.1, 0.405)
    return () => { chest.remove(coreLight) }
  }, [coreLight, rig])

  useEffect(() => {
    if (presentation !== 'memory' || !selectedMutationId || !model.mutationIds.includes(selectedMutationId)) {
      mutationFocusLight.intensity = 0
      return
    }
    const socket = THREAD_CAT_MUTATION_SOCKETS[selectedMutationId]
    const bone = rig.bones[socket.bone]
    bone.add(mutationFocusLight)
    mutationFocusLight.color.set(socket.color)
    mutationFocusLight.position.set(...socket.position)
    return () => { bone.remove(mutationFocusLight) }
  }, [model.mutationIds, mutationFocusLight, presentation, rig, selectedMutationId])

  useFrame((state, dt) => {
    if (!root.current) return
    const runtimeModel = qaRuntime(model, qaMode ? (window as ThreadCatQaWindow).__threadCatQaPose : null, state.clock.elapsedTime)
    const metrics = applyThreadCatPose(
      rig.bones,
      runtimeModel,
      presentation,
      state.clock.elapsedTime,
      dt,
      awareness,
      playbackRef.current,
    )
    const showcase = presentation !== 'run'
    const baseScale = presentation === 'memory' ? 0.82 : presentation === 'reveal' ? 0.77 : 0.62
    const pickup = THREE.MathUtils.clamp(runtimeModel.pop / 0.4, 0, 1)
    const mutationPulse = THREE.MathUtils.clamp(runtimeModel.mutationPulse, 0, 1)
    const restartRecovery = showcase ? 0 : runtimeModel.restartPulse
    const airborneStretch = runtimeModel.jumpY > 0 ? Math.min(0.13, Math.abs(runtimeModel.jumpV) * 0.011) : 0
    const squash = metrics.landing * 0.16 + metrics.anticipation * 0.09
    // Visual root only — never mutates model.playerX / jumpY / lane gameplay authority.
    const rootX = runtimeModel.playerX - metrics.deathProgress * 0.06 * metrics.collisionSide
    root.current.position.set(rootX, 0.72 + runtimeModel.jumpY + metrics.bob - metrics.deathProgress * 0.18, playerZ)
    root.current.rotation.z = showcase
      ? 0
      : runtimeModel.lean * 0.36 + metrics.deathProgress * 0.84 * metrics.collisionSide - runtimeModel.nearMissPulse * 0.08 * (runtimeModel.switchDirection || 1)
    root.current.rotation.x = showcase
      ? 0
      : metrics.deathProgress * 1.02 + (metrics.runWeight ? Math.sin(metrics.phase * 2) * 0.016 : 0) - restartRecovery * 0.1
    if (qaMode && Number.isFinite(qaYaw)) {
      root.current.rotation.y = qaYaw
    }
    else if (presentation === 'memory') {
      const memoryYaw = selectedMutationId ? THREAD_CAT_MUTATION_SOCKETS[selectedMutationId].memoryYaw : 2.48
      root.current.rotation.y = THREE.MathUtils.damp(
        root.current.rotation.y,
        memoryYaw + Math.sin(state.clock.elapsedTime * 0.24) * 0.08,
        4.5,
        dt,
      )
    }
    else if (presentation === 'reveal') root.current.rotation.y = THREE.MathUtils.damp(root.current.rotation.y, 2.34, 5, dt)
    else if (presentation === 'idle') root.current.rotation.y = THREE.MathUtils.damp(root.current.rotation.y, 0.18, 5, dt)
    else root.current.rotation.y = THREE.MathUtils.damp(root.current.rotation.y, metrics.switchIntent * 0.13 + runtimeModel.nearMissPulse * 0.08, 11, dt)
    root.current.scale.set(
      baseScale * (1 + squash + pickup * 0.025 + mutationPulse * 0.025) / Math.sqrt(1 + airborneStretch),
      baseScale * (1 - squash + airborneStretch),
      baseScale / Math.sqrt(1 + airborneStretch),
    )
    bodyMaterial.emissiveIntensity = noGlow ? 0 : 0.025 + mutationPulse * 0.12 + runtimeModel.distortion * 0.025
    coreLight.intensity = noGlow ? 0 : 0.28 + pickup * 0.75 + mutationPulse * 1.1 + runtimeModel.shieldPulse * 0.42
    mutationFocusLight.intensity = noGlow || presentation !== 'memory' || !selectedMutationId
      ? 0
      : 0.58 + Math.sin(state.clock.elapsedTime * 4.1) * 0.1
  })

  return (
    <group ref={root} name="ThreadCat_PlayerRoot">
      <primitive object={rig.scene} />
      {model.shieldTimer > 0 && (
        <group position={[0, 1.02, 0]} scale={[0.96, 1.14, 0.8]}>
          <mesh renderOrder={3}>
            <icosahedronGeometry args={[0.84, 1]} />
            <meshBasicMaterial color="#ffc75d" transparent opacity={0.15} depthWrite={false} side={THREE.DoubleSide} toneMapped={false} />
          </mesh>
          {[[-0.62, 0.38], [0.62, 0.38], [-0.46, -0.56], [0.46, -0.56]].map(([x, y], index) => (
            <mesh key={index} position={[x, y, 0.3]} rotation={[0, 0, Math.PI / 4]}>
              <octahedronGeometry args={[0.06, 0]} />
              <meshBasicMaterial color="#ffe29a" transparent opacity={0.84} toneMapped={false} />
            </mesh>
          ))}
        </group>
      )}
    </group>
  )
}

export type {
  ThreadCatMode,
  ThreadCatAwareness,
  ThreadCatHazardReaction,
  ThreadCatPresentation,
  ThreadCatProps,
  ThreadCatRuntime,
} from './types'
