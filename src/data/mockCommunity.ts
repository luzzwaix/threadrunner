import type { CommunityComment, PlatformUser } from '../platform/types'

export const MOCK_CURRENT_USER: PlatformUser = {
  id: 'local-runner',
  displayName: 'Tunnel Runner',
}

export const MOCK_COMMUNITY_COMMENTS: readonly CommunityComment[] = [
  { id: 'echo-01', authorId: 'moth', author: 'MothSignal', body: '!curse cats', score: 48, createdAt: '2026-07-10T08:12:00.000Z' },
  { id: 'echo-02', authorId: 'glass', author: 'GlassThread', body: '!trap drama', score: 41, createdAt: '2026-07-10T08:34:00.000Z' },
  { id: 'echo-03', authorId: 'violet', author: 'VioletStatic', body: '!mutate alien', score: 39, createdAt: '2026-07-10T09:02:00.000Z' },
  { id: 'echo-03b', authorId: 'lumen', author: 'LumenKind', body: '!bless wholesome', score: 37, createdAt: '2026-07-10T09:12:00.000Z' },
  { id: 'echo-04', authorId: 'rail', author: 'RailGhost', body: 'Tomorrow needs claws.\n!curse cats', score: 31, createdAt: '2026-07-10T09:30:00.000Z' },
  { id: 'echo-05', authorId: 'moth', author: 'MothSignal', body: '!curse cats', score: 29, createdAt: '2026-07-10T10:02:00.000Z' },
  { id: 'echo-06', authorId: 'rail', author: 'RailGhost', body: '!trap drama', score: 27, createdAt: '2026-07-10T10:48:00.000Z' },
  { id: 'echo-07', authorId: 'ember', author: 'EmberReply', body: '!mutate alien', score: 25, createdAt: '2026-07-10T11:07:00.000Z' },
  { id: 'echo-08', authorId: 'cyan', author: 'CyanAfterimage', body: '!curse cats\n!trap drama\n!bless wholesome\n!mutate alien', score: 22, createdAt: '2026-07-10T12:11:00.000Z' },
  { id: 'echo-09', authorId: 'ink', author: 'InkArgument', body: '!trap drama', score: 18, createdAt: '2026-07-10T13:20:00.000Z' },
  // Deliberately malformed examples exercise the strict local parser and receive no vote.
  { id: 'echo-10', authorId: 'noise-a', author: 'NoiseA', body: '!curse dogs', score: 2, createdAt: '2026-07-10T14:00:00.000Z' },
  { id: 'echo-11', authorId: 'noise-b', author: 'NoiseB', body: '!trap drama please', score: 1, createdAt: '2026-07-10T14:10:00.000Z' },
  { id: 'echo-12', authorId: 'noise-c', author: 'NoiseC', body: 'I vote !mutate alien', score: 1, createdAt: '2026-07-10T14:20:00.000Z' },
]

export function getMockCommunityComments(date: string): CommunityComment[] {
  return MOCK_COMMUNITY_COMMENTS.map((comment) => ({
    ...comment,
    createdAt: `${date}${comment.createdAt?.slice(10) ?? 'T12:00:00.000Z'}`,
  }))
}
