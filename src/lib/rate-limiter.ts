import { Redis } from '@upstash/redis'

type Action = 'transaction' | 'diagnosis' | 'realm' | 'compare' | 'analysis'

const LIMITS: Record<Action, { guest: number; windowSeconds: number }> = {
  transaction: { guest: 20, windowSeconds: 60 },
  diagnosis: { guest: 5, windowSeconds: 60 },
  realm: { guest: 20, windowSeconds: 60 },
  // One comparison spawns the Go engine, so it gets a lower budget.
  compare: { guest: 10, windowSeconds: 60 },
  // Analysis also spawns the local Go engine, so it shares the lower budget.
  analysis: { guest: 10, windowSeconds: 60 },
}

/**
 * Sliding-window rate limit. Redis is optional: without it every request is
 * allowed, which is fine for local use and previews.
 */
export async function checkRateLimit(
  identifier: string,
  action: Action,
): Promise<{ allowed: boolean; retryAfter?: number }> {
  const url = process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN
  if (!url || !token) return { allowed: true }

  const config = LIMITS[action]
  const key = `realmlens:ratelimit:${action}:${identifier}`
  const now = Math.floor(Date.now() / 1000)

  try {
    const redis = new Redis({ url, token })
    await redis.zremrangebyscore(key, 0, now - config.windowSeconds)
    const count = await redis.zcard(key)

    if (count >= config.guest) {
      return { allowed: false, retryAfter: config.windowSeconds }
    }

    await redis.zadd(key, {
      score: now,
      member: `${now}:${Math.random().toString(36).slice(2, 8)}`,
    })
    await redis.expire(key, config.windowSeconds + 1)
    return { allowed: true }
  } catch {
    return { allowed: true }
  }
}
