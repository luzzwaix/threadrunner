import { useFrame } from '@react-three/fiber'
import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { RunPhaseSnapshot } from './runPhases'

/** Fewer ribs = less visual fatigue. Spacing is phase-driven. */
const RIB_COUNT = 8
const RIB_PARTS = 4
const LANDMARK_COUNT = 6
const SIDE_CARD_COUNT = 18
const FLOOR_MARK_COUNT = 16
const LANE_ACCENT_COUNT = 16
const TUNNEL_SPAN = 140

// Structural color language — Calm / Pressure / Collapse must read without color alone.
const CALM_STRUCT = new THREE.Color('#1c2a4a')
const PRESSURE_STRUCT = new THREE.Color('#3a2438')
const COLLAPSE_STRUCT = new THREE.Color('#2a1628')
const CALM_ACCENT = new THREE.Color('#3ec8dc')
const PRESSURE_ACCENT = new THREE.Color('#e86a6a')
const COLLAPSE_ACCENT = new THREE.Color('#d44a6a')
const CALM_LANE = new THREE.Color('#4ad8e8')
const PRESSURE_LANE = new THREE.Color('#e8a070')
const COLLAPSE_LANE = new THREE.Color('#e07080')

export interface PhaseEnvironmentProps {
  readonly snapshot: RunPhaseSnapshot
  readonly distance: number
}

function clamp01(value: number) {
  return THREE.MathUtils.clamp(value, 0, 1)
}

