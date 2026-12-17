import { NextResponse } from 'next/server'
import {
  badRequest,
  callDaemon,
  errorResponse,
  localOnlyGuard,
  tokenFromRequest,
} from '@/lib/debug/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Returns one loaded source file for an owned session. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const local = localOnlyGuard(request)
  if (local) return local
  const { id } = await params
  const url = new URL(request.url)
  const pkgPath = (url.searchParams.get('pkgPath') ?? '').trim()
  const file = (url.searchParams.get('file') ?? '').trim()
  if (!pkgPath || !file || pkgPath.length > 200 || file.length > 200) {
    return badRequest('source-unavailable', 'pkgPath and file are required.')
  }
  try {
    return NextResponse.json(
      await callDaemon('source', { sessionId: id, pkgPath, file }, tokenFromRequest(request)),
    )
  } catch (error) {
    return errorResponse(error)
  }
}
