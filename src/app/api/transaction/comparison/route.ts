import { NextRequest, NextResponse } from 'next/server'
import { getTransactionComparison } from '@/lib/gno/comparison'
import { resolveNetwork, DEFAULT_NETWORK } from '@/lib/gno/networks'
import { GnoRpcError } from '@/lib/gno/rpc'
import { normalizeHash } from '@/lib/gno/hash'
import { isValidTraceId } from '@/lib/gno/trace-store'
import {
  findLatestReconstructionForTransaction,
  isValidReconstructionId,
  loadReconstructionRecord,
} from '@/lib/reconstruct/record-store'
import { checkRateLimit } from '@/lib/rate-limiter'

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
  const traceId = (params.get('traceId') ?? '').trim()
  const reconstructionId = (params.get('reconstructionId') ?? '').trim()

  if (!hashInput.trim()) {
    return NextResponse.json(
      { error: 'INVALID_REQUEST', message: 'Add a transaction hash.' },
      { status: 400 },
    )
  }
  const normalized = normalizeHash(hashInput)
  if (!normalized) {
    return NextResponse.json(
      { error: 'INVALID_REQUEST', message: 'That is not a valid Gno transaction hash.' },
      { status: 400 },
    )
  }
  if (traceId && !isValidTraceId(traceId)) {
    return NextResponse.json(
      { error: 'INVALID_REQUEST', message: 'That is not a valid trace id.' },
      { status: 400 },
    )
  }
  if (reconstructionId && !isValidReconstructionId(reconstructionId)) {
    return NextResponse.json(
      { error: 'INVALID_REQUEST', message: 'That is not a valid reconstruction id.' },
      { status: 400 },
    )
  }

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local'
  const limit = await checkRateLimit(ip, 'transaction')
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: 'RATE_LIMITED',
        message: 'Too many requests. Wait a moment.',
        retryAfter: limit.retryAfter,
      },
      { status: 429 },
    )
  }

  try {
    let resolvedTraceId = traceId || null
    let resolvedReconstructionId: string | null = null
    if (reconstructionId) {
      const record = await loadReconstructionRecord(reconstructionId)
      if (!record) {
        return NextResponse.json(
          { error: 'RECONSTRUCTION_NOT_FOUND', message: 'No reconstruction record exists for that id.' },
          { status: 404 },
        )
      }
      if (record.txHash !== normalized.base64 || record.network !== network) {
        return NextResponse.json(
          { error: 'INVALID_REQUEST', message: 'That reconstruction does not belong to this transaction.' },
          { status: 400 },
        )
      }
      resolvedReconstructionId = record.reconstructionId
      if (!resolvedTraceId) resolvedTraceId = record.traceId
    } else if (!resolvedTraceId) {
      const latest = await findLatestReconstructionForTransaction(normalized.base64, network)
      if (latest) {
        resolvedReconstructionId = latest.reconstructionId
        resolvedTraceId = latest.traceId
      }
    }
    const data = await getTransactionComparison(hashInput, network, { traceId: resolvedTraceId })
    return NextResponse.json({ ...data, reconstructionId: resolvedReconstructionId })
  } catch (error) {
    if (error instanceof GnoRpcError) {
      return NextResponse.json(
        { error: error.code, message: error.message, detail: error.detail },
        { status: STATUS_MAP[error.code] ?? 502 },
      )
    }
    if ((error as { code?: string }).code === 'INVALID_REQUEST') {
      return NextResponse.json(
        { error: 'INVALID_REQUEST', message: error instanceof Error ? error.message : 'Invalid request.' },
        { status: 400 },
      )
    }
    console.error('transaction comparison route failed', error)
    return NextResponse.json(
      {
        error: 'INTERNAL_ERROR',
        message: 'Unexpected error while comparing the transaction with the local trace.',
      },
      { status: 500 },
    )
  }
}
