import { beforeEach, describe, expect, it, vi } from 'vitest'

const buildMock = vi.fn()
const cacheGetMock = vi.fn()
const cacheSetMock = vi.fn()
const checkRateLimitMock = vi.fn()

vi.mock('@/lib/gno/transaction-builder', () => ({
  buildGnoTransaction: (...args: unknown[]) => buildMock(...args),
}))

vi.mock('@/lib/gno/cache', () => ({
  cacheGet: (...args: unknown[]) => cacheGetMock(...args),
  cacheSet: (...args: unknown[]) => cacheSetMock(...args),
  cacheKeyTx: () => 'tx-key',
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

const TX = {
  hash: HASH,
  status: 'success',
  messages: [],
  signers: ['g1sender'],
  signerVerification: 'not-verified',
  signatureCount: 1,
  evidence: { transaction: 'on-chain', messages: 'unavailable' },
}

describe('GET /api/transaction', () => {
  beforeEach(() => {
    buildMock.mockReset()
    cacheGetMock.mockReset()
    cacheSetMock.mockReset()
    checkRateLimitMock.mockReset()
    checkRateLimitMock.mockResolvedValue({ allowed: true })
    cacheGetMock.mockResolvedValue(null)
    buildMock.mockResolvedValue(TX)
  })

  it('requires a hash', async () => {
    const response = await GET(request('/api/transaction'))
    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe('MISSING_HASH')
    expect(buildMock).not.toHaveBeenCalled()
  })

  it('rejects a malformed hash before any RPC call', async () => {
    const response = await GET(request('/api/transaction?hash=nope'))
    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe('INVALID_HASH')
    expect(buildMock).not.toHaveBeenCalled()
  })

  it('returns the transaction with additive intelligence fields', async () => {
    const response = await GET(request(`/api/transaction?hash=${encodeURIComponent(HASH)}&network=mainnet`))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.cached).toBe(false)
    expect(body.data.signerVerification).toBe('not-verified')
    expect(body.data.evidence.messages).toBe('unavailable')
    expect(cacheSetMock).toHaveBeenCalledWith('tx-key', TX, 300)
  })

  it('serves a cached response without calling RPC again', async () => {
    cacheGetMock.mockResolvedValue(TX)
    const response = await GET(request(`/api/transaction?hash=${encodeURIComponent(HASH)}`))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.cached).toBe(true)
    expect(buildMock).not.toHaveBeenCalled()
  })

  it('maps not found and RPC failures to stable codes', async () => {
    buildMock.mockRejectedValueOnce(new GnoRpcError('TX_NOT_FOUND', 'Transaction not found on this network.'))
    const notFound = await GET(request(`/api/transaction?hash=${encodeURIComponent(HASH)}`))
    expect(notFound.status).toBe(404)
    expect((await notFound.json()).error).toBe('TX_NOT_FOUND')

    buildMock.mockRejectedValueOnce(new GnoRpcError('RPC_UNAVAILABLE', 'RPC timeout after 12000ms'))
    const unavailable = await GET(request(`/api/transaction?hash=${encodeURIComponent(HASH)}`))
    expect(unavailable.status).toBe(503)
    expect((await unavailable.json()).error).toBe('RPC_UNAVAILABLE')
  })

  it('returns 429 when rate limited', async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false, retryAfter: 30 })
    const response = await GET(request(`/api/transaction?hash=${encodeURIComponent(HASH)}`))
    expect(response.status).toBe(429)
    expect((await response.json()).error).toBe('RATE_LIMITED')
  })

  it('returns 500 for an unexpected failure', async () => {
    buildMock.mockRejectedValueOnce(new Error('boom'))
    const response = await GET(request(`/api/transaction?hash=${encodeURIComponent(HASH)}`))
    expect(response.status).toBe(500)
    expect((await response.json()).error).toBe('INTERNAL_ERROR')
  })
})
