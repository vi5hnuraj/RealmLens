import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const callDaemonMock = vi.fn()

vi.mock('@/lib/debug/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/debug/server')>()
  return { ...actual, callDaemon: (...args: unknown[]) => callDaemonMock(...args) }
})

import { DebugDaemonError } from '@/lib/debug/server'
import { GET as getPackages } from '../packages/route'
import { POST as createSession } from '../sessions/route'
import { DELETE as deleteSession, GET as getSession } from '../sessions/[id]/route'
import { POST as runCommand } from '../sessions/[id]/command/route'
import { PUT as putBreakpoints } from '../sessions/[id]/breakpoints/route'
import { GET as getSource } from '../sessions/[id]/source/route'

const ID = '0123456789abcdef0123456789abcdef'

function req(path: string, init: RequestInit = {}, host = '127.0.0.1:3124') {
  const headers = new Headers(init.headers)
  headers.set('host', host)
  return new Request(`http://127.0.0.1:3124${path}`, { ...init, headers })
}

const params = { params: Promise.resolve({ id: ID }) }

describe('debugger API routes', () => {
  const oldVercel = process.env.VERCEL
  	beforeEach(() => {
    callDaemonMock.mockReset()
    callDaemonMock.mockResolvedValue({ packages: [] })
    delete process.env.VERCEL
  })
  afterEach(() => {
    if (oldVercel === undefined) delete process.env.VERCEL
    else process.env.VERCEL = oldVercel
  })

  it('only accepts loopback hosts and rejects forwarded requests', async () => {
    const ok = await getPackages(req('/api/debug/packages'))
    expect(ok.status).toBe(200)
    expect(callDaemonMock).toHaveBeenCalledWith('listPackages')

    callDaemonMock.mockClear()
    const badHost = await getPackages(req('/api/debug/packages', {}, 'evil.example'))
    expect(badHost.status).toBe(403)
    expect((await badHost.json()).code).toBe('local-only')
    const forwarded = await getPackages(
      req('/api/debug/packages', { headers: { 'x-forwarded-for': '203.0.113.9' } }),
    )
    expect(forwarded.status).toBe(403)
    expect(callDaemonMock).not.toHaveBeenCalled()
    expect((await getPackages(req('/api/debug/packages', {}, 'localhost:3000'))).status).toBe(200)
    // Next itself adds loopback forwarded headers; those are accepted.
    const nextHeaders = await getPackages(
      req('/api/debug/packages', {
        headers: { 'x-forwarded-for': '127.0.0.1', 'x-forwarded-host': '127.0.0.1:3124' },
      }),
    )
    expect(nextHeaders.status).toBe(200)
  })

  it('reports a hosted build as unavailable instead of starting the daemon', async () => {
    process.env.VERCEL = '1'
    const response = await getPackages(req('/api/debug/packages'))
    expect(response.status).toBe(503)
    const body = await response.json()
    expect(body.code).toBe('debug-engine-missing')
    expect(body.message).toContain('hosted build')
    expect(callDaemonMock).not.toHaveBeenCalled()
  })

  it('validates and forwards session creation', async () => {
    callDaemonMock.mockResolvedValue({ sessionId: ID, token: 'tok', state: { status: 'paused' } })
    const response = await createSession(
      req('/api/debug/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          packageId: 'debugstep',
          breakpoints: [{ pkgPath: 'gno.land/r/demo/debugstep', file: 'main.gno', line: 21 }],
        }),
      }),
    )
    expect(response.status).toBe(200)
    expect(callDaemonMock).toHaveBeenCalledWith('create', {
      packageId: 'debugstep',
      breakpoints: [{ pkgPath: 'gno.land/r/demo/debugstep', file: 'main.gno', line: 21 }],
    })

    callDaemonMock.mockClear()
    for (const body of ['{bad', '[]', '{}', JSON.stringify({ packageId: 'debugstep', breakpoints: [{ file: 'a', line: 0 }] })]) {
      const bad = await createSession(req('/api/debug/sessions', { method: 'POST', body }))
      expect(bad.status).toBe(400)
    }
    expect(callDaemonMock).not.toHaveBeenCalled()
  })

  it('forwards the token header for state, command, breakpoints, source and delete', async () => {
    callDaemonMock.mockResolvedValue({ status: 'paused', revision: 2 })
    const tokenHeaders = { 'x-debug-token': 'secret-token' }

    const state = await getSession(req(`/api/debug/sessions/${ID}`, { headers: tokenHeaders }), params)
    expect(state.status).toBe(200)
    expect(callDaemonMock).toHaveBeenLastCalledWith('state', { sessionId: ID }, 'secret-token')

    const cmd = await runCommand(
      req(`/api/debug/sessions/${ID}/command`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...tokenHeaders },
        body: JSON.stringify({ action: 'stepOver' }),
      }),
      params,
    )
    expect(cmd.status).toBe(200)
    expect(callDaemonMock).toHaveBeenLastCalledWith(
      'command',
      { sessionId: ID, action: 'stepOver' },
      'secret-token',
    )

    const bps = await putBreakpoints(
      req(`/api/debug/sessions/${ID}/breakpoints`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', ...tokenHeaders },
        body: JSON.stringify({ breakpoints: [{ file: 'main.gno', line: 12 }] }),
      }),
      params,
    )
    expect(bps.status).toBe(200)
    expect(callDaemonMock).toHaveBeenLastCalledWith(
      'setBreakpoints',
      { sessionId: ID, breakpoints: [{ file: 'main.gno', line: 12 }] },
      'secret-token',
    )

    const src = await getSource(
      req(`/api/debug/sessions/${ID}/source?pkgPath=gno.land%2Fr%2Fdemo%2Fdebugstep&file=main.gno`, {
        headers: tokenHeaders,
      }),
      params,
    )
    expect(src.status).toBe(200)
    expect(callDaemonMock).toHaveBeenLastCalledWith(
      'source',
      { sessionId: ID, pkgPath: 'gno.land/r/demo/debugstep', file: 'main.gno' },
      'secret-token',
    )

    const del = await deleteSession(
      req(`/api/debug/sessions/${ID}`, { method: 'DELETE', headers: tokenHeaders }),
      params,
    )
    expect(del.status).toBe(200)
    expect(callDaemonMock).toHaveBeenLastCalledWith('stop', { sessionId: ID }, 'secret-token')
  })

  it('rejects invalid actions and source query without calling the daemon', async () => {
    const badAction = await runCommand(
      req(`/api/debug/sessions/${ID}/command`, {
        method: 'POST',
        body: JSON.stringify({ action: 'teleport' }),
      }),
      params,
    )
    expect(badAction.status).toBe(400)
    const noFile = await getSource(req(`/api/debug/sessions/${ID}/source?pkgPath=x`), params)
    expect(noFile.status).toBe(400)
    const badBps = await putBreakpoints(
      req(`/api/debug/sessions/${ID}/breakpoints`, {
        method: 'PUT',
        body: JSON.stringify({ breakpoints: 'nope' }),
      }),
      params,
    )
    expect(badBps.status).toBe(400)
    expect(callDaemonMock).not.toHaveBeenCalled()
  })

  it('maps daemon error codes to HTTP status without leaking details', async () => {
    callDaemonMock.mockRejectedValueOnce(new DebugDaemonError('unauthorized', 'This session token is not valid.'))
    const unauthorized = await getSession(req(`/api/debug/sessions/${ID}`), params)
    expect(unauthorized.status).toBe(403)
    expect((await unauthorized.json()).code).toBe('unauthorized')

    callDaemonMock.mockRejectedValueOnce(new DebugDaemonError('invalid-session', 'Unknown debugger session.'))
    const missing = await getSession(req(`/api/debug/sessions/${ID}`), params)
    expect(missing.status).toBe(404)
    expect((await missing.json()).code).toBe('invalid-session')

    callDaemonMock.mockRejectedValueOnce(
      new DebugDaemonError('debug-engine-missing', 'No Go toolchain on hosted build.'),
    )
    const missingEngine = await getPackages(req('/api/debug/packages'))
    expect(missingEngine.status).toBe(503)
    expect((await missingEngine.json()).code).toBe('debug-engine-missing')

    callDaemonMock.mockRejectedValueOnce(new Error('raw secret detail must not leak'))
    const internal = await getPackages(req('/api/debug/packages'))
    expect(internal.status).toBe(500)
    const body = await internal.json()
    expect(body.code).toBe('internal')
    expect(JSON.stringify(body)).not.toContain('raw secret')
  })
})
