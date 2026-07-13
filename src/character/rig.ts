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
  color: ColorValue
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
    const color = new THREE.Color(options.color)
    const position = new THREE.Vector3()
    const normal = new THREE.Vector3()

    for (let index = 0; index < positionAttribute.count; index += 1) {
      position.fromBufferAttribute(positionAttribute, index).applyMatrix4(transform)
      normal.fromBufferAttribute(normalAttribute, index).applyMatrix3(normalTransform).normalize()
      this.positions.push(position.x, position.y, position.z)
      this.normals.push(normal.x, normal.y, normal.z)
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

function influenceBetween(
  start: THREE.Vector3,
  end: THREE.Vector3,
  startBone: ThreadCatBoneName,
  endBone: ThreadCatBoneName,
) {
  const direction = end.clone().sub(start)
  const lengthSq = direction.lengthSq()
  return (position: THREE.Vector3): SkinInfluence => {
    const t = THREE.MathUtils.clamp(position.clone().sub(start).dot(direction) / lengthSq, 0, 1)
    const eased = t * t * (3 - 2 * t)
    return [startBone, 1 - eased, endBone, eased]
  }
}

function rigid(bone: ThreadCatBoneName) {
  return (): SkinInfluence => [bone, 1]
}

function matrixAt(position: THREE.Vector3, scale: THREE.Vector3, rotation = new THREE.Euler()) {
  return new THREE.Matrix4().compose(position, new THREE.Quaternion().setFromEuler(rotation), scale)
}

function addEllipsoid(
  builder: SkinnedGeometryBuilder,
  center: THREE.Vector3,
  scale: THREE.Vector3,
  detail: number,
  color: ColorValue,
  influence: GeometryPartOptions['influence'],
  deform?: (position: THREE.Vector3) => void,
) {
  const geometry = new THREE.IcosahedronGeometry(1, detail)
  const attribute = geometry.getAttribute('position')
  if (deform) {
    const vertex = new THREE.Vector3()
    for (let index = 0; index < attribute.count; index += 1) {
      vertex.fromBufferAttribute(attribute, index)
      deform(vertex)
      attribute.setXYZ(index, vertex.x, vertex.y, vertex.z)
    }
    attribute.needsUpdate = true
    geometry.computeVertexNormals()
  }
  builder.add(geometry, { color, influence, matrix: matrixAt(center, scale) })
}

function addTube(
  builder: SkinnedGeometryBuilder,
  start: THREE.Vector3,
  end: THREE.Vector3,
  startRadius: number,
  endRadius: number,
  color: ColorValue,
  startBone: ThreadCatBoneName,
  endBone: ThreadCatBoneName,
  radialSegments = 14,
  heightSegments = 12,
) {
  const direction = end.clone().sub(start)
  const midpoint = start.clone().add(end).multiplyScalar(0.5)
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize())
  const matrix = new THREE.Matrix4().compose(midpoint, quaternion, new THREE.Vector3(1, 1, 1))
  const geometry = new THREE.CylinderGeometry(endRadius, startRadius, direction.length(), radialSegments, heightSegments, false)
  builder.add(geometry, {
    color,
    influence: influenceBetween(start, end, startBone, endBone),
    matrix,
  })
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
  deep: '#1a2039',
  base: '#252d4b',
  light: '#34405e',
  muzzle: '#3e4964',
  paw: '#3a4764',
  tail: '#2c3856',
}

const ACCENT = {
  cyan: '#74e9f2',
  cyanBright: '#c6ffff',
  eyeCyan: '#57b8c4',
  violet: '#c78afa',
  warm: '#b95a4e',
  amber: '#efaa56',
  red: '#e4526e',
  gold: '#f1d982',
}

