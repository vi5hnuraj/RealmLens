import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const redisCalls = {
  constructed: 0,
  zcardValue: 0,
  shouldThrow: false,
}

vi.mock('@upstash/redis', () => ({
  Redis: class {
    constructor() {
      redisCalls.constructed += 1
    }
    async zremrangebyscore() {
      if (redisCalls.shouldThrow) throw new Error('redis down')
      return 0
    }
    async zcard() {
      if (redisCalls.shouldThrow) throw new Error('redis down')
      return redisCalls.zcardValue
    }
    async zadd() {
      if (redisCalls.shouldThrow) throw new Error('redis down')
      return 1
    }
    async expire() {
      if (redisCalls.shouldThrow) throw new Error('redis down')
      return 1
    }
  },
}))

import { checkRateLimit } from '../rate-limiter'

describe('checkRateLimit', () => {
  beforeEach(() => {
    redisCalls.constructed = 0
    redisCalls.zcardValue = 0
    redisCalls.shouldThrow = false
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('allows every request when Redis is not configured', async () => {
    const result = await checkRateLimit('127.0.0.1', 'compare')
    expect(result.allowed).toBe(true)
    expect(redisCalls.constructed).toBe(0)
  })

  it('allows a request below the compare limit', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.example')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token')
    redisCalls.zcardValue = 9
    const result = await checkRateLimit('127.0.0.1', 'compare')
    expect(result.allowed).toBe(true)
    expect(redisCalls.constructed).toBe(1)
  })

  it('blocks a request at the compare limit', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.example')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token')
    redisCalls.zcardValue = 10
    const result = await checkRateLimit('127.0.0.1', 'compare')
    expect(result.allowed).toBe(false)
    expect(result.retryAfter).toBe(60)
  })

  it('keeps the older transaction and realm limits unchanged', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.example')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token')
    redisCalls.zcardValue = 20
    expect((await checkRateLimit('ip', 'transaction')).allowed).toBe(false)
    expect((await checkRateLimit('ip', 'realm')).allowed).toBe(false)
    redisCalls.zcardValue = 5
    expect((await checkRateLimit('ip', 'diagnosis')).allowed).toBe(false)
  })

  it('fails open when Redis throws', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.example')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token')
    redisCalls.shouldThrow = true
    const result = await checkRateLimit('127.0.0.1', 'compare')
    expect(result.allowed).toBe(true)
  })
})
