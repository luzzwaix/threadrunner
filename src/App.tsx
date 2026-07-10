import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Float, RoundedBox, Sparkles } from '@react-three/drei'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'

const LANES = [-2.25, 0, 2.25]
const PLAYER_Z = 2.45

type Mode = 'running' | 'dying' | 'dead' | 'restarting'
type HazardKind = 'cat' | 'yarn' | 'drama' | 'burst' | 'alien'

type Hazard = {
  id: number
  kind: HazardKind
  lane: number
  z: number
  seed: number
}

type Pickup = {
  id: number
  lane: number
  z: number
  active: boolean
  collectTimer: number
}

type GameModel = {
  mode: Mode
  lane: number
  targetX: number
  playerX: number
  laneV: number
  jumpBuffer: number
  jumpY: number
  jumpV: number
  lean: number
  speed: number
  distance: number
  echo: number
  mutation: number
  deathTimer: number
  hitStop: number
  restartTimer: number
  flash: number
  shake: number
  pop: number
  echoPulse: number
  popSide: number
  hazards: Hazard[]
  pickups: Pickup[]
}

function makeHazards(): Hazard[] {
  return [
    { id: 0, kind: 'cat', lane: 0, z: -11, seed: 0.1 },
    { id: 1, kind: 'drama', lane: 2, z: -19, seed: 0.3 },
    { id: 2, kind: 'alien', lane: 1, z: -28, seed: 0.6 },
    { id: 3, kind: 'yarn', lane: 0, z: -37, seed: 0.8 },
    { id: 4, kind: 'burst', lane: 2, z: -47, seed: 0.2 },
    { id: 5, kind: 'cat', lane: 1, z: -58, seed: 0.5 },
    { id: 6, kind: 'drama', lane: 0, z: -70, seed: 0.9 },
  ]
}

function makePickups(): Pickup[] {
  const path = [1, 1, 2, 2, 1, 0, 0, 1, 2, 2, 1, 0, 1, 1, 2]
  return path.map((lane, id) => ({ id, lane, z: -5.5 - id * 4.7, active: true, collectTimer: 0 }))
}

function createModel(): GameModel {
  let mutation = 0
  try {
    mutation = Number(localStorage.getItem('threadrunner_mutation') ?? 0)
  } catch {
    mutation = 0
  }
  return {
    mode: 'running', lane: 1, targetX: 0, playerX: 0, laneV: 0, jumpBuffer: 0, jumpY: 0, jumpV: 0,
    lean: 0, speed: 12.8, distance: 0, echo: 0, mutation, deathTimer: 0,
    hitStop: 0, restartTimer: 0, flash: 0, shake: 0, pop: 0, echoPulse: 0, popSide: 0,
    hazards: makeHazards(), pickups: makePickups(),
  }
}

function restart(model: GameModel) {
  model.mode = 'running'
  model.lane = 1
  model.targetX = 0
  model.playerX = 0
  model.laneV = 0
  model.jumpBuffer = 0
  model.jumpY = 0
  model.jumpV = 0
  model.lean = 0
  model.speed = 12.8
  model.distance = 0
  model.echo = 0
  model.deathTimer = 0
  model.hitStop = 0
  model.restartTimer = 0
  model.flash = 0
  model.shake = 0
  model.pop = 0
  model.echoPulse = 0
  model.hazards = makeHazards()
  model.pickups = makePickups()
}

function kill(model: GameModel) {
  if (model.mode !== 'running') return
  model.mode = 'dying'
  model.deathTimer = 0.82
  model.hitStop = 0.085
  model.flash = 0.34
  model.shake = 0.48
  model.laneV *= 0.25
  model.mutation += 1
  try { localStorage.setItem('threadrunner_mutation', String(model.mutation)) } catch { /* session-only fallback */ }
}

function beginRestart(model: GameModel) {
  if (model.mode !== 'dead') return
  model.mode = 'restarting'
  model.restartTimer = 0.24
}

