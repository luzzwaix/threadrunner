import * as THREE from 'three'
import { MUTATION_CATALOG, type MutationId } from '../domain/mutations'
import {
  advanceAnimationPlayback,
  assertPoseFinite,
  createAnimationPlaybackState,
  LANE_CHANGE_DURATION,
  PRIMARY_BONES,
  primaryBoneOwnershipValid,
  runContactWindows,
  sampleAnimationPose,
  samplePrimaryPose,
  SECONDARY_BONES,
} from './animationState'
import { THREAD_CAT_MUTATION_SOCKETS } from './mutations'
import {
  THREAD_CAT_BONE_NAMES,
  createThreadCatRig,
  disposeThreadCatRig,
  type ThreadCatRig,
} from './rig'
import type { AnimationStateId, ThreadCatRuntime } from './types'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Thread Cat rig self-test failed: ${message}`)
}

function validateSkinning(rig: ThreadCatRig) {
  for (const mesh of [rig.bodyMesh, rig.accentMesh]) {
    const weights = mesh.geometry.getAttribute('skinWeight')
    const indices = mesh.geometry.getAttribute('skinIndex')
    assert(weights && indices && weights.count === indices.count, `${mesh.name} has invalid skin attributes`)
    for (let vertex = 0; vertex < weights.count; vertex += 1) {
      let total = 0
      for (let influence = 0; influence < 4; influence += 1) {
        const weight = weights.getComponent(vertex, influence)
        const boneIndex = indices.getComponent(vertex, influence)
        assert(Number.isFinite(weight) && weight >= 0, `${mesh.name} has a non-finite skin weight`)
        assert(Number.isFinite(boneIndex) && boneIndex >= 0 && boneIndex < THREAD_CAT_BONE_NAMES.length, `${mesh.name} has an invalid bone index`)
        total += weight
      }
      assert(Math.abs(total - 1) < 1e-4, `${mesh.name} skin weights are not normalized`)
    }
  }
}

function geometrySignature(rig: ThreadCatRig) {
  const position = rig.accentMesh.geometry.getAttribute('position')
  let magnitude = 0
  for (let index = 0; index < position.count; index += 1) {
    magnitude += Math.abs(position.getX(index)) + Math.abs(position.getY(index)) + Math.abs(position.getZ(index))
  }
  return `${position.count}:${magnitude.toFixed(4)}`
}

function baseRuntime(overrides: Partial<ThreadCatRuntime> = {}): ThreadCatRuntime {
  return {
    mode: 'running',
    playerX: 0,
    jumpY: 0,
    jumpV: 0,
    distance: 0,
    speed: 16,
    laneV: 0,
    lean: 0,
    takeoffPulse: 0,
    landingPulse: 0,
    pop: 0,
    nearMissPulse: 0,
    switchPulse: 0,
    switchDirection: 0,
    restartPulse: 0,
    distortion: 0,
    deathTimer: 0,
    deathFocusX: 0,
    mutationPulse: 0,
    shieldPulse: 0,
    shieldTimer: 0,
    mutationIds: [],
    mutationDepths: {},
    ...overrides,
  }
}

const ALL_STATES: AnimationStateId[] = [
  'idle',
  'run',
  'laneLeft',
  'laneRight',
  'jumpAnticipation',
  'jumpRise',
  'jumpApex',
  'jumpFall',
  'jumpLand',
  'hitLeft',
  'hitRight',
  'balanceLoss',
  'death',
  'reconstruction',
]

function runThreadCatAnimationSelfTest() {
  assert(primaryBoneOwnershipValid(), 'primary and secondary bone ownership conflict')
  assert(PRIMARY_BONES.length === 15, 'expected 15 primary bones')
  assert(SECONDARY_BONES.length === 10, 'expected 10 secondary bones')
  for (const bone of PRIMARY_BONES) {
    assert(!(SECONDARY_BONES as readonly string[]).includes(bone), `primary bone ${bone} also marked secondary`)
  }

  // Every authored state samples finite pose values across the timeline.
  for (const id of ALL_STATES) {
    for (let step = 0; step <= 20; step += 1) {
      const u = step / 20
      const pose = sampleAnimationPose(id, u, step % 2 === 0 ? 1 : -1)
      assertPoseFinite(pose, `${id}@${u.toFixed(2)}`)
      for (const name of PRIMARY_BONES) {
        assert(pose[name] !== undefined, `${id} missing primary bone ${name}`)
      }
      for (const name of SECONDARY_BONES) {
        assert(pose[name] === undefined, `${id} must not author secondary bone ${name}`)
      }
    }
  }

  // Deterministic state resolution for identical runtime + playback clocks.
  const playbackA = createAnimationPlaybackState()
  const playbackB = createAnimationPlaybackState()
  const runModel = baseRuntime({ distance: 12.5, speed: 18, mode: 'running' })
  const snapA = advanceAnimationPlayback(runModel, 'run', playbackA, 1 / 60)
  const snapB = advanceAnimationPlayback(runModel, 'run', playbackB, 1 / 60)
  assert(snapA.id === snapB.id, 'state resolution is not deterministic')
  assert(Math.abs(snapA.normalized - snapB.normalized) < 1e-9, 'normalized phase is not deterministic')
  assert(snapA.id === 'run', `expected run state, got ${snapA.id}`)

  // Run contact windows: left near 0, right near 0.5; feet do not share plant.
  const leftPlant = runContactWindows(0)
  const rightPlant = runContactWindows(0.5)
  const passPose = runContactWindows(0.25)
  assert(leftPlant.left && !leftPlant.right, 'left contact window invalid at phase 0')
  assert(rightPlant.right && !rightPlant.left, 'right contact window invalid at phase 0.5')
  assert(!passPose.left || !passPose.right, 'passing pose must not double-plant both feet')

  // Weight-bearing contacts hold briefly instead of continuously cycling.
  const leftContactStart = sampleAnimationPose('run', 0.02)
  const leftContactHold = sampleAnimationPose('run', 0.1)
  assert(
    Math.abs((leftContactStart.thighL?.rotation[0] ?? 0) - (leftContactHold.thighL?.rotation[0] ?? 0)) < 1e-9,
    'left run contact does not hold its planted leg',
  )

  // Locomotion keeps the knees and paws on their own side of the body centre.
  const groundedStates: AnimationStateId[] = [
    'run', 'laneLeft', 'laneRight',
    'jumpAnticipation', 'jumpRise', 'jumpApex', 'jumpFall', 'jumpLand',
  ]
  for (const id of groundedStates) {
    for (let step = 0; step <= 20; step += 1) {
      const sampled = sampleAnimationPose(id, step / 20)
      assert((sampled.thighL?.rotation[2] ?? 0) <= 1e-6, `${id} crosses the left leg inward`)
      assert((sampled.thighR?.rotation[2] ?? 0) >= -1e-6, `${id} crosses the right leg inward`)
    }
  }

  // Normal lane pose and authoritative spring settle within one 60 Hz frame.
  let rootX = 0
  let laneVelocity = 0
  let switchPulse = 1
  let rootSettleSeconds = 0
  let poseSettleSeconds = 0
  const lanePlayback = createAnimationPlaybackState()
  for (let frame = 1; frame <= 90; frame += 1) {
    const dt = 1 / 60
    const dx = 2.25 - rootX
    laneVelocity += (dx * 104 - laneVelocity * 21.5) * dt
    laneVelocity = THREE.MathUtils.clamp(laneVelocity, -14, 14)
    rootX += laneVelocity * dt
    if (Math.abs(dx) < 0.035 && Math.abs(laneVelocity) < 0.22) {
      rootX = 2.25
      laneVelocity = 0
      rootSettleSeconds ||= frame * dt
    }
    switchPulse = Math.max(0, switchPulse - dt * 3.4)
    const laneSnapshot = advanceAnimationPlayback(baseRuntime({
      playerX: rootX,
      laneV: laneVelocity,
      switchPulse,
      switchDirection: 1,
    }), 'run', lanePlayback, dt)
    if (frame > 1 && laneSnapshot.id === 'run' && lanePlayback.activeId === 'run') {
      poseSettleSeconds ||= frame * dt
    }
    if (rootSettleSeconds && poseSettleSeconds) break
  }
  assert(LANE_CHANGE_DURATION >= 0.65 && LANE_CHANGE_DURATION <= 0.72, 'lane authored duration escaped grounded timing')
  assert(rootSettleSeconds > 0 && poseSettleSeconds > 0, 'lane root or pose never settled')
  assert(Math.abs(rootSettleSeconds - poseSettleSeconds) <= 0.05,
    `lane pose/root mismatch exceeds 50ms (${poseSettleSeconds.toFixed(3)} vs ${rootSettleSeconds.toFixed(3)})`)

  // Lateral body transfer remains subordinate to the authoritative root lean.
  for (const id of ['laneLeft', 'laneRight'] as const) {
    for (let step = 0; step <= 20; step += 1) {
      const sampled = sampleAnimationPose(id, step / 20)
      assert(Math.abs(sampled.pelvis?.rotation[2] ?? 0) <= 0.1, `${id} pelvis lean is excessive`)
      assert(Math.abs(sampled.chest?.rotation[2] ?? 0) <= 0.06, `${id} chest transfer is excessive`)
    }
  }

  // Lane reversal accepted at every normalized time — no rejection, crossfade from current pose.
  for (let step = 0; step <= 10; step += 1) {
    const playback = createAnimationPlaybackState()
    // Start a left lane change.
    let model = baseRuntime({
      switchPulse: 1,
      switchDirection: -1,
      laneV: -5,
      lean: -0.2,
    })
    advanceAnimationPlayback(model, 'run', playback, 1 / 60)
    assert(String(playback.activeId) === 'laneLeft', 'lane left did not activate')

    // Advance to a fraction of the lane animation.
    const targetTime = (step / 10) * 0.5
    playback.activeTime = targetTime
    playback.blend = 1
    playback.blendFrom = null
    samplePrimaryPose(
      advanceAnimationPlayback(
        baseRuntime({ switchPulse: 0.4, switchDirection: -1, laneV: -3, lean: -0.15 }),
        'run',
        playback,
        0,
      ),
      playback,
    )
    const poseBeforeReversal = playback.lastSampledPose

    // Reverse to right at this percentage.
    model = baseRuntime({
      switchPulse: 1,
      switchDirection: 1,
      laneV: 5,
      lean: 0.2,
    })
    // Reset prev pulse so rising edge is detected.
    playback.prevSwitchPulse = 0.2
    playback.prevSwitchDirection = -1
    const reversed = advanceAnimationPlayback(model, 'run', playback, 1 / 60)
    assert(
      String(reversed.id) === 'laneRight' || String(playback.activeId) === 'laneRight',
      `lane reversal rejected at normalized ${step / 10}`,
    )
    assert(playback.blendFrom !== null || playback.blend < 1 || playback.activeTime === 0,
      'lane reversal did not establish a crossfade or reset')
    const pose = samplePrimaryPose(reversed, playback)
    assertPoseFinite(pose, `lane reverse@${step / 10}`)
    const beforePelvis = poseBeforeReversal.pelvis?.rotation ?? [0, 0, 0]
    const afterPelvis = pose.pelvis?.rotation ?? [0, 0, 0]
    const reversalDelta = Math.hypot(
      afterPelvis[0] - beforePelvis[0],
      afterPelvis[1] - beforePelvis[1],
      afterPelvis[2] - beforePelvis[2],
    )
    assert(reversalDelta < 0.08, `lane reversal pose discontinuity at normalized ${step / 10}`)
  }

  // Jump state follows jumpY / jumpV correctly.
  const jumpCases: Array<{ model: Partial<ThreadCatRuntime>; expect: AnimationStateId }> = [
    { model: { takeoffPulse: 0.16, jumpY: 0, jumpV: 8.45 }, expect: 'jumpAnticipation' },
    { model: { takeoffPulse: 0.16, jumpY: 0.13, jumpV: 8.05 }, expect: 'jumpAnticipation' },
    { model: { jumpY: 0.6, jumpV: 5 }, expect: 'jumpRise' },
    { model: { jumpY: 1.4, jumpV: 0.2 }, expect: 'jumpApex' },
    { model: { jumpY: 0.8, jumpV: -4 }, expect: 'jumpFall' },
    { model: { landingPulse: 0.18, jumpY: 0, jumpV: 0 }, expect: 'jumpLand' },
  ]
  for (const testCase of jumpCases) {
    const playback = createAnimationPlaybackState()
    const snap = advanceAnimationPlayback(baseRuntime(testCase.model), 'run', playback, 1 / 60)
    assert(snap.id === testCase.expect, `jump expected ${testCase.expect}, got ${snap.id}`)
    assertPoseFinite(samplePrimaryPose(snap, playback), testCase.expect)
  }
  const compressedLanding = sampleAnimationPose('jumpLand', 0)
  const recoveredLanding = sampleAnimationPose('jumpLand', 1)
  assert(
    (recoveredLanding.pelvis?.positionY ?? 0) - (compressedLanding.pelvis?.positionY ?? 0) >= 0.12,
    'landing does not visibly compress and recover',
  )

  // Death cannot transition back into locomotion.
  const deathPlayback = createAnimationPlaybackState()
  let dying = baseRuntime({
    mode: 'dying',
    deathTimer: 0.5,
    deathFocusX: 1,
    playerX: 0,
  })
  let deathSnap = advanceAnimationPlayback(dying, 'run', deathPlayback, 1 / 60)
  assert(
    deathSnap.id === 'hitLeft' || deathSnap.id === 'hitRight' || deathSnap.id === 'balanceLoss' || deathSnap.id === 'death',
    `death path entered unexpected state ${deathSnap.id}`,
  )
  assert(deathPlayback.lockedDeath, 'death lock not set')

  // Even if mode flips to running without restart, lock must hold while lockedDeath is true
  // (gameplay restart clears lock via restartPulse).
  dying = baseRuntime({ mode: 'running', distance: 20, speed: 18 })
  deathSnap = advanceAnimationPlayback(dying, 'run', deathPlayback, 1 / 60)
  const locomotionIds = new Set([
    'run', 'idle', 'laneLeft', 'laneRight',
    'jumpAnticipation', 'jumpRise', 'jumpApex', 'jumpFall', 'jumpLand',
  ])
  assert(!locomotionIds.has(deathSnap.id), `death transitioned back into locomotion (${deathSnap.id})`)
  assert(
    deathSnap.id === 'hitLeft' || deathSnap.id === 'hitRight' || deathSnap.id === 'balanceLoss' || deathSnap.id === 'death',
    `death escaped into unexpected state (${deathSnap.id})`,
  )

  // Reconstruction reaches a finite stable upright pose.
  const rebuildPlayback = createAnimationPlaybackState()
  rebuildPlayback.lockedDeath = true
  const rebuild = advanceAnimationPlayback(
    baseRuntime({ mode: 'restarting', restartPulse: 0.2 }),
    'run',
    rebuildPlayback,
    1 / 60,
  )
  assert(rebuild.id === 'reconstruction', `expected reconstruction, got ${rebuild.id}`)
  const rebuildPose = samplePrimaryPose(rebuild, rebuildPlayback)
  assertPoseFinite(rebuildPose, 'reconstruction')
  const pelvisY = rebuildPose.pelvis?.positionY
  assert(pelvisY !== undefined && pelvisY > 0.6, 'reconstruction pelvis is not upright enough')
  const endPose = sampleAnimationPose('reconstruction', 1)
  assertPoseFinite(endPose, 'reconstruction end')
  assert((endPose.pelvis?.positionY ?? 0) >= 0.68, 'reconstruction end pose is not stable upright')

  // Showcase idle remains finite and does not enter run.
  const idlePlayback = createAnimationPlaybackState()
  const idleSnap = advanceAnimationPlayback(baseRuntime(), 'idle', idlePlayback, 1 / 60)
  assert(idleSnap.id === 'idle', `showcase expected idle, got ${idleSnap.id}`)
  assertPoseFinite(samplePrimaryPose(idleSnap, idlePlayback), 'idle')

  return {
    statesSampled: ALL_STATES.length,
    finitePoses: true,
    ownershipValid: true,
    contactWindowsValid: true,
    laneReversalAccepted: true,
    jumpStatesValid: true,
    deathLockHolds: true,
    reconstructionStable: true,
    deterministic: true,
  }
}

export function runThreadCatRigSelfTest() {
  const bodyMaterial = new THREE.MeshBasicMaterial({ vertexColors: true })
  const accentMaterial = new THREE.MeshBasicMaterial({ vertexColors: true })
  const mutationIds = MUTATION_CATALOG.map((entry) => entry.id)
  const rigs: ThreadCatRig[] = []

  try {
    const baseline = createThreadCatRig(bodyMaterial, accentMaterial)
    rigs.push(baseline)
    assert(THREAD_CAT_BONE_NAMES.length === 26, 'bone catalog no longer contains 26 bones')
    assert(baseline.skeleton.bones.length === 26, 'runtime skeleton no longer contains 26 bones')
    assert(new Set(baseline.skeleton.bones.map((bone) => bone.name)).size === 26, 'runtime skeleton has duplicate bones')
    validateSkinning(baseline)

    for (const mutation of MUTATION_CATALOG) {
      const socket = THREAD_CAT_MUTATION_SOCKETS[mutation.id]
      assert(socket && THREAD_CAT_BONE_NAMES.includes(socket.bone), `${mutation.id} has no valid mutation socket`)
      assert(socket.position.every(Number.isFinite), `${mutation.id} socket has a non-finite position`)
    }

    const singleMutationTriangles = new Map<MutationId, number>()
    for (const mutation of MUTATION_CATALOG) {
      const rig = createThreadCatRig(bodyMaterial, accentMaterial, [mutation.id], { [mutation.id]: 1 })
      rigs.push(rig)
      singleMutationTriangles.set(mutation.id, rig.accentTriangles)
      assert(rig.accentTriangles > baseline.accentTriangles, `${mutation.id} did not add visible geometry`)
    }

    const depthSignatures: string[] = []
    let combinedDepthOneTriangles = 0
    for (let depth = 1; depth <= 5; depth += 1) {
      const depths = Object.fromEntries(mutationIds.map((id) => [id, depth])) as Record<MutationId, number>
      const rig = createThreadCatRig(bodyMaterial, accentMaterial, mutationIds, depths)
      rigs.push(rig)
      if (depth === 1) combinedDepthOneTriangles = rig.accentTriangles
      depthSignatures.push(geometrySignature(rig))
    }

    assert(
      combinedDepthOneTriangles > Math.max(...singleMutationTriangles.values()),
      'simultaneous mutation rig did not preserve all unlocked mutation layers',
    )
    assert(new Set(depthSignatures).size === 5, 'mutation depths 1-5 do not produce five distinct visual states')

    const animation = runThreadCatAnimationSelfTest()

    return {
      boneCount: baseline.skeleton.bones.length,
      normalizedSkinning: true,
      validMutationSockets: MUTATION_CATALOG.length,
      visibleMutationLayers: mutationIds.length,
      distinctDepthStates: new Set(depthSignatures).size,
      animation,
    }
  } finally {
    rigs.forEach(disposeThreadCatRig)
    bodyMaterial.dispose()
    accentMaterial.dispose()
  }
}
