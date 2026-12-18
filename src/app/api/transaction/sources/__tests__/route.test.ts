import { beforeEach, describe, expect, it, vi } from 'vitest'

const getSourcesMock = vi.fn()
const checkRateLimitMock = vi.fn()

vi.mock('@/lib/gno/source-intelligence', () => ({
  getSourceIntelligence: (...args: unknown[]) => getSourcesMock(...args),
}))

vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}))

import { GnoRpcError } from '@/lib/gno/rpc'
import { GET } from '../route'

const HASH = 'tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo='

function request(path: string) {
  return {
    nextUrl: new URL(`http://localhost${path}`),
    headers: new Headers({ 'x-forwarded-for': '127.0.0.1' }),
  } as unknown as Parameters<typeof GET>[0]
}

const RESPONSE = {
  hash: HASH,
  network: 'mainnet',
  checkedAt: '2026-12-17T00:00:00.000Z',
  realms: [],
  traceAvailable: false,
  warnings: [],
}

describe('GET /api/transaction/sources', () => {
  beforeEach(() => {
    getSourcesMock.mockReset()
    checkRateLimitMock.mockReset()
    checkRateLimitMock.mockResolvedValue({ allowed: true })
    getSourcesMock.mockResolvedValue(RESPONSE)
  })

  it('requires a valid hash', async () => {
    const missing = await GET(request('/api/transaction/sources'))
    expect(missing.status).toBe(400)
    expect((await missing.json()).error).toBe('MISSING_HASH')

    const invalid = await GET(request('/api/transaction/sources?hash=nope'))
    expect(invalid.status).toBe(400)
    expect((await invalid.json()).error).toBe('INVALID_HASH')
    expect(getSourcesMock).not.toHaveBeenCalled()
  })

  it('returns the source intelligence response', async () => {
    const response = await GET(
      request(`/api/transaction/sources?hash=${encodeURIComponent(HASH)}&network=mainnet`),
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.hash).toBe(HASH)
    expect(body.realms).toEqual([])
    expect(getSourcesMock).toHaveBeenCalledWith(HASH, 'mainnet')
  })

  it('maps RPC failures to stable codes', async () => {
    getSourcesMock.mockRejectedValueOnce(new GnoRpcError('TX_NOT_FOUND', 'Transaction not found.'))
    const notFound = await GET(request(`/api/transaction/sources?hash=${encodeURIComponent(HASH)}`))
    expect(notFound.status).toBe(404)
    expect((await notFound.json()).error).toBe('TX_NOT_FOUND')

    getSourcesMock.mockRejectedValueOnce(new GnoRpcError('QUERY_FAILED', 'Query vm/qfile failed'))
    const queryFailed = await GET(request(`/api/transaction/sources?hash=${encodeURIComponent(HASH)}`))
    expect(queryFailed.status).toBe(503)
    expect((await queryFailed.json()).error).toBe('QUERY_FAILED')
  })

  it('returns 429 when rate limited', async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false, retryAfter: 30 })
    const response = await GET(request(`/api/transaction/sources?hash=${encodeURIComponent(HASH)}`))
    expect(response.status).toBe(429)
    expect((await response.json()).error).toBe('RATE_LIMITED')
    expect(getSourcesMock).not.toHaveBeenCalled()
  })

  it('returns 500 for an unexpected failure', async () => {
    getSourcesMock.mockRejectedValueOnce(new Error('boom'))
    const response = await GET(request(`/api/transaction/sources?hash=${encodeURIComponent(HASH)}`))
    expect(response.status).toBe(500)
    expect((await response.json()).error).toBe('INTERNAL_ERROR')
  })
})
