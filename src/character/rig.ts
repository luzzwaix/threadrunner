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
  // Cool indigo tunnel creature — lifted mid-tones so limbs separate from the road,
  // with darker recesses for faceted silhouette contrast at gameplay distance.
  deep: '#161d34',
  base: '#2c3658',
  light: '#44527a',
  muzzle: '#52648a',
  cheek: '#384766',
  paw: '#5a6a8e',
  pad: '#24304c',
  tail: '#33415f',
}

const ACCENT = {
  cyan: '#74e9f2',
  cyanBright: '#c6ffff',
  violet: '#c78afa',
  warm: '#b95a4e',
  amber: '#efaa56',
  red: '#e4526e',
  gold: '#f1d982',
}

/**
 * Compact athletic Thread Cat body.
 * Goals from gameplay camera: connected feline silhouette, readable paws/head,
 * stocky limbs (no spider tubes), restrained ribbon, grounded feet.
 * Bone names and bind hierarchy stay fixed — only mesh volume and placement change.
 */
function buildBodyGeometry() {
  const builder = new SkinnedGeometryBuilder()

  // Pelvis / haunches — wide athletic base that carries the rear silhouette.
  addEllipsoid(builder, new THREE.Vector3(0, 0.68, 0.04), new THREE.Vector3(0.56, 0.38, 0.46), 2, BODY.deep, influenceBetween(
    new THREE.Vector3(0, 0.4, 0), new THREE.Vector3(0, 0.98, 0), 'pelvis', 'spine',
  ), (vertex) => {
    if (vertex.y < -0.15) vertex.x *= 1.08
    if (vertex.z > 0.2) vertex.z *= 1.1
  })
  // Lower abdomen bridge — kills the disconnected chest/hip gap.
  addEllipsoid(builder, new THREE.Vector3(0, 0.96, 0.01), new THREE.Vector3(0.48, 0.36, 0.4), 2, BODY.base, influenceBetween(
    new THREE.Vector3(0, 0.7, 0), new THREE.Vector3(0, 1.28, 0), 'pelvis', 'spine',
  ), (vertex) => {
    if (vertex.y < -0.2) vertex.x *= 0.92
  })
  // Chest barrel — strong forward volume without becoming a sphere.
  addEllipsoid(builder, new THREE.Vector3(0, 1.3, -0.02), new THREE.Vector3(0.62, 0.5, 0.48), 3, BODY.base, influenceBetween(
    new THREE.Vector3(0, 1.02, 0), new THREE.Vector3(0, 1.62, -0.02), 'spine', 'chest',
  ), (vertex) => {
    if (vertex.y < -0.2) vertex.x *= 0.9
    if (vertex.y > 0.25) vertex.x *= 1.06
    if (vertex.z < -0.15) vertex.z *= 1.08
  })
  // Thick neck collar so head never floats off the torso.
  addTube(builder, new THREE.Vector3(0, 1.46, -0.03), new THREE.Vector3(0, 1.78, -0.08), 0.28, 0.24, BODY.base, 'chest', 'neck', 14, 10)
  addEllipsoid(builder, new THREE.Vector3(0, 1.66, -0.05), new THREE.Vector3(0.3, 0.2, 0.28), 2, BODY.light, influenceBetween(
    new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(0, 1.86, -0.06), 'neck', 'head',
  ))

  // Head — compact feline, slightly larger face plane for rear/side readability.
  addEllipsoid(builder, new THREE.Vector3(0, 1.96, -0.12), new THREE.Vector3(0.54, 0.46, 0.5), 3, BODY.light, rigid('head'), (vertex) => {
    if (vertex.y < -0.12) vertex.x *= 0.86
    if (vertex.z < -0.08) vertex.z *= 0.9
    if (vertex.y > 0.22) vertex.x *= 0.92
  })
  // Cheeks for muzzle transition.
  for (const side of [-1, 1] as const) {
    addEllipsoid(builder, new THREE.Vector3(side * 0.28, 1.88, -0.34), new THREE.Vector3(0.16, 0.14, 0.18), 1, BODY.cheek, rigid('head'))
  }
  // Muzzle block — longer + thicker so it survives gameplay distance.
  addEllipsoid(builder, new THREE.Vector3(0, 1.82, -0.52), new THREE.Vector3(0.34, 0.2, 0.28), 2, BODY.muzzle, rigid('head'), (vertex) => {
    if (vertex.y > 0.1) vertex.x *= 0.88
    if (vertex.z > 0.15) vertex.z *= 0.7
  })
  // Brow ridge for face plane contrast.
  addBox(builder, new THREE.Vector3(0, 2.08, -0.48), new THREE.Vector3(0.42, 0.07, 0.12), new THREE.Euler(0.18, 0, 0), BODY.deep, 'head', 1)

  for (const side of [-1, 1] as const) {
    // Triangular ears — slightly wider base, less needle-like.
    const ear = new THREE.ConeGeometry(0.26, 0.5, 3, 3, false)
    const rotation = new THREE.Euler(-0.08, side * 0.08, side * -0.16)
    builder.add(ear, {
      color: BODY.light,
      influence: rigid(side < 0 ? 'earL' : 'earR'),
      matrix: matrixAt(new THREE.Vector3(side * 0.32, 2.32, -0.1), new THREE.Vector3(1.05, 1, 0.78), rotation),
    })
    // Inner ear accent volume (body mesh, not glow).
    addEllipsoid(builder, new THREE.Vector3(side * 0.32, 2.24, -0.14), new THREE.Vector3(0.08, 0.14, 0.06), 1, BODY.muzzle, rigid(side < 0 ? 'earL' : 'earR'))
    // Deltoid / shoulder mass so arms attach to the chest.
    addEllipsoid(builder, new THREE.Vector3(side * 0.5, 1.42, 0.02), new THREE.Vector3(0.28, 0.26, 0.3), 2, BODY.light, rigid('chest'))
  }

  const armSegments = [
    { side: -1 as const, upper: 'upperArmL' as const, lower: 'lowerArmL' as const, paw: 'pawL' as const },
    { side: 1 as const, upper: 'upperArmR' as const, lower: 'lowerArmR' as const, paw: 'pawR' as const },
  ]
  armSegments.forEach(({ side, upper, lower, paw }) => {
    // Shorter, thicker arms pulled closer to the body.
    const shoulder = new THREE.Vector3(side * 0.48, 1.44, 0.02)
    const elbow = new THREE.Vector3(side * 0.5, 1.08, 0.04)
    const wrist = new THREE.Vector3(side * 0.46, 0.72, -0.02)
    addTube(builder, shoulder, elbow, 0.2, 0.165, BODY.light, upper, lower, 12, 10)
    addTube(builder, elbow, wrist, 0.165, 0.13, BODY.base, lower, paw, 12, 10)
    // Readable front paw pad + slight digit bulk.
    addEllipsoid(builder, new THREE.Vector3(side * 0.45, 0.64, -0.14), new THREE.Vector3(0.24, 0.18, 0.3), 2, BODY.paw, rigid(paw), (vertex) => {
      if (vertex.z < 0) vertex.z *= 1.16
      if (vertex.y > 0.2) vertex.y *= 0.75
    })
    for (const toe of [-1, 0, 1] as const) {
      addEllipsoid(
        builder,
        new THREE.Vector3(side * 0.45 + toe * 0.07, 0.58, -0.3),
        new THREE.Vector3(0.055, 0.045, 0.08),
        1,
        BODY.pad,
        rigid(paw),
      )
    }
  })

  const legSegments = [
    { side: -1 as const, thigh: 'thighL' as const, shin: 'shinL' as const, foot: 'footL' as const },
    { side: 1 as const, thigh: 'thighR' as const, shin: 'shinR' as const, foot: 'footR' as const },
  ]
  legSegments.forEach(({ side, thigh, shin, foot }) => {
    // Stocky digitigrade legs: thick thighs, forward knee, large grounded feet.
    const hip = new THREE.Vector3(side * 0.28, 0.66, 0.04)
    const knee = new THREE.Vector3(side * 0.29, 0.08, 0.1)
    const ankle = new THREE.Vector3(side * 0.27, -0.52, -0.02)
    addTube(builder, hip, knee, 0.255, 0.195, BODY.base, thigh, shin, 14, 12)
    addTube(builder, knee, ankle, 0.195, 0.145, BODY.light, shin, foot, 14, 12)
    // Large plantable foot — primary contact silhouette from rear camera.
    addEllipsoid(builder, new THREE.Vector3(side * 0.27, -0.72, -0.22), new THREE.Vector3(0.32, 0.2, 0.52), 2, BODY.paw, rigid(foot), (vertex) => {
      if (vertex.z < 0) vertex.z *= 1.12
      if (vertex.y > 0.2) vertex.y *= 0.72
    })
    // Heel pad + three toe pads for plant readability.
    addEllipsoid(builder, new THREE.Vector3(side * 0.27, -0.78, -0.02), new THREE.Vector3(0.14, 0.06, 0.14), 1, BODY.pad, rigid(foot))
    for (const toe of [-1, 0, 1] as const) {
      addEllipsoid(
        builder,
        new THREE.Vector3(side * 0.27 + toe * 0.09, -0.8, -0.42),
        new THREE.Vector3(0.07, 0.05, 0.1),
        1,
        BODY.pad,
        rigid(foot),
      )
    }
  })

  // Tail root fuses into the pelvis haunch before tapering.
  const tailRoot = new THREE.Vector3(0.18, 0.78, 0.32)
  const tailStart = new THREE.Vector3(0.28, 0.72, 0.34)
  const tailMid = new THREE.Vector3(0.58, 0.58, 0.5)
  const tailTip = new THREE.Vector3(0.86, 0.42, 0.58)
  const tailEnd = new THREE.Vector3(1.05, 0.48, 0.5)
  addEllipsoid(builder, tailRoot, new THREE.Vector3(0.16, 0.14, 0.16), 1, BODY.base, rigid('pelvis'))
  addTube(builder, tailStart, tailMid, 0.15, 0.12, BODY.base, 'tailBase', 'tailMid', 12, 10)
  addTube(builder, tailMid, tailTip, 0.12, 0.09, BODY.tail, 'tailMid', 'tailTip', 12, 10)
  addTube(builder, tailTip, tailEnd, 0.09, 0.04, BODY.light, 'tailTip', 'tailTip', 10, 8)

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
    // Wider slit eyes — must read at rear/side gameplay distance.
    const eye = new THREE.OctahedronGeometry(1, 1)
    builder.add(eye, {
      color: alienEyes ? ACCENT.violet : ACCENT.cyan,
      influence: rigid('head'),
      matrix: matrixAt(
        new THREE.Vector3(side * 0.2, 2.0, -0.58),
        new THREE.Vector3(0.17 + alienTier * 0.012, 0.055 + alienTier * 0.004, 0.03),
        new THREE.Euler(0, 0, side * 0.16),
      ),
    })
    // Subtle eye socket depth so the face isn't just flat glow.
    addBox(
      builder,
      new THREE.Vector3(side * 0.2, 2.0, -0.54),
      new THREE.Vector3(0.2, 0.08, 0.04),
      new THREE.Euler(0, 0, side * 0.12),
      BODY.deep,
      'head',
    )
    if (alienEyes) {
      addBox(
        builder,
        new THREE.Vector3(side * 0.2, 2.12 + alienTier * 0.002, -0.56),
        new THREE.Vector3(0.19 + alienTier * 0.012, 0.024 + alienTier * 0.002, 0.024),
        new THREE.Euler(0, 0, side * 0.2),
        ACCENT.violet,
        'head',
      )
      addBox(
        builder,
        new THREE.Vector3(side * 0.32, 2.36, 0.01),
        new THREE.Vector3(0.04 + alienTier * 0.005, 0.1 + alienTier * 0.007, 0.024),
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
    matrix: matrixAt(new THREE.Vector3(0, 1.82, -0.74), new THREE.Vector3(0.085, 0.065, 0.07), new THREE.Euler(0.22, 0, 0)),
  })

  // Inset Echo Core — identity marker, never larger than the body mass.
  const core = new THREE.IcosahedronGeometry(1, 2)
  builder.add(core, {
    color: unlocked.has('echo-core') ? ACCENT.cyanBright : ACCENT.cyan,
    influence: rigid('chest'),
    matrix: matrixAt(
      new THREE.Vector3(0, 1.22, 0.4),
      new THREE.Vector3(0.12 + echoTier * 0.006, 0.13 + echoTier * 0.008, 0.06 + echoTier * 0.002),
      new THREE.Euler(0, 0, Math.PI / 4),
    ),
  })
  // Core housing recesses the glow into the back instead of floating ornaments.
  for (let index = 0; index < 4; index += 1) {
    const angle = index * Math.PI * 0.5 + Math.PI * 0.25
    addBox(
      builder,
      new THREE.Vector3(Math.cos(angle) * 0.16, 1.22 + Math.sin(angle) * 0.17, 0.38),
      new THREE.Vector3(0.045, 0.11, 0.045),
      new THREE.Euler(0, 0, angle),
      BODY.deep,
      'chest',
    )
  }

  // Restrained thread ribbon — secondary silhouette accent, not a second body.
  const ribbonStart = new THREE.Vector3(-0.3, 1.48, 0.3)
  const ribbonMid = new THREE.Vector3(-0.42, 1.2, 0.42)
  const ribbonTip = new THREE.Vector3(-0.58, 0.94, 0.52)
  const ribbonEnd = new THREE.Vector3(-0.7, 0.8, 0.56)
  addTube(builder, ribbonStart, ribbonMid, 0.055, 0.045, ACCENT.warm, 'ribbonBase', 'ribbonMid', 8, 8)
  addTube(builder, ribbonMid, ribbonTip, 0.045, 0.032, ACCENT.warm, 'ribbonMid', 'ribbonTip', 8, 8)
  addTube(builder, ribbonTip, ribbonEnd, 0.032, 0.014, ACCENT.amber, 'ribbonTip', 'ribbonTip', 8, 6)

  if (visible('cat-scratch')) {
    const tier = visualTier(mutationDepths, 'cat-scratch')
    const count = 2 + tier
    for (let index = 0; index < count; index += 1) {
      // Embedded shoulder scars — follow the rear right deltoid surface.
      addBox(
        builder,
        new THREE.Vector3(0.38 + (index % 3) * 0.04, 1.4 - index * 0.07, 0.34 + (index % 2) * 0.01),
        new THREE.Vector3(0.028 + tier * 0.003, 0.2 + tier * 0.02 + index * 0.006, 0.03),
        new THREE.Euler(0.18, 0.28, -0.48 + (index % 2) * 0.12),
        ACCENT.amber,
        'chest',
      )
    }
  }

  if (visible('reply-burn')) {
    const tier = visualTier(mutationDepths, 'reply-burn')
    const count = 1 + tier
    for (let index = 0; index < count; index += 1) {
      // Charred mantle plates hugged to the left shoulder volume.
      addBox(
        builder,
        new THREE.Vector3(-0.42 + (index % 3) * 0.06, 1.42 - index * 0.085, 0.32 + (index % 2) * 0.012),
        new THREE.Vector3(0.18 + tier * 0.014 + index * 0.014, 0.03 + tier * 0.002, 0.032),
        new THREE.Euler(0.12, -0.22, index % 2 ? -0.46 : 0.42),
        ACCENT.red,
        'chest',
      )
    }
  }

  if (visible('thread-fracture')) {
    const tier = visualTier(mutationDepths, 'thread-fracture')
    const segments = [
      [new THREE.Vector3(0.1, 1.28, 0.38), -0.48],
      [new THREE.Vector3(0.18, 1.1, 0.35), 0.58],
      [new THREE.Vector3(0.12, 0.92, 0.32), -0.36],
      [new THREE.Vector3(0.26, 1.14, 0.34), 0.98],
      [new THREE.Vector3(0.04, 1.04, 0.33), -0.98],
      [new THREE.Vector3(0.22, 0.86, 0.3), 0.5],
    ] as const
    segments.slice(0, Math.min(segments.length, 1 + tier)).forEach(([position, angle], index) => {
      addBox(builder, position, new THREE.Vector3(0.2 - index * 0.012, 0.028, 0.028), new THREE.Euler(0, 0, angle), ACCENT.red, index > 1 ? 'spine' : 'chest')
    })
  }

  if (visible('echo-core')) {
    const tier = visualTier(mutationDepths, 'echo-core')
    for (let index = 0; index < 2 + Math.min(tier, 3); index += 1) {
      const angle = index * (Math.PI * 2 / (2 + Math.min(tier, 3)))
      const shard = new THREE.OctahedronGeometry(1, 0)
      builder.add(shard, {
        color: ACCENT.cyanBright,
        influence: rigid('chest'),
        matrix: matrixAt(
          new THREE.Vector3(Math.cos(angle) * (0.2 + tier * 0.01), 1.22 + Math.sin(angle) * (0.22 + tier * 0.01), 0.37),
          new THREE.Vector3(0.032 + tier * 0.002, 0.06 + tier * 0.004, 0.028),
          new THREE.Euler(0, 0, angle),
        ),
      })
    }
  }

  if (visible('wholesome-halo')) {
    const tier = visualTier(mutationDepths, 'wholesome-halo')
    const halo = new THREE.TorusGeometry(0.36 + tier * 0.01, 0.02 + tier * 0.0012, 5, 24 + tier * 2, Math.PI * (1.12 + tier * 0.1))
    builder.add(halo, {
      color: ACCENT.gold,
      influence: rigid('head'),
      matrix: matrixAt(new THREE.Vector3(0, 2.48, -0.02), new THREE.Vector3(1, 1, 1), new THREE.Euler(Math.PI / 2.45, 0.08, 0.12)),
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
