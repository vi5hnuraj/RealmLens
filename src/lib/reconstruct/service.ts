import { randomBytes } from 'node:crypto'
import type { GnoNetworkId, GnoTransaction } from '@/types/gno'
import type {
  ReconstructionMessageReadiness,
  ReconstructionRecord,
  ReconstructionStatusResponse,
  RealmSourceInfo,
  TransactionSourcesResponse,
} from '@/types/transaction-intelligence'
import { traceDir } from '@/lib/gno/trace-store'
import {
  DEFAULT_RECONSTRUCTION_GAS_LIMIT,
  DEFAULT_RECONSTRUCTION_MAX_STEPS,
  LocalEngineError,
  localEngineStatus,
  runLocalReconstruction,
} from './engine'
import {
  findLatestReconstructionForTransaction,
  loadReconstructionRecord,
  saveReconstructionRecord,
} from './record-store'

export function reconstructionTraceId(tx: GnoTransaction, messageIndex: number): string {
  const suffix = tx.hashHex.slice(0, 16).toLowerCase()
  return `tx-${suffix}-m${messageIndex}`
}

function coinText(coins: Array<{ amount: string; denom: string }>): string {
  return coins.map((coin) => `${coin.amount}${coin.denom}`).join(',')
}

function sourceEvidence(realm: RealmSourceInfo | null): ReconstructionRecord['sourceEvidence'] {
  if (!realm) {
    return {
      package: '',
      provenance: 'none',
      verification: 'unavailable',
      checkedHeight: null,
      files: [],
    }
  }
  return {
    package: realm.path,
    provenance: realm.source.provenance,
    verification: realm.source.status,
    checkedHeight: realm.source.checkedHeight,
    files: realm.source.files.map((file) => ({
      file: file.file,
      localSha256: file.localSha256,
      chainSha256: file.chainSha256,
      status: file.status,
      ...(file.localProvenance ? { localProvenance: file.localProvenance } : {}),
    })),
  }
}

function buildQueuedRecord(
  tx: GnoTransaction,
  sources: TransactionSourcesResponse | null,
  message: ReconstructionMessageReadiness,
  messageIndex: number,
): ReconstructionRecord {
  const engine = localEngineStatus()
  const realm = sources?.realms.find((item) => item.path === message.target.realmPath) ?? null
  const reconstructionId = randomBytes(16).toString('hex')
  return {
    formatVersion: 1,
    reconstructionId,
    txHash: tx.hash,
    txHashHex: tx.hashHex,
    network: tx.network,
    messageIndex,
    traceId: reconstructionTraceId(tx, messageIndex),
    status: 'queued',
    resultStatus: 'pending',
    source: 'local-reproduction',
    historicalReplay: false,
    executionMode: 'call',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    durationMs: null,
    inputs: {
      package: message.target.realmPath ?? '',
      function: message.target.functionName ?? '',
      args: message.target.args ?? [],
      caller: message.target.sender ?? '',
      callerVerification: 'not-verified',
      coins: message.target.coins,
      blockHeight: tx.block.height > 0 ? tx.block.height : null,
      blockTimestamp: tx.block.time ?? null,
    },
    sourceEvidence: sourceEvidence(realm),
    metered: false,
    gasUsed: null,
    gasLimit: null,
    outOfGas: false,
    panicked: false,
    error: null,
    assumptions: [...message.assumptions],
    limits: {
      maxSteps: DEFAULT_RECONSTRUCTION_MAX_STEPS,
      gasLimit: DEFAULT_RECONSTRUCTION_GAS_LIMIT,
      timeoutMs: engine.timeoutMs,
    },
    traceAvailable: false,
  }
}

