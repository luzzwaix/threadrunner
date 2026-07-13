import { useFrame } from '@react-three/fiber'
import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { RunPhaseSnapshot } from './runPhases'

const RIB_COUNT = 14
const RIB_PARTS = 4
const THREAD_COUNT = 28
const FRACTURE_COUNT = 24
const LANE_ACCENT_COUNT = 24
const BOSS_FRAGMENT_COUNT = 10
const TUNNEL_SPAN = 126

const CALM_RIB = new THREE.Color('#202950')
const PRESSURE_RIB = new THREE.Color('#422348')
const COLLAPSE_RIB = new THREE.Color('#38235c')
const CALM_THREAD = new THREE.Color('#55dced')
const PRESSURE_THREAD = new THREE.Color('#ff4f82')
const COLLAPSE_THREAD = new THREE.Color('#a86cff')
const COLLAPSE_CRACK = new THREE.Color('#ff516f')

export interface PhaseEnvironmentProps {
  readonly snapshot: RunPhaseSnapshot
  readonly distance: number
}

function clamp01(value: number) {
  return THREE.MathUtils.clamp(value, 0, 1)
}

function wrappedZ(index: number, spacing: number, distance: number, start = 5) {
  const distanceBehindFront = ((index * spacing - distance) % TUNNEL_SPAN + TUNNEL_SPAN) % TUNNEL_SPAN
  return start - distanceBehindFront
}

function setInstance(
  mesh: THREE.InstancedMesh,
  index: number,
  dummy: THREE.Object3D,
  position: readonly [number, number, number],
  rotation: readonly [number, number, number],
  scale: readonly [number, number, number],
) {
  dummy.position.set(...position)
  dummy.rotation.set(...rotation)
  dummy.scale.set(...scale)
  dummy.updateMatrix()
  mesh.setMatrixAt(index, dummy.matrix)
}

/**
 * Lightweight phase dressing for the existing runner tunnel. All motion is
 * driven by run distance so a daily seed remains visually reproducible.
 */
