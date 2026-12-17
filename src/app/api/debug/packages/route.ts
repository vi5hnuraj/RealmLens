import { NextResponse } from 'next/server'
import { callDaemon, errorResponse, localOnlyGuard } from '@/lib/debug/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Lists safe local debug packages under the configured debug root. */
export async function GET(request: Request) {
  const local = localOnlyGuard(request)
  if (local) return local
  try {
    return NextResponse.json(await callDaemon('listPackages'))
  } catch (error) {
    return errorResponse(error)
  }
}