async function runQueuedReconstruction(
  initial: ReconstructionRecord,
  sourceDir: string,
  options: { ops: boolean; callStates: boolean },
): Promise<void> {
  const started = Date.now()
  let record: ReconstructionRecord = { ...initial, status: 'running', startedAt: new Date(started).toISOString() }
  try {
    await saveReconstructionRecord(record)
    const response = await runLocalReconstruction(
      {
        pkgDir: sourceDir,
        pkgPath: initial.inputs.package,
        txId: initial.traceId ?? reconstructionTraceIdFromRecord(initial),
        outDir: traceDir(),
        callFunc: initial.inputs.function,
        callArgs: initial.inputs.args,
        caller: initial.inputs.caller,
        callCoins: coinText(initial.inputs.coins),
        blockHeight: initial.inputs.blockHeight ?? 0,
        blockTimestamp: blockTimestampFromISO(initial.inputs.blockTimestamp),
        maxSteps: initial.limits.maxSteps,
        gasLimit: initial.limits.gasLimit,
        ops: options.ops,
        callStates: options.callStates,
        txHash: initial.txHash,
        network: initial.network,
        reconstructionId: initial.reconstructionId,
      },
      initial.limits.timeoutMs,
    )
    const finished = Date.now()
    if (!response.ok) {
      const message =
        response.error?.message ?? response.exitError ?? 'The local GnoVM could not reproduce this call.'
      record = {
        ...record,
        status: 'failed',
        resultStatus: 'failed',
        finishedAt: new Date(finished).toISOString(),
        durationMs: finished - started,
        error: message,
        traceAvailable: false,
      }
    } else {
      const panicked = typeof response.panic === 'string' && response.panic !== ''
      const outOfGas = response.outOfGas === true
      record = {
        ...record,
        status: 'completed',
        resultStatus: outOfGas ? 'out-of-gas' : panicked ? 'execution-failed' : 'success',
        finishedAt: new Date(finished).toISOString(),
        durationMs: finished - started,
        metered: response.metered === true,
        gasUsed: typeof response.gasUsed === 'number' ? response.gasUsed : null,
        gasLimit: typeof response.gasLimit === 'number' ? response.gasLimit : initial.limits.gasLimit,
        outOfGas,
        panicked,
        error: panicked ? (response.panic as string) : null,
        traceAvailable: Array.isArray(response.files) && response.files.length > 0,
      }
    }
  } catch (error) {
    const finished = Date.now()
    record = {
      ...record,
      status: 'failed',
      resultStatus: 'failed',
      finishedAt: new Date(finished).toISOString(),
      durationMs: finished - started,
      error:
        error instanceof LocalEngineError
          ? error.message
          : error instanceof Error
            ? error.message
            : 'Local reconstruction failed unexpectedly.',
      traceAvailable: false,
    }
  }
  try {
    await saveReconstructionRecord(record)
  } catch (error) {
    console.error('could not save reconstruction record', error)
  }
}

function reconstructionTraceIdFromRecord(record: ReconstructionRecord): string {
  return `tx-${record.txHashHex.slice(0, 16).toLowerCase()}-m${record.messageIndex}`
}

function blockTimestampFromISO(value: string | null): number {
  if (!value) return 0
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return 0
  return Math.floor(parsed / 1000)
}

/** Creates a queued record, stores it, and starts one bounded local child. */
export async function startReconstruction(
  tx: GnoTransaction,
  sources: TransactionSourcesResponse | null,
  readiness: ReconstructionMessageReadiness,
  messageIndex: number,
  sourceDir: string,
  options: { ops: boolean; callStates: boolean },
): Promise<ReconstructionRecord> {
  if (!readiness.canRun) throw new Error('Message is not ready for local reconstruction.')
  const record = buildQueuedRecord(tx, sources, readiness, messageIndex)
  await saveReconstructionRecord(record)
  void runQueuedReconstruction(record, sourceDir, options)
  return record
}

export async function getReconstructionStatus(
  reconstructionId: string,
): Promise<ReconstructionStatusResponse | null> {
  const record = await loadReconstructionRecord(reconstructionId)
  if (!record) return null
  const warnings: string[] = []
  if (record.status === 'failed') warnings.push(record.error ?? 'Local reconstruction failed.')
  if (record.status === 'completed' && !record.traceAvailable) {
    warnings.push('The local run completed but no trace files were written.')
  }
  return {
    reconstructionId: record.reconstructionId,
    status: record.status,
    traceId: record.traceId,
    traceAvailable: record.traceAvailable,
    record,
    warnings,
  }
}

export async function getLatestReconstructionForTransaction(
  txHash: string,
  network: GnoNetworkId,
): Promise<ReconstructionRecord | null> {
  return findLatestReconstructionForTransaction(txHash, network)
}
