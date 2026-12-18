import type {
  GnoBlockInfo,
  GnoExecutionNode,
  GnoLogLine,
  GnoMessage,
  GnoNetworkId,
  GnoTransaction,
} from '@/types/gno'
import { GnoRpcError, decodeBase64, getBlock, getBlockResults, getStatus, getTxByHash, toHex, type RpcTxResult } from './rpc'
import { normalizeHash, toBase64Url } from './hash'
import { decodeStdTx } from './tx-decoder'
import { normalizeEvents, parseMessageLog, extractTransfers } from './logs'
import { parseTxError } from './errors'
import { getAccountInfo, getBankBalance, getRealmInfo } from './queries'

export interface BuildOptions {
  network: GnoNetworkId
  /** Skip the supplementary state queries (used by tests and MCP fast path). */
  skipState?: boolean
}

function isEmptyHashError(error: unknown): boolean {
  return error instanceof GnoRpcError && error.code === 'TX_NOT_FOUND'
}

function toNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function messageStatus(
  messageIndex: number,
  logs: GnoLogLine[],
  overall: 'success' | 'failed',
): 'success' | 'failed' | 'unknown' {
  const line = logs.find((l) => l.messageIndex === messageIndex)
  if (line?.success !== undefined) return line.success ? 'success' : 'failed'
  const last = logs[logs.length - 1]
  if (last?.messageIndex !== undefined && last.messageIndex > messageIndex) return 'success'
  if (logs.length > 0 && last?.messageIndex === messageIndex) return overall
  return logs.length === 0 ? overall : 'unknown'
}

function buildExecutionTree(
  transaction: Pick<GnoTransaction, 'status' | 'messages' | 'events' | 'logs' | 'error'>,
): GnoExecutionNode {
  const root: GnoExecutionNode = {
    id: 'tx',
    kind: 'transaction',
    label: 'Transaction',
    detail: transaction.error?.message,
    status: transaction.status,
    evidence: 'tx-result',
    children: [],
  }

  transaction.messages.forEach((message) => {
    const status = messageStatus(message.index, transaction.logs, transaction.status)
    const detailParts = [message.realmPath, message.functionName].filter(Boolean)
    const node: GnoExecutionNode = {
      id: `msg-${message.index}`,
      kind: 'message',
      label: message.label,
      detail: detailParts.join(' · ') || message.typeUrl,
      status,
      evidence: 'signed-tx',
      children: [],
      messageIndex: message.index,
    }

    // Attach events that name this realm (or one of its sub-paths).
    const realm = message.realmPath
    const events = transaction.events.filter((event) => {
      if (!event.pkgPath) return false
      if (!realm) return false
      return event.pkgPath === realm || event.pkgPath.startsWith(`${realm}/`)
    })

    for (const [eventIndex, event] of events.entries()) {
      node.children.push({
        id: `msg-${message.index}-event-${eventIndex}`,
        kind: 'event',
        label: event.type,
        detail: [event.pkgPath, event.func].filter(Boolean).join(' · '),
        status: 'success',
        evidence: 'tx-result',
        children: event.attrs.map((attr, attrIndex) => ({
          id: `msg-${message.index}-event-${eventIndex}-attr-${attrIndex}`,
          kind: 'log',
          label: attr.key,
          detail: attr.value,
          status: 'success',
          evidence: 'tx-result',
          children: [],
        })),
      })
    }

    const logLine = transaction.logs.find((line) => line.messageIndex === message.index)
    if (logLine?.message) {
      node.children.push({
        id: `msg-${message.index}-log`,
        kind: 'log',
        label: 'Message log',
        detail: logLine.message,
        status: logLine.success ? 'success' : 'failed',
        evidence: 'tx-result',
        children: [],
      })
    }

    root.children.push(node)
  })

  // Events that name no message realm are shown at the top level.
  const attached = new Set<string>()
  for (const event of transaction.events) {
    if (event.pkgPath) attached.add(event.pkgPath)
  }
  for (const [index, event] of transaction.events.entries()) {
    if (event.pkgPath && attached.has(event.pkgPath)) continue
    if (event.type.toLowerCase().includes('transfer')) {
      root.children.push({
        id: `event-${index}`,
        kind: 'event',
        label: event.type,
        detail: event.attrs.map((a) => `${a.key}=${a.value}`).join(' '),
        status: 'success',
        evidence: 'tx-result',
        children: [],
      })
    }
  }

  if (transaction.error) {
    root.children.push({
      id: 'error',
      kind: 'log',
      label: 'Execution error',
      detail: transaction.error.message,
      status: 'failed',
      evidence: 'tx-result',
      children: [],
    })
  }

  return root
}

