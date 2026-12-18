import { NextRequest, NextResponse } from 'next/server'
import { buildGnoTransaction } from '@/lib/gno/transaction-builder'
import { getSourceIntelligence } from '@/lib/gno/source-intelligence'
import { buildReconstructionReadiness } from '@/lib/gno/reconstruction-readiness'
import { localEngineStatus } from '@/lib/reconstruct/engine'
import { startReconstruction } from '@/lib/reconstruct/service'
import { listReconstructionRecordsForTransaction } from '@/lib/reconstruct/record-store'
import { normalizeHash } from '@/lib/gno/hash'
import { DEFAULT_NETWORK, resolveNetwork } from '@/lib/gno/networks'
import { GnoRpcError } from '@/lib/gno/rpc'
import { checkRateLimit } from '@/lib/rate-limiter'
import { localOnlyGuard } from '@/lib/debug/server'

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
const MAX_BODY_CHARS = 16 * 1024

async function readinessFor(hashInput: string, network: ReturnType<typeof resolveNetwork> & string) {
  const tx = await buildGnoTransaction(hashInput, { network })
  let sources = null
  const warnings: string[] = []
  try {
    sources = await getSourceIntelligence(hashInput, network)
  } catch (error) {
    warnings.push(
      `Source intelligence failed: ${error instanceof Error ? error.message : 'unknown error'}`,
    )
  }
  const internal = buildReconstructionReadiness(tx, sources, localEngineStatus(), warnings)
  return { tx, sources, internal }
}

/** Returns readiness, historical-state checks and local engine status. */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const hashInput = params.get('hash') ?? params.get('sig') ?? ''
  const network = resolveNetwork(params.get('network')) ?? DEFAULT_NETWORK
  if (!hashInput.trim()) {
    return NextResponse.json({ error: 'INVALID_REQUEST', message: 'Add a transaction hash.' }, { status: 400 })
  }
  if (!normalizeHash(hashInput)) {
    return NextResponse.json(
      { error: 'INVALID_REQUEST', message: 'That is not a valid Gno transaction hash.' },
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
  try {
    const { tx, internal } = await readinessFor(hashInput, network)
    const records = await listReconstructionRecordsForTransaction(tx.hash, tx.network)
    return NextResponse.json({ ...internal.response, latestReconstruction: records[0] ?? null })
  } catch (error) {
    if (error instanceof GnoRpcError) {
      return NextResponse.json(
        { error: error.code, message: error.message, detail: error.detail },
        { status: STATUS_MAP[error.code] ?? 502 },
      )
    }
    console.error('reconstruction readiness route failed', error)
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: 'Unexpected error while preparing reconstruction readiness.' },
      { status: 500 },
    )
  }
}