function updateModel(model: GameModel, rawDt: number) {
  const dt = Math.min(rawDt, 0.05)
  model.flash = Math.max(0, model.flash - dt)
  model.shake = Math.max(0, model.shake - dt)
  model.pop = Math.max(0, model.pop - dt)
  model.jumpBuffer = Math.max(0, model.jumpBuffer - dt)

  if (model.mode === 'restarting') {
    model.restartTimer -= dt
    if (model.restartTimer <= 0) restart(model)
    return
  }
  if (model.mode === 'dead') return
  if (model.hitStop > 0) {
    model.hitStop = Math.max(0, model.hitStop - dt)
    return
  }
  const deathProgress = THREE.MathUtils.clamp(1 - model.deathTimer / 0.82, 0, 1)
  const timeScale = model.mode === 'dying' ? THREE.MathUtils.lerp(0.12, 0.32, deathProgress) : 1
  const step = dt * timeScale

  if (model.mode === 'dying') {
    model.deathTimer -= dt
    model.lean += dt * 3.8
    model.jumpY = Math.max(0, model.jumpY - dt * 2.3)
    if (model.deathTimer <= 0) model.mode = 'dead'
  } else {
    model.speed = Math.min(18, 12.8 + model.distance * 0.006)
    const dx = model.targetX - model.playerX
    const laneAcceleration = dx * 96 - model.laneV * 18
    model.laneV += laneAcceleration * dt
    model.laneV = THREE.MathUtils.clamp(model.laneV, -14, 14)
    model.playerX += model.laneV * dt
    if (Math.abs(dx) < 0.008 && Math.abs(model.laneV) < 0.03) {
      model.playerX = model.targetX
      model.laneV = 0
    }
    model.lean = THREE.MathUtils.lerp(model.lean, -model.laneV * 0.055, Math.min(1, dt * 13))
    if (model.jumpBuffer > 0 && model.jumpY === 0) {
      model.jumpV = 8.45
      model.jumpBuffer = 0
    }
    if (model.jumpY > 0 || model.jumpV > 0) {
      model.jumpV -= 24 * dt
      model.jumpY += model.jumpV * dt
      if (model.jumpY <= 0) {
        model.jumpY = 0
        model.jumpV = 0
      }
    }
  }

  const travel = model.speed * step
  model.distance += travel
  for (const hazard of model.hazards) {
    hazard.z += travel
    if (hazard.z > 8) {
      const minZ = Math.min(...model.hazards.map((item) => item.z))
      hazard.z = minZ - 13 - hazard.seed * 7
      hazard.lane = (hazard.lane + hazard.id + 1) % 3
    }
  }
  for (const pickup of model.pickups) {
    pickup.collectTimer = Math.max(0, pickup.collectTimer - dt)
    pickup.z += travel
    if (pickup.z > 8) {
      const minZ = Math.min(...model.pickups.map((item) => item.z))
      pickup.z = minZ - 4.7
      pickup.lane = (pickup.lane + pickup.id + 1) % 3
      pickup.active = true
      pickup.collectTimer = 0
    }
  }

  if (model.mode !== 'running') return
  for (const pickup of model.pickups) {
    if (!pickup.active) continue
    if (Math.abs(pickup.z - PLAYER_Z) < 0.72 && Math.abs(LANES[pickup.lane] - model.playerX) < 0.82 && model.jumpY < 2.3) {
      pickup.active = false
      pickup.collectTimer = 0.36
      model.echo += 1
      model.pop = 0.4
      model.echoPulse += 1
      model.popSide = model.playerX
    }
  }
  for (const hazard of model.hazards) {
    if (Math.abs(hazard.z - PLAYER_Z) > 0.82 || Math.abs(LANES[hazard.lane] - model.playerX) > 0.86) continue
    const jumpable = hazard.kind === 'cat' || hazard.kind === 'yarn' || hazard.kind === 'burst' || hazard.kind === 'alien'
    if (jumpable && model.jumpY > (hazard.kind === 'alien' ? 1.02 : 0.72)) continue
    kill(model)
    break
  }
}

function CameraRig({ model }: { model: GameModel }) {
  const { camera } = useThree()
  const look = useMemo(() => new THREE.Vector3(), [])
  useFrame((_, dt) => {
    const shake = model.shake > 0 ? model.shake * 0.12 : 0
    const jitterX = Math.sin(model.shake * 181) * shake
    const jitterY = Math.cos(model.shake * 147) * shake
    camera.position.x = THREE.MathUtils.damp(camera.position.x, model.playerX * 0.09 + jitterX, 5, dt)
    camera.position.y = THREE.MathUtils.damp(camera.position.y, 3.72 + model.jumpY * 0.04 + jitterY, 5, dt)
    camera.position.z = THREE.MathUtils.damp(camera.position.z, 9.45, 5, dt)
    look.set(model.playerX * 0.12, 1.15, -2.35)
    camera.lookAt(look)
  })
  return null
}

function Road({ model }: { model: GameModel }) {
  const strips = useRef<THREE.Group>(null)
  const dashes = useRef<THREE.Group>(null)
  useFrame(() => {
    if (!strips.current || !dashes.current) return
    strips.current.children.forEach((child, index) => {
      child.position.z = ((-index * 7 + model.distance + 3 + 126) % 126) - 119
    })
    dashes.current.children.forEach((child, index) => {
      child.position.z = ((-index * 5.2 + model.distance + 5 + 125) % 125) - 118
    })
  })
  return (
    <group>
      <mesh position={[0, -0.11, -55]} receiveShadow>
        <boxGeometry args={[8.15, 0.18, 132]} />
        <meshStandardMaterial color="#0c1027" roughness={0.72} metalness={0.35} />
      </mesh>
      <group ref={strips}>
        {Array.from({ length: 18 }, (_, i) => (
          <group key={i}>
            <mesh position={[0, 0, 0]} receiveShadow>
              <boxGeometry args={[7.8, 0.035, 6.55]} />
              <meshStandardMaterial color={i % 2 ? '#111936' : '#151d3f'} roughness={0.6} metalness={0.35} />
            </mesh>
            <mesh position={[0, 0.025, 2.97]}>
              <boxGeometry args={[7.4, 0.018, 0.045]} />
              <meshBasicMaterial color="#263461" transparent opacity={0.8} />
            </mesh>
          </group>
        ))}
      </group>
      <group ref={dashes}>
        {Array.from({ length: 24 }, (_, i) => (
          <group key={i}>
            {[-1.125, 1.125].map((x) => (
              <mesh key={x} position={[x, 0.055, 0]}>
                <boxGeometry args={[0.045, 0.025, 2.2]} />
                <meshBasicMaterial color="#63e6ff" transparent opacity={0.44} />
              </mesh>
            ))}
          </group>
        ))}
      </group>
      {[-4.32, 4.32].map((x) => (
        <group key={x} position={[x, 0.18, -53]}>
          <mesh receiveShadow>
            <boxGeometry args={[0.38, 0.55, 126]} />
            <meshStandardMaterial color="#232750" metalness={0.7} roughness={0.32} />
          </mesh>
          <mesh position={[x < 0 ? 0.2 : -0.2, 0.33, 0]}>
            <boxGeometry args={[0.045, 0.06, 126]} />
            <meshBasicMaterial color={x < 0 ? '#7657ff' : '#ff4d8d'} toneMapped={false} />
          </mesh>
        </group>
      ))}
    </group>
  )
}

