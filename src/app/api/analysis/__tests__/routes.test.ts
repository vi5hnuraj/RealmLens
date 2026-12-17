import { beforeEach, describe, expect, it, vi } from 'vitest'

const readdirMock = vi.fn<(path: string) => Promise<string[]>>()
const execFileMock = vi.fn()
const checkRateLimitMock = vi.fn()

vi.mock('node:fs/promises', () => ({
  readdir: (...args: [string]) => readdirMock(...args),
}))

vi.mock('node:child_process', () => ({
  execFile: (...args: unknown[]) => execFileMock(...args),
}))

vi.mock('@/lib/gno/trace-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/gno/trace-store')>()
  return { ...actual, traceDir: () => '/tmp/fake-traces' }
})

vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}))

import { GET as getGas } from '../gas/route'
import { GET as getState } from '../state/route'
import { GET as getCompareCalls } from '../compare-calls/route'
import { GET as getCompareState } from '../compare-state/route'
import { GET as getSecurity } from '../security/route'
import { GET as getDiagnosis } from '../diagnosis/route'
import { GET as getSuggestFix } from '../suggest-fix/route'

const FIXTURE = {
  traceId: 'xrealm',
  kind: 'gas',
  measurement: 'measured',
  evidence: [{ traceId: 'xrealm', kind: 'operation', operationIndex: 0, function: 'main', realm: 'gno.land/r/demo/rlmain', file: 'main.gno', line: 1, gas: 10, gasMeasurement: 'measured: GnoVM gas meter (gnolens -meter)' }],
  evidenceTotal: 1,
  evidenceTruncated: false,
}

function req(path: string) {
  return new Request(`http://localhost${path}`)
}

function engineArgs(): string[] {
  return execFileMock.mock.calls[0]?.[1] as string[]
}

