import { NextResponse } from 'next/server'
import {
  callDaemon,
  errorResponse,
  localOnlyGuard,
  tokenFromRequest,
} from '@/lib/debug/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Reads the current snapshot for an owned session. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const local = localOnlyGuard(request)
  if (local) return local
  const { id } = await params
  try {
    return NextResponse.json(await callDaemon('state', { sessionId: id }, tokenFromRequest(request)))
  } catch (error) {
    return errorResponse(error)
  }
}

/** Stops the session safely and removes it from the local manager. */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const local = localOnlyGuard(request)
  if (local) return local
  const { id } = await params
  try {
    return NextResponse.json(await callDaemon('stop', { sessionId: id }, tokenFromRequest(request)))
  } catch (error) {
    return errorResponse(error)
  }
}
