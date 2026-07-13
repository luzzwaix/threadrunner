
import type { ThreadRunnerPlatform, PlatformUser, CommunityComment, CommunityVoteSnapshot, CommunityResults, LeaderboardEntry } from './types'
import type { ThreadRunnerProfileV1 } from '../domain/profile'
import type { DailyRunConfig } from '../domain/dailyRun'

export class ApiThreadRunnerPlatform implements ThreadRunnerPlatform {
  private baseUrl: string

  constructor(baseUrl: string = '/api') {
    this.baseUrl = baseUrl
  }

  async getCurrentUser(): Promise<PlatformUser | null> {
    // TODO: get current user from Devvit context! For now return mock user!
    return { id: 'mock-user-123', displayName: 'Mock User' }
  }

  async getComments(date?: string): Promise<CommunityComment[]> {
    // TODO: implement! For now return empty array!
    return []
  }

  async getVoteSnapshot(date: string): Promise<CommunityVoteSnapshot | null> {
    // TODO: implement! For now return null!
    return null
  }

  async saveVoteSnapshot(snapshot: CommunityVoteSnapshot): Promise<void> {
    // No-op for API platform - voting happens via Reddit comments!
  }

  async getTodayRunConfig(date?: string): Promise<DailyRunConfig> {
    const params = new URLSearchParams()
    if (date) params.set('date', date)
    const res = await fetch(`${this.baseUrl}/daily-run?${params.toString()}`)
    return await res.json() as DailyRunConfig
  }

  async getCommunityResults(date?: string): Promise<CommunityResults> {
    const params = new URLSearchParams()
    if (date) params.set('date', date)
    const res = await fetch(`${this.baseUrl}/community-results?${params.toString()}`)
    return await res.json() as CommunityResults
  }

  async loadProfile(): Promise<ThreadRunnerProfileV1> {
    const res = await fetch(`${this.baseUrl}/profile`)
    return await res.json() as ThreadRunnerProfileV1
  }

  async saveProfile(profile: ThreadRunnerProfileV1): Promise<void> {
    await fetch(`${this.baseUrl}/profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    })
  }

  async getLeaderboard(limit?: number): Promise<LeaderboardEntry[]> {
    const params = new URLSearchParams()
    if (limit) params.set('limit', String(limit))
    const res = await fetch(`${this.baseUrl}/leaderboard?${params.toString()}`)
    return await res.json() as LeaderboardEntry[]
  }

  async submitScore(entry: LeaderboardEntry): Promise<void> {
    await fetch(`${this.baseUrl}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...entry, runId: entry.id }),
    })
  }
}

