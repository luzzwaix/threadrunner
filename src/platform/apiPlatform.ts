
import type { ThreadRunnerPlatform, PlatformUser, CommunityComment, CommunityVoteSnapshot, CommunityResults, LeaderboardEntry } from './types'
import type { ThreadRunnerProfileV1 } from '../domain/profile'
import type { DailyRunConfig } from '../domain/dailyRun'

async function parseJsonOrThrow<T>(res: Response, endpoint: string): Promise<T> {
  if (!res.ok) {
    throw new Error(`ApiThreadRunnerPlatform: ${endpoint} failed with HTTP ${res.status}`)
  }
  return (await res.json()) as T
}

export class ApiThreadRunnerPlatform implements ThreadRunnerPlatform {
  private baseUrl: string

  constructor(baseUrl: string = '/api') {
    this.baseUrl = baseUrl
  }

  async getCurrentUser(): Promise<PlatformUser | null> {
    // Devvit resolves the real user server-side from request context. There
    // is no /api/me endpoint in this pass, so fail explicitly instead of
    // returning a fake identity that would silently mask the missing route.
    throw new Error('ApiThreadRunnerPlatform.getCurrentUser is not implemented: no /api/me endpoint in this pass')
  }

  async getComments(date?: string): Promise<CommunityComment[]> {
    throw new Error(
      `ApiThreadRunnerPlatform.getComments is not implemented: no /api/comments endpoint in this pass (requested date: ${date ?? 'current'})`,
    )
  }

  async getVoteSnapshot(date: string): Promise<CommunityVoteSnapshot | null> {
    throw new Error(
      `ApiThreadRunnerPlatform.getVoteSnapshot is not implemented: no /api/vote-snapshot endpoint in this pass (requested date: ${date})`,
    )
  }

  async saveVoteSnapshot(snapshot: CommunityVoteSnapshot): Promise<void> {
    // Intentional no-op: voting happens via real Reddit comments server-side
    // (see /internal/triggers/on-comment-create), so there is nothing for
    // the client to persist. The parameter is kept for interface
    // compatibility and referenced here so it is not flagged as dead input.
    void snapshot
  }

  async getTodayRunConfig(date?: string): Promise<DailyRunConfig> {
    const params = new URLSearchParams()
    if (date) params.set('date', date)
    const endpoint = `${this.baseUrl}/daily-run?${params.toString()}`
    const res = await fetch(endpoint)
    return parseJsonOrThrow<DailyRunConfig>(res, endpoint)
  }

  async getCommunityResults(date?: string): Promise<CommunityResults> {
    const params = new URLSearchParams()
    if (date) params.set('date', date)
    const endpoint = `${this.baseUrl}/community-results?${params.toString()}`
    const res = await fetch(endpoint)
    return parseJsonOrThrow<CommunityResults>(res, endpoint)
  }

  async loadProfile(): Promise<ThreadRunnerProfileV1> {
    const endpoint = `${this.baseUrl}/profile`
    const res = await fetch(endpoint)
    return parseJsonOrThrow<ThreadRunnerProfileV1>(res, endpoint)
  }

  async saveProfile(profile: ThreadRunnerProfileV1): Promise<void> {
    const endpoint = `${this.baseUrl}/profile`
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    })
    if (!res.ok) {
      throw new Error(`ApiThreadRunnerPlatform: POST ${endpoint} failed with HTTP ${res.status}`)
    }
  }

  async getLeaderboard(limit?: number): Promise<LeaderboardEntry[]> {
    const params = new URLSearchParams()
    if (limit) params.set('limit', String(limit))
    const endpoint = `${this.baseUrl}/leaderboard?${params.toString()}`
    const res = await fetch(endpoint)
    return parseJsonOrThrow<LeaderboardEntry[]>(res, endpoint)
  }

  async submitScore(entry: LeaderboardEntry): Promise<void> {
    const endpoint = `${this.baseUrl}/run`
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...entry, runId: entry.id }),
    })
    if (!res.ok) {
      throw new Error(`ApiThreadRunnerPlatform: POST ${endpoint} failed with HTTP ${res.status}`)
    }
  }
}
