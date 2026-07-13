import * as THREE from 'three'
import type { MutationId } from '../domain/mutations'

export const THREAD_CAT_BONE_NAMES = [
  'root',
  'pelvis',
  'spine',
  'chest',
  'neck',
  'head',
  'earL',
  'earR',
  'upperArmL',
  'lowerArmL',
  'pawL',
  'upperArmR',
  'lowerArmR',
  'pawR',
  'thighL',
  'shinL',
  'footL',
  'thighR',
  'shinR',
  'footR',
  'tailBase',
  'tailMid',
  'tailTip',
  'ribbonBase',
  'ribbonMid',
  'ribbonTip',
] as const

export type ThreadCatBoneName = (typeof THREAD_CAT_BONE_NAMES)[number]
export type ThreadCatBones = Record<ThreadCatBoneName, THREE.Bone>

type SkinInfluence = readonly [ThreadCatBoneName, number, ThreadCatBoneName?, number?]
type ColorValue = THREE.ColorRepresentation
type VertexColor = ColorValue | ((position: THREE.Vector3) => ColorValue)

export type ThreadCatGeometrySet = {
  body: THREE.BufferGeometry
  accents: THREE.BufferGeometry
  bodyTriangles: number
  accentTriangles: number
}

export type ThreadCatRig = {
  scene: THREE.Group
  bones: ThreadCatBones
  skeleton: THREE.Skeleton
  bodyMesh: THREE.SkinnedMesh
  accentMesh: THREE.SkinnedMesh
  bodyTriangles: number
  accentTriangles: number
}

type GeometryPartOptions = {
  color: VertexColor
  influence: (position: THREE.Vector3) => SkinInfluence
  matrix?: THREE.Matrix4
}

class SkinnedGeometryBuilder {
  private readonly positions: number[] = []
  private readonly normals: number[] = []
  private readonly colors: number[] = []
  private readonly skinIndices: number[] = []
  private readonly skinWeights: number[] = []
  private readonly boneIndex = new Map<ThreadCatBoneName, number>(
    THREAD_CAT_BONE_NAMES.map((name, index) => [name, index]),
  )

  add(source: THREE.BufferGeometry, options: GeometryPartOptions) {
    const geometry = source.index ? source.toNonIndexed() : source.clone()
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals()
    const positionAttribute = geometry.getAttribute('position')
    const normalAttribute = geometry.getAttribute('normal')
    const transform = options.matrix ?? new THREE.Matrix4()
    const normalTransform = new THREE.Matrix3().getNormalMatrix(transform)
    const color = new THREE.Color()
    const position = new THREE.Vector3()
    const normal = new THREE.Vector3()

    for (let index = 0; index < positionAttribute.count; index += 1) {
      position.fromBufferAttribute(positionAttribute, index).applyMatrix4(transform)
      normal.fromBufferAttribute(normalAttribute, index).applyMatrix3(normalTransform).normalize()
      this.positions.push(position.x, position.y, position.z)
      this.normals.push(normal.x, normal.y, normal.z)
      color.set(typeof options.color === 'function' ? options.color(position) : options.color)
      this.colors.push(color.r, color.g, color.b)

      const [boneA, weightA, boneB, weightB = 0] = options.influence(position)
      this.skinIndices.push(this.boneIndex.get(boneA) ?? 0, boneB ? (this.boneIndex.get(boneB) ?? 0) : 0, 0, 0)
      this.skinWeights.push(weightA, boneB ? weightB : 0, 0, 0)
    }

    geometry.dispose()
    source.dispose()
  }

  build(name: string) {
    const geometry = new THREE.BufferGeometry()
    geometry.name = name
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3))
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3))
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.skinIndices, 4))
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.skinWeights, 4))
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    return geometry
  }
}

function rigid(bone: ThreadCatBoneName) {
  return (): SkinInfluence => [bone, 1]
}

function matrixAt(position: THREE.Vector3, scale: THREE.Vector3, rotation = new THREE.Euler()) {
  return new THREE.Matrix4().compose(position, new THREE.Quaternion().setFromEuler(rotation), scale)
}

function addPaw(
  builder: SkinnedGeometryBuilder,
  center: THREE.Vector3,
  scale: THREE.Vector3,
  color: ColorValue,
  bone: ThreadCatBoneName,
  rear: boolean,
) {
  const geometry = new THREE.SphereGeometry(1, 10, 6)
  const attribute = geometry.getAttribute('position')
  const vertex = new THREE.Vector3()
  for (let index = 0; index < attribute.count; index += 1) {
    vertex.fromBufferAttribute(attribute, index)
    if (vertex.z < 0) {
      vertex.x *= rear ? 1.15 : 1.08
      vertex.z *= rear ? 1.12 : 1.06
      vertex.y *= 0.82
    } else {
      vertex.x *= 0.72
      vertex.z *= 0.8
    }
    if (vertex.y < -0.42) vertex.y = -0.42
    if (vertex.y > 0.28 && vertex.z > 0) vertex.x *= 0.72
    attribute.setXYZ(index, vertex.x, vertex.y, vertex.z)
  }
  attribute.needsUpdate = true
  geometry.computeVertexNormals()
  builder.add(geometry, { color, influence: rigid(bone), matrix: matrixAt(center, scale) })
}

