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
  // Designed feline indigo — one surface family, not mixed primitives.
  deep: '#141b30',
  base: '#2a3556',
  light: '#3f4d72',
  muzzle: '#5a6a8c',
  cheek: '#364564',
  brow: '#1c2640',
  paw: '#55658a',
  pad: '#1e2740',
  tail: '#2e3c5c',
  inner: '#2a2038',
}

const ACCENT = {
  cyan: '#5fdce8',
  cyanBright: '#b8f7ff',
  violet: '#c78afa',
  warm: '#a85a4e',
  amber: '#e8a04a',
  red: '#e4526e',
  gold: '#f1d982',
  eye: '#7aeff8',
}

/**
 * Authored feline Thread Cat body language.
 * One connected mass: skull → neck → chest → abdomen → haunches → limbs.
 * Eyes are small slits set into the skull — never an alien mask.
 * Bone names / bind hierarchy stay fixed; only mesh volume changes.
 */
function buildBodyGeometry() {
  const builder = new SkinnedGeometryBuilder()

  // ── Torso mass (one continuous silhouette) ──────────────────────────────
  // Haunches / pelvis — wide, weight-bearing rear mass.
  addEllipsoid(builder, new THREE.Vector3(0, 0.66, 0.06), new THREE.Vector3(0.58, 0.4, 0.5), 2, BODY.deep, influenceBetween(
    new THREE.Vector3(0, 0.38, 0), new THREE.Vector3(0, 0.96, 0), 'pelvis', 'spine',
  ), (vertex) => {
    if (vertex.y < -0.2) vertex.x *= 1.12
    if (vertex.z > 0.15) vertex.z *= 1.14
  })
  // Abdomen — continuous taper into chest (kills the "stacked spheres" read).
  addEllipsoid(builder, new THREE.Vector3(0, 0.94, 0.02), new THREE.Vector3(0.5, 0.34, 0.42), 2, BODY.base, influenceBetween(
    new THREE.Vector3(0, 0.68, 0), new THREE.Vector3(0, 1.24, 0), 'pelvis', 'spine',
  ), (vertex) => {
    if (vertex.y < -0.25) vertex.x *= 0.94
    if (vertex.z < -0.1) vertex.z *= 0.92
  })
  // Ribcage / chest — athletic barrel, slightly forward.
  addEllipsoid(builder, new THREE.Vector3(0, 1.28, -0.04), new THREE.Vector3(0.6, 0.48, 0.5), 3, BODY.base, influenceBetween(
    new THREE.Vector3(0, 1.0, 0), new THREE.Vector3(0, 1.58, -0.03), 'spine', 'chest',
  ), (vertex) => {
    if (vertex.y < -0.25) vertex.x *= 0.88
    if (vertex.y > 0.28) vertex.x *= 1.05
    if (vertex.z < -0.2) vertex.z *= 1.1
  })
  // Sternum / collarbone bridge for neck attachment.
  addEllipsoid(builder, new THREE.Vector3(0, 1.5, -0.08), new THREE.Vector3(0.36, 0.18, 0.3), 2, BODY.light, rigid('chest'))

  // ── Neck → head (continuous feline transition) ──────────────────────────
  addTube(builder, new THREE.Vector3(0, 1.48, -0.06), new THREE.Vector3(0, 1.76, -0.12), 0.26, 0.2, BODY.base, 'chest', 'neck', 12, 8)
  addEllipsoid(builder, new THREE.Vector3(0, 1.7, -0.1), new THREE.Vector3(0.24, 0.16, 0.22), 1, BODY.light, influenceBetween(
    new THREE.Vector3(0, 1.55, 0), new THREE.Vector3(0, 1.88, -0.1), 'neck', 'head',
  ))

  // Skull — slightly longer than tall, feline wedge, not a sphere.
  addEllipsoid(builder, new THREE.Vector3(0, 1.96, -0.14), new THREE.Vector3(0.48, 0.42, 0.48), 3, BODY.light, rigid('head'), (vertex) => {
    if (vertex.y < -0.15) vertex.x *= 0.82
    if (vertex.z < -0.1) vertex.z *= 0.88
    if (vertex.y > 0.28) { vertex.x *= 0.88; vertex.z *= 0.9 }
    if (vertex.z > 0.2) vertex.z *= 0.85
  })
  // Forehead plane (feline brow shelf — not human eyebrows).
  addEllipsoid(builder, new THREE.Vector3(0, 2.1, -0.28), new THREE.Vector3(0.36, 0.12, 0.22), 1, BODY.brow, rigid('head'), (vertex) => {
    if (vertex.z > 0) vertex.z *= 0.5
  })
  // Cheek mass bridging skull to muzzle.
  for (const side of [-1, 1] as const) {
    addEllipsoid(builder, new THREE.Vector3(side * 0.26, 1.9, -0.36), new THREE.Vector3(0.14, 0.12, 0.18), 1, BODY.cheek, rigid('head'))
  }
  // Muzzle — short tapered snout, not a floating blob.
  addEllipsoid(builder, new THREE.Vector3(0, 1.86, -0.52), new THREE.Vector3(0.28, 0.16, 0.26), 2, BODY.muzzle, rigid('head'), (vertex) => {
    if (vertex.y > 0.15) vertex.x *= 0.78
    if (vertex.z > 0.2) vertex.z *= 0.55
  })
  // Chin soft under-bite for silhouette.
  addEllipsoid(builder, new THREE.Vector3(0, 1.76, -0.48), new THREE.Vector3(0.16, 0.08, 0.14), 1, BODY.cheek, rigid('head'))

  // Ears — low on the skull, wide base, integrated (not antennae).
  for (const side of [-1, 1] as const) {
    const ear = new THREE.ConeGeometry(0.22, 0.42, 3, 2, false)
    builder.add(ear, {
      color: BODY.light,
      influence: rigid(side < 0 ? 'earL' : 'earR'),
      matrix: matrixAt(
        new THREE.Vector3(side * 0.28, 2.26, -0.12),
        new THREE.Vector3(1.1, 1, 0.7),
        new THREE.Euler(-0.12, side * 0.12, side * -0.22),
      ),
    })
    addEllipsoid(builder, new THREE.Vector3(side * 0.28, 2.18, -0.16), new THREE.Vector3(0.07, 0.12, 0.05), 1, BODY.inner, rigid(side < 0 ? 'earL' : 'earR'))
    // Shoulder deltoid mass — arm root continuity.
    addEllipsoid(builder, new THREE.Vector3(side * 0.48, 1.4, 0.0), new THREE.Vector3(0.26, 0.24, 0.28), 2, BODY.light, rigid('chest'))
  }

  // ── Arms ────────────────────────────────────────────────────────────────
  const armSegments = [
    { side: -1 as const, upper: 'upperArmL' as const, lower: 'lowerArmL' as const, paw: 'pawL' as const },
    { side: 1 as const, upper: 'upperArmR' as const, lower: 'lowerArmR' as const, paw: 'pawR' as const },
  ]
  armSegments.forEach(({ side, upper, lower, paw }) => {
    const shoulder = new THREE.Vector3(side * 0.46, 1.42, 0.02)
    const elbow = new THREE.Vector3(side * 0.48, 1.1, 0.05)
    const wrist = new THREE.Vector3(side * 0.44, 0.78, 0.0)
    addTube(builder, shoulder, elbow, 0.185, 0.15, BODY.light, upper, lower, 10, 8)
    addTube(builder, elbow, wrist, 0.15, 0.12, BODY.base, lower, paw, 10, 8)
    // Blocky plantable front paw.
    addEllipsoid(builder, new THREE.Vector3(side * 0.43, 0.7, -0.12), new THREE.Vector3(0.22, 0.16, 0.28), 2, BODY.paw, rigid(paw), (vertex) => {
      if (vertex.z < 0) vertex.z *= 1.15
      if (vertex.y > 0.25) vertex.y *= 0.7
    })
    for (const toe of [-1, 0, 1] as const) {
      addEllipsoid(builder, new THREE.Vector3(side * 0.43 + toe * 0.065, 0.64, -0.28), new THREE.Vector3(0.05, 0.04, 0.07), 1, BODY.pad, rigid(paw))
    }
  })

  // ── Legs ────────────────────────────────────────────────────────────────
  const legSegments = [
    { side: -1 as const, thigh: 'thighL' as const, shin: 'shinL' as const, foot: 'footL' as const },
    { side: 1 as const, thigh: 'thighR' as const, shin: 'shinR' as const, foot: 'footR' as const },
  ]
  legSegments.forEach(({ side, thigh, shin, foot }) => {
    const hip = new THREE.Vector3(side * 0.28, 0.64, 0.05)
    const knee = new THREE.Vector3(side * 0.3, 0.12, 0.12)
    const ankle = new THREE.Vector3(side * 0.28, -0.48, 0.0)
    addTube(builder, hip, knee, 0.24, 0.185, BODY.base, thigh, shin, 12, 10)
    addTube(builder, knee, ankle, 0.185, 0.14, BODY.light, shin, foot, 12, 10)
    // Grounded rear paw — primary contact silhouette.
    addEllipsoid(builder, new THREE.Vector3(side * 0.28, -0.7, -0.2), new THREE.Vector3(0.3, 0.18, 0.48), 2, BODY.paw, rigid(foot), (vertex) => {
      if (vertex.z < 0) vertex.z *= 1.12
      if (vertex.y > 0.2) vertex.y *= 0.7
    })
    addEllipsoid(builder, new THREE.Vector3(side * 0.28, -0.76, 0.0), new THREE.Vector3(0.12, 0.055, 0.12), 1, BODY.pad, rigid(foot))
    for (const toe of [-1, 0, 1] as const) {
      addEllipsoid(builder, new THREE.Vector3(side * 0.28 + toe * 0.085, -0.78, -0.4), new THREE.Vector3(0.065, 0.045, 0.09), 1, BODY.pad, rigid(foot))
    }
  })

  // ── Tail (from pelvis haunch, not floating) ─────────────────────────────
  const tailRoot = new THREE.Vector3(0.16, 0.76, 0.34)
  const tailStart = new THREE.Vector3(0.26, 0.7, 0.36)
  const tailMid = new THREE.Vector3(0.54, 0.56, 0.5)
  const tailTip = new THREE.Vector3(0.8, 0.44, 0.56)
  const tailEnd = new THREE.Vector3(0.98, 0.5, 0.48)
  addEllipsoid(builder, tailRoot, new THREE.Vector3(0.15, 0.14, 0.15), 1, BODY.base, rigid('pelvis'))
  addTube(builder, tailStart, tailMid, 0.13, 0.105, BODY.base, 'tailBase', 'tailMid', 10, 8)
  addTube(builder, tailMid, tailTip, 0.105, 0.08, BODY.tail, 'tailMid', 'tailTip', 10, 8)
  addTube(builder, tailTip, tailEnd, 0.08, 0.035, BODY.light, 'tailTip', 'tailTip', 8, 6)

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
    // Small feline slit eyes set INTO the skull — never a mask.
    // Width modest; height thin; no glowing socket plates.
    const eye = new THREE.OctahedronGeometry(1, 0)
    builder.add(eye, {
      color: alienEyes ? ACCENT.violet : ACCENT.eye,
      influence: rigid('head'),
      matrix: matrixAt(
        new THREE.Vector3(side * 0.16, 1.98, -0.54),
        new THREE.Vector3(0.1 + alienTier * 0.008, 0.032 + alienTier * 0.002, 0.022),
        new THREE.Euler(0.05, 0, side * 0.18),
      ),
    })
    // Soft lid shadow (body color, not emissive).
    addBox(
      builder,
      new THREE.Vector3(side * 0.16, 2.01, -0.52),
      new THREE.Vector3(0.11, 0.018, 0.02),
      new THREE.Euler(0.1, 0, side * 0.12),
      BODY.brow,
      'head',
    )
    if (alienEyes) {
      // Mutation brow mark — small, not a second face.
      addBox(
        builder,
        new THREE.Vector3(side * 0.16, 2.08 + alienTier * 0.002, -0.52),
        new THREE.Vector3(0.1 + alienTier * 0.008, 0.014, 0.016),
        new THREE.Euler(0, 0, side * 0.16),
        ACCENT.violet,
        'head',
      )
      addBox(
        builder,
        new THREE.Vector3(side * 0.28, 2.3, -0.02),
        new THREE.Vector3(0.03 + alienTier * 0.004, 0.08 + alienTier * 0.005, 0.02),
        new THREE.Euler(0.05, 0, side * -0.14),
        ACCENT.violet,
        side < 0 ? 'earL' : 'earR',
      )
    }
  }
  // Tiny warm nose at muzzle tip.
  const nose = new THREE.TetrahedronGeometry(1, 0)
  builder.add(nose, {
    color: ACCENT.warm,
    influence: rigid('head'),
    matrix: matrixAt(new THREE.Vector3(0, 1.84, -0.72), new THREE.Vector3(0.06, 0.045, 0.05), new THREE.Euler(0.35, 0, Math.PI)),
  })

  // Echo Core recessed into the back — part of torso language.
  const core = new THREE.IcosahedronGeometry(1, 1)
  builder.add(core, {
    color: unlocked.has('echo-core') ? ACCENT.cyanBright : ACCENT.cyan,
    influence: rigid('chest'),
    matrix: matrixAt(
      new THREE.Vector3(0, 1.22, 0.38),
      new THREE.Vector3(0.1 + echoTier * 0.005, 0.11 + echoTier * 0.006, 0.05 + echoTier * 0.002),
      new THREE.Euler(0, 0, Math.PI / 4),
    ),
  })
  // Soft housing ring (body material language).
  for (let index = 0; index < 3; index += 1) {
    const angle = index * (Math.PI * 2 / 3)
    addBox(
      builder,
      new THREE.Vector3(Math.cos(angle) * 0.14, 1.22 + Math.sin(angle) * 0.14, 0.36),
      new THREE.Vector3(0.035, 0.08, 0.035),
      new THREE.Euler(0, 0, angle),
      BODY.deep,
      'chest',
    )
  }

  // Minimal ribbon — short warm accent, never a second body.
  const ribbonStart = new THREE.Vector3(-0.26, 1.46, 0.26)
  const ribbonMid = new THREE.Vector3(-0.36, 1.22, 0.36)
  const ribbonTip = new THREE.Vector3(-0.48, 1.02, 0.42)
  addTube(builder, ribbonStart, ribbonMid, 0.045, 0.035, ACCENT.warm, 'ribbonBase', 'ribbonMid', 6, 6)
  addTube(builder, ribbonMid, ribbonTip, 0.035, 0.018, ACCENT.amber, 'ribbonMid', 'ribbonTip', 6, 5)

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
