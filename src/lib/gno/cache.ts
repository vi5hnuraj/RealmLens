/**
 * Two-tier cache: process memory first, Upstash Redis when configured.
 * Redis is optional; the app works without it.
 */
import { Redis } from '@upstash/redis'

let redisInstance: Redis | null | undefined

function getRedis(): Redis | null {
  if (redisInstance !== undefined) return redisInstance
  const url = process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN
  if (!url || !token) {
    redisInstance = null
    return null
  }
  redisInstance = new Redis({ url, token })
  return redisInstance
}

interface Entry {
  value: unknown
  expiresAt: number
}

const memory = new Map<string, Entry>()
const MAX_ENTRIES = 200

function memoryGet<T>(key: string): T | null {
  const entry = memory.get(key)
  if (!entry) return null
  if (entry.expiresAt < Date.now()) {
    memory.delete(key)
    return null
  }
  return entry.value as T
}

function memorySet(key: string, value: unknown, ttlSeconds: number): void {
  if (memory.size >= MAX_ENTRIES) {
    const oldest = memory.keys().next().value
    if (oldest) memory.delete(oldest)
  }
  memory.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 })
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  const fromMemory = memoryGet<T>(key)
  if (fromMemory) return fromMemory

  const redis = getRedis()
  if (!redis) return null
  try {
    const value = await redis.get<T>(key)
    if (value) memorySet(key, value, 60)
    return value ?? null
  } catch {
    return null
  }
}

export async function cacheSet(
  key: string,
  value: unknown,
  ttlSeconds: number,
): Promise<void> {
  memorySet(key, value, ttlSeconds)
  const redis = getRedis()
  if (!redis) return
  try {
    await redis.set(key, value, { ex: ttlSeconds })
  } catch {
    // Cache failures never break a request.
  }
}

export function cacheKeyTx(network: string, hash: string): string {
  return `realmlens:tx:${network}:${hash}`
}

export function cacheKeyDiagnosis(network: string, hash: string): string {
  return `realmlens:diagnosis:${network}:${hash}`
}
