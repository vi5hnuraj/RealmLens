import { NextRequest, NextResponse } from 'next/server'
import { buildGnoTransaction } from '@/lib/gno/transaction-builder'
import { resolveNetwork, DEFAULT_NETWORK } from '@/lib/gno/networks'
import { GnoRpcError } from '@/lib/gno/rpc'
import { normalizeHash } from '@/lib/gno/hash'
import { cacheGet, cacheKeyTx, cacheSet } from '@/lib/gno/cache'
import { checkRateLimit } from '@/lib/rate-limiter'
import type { GnoTransaction } from '@/types/gno'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const STATUS_MAP: Record<string, number> = {
  TX_NOT_FOUND: 404,
  NOT_FOUND: 400,
  QUERY_FAILED: 503,
  RATE_LIMITED: 429,
  RPC_UNAVAILABLE: 503,
  BAD_RESPONSE: 502,
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const hashInput = params.get('hash') ?? params.get('sig') ?? ''
  const network = resolveNetwork(params.get('network')) ?? DEFAULT_NETWORK

  if (!hashInput.trim()) {
    return NextResponse.json(
      { error: 'MISSING_HASH', message: 'Add a transaction hash.' },
      { status: 400 },
    )
  }

  const normalized = normalizeHash(hashInput)
  if (!normalized) {
    return NextResponse.json(
      {
        error: 'INVALID_HASH',
        message: 'That is not a Gno transaction hash. Paste the base64 hash or a gnoweb /tx link.',
      },
      { status: 400 },
    )
  }

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local'
  const limit = await checkRateLimit(ip, 'transaction')
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'RATE_LIMITED', message: 'Too many requests. Wait a moment.', retryAfter: limit.retryAfter },
      { status: 429 },
    )
  }

  const key = cacheKeyTx(network, normalized.base64)
  const cached = await cacheGet<GnoTransaction>(key)
  if (cached) {
    return NextResponse.json({ data: cached, cached: true })
  }

  try {
    const data = await buildGnoTransaction(hashInput, { network })
    await cacheSet(key, data, 300)
    return NextResponse.json({ data, cached: false })
  } catch (error) {
    if (error instanceof GnoRpcError) {
      return NextResponse.json(
        { error: error.code, message: error.message, detail: error.detail },
        { status: STATUS_MAP[error.code] ?? 502 },
      )
    }
    console.error('transaction route failed', error)
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: 'Unexpected error while reading the transaction.' },
      { status: 500 },
    )
  }
}
