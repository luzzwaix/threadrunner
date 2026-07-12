export const COMMAND_WHITELIST = {
  curse: ['cats'],
  trap: ['drama'],
  bless: ['wholesome'],
  mutate: ['alien'],
} as const

export type CommandKind = keyof typeof COMMAND_WHITELIST
export type CurseId = (typeof COMMAND_WHITELIST.curse)[number]
export type TrapId = (typeof COMMAND_WHITELIST.trap)[number]
export type BlessingId = (typeof COMMAND_WHITELIST.bless)[number]
export type MutationThemeId = (typeof COMMAND_WHITELIST.mutate)[number]
export type CommandValue = CurseId | TrapId | BlessingId | MutationThemeId

export interface CommunityCommentInput {
  id: string
  body: string
  authorId?: string | null
  author?: string | null
  createdAt?: string
}

export interface ParsedCommunityCommand {
  kind: CommandKind
  value: CommandValue
  commentId: string
  voterId: string
  createdAt?: string
  line: number
}

export interface CommandVoteCounts {
  curse: Record<CurseId, number>
  trap: Record<TrapId, number>
  bless: Record<BlessingId, number>
  mutate: Record<MutationThemeId, number>
  total: number
  uniqueVoters: number
}

export interface DailyRunConfig {
  curse: CurseId
  trap: TrapId
  blessing: BlessingId
  mutation: MutationThemeId
  seed: string
  date: string
}

const COMMAND_PATTERN = /^!(curse|trap|bless|mutate)[\t ]+([a-z][a-z0-9-]*)$/i

function isAllowedCommand(kind: CommandKind, value: string): value is CommandValue {
  return (COMMAND_WHITELIST[kind] as readonly string[]).includes(value)
}

function voterIdFor(comment: CommunityCommentInput): string {
  const identity = comment.authorId?.trim() || comment.author?.trim()
  return identity ? `author:${identity.toLocaleLowerCase('en-US')}` : `comment:${comment.id}`
}

/** Parses exact, standalone command lines. Extra words, punctuation and unknown values are rejected. */
export function parseCommunityCommands(
  comments: readonly CommunityCommentInput[],
): ParsedCommunityCommand[] {
  const commands: ParsedCommunityCommand[] = []

  for (const comment of comments) {
    if (!comment.id || typeof comment.body !== 'string') continue
    const voterId = voterIdFor(comment)
    for (const [lineIndex, rawLine] of comment.body.split(/\r?\n/).entries()) {
      const match = COMMAND_PATTERN.exec(rawLine.trim())
      if (!match) continue
      const kind = match[1].toLocaleLowerCase('en-US') as CommandKind
      const value = match[2].toLocaleLowerCase('en-US')
      if (!isAllowedCommand(kind, value)) continue
      commands.push({
        kind,
        value,
        commentId: comment.id,
        voterId,
        createdAt: comment.createdAt,
        line: lineIndex + 1,
      })
    }
  }

  return commands
}

/** Counts the last valid vote from each voter in each category. */
export function countCommandVotes(commands: readonly ParsedCommunityCommand[]): CommandVoteCounts {
  const deduped = new Map<string, ParsedCommunityCommand>()
  for (const command of commands) deduped.set(`${command.voterId}\u0000${command.kind}`, command)

  const votes: CommandVoteCounts = {
    curse: { cats: 0 },
    trap: { drama: 0 },
    bless: { wholesome: 0 },
    mutate: { alien: 0 },
    total: 0,
    uniqueVoters: 0,
  }
  const voters = new Set<string>()

  for (const command of deduped.values()) {
    voters.add(command.voterId)
    if (command.kind === 'curse' && command.value === 'cats') votes.curse.cats += 1
    if (command.kind === 'trap' && command.value === 'drama') votes.trap.drama += 1
    if (command.kind === 'bless' && command.value === 'wholesome') votes.bless.wholesome += 1
    if (command.kind === 'mutate' && command.value === 'alien') votes.mutate.alien += 1
    votes.total += 1
  }
  votes.uniqueVoters = voters.size
  return votes
}

export function normalizeDailyDate(input: Date | string = new Date()): string {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input)) {
    const parsed = new Date(`${input}T00:00:00.000Z`)
    if (!Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === input) return input
    throw new RangeError(`Invalid daily date: ${input}`)
  }
  const parsed = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(parsed.valueOf())) throw new RangeError(`Invalid daily date: ${String(input)}`)
  return parsed.toISOString().slice(0, 10)
}

function addUtcDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

export function stableHash(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function getDailySeed(
  date: Date | string = new Date(),
  modifiers: Pick<DailyRunConfig, 'curse' | 'trap' | 'blessing' | 'mutation'> = {
    curse: 'cats',
    trap: 'drama',
    blessing: 'wholesome',
    mutation: 'alien',
  },
): string {
  const day = normalizeDailyDate(date)
  const source = `${day}|${modifiers.curse}|${modifiers.trap}|${modifiers.blessing}|${modifiers.mutation}`
  return `threadrunner-${day}-${stableHash(source)}`
}

/** `date` is the voting day; the returned config is for the following UTC day. */
export function calculateTomorrowConfig(votes: CommandVoteCounts, date: Date | string): DailyRunConfig {
  // The whitelist intentionally contains only gameplay-supported modifiers. Keeping the vote
  // argument in the API makes the selection layer ready for additional approved variants.
  void votes
  const tomorrow = addUtcDays(normalizeDailyDate(date), 1)
  const modifiers = { curse: 'cats', trap: 'drama', blessing: 'wholesome', mutation: 'alien' } as const
  return { ...modifiers, date: tomorrow, seed: getDailySeed(tomorrow, modifiers) }
}

export function getTodayRunConfig(date: Date | string = new Date()): DailyRunConfig {
  const day = normalizeDailyDate(date)
  const modifiers = { curse: 'cats', trap: 'drama', blessing: 'wholesome', mutation: 'alien' } as const
  return { ...modifiers, date: day, seed: getDailySeed(day, modifiers) }
}
