import { getNetwork } from './networks'
import type { GnoNetworkId } from '@/types/gno'

/**
 * Minimal Tendermint2 JSON-RPC client.
 *
 * Only the documented methods are used:
 * status, block, block_results, tx, abci_query, abci_info.
 * There is no `tx_search` and no subscription endpoint on a standard node.
 */

export type RpcErrorCode =
  | 'TX_NOT_FOUND'
  | 'NOT_FOUND'
  | 'QUERY_FAILED'
  | 'RATE_LIMITED'
  | 'RPC_UNAVAILABLE'
  | 'BAD_RESPONSE'

export class GnoRpcError extends Error {
  constructor(
    public readonly code: RpcErrorCode,
    message: string,
    public readonly detail?: string,
  ) {
    super(message)
    this.name = 'GnoRpcError'
  }
}

export interface RpcOptions {
  network: GnoNetworkId
  timeoutMs?: number
  retries?: number
  /** Injectable fetch, for tests. */
  fetchImpl?: typeof fetch
}

interface JsonRpcResponse<T> {
  jsonrpc?: string
  id?: unknown
  result?: T
  error?: { code?: number; message?: string; data?: string }
}

const DEFAULT_TIMEOUT_MS = 12_000
const DEFAULT_RETRIES = 2

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Retry only on transport failures, 429 and 5xx. */
function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500
}

export async function rpcCall<T>(
  method: string,
  params: Record<string, unknown>,
  options: RpcOptions,
): Promise<T> {
  const network = getNetwork(options.network)
  const url = network.rpcUrl
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const retries = options.retries ?? DEFAULT_RETRIES
  const doFetch = options.fetchImpl ?? fetch

  let lastError: GnoRpcError | null = null

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    try {
      const response = await doFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: controller.signal,
        cache: 'no-store',
      })

      if (!response.ok) {
        if (isRetryableStatus(response.status)) {
          lastError =
            response.status === 429
              ? new GnoRpcError('RATE_LIMITED', `RPC rate limited ${method}`)
              : new GnoRpcError('RPC_UNAVAILABLE', `RPC returned ${response.status}`)
          if (attempt < retries) {
            await sleep(250 * 2 ** attempt)
            continue
          }
          throw lastError
        }
        throw new GnoRpcError(
          'RPC_UNAVAILABLE',
          `RPC returned ${response.status} for ${method}`,
        )
      }

      let body: JsonRpcResponse<T>
      try {
        body = (await response.json()) as JsonRpcResponse<T>
      } catch {
        throw new GnoRpcError('BAD_RESPONSE', `RPC returned invalid JSON for ${method}`)
      }

      if (body.error) {
        throw mapJsonRpcError(method, body.error)
      }

      if (body.result === undefined) {
        throw new GnoRpcError('BAD_RESPONSE', `RPC returned no result for ${method}`)
      }

      return body.result
    } catch (error) {
      if (error instanceof GnoRpcError) {
        // A node-level JSON-RPC error is a real answer, never retried.
        if (error.code === 'TX_NOT_FOUND' || error.code === 'NOT_FOUND') throw error
        lastError = error
      } else if (error instanceof Error && error.name === 'AbortError') {
        lastError = new GnoRpcError('RPC_UNAVAILABLE', `RPC timeout after ${timeoutMs}ms`)
      } else {
        lastError = new GnoRpcError(
          'RPC_UNAVAILABLE',
          error instanceof Error ? error.message : 'Unknown RPC failure',
        )
      }

      if (attempt < retries) {
        await sleep(250 * 2 ** attempt)
        continue
      }
    } finally {
      clearTimeout(timer)
    }
  }

  throw lastError ?? new GnoRpcError('RPC_UNAVAILABLE', 'RPC call failed')
}

function mapJsonRpcError(
  method: string,
  error: { code?: number; message?: string; data?: string },
): GnoRpcError {
  const message = error.message ?? 'RPC error'
  const detail = error.data ?? undefined

  if (/Could not find tx result|tx not found/i.test(message)) {
    return new GnoRpcError('TX_NOT_FOUND', 'Transaction not found on this network.', detail)
  }
  if (error.code === -32602) {
    return new GnoRpcError('NOT_FOUND', `Invalid params for ${method}: ${message}`, detail)
  }
  return new GnoRpcError('RPC_UNAVAILABLE', `RPC error for ${method}: ${message}`, detail)
}

