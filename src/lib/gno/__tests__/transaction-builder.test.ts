import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { buildGnoTransaction } from '../transaction-builder'
import { GnoRpcError } from '../rpc'

/**
 * Fixtures in this file are recorded RPC responses, shaped exactly like
 * rpc.gno.land answers. They are labelled as fixtures: no test here claims to
 * talk to a live node (see integration.test.ts for that).
 */

const CALL_TX_B64 =
  'CpEBCgovdm0ubV9jYWxsEoIBCihnMWQ4eWFwODl6YXNmY3BmaHZyN21yZ3Fsc2d2ZTR6eXc0NnBmemF1Ihtnbm8ubGFuZC9yL2Fra2FkaWEvYmV0YS9hYnQqBE1pbnQyKGcxZTJwdWd0ZGdmcjBzNG0wczM0ZXlyOXMzODVqd2N2OTI1Njh2dWQyCTEwMDAwMDAwMBIRCJSq/RUSCjIzMDQ3dWdub3Qafgo6ChMvdG0uUHViS2V5U2VjcDI1NmsxEiMKIQP0XL0rK3aHdILqhFXLawYPAMblBICrPLlDCyurXKK9zRJA/UAIyjRMzBDTQPISoscImMaY718lmhTsGLlUbC6lizBMpx+gPjRJD2e0Q3eBHul7z9Hxpl2ah73z+/kJ9bPANw=='

const HASH = 'tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo='

function rpcResponse(result: unknown) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function rpcError(message: string, code = -32603) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code, message } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

interface Handler {
  method: string
  params: Record<string, unknown>
  url: string
}

function makeFetch(
  routes: (request: Handler) => Response | undefined,
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString()
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      method?: string
      params?: Record<string, unknown>
    }
    const response = routes({
      method: body.method ?? '',
      params: body.params ?? {},
      url,
    })
    return response ?? rpcResponse({})
  }) as typeof fetch
}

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

