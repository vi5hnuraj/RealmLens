import { handleAnalysis } from '@/lib/analysis/engine'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Gas breakdown by function, realm and operation. GET ?traceId=&top= */
export async function GET(request: Request) {
  return handleAnalysis(request, 'gas')
}