function wrappedZ(index: number, spacing: number, distance: number, start = 6) {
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
 * Three authored places, not one recolored tunnel.
 * Calm = Open Threadway (wide, sparse ribs, long sightlines)
 * Pressure = Comment Canyon (side card walls, tighter corridor)
 * Collapse = Broken Feed (missing structure, floor cracks, void)
 *
 * Landmarks repeat every ~10s of travel for spatial memory.
 * All motion is distance-driven for determinism.
 */
export function PhaseEnvironment({ snapshot, distance }: PhaseEnvironmentProps) {
  const ribs = useRef<THREE.InstancedMesh>(null)
  const sideCards = useRef<THREE.InstancedMesh>(null)
  const landmarks = useRef<THREE.InstancedMesh>(null)
  const floorMarks = useRef<THREE.InstancedMesh>(null)
  const laneAccents = useRef<THREE.InstancedMesh>(null)
  const ribMaterial = useRef<THREE.MeshStandardMaterial>(null)
  const cardMaterial = useRef<THREE.MeshStandardMaterial>(null)
  const landmarkMaterial = useRef<THREE.MeshStandardMaterial>(null)
  const floorMaterial = useRef<THREE.MeshBasicMaterial>(null)
  const laneMaterial = useRef<THREE.MeshBasicMaterial>(null)
  const phaseLight = useRef<THREE.PointLight>(null)
  const horizon = useRef<THREE.Mesh>(null)
  const dummy = useMemo(() => new THREE.Object3D(), [])

  useFrame(() => {
    const ribMesh = ribs.current
    const cardMesh = sideCards.current
    const landmarkMesh = landmarks.current
    const floorMesh = floorMarks.current
    const laneMesh = laneAccents.current
    if (!ribMesh || !cardMesh || !landmarkMesh || !floorMesh || !laneMesh) return

    const visual = snapshot.visual
    const phase = snapshot.phase
    const density = clamp01(visual.environmentDensity)
    const activity = clamp01(visual.threadActivity)
    const pressureMix = phase === 'pressure' ? 1 : phase === 'collapse' ? 0.35 : 0
    const collapseMix = phase === 'collapse' ? 1 : 0
    const calmMix = phase === 'calm' ? 1 : 0

    // ── Ribs: sparse in Calm, medium in Pressure, broken/missing in Collapse ──
    const ribSpacing = phase === 'calm' ? 18 : phase === 'pressure' ? 11 : 14
    const activeRibs = phase === 'calm' ? 5 : phase === 'pressure' ? 8 : 6
    for (let index = 0; index < RIB_COUNT; index += 1) {
      const active = index < activeRibs ? 1 : 0.001
      const z = wrappedZ(index, ribSpacing, distance)
      const alternate = index % 2 === 0 ? -1 : 1
      // Calm: wide open; Pressure: walls close in; Collapse: shear + gaps.
      const wallX = phase === 'calm' ? 5.8 : phase === 'pressure' ? 4.2 : 5.2
      const lean = collapseMix * alternate * (0.22 + (index % 3) * 0.06)
        + pressureMix * alternate * 0.05
      const fall = collapseMix * ((index * 3) % 4) * 0.12
      const gap = collapseMix * (0.15 + (index % 2) * 0.2)
      // Collapse: skip some top beams entirely for "missing structure".
      const topScale = collapseMix > 0.5 && index % 3 === 0 ? 0.001 : active
      const base = index * RIB_PARTS
      const thickness = phase === 'calm' ? 0.08 : 0.12

      setInstance(ribMesh, base, dummy,
        [-wallX + lean * 0.8, 3.2 - fall, z],
        [0, 0, -0.12 + lean],
        [thickness * active, 7.2 * active, 0.22 * active])
      setInstance(ribMesh, base + 1, dummy,
        [wallX + lean * 0.5, 3.2 + fall * 0.4, z],
        [0, 0, 0.12 + lean * 0.7],
        [thickness * active, 7.2 * active, 0.22 * active])
      setInstance(ribMesh, base + 2, dummy,
        [-2.0 - gap, 6.7 - fall, z],
        [0, 0, collapseMix * 0.15],
        [4.2 * topScale, thickness * topScale, 0.22 * topScale])
      setInstance(ribMesh, base + 3, dummy,
        [2.0 + gap, 6.7 + fall * 0.3, z],
        [0, 0, -collapseMix * 0.12],
        [4.2 * topScale, thickness * topScale, 0.22 * topScale])
    }
    ribMesh.instanceMatrix.needsUpdate = true

    // ── Side cards: nearly absent in Calm; canyon walls in Pressure; scraps in Collapse ──
    const activeCards = phase === 'calm' ? 4 : phase === 'pressure' ? SIDE_CARD_COUNT : 10
    for (let index = 0; index < SIDE_CARD_COUNT; index += 1) {
      const active = index < activeCards ? 1 : 0.001
      const side = index % 2 === 0 ? -1 : 1
      const z = wrappedZ(index, phase === 'pressure' ? 5.5 : 9, distance * (1 + activity * 0.05), 4)
      const x = side * (phase === 'calm' ? 5.5 : phase === 'pressure' ? 3.6 + (index % 3) * 0.15 : 4.4 + (index % 2) * 0.3)
      const y = phase === 'pressure'
        ? 1.2 + (index % 5) * 0.95
        : 1.5 + (index % 3) * 1.1
      const cardW = phase === 'pressure' ? 1.4 + (index % 3) * 0.25 : 0.9
      const cardH = phase === 'pressure' ? 0.55 : 0.35
      const tilt = collapseMix * side * 0.25 + pressureMix * side * 0.04
      setInstance(cardMesh, index, dummy,
        [x, y + collapseMix * ((index % 4) - 1.5) * 0.15, z],
        [0, side * -0.15 + tilt, tilt * 0.5],
        [cardW * active, cardH * active, 0.08 * active])
    }
    cardMesh.instanceMatrix.needsUpdate = true

    // ── Landmarks every ~10s of travel (distance ~140–180 units ≈ 10s) ──
    // Landmark types by phase: arch / pillar / gate / tower / bridge / chasm.
    const landmarkSpacing = 48
    for (let index = 0; index < LANDMARK_COUNT; index += 1) {
      const z = wrappedZ(index, landmarkSpacing, distance, 8)
      const kind = index % 3
      if (phase === 'calm') {
        // Open Threadway: large sparse arches and distant voting pillars.
        if (kind === 0) {
          // Thread arch
          setInstance(landmarkMesh, index, dummy, [0, 5.2, z], [0, 0, 0], [0.18, 0.18, 5.5])
        } else if (kind === 1) {
          // Voting pillar left
          setInstance(landmarkMesh, index, dummy, [-4.2, 2.4, z], [0, 0.2, 0], [0.55, 4.2, 0.55])
        } else {
          // Suspended bridge beam
          setInstance(landmarkMesh, index, dummy, [0, 5.8, z], [0, 0, 0], [7.5, 0.14, 0.35])
        }
      } else if (phase === 'pressure') {
        // Comment Canyon: stacked gate / moderation tower / narrowing passage.
        if (kind === 0) {
          setInstance(landmarkMesh, index, dummy, [sideSign(index) * 3.2, 3.5, z], [0, 0, sideSign(index) * 0.08], [1.2, 5.5, 0.8])
        } else if (kind === 1) {
          setInstance(landmarkMesh, index, dummy, [0, 4.8, z], [0, 0, 0], [6.5, 0.5, 0.45])
        } else {
          setInstance(landmarkMesh, index, dummy, [sideSign(index) * 2.8, 2.2, z], [0, 0.3, 0.1], [1.6, 3.2, 1.0])
        }
      } else {
        // Broken Feed: missing monument / floating bridge scrap / split chasm marker.
        if (kind === 0) {
          setInstance(landmarkMesh, index, dummy, [1.8, 2.8 + Math.sin(index) * 0.4, z], [0.2, 0.4, 0.3], [1.4, 2.8, 0.6])
        } else if (kind === 1) {
          setInstance(landmarkMesh, index, dummy, [-2.2, 4.5, z], [0.3, -0.2, 0.15], [3.5, 0.25, 0.4])
        } else {
          setInstance(landmarkMesh, index, dummy, [0, 0.2, z], [0, 0, 0], [5.5, 0.12, 1.2])
        }
      }
    }
    landmarkMesh.instanceMatrix.needsUpdate = true

    // ── Floor marks: Calm quiet; Pressure dashes; Collapse cracks ──
    for (let index = 0; index < FLOOR_MARK_COUNT; index += 1) {
      const z = wrappedZ(index, phase === 'collapse' ? 6 : 9, distance, 5)
      if (phase === 'collapse') {
        const side = index % 2 === 0 ? -1 : 1
        setInstance(floorMesh, index, dummy,
          [side * (1.4 + (index % 3) * 0.5), 0.03, z],
          [0, side * (0.4 + (index % 4) * 0.2), 0],
          [0.9 + (index % 3) * 0.3, 0.02, 0.08])
      } else if (phase === 'pressure') {
        setInstance(floorMesh, index, dummy,
          [(index % 2 === 0 ? -1 : 1) * 1.125, 0.025, z],
          [0, 0, 0],
          [0.04, 0.015, 1.8])
      } else {
        // Calm: rare soft floor accents only
        const active = index % 4 === 0 ? 1 : 0.001
        setInstance(floorMesh, index, dummy,
          [0, 0.02, z],
          [0, 0, 0],
          [1.2 * active, 0.012 * active, 0.06 * active])
      }
    }
    floorMesh.instanceMatrix.needsUpdate = true

    // ── Lane dividers ──
    for (let index = 0; index < LANE_ACCENT_COUNT; index += 1) {
      const divider = index % 2 === 0 ? -1.125 : 1.125
      const segment = Math.floor(index / 2)
      const z = wrappedZ(segment, phase === 'collapse' ? 7 : 6.5, distance, 5.5)
      const breakScale = collapseMix > 0.5 && index % 3 === 0 ? 0.25 : 1
      const len = phase === 'pressure' ? 2.2 : phase === 'calm' ? 1.3 : 1.0
      setInstance(laneMesh, index, dummy,
        [divider + collapseMix * Math.sin(index * 1.4) * 0.1, 0.055, z],
        [0, collapseMix * 0.15 * (index % 2 ? 1 : -1), 0],
        [0.028, 0.014, len * breakScale])
    }
    laneMesh.instanceMatrix.needsUpdate = true

    // ── Materials ──
    if (ribMaterial.current) {
      ribMaterial.current.color.copy(CALM_STRUCT).lerp(PRESSURE_STRUCT, pressureMix).lerp(COLLAPSE_STRUCT, collapseMix)
      ribMaterial.current.emissive.copy(ribMaterial.current.color)
      ribMaterial.current.emissiveIntensity = 0.08 + pressureMix * 0.12 + collapseMix * 0.18
    }
    if (cardMaterial.current) {
      cardMaterial.current.color.copy(CALM_STRUCT).lerp(PRESSURE_STRUCT, Math.max(pressureMix, 0.4)).lerp(COLLAPSE_STRUCT, collapseMix)
      cardMaterial.current.emissive.set(phase === 'pressure' ? '#3a1830' : phase === 'collapse' ? '#2a1020' : '#101828')
      cardMaterial.current.emissiveIntensity = phase === 'pressure' ? 0.35 : phase === 'collapse' ? 0.2 : 0.08
      cardMaterial.current.opacity = phase === 'calm' ? 0.55 : 0.88
    }
    if (landmarkMaterial.current) {
      landmarkMaterial.current.color.copy(CALM_ACCENT).lerp(PRESSURE_ACCENT, pressureMix).lerp(COLLAPSE_ACCENT, collapseMix)
      landmarkMaterial.current.emissive.copy(landmarkMaterial.current.color)
      landmarkMaterial.current.emissiveIntensity = 0.25 + pressureMix * 0.2 + collapseMix * 0.15
    }
    if (floorMaterial.current) {
      floorMaterial.current.color.copy(COLLAPSE_ACCENT).lerp(PRESSURE_ACCENT, pressureMix * 0.5)
      floorMaterial.current.opacity = phase === 'collapse' ? 0.75 : phase === 'pressure' ? 0.35 : 0.12
    }
    if (laneMaterial.current) {
      laneMaterial.current.color.copy(CALM_LANE).lerp(PRESSURE_LANE, pressureMix).lerp(COLLAPSE_LANE, collapseMix)
      laneMaterial.current.opacity = 0.22 + pressureMix * 0.12
    }
    if (phaseLight.current) {
      phaseLight.current.color.copy(CALM_ACCENT).lerp(PRESSURE_ACCENT, pressureMix).lerp(COLLAPSE_ACCENT, collapseMix)
      phaseLight.current.intensity = phase === 'calm' ? 0.55 : phase === 'pressure' ? 1.4 : 1.1
      phaseLight.current.position.set(
        pressureMix * 2.5 - collapseMix * 1.2,
        phase === 'collapse' ? 3.5 : 5.2,
        -18,
      )
    }
    if (horizon.current) {
      // Horizon disc changes scale/position per phase for spatial difference.
      horizon.current.position.z = phase === 'calm' ? -55 : phase === 'pressure' ? -42 : -38
      horizon.current.scale.setScalar(phase === 'calm' ? 1.3 : phase === 'pressure' ? 0.9 : 0.7)
      const mat = horizon.current.material as THREE.MeshBasicMaterial
      mat.color.set(phase === 'calm' ? '#0a1428' : phase === 'pressure' ? '#1a0a18' : '#14080e')
      mat.opacity = phase === 'calm' ? 0.55 : 0.7
    }

    void calmMix
    void density
  })

  return (
    <group name="PhaseEnvironment">
      {/* Horizon mass — different depth per phase */}
      <mesh ref={horizon} position={[0, 3.5, -50]} rotation={[0, 0, 0]}>
        <planeGeometry args={[40, 18]} />
        <meshBasicMaterial color="#0a1428" transparent opacity={0.55} depthWrite={false} />
      </mesh>

      <instancedMesh ref={ribs} args={[undefined, undefined, RIB_COUNT * RIB_PARTS]} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial ref={ribMaterial} color={CALM_STRUCT} emissive={CALM_STRUCT} emissiveIntensity={0.1} metalness={0.55} roughness={0.4} />
      </instancedMesh>

      <instancedMesh ref={sideCards} args={[undefined, undefined, SIDE_CARD_COUNT]} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial ref={cardMaterial} color={PRESSURE_STRUCT} emissive="#3a1830" emissiveIntensity={0.2} metalness={0.3} roughness={0.5} transparent opacity={0.85} />
      </instancedMesh>

      <instancedMesh ref={landmarks} args={[undefined, undefined, LANDMARK_COUNT]} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial ref={landmarkMaterial} color={CALM_ACCENT} emissive={CALM_ACCENT} emissiveIntensity={0.3} metalness={0.4} roughness={0.35} />
      </instancedMesh>

      <instancedMesh ref={floorMarks} args={[undefined, undefined, FLOOR_MARK_COUNT]} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial ref={floorMaterial} color={COLLAPSE_ACCENT} transparent opacity={0.2} depthWrite={false} toneMapped={false} />
      </instancedMesh>

      <instancedMesh ref={laneAccents} args={[undefined, undefined, LANE_ACCENT_COUNT]} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial ref={laneMaterial} color={CALM_LANE} transparent opacity={0.22} depthWrite={false} toneMapped={false} />
      </instancedMesh>

      <pointLight ref={phaseLight} position={[0, 5, -18]} color={CALM_ACCENT} intensity={0.55} distance={40} decay={2} />
    </group>
  )
}

function sideSign(index: number) {
  return index % 2 === 0 ? -1 : 1
}