type VerticalLoftRing = {
  center: THREE.Vector3
  radiusX: number
  radiusFront: number
  radiusBack: number
  phase?: number
}

type PathLoftRing = {
  center: THREE.Vector3
  radiusA: number
  radiusB: number
}

function createVerticalLoftGeometry(rings: readonly VerticalLoftRing[], radialSegments = 12) {
  const positions: number[] = []
  const indices: number[] = []

  rings.forEach((ring) => {
    for (let segment = 0; segment < radialSegments; segment += 1) {
      const angle = (segment / radialSegments) * Math.PI * 2 + (ring.phase ?? 0)
      const sin = Math.sin(angle)
      positions.push(
        ring.center.x + Math.cos(angle) * ring.radiusX,
        ring.center.y,
        ring.center.z + sin * (sin < 0 ? ring.radiusFront : ring.radiusBack),
      )
    }
  })

  for (let ring = 0; ring < rings.length - 1; ring += 1) {
    for (let segment = 0; segment < radialSegments; segment += 1) {
      const next = (segment + 1) % radialSegments
      const a = ring * radialSegments + segment
      const b = ring * radialSegments + next
      const c = (ring + 1) * radialSegments + segment
      const d = (ring + 1) * radialSegments + next
      indices.push(a, c, b, b, c, d)
    }
  }

  const bottomCenter = positions.length / 3
  positions.push(rings[0].center.x, rings[0].center.y, rings[0].center.z)
  const topCenter = positions.length / 3
  const top = rings[rings.length - 1]
  positions.push(top.center.x, top.center.y, top.center.z)
  for (let segment = 0; segment < radialSegments; segment += 1) {
    const next = (segment + 1) % radialSegments
    indices.push(bottomCenter, segment, next)
    const a = (rings.length - 1) * radialSegments + segment
    const b = (rings.length - 1) * radialSegments + next
    indices.push(topCenter, b, a)
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

function createPathLoftGeometry(rings: readonly PathLoftRing[], radialSegments = 9) {
  const positions: number[] = []
  const indices: number[] = []
  const previousFrameA = new THREE.Vector3()

  rings.forEach((ring, ringIndex) => {
    const before = rings[Math.max(0, ringIndex - 1)].center
    const after = rings[Math.min(rings.length - 1, ringIndex + 1)].center
    const tangent = after.clone().sub(before).normalize()
    const reference = Math.abs(tangent.y) > 0.9
      ? new THREE.Vector3(0, 0, 1)
      : new THREE.Vector3(0, 1, 0)
    const frameA = reference.cross(tangent).normalize()
    if (ringIndex > 0 && frameA.dot(previousFrameA) < 0) frameA.negate()
    const frameB = tangent.clone().cross(frameA).normalize()
    previousFrameA.copy(frameA)

    for (let segment = 0; segment < radialSegments; segment += 1) {
      const angle = (segment / radialSegments) * Math.PI * 2
      const point = ring.center.clone()
        .addScaledVector(frameA, Math.cos(angle) * ring.radiusA)
        .addScaledVector(frameB, Math.sin(angle) * ring.radiusB)
      positions.push(point.x, point.y, point.z)
    }
  })

  for (let ring = 0; ring < rings.length - 1; ring += 1) {
    for (let segment = 0; segment < radialSegments; segment += 1) {
      const next = (segment + 1) % radialSegments
      const a = ring * radialSegments + segment
      const b = ring * radialSegments + next
      const c = (ring + 1) * radialSegments + segment
      const d = (ring + 1) * radialSegments + next
      indices.push(a, b, c, b, d, c)
    }
  }

  const startCenter = positions.length / 3
  positions.push(rings[0].center.x, rings[0].center.y, rings[0].center.z)
  const endCenter = positions.length / 3
  const end = rings[rings.length - 1]
  positions.push(end.center.x, end.center.y, end.center.z)
  for (let segment = 0; segment < radialSegments; segment += 1) {
    const next = (segment + 1) % radialSegments
    indices.push(startCenter, next, segment)
    const a = (rings.length - 1) * radialSegments + segment
    const b = (rings.length - 1) * radialSegments + next
    indices.push(endCenter, a, b)
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

function addVerticalLoft(
  builder: SkinnedGeometryBuilder,
  rings: readonly VerticalLoftRing[],
  color: VertexColor,
  influence: GeometryPartOptions['influence'],
  radialSegments = 12,
) {
  builder.add(createVerticalLoftGeometry(rings, radialSegments), { color, influence })
}

function addPathLoft(
  builder: SkinnedGeometryBuilder,
  rings: readonly PathLoftRing[],
  color: VertexColor,
  influence: GeometryPartOptions['influence'],
  radialSegments = 9,
) {
  builder.add(createPathLoftGeometry(rings, radialSegments), { color, influence })
}

function blendVertical(
  position: THREE.Vector3,
  lower: number,
  upper: number,
  lowerBone: ThreadCatBoneName,
  upperBone: ThreadCatBoneName,
): SkinInfluence {
  const linear = THREE.MathUtils.clamp((position.y - lower) / Math.max(0.001, upper - lower), 0, 1)
  const eased = linear * linear * (3 - 2 * linear)
  return [lowerBone, 1 - eased, upperBone, eased]
}

function createEarGeometry(side: -1 | 1) {
  const inner = new THREE.Vector2(side * 0.18, 2.15)
  const outer = new THREE.Vector2(side * 0.49, 2.12)
  const tip = new THREE.Vector2(side * 0.37, 2.63)
  const vertices = [
    { point: inner, frontZ: -0.22, backZ: 0.08 },
    { point: outer, frontZ: -0.18, backZ: 0.07 },
    { point: tip, frontZ: -0.08, backZ: -0.01 },
  ]
  const polygon = side > 0 ? vertices : [vertices[0], vertices[2], vertices[1]]
  const positions: number[] = []
  polygon.forEach(({ point, frontZ }) => positions.push(point.x, point.y, frontZ))
  polygon.forEach(({ point, backZ }) => positions.push(point.x, point.y, backZ))
  const indices = [
    0, 2, 1,
    3, 4, 5,
    0, 1, 3, 1, 4, 3,
    1, 2, 4, 2, 5, 4,
    2, 0, 5, 0, 3, 5,
  ]
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

function createAlmondGeometry(width: number, height: number, depth: number) {
  const points = [
    new THREE.Vector2(width, 0),
    new THREE.Vector2(width * 0.42, height),
    new THREE.Vector2(-width * 0.42, height),
    new THREE.Vector2(-width, 0),
    new THREE.Vector2(-width * 0.42, -height),
    new THREE.Vector2(width * 0.42, -height),
  ]
  const positions: number[] = []
  points.forEach((point) => positions.push(point.x, point.y, -depth * 0.5))
  points.forEach((point) => positions.push(point.x, point.y, depth * 0.5))
  const frontCenter = positions.length / 3
  positions.push(0, 0, -depth * 0.5)
  const backCenter = positions.length / 3
  positions.push(0, 0, depth * 0.5)
  const indices: number[] = []
  for (let index = 0; index < points.length; index += 1) {
    const next = (index + 1) % points.length
    indices.push(frontCenter, next, index)
    indices.push(backCenter, index + points.length, next + points.length)
    indices.push(index, next, next + points.length, index, next + points.length, index + points.length)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

function addBox(
  builder: SkinnedGeometryBuilder,
  center: THREE.Vector3,
  scale: THREE.Vector3,
  rotation: THREE.Euler,
  color: ColorValue,
  bone: ThreadCatBoneName,
  segments = 1,
) {
  const geometry = new THREE.BoxGeometry(1, 1, 1, segments, segments, segments)
  builder.add(geometry, { color, influence: rigid(bone), matrix: matrixAt(center, scale, rotation) })
}

const BODY = {
  shadow: '#10162b',
  deep: '#202943',
  base: '#2a3552',
  light: '#394766',
  head: '#42516e',
  muzzle: '#647087',
  paw: '#4a5771',
  tail: '#33415e',
}

const ACCENT = {
  ink: '#11182c',
  eye: '#8295aa',
  cyan: '#74e9f2',
  cyanBright: '#c6ffff',
  violet: '#c78afa',
  warm: '#b95a4e',
  amber: '#efaa56',
  red: '#e4526e',
  gold: '#f1d982',
}

function buildBodyGeometry() {
  const builder = new SkinnedGeometryBuilder()

  const axialInfluence = (position: THREE.Vector3): SkinInfluence => {
    if (position.y < 0.82) return blendVertical(position, 0.34, 0.96, 'pelvis', 'spine')
    if (position.y < 1.34) return blendVertical(position, 0.82, 1.34, 'spine', 'chest')
    if (position.y < 1.66) return blendVertical(position, 1.34, 1.66, 'chest', 'neck')
    if (position.y < 1.9) return blendVertical(position, 1.62, 1.9, 'neck', 'head')
    return ['head', 1]
  }

  // One continuous axial surface grows from compact haunches through the
  // abdomen, low shoulder line, neck, cheeks, forehead, and crown.
  addVerticalLoft(builder, [
    { center: new THREE.Vector3(0, 0.22, 0.08), radiusX: 0.27, radiusFront: 0.24, radiusBack: 0.3 },
    { center: new THREE.Vector3(0, 0.42, 0.09), radiusX: 0.43, radiusFront: 0.32, radiusBack: 0.42, phase: 0.05 },
    { center: new THREE.Vector3(0, 0.62, 0.08), radiusX: 0.5, radiusFront: 0.36, radiusBack: 0.46 },
    { center: new THREE.Vector3(0, 0.78, 0.06), radiusX: 0.47, radiusFront: 0.35, radiusBack: 0.44, phase: 0.035 },
    { center: new THREE.Vector3(0, 0.91, 0.03), radiusX: 0.4, radiusFront: 0.33, radiusBack: 0.39, phase: 0.04 },
    { center: new THREE.Vector3(0, 1.1, 0), radiusX: 0.33, radiusFront: 0.3, radiusBack: 0.35 },
    { center: new THREE.Vector3(0, 1.29, -0.02), radiusX: 0.37, radiusFront: 0.32, radiusBack: 0.36, phase: 0.035 },
    { center: new THREE.Vector3(0, 1.47, -0.04), radiusX: 0.36, radiusFront: 0.3, radiusBack: 0.33 },
    { center: new THREE.Vector3(0, 1.59, -0.06), radiusX: 0.26, radiusFront: 0.23, radiusBack: 0.25, phase: 0.04 },
    { center: new THREE.Vector3(0, 1.7, -0.08), radiusX: 0.27, radiusFront: 0.27, radiusBack: 0.27 },
    { center: new THREE.Vector3(0, 1.84, -0.11), radiusX: 0.43, radiusFront: 0.39, radiusBack: 0.37, phase: 0.03 },
    { center: new THREE.Vector3(0, 2.01, -0.12), radiusX: 0.49, radiusFront: 0.45, radiusBack: 0.4 },
    { center: new THREE.Vector3(0, 2.17, -0.09), radiusX: 0.42, radiusFront: 0.38, radiusBack: 0.35, phase: 0.03 },
    { center: new THREE.Vector3(0, 2.28, -0.05), radiusX: 0.29, radiusFront: 0.26, radiusBack: 0.27 },
  ], (position) => {
    if (position.y < 0.82) return BODY.deep
    if (position.y > 1.72) return BODY.head
    if (position.y > 1.38) return BODY.light
    return BODY.base
  }, axialInfluence, 14)

  // A single projected muzzle volume replaces the former pair of floating
  // muzzle spheres and creates one readable feline snout/chin wedge.
  addPathLoft(builder, [
    { center: new THREE.Vector3(0, 1.91, -0.46), radiusA: 0.29, radiusB: 0.2 },
    { center: new THREE.Vector3(0, 1.87, -0.58), radiusA: 0.25, radiusB: 0.16 },
    { center: new THREE.Vector3(0, 1.85, -0.68), radiusA: 0.13, radiusB: 0.095 },
  ], BODY.muzzle, rigid('head'), 10)

  for (const side of [-1, 1] as const) {
    const earBone = side < 0 ? 'earL' : 'earR'
    builder.add(createEarGeometry(side), {
      color: (position) => position.y > 2.46 ? BODY.light : BODY.head,
      influence: (position) => {
        const t = THREE.MathUtils.smoothstep(position.y, 2.13, 2.56)
        return ['head', 1 - t, earBone, t]
      },
    })

    const upper = side < 0 ? 'upperArmL' : 'upperArmR'
    const lower = side < 0 ? 'lowerArmL' : 'lowerArmR'
    const paw = side < 0 ? 'pawL' : 'pawR'
    const armInfluence = (position: THREE.Vector3): SkinInfluence => {
      if (position.y > 1.31) return ['chest', 0.28, upper, 0.72]
      if (position.y > 1.02) return blendVertical(position, 1.02, 1.31, lower, upper)
      return blendVertical(position, 0.62, 1.02, paw, lower)
    }
    addVerticalLoft(builder, [
      { center: new THREE.Vector3(side * 0.37, 1.39, -0.025), radiusX: 0.135, radiusFront: 0.145, radiusBack: 0.16 },
      { center: new THREE.Vector3(side * 0.41, 1.23, -0.02), radiusX: 0.13, radiusFront: 0.13, radiusBack: 0.145, phase: 0.05 },
      { center: new THREE.Vector3(side * 0.43, 1.05, 0.005), radiusX: 0.11, radiusFront: 0.115, radiusBack: 0.125 },
      { center: new THREE.Vector3(side * 0.4, 0.88, -0.045), radiusX: 0.09, radiusFront: 0.1, radiusBack: 0.105, phase: 0.04 },
      { center: new THREE.Vector3(side * 0.36, 0.76, -0.12), radiusX: 0.075, radiusFront: 0.085, radiusBack: 0.09 },
    ], BODY.light, armInfluence, 9)
    addPaw(builder, new THREE.Vector3(side * 0.36, 0.69, -0.2), new THREE.Vector3(0.19, 0.145, 0.28), BODY.paw, paw, false)

    const thigh = side < 0 ? 'thighL' : 'thighR'
    const shin = side < 0 ? 'shinL' : 'shinR'
    const foot = side < 0 ? 'footL' : 'footR'
    const legInfluence = (position: THREE.Vector3): SkinInfluence => {
      if (position.y > 0.56) return ['pelvis', 0.2, thigh, 0.8]
      if (position.y > 0.02) return blendVertical(position, 0.02, 0.56, shin, thigh)
      return blendVertical(position, -0.64, 0.02, foot, shin)
    }
    addVerticalLoft(builder, [
      { center: new THREE.Vector3(side * 0.29, 0.66, 0.07), radiusX: 0.22, radiusFront: 0.2, radiusBack: 0.26 },
      { center: new THREE.Vector3(side * 0.4, 0.44, 0.04), radiusX: 0.19, radiusFront: 0.18, radiusBack: 0.21, phase: 0.04 },
      { center: new THREE.Vector3(side * 0.44, 0.18, -0.11), radiusX: 0.15, radiusFront: 0.15, radiusBack: 0.16 },
      { center: new THREE.Vector3(side * 0.35, -0.09, 0.14), radiusX: 0.12, radiusFront: 0.115, radiusBack: 0.145, phase: 0.04 },
      { center: new THREE.Vector3(side * 0.3, -0.39, 0.19), radiusX: 0.1, radiusFront: 0.1, radiusBack: 0.12 },
      { center: new THREE.Vector3(side * 0.29, -0.63, -0.015), radiusX: 0.078, radiusFront: 0.085, radiusBack: 0.09, phase: 0.035 },
    ], (position) => position.y > 0.36 ? BODY.base : BODY.light, legInfluence, 10)
    addPaw(builder, new THREE.Vector3(side * 0.29, -0.78, -0.24), new THREE.Vector3(0.285, 0.18, 0.4), BODY.paw, foot, true)
  }

  const tailInfluence = (position: THREE.Vector3): SkinInfluence => {
    const t = THREE.MathUtils.clamp((position.x - 0.21) / 0.86, 0, 1)
    if (t < 0.48) return ['tailBase', 1 - t / 0.48, 'tailMid', t / 0.48]
    const local = (t - 0.48) / 0.52
    return ['tailMid', 1 - local, 'tailTip', local]
  }
  addPathLoft(builder, [
    { center: new THREE.Vector3(0.2, 0.72, 0.25), radiusA: 0.135, radiusB: 0.125 },
    { center: new THREE.Vector3(0.35, 0.66, 0.34), radiusA: 0.128, radiusB: 0.118 },
    { center: new THREE.Vector3(0.53, 0.56, 0.45), radiusA: 0.116, radiusB: 0.105 },
    { center: new THREE.Vector3(0.7, 0.44, 0.54), radiusA: 0.1, radiusB: 0.09 },
    { center: new THREE.Vector3(0.84, 0.35, 0.58), radiusA: 0.084, radiusB: 0.074 },
    { center: new THREE.Vector3(0.98, 0.36, 0.55), radiusA: 0.063, radiusB: 0.055 },
    { center: new THREE.Vector3(1.08, 0.43, 0.48), radiusA: 0.025, radiusB: 0.022 },
  ], (position) => position.x > 0.82 ? BODY.light : position.x > 0.52 ? BODY.tail : BODY.base, tailInfluence, 8)

  return builder.build('ThreadCat_Body_Geometry')
}

function visualTier(depths: Readonly<Partial<Record<MutationId, number>>>, id: MutationId) {
  const raw = depths[id]
  const finite = typeof raw === 'number' && Number.isFinite(raw) ? raw : 1
  return THREE.MathUtils.clamp(Math.max(1, finite), 1, 5)
}

function buildAccentGeometry(
  mutationIds: readonly MutationId[],
  mutationDepths: Readonly<Partial<Record<MutationId, number>>>,
) {
  const builder = new SkinnedGeometryBuilder()
  const unlocked = new Set(mutationIds)
  const visible = (id: MutationId) => unlocked.has(id)
  const alienEyes = unlocked.has('alien-eyes')
  const alienTier = alienEyes ? visualTier(mutationDepths, 'alien-eyes') : 0
  const echoTier = unlocked.has('echo-core') ? visualTier(mutationDepths, 'echo-core') : 0

  for (const side of [-1, 1] as const) {
    const eyeRotation = new THREE.Euler(0, 0, side * 0.11)
    builder.add(createAlmondGeometry(0.127, 0.064, 0.018), {
      color: ACCENT.eye,
      influence: rigid('head'),
      matrix: matrixAt(new THREE.Vector3(side * 0.205, 2.02, -0.592), new THREE.Vector3(1, 1, 1), eyeRotation),
    })
    builder.add(createAlmondGeometry(0.038 + alienTier * 0.005, 0.051 + alienTier * 0.004, 0.012), {
      color: alienEyes ? ACCENT.violet : ACCENT.cyan,
      influence: rigid('head'),
      matrix: matrixAt(new THREE.Vector3(side * 0.205, 2.018, -0.604), new THREE.Vector3(1, 1, 1), eyeRotation),
    })
    builder.add(createAlmondGeometry(0.009 + alienTier * 0.001, 0.037 + alienTier * 0.0025, 0.008), {
      color: ACCENT.ink,
      influence: rigid('head'),
      matrix: matrixAt(new THREE.Vector3(side * 0.205, 2.018, -0.614), new THREE.Vector3(1, 1, 1), eyeRotation),
    })
    if (alienEyes) {
      const temple = new THREE.TetrahedronGeometry(1, 0)
      builder.add(temple, {
        color: ACCENT.violet,
        influence: rigid(side < 0 ? 'earL' : 'earR'),
        matrix: matrixAt(
          new THREE.Vector3(side * 0.38, 2.35, -0.17),
          new THREE.Vector3(0.038 + alienTier * 0.004, 0.095 + alienTier * 0.006, 0.018),
          new THREE.Euler(0.04, 0, side * -0.18),
        ),
      })
    }
  }
  const nose = new THREE.TetrahedronGeometry(1, 0)
  builder.add(nose, {
    color: ACCENT.warm,
    influence: rigid('head'),
    matrix: matrixAt(new THREE.Vector3(0, 1.865, -0.735), new THREE.Vector3(0.068, 0.052, 0.045), new THREE.Euler(0.2, 0, Math.PI / 4)),
  })

  const coreSocket = new THREE.CylinderGeometry(1, 1, 1, 8, 1, false)
  builder.add(coreSocket, {
    color: BODY.shadow,
    influence: rigid('chest'),
    matrix: matrixAt(
      new THREE.Vector3(0, 1.24, 0.345),
      new THREE.Vector3(0.19 + echoTier * 0.006, 0.036, 0.19 + echoTier * 0.006),
      new THREE.Euler(Math.PI / 2, 0, Math.PI / 8),
    ),
  })
  const core = new THREE.IcosahedronGeometry(1, 1)
  builder.add(core, {
    color: unlocked.has('echo-core') ? ACCENT.cyanBright : ACCENT.cyan,
    influence: rigid('chest'),
    matrix: matrixAt(
      new THREE.Vector3(0, 1.24, 0.378),
      new THREE.Vector3(0.105 + echoTier * 0.008, 0.12 + echoTier * 0.009, 0.04 + echoTier * 0.002),
      new THREE.Euler(0, 0, Math.PI / 4),
    ),
  })

  const ribbonInfluence = (position: THREE.Vector3): SkinInfluence => {
    const t = THREE.MathUtils.clamp((-position.x - 0.3) / 0.68, 0, 1)
    if (t < 0.48) return ['ribbonBase', 1 - t / 0.48, 'ribbonMid', t / 0.48]
    const local = (t - 0.48) / 0.52
    return ['ribbonMid', 1 - local, 'ribbonTip', local]
  }
  addPathLoft(builder, [
    { center: new THREE.Vector3(-0.31, 1.52, 0.31), radiusA: 0.074, radiusB: 0.03 },
    { center: new THREE.Vector3(-0.43, 1.34, 0.42), radiusA: 0.07, radiusB: 0.028 },
    { center: new THREE.Vector3(-0.54, 1.14, 0.53), radiusA: 0.061, radiusB: 0.025 },
    { center: new THREE.Vector3(-0.7, 0.92, 0.64), radiusA: 0.052, radiusB: 0.022 },
    { center: new THREE.Vector3(-0.84, 0.76, 0.72), radiusA: 0.038, radiusB: 0.017 },
    { center: new THREE.Vector3(-0.96, 0.67, 0.78), radiusA: 0.014, radiusB: 0.009 },
  ], (position) => position.x < -0.74 ? ACCENT.amber : ACCENT.warm, ribbonInfluence, 7)

  if (visible('cat-scratch')) {
    const tier = visualTier(mutationDepths, 'cat-scratch')
    const count = 2 + tier
    for (let index = 0; index < count; index += 1) {
      addBox(
        builder,
        new THREE.Vector3(0.2 + (index % 3) * 0.045, 1.38 - index * 0.061, 0.338 + (index % 2) * 0.006),
        new THREE.Vector3(0.018 + tier * 0.003, 0.15 + tier * 0.018 + index * 0.006, 0.014),
        new THREE.Euler(0.12, 0.18, -0.52 + (index % 2) * 0.13),
        ACCENT.amber,
        'chest',
      )
    }
  }

  if (visible('reply-burn')) {
    const tier = visualTier(mutationDepths, 'reply-burn')
    const count = 1 + tier
    for (let index = 0; index < count; index += 1) {
      addBox(
        builder,
        new THREE.Vector3(-0.31 + (index % 3) * 0.06, 1.4 - index * 0.075, 0.333 + (index % 2) * 0.006),
        new THREE.Vector3(0.15 + tier * 0.014 + index * 0.014, 0.019 + tier * 0.002, 0.014),
        new THREE.Euler(0.08, -0.16, index % 2 ? -0.5 : 0.46),
        ACCENT.red,
        'chest',
      )
    }
  }

  if (visible('thread-fracture')) {
    const tier = visualTier(mutationDepths, 'thread-fracture')
    const segments = [
      [new THREE.Vector3(0.1, 1.31, 0.348), -0.5],
      [new THREE.Vector3(0.17, 1.13, 0.342), 0.62],
      [new THREE.Vector3(0.12, 0.97, 0.346), -0.38],
      [new THREE.Vector3(0.24, 1.19, 0.33), 1.02],
      [new THREE.Vector3(0.04, 1.08, 0.345), -1.04],
      [new THREE.Vector3(0.2, 0.88, 0.365), 0.54],
    ] as const
    segments.slice(0, Math.min(segments.length, 1 + tier)).forEach(([position, angle], index) => {
      addBox(builder, position, new THREE.Vector3(0.17 - index * 0.01, 0.021, 0.014), new THREE.Euler(0, 0, angle), ACCENT.red, index > 1 ? 'spine' : 'chest')
    })
  }

  if (visible('echo-core')) {
    const tier = visualTier(mutationDepths, 'echo-core')
    for (let index = 0; index < 2 + tier; index += 1) {
      const angle = index * (Math.PI * 2 / (2 + tier))
      const shard = new THREE.OctahedronGeometry(1, 0)
      builder.add(shard, {
        color: ACCENT.cyanBright,
        influence: rigid('chest'),
        matrix: matrixAt(
          new THREE.Vector3(Math.cos(angle) * (0.17 + tier * 0.009), 1.24 + Math.sin(angle) * (0.19 + tier * 0.01), 0.37),
          new THREE.Vector3(0.025 + tier * 0.002, 0.05 + tier * 0.004, 0.018),
          new THREE.Euler(0, 0, angle),
        ),
      })
    }
  }

  if (visible('wholesome-halo')) {
    const tier = visualTier(mutationDepths, 'wholesome-halo')
    const halo = new THREE.TorusGeometry(0.34 + tier * 0.01, 0.018 + tier * 0.0012, 5, 24 + tier * 2, Math.PI * (1.16 + tier * 0.12))
    builder.add(halo, {
      color: ACCENT.gold,
      influence: rigid('head'),
      matrix: matrixAt(new THREE.Vector3(0, 2.57, -0.04), new THREE.Vector3(1, 1, 1), new THREE.Euler(Math.PI / 2.45, 0.08, 0.12)),
    })
  }

  return builder.build('ThreadCat_Accent_Geometry')
}

function createBones() {
  const bones = Object.fromEntries(THREAD_CAT_BONE_NAMES.map((name) => {
    const bone = new THREE.Bone()
    bone.name = `ThreadCat_${name}`
    return [name, bone]
  })) as ThreadCatBones

  bones.pelvis.position.set(0, 0.7, 0)
  bones.spine.position.set(0, 0.28, 0)
  bones.chest.position.set(0, 0.36, -0.02)
  bones.neck.position.set(0, 0.31, -0.01)
  bones.head.position.set(0, 0.3, -0.05)
  bones.earL.position.set(-0.33, 0.37, 0.02)
  bones.earR.position.set(0.33, 0.37, 0.02)
  bones.upperArmL.position.set(-0.5, 0.14, 0)
  bones.lowerArmL.position.set(0, -0.43, 0.025)
  bones.pawL.position.set(0, -0.4, -0.04)
  bones.upperArmR.position.set(0.5, 0.14, 0)
  bones.lowerArmR.position.set(0, -0.43, 0.025)
  bones.pawR.position.set(0, -0.4, -0.04)
  bones.thighL.position.set(-0.26, -0.04, 0.015)
  bones.shinL.position.set(0, -0.68, 0.03)
  bones.footL.position.set(0, -0.62, -0.1)
  bones.thighR.position.set(0.26, -0.04, 0.015)
  bones.shinR.position.set(0, -0.68, 0.03)
  bones.footR.position.set(0, -0.62, -0.1)
  bones.tailBase.position.set(0.23, 0.03, 0.27)
  bones.tailMid.position.set(0.33, -0.18, 0.19)
  bones.tailTip.position.set(0.28, -0.2, 0.12)
  bones.ribbonBase.position.set(-0.34, 0.19, 0.36)
  bones.ribbonMid.position.set(-0.18, -0.36, 0.18)
  bones.ribbonTip.position.set(-0.24, -0.34, 0.18)

  bones.root.add(bones.pelvis)
  bones.pelvis.add(bones.spine, bones.thighL, bones.thighR, bones.tailBase)
  bones.spine.add(bones.chest)
  bones.chest.add(bones.neck, bones.upperArmL, bones.upperArmR, bones.ribbonBase)
  bones.neck.add(bones.head)
  bones.head.add(bones.earL, bones.earR)
  bones.upperArmL.add(bones.lowerArmL)
  bones.lowerArmL.add(bones.pawL)
  bones.upperArmR.add(bones.lowerArmR)
  bones.lowerArmR.add(bones.pawR)
  bones.thighL.add(bones.shinL)
  bones.shinL.add(bones.footL)
  bones.thighR.add(bones.shinR)
  bones.shinR.add(bones.footR)
  bones.tailBase.add(bones.tailMid)
  bones.tailMid.add(bones.tailTip)
  bones.ribbonBase.add(bones.ribbonMid)
  bones.ribbonMid.add(bones.ribbonTip)
  bones.root.updateMatrixWorld(true)
  return bones
}

export function createThreadCatGeometry(
  mutationIds: readonly MutationId[] = [],
  mutationDepths: Readonly<Partial<Record<MutationId, number>>> = {},
): ThreadCatGeometrySet {
  const body = buildBodyGeometry()
  const accents = buildAccentGeometry(mutationIds, mutationDepths)
  return {
    body,
    accents,
    bodyTriangles: body.getAttribute('position').count / 3,
    accentTriangles: accents.getAttribute('position').count / 3,
  }
}

export function createThreadCatRig(
  bodyMaterial: THREE.Material,
  accentMaterial: THREE.Material,
  mutationIds: readonly MutationId[] = [],
  mutationDepths: Readonly<Partial<Record<MutationId, number>>> = {},
): ThreadCatRig {
  const bones = createBones()
  const skeleton = new THREE.Skeleton(THREAD_CAT_BONE_NAMES.map((name) => bones[name]))
  skeleton.calculateInverses()
  const geometry = createThreadCatGeometry(mutationIds, mutationDepths)
  const bodyMesh = new THREE.SkinnedMesh(geometry.body, bodyMaterial)
  const accentMesh = new THREE.SkinnedMesh(geometry.accents, accentMaterial)
  const scene = new THREE.Group()
  scene.name = 'ThreadCat_Armature'
  bodyMesh.name = 'ThreadCat_Body'
  accentMesh.name = 'ThreadCat_Accents'
  bodyMesh.castShadow = true
  bodyMesh.receiveShadow = true
  bodyMesh.frustumCulled = false
  accentMesh.frustumCulled = false
  scene.add(bodyMesh, accentMesh, bones.root)
  scene.updateMatrixWorld(true)
  bodyMesh.bind(skeleton)
  accentMesh.bind(skeleton)
  scene.userData.threadCatStats = {
    bodyTriangles: geometry.bodyTriangles,
    accentTriangles: geometry.accentTriangles,
    totalTriangles: geometry.bodyTriangles + geometry.accentTriangles,
    meshCount: 2,
    materialCount: 2,
    boneCount: skeleton.bones.length,
  }
  return {
    scene,
    bones,
    skeleton,
    bodyMesh,
    accentMesh,
    bodyTriangles: geometry.bodyTriangles,
    accentTriangles: geometry.accentTriangles,
  }
}

export function disposeThreadCatRig(rig: ThreadCatRig) {
  rig.bodyMesh.geometry.dispose()
  rig.accentMesh.geometry.dispose()
  rig.skeleton.dispose()
  rig.scene.clear()
}
