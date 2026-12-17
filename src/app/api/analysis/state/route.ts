import { handleAnalysis } from '@/lib/analysis/engine'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** State changes grouped by call boundary. GET ?traceId= */
export async function GET(request: Request) {
  return handleAnalysis(request, 'state')
}
