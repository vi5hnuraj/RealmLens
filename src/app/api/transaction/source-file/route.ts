import { NextRequest, NextResponse } from 'next/server'
import { getSourceIntelligence, readLocalRealmFile } from '@/lib/gno/source-intelligence'
import { getPackageFile, isSafePackageFileName } from '@/lib/gno/queries'
import { normalizeHash } from '@/lib/gno/hash'
import { DEFAULT_NETWORK, resolveNetwork } from '@/lib/gno/networks'
import { GnoRpcError } from '@/lib/gno/rpc'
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

/**
 * Serves one bounded source file for a transaction realm. The realm and file
 * must appear in that transaction's source intelligence; raw filesystem paths
 * are never accepted or returned.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const hashInput = params.get('hash') ?? params.get('sig') ?? ''
  const network = resolveNetwork(params.get('network')) ?? DEFAULT_NETWORK
  const realm = params.get('realm') ?? ''
  const file = params.get('file') ?? ''
  if (!hashInput.trim() || !normalizeHash(hashInput)) {
    return NextResponse.json(
      { error: 'INVALID_REQUEST', message: 'A valid transaction hash is required.' },
      { status: 400 },
    )
  }
  if (!/^gno\.land\/[A-Za-z0-9_./~-]{1,180}$/.test(realm) || realm.includes('..')) {
    return NextResponse.json({ error: 'INVALID_REQUEST', message: 'That is not a valid realm path.' }, { status: 400 })
  }
  if (!isSafePackageFileName(file)) {
    return NextResponse.json(
      { error: 'INVALID_REQUEST', message: 'File must be a safe package base name.' },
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
    const sources = await getSourceIntelligence(hashInput, network)
    const info = sources.realms.find((item) => item.path === realm)
    if (!info || !info.source.files.some((entry) => entry.file === file)) {
      return NextResponse.json(
        { error: 'SOURCE_NOT_AVAILABLE', message: 'That file is not part of this transaction realm source evidence.' },
        { status: 404 },
      )
    }
    const chainHeights: Array<number | null> = []
    if (info.source.checkedHeight !== null) chainHeights.push(info.source.checkedHeight)
    for (const height of info.source.attemptedHeights) {
      if (!chainHeights.includes(height)) chainHeights.push(height)
    }
    for (const height of chainHeights.slice(0, 3)) {
      const result = await getPackageFile(realm, file, network, height ?? undefined)
      if (result.ok && result.bytes) {
        return NextResponse.json({
          realm,
          file,
          text: new TextDecoder().decode(result.bytes),
          bytes: result.bytes.length,
          source: 'chain',
          provenance: info.source.provenance,
          checkedHeight: height,
        })
      }
    }
    const local = await readLocalRealmFile(realm, file)
    if (!local) {
      return NextResponse.json(
        { error: 'SOURCE_NOT_AVAILABLE', message: 'No chain or local source bytes are available for that file.' },
        { status: 404 },
      )
    }
    return NextResponse.json({
      realm,
      file,
      text: local.text,
      bytes: local.bytes,
      source: 'local',
      provenance: local.provenance,
      checkedHeight: null,
    })
  } catch (error) {
    if (error instanceof GnoRpcError) {
      return NextResponse.json(
        { error: error.code, message: error.message, detail: error.detail },
        { status: STATUS_MAP[error.code] ?? 502 },
      )
    }
    console.error('transaction source-file route failed', error)
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: 'Unexpected error while reading the source file.' },
      { status: 500 },
    )
  }
}
