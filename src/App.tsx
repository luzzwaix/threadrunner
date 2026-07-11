import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Float, RoundedBox, Sparkles } from '@react-three/drei'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'

const LANES = [-2.25, 0, 2.25]
const PLAYER_Z = 2.45
type EmblemTile = 'cat' | 'drama' | 'alien'

const EMBLEM_ASSETS: Record<EmblemTile, string> = {
  cat: '/assets/cat-emblem.png',
  drama: '/assets/drama-emblem.png',
  alien: '/assets/alien-emblem.png',
}

const emblemTextures = new Map<EmblemTile, THREE.Texture>()
const emblemTexturePromises = new Map<EmblemTile, Promise<THREE.Texture>>()

function loadEmblemTexture(tile: EmblemTile) {
  const cached = emblemTextures.get(tile)
  if (cached) return Promise.resolve(cached)
  const pending = emblemTexturePromises.get(tile)
  if (pending) return pending

  const request = new Promise<THREE.Texture>((resolve, reject) => {
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d')
      if (!context) {
        reject(new Error(`Could not create canvas for ${tile} emblem`))
        return
      }
      context.clearRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0)
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
      const texture = new THREE.DataTexture(
        pixels.data,
        canvas.width,
        canvas.height,
        THREE.RGBAFormat,
        THREE.UnsignedByteType,
      )
      texture.flipY = true
      texture.colorSpace = THREE.SRGBColorSpace
      texture.magFilter = THREE.LinearFilter
      texture.minFilter = THREE.LinearMipmapLinearFilter
      texture.needsUpdate = true
      emblemTextures.set(tile, texture)
      resolve(texture)
    }
    image.onerror = () => reject(new Error(`Could not load ${tile} emblem`))
    image.src = EMBLEM_ASSETS[tile]
  })
  emblemTexturePromises.set(tile, request)
  return request
}

type AtlasBillboardProps = {
  tile: EmblemTile
  position: [number, number, number]
  size: [number, number]
  opacity?: number
  renderOrder?: number
}

function AtlasBillboardContent({ tile, position, size, opacity = 1, renderOrder = 2 }: AtlasBillboardProps) {
  const [texture, setTexture] = useState<THREE.Texture | null>(() => emblemTextures.get(tile) ?? null)
  useEffect(() => {
    let active = true
    loadEmblemTexture(tile).then((loaded) => {
      if (active) setTexture(loaded)
    }).catch((error) => console.error(`Failed to load ${tile} emblem`, error))
    return () => { active = false }
  }, [tile])

  if (!texture) return null

  return (
    <mesh position={position} renderOrder={renderOrder}>
      <planeGeometry args={size} />
      <meshBasicMaterial
        map={texture}
        transparent
        opacity={opacity}
        alphaTest={0.08}
        depthWrite={false}
        side={THREE.DoubleSide}
        toneMapped={false}
      />
    </mesh>
  )
}

