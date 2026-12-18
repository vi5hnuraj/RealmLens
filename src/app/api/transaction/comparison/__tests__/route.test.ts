import { beforeEach, describe, expect, it, vi } from 'vitest'

const compareMock = vi.fn()
const checkRateLimitMock = vi.fn()

vi.mock('@/lib/gno/comparison', () => ({
  getTransactionComparison: (...args: unknown[]) => compareMock(...args),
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
  traceId: 'txcompare',
  localAvailable: true,
  localReproduction: true,
  historicalReplay: false,
  missingHistoricalState: ['Exact historical chain state is not available.'],
  items: [],
  mismatches: [],
  warnings: [],
}

describe('GET /api/transaction/comparison', () => {
  beforeEach(() => {
    compareMock.mockReset()
    checkRateLimitMock.mockReset()
    checkRateLimitMock.mockResolvedValue({ allowed: true })
    compareMock.mockResolvedValue(RESPONSE)
  })

  it('validates hash and trace id', async () => {
    const missing = await GET(request('/api/transaction/comparison'))
    expect(missing.status).toBe(400)
    expect((await missing.json()).error).toBe('INVALID_REQUEST')

    const invalidHash = await GET(request('/api/transaction/comparison?hash=nope'))
    expect(invalidHash.status).toBe(400)
    expect((await invalidHash.json()).error).toBe('INVALID_REQUEST')

    const invalidTrace = await GET(
      request(`/api/transaction/comparison?hash=${encodeURIComponent(HASH)}&traceId=${encodeURIComponent('../bad')}`),
    )
    expect(invalidTrace.status).toBe(400)
    expect((await invalidTrace.json()).error).toBe('INVALID_REQUEST')
    expect(compareMock).not.toHaveBeenCalled()
  })

  it('returns typed comparison items and passes the optional trace id', async () => {
    const response = await GET(
      request(
        `/api/transaction/comparison?hash=${encodeURIComponent(HASH)}&network=mainnet&traceId=txcompare`,
      ),
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.items).toEqual([])
    expect(body.historicalReplay).toBe(false)
    expect(compareMock).toHaveBeenCalledWith(HASH, 'mainnet', { traceId: 'txcompare' })
  })

  it('passes a null trace id when none is requested', async () => {
    const response = await GET(
      request(`/api/transaction/comparison?hash=${encodeURIComponent(HASH)}`),
    )
    expect(response.status).toBe(200)
    expect(compareMock).toHaveBeenCalledWith(HASH, 'mainnet', { traceId: null })
  })

  it('maps RPC and query failures to stable codes', async () => {
    compareMock.mockRejectedValueOnce(new GnoRpcError('TX_NOT_FOUND', 'Transaction not found.'))
    const notFound = await GET(request(`/api/transaction/comparison?hash=${encodeURIComponent(HASH)}`))
    expect(notFound.status).toBe(404)
    expect((await notFound.json()).error).toBe('TX_NOT_FOUND')

    compareMock.mockRejectedValueOnce(new GnoRpcError('QUERY_FAILED', 'Query failed'))
    const queryFailed = await GET(request(`/api/transaction/comparison?hash=${encodeURIComponent(HASH)}`))
    expect(queryFailed.status).toBe(503)
    expect((await queryFailed.json()).error).toBe('QUERY_FAILED')

    const invalid = new Error('Invalid trace id.') as Error & { code?: string }
    invalid.code = 'INVALID_REQUEST'
    compareMock.mockRejectedValueOnce(invalid)
    const badRequest = await GET(request(`/api/transaction/comparison?hash=${encodeURIComponent(HASH)}`))
    expect(badRequest.status).toBe(400)
    expect((await badRequest.json()).error).toBe('INVALID_REQUEST')
  })

  it('returns 429 when rate limited', async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false, retryAfter: 30 })
    const response = await GET(request(`/api/transaction/comparison?hash=${encodeURIComponent(HASH)}`))
    expect(response.status).toBe(429)
    expect((await response.json()).error).toBe('RATE_LIMITED')
    expect(compareMock).not.toHaveBeenCalled()
  })

  it('returns 500 for an unexpected failure', async () => {
    compareMock.mockRejectedValueOnce(new Error('boom'))
    const response = await GET(request(`/api/transaction/comparison?hash=${encodeURIComponent(HASH)}`))
    expect(response.status).toBe(500)
    expect((await response.json()).error).toBe('INTERNAL_ERROR')
  })
})
