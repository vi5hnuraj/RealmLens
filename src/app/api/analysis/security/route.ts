import { handleAnalysis } from '@/lib/analysis/engine'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Security findings from trace rules and local source rules. GET ?traceId=&realm= */
export async function GET(request: Request) {
  return handleAnalysis(request, 'security')
}
