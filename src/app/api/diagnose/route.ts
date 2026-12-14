import { NextRequest, NextResponse } from 'next/server'
import { buildGnoTransaction } from '@/lib/gno/transaction-builder'
import { generateDiagnosis } from '@/lib/diagnosis'
import { resolveNetwork, DEFAULT_NETWORK } from '@/lib/gno/networks'
import { normalizeHash } from '@/lib/gno/hash'
import { GnoRpcError } from '@/lib/gno/rpc'
import { cacheGet, cacheKeyDiagnosis, cacheSet } from '@/lib/gno/cache'
import { checkRateLimit } from '@/lib/rate-limiter'
import type { Diagnosis } from '@/types/diagnosis'
import type { GnoTransaction } from '@/types/gno'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json(
      { error: 'INVALID_REQUEST', message: 'Body must be JSON.' },
      { status: 400 },
    )
  }

  const hashInput =
    typeof body.hash === 'string'
      ? body.hash
      : typeof body.signature === 'string'
        ? body.signature
        : ''
  const network = resolveNetwork(typeof body.network === 'string' ? body.network : null) ?? DEFAULT_NETWORK

  if (!hashInput.trim()) {
    return NextResponse.json(
      { error: 'INVALID_REQUEST', message: 'Add a transaction hash.' },
      { status: 400 },
    )
  }

  const normalized = normalizeHash(hashInput)
  if (!normalized) {
    return NextResponse.json(
      { error: 'INVALID_HASH', message: 'That is not a Gno transaction hash.' },
      { status: 400 },
    )
  }

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local'
  const limit = await checkRateLimit(ip, 'diagnosis')
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'RATE_LIMITED', message: 'Too many diagnosis requests. Wait a moment.' },
      { status: 429 },
    )
  }

  const cacheKey = cacheKeyDiagnosis(network, normalized.base64)
  const cached = await cacheGet<Diagnosis>(cacheKey)
  if (cached) {
    return NextResponse.json({ diagnosis: cached, cached: true })
  }

  try {
    const transaction: GnoTransaction = await buildGnoTransaction(hashInput, { network })
    const diagnosis = await generateDiagnosis(transaction)
    await cacheSet(cacheKey, diagnosis, 86_400)
    return NextResponse.json({ diagnosis, cached: false })
  } catch (error) {
    if (error instanceof GnoRpcError) {
      return NextResponse.json(
        { error: error.code, message: error.message },
        { status: error.code === 'TX_NOT_FOUND' ? 404 : 503 },
      )
    }
    return NextResponse.json(
      { error: 'AI_ERROR', message: 'Diagnosis could not be produced.' },
      { status: 500 },
    )
  }
}
