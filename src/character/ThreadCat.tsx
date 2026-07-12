import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { applyThreadCatFoundationPose } from './animations'
import { createThreadCatRig, disposeThreadCatRig } from './rig'
import type { ThreadCatProps } from './types'

type ThreadCatQaWindow = Window & {
  __threadCatStats?: Record<string, number>
}

export function ThreadCat({ model, presentation = 'run', playerZ }: ThreadCatProps) {
  const root = useRef<THREE.Group>(null)
  const noGlow = import.meta.env.DEV && new URLSearchParams(window.location.search).has('threadcatNoGlow')
  const bodyMaterial = useMemo(() => new THREE.MeshStandardMaterial({
    name: 'ThreadCat_Body_Material',
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.66,
    metalness: 0.06,
  }), [])
  const accentMaterial = useMemo(() => noGlow
    ? new THREE.MeshStandardMaterial({
      name: 'ThreadCat_Accent_Material_NoGlow',
      color: '#ffffff',
      vertexColors: true,
      roughness: 0.48,
      metalness: 0.02,
    })
    : new THREE.MeshBasicMaterial({
      name: 'ThreadCat_Accent_Material',
      color: '#ffffff',
      vertexColors: true,
      toneMapped: false,
    }), [noGlow])
  const mutationSignature = model.mutationIds
    .map((id) => `${id}:${model.mutationDepths[id] ?? 1}`)
    .join('|')
  const showAllMutations = presentation !== 'run'
  const rig = useMemo(() => createThreadCatRig(
    bodyMaterial,
    accentMaterial,
    model.mutationIds,
    model.mutationDepths,
    showAllMutations,
  ), [accentMaterial, bodyMaterial, model.mutationDepths, model.mutationIds, mutationSignature, showAllMutations])

  useEffect(() => {
    const stats = rig.scene.userData.threadCatStats as Record<string, number>
    if (import.meta.env.DEV) (window as ThreadCatQaWindow).__threadCatStats = stats
    return () => disposeThreadCatRig(rig)
  }, [rig])

  useEffect(() => () => {
    bodyMaterial.dispose()
    accentMaterial.dispose()
  }, [accentMaterial, bodyMaterial])

  useFrame((state, dt) => {
    if (!root.current) return
    const metrics = applyThreadCatFoundationPose(rig.bones, model, presentation, state.clock.elapsedTime, dt)
    const showcase = presentation !== 'run'
    const baseScale = presentation === 'memory' ? 0.82 : presentation === 'reveal' ? 0.77 : 0.62
    root.current.position.set(model.playerX, 0.72 + model.jumpY + metrics.bob, playerZ)
    root.current.rotation.z = showcase ? 0 : model.lean
    root.current.rotation.x = 0
    if (presentation === 'memory') root.current.rotation.y = 2.48 + Math.sin(state.clock.elapsedTime * 0.24) * 0.18
    else if (presentation === 'reveal') root.current.rotation.y = THREE.MathUtils.damp(root.current.rotation.y, -0.34, 5, dt)
    else if (presentation === 'idle') root.current.rotation.y = THREE.MathUtils.damp(root.current.rotation.y, 0.18, 5, dt)
    else root.current.rotation.y = THREE.MathUtils.damp(root.current.rotation.y, 0, 11, dt)
    root.current.scale.setScalar(baseScale)
  })

  return (
    <group ref={root} name="ThreadCat_PlayerRoot">
      <primitive object={rig.scene} />
    </group>
  )
}

export type {
  ThreadCatMode,
  ThreadCatPresentation,
  ThreadCatProps,
  ThreadCatRuntime,
} from './types'
