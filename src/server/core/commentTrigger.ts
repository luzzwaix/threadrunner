import { evaluateCommentVote, type CommentCreateEvent } from './voteEligibility'
import {
  getCurrentDailyRunConfig,
  recordVote,
  type VoteRedisLike,
} from './voteStore'

export type CommentTriggerResult =
  | { status: 'ignored'; reason: string }
  | { status: 'duplicate'; reason: 'already-voted' }
  | { status: 'recorded'; themeKey: string; tally: number }

/** Processes one immutable CommentCreate event. CommentUpdate is not subscribed. */
export async function processCommentCreate(
  redis: VoteRedisLike,
  event: CommentCreateEvent,
  blockedAuthorNames: readonly string[] = [],
): Promise<CommentTriggerResult> {
  const config = await getCurrentDailyRunConfig(redis)
  if (!config) return { status: 'ignored', reason: 'no-active-daily-run' }

  const evaluation = evaluateCommentVote(event, {
    dailyPostId: config.postId,
    blockedAuthorNames,
  })
  if (!evaluation.eligible) return { status: 'ignored', reason: evaluation.reason }

  // A delayed trigger from a previous UTC day must not enter today's tally.
  if (evaluation.utcDay !== config.votingDay) {
    return { status: 'ignored', reason: 'outside-voting-day' }
  }

  const result = await recordVote(redis, evaluation)
  if (!result.recorded) return { status: 'duplicate', reason: result.reason }
  return { status: 'recorded', themeKey: evaluation.themeKey, tally: result.tally }
}
