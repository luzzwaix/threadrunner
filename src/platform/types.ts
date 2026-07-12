import type { CommunityCommentInput, CommandVoteCounts, DailyRunConfig } from '../domain/dailyRun'
import type { ThreadRunnerProfileV1 } from '../domain/profile'

export interface PlatformUser {
  id: string
  displayName: string
  avatarUrl?: string
}

export interface CommunityComment extends CommunityCommentInput {
  score?: number
}

export interface CommunityVoteSnapshot {
  date: string
  votes: CommandVoteCounts
  updatedAt: string
}

export interface CommunityResults {
  sourceDate: string
  votes: CommandVoteCounts
  winners: { curse: 'cats'; trap: 'drama'; blessing: 'wholesome'; mutation: 'alien' }
  tomorrow: DailyRunConfig
}

export interface LeaderboardEntry {
  id: string
  userId: string
  displayName: string
  score: number
  echo: number
  date: string
  createdAt: string
}

/** Async boundary implemented locally now and by Devvit/Redis adapters later. */
export interface ThreadRunnerPlatform {
  getCurrentUser(): Promise<PlatformUser | null>
  getComments(date?: string): Promise<CommunityComment[]>
  getVoteSnapshot(date: string): Promise<CommunityVoteSnapshot | null>
  saveVoteSnapshot(snapshot: CommunityVoteSnapshot): Promise<void>
  getTodayRunConfig(date?: string): Promise<DailyRunConfig>
  getCommunityResults(date?: string): Promise<CommunityResults>
  loadProfile(): Promise<ThreadRunnerProfileV1>
  saveProfile(profile: ThreadRunnerProfileV1): Promise<void>
  getLeaderboard(limit?: number): Promise<LeaderboardEntry[]>
  submitScore(entry: LeaderboardEntry): Promise<void>
}
