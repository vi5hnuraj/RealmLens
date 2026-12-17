import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { NextResponse } from 'next/server'

/**
 * Local debugger daemon bridge.
 *
 * The Go debugger daemon runs as a child process and talks JSON lines over
 * stdin/stdout. It has no network listener. The Next routes check that the
 * caller is on loopback and pass the session token through. One daemon child
 * is shared via globalThis so route chunks in the same Node server reuse it.
 */

const DAEMON_KEY = Symbol.for('realmlens.debug.daemon.v1')
const REQUEST_TIMEOUT_MS = 20_000
const READY_TIMEOUT_MS = 30_000
const MAX_BODY_BYTES = 16 * 1024
const MAX_BREAKPOINTS = 64

export class DebugDaemonError extends Error {
  code: string
  status: number

  constructor(code: string, message: string, status?: number) {
    super(message)
    this.name = 'DebugDaemonError'
    this.code = code
    this.status = status ?? statusForCode(code)
  }
}

function statusForCode(code: string): number {
  switch (code) {
    case 'unauthorized':
      return 403
    case 'local-only':
      return 403
    case 'invalid-session':
      return 404
    case 'source-unavailable':
      return 404
    case 'invalid-package':
    case 'invalid-breakpoint':
    case 'invalid-request':
    case 'invalid-method':
    case 'invalid-package-root':
      return 400
    case 'invalid-state':
    case 'too-many-sessions':
      return 409
    case 'debug-engine-missing':
      return 503
    case 'daemon-exited':
      return 503
    case 'timeout':
    case 'stop-timeout':
      return 504
    default:
      return 500
  }
}

const HOSTED_MESSAGE =
  'Debugging runs the local Go engine (gnolens debug-daemon). This hosted build has no Go toolchain, so run the app from the repository to debug a package.'

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: DebugDaemonError) => void
  timer: NodeJS.Timeout
}

interface DaemonState {
  child: ChildProcessWithoutNullStreams
  pending: Map<string, PendingRequest>
  nextId: number
  exited: boolean
  stderr: string
}

interface GlobalWithDaemon {
  [DAEMON_KEY]?: Promise<DaemonState>
}

function daemonSlot(): GlobalWithDaemon {
  return globalThis as unknown as GlobalWithDaemon
}

function debugRoot(): string {
  return process.env.REALMLENS_DEBUG_ROOT || join(process.cwd(), 'gnolens', 'testdata')
}

interface Candidate {
  cmd: string
  args: string[]
  cwd?: string
  label: 'configured' | 'path' | 'go'
}

function candidates(root: string): Candidate[] {
  const configured = process.env.GNOLENS_BIN
  if (configured) {
    return [{ cmd: configured, args: ['debug-daemon', '-root', root], label: 'configured' }]
  }
  return [
    { cmd: 'gnolens', args: ['debug-daemon', '-root', root], label: 'path' },
    {
      cmd: 'go',
      args: ['run', './cmd/gnolens', 'debug-daemon', '-root', root],
      cwd: join(process.cwd(), 'gnolens'),
      label: 'go',
    },
  ]
}

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

