import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getSourceIntelligence, sha256Hex } from '../source-intelligence'

const HASH = 'tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo='
const REALM = 'gno.land/r/akkadia/beta/abt'
const FILE = 'avatar.gno'
const SOURCE = 'package abt\n\nfunc Mint(cur realm, to string, amount int) {}\n'
const CALL_TX_B64 =
  'CpEBCgovdm0ubV9jYWxsEoIBCihnMWQ4eWFwODl6YXNmY3BmaHZyN21yZ3Fsc2d2ZTR6eXc0NnBmemF1Ihtnbm8ubGFuZC9yL2Fra2FkaWEvYmV0YS9hYnQqBE1pbnQyKGcxZTJwdWd0ZGdmcjBzNG0wczM0ZXlyOXMzODVqd2N2OTI1Njh2dWQyCTEwMDAwMDAwMBIRCJSq/RUSCjIzMDQ3dWdub3Qafgo6ChMvdG0uUHViS2V5U2VjcDI1NmsxEiMKIQP0XL0rK3aHdILqhFXLawYPAMblBICrPLlDCyurXKK9zRJA/UAIyjRMzBDTQPISoscImMaY718lmhTsGLlUbC6lizBMpx+gPjRJD2e0Q3eBHul7z9Hxpl2ah73z+/kJ9bPANw=='

const SUCCESS_TX = {
  hash: HASH,
  height: '2256906',
  index: 0,
  tx_result: {
    ResponseBase: { Error: null, Data: null, Events: null, Log: 'msg:0,success:true,log:,events:[]', Info: '' },
    GasWanted: '46093588',
    GasUsed: '39600000',
  },
  tx: CALL_TX_B64,
}

function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

function rpcResponse(result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function errorResult(log: string) {
  return { response: { ResponseBase: { Data: null, Error: { '@type': '/std.InternalError' }, Log: log } } }
}

interface HandlerOptions {
  files: Record<string, string>
  errorHeights?: Array<number | null>
  listOverride?: string[]
  tipError?: boolean
}

function makeFetch(options: HandlerOptions): typeof fetch {
  const errorHeights = new Set(options.errorHeights ?? [])
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      method?: string
      params?: Record<string, unknown>
    }
    const method = body.method ?? ''
    const params = body.params ?? {}

    if (method === 'tx') return rpcResponse(SUCCESS_TX)
    if (method === 'status') {
      return rpcResponse({
        node_info: { network: 'gnoland-1', moniker: 'node', other: { tx_index: 'on' } },
        sync_info: { latest_block_height: '2257200', catching_up: false },
      })
    }
    if (method === 'block') {
      return rpcResponse({
        block_meta: { block_id: { hash: 'abc=' } },
        block: {
          header: { chain_id: 'gnoland-1', time: '2026-12-13T14:00:00Z', proposer_address: 'g1prop' },
          data: { txs: [CALL_TX_B64] },
        },
      })
    }
    if (method === 'block_results') return rpcResponse({ results: { deliver_tx: [] } })

    if (method === 'abci_query') {
      const height = typeof params.height === 'string' ? Number(params.height) : null
      const path = String(params.path ?? '')
      const data = String(params.data ?? '')
      const target = Buffer.from(data, 'base64').toString('utf8')

      if (path === 'vm/qfile') {
        const isTip = height === null
        const failed = errorHeights.has(height) || (isTip && options.tipError)
        if (failed) return rpcResponse(errorResult('state at this height is not available'))
        if (target === REALM) {
          const names = options.listOverride ?? Object.keys(options.files)
          return rpcResponse({
            response: { ResponseBase: { Data: b64(names.join('\n') + '\n'), Error: null, Log: '' } },
          })
        }
        if (target.startsWith(`${REALM}/`)) {
          const name = target.slice(REALM.length + 1)
          const text = options.files[name]
          if (text === undefined) return rpcResponse(errorResult(`file ${name} is not available`))
          return rpcResponse({ response: { ResponseBase: { Data: b64(text), Error: null, Log: '' } } })
        }
        return rpcResponse(errorResult('package is not available'))
      }

      if (path === 'vm/qpkg_json') {
        return rpcResponse({
          response: { ResponseBase: { Data: b64(JSON.stringify({ names: ['Mint', 'Render'] })), Error: null, Log: '' } },
        })
      }
      if (path === 'vm/qrender') {
        return rpcResponse({ response: { ResponseBase: { Data: b64('# ABT'), Error: null, Log: '' } } })
      }
      if (path === 'vm/qfuncs') {
        return rpcResponse({
          response: {
            ResponseBase: {
              Data: b64(
                JSON.stringify([
                  { FuncName: 'Mint', Params: [{ Name: 'cur', Type: '.uverse.realm' }, { Name: 'to', Type: 'string' }] },
                ]),
              ),
              Error: null,
              Log: '',
            },
          },
        })
      }
      return rpcResponse({ response: { ResponseBase: { Data: null, Error: null, Log: '' } } })
    }
    return rpcResponse({})
  }) as typeof fetch
}