function TunnelArchitecture() {
  return (
    <group>
      {Array.from({ length: 13 }, (_, i) => {
        const z = 5 - i * 10
        return (
          <group key={i} position={[0, 0, z]}>
            <mesh position={[-5.25, 3.5, 0]} rotation={[0, 0, -0.24]}>
              <boxGeometry args={[0.24, 7.8, 0.3]} />
              <meshStandardMaterial color="#24234d" metalness={0.75} roughness={0.3} />
            </mesh>
            <mesh position={[5.25, 3.5, 0]} rotation={[0, 0, 0.24]}>
              <boxGeometry args={[0.24, 7.8, 0.3]} />
              <meshStandardMaterial color="#24234d" metalness={0.75} roughness={0.3} />
            </mesh>
            <mesh position={[0, 7.2, 0]}>
              <boxGeometry args={[9.4, 0.18, 0.3]} />
              <meshBasicMaterial color={i % 3 === 0 ? '#714fff' : '#273062'} />
            </mesh>
          </group>
        )
      })}
      {Array.from({ length: 18 }, (_, i) => {
        const side = i % 2 === 0 ? -1 : 1
        return (
          <Float key={i} speed={0.8 + (i % 3) * 0.2} rotationIntensity={0.15} floatIntensity={0.4}>
            <group position={[side * (5.1 + (i % 3) * 0.4), 1.4 + (i % 5) * 0.95, -4 - i * 6.4]} rotation={[0, side * -0.28, side * 0.05]}>
              <RoundedBox args={[2.1 + (i % 2) * 0.7, 0.78, 0.16]} radius={0.12} smoothness={3}>
                <meshStandardMaterial color={i % 4 === 0 ? '#411d46' : '#1e2449'} emissive={i % 4 === 0 ? '#7a183d' : '#141c52'} emissiveIntensity={0.35} />
              </RoundedBox>
              <mesh position={[-0.55, 0.12, 0.1]}>
                <sphereGeometry args={[0.09, 8, 8]} />
                <meshBasicMaterial color={i % 4 === 0 ? '#ff5b79' : '#6ce6ff'} />
              </mesh>
              {[0, 1, 2].map((line) => (
                <mesh key={line} position={[0.22, 0.18 - line * 0.18, 0.1]}>
                  <boxGeometry args={[1.12 - line * 0.16, 0.045, 0.02]} />
                  <meshBasicMaterial color="#9ba4d4" transparent opacity={0.62} />
                </mesh>
              ))}
            </group>
          </Float>
        )
      })}
    </group>
  )
}

