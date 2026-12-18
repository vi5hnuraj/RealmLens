import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  findLatestReconstructionForTransaction,
  listReconstructionRecordsForTransaction,
  loadReconstructionRecord,
  saveReconstructionRecord,
} from '@/lib/reconstruct/record-store'
import type { ReconstructionRecord } from '@/types/transaction-intelligence'

const HASH = 'tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo='

function record(id: string, overrides: Partial<ReconstructionRecord> = {}): ReconstructionRecord {
  return {
    formatVersion: 1,
    reconstructionId: id,
    txHash: HASH,
    txHashHex: 'ABCDEF0123456789ABCDEF0123456789',
    network: 'mainnet',
    messageIndex: 0,
    traceId: 'tx-abcdef0123456789-m0',
    status: 'completed',
    resultStatus: 'success',
    source: 'local-reproduction',
    historicalReplay: false,
    executionMode: 'call',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    inputs: {
      package: 'gno.land/r/demo/rlbank',
      function: 'Deposit',
      args: ['10'],
      caller: 'g1d8yap89zasfcpfhvr7mrgqlsgve4zyw46pfzau',
      callerVerification: 'not-verified',
      coins: [],
      blockHeight: 123,
      blockTimestamp: null,
    },
    sourceEvidence: {
      package: 'gno.land/r/demo/rlbank',
      provenance: 'default-root',
      verification: 'local-capture',
      checkedHeight: null,
      files: [],
    },
    metered: true,
    gasUsed: 100,
    gasLimit: 1000000,
    outOfGas: false,
    panicked: false,
    error: null,
    assumptions: ['LOCAL REPRODUCTION'],
    limits: { maxSteps: 100000, gasLimit: 1000000, timeoutMs: 45000 },
    traceAvailable: true,
    ...overrides,
  }
}

describe('reconstruction record store', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'realmlens-recon-'))
    process.env.REALMLENS_RECONSTRUCTION_DIR = dir
  })
  afterEach(async () => {
    delete process.env.REALMLENS_RECONSTRUCTION_DIR
    await rm(dir, { recursive: true, force: true })
  })

  it('saves and loads by safe id', async () => {
    const item = record('a'.repeat(32))
    await saveReconstructionRecord(item)
    expect(await loadReconstructionRecord(item.reconstructionId)).toEqual(item)
    expect(await loadReconstructionRecord('b'.repeat(32))).toBeNull()
  })

  it('rejects traversal and malformed ids without touching files outside the store', async () => {
    expect(await loadReconstructionRecord('../outside')).toBeNull()
    await expect(saveReconstructionRecord(record('../outside'))).rejects.toThrow()
    expect(await readdir(dir)).toEqual([])
  })

  it('lists records for one tx newest first and resolves the latest completed trace', async () => {
    const first = record('1'.repeat(32), { startedAt: '2026-01-01T00:00:00.000Z' })
    const second = record('2'.repeat(32), { startedAt: '2026-01-02T00:00:00.000Z' })
    const failed = record('3'.repeat(32), {
      startedAt: '2026-01-03T00:00:00.000Z',
      status: 'failed',
      resultStatus: 'failed',
      traceAvailable: false,
      error: 'boom',
    })
    const other = record('4'.repeat(32), { txHash: 'otherhash' })
    await saveReconstructionRecord(first)
    await saveReconstructionRecord(second)
    await saveReconstructionRecord(failed)
    await saveReconstructionRecord(other)

    const list = await listReconstructionRecordsForTransaction(HASH, 'mainnet')
    expect(list.map((item) => item.reconstructionId)).toEqual([
      failed.reconstructionId,
      second.reconstructionId,
      first.reconstructionId,
    ])
    const latest = await findLatestReconstructionForTransaction(HASH, 'mainnet')
    expect(latest?.reconstructionId).toBe(second.reconstructionId)
  })

  it('ignores malformed record files', async () => {
    await writeFile(join(dir, `${'9'.repeat(32)}.json`), '{not json', 'utf-8')
    expect(await loadReconstructionRecord('9'.repeat(32))).toBeNull()
    expect(await listReconstructionRecordsForTransaction(HASH, 'mainnet')).toEqual([])
  })
})
