import { handleAnalysis } from '@/lib/analysis/engine'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Evidence-backed failure diagnosis of one recorded trace. GET ?traceId= */
export async function GET(request: Request) {
  return handleAnalysis(request, 'diagnosis')
}