function buildBodyGeometry() {
  const builder = new SkinnedGeometryBuilder()

  addEllipsoid(builder, new THREE.Vector3(0, 0.7, 0.03), new THREE.Vector3(0.47, 0.34, 0.4), 2, BODY.deep, influenceBetween(
    new THREE.Vector3(0, 0.42, 0), new THREE.Vector3(0, 1.02, 0), 'pelvis', 'spine',
  ))
  addEllipsoid(builder, new THREE.Vector3(0, 1.02, 0), new THREE.Vector3(0.42, 0.46, 0.36), 2, BODY.base, influenceBetween(
    new THREE.Vector3(0, 0.72, 0), new THREE.Vector3(0, 1.34, 0), 'spine', 'chest',
  ), (vertex) => {
    if (vertex.y < -0.2) vertex.x *= 0.88
  })
  addEllipsoid(builder, new THREE.Vector3(0, 1.34, -0.015), new THREE.Vector3(0.59, 0.47, 0.43), 3, BODY.base, influenceBetween(
    new THREE.Vector3(0, 1.05, 0), new THREE.Vector3(0, 1.66, -0.02), 'spine', 'chest',
  ), (vertex) => {
    if (vertex.y < -0.15) vertex.x *= 0.88
    if (vertex.y > 0.3) vertex.x *= 1.08
  })
  addTube(builder, new THREE.Vector3(0, 1.48, -0.02), new THREE.Vector3(0, 1.74, -0.06), 0.24, 0.21, BODY.base, 'chest', 'neck', 14, 10)

  addEllipsoid(builder, new THREE.Vector3(0, 1.98, -0.1), new THREE.Vector3(0.57, 0.48, 0.52), 3, BODY.light, rigid('head'), (vertex) => {
    if (vertex.y < -0.08) vertex.x *= 0.84
    if (vertex.z < -0.05) vertex.z *= 0.86
    if (vertex.y > 0.25) vertex.x *= 0.94
  })
  addEllipsoid(builder, new THREE.Vector3(0, 1.83, -0.5), new THREE.Vector3(0.31, 0.18, 0.24), 2, BODY.muzzle, rigid('head'), (vertex) => {
    if (vertex.y > 0) vertex.x *= 0.9
  })

  for (const side of [-1, 1] as const) {
    const ear = new THREE.ConeGeometry(0.24, 0.57, 3, 4, false)
    const rotation = new THREE.Euler(-0.03, 0, side * -0.12)
    builder.add(ear, {
      color: BODY.light,
      influence: rigid(side < 0 ? 'earL' : 'earR'),
      matrix: matrixAt(new THREE.Vector3(side * 0.33, 2.35, -0.08), new THREE.Vector3(1, 1, 0.82), rotation),
    })
    addEllipsoid(builder, new THREE.Vector3(side * 0.49, 1.44, -0.01), new THREE.Vector3(0.24, 0.23, 0.27), 2, BODY.light, rigid('chest'))
  }

  const armSegments = [
    { side: -1 as const, upper: 'upperArmL' as const, lower: 'lowerArmL' as const, paw: 'pawL' as const },
    { side: 1 as const, upper: 'upperArmR' as const, lower: 'lowerArmR' as const, paw: 'pawR' as const },
  ]
  armSegments.forEach(({ side, upper, lower, paw }) => {
    const shoulder = new THREE.Vector3(side * 0.5, 1.47, 0)
    const elbow = new THREE.Vector3(side * 0.53, 1.04, 0.025)
    const wrist = new THREE.Vector3(side * 0.48, 0.65, -0.035)
    addTube(builder, shoulder, elbow, 0.17, 0.135, BODY.light, upper, lower)
    addTube(builder, elbow, wrist, 0.14, 0.105, BODY.base, lower, paw)
    addEllipsoid(builder, new THREE.Vector3(side * 0.47, 0.57, -0.12), new THREE.Vector3(0.19, 0.15, 0.25), 2, BODY.paw, rigid(paw), (vertex) => {
      if (vertex.z < 0) vertex.z *= 1.12
    })
  })

  const legSegments = [
    { side: -1 as const, thigh: 'thighL' as const, shin: 'shinL' as const, foot: 'footL' as const },
    { side: 1 as const, thigh: 'thighR' as const, shin: 'shinR' as const, foot: 'footR' as const },
  ]
  legSegments.forEach(({ side, thigh, shin, foot }) => {
    const hip = new THREE.Vector3(side * 0.26, 0.67, 0.015)
    const knee = new THREE.Vector3(side * 0.27, -0.01, 0.045)
    const ankle = new THREE.Vector3(side * 0.26, -0.64, -0.055)
    addTube(builder, hip, knee, 0.215, 0.16, BODY.base, thigh, shin, 16, 14)
    addTube(builder, knee, ankle, 0.165, 0.12, BODY.light, shin, foot, 16, 14)
    addEllipsoid(builder, new THREE.Vector3(side * 0.26, -0.76, -0.23), new THREE.Vector3(0.27, 0.18, 0.47), 2, BODY.paw, rigid(foot), (vertex) => {
      if (vertex.z < 0) vertex.z *= 1.14
      if (vertex.y > 0.15) vertex.y *= 0.8
    })
  })

  const tailStart = new THREE.Vector3(0.23, 0.73, 0.27)
  const tailMid = new THREE.Vector3(0.56, 0.55, 0.46)
  const tailTip = new THREE.Vector3(0.84, 0.35, 0.58)
  const tailEnd = new THREE.Vector3(1.08, 0.42, 0.49)
  addTube(builder, tailStart, tailMid, 0.14, 0.12, BODY.base, 'tailBase', 'tailMid', 14, 12)
  addTube(builder, tailMid, tailTip, 0.12, 0.09, BODY.tail, 'tailMid', 'tailTip', 14, 12)
  addTube(builder, tailTip, tailEnd, 0.09, 0.045, BODY.light, 'tailTip', 'tailTip', 14, 12)

  return builder.build('ThreadCat_Body_Geometry')
}

