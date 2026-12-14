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

import { GET } from '../route'

const REPORT = {
  ops: {
    a: 'statedemo',
    b: 'recursion',
    stepsA: 265,
    stepsB: 713,
    same: 0,
    changed: 203,
    inserted: 510,
    removed: 62,
    firstDivergence: 0,
    gasComparable: false,
    rows: [],
    truncated: false,
    digestOnly: false,
  },
  state: {},
  note: 'operation records and state diffs only; nothing was re-run',
}

function request(a = 'statedemo', b = 'recursion') {
  return new Request(`http://localhost/api/trace-compare?a=${a}&b=${b}`)
}

describe('GET /api/trace-compare', () => {
  beforeEach(() => {
    readdirMock.mockReset()
    execFileMock.mockReset()
    checkRateLimitMock.mockReset()
    checkRateLimitMock.mockResolvedValue({ allowed: true })
    readdirMock.mockResolvedValue([
      'statedemo_0_pkg_ops.json',
      'recursion_0_pkg_ops.json',
    ])
    execFileMock.mockImplementation(
      (_file: string, _args: string[], _opts: unknown, callback: (error: null, result: { stdout: string }) => void) => {
        callback(null, { stdout: JSON.stringify(REPORT) })
      },
    )
  })

  it('returns the engine report for a normal request', async () => {
    const response = await GET(request())
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.ops.stepsA).toBe(265)
    expect(body.ops.stepsB).toBe(713)
    expect(checkRateLimitMock).toHaveBeenCalledWith('local', 'compare')
    expect(execFileMock).toHaveBeenCalledTimes(1)
  })

  it('returns 429 and does not start the engine when limited', async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false, retryAfter: 60 })
    const response = await GET(request())
    expect(response.status).toBe(429)
    const body = await response.json()
    expect(body.error).toBe('RATE_LIMITED')
    expect(body.retryAfter).toBe(60)
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('keeps the missing-ops error unchanged', async () => {
    readdirMock.mockResolvedValue(['statedemo_0_pkg_ops.json', 'recursion_0_pkg_0.json'])
    const response = await GET(request())
    expect(response.status).toBe(404)
    const body = await response.json()
    expect(body.code).toBe('missing-ops')
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('keeps the validation errors unchanged', async () => {
    expect((await GET(request('statedemo', 'statedemo'))).status).toBe(400)
    expect((await GET(request('../etc', 'recursion'))).status).toBe(400)
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('reports a missing engine without leaking internals', async () => {
    execFileMock.mockImplementation(
      (_f: string, _a: string[], _o: unknown, callback: (error: NodeJS.ErrnoException) => void) => {
        const error = new Error('spawn gnolens ENOENT') as NodeJS.ErrnoException
        error.code = 'ENOENT'
        callback(error)
      },
    )
    const response = await GET(request())
    expect(response.status).toBe(503)
    const body = await response.json()
    expect(body.code).toBe('engine-missing')
  })
})
