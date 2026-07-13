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

// Phase color language is structural, not "more purple":
// Calm = cool stable blue, Pressure = warm directional magenta motion,
// Collapse = broken crimson/violet structural failure.
const CALM_RIB = new THREE.Color('#1a2748')
const PRESSURE_RIB = new THREE.Color('#3a2240')
const COLLAPSE_RIB = new THREE.Color('#2a1834')
const CALM_THREAD = new THREE.Color('#4ad4e8')
const PRESSURE_THREAD = new THREE.Color('#ff5a78')
const COLLAPSE_THREAD = new THREE.Color('#c46bff')
const COLLAPSE_CRACK = new THREE.Color('#ff3f62')
const CALM_LANE = new THREE.Color('#5fe8f4')
const PRESSURE_LANE = new THREE.Color('#ff9a6a')
const COLLAPSE_LANE = new THREE.Color('#ff6b8a')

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
    // Rib spacing: Calm even rhythm; Pressure tightens; Collapse breaks cadence.
    const ribSpacing = 9.6 - density * 1.4 - collapseMix * 1.1
    for (let index = 0; index < RIB_COUNT; index += 1) {
      const z = wrappedZ(index, ribSpacing, distance)
      const alternate = index % 2 === 0 ? -1 : 1
      const seededLean = Math.sin(index * 2.17 + 0.6) * 0.12
      // Pressure leans forward-directionally; Collapse shears and drops.
      const lean = instability * (alternate * (0.12 + pressureMix * 0.08) + seededLean)
        + pressureMix * alternate * 0.04
      const fracture = collapseMix * (0.12 + (index % 4) * 0.04)
      const gap = collapseMix * (0.12 + (index % 3) * 0.08)
      const fall = collapseMix * ((index * 5) % 4) * 0.09
      const base = index * RIB_PARTS
      const calmThickness = 0.1 + density * 0.06

      setInstance(ribMesh, base, dummy,
        [-5.05 + lean * 0.9, 3.38 - fall, z],
        [0, 0, -0.18 + lean],
        [calmThickness + collapseMix * 0.04, 7.55, 0.24 + collapseMix * 0.08])
      setInstance(ribMesh, base + 1, dummy,
        [5.05 + lean * 0.6, 3.38 + fall * 0.5, z],
        [0, 0, 0.18 + lean * 0.75],
        [calmThickness + collapseMix * 0.04, 7.55, 0.24 + collapseMix * 0.08])
      setInstance(ribMesh, base + 2, dummy,
        [-2.28 - gap, 6.96 - fall, z],
        [0, 0, -fracture + lean * 0.4],
        [4.45 - gap * 0.5, calmThickness + collapseMix * 0.05, 0.24 + collapseMix * 0.08])
      setInstance(ribMesh, base + 3, dummy,
        [2.28 + gap, 6.96 + fall * 0.55, z],
        [0, 0, fracture + lean * 0.28],
        [4.45 - gap * 0.5, calmThickness + collapseMix * 0.05, 0.24 + collapseMix * 0.08])
    }
    ribMesh.instanceMatrix.needsUpdate = true

    // Threads: sparse in Calm, streaming in Pressure, chaotic scraps in Collapse.
    const activeThreads = Math.round(3 + density * (THREAD_COUNT - 3))
    for (let index = 0; index < THREAD_COUNT; index += 1) {
      const active = index < activeThreads ? 1 : 0.001
      const side = index % 2 === 0 ? -1 : 1
      const block = index % 5 === 0
      const motion = Math.sin(distance * (0.028 + activity * 0.04) + index * 1.73)
      const rush = pressureMix * 0.22 + collapseMix * 0.12
      const z = wrappedZ(index, 4.8 - activity * 0.5, distance * (1 + activity * 0.1), 3)
      const x = side * (4.5 + (index % 4) * 0.22 + motion * activity * 0.2 + collapseMix * side * 0.12)
      const y = 1.1 + (index % 6) * 0.85 + motion * activity * 0.18 + collapseMix * ((index % 3) - 1) * 0.2
      setInstance(threadMesh, index, dummy,
        [x, y, z],
        [collapseMix * 0.15, side * (-0.18 - activity * 0.1), side * (0.02 + motion * activity * 0.06)],
        [
          active * (block ? 1.4 + rush * 0.3 : 0.78 + (index % 3) * 0.2 + rush * 0.15),
          active * (block ? 0.28 : 0.038 + collapseMix * 0.02),
          active * (0.1 + rush * 0.04),
        ])
    }
    threadMesh.instanceMatrix.needsUpdate = true

    const fractureStrength = clamp01((instability - 0.1) / 0.7)
    for (let index = 0; index < FRACTURE_COUNT; index += 1) {
      const active = index < Math.round(FRACTURE_COUNT * fractureStrength) ? fractureStrength : 0.001
      const side = index % 2 === 0 ? -1 : 1
      const z = wrappedZ(index, 4.8 - collapseMix * 0.6, distance * 1.04, 4)
      const x = side * (2.9 + (index % 3) * 0.38 + collapseMix * 0.15)
      const slant = side * (0.55 + (index % 4) * 0.16 + collapseMix * 0.2)
      setInstance(fractureMesh, index, dummy,
        [x, 0.035 + collapseMix * 0.02, z],
        [0, slant, collapseMix * side * 0.08],
        [active * (0.72 + (index % 4) * 0.2), active * (0.028 + collapseMix * 0.02), active * (0.09 + collapseMix * 0.04)])
    }
    fractureMesh.instanceMatrix.needsUpdate = true

    for (let index = 0; index < LANE_ACCENT_COUNT; index += 1) {
      const divider = index % 2 === 0 ? -1.125 : 1.125
      const segment = Math.floor(index / 2)
      const z = wrappedZ(segment, 5.4 - visual.speedFeedback * 0.4, distance, 5.5)
      // Collapse breaks lane markers; Pressure elongates them for speed read.
      const breakScale = collapseMix > 0.4 && index % 3 === 0 ? 0.35 : 1
      setInstance(laneMesh, index, dummy,
        [divider + collapseMix * Math.sin(index * 1.7) * 0.08, 0.062, z],
        [0, collapseMix * 0.12 * (index % 2 ? 1 : -1), 0],
        [0.03 + pressureMix * 0.012, 0.016, (1.4 + visual.speedFeedback * 0.5) * breakScale])
    }
    laneMesh.instanceMatrix.needsUpdate = true

    if (ribMaterial.current) {
      ribMaterial.current.color.copy(CALM_RIB).lerp(PRESSURE_RIB, pressureMix).lerp(COLLAPSE_RIB, collapseMix)
      ribMaterial.current.emissive.copy(CALM_RIB).lerp(PRESSURE_RIB, pressureMix * 0.5).lerp(COLLAPSE_RIB, collapseMix)
      ribMaterial.current.emissiveIntensity = 0.1 + visual.lightingReactivity * 0.36
    }
    if (threadMaterial.current) {
      threadMaterial.current.color.copy(CALM_THREAD).lerp(PRESSURE_THREAD, pressureMix).lerp(COLLAPSE_THREAD, collapseMix)
      threadMaterial.current.opacity = 0.28 + activity * 0.32 + collapseMix * 0.12
    }
    if (fractureMaterial.current) {
      fractureMaterial.current.color.copy(COLLAPSE_CRACK)
      fractureMaterial.current.opacity = fractureStrength * 0.82
    }
    if (laneMaterial.current) {
      laneMaterial.current.color.copy(CALM_LANE).lerp(PRESSURE_LANE, pressureMix).lerp(COLLAPSE_LANE, collapseMix)
      laneMaterial.current.opacity = 0.14 + visual.speedFeedback * 0.18 + collapseMix * 0.08
    }
    if (phaseLight.current) {
      // Calm: cool overhead; Pressure: warmer side bias; Collapse: harsh lower contrast.
      phaseLight.current.color.copy(CALM_THREAD).lerp(PRESSURE_THREAD, pressureMix).lerp(COLLAPSE_CRACK, collapseMix)
      phaseLight.current.intensity = 0.28 + visual.lightingReactivity * 1.8
      phaseLight.current.position.set(
        pressureMix * 2.2 - collapseMix * 1.4,
        4.8 - collapseMix * 1.2,
        -22 + pressureMix * 4,
      )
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
