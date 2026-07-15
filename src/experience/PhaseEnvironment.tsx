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
  readonly bossActive?: boolean
}

function clamp01(value: number) {
  return THREE.MathUtils.clamp(value, 0, 1)
}

function smoothstep(value: number) {
  const clamped = clamp01(value)
  return clamped * clamped * (3 - 2 * clamped)
}

function wrappedZ(index: number, spacing: number, distance: number, start = 5) {
  const distanceBehindFront = ((index * spacing - distance) % TUNNEL_SPAN + TUNNEL_SPAN) % TUNNEL_SPAN
  return start - distanceBehindFront
}

function setInstance(
  mesh: THREE.InstancedMesh,
  index: number,
  dummy: THREE.Object3D,
  px: number,
  py: number,
  pz: number,
  rx: number,
  ry: number,
  rz: number,
  sx: number,
  sy: number,
  sz: number,
) {
  dummy.position.set(px, py, pz)
  dummy.rotation.set(rx, ry, rz)
  dummy.scale.set(sx, sy, sz)
  dummy.updateMatrix()
  mesh.setMatrixAt(index, dummy.matrix)
}

function mix(calm: number, pressure: number, collapse: number, calmWeight: number, pressureWeight: number, collapseWeight: number) {
  return calm * calmWeight + pressure * pressureWeight + collapse * collapseWeight
}

function setPhaseColor(
  target: THREE.Color,
  calm: THREE.Color,
  pressure: THREE.Color,
  collapse: THREE.Color,
  calmWeight: number,
  pressureWeight: number,
  collapseWeight: number,
) {
  target.setRGB(
    mix(calm.r, pressure.r, collapse.r, calmWeight, pressureWeight, collapseWeight),
    mix(calm.g, pressure.g, collapse.g, calmWeight, pressureWeight, collapseWeight),
    mix(calm.b, pressure.b, collapse.b, calmWeight, pressureWeight, collapseWeight),
  )
}

/**
 * Lightweight phase dressing for the existing runner tunnel. All motion is
 * driven by run distance so a daily seed remains visually reproducible.
 */
