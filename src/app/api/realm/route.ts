import { NextRequest, NextResponse } from 'next/server'
import { getRealmInfo, getRealmRender } from '@/lib/gno/queries'
import { resolveNetwork, DEFAULT_NETWORK } from '@/lib/gno/networks'
import { checkRateLimit } from '@/lib/rate-limiter'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const path = params.get('path') ?? ''
  const network = resolveNetwork(params.get('network')) ?? DEFAULT_NETWORK

  if (!/^gno\.land\/(r|p|e)\/[A-Za-z0-9_./-]+$/.test(path)) {
    return NextResponse.json(
      { error: 'INVALID_PATH', message: 'Use a gno.land realm path, for example gno.land/r/demo/counter.' },
      { status: 400 },
    )
  }

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local'
  const limit = await checkRateLimit(ip, 'realm')
  if (!limit.allowed) {
    return NextResponse.json({ error: 'RATE_LIMITED', message: 'Too many requests.' }, { status: 429 })
  }

  const [info, render] = await Promise.all([
    getRealmInfo(path, network),
    getRealmRender(path, network),
  ])

  return NextResponse.json({ info, render })
}
