import { parseVoteCommand, utcDayOf, type ThemeKey } from './voteCommands'

/**
 * Structural subset of the Devvit `CommentCreate` trigger payload
 * (devvit.events.v1alpha.CommentCreate). Kept structural so the evaluator is
 * unit-testable without Devvit imports.
 */
export interface CommentCreateEvent {
  comment?: {
    id: string
    parentId: string
    postId: string
    body: string
    deleted?: boolean
    spam?: boolean
    createdAt?: number
  }
  author?: {
    id: string
    name: string
    banned?: boolean
    spam?: boolean
    suspended?: boolean
  }
  post?: { id: string }
}

export interface EligibleVote {
  eligible: true
  themeKey: ThemeKey
  authorId: string
  authorName: string
  commentId: string
  postId: string
  /** UTC day (YYYY-MM-DD) the vote belongs to, from comment creation time. */
  utcDay: string
}

export type IneligibleReason =
  | 'missing-comment'
  | 'missing-author'
  | 'comment-removed'
  | 'not-top-level'
  | 'wrong-post'
  | 'author-is-bot'
  | 'author-not-in-good-standing'
  | 'no-command'

export interface IneligibleVote {
  eligible: false
  reason: IneligibleReason
}

export type VoteEvaluation = EligibleVote | IneligibleVote

export interface EligibilityOptions {
  /** The daily post votes must target. When set, other posts are rejected. */
  dailyPostId?: string
  /** Account names that can never vote (game bot, AutoModerator, ...). */
  blockedAuthorNames?: readonly string[]
  /** Clock used when the payload has no createdAt (tests / defensive). */
  now?: () => Date
}

const DEFAULT_BLOCKED_NAMES = ['AutoModerator']

/**
 * Applies every vote rule that can be decided from the trigger payload alone.
 * One-vote-per-author-per-day dedup is enforced at the storage layer (atomic),
 * NOT here. Edits never re-count because only CommentCreate is subscribed —
 * there is no CommentUpdate handler by design.
 */
export function evaluateCommentVote(
  event: CommentCreateEvent,
  options: EligibilityOptions = {},
): VoteEvaluation {
  const { comment, author } = event
  if (!comment) return { eligible: false, reason: 'missing-comment' }
  if (!author) return { eligible: false, reason: 'missing-author' }
  if (comment.deleted || comment.spam) return { eligible: false, reason: 'comment-removed' }

  // Top-level only: the parent of a top-level comment is the post itself (t3_*).
  // Replies have a t1_* parent and never count.
  if (comment.parentId !== comment.postId) return { eligible: false, reason: 'not-top-level' }

  if (options.dailyPostId && comment.postId !== options.dailyPostId) {
    return { eligible: false, reason: 'wrong-post' }
  }

  const blockedNames = new Set(
    [...DEFAULT_BLOCKED_NAMES, ...(options.blockedAuthorNames ?? [])].map((n) => n.toLowerCase()),
  )
  if (blockedNames.has(author.name.toLowerCase())) {
    return { eligible: false, reason: 'author-is-bot' }
  }
  if (author.banned || author.spam || author.suspended) {
    return { eligible: false, reason: 'author-not-in-good-standing' }
  }

  const themeKey = parseVoteCommand(comment.body)
  if (!themeKey) return { eligible: false, reason: 'no-command' }

  const createdMs = comment.createdAt ?? (options.now ?? (() => new Date()))().getTime()
  return {
    eligible: true,
    themeKey,
    authorId: author.id,
    authorName: author.name,
    commentId: comment.id,
    postId: comment.postId,
    utcDay: utcDayOf(createdMs),
  }
}
