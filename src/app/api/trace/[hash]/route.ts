import { NextResponse } from 'next/server'
import { loadTraceBundle, isValidTraceId } from '@/lib/gno/trace-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Reads one local VM trace by id.
 *
 * The folder is `REALMLENS_TRACE_DIR` (default `<cwd>/realmlens-traces`),
 * the directory gnolens writes.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ hash: string }> },
) {
  const { hash } = await params
  const traceId = decodeURIComponent(hash)

  if (!isValidTraceId(traceId)) {
    return NextResponse.json(
      { error: 'INVALID_TRACE_ID', message: 'That is not a valid trace id.' },
      { status: 400 },
    )
  }

  try {
    const bundle = await loadTraceBundle(traceId)
    return NextResponse.json(bundle)
  } catch (error) {
    console.error('trace route failed', error)
    return NextResponse.json(
      { error: 'TRACE_READ_FAILED', message: 'Could not read the trace directory.' },
      { status: 500 },
    )
  }
}
