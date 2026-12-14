import { NextResponse } from 'next/server'
import { listTraceIds } from '@/lib/gno/trace-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Lists trace ids that are present in the trace directory.
 *
 * Only ids that have at least one parseable file name are returned. The page
 * uses this list for the comparison pickers.
 */
export async function GET() {
  const ids = await listTraceIds()
  return NextResponse.json({ ids })
}
