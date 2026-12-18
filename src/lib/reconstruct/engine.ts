import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export const DEFAULT_RECONSTRUCTION_MAX_STEPS = 100_000
export const DEFAULT_RECONSTRUCTION_GAS_LIMIT = 10_000_000

function timeoutMs(): number {
  const configured = Number.parseInt(process.env.REALMLENS_RECONSTRUCTION_TIMEOUT_MS ?? '', 10)
  if (Number.isFinite(configured) && configured >= 1000 && configured <= 120_000) return configured
  return 45_000
}

export interface LocalEngineStatus {
  available: boolean
  reason: string | null
  executionMode: 'local-child' | 'unavailable'
  timeoutMs: number
}

/**
 * The local GnoVM reconstruction engine is a child process using the existing
 * local-only model. Hosted builds report unavailable unless an explicit local
 * binary is configured and execution is still permitted.
 */
export function localEngineStatus(): LocalEngineStatus {
  const ms = timeoutMs()
  if (process.env.VERCEL) {
    return {
      available: false,
      reason:
        'Local GnoVM reconstruction is not available on the hosted build. Run RealmLens locally with Go installed, or set GNOLENS_BIN.',
      executionMode: 'unavailable',
      timeoutMs: ms,
    }
  }
  if (process.env.GNOLENS_BIN) {
    const bin = process.env.GNOLENS_BIN
    if (!existsSync(bin)) {
      return {
        available: false,
        reason: 'GNOLENS_BIN points to a file that does not exist.',
        executionMode: 'unavailable',
        timeoutMs: ms,
      }
    }
    return { available: true, reason: null, executionMode: 'local-child', timeoutMs: ms }
  }
  const repoEngine = join(process.cwd(), 'gnolens', 'go.mod')
  if (!existsSync(repoEngine)) {
    return {
      available: false,
      reason:
        'The local gnolens Go engine was not found. Run RealmLens from the repository, or set GNOLENS_BIN.',
      executionMode: 'unavailable',
      timeoutMs: ms,
    }
  }
  const probe = spawnSync('go', ['version'], { timeout: 2500, stdio: 'ignore' })
  if (probe.error || probe.status !== 0) {
    return {
      available: false,
      reason: 'Go is not available to build and run the local gnolens engine.',
      executionMode: 'unavailable',
      timeoutMs: ms,
    }
  }
  return { available: true, reason: null, executionMode: 'local-child', timeoutMs: ms }
}

export interface LocalRunRequest {
  pkgDir: string
  pkgPath: string
  txId: string
  outDir: string
  callFunc: string
  callArgs: string[]
  caller: string
  callCoins: string
  blockHeight: number
  blockTimestamp: number
  maxSteps: number
  gasLimit: number
  ops: boolean
  callStates: boolean
  txHash: string
  network: string
  reconstructionId: string
}

export interface LocalRunResponse {
  ok: boolean
  traceId?: string
  files?: string[]
  steps?: number
  sections?: number
  panic?: string
  exitError?: string
  metered?: boolean
  gasUsed?: number
  gasLimit?: number
  outOfGas?: boolean
  source?: string
  historicalReplay?: boolean
  error?: { code?: string; message?: string }
}

export class LocalEngineError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function boundedText(chunks: Buffer[], limit: number): string {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  return Buffer.concat(chunks, total).subarray(0, limit).toString('utf-8')
}

/** Runs one local reconstruction through a bounded stdin/stdout child. */
export function runLocalReconstruction(
  request: LocalRunRequest,
  timeout: number = timeoutMs(),
): Promise<LocalRunResponse> {
  const status = localEngineStatus()
  if (!status.available) {
    return Promise.reject(new LocalEngineError('LOCAL_ENGINE_UNAVAILABLE', status.reason ?? 'Local engine unavailable.'))
  }
  const configured = process.env.GNOLENS_BIN
  const command = configured ?? 'go'
  const args = configured
    ? ['reconstruct']
    : ['run', './cmd/gnolens', 'reconstruct']
  const cwd = configured ? process.cwd() : join(process.cwd(), 'gnolens')
  const input = JSON.stringify(request)

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let settled = false
    let stdoutBytes = 0
    let stderrBytes = 0
    const maxStdout = 2 * 1024 * 1024
    const maxStderr = 64 * 1024

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(() =>
        reject(new LocalEngineError('RECONSTRUCTION_TIMEOUT', 'Local reconstruction exceeded its time limit.')),
      )
    }, timeout)

    child.on('error', (error: NodeJS.ErrnoException) => {
      finish(() => {
        if (error.code === 'ENOENT') {
          reject(
            new LocalEngineError(
              'LOCAL_ENGINE_UNAVAILABLE',
              'The local gnolens engine is not installed. Install Go or set GNOLENS_BIN.',
            ),
          )
          return
        }
        reject(new LocalEngineError('LOCAL_ENGINE_FAILED', `Could not start local engine: ${error.message}`))
      })
    })
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > maxStdout) {
        child.kill('SIGKILL')
        finish(() =>
          reject(new LocalEngineError('LOCAL_ENGINE_FAILED', 'Local engine output exceeded the safe limit.')),
        )
        return
      }
      stdout.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length
      if (stderrBytes <= maxStderr) stderr.push(chunk)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)

    child.on('close', (code) => {
      finish(() => {
        const text = boundedText(stdout, maxStdout).trim()
        let parsed: LocalRunResponse | null = null
        try {
          parsed = text ? (JSON.parse(text) as LocalRunResponse) : null
        } catch {
          parsed = null
        }
        if (!parsed) {
          const errText = boundedText(stderr, maxStderr).trim()
          reject(
            new LocalEngineError(
              'LOCAL_ENGINE_FAILED',
              errText
                ? `Local engine failed: ${errText.slice(0, 400)}`
                : `Local engine exited with status ${code ?? 'unknown'} and no response.`,
            ),
          )
          return
        }
        resolve(parsed)
      })
    })
  })
}
