import type { MutationId } from '../domain/mutations'
import type { ThreadCatBoneName } from './rig'

export type ThreadCatMutationSocket = {
  bone: ThreadCatBoneName
  position: readonly [number, number, number]
  color: string
  zone: string
  memoryYaw: number
}

export const THREAD_CAT_MUTATION_SOCKETS: Record<MutationId, ThreadCatMutationSocket> = {
  'alien-eyes': {
    bone: 'head',
    position: [0, 0.07, -0.49],
    color: '#c78afa',
    zone: 'eyes and brow',
    memoryYaw: 2.48,
  },
  'reply-burn': {
    bone: 'chest',
    position: [-0.34, 0.08, 0.4],
    color: '#e4526e',
    zone: 'left shoulder mantle',
    memoryYaw: 0.42,
  },
  'cat-scratch': {
    bone: 'chest',
    position: [0.34, 0.04, 0.42],
    color: '#efaa56',
    zone: 'rear right shoulder',
    memoryYaw: -0.38,
  },
  'thread-fracture': {
    bone: 'spine',
    position: [0.18, 0.12, 0.39],
    color: '#e4526e',
    zone: 'asymmetric back seam',
    memoryYaw: 0.3,
  },
  'echo-core': {
    bone: 'chest',
    position: [0, -0.1, 0.45],
    color: '#74e9f2',
    zone: 'inset back core',
    memoryYaw: 0.12,
  },
  'wholesome-halo': {
    bone: 'head',
    position: [0, 0.6, 0.02],
    color: '#f1d982',
    zone: 'crown',
    memoryYaw: 2.3,
  },
}