function AtlasBillboard(props: AtlasBillboardProps) {
  return <AtlasBillboardContent {...props} />
}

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
  takeoffPulse: number
  landingPulse: number
  mutationPulse: number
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
    takeoffPulse: 0, landingPulse: 0, mutationPulse: 0,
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
  model.takeoffPulse = 0
  model.landingPulse = 0
  model.mutationPulse = 0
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
  model.mutationPulse = 1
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
  model.takeoffPulse = Math.max(0, model.takeoffPulse - dt)
  model.landingPulse = Math.max(0, model.landingPulse - dt)
  model.mutationPulse = Math.max(0, model.mutationPulse - dt * 0.82)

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
      model.takeoffPulse = 0.16
      model.jumpBuffer = 0
    }
    if (model.jumpY > 0 || model.jumpV > 0) {
      model.jumpV -= 24 * dt
      model.jumpY += model.jumpV * dt
      if (model.jumpY <= 0) {
        model.jumpY = 0
        model.jumpV = 0
        model.landingPulse = 0.18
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
  const torso = useRef<THREE.Group>(null)
  const head = useRef<THREE.Group>(null)
  const cloak = useRef<THREE.Group>(null)
  const leftArm = useRef<THREE.Group>(null)
  const rightArm = useRef<THREE.Group>(null)
  const leftLeg = useRef<THREE.Group>(null)
  const rightLeg = useRef<THREE.Group>(null)
  const leftScarf = useRef<THREE.Group>(null)
  const rightScarf = useRef<THREE.Group>(null)
  const core = useRef<THREE.Group>(null)
  const mutationCore = useRef<THREE.Group>(null)

  useFrame((state, dt) => {
    if (!root.current || !torso.current || !head.current || !cloak.current || !leftArm.current || !rightArm.current || !leftLeg.current || !rightLeg.current || !leftScarf.current || !rightScarf.current || !core.current) return
    const running = model.mode === 'running'
    const grounded = model.jumpY <= 0.001
    const phase = model.distance * 1.58
    const runWeight = running ? (grounded ? 1 : 0.32) : 0
    const stride = Math.sin(phase) * runWeight
    const bob = running && grounded ? Math.abs(Math.sin(phase)) * 0.07 : 0
    const deathProgress = model.mode === 'dying' || model.mode === 'dead'
      ? THREE.MathUtils.clamp(1 - model.deathTimer / 0.82, 0, 1)
      : 0
    const takeoff = model.takeoffPulse / 0.16
    const landing = model.landingPulse / 0.18
    const pickupReact = model.pop / 0.4
    const airborneStretch = model.jumpY > 0 ? Math.min(0.14, Math.abs(model.jumpV) * 0.012) : 0
    const squash = landing * 0.17 + takeoff * 0.08
    const baseScale = 0.72

    root.current.position.set(model.playerX, 0.3 + model.jumpY + bob - deathProgress * 0.22, PLAYER_Z)
    root.current.rotation.z = model.lean + deathProgress * 0.72
    root.current.rotation.x = deathProgress * 1.16 + (running ? Math.sin(phase) * 0.025 : 0)
    root.current.scale.set(
      baseScale * (1 + squash + pickupReact * 0.035) / Math.sqrt(1 + airborneStretch),
      baseScale * (1 - squash + airborneStretch),
      baseScale / Math.sqrt(1 + airborneStretch),
    )

    torso.current.rotation.y = THREE.MathUtils.damp(torso.current.rotation.y, stride * 0.11, 14, dt)
    torso.current.rotation.z = THREE.MathUtils.damp(torso.current.rotation.z, -model.lean * 0.24, 14, dt)
    torso.current.rotation.x = THREE.MathUtils.damp(torso.current.rotation.x, pickupReact * -0.11 + (grounded ? 0 : -0.08), 12, dt)
    head.current.rotation.y = THREE.MathUtils.damp(head.current.rotation.y, -stride * 0.065, 13, dt)
    head.current.rotation.x = THREE.MathUtils.damp(head.current.rotation.x, grounded ? pickupReact * -0.12 : -0.16, 12, dt)
    cloak.current.rotation.y = THREE.MathUtils.damp(cloak.current.rotation.y, -model.lean * 0.7, 8, dt)
    cloak.current.rotation.x = THREE.MathUtils.damp(cloak.current.rotation.x, -0.08 - Math.abs(stride) * 0.035, 8, dt)

    const airbornePose = grounded ? 0 : 0.34
    leftArm.current.rotation.x = THREE.MathUtils.damp(leftArm.current.rotation.x, -stride * 0.72 - airbornePose, 15, dt)
    rightArm.current.rotation.x = THREE.MathUtils.damp(rightArm.current.rotation.x, stride * 0.72 - airbornePose, 15, dt)
    leftArm.current.rotation.z = THREE.MathUtils.damp(leftArm.current.rotation.z, 0.16 + deathProgress * 0.9, 12, dt)
    rightArm.current.rotation.z = THREE.MathUtils.damp(rightArm.current.rotation.z, -0.16 - deathProgress * 0.9, 12, dt)
    leftLeg.current.rotation.x = THREE.MathUtils.damp(leftLeg.current.rotation.x, stride * 0.82 + airbornePose * 0.55, 16, dt)
    rightLeg.current.rotation.x = THREE.MathUtils.damp(rightLeg.current.rotation.x, -stride * 0.82 + airbornePose * 0.55, 16, dt)
    leftLeg.current.rotation.z = THREE.MathUtils.damp(leftLeg.current.rotation.z, 0.08 + deathProgress * 0.35, 12, dt)
    rightLeg.current.rotation.z = THREE.MathUtils.damp(rightLeg.current.rotation.z, -0.08 - deathProgress * 0.35, 12, dt)

    leftScarf.current.rotation.z = THREE.MathUtils.damp(leftScarf.current.rotation.z, 0.28 + stride * 0.09 - model.lean * 0.55, 7, dt)
    rightScarf.current.rotation.z = THREE.MathUtils.damp(rightScarf.current.rotation.z, -0.28 - stride * 0.11 - model.lean * 0.55, 7, dt)
    leftScarf.current.rotation.x = -0.22 + Math.sin(state.clock.elapsedTime * 7.5) * 0.035
    rightScarf.current.rotation.x = -0.28 + Math.sin(state.clock.elapsedTime * 7.5 + 1.2) * 0.045

    const corePulse = 1 + pickupReact * 0.35 + model.mutationPulse * 0.42 + Math.sin(state.clock.elapsedTime * 5) * 0.035
    core.current.scale.setScalar(corePulse)
    core.current.rotation.z = state.clock.elapsedTime * 0.18
    if (mutationCore.current) {
      const mutationScale = 1 + model.mutationPulse * 0.52 + Math.sin(state.clock.elapsedTime * 4.2) * 0.07
      mutationCore.current.scale.setScalar(mutationScale)
      mutationCore.current.rotation.z = -state.clock.elapsedTime * 0.32
    }
  })

  const mutated = model.mutation > 0
  return (
    <group ref={root}>
      <group ref={cloak} position={[0, 0.84, 0]}>
        <mesh rotation={[0, 0, Math.PI]} scale={[0.95, 1, 0.42]} castShadow>
          <coneGeometry args={[0.62, 1.12, 5]} />
          <meshStandardMaterial color={mutated ? '#34306f' : '#173a5a'} emissive={mutated ? '#251256' : '#0b2339'} emissiveIntensity={0.62} roughness={0.58} />
        </mesh>
      </group>

      <group ref={torso}>
        <mesh position={[0, 0.9, 0]} scale={[0.74, 0.84, 0.58]} castShadow>
          <dodecahedronGeometry args={[0.72, 1]} />
          <meshStandardMaterial color={mutated ? '#3d347c' : '#183f60'} emissive={mutated ? '#26175e' : '#0d293f'} emissiveIntensity={0.58} roughness={0.46} />
        </mesh>
        {[-0.49, 0.49].map((x) => (
          <mesh key={x} position={[x, 1.08, 0.05]} rotation={[0, 0, x < 0 ? -0.72 : 0.72]} scale={[0.52, 0.32, 0.45]} castShadow>
            <octahedronGeometry args={[0.42, 0]} />
            <meshStandardMaterial color="#285b7d" emissive="#102e4b" emissiveIntensity={0.72} roughness={0.4} />
          </mesh>
        ))}
      </group>

      <group ref={head} position={[0, 1.55, -0.02]}>
        <mesh scale={[1.02, 0.9, 0.8]} castShadow>
          <icosahedronGeometry args={[0.68, 1]} />
          <meshStandardMaterial color={mutated ? '#55439b' : '#275b82'} emissive={mutated ? '#331a77' : '#102f4a'} emissiveIntensity={0.66} roughness={0.38} />
        </mesh>
        {[-0.42, 0.42].map((x) => (
          <mesh key={x} position={[x, 0.48, 0.02]} rotation={[0.05, 0, x < 0 ? -0.24 : 0.24]} castShadow>
            <coneGeometry args={[0.2, 0.58, 5]} />
            <meshStandardMaterial color={mutated ? '#7b52c2' : '#32769c'} emissive={mutated ? '#40178b' : '#123c5e'} emissiveIntensity={0.75} />
          </mesh>
        ))}
        <mesh position={[0, 0.02, 0.64]} rotation={[0, 0, Math.PI / 4]} scale={[0.45, 0.45, 0.18]}>
          <octahedronGeometry args={[0.28, 0]} />
          <meshStandardMaterial color="#6feeff" emissive="#20cfe9" emissiveIntensity={1.5} toneMapped={false} />
        </mesh>
      </group>

      <mesh position={[0, 1.3, 0.24]} rotation={[Math.PI / 2, 0, 0]} castShadow>
        <torusGeometry args={[0.46, 0.12, 8, 24]} />
        <meshStandardMaterial color="#ff4a68" emissive="#8b1639" emissiveIntensity={0.7} roughness={0.48} />
      </mesh>
      <group ref={leftScarf} position={[-0.28, 1.27, 0.3]}>
        <mesh position={[0, -0.46, 0.18]} rotation={[0, 0, Math.PI]} scale={[1, 1, 0.34]} castShadow>
          <coneGeometry args={[0.2, 0.94, 3]} />
          <meshStandardMaterial color="#ff6a43" emissive="#98252a" emissiveIntensity={0.62} roughness={0.5} />
        </mesh>
      </group>
      <group ref={rightScarf} position={[0.28, 1.27, 0.32]}>
        <mesh position={[0, -0.5, 0.2]} rotation={[0, 0, Math.PI]} scale={[0.9, 1.12, 0.32]} castShadow>
          <coneGeometry args={[0.19, 0.98, 3]} />
          <meshStandardMaterial color="#ef2f72" emissive="#7f1749" emissiveIntensity={0.74} roughness={0.48} />
        </mesh>
      </group>

      <group ref={leftArm} position={[-0.56, 1.08, 0]}>
        <mesh position={[0, -0.34, 0]} castShadow>
          <capsuleGeometry args={[0.13, 0.48, 5, 8]} />
          <meshStandardMaterial color="#214c6d" emissive="#0c253b" emissiveIntensity={0.5} roughness={0.52} />
        </mesh>
      </group>
      <group ref={rightArm} position={[0.56, 1.08, 0]}>
        <mesh position={[0, -0.34, 0]} castShadow>
          <capsuleGeometry args={[0.13, 0.48, 5, 8]} />
          <meshStandardMaterial color="#214c6d" emissive="#0c253b" emissiveIntensity={0.5} roughness={0.52} />
        </mesh>
      </group>
      <group ref={leftLeg} position={[-0.31, 0.48, 0]}>
        <mesh position={[0, -0.36, 0]} castShadow>
          <capsuleGeometry args={[0.16, 0.58, 5, 8]} />
          <meshStandardMaterial color="#173a5a" emissive="#0a2035" emissiveIntensity={0.48} roughness={0.56} />
        </mesh>
        <mesh position={[0, -0.72, 0.12]} scale={[0.34, 0.2, 0.5]} castShadow>
          <dodecahedronGeometry args={[0.46, 0]} />
          <meshStandardMaterial color="#122e4a" roughness={0.62} />
        </mesh>
      </group>
      <group ref={rightLeg} position={[0.31, 0.48, 0]}>
        <mesh position={[0, -0.36, 0]} castShadow>
          <capsuleGeometry args={[0.16, 0.58, 5, 8]} />
          <meshStandardMaterial color="#173a5a" emissive="#0a2035" emissiveIntensity={0.48} roughness={0.56} />
        </mesh>
        <mesh position={[0, -0.72, 0.12]} scale={[0.34, 0.2, 0.5]} castShadow>
          <dodecahedronGeometry args={[0.46, 0]} />
          <meshStandardMaterial color="#122e4a" roughness={0.62} />
        </mesh>
      </group>

      <group ref={core} position={[0, 1.12, 0.62]}>
        <mesh rotation={[0, 0, Math.PI / 4]}>
          <octahedronGeometry args={[0.26, 0]} />
          <meshStandardMaterial color="#96fbff" emissive="#22d9f5" emissiveIntensity={2.4} toneMapped={false} />
        </mesh>
        <mesh position={[0, -0.39, 0]} rotation={[0, 0, Math.PI / 4]} scale={0.58}>
          <octahedronGeometry args={[0.25, 0]} />
          <meshStandardMaterial color="#59eaff" emissive="#1dc7e8" emissiveIntensity={2.1} toneMapped={false} />
        </mesh>
        <pointLight color="#43e9ff" intensity={2.1} distance={3.1} />
      </group>

      {mutated && (
        <group ref={mutationCore} position={[0, 1.1, 0.7]}>
          <mesh rotation={[Math.PI / 2, 0, 0]} scale={[1, 0.72, 1]}>
            <torusGeometry args={[0.39, 0.085, 8, 24]} />
            <meshStandardMaterial color="#a34dff" emissive="#731cce" emissiveIntensity={1.7} toneMapped={false} />
          </mesh>
          <mesh scale={[0.28, 0.18, 0.1]}>
            <sphereGeometry args={[1, 14, 10]} />
            <meshBasicMaterial color="#ff55d5" toneMapped={false} />
          </mesh>
          <mesh position={[0, 0, 0.1]} scale={[0.065, 0.18, 0.06]}>
            <sphereGeometry args={[1, 10, 8]} />
            <meshBasicMaterial color="#19102e" />
          </mesh>
        </group>
      )}

      {Array.from({ length: Math.min(3, model.mutation) }, (_, i) => (
        <mesh key={i} position={[-0.38 + i * 0.38, 2.13 + (i % 2) * 0.1, 0.02]} rotation={[0.12, 0, -0.2 + i * 0.2]} castShadow>
          <coneGeometry args={[0.12, 0.52 + i * 0.07, 5]} />
          <meshStandardMaterial color="#bd63ff" emissive="#7a20d4" emissiveIntensity={1.25} />
        </mesh>
      ))}
    </group>
  )
}

function CatHazard() {
  const body = useRef<THREE.Group>(null)
  const tail = useRef<THREE.Mesh>(null)
  useFrame((state) => {
    if (!body.current || !tail.current) return
    const pounce = (Math.sin(state.clock.elapsedTime * 4.1) + 1) * 0.5
    body.current.position.y = -pounce * 0.055
    body.current.scale.set(1 + pounce * 0.035, 1 - pounce * 0.075, 1 + pounce * 0.025)
    tail.current.rotation.z = 0.2 + Math.sin(state.clock.elapsedTime * 3.6) * 0.22
    tail.current.rotation.y = Math.sin(state.clock.elapsedTime * 2.8) * 0.18
  })
  return (
    <group ref={body}>
      <mesh position={[0, 1.02, 0.62]} rotation={[Math.PI / 2, 0, 0]} scale={[1, 1, 0.42]} castShadow>
        <cylinderGeometry args={[0.66, 0.72, 0.18, 10]} />
        <meshStandardMaterial color="#7a3515" emissive="#3d170d" emissiveIntensity={0.45} roughness={0.58} />
      </mesh>
      <AtlasBillboard tile="cat" position={[0, 1.02, 0.73]} size={[1.3, 1.3]} renderOrder={4} />
      <mesh position={[0, 0.45, 0]} scale={[0.76, 0.72, 0.92]} castShadow>
        <dodecahedronGeometry args={[0.58, 0]} />
        <meshStandardMaterial color="#d87925" emissive="#59200d" emissiveIntensity={0.32} roughness={0.68} />
      </mesh>
      {[-0.32, 0.32].map((x) => (
        <group key={x}>
          <mesh position={[x, 1.46, 0.48]} rotation={[0, 0, x < 0 ? -0.18 : 0.18]} castShadow>
            <coneGeometry args={[0.2, 0.48, 4]} />
            <meshStandardMaterial color="#f39a35" emissive="#6b2c0c" emissiveIntensity={0.38} />
          </mesh>
          <mesh position={[x * 0.82, 1.11, 0.75]} scale={[0.11, 0.07, 0.04]}>
            <sphereGeometry args={[1, 10, 8]} />
            <meshBasicMaterial color="#c9ff42" toneMapped={false} />
          </mesh>
        </group>
      ))}
      <mesh ref={tail} position={[0, 0.68, 0.1]} rotation={[0.15, 0, 0.2]}>
        <torusGeometry args={[0.5, 0.09, 8, 20, Math.PI * 1.4]} />
        <meshStandardMaterial color="#e88b31" emissive="#55200d" emissiveIntensity={0.35} />
      </mesh>
      <mesh position={[-0.56, 0.27, 0.34]} castShadow>
        <icosahedronGeometry args={[0.25, 1]} />
        <meshStandardMaterial color="#ff5ca8" emissive="#8a1b51" emissiveIntensity={0.55} roughness={0.72} />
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
  const fragments = useRef<THREE.Group>(null)
  useFrame((state) => {
    if (!fragments.current) return
    const snap = (Math.sin(state.clock.elapsedTime * 3.2) + 1) * 0.5
    const [left, right, top] = fragments.current.children
    if (left) {
      left.position.x = -0.84 - snap * 0.13
      left.rotation.z = -0.08 - snap * 0.08
    }
    if (right) {
      right.position.x = 0.84 + snap * 0.13
      right.rotation.z = 0.08 + snap * 0.08
    }
    if (top) {
      top.position.y = 2.08 + snap * 0.11
      top.rotation.z = Math.sin(state.clock.elapsedTime * 6.4) * 0.045
    }
  })
  return (
    <group>
      <RoundedBox position={[0, 1.25, 0]} args={[1.78, 2.45, 0.46]} radius={0.18} smoothness={3} castShadow>
        <meshStandardMaterial color="#681b35" emissive="#571026" emissiveIntensity={0.72} metalness={0.18} roughness={0.5} />
      </RoundedBox>
      <mesh position={[0, 1.25, 0.25]} rotation={[Math.PI / 2, 0, 0]} scale={[1, 1, 0.46]} castShadow>
        <cylinderGeometry args={[0.84, 0.9, 0.14, 8]} />
        <meshStandardMaterial color="#9b2345" emissive="#72122f" emissiveIntensity={0.65} roughness={0.44} />
      </mesh>
      <AtlasBillboard tile="drama" position={[0, 1.26, 0.34]} size={[1.52, 1.52]} renderOrder={4} />
      <group ref={fragments}>
        <RoundedBox position={[-0.84, 0.76, 0.18]} args={[0.54, 0.42, 0.28]} radius={0.08} smoothness={2} castShadow>
          <meshStandardMaterial color="#e2385b" emissive="#9b163c" emissiveIntensity={0.75} />
        </RoundedBox>
        <RoundedBox position={[0.84, 1.3, 0.18]} args={[0.5, 0.44, 0.28]} radius={0.08} smoothness={2} castShadow>
          <meshStandardMaterial color="#d62f53" emissive="#8f1235" emissiveIntensity={0.75} />
        </RoundedBox>
        <RoundedBox position={[0.05, 2.08, 0.16]} args={[0.64, 0.34, 0.26]} radius={0.07} smoothness={2} castShadow>
          <meshStandardMaterial color="#ef4868" emissive="#9e1739" emissiveIntensity={0.78} />
        </RoundedBox>
      </group>
      {[0.58, 0.25, -0.12].map((y, i) => (
        <mesh key={y} position={[0, y, 0.3]}>
          <boxGeometry args={[1.12 - i * 0.15, 0.045, 0.04]} />
          <meshBasicMaterial color="#ff879a" transparent opacity={0.72} />
        </mesh>
      ))}
      <pointLight position={[0, 1.2, 0.7]} color="#ff244f" intensity={2.4} distance={4.5} />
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
  const ring = useRef<THREE.Mesh>(null)
  const orbit = useRef<THREE.Group>(null)
  const eye = useRef<THREE.Group>(null)
  useFrame((state) => {
    if (!ring.current || !orbit.current || !eye.current) return
    const pulse = 1 + Math.sin(state.clock.elapsedTime * 4.4) * 0.08
    ring.current.rotation.z = state.clock.elapsedTime * 0.48
    orbit.current.rotation.z = -state.clock.elapsedTime * 0.8
    eye.current.scale.set(pulse, pulse, 1)
  })
  return (
    <group position={[0, 1.15, 0]}>
      <mesh position={[0, 0, 0.02]} rotation={[Math.PI / 2, 0, 0]} scale={[1, 1, 0.42]} castShadow>
        <cylinderGeometry args={[0.78, 0.86, 0.18, 10]} />
        <meshStandardMaterial color="#2a1452" emissive="#3f1677" emissiveIntensity={0.82} metalness={0.22} roughness={0.42} />
      </mesh>
      <mesh ref={ring} position={[0, 0, 0.16]} castShadow>
        <torusGeometry args={[0.71, 0.12, 9, 28]} />
        <meshStandardMaterial color="#9552e8" emissive="#6720bd" emissiveIntensity={1.45} metalness={0.32} roughness={0.3} toneMapped={false} />
      </mesh>
      <group ref={eye}>
        <AtlasBillboard tile="alien" position={[0, 0, 0.24]} size={[1.28, 1.28]} renderOrder={4} />
        <mesh position={[0, 0, 0.29]} scale={[0.11, 0.34, 0.07]}>
          <sphereGeometry args={[1, 12, 8]} />
          <meshBasicMaterial color="#160b2d" />
        </mesh>
      </group>
      <group ref={orbit} position={[0, 0, 0.28]}>
        {Array.from({ length: 3 }, (_, i) => {
          const angle = (i / 3) * Math.PI * 2
          return (
            <mesh key={i} position={[Math.cos(angle) * 0.98, Math.sin(angle) * 0.98, 0]} rotation={[i, i * 0.7, angle]}>
              <tetrahedronGeometry args={[0.17]} />
              <meshStandardMaterial color="#c678ff" emissive="#7a2bd1" emissiveIntensity={1.25} toneMapped={false} />
            </mesh>
          )
        })}
      </group>
      <pointLight position={[0, 0, 0.7]} color="#a94dff" intensity={3.5} distance={5.5} />
    </group>
  )
}

function Hazards({ model }: { model: GameModel }) {
  const refs = useRef<(THREE.Group | null)[]>([])
  useFrame((state) => {
    model.hazards.forEach((hazard, i) => {
      const group = refs.current[i]
      if (!group) return
      const time = state.clock.elapsedTime + hazard.seed * 5
      const dramaShake = hazard.kind === 'drama' ? Math.sin(time * 10) * 0.035 : 0
      const catCrouch = hazard.kind === 'cat' ? (Math.sin(time * 4.1) + 1) * 0.5 : 0
      const alienFloat = hazard.kind === 'alien' ? 0.1 + Math.sin(time * 2.6) * 0.09 : 0
      group.position.set(LANES[hazard.lane] + dramaShake, alienFloat, hazard.z)
      group.rotation.y = hazard.kind === 'alien' ? Math.sin(time * 1.4) * 0.075 : 0
      group.rotation.z = hazard.kind === 'drama' ? Math.sin(time * 9) * 0.022 : 0
      const scale = hazard.kind === 'alien' ? 1.28 : hazard.kind === 'drama' ? 1.14 : 1.2
      const alienPulse = hazard.kind === 'alien' ? 1 + Math.sin(time * 4.4) * 0.035 : 1
      group.scale.set(scale * alienPulse, scale * (1 - catCrouch * 0.045) * alienPulse, scale * alienPulse)
      if (hazard.kind === 'yarn') group.rotation.y = time * 1.2
      if (hazard.kind === 'burst') group.rotation.z = Math.sin(time * 3.8) * 0.08
    })
  })
  return (
    <>
      {model.hazards.map((hazard, i) => (
        <group key={hazard.id} ref={(node) => { refs.current[i] = node }}>
          <mesh position={[0, 0.012, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <circleGeometry args={[0.72, 24]} />
            <meshBasicMaterial color="#02030a" transparent opacity={0.42} depthWrite={false} />
          </mesh>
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
  const shadow = useRef<THREE.Mesh>(null)
  useFrame((state, dt) => {
    if (!guide.current || !shadow.current) return
    guide.current.position.x = THREE.MathUtils.damp(guide.current.position.x, model.playerX, 18, dt)
    const pulse = 1 + Math.sin(state.clock.elapsedTime * 7) * 0.06
    guide.current.scale.set(pulse, pulse, pulse)
    const heightFade = THREE.MathUtils.clamp(model.jumpY / 2, 0, 1)
    shadow.current.scale.setScalar(1 + heightFade * 0.34)
    ;(shadow.current.material as THREE.MeshBasicMaterial).opacity = 0.46 - heightFade * 0.32
  })
  return (
    <group ref={guide} position={[0, 0.045, PLAYER_Z]}>
      <mesh ref={shadow} position={[0, -0.018, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.68, 28]} />
        <meshBasicMaterial color="#03040e" transparent opacity={0.46} depthWrite={false} />
      </mesh>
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
          <span><i className="modifier-icon cat" /> CATS</span>
          <span><i className="modifier-icon drama" /> DRAMA</span>
          <span><i className="modifier-icon alien" /> ALIEN</span>
        </div>
      </aside>

      <div className="run-status">
        <span>LIVE THREAD</span>
        <div className="speed-meter"><i style={{ width: `${Math.min(100, (hud.speed / 18) * 100)}%` }} /></div>
      </div>

      <div className="controls-hint"><span>← →</span> SWITCH <span>SPACE</span> JUMP <span>F</span> FULLSCREEN</div>

      {hud.mutation > 0 && hud.mode === 'running' && (
        <div className="mutation-tag"><i className="mutation-eye-icon" /> MUTATION {String(hud.mutation).padStart(2, '0')} ACTIVE</div>
      )}

      {hud.mode === 'dying' && (
        <section className="death-overlay death-moment">
          <div className="death-kicker">THREAD BROKEN</div>
          <h1>THE RUN<br />REMEMBERS.</h1>
        </section>
      )}

      {(hud.mode === 'dead' || hud.mode === 'restarting') && (
        <section className={`death-overlay aftermath ${hud.mode === 'restarting' ? 'is-restarting' : ''}`}>
          <div className="death-kicker mutation-kicker"><i className="mutation-eye-icon" /> MUTATION RECORDED</div>
          <p>Alien residue fused to your runner. Mutation {String(hud.mutation).padStart(2, '0')} is permanent.</p>
          {hud.mode === 'dead' && <button onClick={doRestart}>RUN IT BACK <span>↵</span></button>}
        </section>
      )}
    </main>
  )
}

export default App
