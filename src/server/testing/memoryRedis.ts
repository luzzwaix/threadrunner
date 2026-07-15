import type { RedisLike } from '../core/redisHealth'
import type { VoteRedisLike, VoteTransaction } from '../core/voteStore'

export type MemoryRedis = RedisLike & VoteRedisLike & {
  dump(): Record<string, string>
  dumpHash(key: string): Record<string, string>
}

/** In-memory Redis subset used by local tests and browser-mode fallback. */
export function createMemoryRedis(): MemoryRedis {
  const store = new Map<string, string>()
  const hashes = new Map<string, Map<string, string>>()
  const versions = new Map<string, number>()

  const bump = (key: string) => versions.set(key, (versions.get(key) ?? 0) + 1)
  const hashFor = (key: string) => {
    let hash = hashes.get(key)
    if (!hash) {
      hash = new Map()
      hashes.set(key, hash)
    }
    return hash
  }

  const api: MemoryRedis = {
    async get(key) {
      return store.get(key)
    },
    async set(key, value) {
      store.set(key, value)
      bump(key)
      return 'OK'
    },
    async incrBy(key, amount) {
      const current = Number(store.get(key) ?? '0')
      if (!Number.isFinite(current)) throw new Error(`Value at ${key} is not a number`)
      const next = current + amount
      store.set(key, String(next))
      bump(key)
      return next
    },
    async del(...keys) {
      let removed = 0
      for (const key of keys) {
        if (store.delete(key)) removed += 1
        if (hashes.delete(key)) removed += 1
        bump(key)
      }
      return removed
    },
    async hGet(key, field) {
      return hashes.get(key)?.get(field)
    },
    async hGetAll(key) {
      return Object.fromEntries(hashes.get(key) ?? [])
    },
    async watch(...keys) {
      const watched = new Map(keys.map((key) => [key, versions.get(key) ?? 0]))
      const operations: Array<() => unknown> = []
      let inMulti = false

      const transaction: VoteTransaction = {
        async multi() {
          inMulti = true
        },
        async get(key) {
          if (!inMulti) throw new Error('MULTI must be called before queueing commands')
          operations.push(() => store.get(key))
          return transaction
        },
        async set(key, value) {
          if (!inMulti) throw new Error('MULTI must be called before queueing commands')
          operations.push(() => {
            store.set(key, value)
            bump(key)
            return 'OK'
          })
          return transaction
        },
        async del(...keys) {
          if (!inMulti) throw new Error('MULTI must be called before queueing commands')
          operations.push(() => {
            let removed = 0
            for (const key of keys) {
              if (store.delete(key)) removed +=1
              if (hashes.delete(key)) removed +=1
              bump(key)
            }
            return removed
          })
          return transaction
        },
        async hGet(key, field) {
          if (!inMulti) throw new Error('MULTI must be called before queueing commands')
          operations.push(() => hashes.get(key)?.get(field))
          return transaction
        },
        async hGetAll(key) {
          if (!inMulti) throw new Error('MULTI must be called before queueing commands')
          operations.push(() => Object.fromEntries(hashes.get(key) ?? []))
          return transaction
        },
        async hSet(key, values) {
          if (!inMulti) throw new Error('MULTI must be called before queueing commands')
          operations.push(() => {
            const hash = hashFor(key)
            let added = 0
            for (const [field, value] of Object.entries(values)) {
              if (!hash.has(field)) added += 1
              hash.set(field, value)
            }
            bump(key)
            return added
          })
          return transaction
        },
        async hIncrBy(key, field, amount) {
          if (!inMulti) throw new Error('MULTI must be called before queueing commands')
          operations.push(() => {
            const hash = hashFor(key)
            const current = Number(hash.get(field) ?? '0')
            if (!Number.isFinite(current)) throw new Error(`Hash value at ${key}.${field} is not a number`)
            const next = current + amount
            hash.set(field, String(next))
            bump(key)
            return next
          })
          return transaction
        },
        async exec() {
          for (const [key, version] of watched) {
            if ((versions.get(key) ?? 0) !== version) return null
          }
          return operations.map((operation) => operation())
        },
        async discard() {
          operations.length = 0
        },
      }
      return transaction
    },
    dump() {
      return Object.fromEntries(store)
    },
    dumpHash(key) {
      return Object.fromEntries(hashes.get(key) ?? [])
    },
  }

  return api
}
