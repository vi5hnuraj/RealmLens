import { execFile } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { NextResponse } from 'next/server'
import { isValidTraceId, traceDir } from '@/lib/gno/trace-store'
import { checkRateLimit } from '@/lib/rate-limiter'

const run = promisify(execFile)

const MAX_OUTPUT = 64 * 1024 * 1024
const ENGINE_TIMEOUT_MS = 120_000

const REALM_RE = /^[A-Za-z0-9_][A-Za-z0-9_./~-]{0,199}$/

/**
 * Runs the Go analysis engine (`gnolens analyze`) on recorded traces.
 *
 * The engine is the same binary the CLI uses, so the API and the command line
 * cannot disagree. Nothing is re-executed: it reads the recorded trace files.
 * Fallback order: GNOLENS_BIN, `gnolens` on PATH, `go run ./cmd/gnolens`.
 */
async function runAnalysisEngine(dir: string, args: string[]): Promise<string> {
  const fullArgs = ['analyze', '-dir', dir, ...args]
  const bin = process.env.GNOLENS_BIN
  if (bin) {
    const { stdout } = await run(bin, fullArgs, { timeout: 30_000, maxBuffer: MAX_OUTPUT })
    return stdout
  }
  try {
    const { stdout } = await run('gnolens', fullArgs, { timeout: 30_000, maxBuffer: MAX_OUTPUT })
    return stdout
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    try {
      const { stdout } = await run('go', ['run', './cmd/gnolens', ...fullArgs], {
        cwd: join(process.cwd(), 'gnolens'),
        timeout: ENGINE_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT,
      })
      return stdout
    } catch (fallbackError) {
      if ((fallbackError as NodeJS.ErrnoException).code !== 'ENOENT') throw fallbackError
      // A hosted build has no Go toolchain. Say what is missing instead of
      // returning a spawn error, and keep the missing-engine status.
      const missing = new Error(
        'Analysis runs the local Go engine (gnolens analyze). This hosted build has no Go toolchain, so run the app from the repository to analyze a trace.',
      ) as NodeJS.ErrnoException
      missing.code = 'ENOENT'
      throw missing
    }
  }
}

function badRequest(message: string) {
  return NextResponse.json({ error: 'INVALID_REQUEST', message }, { status: 400 })
}

/**
 * Shared handler for the analysis routes. Query parameters:
 *   traceId  for single-trace kinds
 *   a, b     for comparison kinds
 *   top      optional 1..100 for gas
 *   realm    optional gno.land path filter for security source rules
 */
export async function handleAnalysis(request: Request, kind: string): Promise<Response> {
  const params = new URL(request.url).searchParams
  const traceId = (params.get('traceId') ?? '').trim()
  const a = (params.get('a') ?? '').trim()
  const b = (params.get('b') ?? '').trim()
  const topRaw = (params.get('top') ?? '').trim()
  const realm = (params.get('realm') ?? '').trim()

  const isCompare = kind === 'calls' || kind === 'statediff'
  const args: string[] = ['-kind', kind]
  const ids: string[] = []

  if (isCompare) {
    if (!isValidTraceId(a) || !isValidTraceId(b)) {
      return badRequest('Both trace ids (a and b) are required and must be valid.')
    }
    if (a === b) {
      return badRequest('Pick two different trace ids.')
    }
    args.push('-a', a, '-b', b)
    ids.push(a, b)
  } else {
    if (!isValidTraceId(traceId)) {
      return badRequest('A valid traceId is required.')
    }
    args.push('-id', traceId)
    ids.push(traceId)
  }

  if (topRaw !== '') {
    if (!/^\d{1,3}$/.test(topRaw)) {
      return badRequest('top must be a whole number from 1 to 100.')
    }
    const top = Number.parseInt(topRaw, 10)
    if (top < 1 || top > 100) {
      return badRequest('top must be a whole number from 1 to 100.')
    }
    args.push('-top', String(top))
  }

  if (realm !== '') {
    if (!REALM_RE.test(realm)) {
      return badRequest('realm must be a gno.land package path.')
    }
    args.push('-realm', realm)
  }

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local'
  const limit = await checkRateLimit(ip, 'analysis')
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'RATE_LIMITED', message: 'Too many analysis requests. Try again shortly.', retryAfter: limit.retryAfter },
      { status: 429 },
    )
  }

  const dir = traceDir()
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return NextResponse.json({ error: `No trace directory at ${dir}.` }, { status: 404 })
  }

  for (const id of ids) {
    if (!entries.some((name) => name.startsWith(`${id}_`))) {
      return NextResponse.json(
        { error: `No trace with id ${id} exists in ${dir}.`, code: 'missing-trace' },
        { status: 404 },
      )
    }
  }

  try {
    const output = await runAnalysisEngine(dir, args)
    return NextResponse.json(JSON.parse(output))
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean }
    if (err.code === 'ENOENT') {
      const hosted = err.message?.startsWith('Analysis runs the local Go engine')
      return NextResponse.json(
        {
          error: hosted
            ? err.message
            : 'The analysis engine is not installed. Set GNOLENS_BIN or put gnolens on PATH.',
          code: 'engine-missing',
        },
        { status: 503 },
      )
    }
    if (err.killed) {
      return NextResponse.json({ error: 'The analysis engine timed out.', code: 'timeout' }, { status: 504 })
    }
    return NextResponse.json(
      {
        error: 'The analysis engine failed.',
        code: 'engine-failed',
        detail: (err.stderr ?? err.message ?? '').slice(0, 2000),
      },
      { status: 500 },
    )
  }
}