export interface NodeStatus {
  chainId: string
  latestHeight: number
  latestBlockTime: string | null
  catchingUp: boolean
  moniker: string | null
  txIndex: string | null
  rpcUrl: string
}

export async function getStatus(options: RpcOptions): Promise<NodeStatus> {
  const result = await rpcCall<{
    node_info?: { network?: string; moniker?: string; other?: { tx_index?: string } }
    sync_info?: {
      latest_block_height?: string
      latest_block_time?: string
      catching_up?: boolean
    }
  }>('status', {}, options)

  const height = Number(result.sync_info?.latest_block_height ?? 0)
  return {
    chainId: result.node_info?.network ?? getNetwork(options.network).chainId,
    latestHeight: Number.isFinite(height) ? height : 0,
    latestBlockTime: result.sync_info?.latest_block_time ?? null,
    catchingUp: Boolean(result.sync_info?.catching_up),
    moniker: result.node_info?.moniker ?? null,
    txIndex: result.node_info?.other?.tx_index ?? null,
    rpcUrl: getNetwork(options.network).rpcUrl,
  }
}

export interface RpcTxResult {
  hash: string
  height: string
  index: number
  tx_result?: {
    ResponseBase?: {
      Error?: { '@type'?: string; [key: string]: unknown } | null
      Data?: string | null
      Events?: unknown
      Log?: string
      Info?: string
    }
    GasWanted?: string
    GasUsed?: string
  }
  tx?: string
}

export async function getTxByHash(
  hashBase64: string,
  options: RpcOptions,
): Promise<RpcTxResult> {
  return rpcCall<RpcTxResult>('tx', { hash: hashBase64 }, options)
}

export interface RpcBlock {
  block_meta?: { block_id?: { hash?: string }; header?: Record<string, unknown> }
  block?: {
    header?: Record<string, unknown>
    data?: { txs?: string[] | null }
  }
}

export async function getBlock(
  height: number | 'latest',
  options: RpcOptions,
): Promise<RpcBlock> {
  const params = height === 'latest' ? {} : { height: String(height) }
  return rpcCall<RpcBlock>('block', params, options)
}

export interface RpcBlockResults {
  height: string
  results?: {
    deliver_tx?: Array<RpcTxResult['tx_result']> | null
    begin_block?: unknown
    end_block?: unknown
  }
}

export async function getBlockResults(
  height: number,
  options: RpcOptions,
): Promise<RpcBlockResults> {
  return rpcCall<RpcBlockResults>('block_results', { height: String(height) }, options)
}

export interface RpcAbciResponse {
  response?: {
    ResponseBase?: {
      Error?: { '@type'?: string; [key: string]: unknown } | null
      Data?: string | null
      Events?: unknown
      Log?: string
      Info?: string
    }
    Key?: string | null
    Value?: string | null
    Height?: string
  }
}

/**
 * `abci_query` returns HTTP 200 for both success and failure.
 * The failure lives at `response.ResponseBase.Error`.
 */
export async function abciQuery(
  path: string,
  dataBase64: string | null,
  options: RpcOptions & { height?: number },
): Promise<{ data: string | null; log: string; errorType: string | null }> {
  const params: Record<string, unknown> = { path, prove: false }
  if (dataBase64 !== null) params.data = dataBase64
  if (options.height !== undefined) params.height = String(options.height)

  let result: RpcAbciResponse
  try {
    result = await rpcCall<RpcAbciResponse>('abci_query', params, options)
  } catch (error) {
    if (error instanceof GnoRpcError) {
      throw new GnoRpcError('QUERY_FAILED', `Query ${path} failed`, error.message)
    }
    throw error
  }

  const base = result.response?.ResponseBase
  if (base?.Error) {
    throw new GnoRpcError(
      'QUERY_FAILED',
      `Query ${path} failed`,
      base.Log || JSON.stringify(base.Error),
    )
  }

  return {
    data: base?.Data ?? null,
    log: base?.Log ?? '',
    errorType: null,
  }
}

export function decodeBase64(value: string): Uint8Array {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(value, 'base64'))
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function encodeBase64(bytes: Uint8Array | string): string {
  const data = typeof bytes === 'string' ? bytes : bytes
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(data).toString('base64')
  }
  if (typeof data === 'string') return btoa(data)
  let binary = ''
  for (const byte of data) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function decodeBase64Utf8(value: string): string {
  return new TextDecoder().decode(decodeBase64(value))
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}
