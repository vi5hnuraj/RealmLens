import { NextResponse } from 'next/server'
import {
  badRequest,
  callDaemon,
  errorResponse,
  localOnlyGuard,
  parseBreakpoints,
  readJsonBody,
  tokenFromRequest,
} from '@/lib/debug/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Replaces all source breakpoints on an owned session. */
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const local = localOnlyGuard(request)
  if (local) return local
  const { id } = await params
  const body = await readJsonBody(request)
  if (!body) return badRequest('invalid-request', 'A JSON body is required.')
  const breakpoints = parseBreakpoints(body.breakpoints)
  if (!breakpoints) {
    return badRequest('invalid-breakpoint', 'Breakpoints must be a list of { file, line } entries.')
  }
  try {
    return NextResponse.json(
      await callDaemon('setBreakpoints', { sessionId: id, breakpoints }, tokenFromRequest(request)),
    )
  } catch (error) {
    return errorResponse(error)
  }
}