export function PhaseEnvironment({ snapshot, distance, bossActive = false }: PhaseEnvironmentProps) {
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
    const collapseWeight = smoothstep((instability - 0.18) / 0.6)
    const pressureRise = smoothstep((density - 0.24) / 0.34)
    const pressureWeight = pressureRise * (1 - collapseWeight)
    const calmWeight = Math.max(0, 1 - pressureWeight - collapseWeight)

    for (let index = 0; index < RIB_COUNT; index += 1) {
      const z = wrappedZ(index, 9, distance)
      const alternate = index % 2 === 0 ? -1 : 1
      const calmOn = index % 3 === 0 ? 1 : 0.001
      const collapseLeftPresence = index % 3 === 0 ? 1 : 0.001
      const collapseRightPresence = index % 4 === 2 ? 1 : 0.001
      const collapseUpperLeftPresence = index % 4 === 1 ? 1 : 0.001
      const collapseUpperRightPresence = index % 5 === 3 ? 1 : 0.001
      const breakAmount = 0.15 + (index % 4) * 0.085
      const leftFall = (index % 3) * 0.22
      const rightRise = ((index + 1) % 3) * 0.16
      const base = index * RIB_PARTS

      // Calm is a broad, sparsely indexed archive. Pressure pulls the same
      // ribs inward into a low canyon. Collapse drops alternating members and
      // opens an asymmetric central weave toward the distant boss.
      setInstance(
        ribMesh, base, dummy,
        mix(-6.02, -4.02, -5.28 - breakAmount, calmWeight, pressureWeight, collapseWeight),
        mix(3.7, 2.92, 3.12 - leftFall, calmWeight, pressureWeight, collapseWeight), z,
        0, 0,
        mix(-0.12, -0.06, -0.24 - breakAmount * alternate, calmWeight, pressureWeight, collapseWeight),
        mix(0.16 * calmOn, 0.25, 0.18 * collapseLeftPresence, calmWeight, pressureWeight, collapseWeight),
        mix(7.9 * calmOn, 6.15, 5.65 * collapseLeftPresence, calmWeight, pressureWeight, collapseWeight),
        mix(0.34 * calmOn, 0.48, 0.32 * collapseLeftPresence, calmWeight, pressureWeight, collapseWeight),
      )
      setInstance(
        ribMesh, base + 1, dummy,
        mix(6.02, 4.02, 5.12 + breakAmount * 0.82, calmWeight, pressureWeight, collapseWeight),
        mix(3.7, 2.92, 3.08 + rightRise, calmWeight, pressureWeight, collapseWeight), z,
        0, 0,
        mix(0.12, 0.06, 0.2 + breakAmount * 0.72, calmWeight, pressureWeight, collapseWeight),
        mix(0.16 * calmOn, 0.25, 0.18 * collapseRightPresence, calmWeight, pressureWeight, collapseWeight),
        mix(7.9 * calmOn, 6.15, 5.5 * collapseRightPresence, calmWeight, pressureWeight, collapseWeight),
        mix(0.34 * calmOn, 0.48, 0.32 * collapseRightPresence, calmWeight, pressureWeight, collapseWeight),
      )
      setInstance(
        ribMesh, base + 2, dummy,
        mix(-2.92, -1.96, -3.25 - breakAmount, calmWeight, pressureWeight, collapseWeight),
        mix(7.52, 5.18, 6.68 - leftFall, calmWeight, pressureWeight, collapseWeight), z,
        0, 0,
        mix(-0.02, -0.025, -0.18 - breakAmount, calmWeight, pressureWeight, collapseWeight),
        mix(5.85 * calmOn, 3.92, (2.35 + breakAmount) * collapseUpperLeftPresence, calmWeight, pressureWeight, collapseWeight),
        mix(0.15 * calmOn, 0.22, 0.17 * collapseUpperLeftPresence, calmWeight, pressureWeight, collapseWeight),
        mix(0.34 * calmOn, 0.48, 0.32 * collapseUpperLeftPresence, calmWeight, pressureWeight, collapseWeight),
      )
      setInstance(
        ribMesh, base + 3, dummy,
        mix(2.92, 1.96, 3.12 + breakAmount * 0.74, calmWeight, pressureWeight, collapseWeight),
        mix(7.52, 5.18, 6.42 + rightRise, calmWeight, pressureWeight, collapseWeight), z,
        0, 0,
        mix(0.02, 0.025, 0.16 + breakAmount * 0.8, calmWeight, pressureWeight, collapseWeight),
        mix(5.85 * calmOn, 3.92, (2.18 + breakAmount) * collapseUpperRightPresence, calmWeight, pressureWeight, collapseWeight),
        mix(0.15 * calmOn, 0.22, 0.17 * collapseUpperRightPresence, calmWeight, pressureWeight, collapseWeight),
        mix(0.34 * calmOn, 0.48, 0.32 * collapseUpperRightPresence, calmWeight, pressureWeight, collapseWeight),
      )
    }
    ribMesh.instanceMatrix.needsUpdate = true

    for (let index = 0; index < THREAD_COUNT; index += 1) {
      const bossVisibility = !bossActive || index % 4 === 0 ? 1 : 0.001
      const calmActive = index < 12 ? 1 : 0.001
      const calmFrame = Math.floor(index / 4)
      const calmSlot = index % 4
      const calmSide = calmFrame % 2 === 0 ? -1 : 1
      const calmHorizontal = calmSlot < 2
      const calmZ = wrappedZ(calmFrame, 40, distance, 2.5)
      const calmX = calmSide * 5.35 + (calmHorizontal ? 0 : (calmSlot === 2 ? -1.48 : 1.48))
      const calmY = calmHorizontal ? (calmSlot === 0 ? 1.16 : 4.72) : 2.94
      const calmScaleX = calmActive * (calmHorizontal ? 1.56 : 0.09)
      const calmScaleY = calmActive * (calmHorizontal ? 0.09 : 1.78)

      const pressureBridge = index >= 24
      const pressureStack = pressureBridge ? index - 24 : Math.floor(index / 6)
      const pressureSlot = index % 6
      const pressureLevel = pressureSlot % 3
      const pressureSide = pressureSlot < 3 ? -1 : 1
      const pressureZ = wrappedZ(pressureStack, 29.5, distance, 3) - pressureLevel * 0.62
      const pressureX = pressureBridge ? 0 : pressureSide * (3.7 + pressureLevel * 0.06)
      const pressureY = pressureBridge ? 5.02 : 1.06 + pressureLevel * 1.16

      const collapseBridge = index >= 24
      const collapseActive = index < 10 || index === 26 ? 1 : 0.001
      const collapseSide = index % 2 === 0 ? -1 : 1
      const collapseBand = collapseBridge ? index - 24 : Math.floor(index / 2)
      const collapseZ = wrappedZ(collapseBand, 18, distance, 3.5) - (index % 3) * 0.42
      const collapseX = collapseBridge
        ? collapseSide * (2.75 + (index % 2) * 0.35)
        : collapseSide * (4.78 + (index % 4) * 0.22)
      const collapseY = collapseBridge ? 6.18 + (index % 2) * 0.26 : 1.22 + (index % 4) * 1.18
      const motion = Math.sin(distance * 0.02 + index * 1.73) * activity

      setInstance(
        threadMesh, index, dummy,
        mix(calmX, pressureX, collapseX, calmWeight, pressureWeight, collapseWeight),
        mix(calmY, pressureY, collapseY + motion * 0.06, calmWeight, pressureWeight, collapseWeight),
        mix(calmZ, pressureZ, collapseZ, calmWeight, pressureWeight, collapseWeight),
        0,
        mix(0, pressureBridge ? 0 : pressureSide * -0.22, collapseSide * -0.18, calmWeight, pressureWeight, collapseWeight),
        mix(0, pressureBridge ? (index % 2 ? 0.035 : -0.035) : pressureSide * 0.025, collapseSide * (0.22 + (index % 3) * 0.08), calmWeight, pressureWeight, collapseWeight),
        bossVisibility * mix(calmScaleX, pressureBridge ? 7.25 : 1.92 + pressureLevel * 0.13, collapseActive * (collapseBridge ? 2.12 : 1.02 + (index % 3) * 0.28), calmWeight, pressureWeight, collapseWeight),
        bossVisibility * mix(calmScaleY, pressureBridge ? 0.16 : 0.39, collapseActive * 0.075, calmWeight, pressureWeight, collapseWeight),
        bossVisibility * mix(calmActive * 0.13, pressureBridge ? 0.22 : 0.18, collapseActive * 0.15, calmWeight, pressureWeight, collapseWeight),
      )
    }
    threadMesh.instanceMatrix.needsUpdate = true

    for (let index = 0; index < FRACTURE_COUNT; index += 1) {
      const bossVisibility = !bossActive || index % 4 === 0 ? 1 : 0.001
      const active = (index % 3 === 0 ? collapseWeight : 0.001) * bossVisibility
      const side = index % 2 === 0 ? -1 : 1
      const cluster = Math.floor(index / 4)
      const slot = index % 4
      const overhead = slot === 3
      const z = wrappedZ(cluster, 21, distance * 1.01, 4) - slot * 0.48
      const x = overhead ? side * 2.86 : side * (4.52 + slot * 0.38)
      const y = overhead ? 6.05 + (cluster % 2) * 0.34 : 0.92 + slot * 1.52
      setInstance(
        fractureMesh, index, dummy,
        x, y, z,
        0, side * (0.16 + slot * 0.08), side * (0.34 + slot * 0.13),
        active * (overhead ? 2.18 : 0.92 + slot * 0.26),
        active * (overhead ? 0.12 : 0.075),
        active * 0.18,
      )
    }
    fractureMesh.instanceMatrix.needsUpdate = true

    for (let index = 0; index < LANE_ACCENT_COUNT; index += 1) {
      const active = index < 12 ? 1 : 0.001
      const divider = index % 2 === 0 ? -1.125 : 1.125
      const segment = Math.floor(index / 2)
      const z = wrappedZ(segment, 15.5, distance, 5.5)
      setInstance(
        laneMesh, index, dummy,
        divider, 0.062, z,
        0, 0, 0,
        active * 0.027, active * 0.014, active * (1.72 + visual.speedFeedback * 0.24),
      )
    }
    laneMesh.instanceMatrix.needsUpdate = true

    if (ribMaterial.current) {
      setPhaseColor(ribMaterial.current.color, CALM_RIB, PRESSURE_RIB, COLLAPSE_RIB, calmWeight, pressureWeight, collapseWeight)
      setPhaseColor(ribMaterial.current.emissive, CALM_RIB, PRESSURE_RIB, COLLAPSE_RIB, calmWeight, pressureWeight, collapseWeight)
      ribMaterial.current.emissiveIntensity = mix(0.1, 0.24, 0.18, calmWeight, pressureWeight, collapseWeight)
    }
    if (threadMaterial.current) {
      setPhaseColor(threadMaterial.current.color, CALM_THREAD, PRESSURE_THREAD, COLLAPSE_THREAD, calmWeight, pressureWeight, collapseWeight)
      threadMaterial.current.opacity = mix(0.24, 0.46, 0.24, calmWeight, pressureWeight, collapseWeight) * (bossActive ? 0.42 : 1)
    }
    if (fractureMaterial.current) {
      fractureMaterial.current.color.copy(COLLAPSE_CRACK).lerp(COLLAPSE_THREAD, collapseWeight * 0.58)
      fractureMaterial.current.opacity = collapseWeight * 0.38 * (bossActive ? 0.35 : 1)
    }
    if (laneMaterial.current) laneMaterial.current.opacity = bossActive ? 0.025 : mix(0.08, 0.1, 0.16, calmWeight, pressureWeight, collapseWeight)
    if (phaseLight.current) {
      setPhaseColor(phaseLight.current.color, CALM_THREAD, PRESSURE_THREAD, COLLAPSE_THREAD, calmWeight, pressureWeight, collapseWeight)
      phaseLight.current.intensity = mix(0.28, 1.25, 0.88, calmWeight, pressureWeight, collapseWeight) * (bossActive ? 0.58 : 1)
    }

    const rawBossPresence = clamp01(visual.bossPresence) * collapseWeight * (snapshot.bossReady ? 0 : 1)
    const bossPresence = rawBossPresence > 0.015 ? 0.24 + rawBossPresence * 0.76 : 0
    bossRoot.visible = !bossActive && bossPresence > 0.015
    bossRoot.position.set(0, 4.45 + bossPresence * 0.28, -52 + bossPresence * 8)
    bossRoot.rotation.z = Math.sin(distance * 0.006) * 0.025 * bossPresence
    bossRoot.scale.setScalar(0.72 + bossPresence * 1.1)
    if (bossIris.current) {
      bossIris.current.emissiveIntensity = 0.35 + bossPresence * 1.45
      bossIris.current.opacity = bossPresence * 0.9
    }
    for (const loop of bossLoops.current) loop.opacity = bossPresence * 0.4

    for (let index = 0; index < BOSS_FRAGMENT_COUNT; index += 1) {
      const angle = (index / BOSS_FRAGMENT_COUNT) * Math.PI * 2
      const breathing = Math.sin(distance * 0.006 + index * 1.4) * 0.035
      const radius = 2.82 + (index % 3) * 0.18 + breathing
      setInstance(
        fragmentMesh, index, dummy,
        Math.cos(angle) * radius, Math.sin(angle) * radius * 0.7, (index % 2) * 0.12,
        0, angle * 0.12, angle + Math.PI / 2,
        0.76 + (index % 2) * 0.28, 0.11, 0.16,
      )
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
