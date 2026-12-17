import { handleAnalysis } from '@/lib/analysis/engine'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** State-diff comparison of two recorded traces. GET ?a=&b= */
export async function GET(request: Request) {
  return handleAnalysis(request, 'statediff')
}