function Runner({ model }: { model: GameModel }) {
  const root = useRef<THREE.Group>(null)
  const scarf = useRef<THREE.Group>(null)
  useFrame((state) => {
    if (!root.current || !scarf.current) return
    const running = model.mode === 'running'
    const bob = running ? Math.sin(model.distance * 1.65) * 0.055 : 0
    const squash = model.jumpY > 0 ? 1 + Math.min(0.14, Math.abs(model.jumpV) * 0.012) : 1
    root.current.position.set(model.playerX, 0.34 + model.jumpY + bob, PLAYER_Z)
    root.current.rotation.z = model.lean
    root.current.rotation.x = model.mode === 'dying' ? Math.min(1.25, (0.86 - model.deathTimer) * 2.1) : Math.sin(model.distance * 1.65) * 0.035
    const baseScale = 0.7
    root.current.scale.set(baseScale / Math.sqrt(squash), baseScale * squash, baseScale / Math.sqrt(squash))
    scarf.current.rotation.x = -0.42 + Math.sin(state.clock.elapsedTime * 7) * 0.08
    scarf.current.rotation.y = -model.lean * 0.6
  })
  const mutated = model.mutation > 0
  return (
    <group ref={root}>
      <group ref={scarf} position={[0, 1.3, 0.38]}>
        <mesh position={[0, 0.04, -0.01]} castShadow>
          <torusGeometry args={[0.47, 0.12, 8, 24]} />
          <meshStandardMaterial color="#ff3e82" emissive="#7b0b37" emissiveIntensity={0.45} roughness={0.5} />
        </mesh>
        <mesh position={[-0.18, -0.03, 0.52]} rotation={[-0.92, -0.08, -0.12]} castShadow>
          <boxGeometry args={[0.25, 0.07, 0.9]} />
          <meshStandardMaterial color="#ff7e49" emissive="#8b1d1d" emissiveIntensity={0.35} />
        </mesh>
        <mesh position={[0.19, -0.08, 0.65]} rotation={[-1.02, 0.1, 0.16]} castShadow>
          <boxGeometry args={[0.2, 0.06, 1.12]} />
          <meshStandardMaterial color="#f12686" emissive="#82114d" emissiveIntensity={0.5} />
        </mesh>
      </group>
      <mesh position={[0, 0.71, 0]} scale={[0.74, 0.86, 0.58]} castShadow>
        <dodecahedronGeometry args={[0.76, 1]} />
        <meshStandardMaterial color={mutated ? '#5740a0' : '#39346e'} emissive={mutated ? '#25126d' : '#171239'} emissiveIntensity={0.55} roughness={0.48} />
      </mesh>
      <mesh position={[0, 1.48, -0.02]} scale={[1.02, 0.88, 0.78]} castShadow>
        <icosahedronGeometry args={[0.72, 2]} />
        <meshStandardMaterial color="#6553b2" emissive={mutated ? '#3a1588' : '#1c1744'} emissiveIntensity={0.6} roughness={0.42} />
      </mesh>
      {[-0.42, 0.42].map((x) => (
        <mesh key={x} position={[x, 1.98, 0.02]} rotation={[0.05, 0, x < 0 ? -0.24 : 0.24]} castShadow>
          <coneGeometry args={[0.19, 0.55, 5]} />
          <meshStandardMaterial color="#7664cf" emissive="#282063" emissiveIntensity={0.6} />
        </mesh>
      ))}
      <mesh position={[0, 1.28, 0.63]} rotation={[0, 0, Math.PI / 4]}>
        <octahedronGeometry args={[0.25, 0]} />
        <meshStandardMaterial color="#8df9ff" emissive="#25d8ff" emissiveIntensity={2.3} toneMapped={false} />
      </mesh>
      <pointLight position={[0, 1.28, 0.8]} color="#43e9ff" intensity={1.5} distance={2.4} />
      <mesh position={[-0.28, 1.54, -0.61]}>
        <sphereGeometry args={[0.11, 16, 16]} />
        <meshBasicMaterial color={mutated ? '#ff6ff2' : '#9bfbff'} toneMapped={false} />
      </mesh>
      <mesh position={[0.28, 1.54, -0.61]}>
        <sphereGeometry args={[0.11, 16, 16]} />
        <meshBasicMaterial color={mutated ? '#ff6ff2' : '#9bfbff'} toneMapped={false} />
      </mesh>
      <pointLight position={[0, 1.5, -0.65]} color={mutated ? '#ff45dc' : '#55eaff'} intensity={1.9} distance={3} />
      <mesh position={[-0.47, 0.18, 0]} rotation={[0, 0, 0.15]} castShadow>
        <capsuleGeometry args={[0.16, 0.58, 6, 10]} />
        <meshStandardMaterial color="#292652" />
      </mesh>
      <mesh position={[0.47, 0.18, 0]} rotation={[0, 0, -0.15]} castShadow>
        <capsuleGeometry args={[0.16, 0.58, 6, 10]} />
        <meshStandardMaterial color="#292652" />
      </mesh>
      {Array.from({ length: Math.min(3, model.mutation) }, (_, i) => (
        <mesh key={i} position={[-0.36 + i * 0.36, 2.08 + (i % 2) * 0.12, 0]} rotation={[0.14, 0, -0.18 + i * 0.18]} castShadow>
          <coneGeometry args={[0.13, 0.65 + i * 0.08, 5]} />
          <meshStandardMaterial color="#bd63ff" emissive="#7a20d4" emissiveIntensity={1.1} />
        </mesh>
      ))}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.27, 0]} receiveShadow>
        <circleGeometry args={[0.72, 28]} />
        <meshBasicMaterial color="#090919" transparent opacity={0.48} />
      </mesh>
    </group>
  )
}

function CatHazard() {
  return (
    <group>
      <mesh position={[0, 0.48, 0]} scale={[0.75, 0.76, 0.9]} castShadow>
        <dodecahedronGeometry args={[0.58, 0]} />
        <meshStandardMaterial color="#f0a34d" roughness={0.7} />
      </mesh>
      <mesh position={[0, 1.05, -0.08]} castShadow>
        <dodecahedronGeometry args={[0.52, 1]} />
        <meshStandardMaterial color="#ffc05a" roughness={0.66} />
      </mesh>
      {[-0.3, 0.3].map((x) => (
        <group key={x}>
          <mesh position={[x, 1.48, -0.03]} rotation={[0, 0, x < 0 ? -0.2 : 0.2]} castShadow>
            <coneGeometry args={[0.22, 0.52, 4]} />
            <meshStandardMaterial color="#f4a847" />
          </mesh>
          <mesh position={[x * 0.58, 1.14, -0.48]}>
            <sphereGeometry args={[0.08, 12, 12]} />
            <meshBasicMaterial color="#baff37" toneMapped={false} />
          </mesh>
        </group>
      ))}
      <mesh position={[0, 0.72, 0.6]} rotation={[0.2, 0, 0]}>
        <torusGeometry args={[0.5, 0.09, 8, 20, Math.PI * 1.4]} />
        <meshStandardMaterial color="#f0a34d" />
      </mesh>
      <mesh position={[0, 1.9, 0]}>
        <boxGeometry args={[0.72, 0.06, 0.08]} />
        <meshBasicMaterial color="#ffe28a" transparent opacity={0.85} />
      </mesh>
    </group>
  )
}

