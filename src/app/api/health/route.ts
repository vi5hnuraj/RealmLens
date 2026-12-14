import { NextResponse } from 'next/server'
import { getStatus } from '@/lib/gno/rpc'
import { isModelConfigured } from '@/lib/diagnosis'
import { DEFAULT_NETWORK } from '@/lib/gno/networks'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  const checks: Record<string, unknown> = {
    app: 'ok',
    aiConfigured: isModelConfigured(),
    cache: Boolean(process.env.UPSTASH_REDIS_REST_URL),
  }

  try {
    const status = await getStatus({ network: DEFAULT_NETWORK, timeoutMs: 6000, retries: 0 })
    checks.chain = {
      network: DEFAULT_NETWORK,
      chainId: status.chainId,
      latestHeight: status.latestHeight,
      catchingUp: status.catchingUp,
      txIndex: status.txIndex,
    }
  } catch (error) {
    checks.chain = {
      network: DEFAULT_NETWORK,
      error: error instanceof Error ? error.message : 'unreachable',
    }
  }

  const ok = checks.chain !== null && !(checks.chain as { error?: string }).error

  return NextResponse.json(
    { status: ok ? 'ok' : 'degraded', timestamp: new Date().toISOString(), checks },
    { status: ok ? 200 : 503 },
  )
}