export function PhaseEnvironment({ snapshot, distance }: PhaseEnvironmentProps) {
  const ribs = useRef<THREE.InstancedMesh>(null)
  const threadForms = useRef<THREE.InstancedMesh>(null)
  const fractures = useRef<THREE.InstancedMesh>(null)
  const laneAccents = useRef<THREE.InstancedMesh>(null)
  const bossFragments = useRef<THREE.InstancedMesh>(null)
  const boss = useRef<THREE.Group>(null)
  const bossIris = useRef<THREE.MeshStandardMaterial>(null)
  const bossLoops = useRef<THREE.MeshBasicMaterial[]>([])
  const ribMaterial = useRef<THREE.MeshStandardMaterial>(null)
  const threadMaterial = useRef<THREE.MeshBasicMaterial>(null)
  const fractureMaterial = useRef<THREE.MeshBasicMaterial>(null)
  const laneMaterial = useRef<THREE.MeshBasicMaterial>(null)
  const phaseLight = useRef<THREE.PointLight>(null)
  const dummy = useMemo(() => new THREE.Object3D(), [])

  useFrame(() => {
    const ribMesh = ribs.current
    const threadMesh = threadForms.current
    const fractureMesh = fractures.current
    const laneMesh = laneAccents.current
    const fragmentMesh = bossFragments.current
    const bossRoot = boss.current
    if (!ribMesh || !threadMesh || !fractureMesh || !laneMesh || !fragmentMesh || !bossRoot) return

    const visual = snapshot.visual
    const instability = clamp01(visual.architectureInstability)
    const activity = clamp01(visual.threadActivity)
    const density = clamp01(visual.environmentDensity)
    const pressureMix = clamp01(visual.lightingReactivity * 1.18)
    const collapseMix = clamp01((instability - 0.16) / 0.62)
    const ribThickness = 0.12 + density * 0.095

    for (let index = 0; index < RIB_COUNT; index += 1) {
      const z = wrappedZ(index, 9, distance)
      const alternate = index % 2 === 0 ? -1 : 1
      const seededLean = Math.sin(index * 2.17 + 0.6) * 0.12
      const lean = instability * (alternate * 0.17 + seededLean)
      const fracture = collapseMix * (0.08 + (index % 4) * 0.025)
      const gap = collapseMix * (0.08 + (index % 3) * 0.055)
      const fall = collapseMix * ((index * 5) % 4) * 0.055
      const base = index * RIB_PARTS

      setInstance(ribMesh, base, dummy,
        [-5.05 + lean * 0.8, 3.38 - fall, z],
        [0, 0, -0.2 + lean],
        [ribThickness, 7.55, 0.28])
      setInstance(ribMesh, base + 1, dummy,
        [5.05 + lean * 0.55, 3.38 + fall * 0.45, z],
        [0, 0, 0.2 + lean * 0.72],
        [ribThickness, 7.55, 0.28])
      setInstance(ribMesh, base + 2, dummy,
        [-2.28 - gap, 6.96 - fall, z],
        [0, 0, -fracture + lean * 0.35],
        [4.45, ribThickness, 0.28])
      setInstance(ribMesh, base + 3, dummy,
        [2.28 + gap, 6.96 + fall * 0.55, z],
        [0, 0, fracture + lean * 0.24],
        [4.45, ribThickness, 0.28])
    }
    ribMesh.instanceMatrix.needsUpdate = true

    const activeThreads = Math.round(5 + density * (THREAD_COUNT - 5))
    for (let index = 0; index < THREAD_COUNT; index += 1) {
      const active = index < activeThreads ? 1 : 0.001
      const side = index % 2 === 0 ? -1 : 1
      const block = index % 5 === 0
      const motion = Math.sin(distance * 0.035 * (0.5 + activity) + index * 1.73)
      const z = wrappedZ(index, 4.55, distance * (1 + activity * 0.08), 3)
      const x = side * (4.42 + (index % 4) * 0.25 + motion * activity * 0.16)
      const y = 1.05 + (index % 6) * 0.87 + motion * activity * 0.14
      setInstance(threadMesh, index, dummy,
        [x, y, z],
        [0, side * (-0.2 - activity * 0.08), side * (0.025 + motion * activity * 0.05)],
        [active * (block ? 1.55 : 0.86 + (index % 3) * 0.24), active * (block ? 0.33 : 0.045), active * 0.11])
    }
    threadMesh.instanceMatrix.needsUpdate = true

    const fractureStrength = clamp01((instability - 0.12) / 0.66)
    for (let index = 0; index < FRACTURE_COUNT; index += 1) {
      const active = index < Math.round(FRACTURE_COUNT * fractureStrength) ? fractureStrength : 0.001
      const side = index % 2 === 0 ? -1 : 1
      const z = wrappedZ(index, 5.15, distance * 1.035, 4)
      const x = side * (3.12 + (index % 3) * 0.34)
      const slant = side * (0.48 + (index % 4) * 0.13)
      setInstance(fractureMesh, index, dummy,
        [x, 0.035, z],
        [0, slant, 0],
        [active * (0.62 + (index % 4) * 0.17), active * 0.025, active * 0.08])
    }
    fractureMesh.instanceMatrix.needsUpdate = true

    for (let index = 0; index < LANE_ACCENT_COUNT; index += 1) {
      const divider = index % 2 === 0 ? -1.125 : 1.125
      const segment = Math.floor(index / 2)
      const z = wrappedZ(segment, 5.25, distance, 5.5)
      setInstance(laneMesh, index, dummy,
        [divider, 0.062, z],
        [0, 0, 0],
        [0.032, 0.018, 1.55 + visual.speedFeedback * 0.38])
    }
    laneMesh.instanceMatrix.needsUpdate = true

    if (ribMaterial.current) {
      ribMaterial.current.color.copy(CALM_RIB).lerp(PRESSURE_RIB, pressureMix).lerp(COLLAPSE_RIB, collapseMix)
      ribMaterial.current.emissive.copy(CALM_RIB).lerp(COLLAPSE_RIB, collapseMix)
      ribMaterial.current.emissiveIntensity = 0.14 + visual.lightingReactivity * 0.42
    }
    if (threadMaterial.current) {
      threadMaterial.current.color.copy(CALM_THREAD).lerp(PRESSURE_THREAD, pressureMix).lerp(COLLAPSE_THREAD, collapseMix)
      threadMaterial.current.opacity = 0.38 + activity * 0.34
    }
    if (fractureMaterial.current) {
      fractureMaterial.current.color.copy(COLLAPSE_CRACK).lerp(COLLAPSE_THREAD, collapseMix * 0.55)
      fractureMaterial.current.opacity = fractureStrength * 0.72
    }
    if (laneMaterial.current) laneMaterial.current.opacity = 0.18 + visual.speedFeedback * 0.2
    if (phaseLight.current) {
      phaseLight.current.color.copy(CALM_THREAD).lerp(PRESSURE_THREAD, pressureMix).lerp(COLLAPSE_THREAD, collapseMix)
      phaseLight.current.intensity = 0.35 + visual.lightingReactivity * 2.2
    }

    const bossPresence = clamp01(visual.bossPresence) * (snapshot.bossReady ? 0 : 1)
    bossRoot.visible = bossPresence > 0.015
    bossRoot.position.set(0, 4.25 + bossPresence * 0.35, -84 + bossPresence * 22)
    bossRoot.rotation.z = Math.sin(distance * 0.012) * 0.08 * bossPresence
    bossRoot.scale.setScalar(0.34 + bossPresence * 0.9)
    if (bossIris.current) {
      bossIris.current.emissiveIntensity = 0.35 + bossPresence * 1.45
      bossIris.current.opacity = bossPresence * 0.9
    }
    for (const loop of bossLoops.current) loop.opacity = bossPresence * 0.54

    for (let index = 0; index < BOSS_FRAGMENT_COUNT; index += 1) {
      const angle = (index / BOSS_FRAGMENT_COUNT) * Math.PI * 2 + distance * 0.008
      const radius = 2.75 + (index % 3) * 0.22
      setInstance(fragmentMesh, index, dummy,
        [Math.cos(angle) * radius, Math.sin(angle) * radius * 0.64, (index % 2) * 0.16],
        [0.12 * index, angle, angle * 0.34],
        [0.62 + (index % 2) * 0.28, 0.18, 0.14])
    }
    fragmentMesh.instanceMatrix.needsUpdate = true
  })

  return (
    <group name="PhaseEnvironment">
      <instancedMesh ref={ribs} args={[undefined, undefined, RIB_COUNT * RIB_PARTS]} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial ref={ribMaterial} color={CALM_RIB} emissive={CALM_RIB} emissiveIntensity={0.14} metalness={0.68} roughness={0.34} />
      </instancedMesh>

      <instancedMesh ref={threadForms} args={[undefined, undefined, THREAD_COUNT]} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial ref={threadMaterial} color={CALM_THREAD} transparent opacity={0.38} depthWrite={false} toneMapped={false} />
      </instancedMesh>

      <instancedMesh ref={fractures} args={[undefined, undefined, FRACTURE_COUNT]} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial ref={fractureMaterial} color={COLLAPSE_CRACK} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </instancedMesh>

      <instancedMesh ref={laneAccents} args={[undefined, undefined, LANE_ACCENT_COUNT]} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial ref={laneMaterial} color="#6ceaff" transparent opacity={0.18} depthWrite={false} toneMapped={false} />
      </instancedMesh>

      <pointLight ref={phaseLight} position={[0, 4.8, -22]} color={CALM_THREAD} intensity={0.35} distance={34} decay={2} />

      <group ref={boss} name="WatchingThreadDistantSilhouette" visible={false}>
        {[0, 1, 2].map((index) => (
          <mesh key={index} rotation={[index === 1 ? 0.28 : -0.16, index === 2 ? 0.34 : -0.2, index * 0.52]}>
            <torusGeometry args={[2.12 - index * 0.18, 0.1 - index * 0.012, 5, 32]} />
            <meshBasicMaterial
              ref={(material) => { if (material) bossLoops.current[index] = material }}
              color={index === 1 ? '#ff527f' : '#9d6cff'}
              transparent
              opacity={0}
              depthWrite={false}
              toneMapped={false}
            />
          </mesh>
        ))}
        <mesh scale={[1.18, 0.72, 0.56]}>
          <icosahedronGeometry args={[1, 2]} />
          <meshStandardMaterial
            ref={bossIris}
            color="#160d30"
            emissive="#7c31ce"
            emissiveIntensity={0.35}
            transparent
            opacity={0}
            metalness={0.18}
            roughness={0.38}
          />
        </mesh>
        <mesh position={[0, 0, 0.56]} scale={[0.38, 0.64, 0.22]}>
          <octahedronGeometry args={[1, 1]} />
          <meshBasicMaterial color="#d9faff" toneMapped={false} />
        </mesh>
        <instancedMesh ref={bossFragments} args={[undefined, undefined, BOSS_FRAGMENT_COUNT]} frustumCulled={false}>
          <boxGeometry args={[1, 1, 1]} />
          <meshBasicMaterial color="#713d9b" />
        </instancedMesh>
      </group>
    </group>
  )
}