function visualTier(depths: Readonly<Partial<Record<MutationId, number>>>, id: MutationId) {
  return THREE.MathUtils.clamp(Math.max(1, depths[id] ?? 1), 1, 5)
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
    const socket = new THREE.OctahedronGeometry(1, 0)
    builder.add(socket, {
      color: BODY.deep,
      influence: rigid('head'),
      matrix: matrixAt(
        new THREE.Vector3(side * 0.205, 2.02, -0.568),
        new THREE.Vector3(0.122, 0.052, 0.024),
        new THREE.Euler(0, 0, side * 0.12),
      ),
    })
    const eye = new THREE.OctahedronGeometry(1, 0)
    builder.add(eye, {
      color: alienEyes ? ACCENT.violet : ACCENT.eyeCyan,
      influence: rigid('head'),
      matrix: matrixAt(
        new THREE.Vector3(side * 0.205, 2.02, -0.591),
        new THREE.Vector3(0.068 + alienTier * 0.004, 0.022 + alienTier * 0.001, 0.011),
        new THREE.Euler(0, 0, side * 0.12),
      ),
    })
    if (alienEyes) {
      addBox(
        builder,
        new THREE.Vector3(side * 0.205, 2.13 + alienTier * 0.002, -0.555),
        new THREE.Vector3(0.13 + alienTier * 0.006, 0.018 + alienTier * 0.001, 0.018),
        new THREE.Euler(0, 0, side * 0.2),
        ACCENT.violet,
        'head',
      )
      addBox(
        builder,
        new THREE.Vector3(side * 0.33, 2.4, 0.015),
        new THREE.Vector3(0.032 + alienTier * 0.003, 0.08 + alienTier * 0.004, 0.02),
        new THREE.Euler(0.05, 0, side * -0.16),
        ACCENT.violet,
        side < 0 ? 'earL' : 'earR',
      )
    }
  }
  const nose = new THREE.TetrahedronGeometry(1, 0)
  builder.add(nose, {
    color: ACCENT.warm,
    influence: rigid('head'),
    matrix: matrixAt(new THREE.Vector3(0, 1.84, -0.72), new THREE.Vector3(0.075, 0.06, 0.065), new THREE.Euler(0.2, 0, 0)),
  })

  const core = new THREE.IcosahedronGeometry(1, 2)
  builder.add(core, {
    color: unlocked.has('echo-core') ? ACCENT.cyanBright : ACCENT.cyan,
    influence: rigid('chest'),
    matrix: matrixAt(
      new THREE.Vector3(0, 1.24, 0.43),
      new THREE.Vector3(0.145 + echoTier * 0.008, 0.16 + echoTier * 0.01, 0.075 + echoTier * 0.003),
      new THREE.Euler(0, 0, Math.PI / 4),
    ),
  })
  for (let index = 0; index < 4; index += 1) {
    const angle = index * Math.PI * 0.5 + Math.PI * 0.25
    addBox(
      builder,
      new THREE.Vector3(Math.cos(angle) * 0.19, 1.24 + Math.sin(angle) * 0.21, 0.405),
      new THREE.Vector3(0.055, 0.14, 0.055),
      new THREE.Euler(0, 0, angle),
      BODY.muzzle,
      'chest',
    )
  }

  const ribbonStart = new THREE.Vector3(-0.34, 1.53, 0.34)
  const ribbonMid = new THREE.Vector3(-0.52, 1.17, 0.52)
  const ribbonTip = new THREE.Vector3(-0.76, 0.83, 0.7)
  const ribbonEnd = new THREE.Vector3(-0.96, 0.67, 0.78)
  addTube(builder, ribbonStart, ribbonMid, 0.072, 0.06, ACCENT.warm, 'ribbonBase', 'ribbonMid', 10, 10)
  addTube(builder, ribbonMid, ribbonTip, 0.06, 0.045, ACCENT.warm, 'ribbonMid', 'ribbonTip', 10, 10)
  addTube(builder, ribbonTip, ribbonEnd, 0.045, 0.018, ACCENT.amber, 'ribbonTip', 'ribbonTip', 10, 10)

  if (visible('cat-scratch')) {
    const tier = visualTier(mutationDepths, 'cat-scratch')
    const count = 2 + tier
    for (let index = 0; index < count; index += 1) {
      addBox(
        builder,
        new THREE.Vector3(0.27 + (index % 3) * 0.055, 1.44 - index * 0.075, 0.405 + (index % 2) * 0.008),
        new THREE.Vector3(0.026 + tier * 0.004, 0.22 + tier * 0.025 + index * 0.008, 0.024),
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
        new THREE.Vector3(-0.4 + (index % 3) * 0.075, 1.46 - index * 0.095, 0.385 + (index % 2) * 0.01),
        new THREE.Vector3(0.2 + tier * 0.018 + index * 0.018, 0.028 + tier * 0.003, 0.026),
        new THREE.Euler(0.08, -0.16, index % 2 ? -0.5 : 0.46),
        ACCENT.red,
        'chest',
      )
    }
  }

  if (visible('thread-fracture')) {
    const tier = visualTier(mutationDepths, 'thread-fracture')
    const segments = [
      [new THREE.Vector3(0.12, 1.31, 0.425), -0.5],
      [new THREE.Vector3(0.2, 1.12, 0.39), 0.62],
      [new THREE.Vector3(0.14, 0.94, 0.35), -0.38],
      [new THREE.Vector3(0.29, 1.18, 0.37), 1.02],
      [new THREE.Vector3(0.05, 1.08, 0.36), -1.04],
      [new THREE.Vector3(0.24, 0.87, 0.33), 0.54],
    ] as const
    segments.slice(0, Math.min(segments.length, 1 + tier)).forEach(([position, angle], index) => {
      addBox(builder, position, new THREE.Vector3(0.22 - index * 0.014, 0.03, 0.025), new THREE.Euler(0, 0, angle), ACCENT.red, index > 1 ? 'spine' : 'chest')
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
          new THREE.Vector3(Math.cos(angle) * (0.24 + tier * 0.012), 1.24 + Math.sin(angle) * (0.26 + tier * 0.014), 0.4),
          new THREE.Vector3(0.04 + tier * 0.003, 0.075 + tier * 0.006, 0.032),
          new THREE.Euler(0, 0, angle),
        ),
      })
    }
  }

  if (visible('wholesome-halo')) {
    const tier = visualTier(mutationDepths, 'wholesome-halo')
    const halo = new THREE.TorusGeometry(0.38 + tier * 0.012, 0.024 + tier * 0.0015, 5, 28 + tier * 2, Math.PI * (1.16 + tier * 0.12))
    builder.add(halo, {
      color: ACCENT.gold,
      influence: rigid('head'),
      matrix: matrixAt(new THREE.Vector3(0, 2.55, -0.02), new THREE.Vector3(1, 1, 1), new THREE.Euler(Math.PI / 2.45, 0.08, 0.12)),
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
