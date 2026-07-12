import assert from 'node:assert/strict'
import { runRedisRoundtrip } from '../src/server/core/redisHealth'
import { createMemoryRedis } from '../src/server/testing/memoryRedis'

async function testRedisRoundtrip(): Promise<string> {
  const redis = createMemoryRedis()
  const fixedNow = () => new Date('2026-07-13T12:00:00.000Z')

  const first = await runRedisRoundtrip(redis, fixedNow)
  assert.equal(first.read, first.written)
  assert.equal(first.counter, 1)

  const second = await runRedisRoundtrip(redis, fixedNow)
  assert.equal(second.counter, 2, 'counter must persist between roundtrips')

  const state = redis.dump()
  assert.equal(state['threadrunner:health:roundtrip'], first.written)
  assert.equal(state['threadrunner:health:counter'], '2')
  return `roundtrip write/read verified, counter persisted (${second.counter})`
}

async function main() {
  const results: Array<[string, string]> = []
  results.push(['redis roundtrip', await testRedisRoundtrip()])

  for (const [name, detail] of results) {
    console.log(`PASS server:${name} — ${detail}`)
  }
}

main().catch((error) => {
  console.error('SERVER TESTS FAILED')
  console.error(error)
  process.exit(1)
})
