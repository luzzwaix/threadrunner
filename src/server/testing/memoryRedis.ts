import type { RedisLike } from '../core/redisHealth'

/** In-memory RedisLike used by local tests and the browser-mode fallback. */
export function createMemoryRedis(): RedisLike & { dump(): Record<string, string> } {
  const store = new Map<string, string>()
  return {
    async get(key) {
      return store.get(key)
    },
    async set(key, value) {
      store.set(key, value)
    },
    async incrBy(key, amount) {
      const current = Number(store.get(key) ?? '0')
      if (!Number.isFinite(current)) throw new Error(`Value at ${key} is not a number`)
      const next = current + amount
      store.set(key, String(next))
      return next
    },
    async del(...keys) {
      let removed = 0
      for (const key of keys) if (store.delete(key)) removed += 1
      return removed
    },
    dump() {
      return Object.fromEntries(store)
    },
  }
}
