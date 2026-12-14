import { NextResponse } from 'next/server'
import { isValidTraceId } from '@/lib/gno/trace-store'
import { readTraceSource } from '@/lib/gno/trace-source'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Serves source lines for one trace step.
 *
 * The trace id scopes which files may be read, and the line is required, so a
 * caller cannot walk the filesystem.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  const traceId = params.get('tx') ?? ''
  const file = params.get('file') ?? ''
  const line = Number.parseInt(params.get('line') ?? '0', 10)
  const realm = params.get('realm') ?? undefined

  if (!isValidTraceId(traceId) || !file || !Number.isInteger(line)) {
    return NextResponse.json(
      { error: 'BAD_REQUEST', message: 'tx, file and line are required.' },
      { status: 400 },
    )
  }

  const snippet = await readTraceSource(traceId, file, line, undefined, realm)
  if (!snippet) {
    return NextResponse.json(
      { error: 'SOURCE_NOT_AVAILABLE', message: 'Source is not available for this location.' },
      { status: 404 },
    )
  }

  return NextResponse.json(snippet)
}
