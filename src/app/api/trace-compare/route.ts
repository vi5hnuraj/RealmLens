import { execFile } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { NextResponse } from 'next/server'
import { isValidTraceId, traceDir } from '@/lib/gno/trace-store'
import { checkRateLimit } from '@/lib/rate-limiter'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const run = promisify(execFile)

const MAX_OUTPUT = 64 * 1024 * 1024

/**
 * Runs the Go comparison engine on two recorded executions.
 *
 * The engine is the same binary the CLI uses, so the web view and the command
 * line cannot disagree. Nothing is re-executed: the engine reads the recorded
 * operation files and state diffs.
 *
 * The binary is `GNOLENS_BIN` when set, else `gnolens` on PATH, else
 * `go run ./cmd/gnolens` inside the gnolens module.
 */
async function runEngine(dir: string, a: string, b: string): Promise<string> {
  const args = ['diff', '-dir', dir, a, b]
  const bin = process.env.GNOLENS_BIN
  if (bin) {
    const { stdout } = await run(bin, args, { timeout: 30_000, maxBuffer: MAX_OUTPUT })
    return stdout
  }
  try {
    const { stdout } = await run('gnolens', args, { timeout: 30_000, maxBuffer: MAX_OUTPUT })
    return stdout
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    try {
      const { stdout } = await run('go', ['run', './cmd/gnolens', ...args], {
        cwd: join(process.cwd(), 'gnolens'),
        timeout: 120_000,
        maxBuffer: MAX_OUTPUT,
      })
      return stdout
    } catch (fallbackError) {
      if ((fallbackError as NodeJS.ErrnoException).code !== 'ENOENT') throw fallbackError
      // A hosted build has no Go toolchain. Say what is missing instead of
      // returning a spawn error, and keep the missing-engine status.
      const missing = new Error(
        'Comparison runs the local Go engine (gnolens diff). This hosted build has no Go toolchain, so run the app from the repository to compare two runs.',
      ) as NodeJS.ErrnoException
      missing.code = 'ENOENT'
      throw missing
    }
  }
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  const a = (params.get('a') ?? '').trim()
  const b = (params.get('b') ?? '').trim()

  if (!isValidTraceId(a) || !isValidTraceId(b)) {
    return NextResponse.json({ error: 'Both trace ids are required and must be valid.' }, { status: 400 })
  }
  if (a === b) {
    return NextResponse.json({ error: 'Pick two different trace ids.' }, { status: 400 })
  }

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local'
  const limit = await checkRateLimit(ip, 'compare')
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'RATE_LIMITED', message: 'Too many comparisons. Try again shortly.', retryAfter: limit.retryAfter },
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

  for (const id of [a, b]) {
    const exists = entries.some((name) => name.startsWith(`${id}_`))
    if (!exists) {
      return NextResponse.json(
        {
          error: `No trace with id ${id} exists in ${dir}.`,
          code: 'missing-trace',
        },
        { status: 404 },
      )
    }
    const hasOps = entries.some((name) => name.startsWith(`${id}_`) && name.endsWith('_ops.json'))
    if (!hasOps) {
      return NextResponse.json(
        {
          error: `Trace ${id} has no operation record. Re-run it with gnolens -ops to compare operations.`,
          code: 'missing-ops',
        },
        { status: 404 },
      )
    }
  }

  try {
    const output = await runEngine(dir, a, b)
    return NextResponse.json(JSON.parse(output))
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean }
    if (err.code === 'ENOENT') {
      const hosted = err.message?.startsWith('Comparison runs the local Go engine')
      return NextResponse.json(
        {
          error: hosted
            ? err.message
            : 'The comparison engine is not installed. Set GNOLENS_BIN or put gnolens on PATH.',
          code: 'engine-missing',
        },
        { status: 503 },
      )
    }
    if (err.killed) {
      return NextResponse.json({ error: 'The comparison engine timed out.', code: 'timeout' }, { status: 504 })
    }
    return NextResponse.json(
      {
        error: 'The comparison engine failed.',
        code: 'engine-failed',
        detail: (err.stderr ?? err.message ?? '').slice(0, 2000),
      },
      { status: 500 },
    )
  }
}