beforeEach(() => {
  vi.unstubAllGlobals()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('buildGnoTransaction (fixtures)', () => {
  it('builds a normalized transaction from a successful call', async () => {
    const fetchImpl = makeFetch(({ method, params }) => {
      if (method === 'tx') return rpcResponse(SUCCESS_TX)
      if (method === 'status') {
        return rpcResponse({
          node_info: { network: 'gnoland-1', moniker: 'node', other: { tx_index: 'off' } },
          sync_info: { latest_block_height: '2257200', catching_up: false },
        })
      }
      if (method === 'block') {
        return rpcResponse({
          block_meta: { block_id: { hash: 'abc=' } },
          block: {
            header: { chain_id: 'gnoland-1', time: '2026-12-13T14:00:00Z', proposer_address: 'g1proposer' },
            data: { txs: [CALL_TX_B64] },
          },
        })
      }
      if (method === 'abci_query') {
        const path = String(params.path)
        if (path.startsWith('bank/balances/')) return rpcResponse({ response: { ResponseBase: { Data: b64('5000000ugnot'), Error: null, Log: '' } } })
        if (path.startsWith('auth/accounts/')) {
          return rpcResponse({
            response: {
              ResponseBase: {
                Data: b64(JSON.stringify({ BaseAccount: { account_number: '1', sequence: '2' } })),
                Error: null,
                Log: '',
              },
            },
          })
        }
        if (path === 'vm/qpkg_json') {
          return rpcResponse({ response: { ResponseBase: { Data: b64('{"names":["Mint","Render"]}'), Error: null, Log: '' } } })
        }
        if (path === 'vm/qrender') {
          return rpcResponse({ response: { ResponseBase: { Data: b64('# Token'), Error: null, Log: '' } } })
        }
      }
      return undefined
    })

    vi.stubGlobal('fetch', fetchImpl)

    const tx = await buildGnoTransaction(HASH, { network: 'mainnet' })

    expect(tx.status).toBe('success')
    expect(tx.chainId).toBe('gnoland-1')
    expect(tx.block.height).toBe(2256906)
    expect(tx.block.time).toBe('2026-12-13T14:00:00Z')
    expect(tx.gasUsed).toBe('39600000')
    expect(tx.gasWanted).toBe('46093588')
    expect(tx.messages[0]?.realmPath).toBe('gno.land/r/akkadia/beta/abt')
    expect(tx.messages[0]?.functionName).toBe('Mint')
    expect(tx.error).toBeNull()
    expect(tx.realms[0]?.exists).toBe(true)
    expect(tx.realms[0]?.names).toContain('Mint')
    expect(tx.warnings.some((warning) => warning.includes('transaction index'))).toBe(true)
    expect(tx.hasCallTrace).toBe(false)
    expect(tx.signatureCount).toBe(1)
    expect(tx.signerVerification).toBe('not-verified')
    expect(tx.evidence?.messages).toBe('decoded-tx')
    expect(tx.evidence?.block).toBe('block')
    expect(tx.evidence?.transaction).toBe('on-chain')
  })

  it('builds before/after balance changes from height queries', async () => {
    const balances: Record<string, string> = {}
    const fetchImpl = makeFetch(({ method, params }) => {
      if (method === 'tx') return rpcResponse(SUCCESS_TX)
      if (method === 'block') {
        return rpcResponse({ block: { header: { chain_id: 'gnoland-1' }, data: { txs: [CALL_TX_B64] } } })
      }
      if (method === 'abci_query') {
        const path = String(params.path)
        if (path.startsWith('bank/balances/')) {
          const height = String(params.height ?? '')
          const amount = height === '2256905' ? '10000000ugnot' : '7000000ugnot'
          balances[path] = amount
          return rpcResponse({ response: { ResponseBase: { Data: b64(amount), Error: null, Log: '' } } })
        }
        return rpcResponse({ response: { ResponseBase: { Data: b64('{}'), Error: null, Log: '' } } })
      }
      return undefined
    })
    vi.stubGlobal('fetch', fetchImpl)

    const tx = await buildGnoTransaction(HASH, { network: 'mainnet' })
    const senderRow = tx.balances.find((row) => row.address === 'g1d8yap89zasfcpfhvr7mrgqlsgve4zyw46pfzau')

    expect(senderRow).toBeDefined()
    expect(senderRow?.before).toBe('10000000')
    expect(senderRow?.after).toBe('7000000')
    expect(senderRow?.delta).toBe('-3000000')
    expect(senderRow?.source).toBe('bank-at-height')
  })

  it('marks a failed transaction and parses the error', async () => {
    const failedTx = {
      ...SUCCESS_TX,
      tx_result: {
        ResponseBase: {
          Error: { '@type': '/vm.PanicError' },
          Log: 'msg:0,success:false,log:panic: abort: unauthorized,events:[]',
        },
        GasWanted: '1000',
        GasUsed: '500',
      },
    }
    vi.stubGlobal(
      'fetch',
      makeFetch(({ method }) => {
        if (method === 'tx') return rpcResponse(failedTx)
        if (method === 'block') return rpcResponse({ block: { header: {}, data: { txs: [CALL_TX_B64] } } })
        if (method === 'status') return rpcResponse({ node_info: {}, sync_info: {} })
        if (method === 'abci_query') {
          return rpcResponse({ response: { ResponseBase: { Data: b64(''), Error: null, Log: '' } } })
        }
        return undefined
      }),
    )

    const tx = await buildGnoTransaction(HASH, { network: 'mainnet' })
    expect(tx.status).toBe('failed')
    expect(tx.error?.type).toBe('/vm.PanicError')
    expect(tx.error?.message).toBe('abort: unauthorized')
    expect(tx.execution.status).toBe('failed')
    expect(tx.execution.children.some((child) => child.status === 'failed')).toBe(true)
  })

  it('reads events from the tx result', async () => {
    const withEvents = {
      ...SUCCESS_TX,
      tx_result: {
        ...SUCCESS_TX.tx_result,
        ResponseBase: {
          ...SUCCESS_TX.tx_result.ResponseBase,
          Events: [{ '@type': '/bank.TransferEvent', from: 'g1a', to: 'g1b', coins: '5ugnot' }],
        },
      },
    }
    vi.stubGlobal(
      'fetch',
      makeFetch(({ method }) => {
        if (method === 'tx') return rpcResponse(withEvents)
        if (method === 'block') return rpcResponse({ block: { header: {}, data: { txs: [] } } })
        if (method === 'status') return rpcResponse({ node_info: {}, sync_info: {} })
        return rpcResponse({ response: { ResponseBase: { Data: b64(''), Error: null, Log: '' } } })
      }),
    )

    const tx = await buildGnoTransaction(HASH, { network: 'mainnet', skipState: true })
    expect(tx.events).toHaveLength(1)
    expect(tx.events[0]?.type).toBe('TransferEvent')
    expect(tx.events[0]?.attrs.find((attr) => attr.key === 'coins')?.value).toBe('5ugnot')
  })

  it('throws TX_NOT_FOUND when the node has no result', async () => {
    vi.stubGlobal(
      'fetch',
      makeFetch(({ method }) => {
        if (method === 'tx') return rpcError('Could not find tx result for hash #abcd')
        return rpcResponse({})
      }),
    )

    await expect(buildGnoTransaction(HASH, { network: 'mainnet' })).rejects.toMatchObject({
      code: 'TX_NOT_FOUND',
    })
  })

  it('rejects an invalid hash before any RPC call', async () => {
    let called = false
    vi.stubGlobal(
      'fetch',
      (async () => {
        called = true
        return rpcResponse({})
      }) as unknown as typeof fetch,
    )

    await expect(buildGnoTransaction('nope', { network: 'mainnet' })).rejects.toBeInstanceOf(
      GnoRpcError,
    )
    expect(called).toBe(false)
  })

  it('keeps the transaction when the node is down for state queries', async () => {
    vi.stubGlobal(
      'fetch',
      makeFetch(({ method, params }) => {
        if (method === 'tx') return rpcResponse(SUCCESS_TX)
        if (method === 'block') return rpcResponse({ block: { header: {}, data: { txs: [] } } })
        if (method === 'status') return rpcResponse({ node_info: {}, sync_info: {} })
        if (method === 'abci_query') {
          const path = String(params.path)
          if (path.startsWith('bank/balances/')) {
            return rpcResponse({
              response: { ResponseBase: { Data: null, Error: { '@type': '/std.InternalError' }, Log: 'pruned' } },
            })
          }
          return rpcResponse({ response: { ResponseBase: { Data: null, Error: null, Log: '' } } })
        }
        return undefined
      }),
    )

    const tx = await buildGnoTransaction(HASH, { network: 'mainnet' })
    expect(tx.status).toBe('success')
    expect(tx.balances.every((row) => row.source === 'bank-tip' || row.source === 'unavailable')).toBe(true)
  })
})