function YarnHazard() {
  return (
    <group>
      <mesh position={[0, 0.52, 0]} castShadow>
        <icosahedronGeometry args={[0.67, 2]} />
        <meshStandardMaterial color="#ff5ca8" emissive="#941247" emissiveIntensity={0.6} roughness={0.78} />
      </mesh>
      {[0, 0.9, 1.8].map((r) => (
        <mesh key={r} position={[0, 0.52, 0]} rotation={[r, r * 0.4, r * 0.7]}>
          <torusGeometry args={[0.56, 0.028, 8, 24]} />
          <meshBasicMaterial color="#ffd0e7" />
        </mesh>
      ))}
      <mesh position={[0.45, 0.12, 0.32]} rotation={[0.2, 0.6, 0]}>
        <torusGeometry args={[0.5, 0.025, 6, 24, Math.PI]} />
        <meshBasicMaterial color="#ff8dc4" />
      </mesh>
    </group>
  )
}

function DramaHazard() {
  return (
    <group>
      <RoundedBox position={[0, 1.25, 0]} args={[1.82, 2.5, 0.42]} radius={0.18} smoothness={4} castShadow>
        <meshStandardMaterial color="#731e3a" emissive="#621127" emissiveIntensity={0.75} metalness={0.25} roughness={0.45} />
      </RoundedBox>
      <RoundedBox position={[0, 1.42, -0.25]} args={[1.5, 0.72, 0.12]} radius={0.12} smoothness={3}>
        <meshBasicMaterial color="#e43e5f" />
      </RoundedBox>
      <group position={[0, 1.44, -0.33]}>
        {[-0.45, -0.15, 0.15, 0.45].map((x, i) => (
          <mesh key={x} position={[x, 0, 0]} rotation={[0, 0, i % 2 ? 0.24 : -0.24]}>
            <boxGeometry args={[0.17, 0.07, 0.025]} />
            <meshBasicMaterial color="#fff1f4" />
          </mesh>
        ))}
      </group>
      {[0.62, 0.25, -0.15].map((y, i) => (
        <mesh key={y} position={[-0.1, y, -0.25]}>
          <boxGeometry args={[1.22 - i * 0.13, 0.06, 0.04]} />
          <meshBasicMaterial color="#ff7b8f" />
        </mesh>
      ))}
      <pointLight position={[0, 1.2, -0.6]} color="#ff244f" intensity={2.2} distance={4} />
    </group>
  )
}

function BurstHazard() {
  return (
    <group position={[0, 0.95, 0]}>
      <mesh rotation={[Math.PI / 2, 0, 0]} castShadow>
        <cylinderGeometry args={[0.85, 0.85, 0.28, 10]} />
        <meshStandardMaterial color="#c42752" emissive="#77112e" emissiveIntensity={0.9} />
      </mesh>
      {Array.from({ length: 8 }, (_, i) => (
        <mesh key={i} rotation={[0, 0, (i / 8) * Math.PI * 2]} position={[Math.cos((i / 8) * Math.PI * 2) * 0.93, Math.sin((i / 8) * Math.PI * 2) * 0.93, 0]}>
          <coneGeometry args={[0.18, 0.6, 4]} />
          <meshBasicMaterial color="#ff5579" />
        </mesh>
      ))}
      <mesh position={[0, 0, -0.2]} rotation={[0, 0, Math.PI / 4]}>
        <boxGeometry args={[0.36, 0.36, 0.05]} />
        <meshBasicMaterial color="#fff2f6" />
      </mesh>
    </group>
  )
}

function AlienHazard() {
  return (
    <group position={[0, 1.15, 0]}>
      <mesh rotation={[Math.PI / 2, 0, 0.25]} castShadow>
        <torusGeometry args={[0.7, 0.18, 10, 28]} />
        <meshStandardMaterial color="#7e44d4" emissive="#5015a8" emissiveIntensity={1.3} metalness={0.4} />
      </mesh>
      <mesh position={[0, 0, -0.08]} scale={[0.72, 0.38, 0.2]}>
        <sphereGeometry args={[0.7, 20, 14]} />
        <meshBasicMaterial color="#b8ff5a" toneMapped={false} />
      </mesh>
      <mesh position={[0, 0, -0.25]}>
        <sphereGeometry args={[0.22, 16, 16]} />
        <meshBasicMaterial color="#241047" />
      </mesh>
      <pointLight color="#9d4dff" intensity={3.2} distance={5} />
      <Sparkles count={18} scale={[2.2, 2.2, 1.4]} size={3} speed={0.7} color="#c876ff" />
    </group>
  )
}