let tempDirs: string[] = []
const oldRoots = process.env.REALMLENS_TRACE_SOURCE_ROOTS

async function makeLocalDir(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'realmlens-src-'))
  tempDirs.push(dir)
  for (const [name, text] of Object.entries(files)) {
    await writeFile(join(dir, name), text, 'utf8')
  }
  return dir
}

beforeEach(() => {
  vi.unstubAllGlobals()
  tempDirs = []
})

afterEach(async () => {
  vi.unstubAllGlobals()
  if (oldRoots === undefined) delete process.env.REALMLENS_TRACE_SOURCE_ROOTS
  else process.env.REALMLENS_TRACE_SOURCE_ROOTS = oldRoots
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('getSourceIntelligence', () => {
  it('verifies a local source file against vm/qfile at the transaction height', async () => {
    const dir = await makeLocalDir({ [FILE]: SOURCE })
    process.env.REALMLENS_TRACE_SOURCE_ROOTS = dir
    vi.stubGlobal('fetch', makeFetch({ files: { [FILE]: SOURCE } }))

    const result = await getSourceIntelligence(HASH, 'mainnet')
    expect(result.hash).toBe(HASH)
    expect(result.network).toBe('mainnet')
    expect(result.traceAvailable).toBe(false)
    expect(result.realms).toHaveLength(1)

    const realm = result.realms[0]!
    expect(realm.path).toBe(REALM)
    expect(realm.roles).toEqual(['call'])
    expect(realm.existsOnChain).toBe(true)
    expect(realm.namedValues).toContain('Mint')
    expect(realm.functions).toContain('Mint')
    expect(realm.source.status).toBe('verified-transaction-height')
    expect(realm.source.provenance).toBe('qfile-tx-height')
    expect(realm.source.checkedHeight).toBe(2256906)
    expect(
      realm.source.notes.some(
        (note) =>
          note.includes('does not prove') && note.includes('execution'),
      ),
    ).toBe(true)
    expect(realm.source.mismatchedFiles).toEqual([])

    const file = realm.source.files[0]!
    expect(file.file).toBe(FILE)
    expect(file.status).toBe('verified-transaction-height')
    expect(file.checkedHeight).toBe(2256906)
    expect(file.localSha256).toBe(sha256Hex(new TextEncoder().encode(SOURCE)))
    expect(file.chainSha256).toBe(file.localSha256)
    expect(file.localDir).toBe(dir)
    expect(realm.source.functionLocations.Mint?.[0]).toEqual({ file: FILE, line: 3 })
  })

  it('reports a mismatch when local and chain digests differ', async () => {
    const dir = await makeLocalDir({ [FILE]: `${SOURCE}\n// local edit\n` })
    process.env.REALMLENS_TRACE_SOURCE_ROOTS = dir
    vi.stubGlobal('fetch', makeFetch({ files: { [FILE]: SOURCE } }))

    const result = await getSourceIntelligence(HASH, 'mainnet')
    const realm = result.realms[0]!
    expect(realm.source.status).toBe('mismatch')
    expect(realm.source.mismatchedFiles).toEqual([FILE])
    expect(realm.source.files[0]?.status).toBe('mismatch')
    expect(realm.source.files[0]?.localSha256).not.toBe(realm.source.files[0]?.chainSha256)
  })

  it('falls back to height-1 and records verified-prior-height provenance', async () => {
    const dir = await makeLocalDir({ [FILE]: SOURCE })
    process.env.REALMLENS_TRACE_SOURCE_ROOTS = dir
    vi.stubGlobal('fetch', makeFetch({ files: { [FILE]: SOURCE }, errorHeights: [2256906] }))

    const result = await getSourceIntelligence(HASH, 'mainnet')
    const realm = result.realms[0]!
    expect(realm.source.status).toBe('verified-prior-height')
    expect(realm.source.provenance).toBe('qfile-prior-height')
    expect(realm.source.files[0]?.status).toBe('verified-prior-height')
    expect(realm.source.files[0]?.checkedHeight).toBe(2256905)
    expect(realm.source.notes.some((note) => note.includes('prior block height'))).toBe(true)
  })

  it('falls back to tip and records verified-current plus attempted heights', async () => {
    const dir = await makeLocalDir({ [FILE]: SOURCE })
    process.env.REALMLENS_TRACE_SOURCE_ROOTS = dir
    vi.stubGlobal(
      'fetch',
      makeFetch({ files: { [FILE]: SOURCE }, errorHeights: [2256906, 2256905] }),
    )

    const result = await getSourceIntelligence(HASH, 'mainnet')
    const realm = result.realms[0]!
    expect(realm.source.status).toBe('verified-current')
    expect(realm.source.provenance).toBe('qfile-tip')
    expect(realm.source.checkedHeight).toBeNull()
    expect(realm.source.attemptedHeights).toEqual([2256906, 2256905, null])
    expect(realm.source.files[0]?.status).toBe('verified-current')
    expect(realm.source.notes.some((note) => note.includes('transaction height'))).toBe(true)
  })

  it('does not mark a source verified when local evidence is missing', async () => {
    const empty = await makeLocalDir({})
    process.env.REALMLENS_TRACE_SOURCE_ROOTS = empty
    vi.stubGlobal('fetch', makeFetch({ files: { [FILE]: SOURCE } }))

    const result = await getSourceIntelligence(HASH, 'mainnet')
    const realm = result.realms[0]!
    expect(realm.source.status).toBe('unavailable')
    expect(realm.source.files[0]?.status).toBe('chain-only')
    expect(realm.source.files[0]?.localSha256).toBeNull()
  })

  it('reports unavailable when vm/qfile fails at every height', async () => {
    const dir = await makeLocalDir({ [FILE]: SOURCE })
    process.env.REALMLENS_TRACE_SOURCE_ROOTS = dir
    vi.stubGlobal(
      'fetch',
      makeFetch({
        files: { [FILE]: SOURCE },
        errorHeights: [2256906, 2256905],
        tipError: true,
      }),
    )

    const result = await getSourceIntelligence(HASH, 'mainnet')
    const realm = result.realms[0]!
    expect(realm.source.status).toBe('unavailable')
    expect(realm.source.files).toEqual([])
    expect(realm.source.notes.some((note) => note.includes('vm/qfile did not answer'))).toBe(true)
  })

  it('ignores unsafe names in the chain file list', async () => {
    const dir = await makeLocalDir({ [FILE]: SOURCE })
    process.env.REALMLENS_TRACE_SOURCE_ROOTS = dir
    vi.stubGlobal(
      'fetch',
      makeFetch({
        files: { [FILE]: SOURCE },
        listOverride: ['../secret.gno', FILE],
      }),
    )

    const result = await getSourceIntelligence(HASH, 'mainnet')
    const realm = result.realms[0]!
    expect(realm.source.files.map((file) => file.file)).toEqual([FILE])
    expect(realm.source.status).toBe('verified-transaction-height')
  })
})
