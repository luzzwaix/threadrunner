import * as THREE from 'three'
import { MUTATION_CATALOG, type MutationId } from '../domain/mutations'
import { THREAD_CAT_MUTATION_SOCKETS } from './mutations'
import {
  THREAD_CAT_BONE_NAMES,
  createThreadCatRig,
  disposeThreadCatRig,
  type ThreadCatRig,
} from './rig'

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

    return {
      boneCount: baseline.skeleton.bones.length,
      normalizedSkinning: true,
      validMutationSockets: MUTATION_CATALOG.length,
      visibleMutationLayers: mutationIds.length,
      distinctDepthStates: new Set(depthSignatures).size,
    }
  } finally {
    rigs.forEach(disposeThreadCatRig)
    bodyMaterial.dispose()
    accentMaterial.dispose()
  }
}