function Hazards({ model }: { model: GameModel }) {
  const refs = useRef<(THREE.Group | null)[]>([])
  useFrame((state) => {
    model.hazards.forEach((hazard, i) => {
      const group = refs.current[i]
      if (!group) return
      group.position.set(LANES[hazard.lane], 0, hazard.z)
      group.rotation.y = Math.sin(state.clock.elapsedTime * 1.5 + hazard.seed * 8) * (hazard.kind === 'alien' ? 0.25 : 0.03)
      const scale = hazard.kind === 'alien' ? 1.28 : hazard.kind === 'drama' ? 1.14 : 1.2
      group.scale.setScalar(scale)
    })
  })
  return (
    <>
      {model.hazards.map((hazard, i) => (
        <group key={hazard.id} ref={(node) => { refs.current[i] = node }}>
          <mesh position={[0, 0.035, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.58, 0.82, 28]} />
            <meshBasicMaterial
              color={hazard.kind === 'cat' || hazard.kind === 'yarn' ? '#ffb04f' : hazard.kind === 'alien' ? '#a950ff' : '#ff315f'}
              transparent
              opacity={0.48}
              side={THREE.DoubleSide}
              toneMapped={false}
            />
          </mesh>
          {hazard.kind === 'cat' && <CatHazard />}
          {hazard.kind === 'yarn' && <YarnHazard />}
          {hazard.kind === 'drama' && <DramaHazard />}
          {hazard.kind === 'burst' && <BurstHazard />}
          {hazard.kind === 'alien' && <AlienHazard />}
        </group>
      ))}
    </>
  )
}

function EchoPickups({ model }: { model: GameModel }) {
  const refs = useRef<(THREE.Group | null)[]>([])
  useFrame((state) => {
    model.pickups.forEach((pickup, i) => {
      const group = refs.current[i]
      if (!group) return
      const collecting = !pickup.active && pickup.collectTimer > 0
      const collectProgress = collecting ? 1 - pickup.collectTimer / 0.36 : 0
      group.visible = pickup.active || collecting
      group.position.set(
        THREE.MathUtils.lerp(LANES[pickup.lane], model.playerX, collectProgress),
        0.98 + Math.sin(state.clock.elapsedTime * 4 + i) * 0.12 + collectProgress * 1.15,
        pickup.z + collectProgress * 0.35,
      )
      group.rotation.y += 0.04
      const scale = collecting ? Math.max(0.05, 1.18 * (1 - collectProgress)) : 1.08 + Math.sin(state.clock.elapsedTime * 5 + i) * 0.06
      group.scale.setScalar(scale)
    })
  })
  return (
    <>
      {model.pickups.map((pickup, i) => (
        <group key={pickup.id} ref={(node) => { refs.current[i] = node }}>
          <mesh rotation={[0, 0, Math.PI / 4]}>
            <octahedronGeometry args={[0.34, 0]} />
            <meshStandardMaterial color="#9af8ff" emissive="#20cfff" emissiveIntensity={2.4} metalness={0.4} roughness={0.18} toneMapped={false} />
          </mesh>
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.5, 0.035, 8, 24]} />
            <meshBasicMaterial color="#56eaff" transparent opacity={0.8} />
          </mesh>
          <pointLight color="#40eaff" intensity={1.4} distance={2.5} />
        </group>
      ))}
    </>
  )
}

function PlayerGuide({ model }: { model: GameModel }) {
  const guide = useRef<THREE.Group>(null)
  useFrame((state, dt) => {
    if (!guide.current) return
    guide.current.position.x = THREE.MathUtils.damp(guide.current.position.x, model.playerX, 18, dt)
    const pulse = 1 + Math.sin(state.clock.elapsedTime * 7) * 0.06
    guide.current.scale.set(pulse, pulse, pulse)
  })
  return (
    <group ref={guide} position={[0, 0.045, PLAYER_Z]}>
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.56, 0.82, 32]} />
        <meshBasicMaterial color="#55eaff" transparent opacity={0.36} side={THREE.DoubleSide} toneMapped={false} />
      </mesh>
      <pointLight position={[0, 1.2, 0.4]} color="#74efff" intensity={2.3} distance={3.8} />
    </group>
  )
}

function SpeedLines({ model }: { model: GameModel }) {
  const root = useRef<THREE.Group>(null)
  useFrame(() => {
    if (!root.current) return
    root.current.children.forEach((line, i) => {
      line.position.z = ((-i * 7.3 + model.distance * 1.75 + 90) % 90) - 78
    })
  })
  return (
    <group ref={root}>
      {Array.from({ length: 12 }, (_, i) => {
        const side = i % 2 ? -1 : 1
        return (
          <mesh key={i} position={[side * (4.65 + (i % 3) * 0.24), 0.8 + (i % 5) * 0.83, -i * 7.3]}>
            <boxGeometry args={[0.025, 0.025, 2.8 + (i % 3)]} />
            <meshBasicMaterial color={i % 4 === 0 ? '#ff4f9b' : '#6eeaff'} transparent opacity={0.52} />
          </mesh>
        )
      })}
    </group>
  )
}

