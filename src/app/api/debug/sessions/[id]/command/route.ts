import { NextResponse } from 'next/server'
import {
  badRequest,
  callDaemon,
  errorResponse,
  localOnlyGuard,
  readJsonBody,
  tokenFromRequest,
} from '@/lib/debug/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const ACTIONS = new Set(['continue', 'pause', 'stepInto', 'stepOver', 'stepOut'])

/** Sends Continue, Pause, Step Into, Step Over or Step Out to an owned session. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const local = localOnlyGuard(request)
  if (local) return local
  const { id } = await params
  const body = await readJsonBody(request)
  if (!body) return badRequest('invalid-request', 'A JSON body is required.')
  const action = typeof body.action === 'string' ? body.action.trim() : ''
  if (!ACTIONS.has(action)) {
    return badRequest('invalid-state', 'Unknown debugger action.')
  }
  try {
    return NextResponse.json(
      await callDaemon('command', { sessionId: id, action }, tokenFromRequest(request)),
    )
  } catch (error) {
    return errorResponse(error)
  }
}