/** Starts one local-only reproduction. Hosted builds are rejected up front. */
export async function POST(request: NextRequest) {
  const local = localOnlyGuard(request)
  if (local) {
    const body = (await local.json().catch(() => ({}))) as { code?: string; message?: string }
    if (body.code === 'debug-engine-missing') {
      return NextResponse.json(
        {
          error: 'LOCAL_ENGINE_UNAVAILABLE',
          code: 'hosted-unavailable',
          message:
            'Local GnoVM reconstruction is not available on the hosted build. Run RealmLens locally with Go installed, or set GNOLENS_BIN.',
        },
        { status: 503 },
      )
    }
    return NextResponse.json(
      {
        error: 'LOCAL_ONLY',
        code: 'local-only',
        message: 'Local reconstruction control accepts loopback requests only.',
      },
      { status: 403 },
    )
  }
  const length = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(length) && length > MAX_BODY_CHARS) {
    return NextResponse.json({ error: 'INVALID_REQUEST', message: 'Request body is too large.' }, { status: 400 })
  }
  let body: Record<string, unknown>
  try {
    const text = await request.text()
    if (text.length > MAX_BODY_CHARS) throw new Error('too large')
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not object')
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'INVALID_REQUEST', message: 'Body must be a JSON object.' }, { status: 400 })
  }
  const allowedKeys = new Set(['hash', 'network', 'messageIndex', 'options'])
  if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
    return NextResponse.json({ error: 'INVALID_REQUEST', message: 'Unknown request field.' }, { status: 400 })
  }
  const hashInput = typeof body.hash === 'string' ? body.hash : ''
  const network = resolveNetwork(typeof body.network === 'string' ? body.network : undefined) ?? DEFAULT_NETWORK
  const messageIndex = typeof body.messageIndex === 'number' ? body.messageIndex : Number.NaN
  if (!hashInput.trim() || !normalizeHash(hashInput)) {
    return NextResponse.json(
      { error: 'INVALID_REQUEST', message: 'A valid transaction hash is required.' },
      { status: 400 },
    )
  }
  if (!Number.isInteger(messageIndex) || messageIndex < 0 || messageIndex > 255) {
    return NextResponse.json(
      { error: 'INVALID_REQUEST', message: 'messageIndex must be a non-negative integer.' },
      { status: 400 },
    )
  }
  let options = { ops: false, callStates: true }
  if (body.options !== undefined) {
    if (
      typeof body.options !== 'object' ||
      body.options === null ||
      Array.isArray(body.options)
    ) {
      return NextResponse.json({ error: 'INVALID_REQUEST', message: 'options must be an object.' }, { status: 400 })
    }
    const input = body.options as Record<string, unknown>
    if (Object.keys(input).some((key) => key !== 'ops' && key !== 'callStates')) {
      return NextResponse.json({ error: 'INVALID_REQUEST', message: 'Unknown reconstruction option.' }, { status: 400 })
    }
    if (
      (input.ops !== undefined && typeof input.ops !== 'boolean') ||
      (input.callStates !== undefined && typeof input.callStates !== 'boolean')
    ) {
      return NextResponse.json(
        { error: 'INVALID_REQUEST', message: 'ops and callStates must be booleans.' },
        { status: 400 },
      )
    }
    if (input.ops === true) {
      return NextResponse.json(
        {
          error: 'INVALID_REQUEST',
          message: 'Operation-level recording (ops) is not supported in call-mode reconstruction. Set ops to false or omit it.',
        },
        { status: 400 },
      )
    }
    options = {
      ops: false,
      callStates: input.callStates !== false,
    }
  }
  if (!localEngineStatus().available) {
    return NextResponse.json(
      {
        error: 'LOCAL_ENGINE_UNAVAILABLE',
        message: localEngineStatus().reason ?? 'Local reconstruction engine is unavailable.',
      },
      { status: 503 },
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
  try {
    const { tx, sources, internal } = await readinessFor(hashInput, network)
    const readiness = internal.response.messages.find((message) => message.messageIndex === messageIndex)
    if (!readiness) {
      return NextResponse.json(
        { error: 'RECONSTRUCTION_NOT_READY', message: 'No message with that index exists in this transaction.' },
        { status: 409 },
      )
    }
    if (!readiness.canRun) {
      return NextResponse.json(
        {
          error: 'RECONSTRUCTION_NOT_READY',
          status: readiness.status,
          reasonCode: readiness.reasonCode,
          missing: readiness.missing,
          message: readiness.reason ?? 'This message is not ready for local reconstruction.',
        },
        { status: 409 },
      )
    }
    const sourceDir = internal.sourceDirs.get(messageIndex)
    if (!sourceDir) {
      return NextResponse.json(
        {
          error: 'RECONSTRUCTION_NOT_READY',
          status: 'missing-source',
          reasonCode: 'source-not-found',
          missing: ['local-source'],
          message: 'No safe local source directory was available for this message.',
        },
        { status: 409 },
      )
    }
    const record = await startReconstruction(tx, sources, readiness, messageIndex, sourceDir, options)
    return NextResponse.json(
      {
        reconstructionId: record.reconstructionId,
        status: record.status,
        traceId: record.traceId,
        messageIndex: record.messageIndex,
        record,
      },
      { status: 202 },
    )
  } catch (error) {
    if (error instanceof GnoRpcError) {
      return NextResponse.json(
        { error: error.code, message: error.message, detail: error.detail },
        { status: STATUS_MAP[error.code] ?? 502 },
      )
    }
    console.error('reconstruction start route failed', error)
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: 'Unexpected error while starting local reconstruction.' },
      { status: 500 },
    )
  }
}