function ImpactEffects({ model }: { model: GameModel }) {
  const ring = useRef<THREE.Mesh>(null)
  const echoBurst = useRef<THREE.Group>(null)
  const burst = useRef<THREE.Group>(null)
  useFrame(() => {
    if (ring.current) {
      ring.current.visible = model.pop > 0
      const p = 1 - model.pop / 0.4
      ring.current.position.set(model.popSide, 1.25, PLAYER_Z - 0.6)
      ring.current.scale.setScalar(0.55 + p * 2.5)
      const mat = ring.current.material as THREE.MeshBasicMaterial
      mat.opacity = THREE.MathUtils.clamp(model.pop / 0.4, 0, 1)
    }
    if (echoBurst.current) {
      echoBurst.current.visible = model.pop > 0
      const p = THREE.MathUtils.clamp(1 - model.pop / 0.4, 0, 1)
      echoBurst.current.position.set(model.popSide, 1.22, PLAYER_Z - 0.45)
      echoBurst.current.children.forEach((child, i) => {
        const a = (i / echoBurst.current!.children.length) * Math.PI * 2
        child.position.set(Math.cos(a) * p * 1.2, Math.sin(a) * p * 0.95, -p * 0.25)
        child.scale.setScalar(1 - p * 0.72)
      })
    }
    if (burst.current) {
      burst.current.visible = model.mode === 'dying'
      const p = Math.min(1, (0.82 - model.deathTimer) / 0.58)
      burst.current.position.set(model.playerX, 1.15, PLAYER_Z)
      burst.current.children.forEach((child, i) => {
        const a = (i / burst.current!.children.length) * Math.PI * 2
        child.position.set(Math.cos(a) * p * 1.8, Math.sin(a) * p * 1.6, -p * (i % 3) * 0.4)
        child.scale.setScalar(1 - p * 0.45)
      })
    }
  })
  return (
    <>
      <mesh ref={ring} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.38, 0.045, 8, 28]} />
        <meshBasicMaterial color="#c8ffff" transparent toneMapped={false} />
      </mesh>
      <group ref={echoBurst}>
        {Array.from({ length: 10 }, (_, i) => (
          <mesh key={i} rotation={[i * 0.7, i * 0.45, i]}>
            <octahedronGeometry args={[0.09 + (i % 2) * 0.035, 0]} />
            <meshBasicMaterial color={i % 3 === 0 ? '#ffffff' : '#5feaff'} toneMapped={false} />
          </mesh>
        ))}
      </group>
      <group ref={burst}>
        {Array.from({ length: 14 }, (_, i) => (
          <mesh key={i} rotation={[i, i * 0.4, i * 0.8]}>
            <tetrahedronGeometry args={[0.12 + (i % 3) * 0.04]} />
            <meshBasicMaterial color={i % 2 ? '#ff3f83' : '#8d5cff'} toneMapped={false} />
          </mesh>
        ))}
      </group>
    </>
  )
}

function GameScene({ model, publish }: { model: GameModel; publish: () => void }) {
  const accumulator = useRef(0)
  useFrame((_, dt) => {
    updateModel(model, dt)
    accumulator.current += dt
    if (accumulator.current > 0.08 || model.mode !== 'running') {
      accumulator.current = 0
      publish()
    }
  })
  return (
    <>
      <color attach="background" args={['#070718']} />
      <fog attach="fog" args={['#0b0a22', 18, 78]} />
      <ambientLight intensity={0.56} color="#7873bd" />
      <hemisphereLight args={['#8c7fff', '#090818', 1.15]} />
      <directionalLight position={[-4, 8, 6]} intensity={2.4} color="#d9e6ff" castShadow shadow-mapSize={[1024, 1024]} shadow-camera-far={35} />
      <pointLight position={[4, 2.5, 1]} color="#ff3686" intensity={6} distance={13} />
      <pointLight position={[-4, 3, -10]} color="#4bdcff" intensity={7} distance={20} />
      <pointLight position={[0, 3.2, 5.8]} color="#c7faff" intensity={4.2} distance={10} />
      <CameraRig model={model} />
      <Road model={model} />
      <TunnelArchitecture />
      <SpeedLines model={model} />
      <EchoPickups model={model} />
      <Hazards model={model} />
      <PlayerGuide model={model} />
      <Runner model={model} />
      <ImpactEffects model={model} />
      <Sparkles count={44} scale={[10, 7, 65]} position={[0, 2.8, -28]} size={1.8} speed={0.25} color="#776cff" opacity={0.45} />
    </>
  )
}

