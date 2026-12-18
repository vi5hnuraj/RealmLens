import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { GnoNetworkId } from '@/types/gno'
import type { ReconstructionRecord } from '@/types/transaction-intelligence'
import { traceDir } from '@/lib/gno/trace-store'

/** Reconstruction ids are random 128-bit values encoded as lowercase hex. */
export const RECONSTRUCTION_ID_RE = /^[a-f0-9]{32}$/
export const MAX_RECONSTRUCTION_BYTES = 512 * 1024
const MAX_LIST_FILES = 400

export function isValidReconstructionId(value: string): boolean {
  return RECONSTRUCTION_ID_RE.test(value)
}

export function reconstructionDir(): string {
  return process.env.REALMLENS_RECONSTRUCTION_DIR ?? join(traceDir(), 'reconstructions')
}

function recordPath(id: string): string {
  if (!isValidReconstructionId(id)) throw new Error('Invalid reconstruction id.')
  return join(reconstructionDir(), `${id}.json`)
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Narrow validation for stored records. Never repairs missing fields. */
export function parseReconstructionRecord(value: unknown): ReconstructionRecord | null {
  if (!isRecordObject(value)) return null
  if (value.formatVersion !== 1) return null
  if (typeof value.reconstructionId !== 'string' || !isValidReconstructionId(value.reconstructionId)) {
    return null
  }
  if (typeof value.txHash !== 'string' || value.txHash === '') return null
  if (typeof value.txHashHex !== 'string' || value.txHashHex === '') return null
  if (value.network !== 'mainnet' && value.network !== 'testnet') return null
  if (typeof value.messageIndex !== 'number' || !Number.isInteger(value.messageIndex)) return null
  if (value.source !== 'local-reproduction' || value.historicalReplay !== false) return null
  if (value.executionMode !== 'call') return null
  if (
    value.status !== 'queued' &&
    value.status !== 'running' &&
    value.status !== 'completed' &&
    value.status !== 'failed'
  ) {
    return null
  }
  if (
    value.resultStatus !== 'pending' &&
    value.resultStatus !== 'success' &&
    value.resultStatus !== 'execution-failed' &&
    value.resultStatus !== 'out-of-gas' &&
    value.resultStatus !== 'failed'
  ) {
    return null
  }
  if (!isRecordObject(value.inputs) || !isRecordObject(value.sourceEvidence)) return null
  if (!Array.isArray(value.assumptions) || !value.assumptions.every((a) => typeof a === 'string')) {
    return null
  }
  if (!isRecordObject(value.limits)) return null
  return value as unknown as ReconstructionRecord
}

async function readRecordFile(path: string): Promise<ReconstructionRecord | null> {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size > MAX_RECONSTRUCTION_BYTES) return null
    const body = await readFile(path, 'utf-8')
    return parseReconstructionRecord(JSON.parse(body))
  } catch {
    return null
  }
}

/** Writes one record atomically under the configured reconstruction directory. */
export async function saveReconstructionRecord(record: ReconstructionRecord): Promise<void> {
  if (!isValidReconstructionId(record.reconstructionId)) {
    throw new Error('Invalid reconstruction id.')
  }
  const parsed = parseReconstructionRecord(record)
  if (!parsed) throw new Error('Invalid reconstruction record.')
  const dir = reconstructionDir()
  await mkdir(dir, { recursive: true })
  const target = recordPath(record.reconstructionId)
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, JSON.stringify(record, null, 2), 'utf-8')
  await rename(temp, target)
}

export async function loadReconstructionRecord(id: string): Promise<ReconstructionRecord | null> {
  if (!isValidReconstructionId(id)) return null
  return readRecordFile(recordPath(id))
}

/** Lists records for one transaction, newest started first. */
export async function listReconstructionRecordsForTransaction(
  txHash: string,
  network: GnoNetworkId,
): Promise<ReconstructionRecord[]> {
  let entries: string[]
  try {
    entries = await readdir(reconstructionDir())
  } catch {
    return []
  }
  const files = entries
    .filter((name) => name.endsWith('.json') && isValidReconstructionId(name.slice(0, -5)))
    .sort()
    .reverse()
    .slice(0, MAX_LIST_FILES)
  const out: ReconstructionRecord[] = []
  for (const name of files) {
    const record = await readRecordFile(join(reconstructionDir(), name))
    if (!record) continue
    if (record.txHash === txHash && record.network === network) out.push(record)
  }
  out.sort((a, b) => (Date.parse(b.startedAt) || 0) - (Date.parse(a.startedAt) || 0))
  return out
}

/**
 * Finds the newest completed record with a trace for a transaction. This lets
 * comparison and the UI resolve a trace without a manually supplied trace id.
 */
export async function findLatestReconstructionForTransaction(
  txHash: string,
  network: GnoNetworkId,
): Promise<ReconstructionRecord | null> {
  const records = await listReconstructionRecordsForTransaction(txHash, network)
  return (
    records.find(
      (record) =>
        record.status === 'completed' &&
        typeof record.traceId === 'string' &&
        record.traceId !== '' &&
        record.traceAvailable,
    ) ?? null
  )
}