function collectAddresses(messages: GnoMessage[]): string[] {
  const addresses = new Set<string>()
  for (const message of messages) {
    if (message.sender) addresses.add(message.sender)
    if (message.realmPath?.startsWith('account:')) {
      addresses.add(message.realmPath.slice('account:'.length))
    }
  }
  return [...addresses]
}

export async function buildGnoTransaction(
  hashInput: string,
  options: BuildOptions,
): Promise<GnoTransaction> {
  const normalized = normalizeHash(hashInput)
  if (!normalized) {
    throw new GnoRpcError('NOT_FOUND', 'That is not a valid Gno transaction hash.')
  }

  const { network } = options
  const warnings: string[] = []

  let txResult: RpcTxResult
  try {
    txResult = await getTxByHash(normalized.base64, { network })
  } catch (error) {
    if (isEmptyHashError(error)) {
      // Some clients send the url-safe alphabet; try it once before giving up.
      try {
        txResult = await getTxByHash(toBase64Url(normalized.base64), { network })
      } catch (retryError) {
        if (isEmptyHashError(retryError)) {
          throw new GnoRpcError(
            'TX_NOT_FOUND',
            'Transaction not found on this network. It may be in the mempool, rejected, or on another network.',
          )
        }
        throw retryError
      }
    } else {
      throw error
    }
  }

  let chainId = ''
  try {
    const status = await getStatus({ network })
    chainId = status.chainId
    if (status.txIndex === 'off') {
      warnings.push(
        'This node has the transaction index switched off. Lookups work by exact hash only; searches by sender or event need an indexer.',
      )
    }
  } catch {
    chainId = ''
  }

  const height = toNumber(txResult.height) ?? 0
  const index = typeof txResult.index === 'number' ? txResult.index : null
  const responseBase = txResult.tx_result?.ResponseBase ?? {}
  const rawError = responseBase.Error ?? null
  const status: 'success' | 'failed' = rawError ? 'failed' : 'success'

  const logText = responseBase.Log ?? ''
  const logs = parseMessageLog(logText)
  const error = parseTxError(rawError, logText)

  const rawTxBase64 = txResult.tx ?? null
  let messages: GnoMessage[] = []
  let fee: GnoTransaction['fee'] = []
  let gasWanted: string | null = txResult.tx_result?.GasWanted ?? null
  let signers: string[] = []
  let memo: string | null = null
  let signatureCount: number | null = null

  if (rawTxBase64) {
    try {
      const bytes = decodeBase64(rawTxBase64)
      const decoded = decodeStdTx(bytes)
      messages = decoded.messages
      fee = decoded.fee
      gasWanted = gasWanted ?? decoded.gasWanted
      signers = decoded.signers
      memo = decoded.memo ?? null
      signatureCount = decoded.signatureCount
      if (decoded.partial) {
        warnings.push(
          'Part of the transaction body could not be decoded. The raw bytes are shown in the developer view.',
        )
      }
    } catch {
      warnings.push('The transaction body could not be decoded. The raw bytes are shown instead.')
    }
  } else {
    warnings.push('The node did not return the raw transaction bytes for this hash.')
  }

  // Events: tx_result is authoritative. block_results is the fallback.
  let events = normalizeEvents(responseBase.Events)
  if (events.length === 0 && height > 0) {
    try {
      const blockResults = await getBlockResults(height, { network })
      const entry = blockResults.results?.deliver_tx?.[index ?? -1]
      if (entry?.ResponseBase?.Events) {
        events = normalizeEvents(entry.ResponseBase.Events)
      }
    } catch {
      // Supplementary; the tx page still works.
    }
  }

  // Block header: time, hash, proposer.
  let block: GnoBlockInfo = {
    height,
    time: null,
    hash: null,
    chainId: chainId || null,
    proposerAddress: null,
    numTxs: 0,
    source: 'unavailable',
    error: undefined,
  }
  if (height > 0) {
    try {
      const blockResponse = await getBlock(height, { network })
      const header = (blockResponse.block?.header ??
        blockResponse.block_meta?.header ??
        {}) as Record<string, unknown>
      const txs = blockResponse.block?.data?.txs
      block = {
        height,
        time: typeof header.time === 'string' ? header.time : null,
        hash:
          (blockResponse.block_meta?.block_id?.hash as string | undefined) ??
          (typeof header.last_block_id === 'object' ? null : null),
        chainId:
          (typeof header.chain_id === 'string' ? header.chain_id : chainId) || null,
        proposerAddress:
          typeof header.proposer_address === 'string' ? header.proposer_address : null,
        numTxs: Array.isArray(txs) ? txs.length : 0,
        source: 'block',
      }
    } catch {
      block = { ...block, error: 'Block data is not available from this node.' }
      warnings.push('Block details could not be loaded from this node.')
    }
  }

  // State queries. They are additive: a failure never hides the transaction.
  const addresses = collectAddresses(messages)
  const transfers = extractTransfers(events)
  for (const transfer of transfers) {
    if (!addresses.includes(transfer.from)) addresses.push(transfer.from)
    if (!addresses.includes(transfer.to)) addresses.push(transfer.to)
  }

  const accounts: GnoTransaction['accounts'] = []
  const balances: GnoTransaction['balances'] = []

  if (!options.skipState) {
    // Four addresses is enough for the sender, the fee payer and the two sides
    // of a transfer, and it bounds the number of RPC calls.
    const uniqueAddresses = [...new Set(addresses)].slice(0, 4)

    // Run the queries in parallel: a cold page used to wait on ~20 sequential
    // round trips.
    const [accountResults, balanceResults] = await Promise.all([
      Promise.all(uniqueAddresses.map((address) => getAccountInfo(address, network))),
      Promise.all(
        uniqueAddresses.map((address) =>
          Promise.all([
            height > 1
              ? getBankBalance(address, network, height - 1)
              : Promise.resolve(null),
            getBankBalance(address, network, height > 0 ? height : undefined),
          ]),
        ),
      ),
    ])

    accounts.push(...accountResults)

    uniqueAddresses.forEach((address, addressIndex) => {
      const [before, after] = balanceResults[addressIndex] ?? [null, null]

      const denoms = new Set<string>([
        ...(before?.coins.map((c) => c.denom) ?? []),
        ...(after?.coins.map((c) => c.denom) ?? []),
        'ugnot',
      ])

      for (const denom of denoms) {
        const beforeAmount = before?.coins.find((c) => c.denom === denom)?.amount ?? null
        const afterAmount = after?.coins.find((c) => c.denom === denom)?.amount ?? null
        if (beforeAmount === null && afterAmount === null) continue

        const delta =
          beforeAmount !== null && afterAmount !== null
            ? (BigInt(afterAmount) - BigInt(beforeAmount)).toString()
            : null

        if (delta === '0' && denom !== 'ugnot') continue

        balances.push({
          address,
          denom,
          before: beforeAmount,
          after: afterAmount,
          delta,
          source: before?.source === 'bank-at-height' ? 'bank-at-height' : 'bank-tip',
          note:
            before?.source === 'bank-at-height'
              ? `balance at heights ${height - 1} and ${height}`
              : 'before-state not available; showing current balance only',
        })
      }
    })
  }

  const realmPaths = [
    ...new Set(
      messages
        .map((message) => message.realmPath)
        .filter((path): path is string => Boolean(path?.startsWith('gno.land/'))),
    ),
  ].slice(0, 4)

  const realms: GnoTransaction['realms'] = []
  if (!options.skipState && realmPaths.length > 0) {
    realms.push(...(await Promise.all(realmPaths.map((path) => getRealmInfo(path, network)))))
  }

  const transaction: GnoTransaction = {
    hash: normalized.base64,
    hashHex: normalized.hex,
    network,
    chainId: chainId || block.chainId || '',
    status,
    block,
    index,
    gasWanted,
    gasUsed: txResult.tx_result?.GasUsed ?? null,
    fee,
    signers,
    messages,
    events,
    logs,
    error,
    execution: {
      id: 'tx',
      kind: 'transaction',
      label: 'Transaction',
      status,
      evidence: 'tx-result',
      children: [],
    },
    balances,
    accounts,
    realms,
    rawTxBase64,
    rawResult: (txResult.tx_result ?? null) as Record<string, unknown> | null,
    memo,
    signatureCount,
    // Sender values come from the signed transaction bytes. RealmLens does
    // not verify signatures, and this field says so.
    signerVerification: 'not-verified',
    evidence: {
      transaction: 'on-chain',
      messages: messages.length > 0 ? 'decoded-tx' : 'unavailable',
      events: 'tx-result',
      block: block.source === 'block' ? 'block' : 'unavailable',
      balances: 'on-chain',
      accounts: 'on-chain',
      realms: 'on-chain',
    },
    warnings,
    hasCallTrace: false,
    fetchedAt: new Date().toISOString(),
  }

  transaction.execution = buildExecutionTree(transaction)

  if (messages.length > 0 && events.length === 0) {
    warnings.push(
      'This transaction emitted no events. Gno nodes report per-message results and events, not a VM-level call stack, so nested realm calls are only visible when a realm emits them.',
    )
  }

  return transaction
}

export function formatHashHex(bytes: Uint8Array): string {
  return toHex(bytes)
}
