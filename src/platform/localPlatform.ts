import {
  calculateTomorrowConfig,
  countCommandVotes,
  normalizeDailyDate,
  parseCommunityCommands,
} from '../domain/dailyRun'
import {
  loadProfile as loadStoredProfile,
  saveProfile as saveStoredProfile,
  type ProfileStorage,
  type ThreadRunnerProfileV1,
} from '../domain/profile'
import { getMockCommunityComments, MOCK_CURRENT_USER } from '../data/mockCommunity'
import type {
  CommunityComment,
  CommunityResults,
  CommunityVoteSnapshot,
  LeaderboardEntry,
  PlatformUser,
  ThreadRunnerPlatform,
} from './types'

const VOTE_KEY_PREFIX = 'threadrunner.votes.v1.'
const LEADERBOARD_KEY = 'threadrunner.leaderboard.v1'

export class MemoryStorage implements ProfileStorage {
  private readonly values = new Map<string, string>()
  getItem(key: string): string | null { return this.values.get(key) ?? null }
  setItem(key: string, value: string): void { this.values.set(key, value) }
  removeItem(key: string): void { this.values.delete(key) }
}

export interface LocalPlatformOptions {
  storage?: ProfileStorage
  currentUser?: PlatformUser | null
  comments?: readonly CommunityComment[]
  now?: () => Date
}

function defaultStorage(): ProfileStorage {
  try {
    if (typeof window !== 'undefined') return window.localStorage
  } catch { /* in-memory fallback below */ }
  return new MemoryStorage()
}

function previousUtcDay(day: string): string {
  const value = new Date(`${day}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() - 1)
  return value.toISOString().slice(0, 10)
}

function readJson<T>(storage: ProfileStorage, key: string, fallback: T): T {
  try {
    const value = storage.getItem(key)
    return value ? JSON.parse(value) as T : fallback
  } catch {
    return fallback
  }
}

export function createLocalPlatform(options: LocalPlatformOptions = {}): ThreadRunnerPlatform {
  const storage = options.storage ?? defaultStorage()
  const currentUser = options.currentUser === undefined ? MOCK_CURRENT_USER : options.currentUser
  const now = options.now ?? (() => new Date())

  const getComments = async (date?: string): Promise<CommunityComment[]> => {
    const day = normalizeDailyDate(date ?? now())
    const comments = options.comments ?? getMockCommunityComments(day)
    return comments.map((comment) => ({ ...comment }))
  }

  return {
    async getCurrentUser() { return currentUser ? { ...currentUser } : null },
    getComments,
    async getVoteSnapshot(date) {
      const day = normalizeDailyDate(date)
      return readJson<CommunityVoteSnapshot | null>(storage, `${VOTE_KEY_PREFIX}${day}`, null)
    },
    async saveVoteSnapshot(snapshot) {
      storage.setItem(`${VOTE_KEY_PREFIX}${normalizeDailyDate(snapshot.date)}`, JSON.stringify(snapshot))
    },
    async getTodayRunConfig(date) {
      const day = normalizeDailyDate(date ?? now())
      const sourceDate = previousUtcDay(day)
      const comments = await getComments(sourceDate)
      const votes = countCommandVotes(parseCommunityCommands(comments))
      return calculateTomorrowConfig(votes, sourceDate)
    },
    async getCommunityResults(date) {
      const sourceDate = normalizeDailyDate(date ?? now())
      const comments = await getComments(sourceDate)
      const votes = countCommandVotes(parseCommunityCommands(comments))
      const snapshot: CommunityVoteSnapshot = { date: sourceDate, votes, updatedAt: now().toISOString() }
      // Persisting the deterministic local result exercises the same vote-storage boundary as Devvit.
      storage.setItem(`${VOTE_KEY_PREFIX}${sourceDate}`, JSON.stringify(snapshot))
      const result: CommunityResults = {
        sourceDate,
        votes,
        winners: { curse: 'cats', trap: 'drama', blessing: 'wholesome', mutation: 'alien' },
        tomorrow: calculateTomorrowConfig(votes, sourceDate),
      }
      return result
    },
    async loadProfile() { return loadStoredProfile(storage) },
    async saveProfile(profile: ThreadRunnerProfileV1) {
      if (!saveStoredProfile(profile, storage)) throw new Error('Unable to persist local ThreadRunner profile')
    },
    async getLeaderboard(limit = 10) {
      const entries = readJson<LeaderboardEntry[]>(storage, LEADERBOARD_KEY, [])
      return entries.sort((a, b) => b.score - a.score || b.echo - a.echo || a.createdAt.localeCompare(b.createdAt)).slice(0, Math.max(0, limit))
    },
    async submitScore(entry) {
      const entries = readJson<LeaderboardEntry[]>(storage, LEADERBOARD_KEY, []).filter((item) => item.id !== entry.id)
      entries.push({ ...entry, score: Math.max(0, Math.floor(entry.score)), echo: Math.max(0, Math.floor(entry.echo)) })
      entries.sort((a, b) => b.score - a.score || b.echo - a.echo || a.createdAt.localeCompare(b.createdAt))
      storage.setItem(LEADERBOARD_KEY, JSON.stringify(entries.slice(0, 100)))
    },
  }
}
