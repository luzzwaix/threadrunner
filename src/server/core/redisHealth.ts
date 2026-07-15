/**
 * Minimal Redis read/write verification, kept free of Devvit imports so the
 * same logic runs against the real `@devvit/web/server` client in production
 * and against an in-memory mock in local tests.
 */
export interface RedisLike {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<string | void>
  incrBy(key: string, amount: number): Promise<number>
  del(...keys: string[]): Promise<number | void>
}

export interface RedisRoundtripResult {
  key: string
  written: string
  read: string
  counter: number
  summary: string
}

const HEALTH_KEY = 'threadrunner:health:roundtrip'
const HEALTH_COUNTER_KEY = 'threadrunner:health:counter'

/** Writes a timestamp, reads it back, and increments a persistent counter. */
export async function runRedisRoundtrip(
  redis: RedisLike,
  now: () => Date = () => new Date(),
): Promise<RedisRoundtripResult> {
  const written = now().toISOString()
  await redis.set(HEALTH_KEY, written)
  const read = await redis.get(HEALTH_KEY)
  if (read !== written) {
    throw new Error(`Redis roundtrip mismatch: wrote "${written}" but read "${String(read)}"`)
  }
  const counter = await redis.incrBy(HEALTH_COUNTER_KEY, 1)
  return {
    key: HEALTH_KEY,
    written,
    read,
    counter,
    summary: `write/read ok at ${written}, counter=${counter}`,
  }
}