function trySpawn(candidate: Candidate): Promise<DaemonState> {
  return new Promise((resolvePromise, rejectPromise) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(candidate.cmd, candidate.args, {
        cwd: candidate.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: process.env,
      })
    } catch (error) {
      rejectPromise(error)
      return
    }

    let settled = false
    const state: DaemonState = {
      child,
      pending: new Map(),
      nextId: 1,
      exited: false,
      stderr: '',
    }

    const failAll = (error: DebugDaemonError) => {
      for (const [, pending] of state.pending) {
        clearTimeout(pending.timer)
        pending.reject(error)
      }
      state.pending.clear()
    }

    const failReady = (error: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(readyTimer)
      try {
        child.kill()
      } catch {
        // The child already exited.
      }
      rejectPromise(error)
    }

    const readyTimer = setTimeout(() => {
      failReady(new DebugDaemonError('timeout', 'The debugger engine did not start in time.'))
    }, READY_TIMEOUT_MS)

    child.on('error', (error) => {
      failReady(error)
      if (settled) {
        state.exited = true
        failAll(new DebugDaemonError('daemon-exited', 'The local debugger engine stopped.'))
      }
    })

    child.stderr.on('data', (chunk: Buffer) => {
      state.stderr = (state.stderr + chunk.toString('utf8')).slice(-2000)
    })
    child.stdin.on('error', () => {
      // A closed child pipe is reported through the exit handler.
    })

    child.on('exit', () => {
      state.exited = true
      failReady(new Error('debugger daemon exited before ready'))
      failAll(new DebugDaemonError('daemon-exited', 'The local debugger engine stopped.'))
      const slot = daemonSlot()
      // Only clear the shared slot if it still points at this daemon.
      const shared = slot[DAEMON_KEY]
      if (shared) {
        shared
          .then((current) => {
            if (current === state) delete slot[DAEMON_KEY]
          })
          .catch(() => {
            delete slot[DAEMON_KEY]
          })
      }
    })

    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      let message: {
        ready?: boolean
        protocol?: number
        id?: string
        result?: unknown
        error?: { code?: string; message?: string }
      }
      try {
        message = JSON.parse(line) as typeof message
      } catch {
        return
      }
      if (message.ready === true) {
        if (!settled) {
          settled = true
          clearTimeout(readyTimer)
          resolvePromise(state)
        }
        return
      }
      if (typeof message.id !== 'string') return
      const pending = state.pending.get(message.id)
      if (!pending) return
      state.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error) {
        pending.reject(
          new DebugDaemonError(
            message.error.code || 'internal',
            message.error.message || 'The debugger request failed.',
          ),
        )
      } else {
        pending.resolve(message.result)
      }
    })

    process.once('exit', () => {
      try {
        child.kill()
      } catch {
        // Already gone.
      }
    })
  })
}

async function launchDaemon(): Promise<DaemonState> {
  const root = debugRoot()
  let missing = true
  let lastError: unknown
  for (const candidate of candidates(root)) {
    try {
      const state = await trySpawn(candidate)
      return state
    } catch (error) {
      lastError = error
      if (isEnoent(error)) {
        if (candidate.label === 'configured') {
          throw new DebugDaemonError(
            'debug-engine-missing',
            'The debugger engine is not installed. Set GNOLENS_BIN or put gnolens on PATH.',
          )
        }
        if (candidate.label === 'path') {
          continue
        }
        // go itself was not found: hosted build without a Go toolchain.
        throw new DebugDaemonError('debug-engine-missing', HOSTED_MESSAGE)
      }
      if (candidate.label === 'go' && missing) {
        throw new DebugDaemonError(
          'debug-engine-missing',
          'Could not start the Go debugger engine. Check that Go and the gnolens source are available.',
        )
      }
      missing = false
      throw new DebugDaemonError(
        'daemon-exited',
        'The local debugger engine failed to start.' +
          (process.env.NODE_ENV !== 'production' ? ' Check the local Go toolchain.' : ''),
      )
    }
  }
  if (isEnoent(lastError)) {
    throw new DebugDaemonError('debug-engine-missing', HOSTED_MESSAGE)
  }
  throw new DebugDaemonError('debug-engine-missing', HOSTED_MESSAGE)
}

function getDaemon(): Promise<DaemonState> {
  const slot = daemonSlot()
  const existing = slot[DAEMON_KEY]
  if (existing) return existing
  const promise = launchDaemon().catch((error) => {
    delete slot[DAEMON_KEY]
    throw error
  })
  slot[DAEMON_KEY] = promise
  return promise
}

export async function callDaemon(
  method: string,
  params?: Record<string, unknown>,
  token?: string,
): Promise<unknown> {
  const state = await getDaemon()
  if (state.exited) {
    throw new DebugDaemonError('daemon-exited', 'The local debugger engine stopped.')
  }
  const id = String(state.nextId++)
  return new Promise<unknown>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      state.pending.delete(id)
      rejectPromise(new DebugDaemonError('timeout', 'The debugger request timed out.'))
    }, REQUEST_TIMEOUT_MS)
    state.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer })
    const request: Record<string, unknown> = { id, method }
    if (token) request.token = token
    if (params) request.params = params
    try {
      state.child.stdin.write(JSON.stringify(request) + '\n')
    } catch {
      state.pending.delete(id)
      clearTimeout(timer)
      rejectPromise(new DebugDaemonError('daemon-exited', 'The local debugger engine stopped.'))
    }
  })
}

