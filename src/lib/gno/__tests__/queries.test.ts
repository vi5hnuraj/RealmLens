import { afterEach, describe, it, expect, vi } from 'vitest'
import { parseCoins } from '../queries'
import {
  getPackageFile,
  getPackageFileList,
  getPackageFunctions,
  isSafePackageFileName,
} from '../queries'

afterEach(() => {
  vi.unstubAllGlobals()
})

function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

function rpcFetch(handler: (method: string, params: Record<string, unknown>) => unknown) {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      method?: string
      params?: Record<string, unknown>
    }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: handler(body.method ?? '', body.params ?? {}) }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
}

describe('parseCoins', () => {
  it('parses a single coin string', () => {
    expect(parseCoins('23047ugnot')).toEqual([{ amount: '23047', denom: 'ugnot' }])
  })

  it('parses a comma separated list', () => {
    expect(parseCoins('100ugnot,5uatom')).toEqual([
      { amount: '100', denom: 'ugnot' },
      { amount: '5', denom: 'uatom' },
    ])
  })

  it('handles the empty balance', () => {
    expect(parseCoins('')).toEqual([])
    expect(parseCoins('0')).toEqual([])
    expect(parseCoins(null)).toEqual([])
  })

  it('parses the JSON array form', () => {
    expect(parseCoins([{ denom: 'ugnot', amount: '42' }])).toEqual([
      { amount: '42', denom: 'ugnot' },
    ])
  })

  it('parses numbers inside the JSON array form', () => {
    expect(parseCoins([{ denom: 'ugnot', amount: 42 }])).toEqual([
      { amount: '42', denom: 'ugnot' },
    ])
  })

  it('accepts large balances without precision loss', () => {
    expect(parseCoins('28635659903ugnot')).toEqual([
      { amount: '28635659903', denom: 'ugnot' },
    ])
  })

  it('ignores malformed entries', () => {
    expect(parseCoins('nonsense')).toEqual([])
    expect(parseCoins([null, {}, 'x'])).toEqual([])
  })
})

describe('package source queries', () => {
  it('accepts only safe base file names', () => {
    expect(isSafePackageFileName('main.gno')).toBe(true)
    expect(isSafePackageFileName('my_file-2.gno')).toBe(true)
    expect(isSafePackageFileName('../secret.gno')).toBe(false)
    expect(isSafePackageFileName('a/b.gno')).toBe(false)
    expect(isSafePackageFileName('a\\b.gno')).toBe(false)
    expect(isSafePackageFileName('notes.txt')).toBe(false)
    expect(isSafePackageFileName('')).toBe(false)
  })

  it('reads a package file list from vm/qfile at a height', async () => {
    let seen: Record<string, unknown> = {}
    vi.stubGlobal(
      'fetch',
      rpcFetch((method, params) => {
        seen = { method, ...params }
        return { response: { ResponseBase: { Data: b64('main.gno\nREADME.md\n'), Error: null, Log: '' } } }
      }),
    )
    const result = await getPackageFileList('gno.land/r/demo/x', 'mainnet', 123)
    expect(result).toEqual({ ok: true, files: ['main.gno', 'README.md'] })
    expect(seen.path).toBe('vm/qfile')
    expect(seen.height).toBe('123')
  })

  it('returns exact file bytes and reports query errors', async () => {
    vi.stubGlobal(
      'fetch',
      rpcFetch(() => ({
        response: { ResponseBase: { Data: b64('package x\n'), Error: null, Log: '' } },
      })),
    )
    const ok = await getPackageFile('gno.land/r/demo/x', 'main.gno', 'mainnet', 123)
    expect(ok.ok).toBe(true)
    expect(Buffer.from(ok.bytes ?? []).toString('utf8')).toBe('package x\n')

    vi.stubGlobal(
      'fetch',
      rpcFetch(() => ({
        response: { ResponseBase: { Data: null, Error: { '@type': '/std.InternalError' }, Log: 'pruned' } },
      })),
    )
    const failed = await getPackageFile('gno.land/r/demo/x', 'main.gno', 'mainnet', 123)
    expect(failed.ok).toBe(false)
    expect(failed.bytes).toBeNull()
    expect(failed.error).toContain('pruned')
  })

  it('rejects an unsafe file name before any RPC call', async () => {
    let called = false
    vi.stubGlobal(
      'fetch',
      (async () => {
        called = true
        return new Response('{}')
      }) as unknown as typeof fetch,
    )
    const result = await getPackageFile('gno.land/r/demo/x', '../secret.gno', 'mainnet')
    expect(result.ok).toBe(false)
    expect(called).toBe(false)
  })

  it('parses vm/qfuncs signatures defensively', async () => {
    vi.stubGlobal(
      'fetch',
      rpcFetch(() => ({
        response: {
          ResponseBase: {
            Data: b64(JSON.stringify([{ FuncName: 'Mint', Params: [{ Name: 'cur', Type: '.uverse.realm' }, { Name: 'to', Type: 'string' }] }])),
            Error: null,
            Log: '',
          },
        },
      })),
    )
    const result = await getPackageFunctions('gno.land/r/demo/x', 'mainnet')
    expect(result.ok).toBe(true)
    expect(result.functions[0]?.name).toBe('Mint')
    expect(result.functions[0]?.params.map((p) => p.type)).toEqual(['.uverse.realm', 'string'])
  })
})
