import { NextResponse } from 'next/server'
import {
  badRequest,
  callDaemon,
  errorResponse,
  localOnlyGuard,
  parseBreakpoints,
  readJsonBody,
} from '@/lib/debug/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Creates one local debugger session for a safe package id. */
export async function POST(request: Request) {
  const local = localOnlyGuard(request)
  if (local) return local
  const body = await readJsonBody(request)
  if (!body) return badRequest('invalid-request', 'A JSON body is required.')
  const packageId = typeof body.packageId === 'string' ? body.packageId.trim() : ''
  if (!packageId || packageId.length > 64) {
    return badRequest('invalid-package', 'A valid packageId is required.')
  }
  const breakpoints = parseBreakpoints(body.breakpoints)
  if (!breakpoints) {
    return badRequest('invalid-breakpoint', 'Breakpoints must be a list of { file, line } entries.')
  }
  try {
    return NextResponse.json(await callDaemon('create', { packageId, breakpoints }))
  } catch (error) {
    return errorResponse(error)
  }
}