function loopbackHostname(value: string): boolean {
  let host = value.trim().toLowerCase()
  if (host.includes(',')) {
    return host.split(',').every((part) => loopbackHostname(part))
  }
  if (host.startsWith('[')) {
    const end = host.indexOf(']')
    if (end < 0) return false
    host = host.slice(1, end)
  } else if (host === '::1') {
    // IPv6 loopback without brackets.
  } else if (host.split(':').length === 2) {
    // host:port for IPv4 or a host name.
    host = host.split(':')[0] ?? ''
  }
  if (host === 'localhost' || host === '::1' || host === '::ffff:127.0.0.1') return true
  if (host === '127.0.0.1') return true
  const parts = host.split('.')
  if (parts.length === 4 && parts[0] === '127') {
    return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  }
  return false
}

/** Only loopback callers may reach debugger control endpoints. */
export function localOnlyGuard(request: Request): NextResponse | null {
  if (process.env.VERCEL) {
    return NextResponse.json(
      { error: 'local-only', code: 'debug-engine-missing', message: HOSTED_MESSAGE },
      { status: 503 },
    )
  }
  // Next adds x-forwarded-for/x-forwarded-host on loopback requests. Reject
  // those headers unless every value they carry is a loopback address.
  for (const name of ['x-forwarded-for', 'x-forwarded-host', 'x-real-ip']) {
    const value = request.headers.get(name)
    if (value && !loopbackHostname(value)) {
      return NextResponse.json(
        {
          error: 'Local debugger control is available only from loopback.',
          code: 'local-only',
          message: 'Debugger control endpoints accept loopback requests only.',
        },
        { status: 403 },
      )
    }
  }
  if (request.headers.get('forwarded')) {
    return NextResponse.json(
      {
        error: 'Local debugger control is available only from loopback.',
        code: 'local-only',
        message: 'Debugger control endpoints accept loopback requests only.',
      },
      { status: 403 },
    )
  }
  const host = request.headers.get('host') ?? ''
  if (!loopbackHostname(host)) {
    return NextResponse.json(
      {
        error: 'Local debugger control is available only from loopback.',
        code: 'local-only',
        message: 'Debugger control endpoints accept loopback requests only.',
      },
      { status: 403 },
    )
  }
  return null
}

export function tokenFromRequest(request: Request): string {
  return request.headers.get('x-debug-token')?.trim() ?? ''
}

export function errorResponse(error: unknown): NextResponse {
  if (error instanceof DebugDaemonError) {
    return NextResponse.json(
      { error: error.message, code: error.code, message: error.message },
      { status: error.status },
    )
  }
  return NextResponse.json(
    { error: 'The debugger request failed.', code: 'internal', message: 'The debugger request failed.' },
    { status: 500 },
  )
}

export function badRequest(code: string, message: string): NextResponse {
  return NextResponse.json({ error: message, code, message }, { status: 400 })
}

/** Reads a bounded JSON body. Returns null when it is malformed or too large. */
export async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  const length = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) return null
  try {
    const text = await request.text()
    if (text.length > MAX_BODY_BYTES) return null
    const body = JSON.parse(text) as unknown
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
    return body as Record<string, unknown>
  } catch {
    return null
  }
}

export function parseBreakpoints(value: unknown): { pkgPath?: string; file: string; line: number }[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_BREAKPOINTS) return null
  const out: { pkgPath?: string; file: string; line: number }[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return null
    const record = item as Record<string, unknown>
    const file = typeof record.file === 'string' ? record.file.trim() : ''
    const line = typeof record.line === 'number' ? record.line : Number.NaN
    const pkgPath = typeof record.pkgPath === 'string' ? record.pkgPath.trim() : undefined
    if (!file || !Number.isInteger(line) || line < 1) return null
    if (record.pkgPath !== undefined && typeof record.pkgPath !== 'string') return null
    out.push(pkgPath ? { pkgPath, file, line } : { file, line })
  }
  return out
}