function App() {
  const model = useMemo(() => createModel(), [])
  const [hud, setHud] = useState({ echo: 0, echoPulse: 0, mode: model.mode, mutation: model.mutation, speed: model.speed })
  const touchStart = useRef<[number, number] | null>(null)
  const publish = useCallback(() => {
    setHud({ echo: model.echo, echoPulse: model.echoPulse, mode: model.mode, mutation: model.mutation, speed: model.speed })
  }, [model])

  const moveLane = useCallback((dir: number) => {
    if (model.mode !== 'running') return
    model.lane = THREE.MathUtils.clamp(model.lane + dir, 0, 2)
    model.targetX = LANES[model.lane]
  }, [model])

  const jump = useCallback(() => {
    if (model.mode === 'running') model.jumpBuffer = 0.12
  }, [model])

  const doRestart = useCallback(() => {
    beginRestart(model)
    publish()
  }, [model, publish])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return
      if (event.code === 'ArrowLeft' || event.code === 'KeyA') moveLane(-1)
      if (event.code === 'ArrowRight' || event.code === 'KeyD') moveLane(1)
      if (event.code === 'Space' || event.code === 'ArrowUp' || event.code === 'KeyW') {
        event.preventDefault()
        jump()
      }
      if ((event.code === 'Enter' || event.code === 'KeyR') && model.mode === 'dead') doRestart()
      if (event.code === 'KeyF') {
        if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => undefined)
        else document.exitFullscreen().catch(() => undefined)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [doRestart, jump, model, moveLane])

  useEffect(() => {
    window.advanceTime = (ms: number) => {
      const frames = Math.max(1, Math.round(ms / (1000 / 60)))
      for (let i = 0; i < frames; i += 1) updateModel(model, 1 / 60)
      publish()
    }
    window.render_game_to_text = () => JSON.stringify({
      coordinateSystem: 'Three.js world units; lanes x=-2.25,0,2.25; player z=2.45; hazards move toward increasing z/camera.',
      mode: model.mode,
      player: {
        lane: model.lane,
        x: Number(model.playerX.toFixed(2)),
        laneVelocity: Number(model.laneV.toFixed(2)),
        jumpY: Number(model.jumpY.toFixed(2)),
        jumpVelocity: Number(model.jumpV.toFixed(2)),
        mutation: model.mutation,
      },
      echo: model.echo,
      speed: Number(model.speed.toFixed(1)),
      effects: { hitStop: Number(model.hitStop.toFixed(3)), flash: Number(model.flash.toFixed(2)), pickupPop: Number(model.pop.toFixed(2)) },
      visibleHazards: model.hazards.filter((h) => h.z > -45 && h.z < 7).map((h) => ({ kind: h.kind, lane: h.lane, z: Number(h.z.toFixed(1)) })),
      visiblePickups: model.pickups.filter((p) => p.active && p.z > -25 && p.z < 7).map((p) => ({ lane: p.lane, z: Number(p.z.toFixed(1)) })),
      controls: 'Left/Right or A/D switch lanes; Space/Up/W jumps; R/Enter restarts after death; F toggles fullscreen.',
    })
  }, [model, publish])

  const onTouchEnd = (event: React.TouchEvent) => {
    const start = touchStart.current
    if (!start) return
    const end = event.changedTouches[0]
    const dx = end.clientX - start[0]
    const dy = end.clientY - start[1]
    if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 30) moveLane(dx > 0 ? 1 : -1)
    else if (dy < -25) jump()
    touchStart.current = null
  }

  return (
    <main
      className="game-shell"
      onTouchStart={(event) => { touchStart.current = [event.touches[0].clientX, event.touches[0].clientY] }}
      onTouchEnd={onTouchEnd}
    >
      <Canvas
        shadows
        dpr={[1, 1.7]}
        camera={{ position: [0, 3.72, 9.45], fov: 56, near: 0.1, far: 150 }}
        gl={{ antialias: true, powerPreference: 'high-performance', toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.12 }}
      >
        <GameScene model={model} publish={publish} />
      </Canvas>

      <div className="vignette" />
      <div className={`impact-flash ${model.flash > 0 ? 'is-active' : ''}`} />
      <div className={`restart-flash ${hud.mode === 'restarting' ? 'is-active' : ''}`} />

      <header className="hud-top">
        <div className="brand-lockup">
          <span className="brand-mark">TR</span>
          <div>
            <div className="eyebrow">DAILY RUN // 0710</div>
            <div className="brand">THREADRUNNER</div>
          </div>
        </div>
        <div className={`score-lockup ${model.pop > 0 ? 'is-popping' : ''}`} aria-label={`Echo score ${hud.echo}`}>
          <span className="echo-gem" />
          <div>
            <div className="eyebrow">ECHO</div>
            <strong>{String(hud.echo).padStart(3, '0')}</strong>
          </div>
          {hud.echoPulse > 0 && <span key={hud.echoPulse} className="score-plus">+1</span>}
        </div>
      </header>

      <aside className="modifier-panel">
        <div className="eyebrow">TODAY'S THREAD</div>
        <div className="modifier-title">Cats + Drama + Alien</div>
        <div className="modifier-row">
          <span><i className="dot cat" /> CATS</span>
          <span><i className="dot drama" /> DRAMA</span>
          <span><i className="dot alien" /> ALIEN</span>
        </div>
      </aside>

      <div className="run-status">
        <span>LIVE THREAD</span>
        <div className="speed-meter"><i style={{ width: `${Math.min(100, (hud.speed / 18) * 100)}%` }} /></div>
      </div>

      <div className="controls-hint"><span>← →</span> SWITCH <span>SPACE</span> JUMP <span>F</span> FULLSCREEN</div>

      {hud.mutation > 0 && hud.mode === 'running' && (
        <div className="mutation-tag">MUTATION {String(hud.mutation).padStart(2, '0')} ACTIVE</div>
      )}

      {hud.mode === 'dying' && (
        <section className="death-overlay death-moment">
          <div className="death-kicker">THREAD BROKEN</div>
          <h1>THE RUN<br />REMEMBERS.</h1>
        </section>
      )}

      {(hud.mode === 'dead' || hud.mode === 'restarting') && (
        <section className={`death-overlay aftermath ${hud.mode === 'restarting' ? 'is-restarting' : ''}`}>
          <div className="death-kicker">MUTATION RECORDED</div>
          <p>Alien residue fused to your runner. Mutation {String(hud.mutation).padStart(2, '0')} is permanent.</p>
          {hud.mode === 'dead' && <button onClick={doRestart}>RUN IT BACK <span>↵</span></button>}
        </section>
      )}
    </main>
  )
}

export default App
