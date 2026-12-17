import { handleAnalysis } from '@/lib/analysis/engine'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Suggestions grounded in recorded evidence. GET ?traceId= */
export async function GET(request: Request) {
  return handleAnalysis(request, 'suggest-fix')
}