describe('analysis API routes', () => {
  beforeEach(() => {
    readdirMock.mockReset()
    execFileMock.mockReset()
    checkRateLimitMock.mockReset()
    checkRateLimitMock.mockResolvedValue({ allowed: true })
    readdirMock.mockResolvedValue(['xrealm_0_pkg_ops.json', 'other_0_pkg_ops.json'])
    execFileMock.mockImplementation(
      (_file: string, args: string[], _opts: unknown, callback: (error: null, result: { stdout: string }) => void) => {
        const kindIndex = args.indexOf('-kind')
        const kind = kindIndex >= 0 ? args[kindIndex + 1] : 'unknown'
        callback(null, { stdout: JSON.stringify({ ...FIXTURE, kind }) })
      },
    )
  })

  it('returns gas analysis and passes validated arguments to the engine', async () => {
    const response = await getGas(req('/api/analysis/gas?traceId=xrealm&top=5'))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.kind).toBe('gas')
    expect(body.evidence[0].traceId).toBe('xrealm')
    expect(engineArgs()).toEqual(['analyze', '-dir', '/tmp/fake-traces', '-kind', 'gas', '-id', 'xrealm', '-top', '5'])
    expect(checkRateLimitMock).toHaveBeenCalledWith('local', 'analysis')
  })

  it('returns state, diagnosis and suggest-fix analyses', async () => {
    for (const [handler, kind, path] of [
      [getState, 'state', '/api/analysis/state?traceId=xrealm'],
      [getDiagnosis, 'diagnosis', '/api/analysis/diagnosis?traceId=xrealm'],
      [getSuggestFix, 'suggest-fix', '/api/analysis/suggest-fix?traceId=xrealm'],
    ] as const) {
      execFileMock.mockClear()
      const response = await handler(req(path))
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body.kind).toBe(kind)
      expect(engineArgs()).toEqual(['analyze', '-dir', '/tmp/fake-traces', '-kind', kind, '-id', 'xrealm'])
    }
  })

  it('returns security findings and passes an optional realm filter', async () => {
    const plain = await getSecurity(req('/api/analysis/security?traceId=xrealm'))
    expect(plain.status).toBe(200)
    expect(engineArgs()).toEqual(['analyze', '-dir', '/tmp/fake-traces', '-kind', 'security', '-id', 'xrealm'])

    execFileMock.mockClear()
    const filtered = await getSecurity(req('/api/analysis/security?traceId=xrealm&realm=gno.land/r/demo/rlbank'))
    expect(filtered.status).toBe(200)
    expect(engineArgs()).toContain('-realm')
    expect(engineArgs()).toContain('gno.land/r/demo/rlbank')
  })

  it('returns call and state-diff comparisons for two traces', async () => {
    execFileMock.mockImplementation(
      (_f: string, args: string[], _o: unknown, cb: (e: null, r: { stdout: string }) => void) => {
        const kind = args[args.indexOf('-kind') + 1]
        cb(null, { stdout: JSON.stringify({ ...FIXTURE, kind, traceA: 'xrealm', traceB: 'other' }) })
      },
    )
    const calls = await getCompareCalls(req('/api/analysis/compare-calls?a=xrealm&b=other'))
    expect(calls.status).toBe(200)
    expect((await calls.json()).kind).toBe('calls')
    expect(engineArgs()).toEqual(['analyze', '-dir', '/tmp/fake-traces', '-kind', 'calls', '-a', 'xrealm', '-b', 'other'])

    execFileMock.mockClear()
    const state = await getCompareState(req('/api/analysis/compare-state?a=xrealm&b=other'))
    expect(state.status).toBe(200)
    expect((await state.json()).kind).toBe('statediff')
  })

  it('rejects malformed requests with 400 and never starts the engine', async () => {
    const badPaths = [
      '/api/analysis/gas',
      '/api/analysis/gas?traceId=../etc',
      '/api/analysis/gas?traceId=xrealm&top=abc',
      '/api/analysis/gas?traceId=xrealm&top=0',
      '/api/analysis/gas?traceId=xrealm&top=101',
      '/api/analysis/state?traceId=',
      '/api/analysis/state?traceId=a%20b',
      '/api/analysis/compare-calls?a=xrealm',
      '/api/analysis/compare-calls?a=xrealm&b=xrealm',
      '/api/analysis/compare-calls?a=../x&b=other',
      '/api/analysis/compare-state?a=xrealm&b=xrealm',
      '/api/analysis/compare-state?a=xrealm&b=bad%20id',
      '/api/analysis/security?traceId=xrealm&realm=../secret',
      '/api/analysis/security?traceId=xrealm&realm=gno.land/r/x%20y',
    ]
    const handlers = [
      [getGas, '/api/analysis/gas'],
      [getState, '/api/analysis/state'],
      [getCompareCalls, '/api/analysis/compare-calls'],
      [getCompareState, '/api/analysis/compare-state'],
      [getSecurity, '/api/analysis/security'],
      [getDiagnosis, '/api/analysis/diagnosis'],
      [getSuggestFix, '/api/analysis/suggest-fix'],
    ] as const
    for (const path of badPaths) {
      const base = path.split('?')[0]
      		const handler = handlers.find(([, p]) => p === base)?.[0]
      expect(handler, path).toBeTruthy()
      const response = await handler!(req(path))
      expect(response.status, path).toBe(400)
      const body = await response.json()
      expect(body.error, path).toBe('INVALID_REQUEST')
    }
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('returns 404 when the trace does not exist or the trace directory is missing', async () => {
    const missing = await getGas(req('/api/analysis/gas?traceId=ghost'))
    expect(missing.status).toBe(404)
    expect((await missing.json()).code).toBe('missing-trace')

    const missingCompare = await getCompareCalls(req('/api/analysis/compare-calls?a=xrealm&b=ghost'))
    expect(missingCompare.status).toBe(404)
    expect((await missingCompare.json()).code).toBe('missing-trace')

    readdirMock.mockRejectedValueOnce(new Error('ENOENT'))
    const noDir = await getGas(req('/api/analysis/gas?traceId=xrealm'))
    expect(noDir.status).toBe(404)
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('returns 429 when rate limited and does not start the engine', async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false, retryAfter: 30 })
    const response = await getGas(req('/api/analysis/gas?traceId=xrealm'))
    expect(response.status).toBe(429)
    const body = await response.json()
    expect(body.error).toBe('RATE_LIMITED')
    expect(body.retryAfter).toBe(30)
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('reports a missing engine as 503, with a hosted message when no Go toolchain exists', async () => {
    execFileMock.mockImplementation((_f: string, _a: string[], _o: unknown, cb: (e: NodeJS.ErrnoException) => void) => {
      const error = new Error('spawn gnolens ENOENT') as NodeJS.ErrnoException
      error.code = 'ENOENT'
      cb(error)
    })
    const hosted = await getDiagnosis(req('/api/analysis/diagnosis?traceId=xrealm'))
    expect(hosted.status).toBe(503)
    const hostedBody = await hosted.json()
    expect(hostedBody.code).toBe('engine-missing')
    expect(hostedBody.error).toContain('This hosted build has no Go toolchain')

    // A configured GNOLENS_BIN that cannot be started gets the install hint.
    execFileMock.mockImplementation((_f: string, _a: string[], _o: unknown, cb: (e: NodeJS.ErrnoException) => void) => {
      const error = new Error('spawn /missing/gnolens ENOENT') as NodeJS.ErrnoException
      error.code = 'ENOENT'
      cb(error)
    })
    process.env.GNOLENS_BIN = '/missing/gnolens'
    try {
      const response = await getDiagnosis(req('/api/analysis/diagnosis?traceId=xrealm'))
      expect(response.status).toBe(503)
      const body = await response.json()
      expect(body.code).toBe('engine-missing')
      expect(body.error).toContain('GNOLENS_BIN')
    } finally {
      delete process.env.GNOLENS_BIN
    }
  })

  it('returns 504 on timeout and 500 with bounded detail on engine failure', async () => {
    execFileMock.mockImplementation((_f: string, _a: string[], _o: unknown, cb: (e: unknown) => void) => {
      const error = Object.assign(new Error('killed'), { killed: true })
      cb(error)
    })
    const timeout = await getSuggestFix(req('/api/analysis/suggest-fix?traceId=xrealm'))
    expect(timeout.status).toBe(504)
    expect((await timeout.json()).code).toBe('timeout')

    execFileMock.mockImplementation((_f: string, _a: string[], _o: unknown, cb: (e: unknown) => void) => {
      cb(Object.assign(new Error('boom'), { stderr: 'x'.repeat(5000) }))
    })
    const failed = await getState(req('/api/analysis/state?traceId=xrealm'))
    expect(failed.status).toBe(500)
    const body = await failed.json()
    expect(body.code).toBe('engine-failed')
    expect(body.detail.length).toBe(2000)
  })

  it('passes through a large engine response intact', async () => {
    const bigEvidence = Array.from({ length: 3000 }, (_, i) => ({
      traceId: 'xrealm',
      kind: 'operation',
      operationIndex: i,
      gas: i,
      gasMeasurement: 'measured: GnoVM gas meter (gnolens -meter)',
    }))
    execFileMock.mockImplementation((_f: string, _a: string[], _o: unknown, cb: (e: null, r: { stdout: string }) => void) => {
      cb(null, { stdout: JSON.stringify({ ...FIXTURE, evidence: bigEvidence, evidenceTotal: 3000, evidenceTruncated: true }) })
    })
    const response = await getGas(req('/api/analysis/gas?traceId=xrealm'))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.evidence).toHaveLength(3000)
    expect(body.evidenceTruncated).toBe(true)
  })
})
