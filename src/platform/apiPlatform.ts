
import type { ThreadRunnerPlatform, PlatformUser, CommunityComment, CommunityVoteSnapshot, CommunityResults, LeaderboardEntry } from './types'
import type { ThreadRunnerProfileV1 } from '../domain/profile'
import type { DailyRunConfig } from '../domain/dailyRun'

async function parseJsonOrThrow<T>(res: Response, endpoint: string): Promise<T> {
  if (!res.ok) {
    throw new ApiPlatformError(endpoint, res.status)
  }
  return (await res.json()) as T
}

export class ApiPlatformError extends Error {
  constructor(public readonly endpoint: string, public readonly status: number) {
    super(`ApiThreadRunnerPlatform: ${endpoint} failed with HTTP ${status}`)
    this.name = 'ApiPlatformError'
  }
}

export class ApiThreadRunnerPlatform implements ThreadRunnerPlatform {
  private baseUrl: string

  constructor(baseUrl: string = '/api') {
    this.baseUrl = baseUrl
  }

  private endpoint(path: string, params?: URLSearchParams): string {
    const query = params?.toString()
    return `${this.baseUrl}/${path}${query ? `?${query}` : ''}`
  }

  async getCurrentUser(): Promise<PlatformUser | null> {
    const endpoint = this.endpoint('me')
    const res = await fetch(endpoint)
    return parseJsonOrThrow<PlatformUser>(res, endpoint)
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
    const endpoint = this.endpoint('daily-run', params)
    const res = await fetch(endpoint)
    return parseJsonOrThrow<DailyRunConfig>(res, endpoint)
  }

  async getCommunityResults(date?: string): Promise<CommunityResults> {
    const params = new URLSearchParams()
    if (date) params.set('date', date)
    const endpoint = this.endpoint('community-results', params)
    const res = await fetch(endpoint)
    return parseJsonOrThrow<CommunityResults>(res, endpoint)
  }

  async loadProfile(): Promise<ThreadRunnerProfileV1> {
    const endpoint = this.endpoint('profile')
    const res = await fetch(endpoint)
    return parseJsonOrThrow<ThreadRunnerProfileV1>(res, endpoint)
  }

  async saveProfile(profile: ThreadRunnerProfileV1): Promise<void> {
    const endpoint = this.endpoint('profile')
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    })
    if (!res.ok) {
      throw new ApiPlatformError(`POST ${endpoint}`, res.status)
    }
  }

  async getLeaderboard(limit?: number): Promise<LeaderboardEntry[]> {
    const params = new URLSearchParams()
    if (limit) params.set('limit', String(limit))
    const endpoint = this.endpoint('leaderboard', params)
    const res = await fetch(endpoint)
    return parseJsonOrThrow<LeaderboardEntry[]>(res, endpoint)
  }

  async submitScore(entry: LeaderboardEntry): Promise<void> {
    const endpoint = this.endpoint('run')
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runId: entry.id,
        score: entry.score,
        echo: entry.echo,
        date: entry.date,
      }),
    })
    // A retry after a lost response is already durably recorded server-side.
    if (res.status === 409) return
    if (!res.ok) throw new ApiPlatformError(`POST ${endpoint}`, res.status)
  }
}
