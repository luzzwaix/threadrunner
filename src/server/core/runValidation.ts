import type { LeaderboardEntry } from '../../platform/types'

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] }

const MAX_SCORE = 1_000_000
const MAX_ECHO = 1_000_000
const MAX_RUN_ID_LENGTH = 200
const MAX_DISPLAY_NAME_LENGTH = 64
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function isBoundedNonEmptyString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength
}

function isValidCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false
  const timestamp = Date.parse(`${value}T00:00:00.000Z`)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
}

/** Rejects NaN, Infinity, non-integers, negatives, and values above max. */
function isNonNegativeIntegerWithinBounds(value: unknown, max: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= max
  )
}

/**
 * Validates an untrusted run-submission payload and forces the stored
 * userId to the authenticated Devvit identity — whatever userId the client
 * sent in the body is ignored entirely, never trusted. Malformed input is
 * rejected with explicit reasons rather than silently clamped.
 */
export function validateRunSubmission(
  body: unknown,
  authenticatedUserId: string,
): ValidationResult<LeaderboardEntry> {
  const source = record(body)
  const errors: string[] = []

  const runIdCandidate = typeof source.runId === 'string' ? source.runId : source.id
  if (!isBoundedNonEmptyString(runIdCandidate, MAX_RUN_ID_LENGTH)) {
    errors.push(`runId must be a non-empty string up to ${MAX_RUN_ID_LENGTH} characters`)
  }

  if (!isNonNegativeIntegerWithinBounds(source.score, MAX_SCORE)) {
    errors.push(`score must be a finite integer between 0 and ${MAX_SCORE}`)
  }

  if (!isNonNegativeIntegerWithinBounds(source.echo, MAX_ECHO)) {
    errors.push(`echo must be a finite integer between 0 and ${MAX_ECHO}`)
  }

  if (typeof source.date !== 'string' || !isValidCalendarDate(source.date)) {
    errors.push('date must be a valid YYYY-MM-DD calendar date')
  }

  let createdAtIso = ''
  if (source.createdAt === undefined) {
    createdAtIso = new Date().toISOString()
  } else if (typeof source.createdAt === 'string' && Number.isFinite(Date.parse(source.createdAt))) {
    createdAtIso = new Date(source.createdAt).toISOString()
  } else {
    errors.push('createdAt must be a valid ISO timestamp when provided')
  }

  if (!isBoundedNonEmptyString(source.displayName, MAX_DISPLAY_NAME_LENGTH)) {
    errors.push(`displayName must be a non-empty string up to ${MAX_DISPLAY_NAME_LENGTH} characters`)
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    value: {
      id: runIdCandidate as string,
      userId: authenticatedUserId,
      displayName: source.displayName as string,
      score: source.score as number,
      echo: source.echo as number,
      date: source.date as string,
      createdAt: createdAtIso,
    },
  }
}
