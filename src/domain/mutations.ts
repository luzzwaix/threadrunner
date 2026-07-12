export type MutationId =
  | 'alien-eyes'
  | 'reply-burn'
  | 'cat-scratch'
  | 'thread-fracture'
  | 'echo-core'
  | 'wholesome-halo'

export type MutationRarity = 'common' | 'uncommon' | 'rare'

export interface MutationDefinition {
  id: MutationId
  name: string
  description: string
  visual: string
  bodyRegion: string
  accent: string
  rarity: MutationRarity
}

export const MUTATION_CATALOG: readonly MutationDefinition[] = [
  { id: 'alien-eyes', name: 'Alien Eyes', description: 'The watcher now looks back through you.', visual: 'violet-eye', bodyRegion: 'mutation core', accent: '#b66cff', rarity: 'common' },
  { id: 'reply-burn', name: 'Reply Burn', description: 'Hot reply-chain marks orbit the cloak.', visual: 'reply-scorch', bodyRegion: 'chest and cloak', accent: '#ff426d', rarity: 'common' },
  { id: 'cat-scratch', name: 'Cat Scratch', description: 'Three bright claw marks cut across the runner.', visual: 'claw-marks', bodyRegion: 'front torso', accent: '#ffb34f', rarity: 'common' },
  { id: 'thread-fracture', name: 'Thread Fracture', description: 'A luminous crack remembers where the run broke.', visual: 'thread-crack', bodyRegion: 'core shell', accent: '#ff315f', rarity: 'uncommon' },
  { id: 'echo-core', name: 'Echo Core', description: 'Collected voices condensed into a cyan heart.', visual: 'echo-core', bodyRegion: 'heart core', accent: '#48f6ff', rarity: 'uncommon' },
  { id: 'wholesome-halo', name: 'Wholesome Halo', description: 'A rare kind reply refuses to fade.', visual: 'broken-halo', bodyRegion: 'crown', accent: '#f4e58a', rarity: 'rare' },
]

export const DEATH_CAUSE_TO_MUTATION = {
  'yarn-ball': 'cat-scratch',
  'cat-pounce': 'cat-scratch',
  'laser-sweep': 'cat-scratch',
  cat: 'cat-scratch',
  'reply-wall': 'reply-burn',
  'argument-burst': 'reply-burn',
  drama: 'reply-burn',
  'thread-split': 'thread-fracture',
  'thread-collapse': 'thread-fracture',
  'watching-eye': 'alien-eyes',
  'gravity-distortion': 'alien-eyes',
  'orbiting-shards': 'alien-eyes',
  alien: 'alien-eyes',
  'echo-overload': 'echo-core',
  echo: 'echo-core',
  'wholesome-rescue': 'wholesome-halo',
  wholesome: 'wholesome-halo',
  collision: 'thread-fracture',
  unknown: 'thread-fracture',
} as const satisfies Record<string, MutationId>

export type KnownDeathCause = keyof typeof DEATH_CAUSE_TO_MUTATION

export function normalizeDeathCause(cause: string | null | undefined): string {
  const normalized = cause?.trim().toLocaleLowerCase('en-US').replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '')
  return normalized || 'unknown'
}

export function getMutationById(id: MutationId): MutationDefinition {
  const mutation = MUTATION_CATALOG.find((entry) => entry.id === id)
  if (!mutation) throw new RangeError(`Unknown mutation: ${id}`)
  return mutation
}

export function getMutationIdForDeathCause(cause: string | null | undefined): MutationId {
  const normalized = normalizeDeathCause(cause)
  return DEATH_CAUSE_TO_MUTATION[normalized as KnownDeathCause] ?? 'thread-fracture'
}

/** Returns no mutation when the mapped mutation is already owned, preventing duplicate unlocks. */
export function getUnlockForDeathCause(
  cause: string | null | undefined,
  owned: Iterable<MutationId> = [],
): MutationDefinition | null {
  const ownedIds = new Set(owned)
  const id = getMutationIdForDeathCause(cause)
  return ownedIds.has(id) ? null : getMutationById(id)
}

export function isMutationId(value: unknown): value is MutationId {
  return typeof value === 'string' && MUTATION_CATALOG.some((entry) => entry.id === value)
}
