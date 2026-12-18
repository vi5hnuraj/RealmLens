import { describe, expect, it } from 'vitest'
import { compareTransactionEvidence } from '../comparison'
import type { GnoMessage, GnoTransaction } from '@/types/gno'
import type { RealmSourceInfo, TransactionSourcesResponse } from '@/types/transaction-intelligence'
import type { CallEvent, RunMeta, StateDiff, TraceBundle } from '@/types/trace'
import type { ComparisonDimension, ComparisonItem } from '@/types/comparison'

const HASH = 'tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo='
const REALM = 'gno.land/r/demo/counter'
const CALLER = 'g1d8yap89zasfcpfhvr7mrgqlsgve4zyw46pfzau'
const BLOCK_TIME = '2026-12-13T14:00:00Z'
const BLOCK_SECONDS = 1797170400
const FILE = 'counter.gno'
const SHA = 'a'.repeat(64)

const MESSAGE: GnoMessage = {
  index: 0,
  typeUrl: '/vm.m_call',
  kind: 'call',
  label: 'Call',
  sender: CALLER,
  realmPath: REALM,
  functionName: 'Increment',
  args: ['1'],
  coins: [],
  partial: false,
}

function makeTx(overrides: Partial<GnoTransaction> = {}): GnoTransaction {
  return {
    hash: HASH,
    hashHex: 'a'.repeat(64),
    network: 'mainnet',
    chainId: 'gnoland-1',
    status: 'success',
    block: {
      height: 100,
      time: BLOCK_TIME,
      hash: null,
      chainId: 'gnoland-1',
      proposerAddress: null,
      numTxs: 1,
      source: 'block',
    },
    index: 0,
    gasWanted: '100000',
    gasUsed: '50000',
    fee: [],
    signers: [CALLER],
    messages: [MESSAGE],
    events: [{ type: 'GnoEvent', pkgPath: REALM, func: 'Increment', attrs: [] }],
    logs: [],
    error: null,
    execution: {
      id: 'tx',
      kind: 'transaction',
      label: 'Transaction',
      status: 'success',
      evidence: 'tx-result',
      children: [],
    },
    balances: [],
    accounts: [],
    realms: [{ path: REALM, exists: true, names: ['Counter'], source: 'qpkg_json' }],
    rawTxBase64: null,
    rawResult: null,
    warnings: [],
    hasCallTrace: false,
    fetchedAt: '2026-12-17T00:00:00.000Z',
    ...overrides,
  }
}

function makeSources(
  fileOverrides: Partial<RealmSourceInfo['source']['files'][number]> = {},
  sourceOverrides: Partial<RealmSourceInfo['source']> = {},
  realmPath = REALM,
): TransactionSourcesResponse {
  const file = {
    file: FILE,
    localSha256: SHA,
    chainSha256: SHA,
    localBytes: 100,
    chainBytes: 100,
    status: 'verified-transaction-height' as const,
    localDir: '/tmp/counter',
    localProvenance: 'trace-manifest' as const,
    checkedHeight: 100,
    ...fileOverrides,
  }
  const realm: RealmSourceInfo = {
    path: realmPath,
    roles: ['call'],
    existsOnChain: true,
    namedValues: ['Counter'],
    functions: ['Increment'],
    source: {
      status: 'verified-transaction-height',
      provenance: 'qfile-tx-height',
      checkedHeight: 100,
      attemptedHeights: [100, 99, null],
      files: [file],
      mismatchedFiles: file.status === 'mismatch' ? [file.file] : [],
      functionLocations: { Increment: [{ file: FILE, line: 3 }] },
      notes: [],
      ...sourceOverrides,
    },
  }
  return {
    hash: HASH,
    network: 'mainnet',
    checkedAt: '2026-12-17T00:00:00.000Z',
    realms: [realm],
    traceAvailable: true,
    warnings: [],
  }
}

const INPUTS: NonNullable<RunMeta['reconstructionInputs']> = {
  package: REALM,
  function: 'Increment',
  args: ['1'],
  caller: CALLER,
  callerVerification: 'not-verified',
  coins: [],
  blockHeight: 100,
  blockTimestamp: BLOCK_SECONDS,
}

function makeMeta(overrides: Partial<RunMeta> = {}): RunMeta {
  return {
    formatVersion: 1,
    traceId: 'txcompare',
    package: REALM,
    instruction: 0,
    metered: true,
    gasLimit: 1_000_000,
    gasUsed: 20000,
    steps: 10,
    sections: 1,
    engine: 'gnolens',
    version: '3.0',
    executionMode: 'call',
    source: 'local-reproduction',
    localReproduction: true,
    historicalReplay: false,
    assumptions: ['LOCAL REPRODUCTION: fresh local package initialization state is used.'],
    reconstructionInputs: INPUTS,
    ...overrides,
  }
}

const CALL_ENTER: CallEvent = {
  instruction: 0,
  seq: 0,
  kind: 'enter',
  depth: 0,
  function: 'Increment',
  realm: REALM,
  file: FILE,
  line: 3,
}

const DIFF: StateDiff = {
  realm: REALM,
  before: { Counter: '0' },
  after: { Counter: '1' },
  changes: [{ name: 'Counter', before: '0', after: '1', kind: 'changed' }],
}

function makeTrace(overrides: Partial<TraceBundle> = {}): TraceBundle {
  return {
    traceId: 'txcompare',
    dir: '/tmp/traces',
    files: [],
    errorData: null,
    errorSource: null,
    opLogs: [],
    stateDiffs: [DIFF],
    callEvents: [CALL_ENTER],
    runMeta: makeMeta(),
    integrity: { manifest: false, formatVersion: 0, verified: 0, mismatched: [] },
    warnings: [],
    ...overrides,
  }
}

function itemOf(items: ComparisonItem[], dimension: ComparisonDimension): ComparisonItem {
  const item = items.find((entry) => entry.dimension === dimension)
  if (!item) throw new Error(`missing comparison item ${dimension}`)
  return item
}

function compare(overrides: {
  transaction?: GnoTransaction
  sources?: TransactionSourcesResponse | null
  trace?: TraceBundle | null
} = {}) {
  return compareTransactionEvidence({
    transaction: overrides.transaction ?? makeTx(),
    sources: overrides.sources === undefined ? makeSources() : overrides.sources,
    trace: overrides.trace === undefined ? makeTrace() : overrides.trace,
    traceId: 'txcompare',
  })
}

describe('compareTransactionEvidence', () => {
  it('marks exact inputs, exact transaction-height source, exact errors and partial gas', () => {
    const result = compare()
    const inputs = itemOf(result.items, 'inputs')
    const source = itemOf(result.items, 'source')
    const errors = itemOf(result.items, 'errors')
    const gas = itemOf(result.items, 'gas')

    expect(inputs.result).toBe('exact')
    expect(source.result).toBe('exact')
    expect(source.confidence).toBe('strong')
    expect(source.notes.some((note) => note.includes('does not prove'))).toBe(true)
    expect(errors.result).toBe('exact')
    expect(gas.result).toBe('partial')
    expect(gas.result).not.toBe('exact')
    expect(gas.notes.some((note) => note.includes('transaction and execution overhead'))).toBe(true)
    expect(result.historicalReplay).toBe(false)
    expect(result.localReproduction).toBe(true)
    expect(result.mismatches).toEqual([])
    expect(result.missingHistoricalState.length).toBeGreaterThan(0)
    expect(result.missingHistoricalState.some((reason) => reason.includes('Exact historical chain state'))).toBe(true)
  })

  it('marks execution-time source evidence exact without claiming more than the transaction bytes', () => {
    const sources = makeSources(
      { status: 'verified-execution-time', checkedHeight: 100 },
      { status: 'verified-execution-time', provenance: 'tx-package' },
    )
    const source = itemOf(compare({ sources }).items, 'source')
    expect(source.result).toBe('exact')
    expect(source.confidence).toBe('confirmed')
    expect(source.explanation).toContain('execution-time')
    expect(source.notes.some((note) => note.includes('execution time'))).toBe(true)
  })

  it('distinguishes prior-height and current-tip source evidence as partial', () => {
    const prior = makeSources(
      { status: 'verified-prior-height', checkedHeight: 99 },
      { status: 'verified-prior-height', provenance: 'qfile-prior-height' },
    )
    const priorItem = itemOf(compare({ sources: prior }).items, 'source')
    expect(priorItem.result).toBe('partial')
    expect(priorItem.notes.some((note) => note.includes('prior block height'))).toBe(true)
    expect(priorItem.explanation).toContain('prior height')

    const tip = makeSources(
      { status: 'verified-current', checkedHeight: null },
      { status: 'verified-current', provenance: 'qfile-tip', checkedHeight: null },
    )
    const tipItem = itemOf(compare({ sources: tip }).items, 'source')
    expect(tipItem.result).toBe('partial')
    expect(tipItem.notes.some((note) => note.includes('current chain tip'))).toBe(true)
    expect(tipItem.confidence).toBe('heuristic')
  })

  it('reports a source digest mismatch as different', () => {
    const sources = makeSources(
      { localSha256: 'b'.repeat(64), status: 'mismatch' },
      { status: 'mismatch', mismatchedFiles: [FILE] },
    )
    const result = compare({ sources })
    const source = itemOf(result.items, 'source')
    expect(source.result).toBe('different')
    expect(source.explanation).toContain('Source digest mismatch')
    expect(result.mismatches.some((mismatch) => mismatch.dimension === 'source')).toBe(true)
  })

  it('refuses to compare source digests without valid provenance or safe file identity', () => {
    const noLocalProvenance = makeSources(
      { localProvenance: undefined },
      {},
    )
    const provenanceItem = itemOf(compare({ sources: noLocalProvenance }).items, 'source')
    expect(provenanceItem.result).toBe('not-comparable')
    expect(provenanceItem.missing).toContain(`local-source-provenance-invalid:${FILE}`)

    const unsafeIdentity = makeSources(
      { file: '../secret.gno' },
      { mismatchedFiles: [] },
    )
    const identityItem = itemOf(compare({ sources: unsafeIdentity }).items, 'source')
    expect(identityItem.result).toBe('not-comparable')
    expect(identityItem.missing.some((reason) => reason.startsWith('source-identity-invalid'))).toBe(true)
  })

  it('handles pruned historical source as unavailable', () => {
    const sources = makeSources(
      { localSha256: null, chainSha256: null, status: 'unavailable', localProvenance: undefined },
      { status: 'unavailable', provenance: 'none', checkedHeight: null, files: [] },
    )
    const source = itemOf(compare({ sources }).items, 'source')
    expect(source.result).toBe('unavailable')
    expect(source.missing).toContain('historical-source-unavailable')
  })

  it('reports input differences as different', () => {
    const changedMessage: GnoMessage = { ...MESSAGE, args: ['2'] }
    const result = compare({
      transaction: makeTx({ messages: [changedMessage] }),
    })
    const inputs = itemOf(result.items, 'inputs')
    expect(inputs.result).toBe('different')
    expect(inputs.explanation).toContain('args')
    expect(result.mismatches.some((mismatch) => mismatch.dimension === 'inputs')).toBe(true)
  })

  it('handles missing local trace and missing evidence explicitly', () => {
    const result = compare({ trace: null, sources: null })
    expect(result.localAvailable).toBe(false)
    expect(result.localReproduction).toBe(false)
    for (const dimension of ['inputs', 'calls', 'state', 'errors', 'gas'] as const) {
      expect(itemOf(result.items, dimension).result).toBe('unavailable')
    }
    expect(itemOf(result.items, 'source').result).toBe('unavailable')
    expect(result.missingHistoricalState.length).toBeGreaterThan(0)
  })

  it('does not compare inputs for an old trace without reconstruction metadata', () => {
    const oldMeta = makeMeta({
      executionMode: undefined,
      source: undefined,
      localReproduction: undefined,
      historicalReplay: undefined,
      assumptions: undefined,
      reconstructionInputs: undefined,
      metered: false,
      gasUsed: 0,
    })
    const result = compare({ trace: makeTrace({ runMeta: oldMeta }) })
    const inputs = itemOf(result.items, 'inputs')
    expect(inputs.result).toBe('unavailable')
    expect(inputs.missing).toContain('local-reconstruction-inputs')
    expect(itemOf(result.items, 'gas').result).toBe('not-comparable')
    expect(result.localReproduction).toBe(false)
    expect(result.historicalReplay).toBe(false)
  })

  it('marks unsupported transaction kinds as not-comparable for inputs', () => {
    const deployMessage: GnoMessage = {
      index: 0,
      typeUrl: '/vm.m_addpkg',
      kind: 'add_package',
      label: 'Add package',
      packageName: 'counter',
      files: [{ name: FILE, size: 10 }],
      coins: [],
      partial: false,
    }
    const result = compare({ transaction: makeTx({ messages: [deployMessage] }) })
    const inputs = itemOf(result.items, 'inputs')
    expect(inputs.result).toBe('not-comparable')
    expect(inputs.missing).toContain('single-m_call-message')
  })

  it('compares error status and text only when the execution context is valid', () => {
    const failure = {
      type: '/vm.PanicError',
      message: 'boom',
      detail: 'panic: boom',
      signature: 'panic',
    }
    const failedTx = makeTx({ status: 'failed', error: failure })
    const failedTrace = makeTrace({ runMeta: makeMeta({ panic: 'boom' }) })

    const exact = compare({ transaction: failedTx, trace: failedTrace })
    expect(itemOf(exact.items, 'errors').result).toBe('exact')

    const differentText = compare({
      transaction: failedTx,
      trace: makeTrace({ runMeta: makeMeta({ panic: 'other boom' }) }),
    })
    expect(itemOf(differentText.items, 'errors').result).toBe('different')

    const missingText = compare({
      transaction: failedTx,
      trace: makeTrace({ runMeta: makeMeta({ panic: '' , outOfGas: true }) }),
    })
    expect(itemOf(missingText.items, 'errors').result).toBe('partial')
    expect(itemOf(missingText.items, 'errors').missing).toContain('local-error-text')

    const changedArgs = compare({
      transaction: failedTx,
      trace: makeTrace({
        runMeta: makeMeta({ panic: 'boom', reconstructionInputs: { ...INPUTS, args: ['9'] } }),
      }),
    })
    expect(itemOf(changedArgs.items, 'inputs').result).toBe('different')
    expect(itemOf(changedArgs.items, 'errors').result).toBe('partial')
    expect(itemOf(changedArgs.items, 'errors').notes.some((note) => note.includes('not the same execution'))).toBe(true)

    const statusDiff = compare({
      transaction: makeTx(),
      trace: makeTrace({ runMeta: makeMeta({ panic: 'boom' }) }),
    })
    expect(itemOf(statusDiff.items, 'errors').result).toBe('different')
  })

  it('compares calls only as partial event overlap or not-comparable', () => {
    const partial = itemOf(compare().items, 'calls')
    expect(partial.result).toBe('partial')
    expect(partial.explanation).toContain('not proof of equivalent calls')
    expect(partial.missing).toContain('historical-call-stack')

    const noMatch = compare({
      transaction: makeTx({
        events: [{ type: 'GnoEvent', pkgPath: 'gno.land/r/demo/other', func: 'Other', attrs: [] }],
      }),
    })
    expect(itemOf(noMatch.items, 'calls').result).toBe('not-comparable')
    expect(itemOf(noMatch.items, 'calls').missing).toContain('historical-call-stack')

    const noEvents = compare({ transaction: makeTx({ events: [] }) })
    expect(itemOf(noEvents.items, 'calls').result).toBe('unavailable')
  })

  it('compares state only as partial same-name overlap and never exact', () => {
    const partial = itemOf(compare().items, 'state')
    expect(partial.result).toBe('partial')
    expect(partial.explanation).toContain('not proof of historical equivalence')
    expect(partial.missing).toContain('historical-package-state-values')

    const noOverlap = compare({
      transaction: makeTx({
        realms: [{ path: REALM, exists: true, names: ['OtherValue'], source: 'qpkg_json' }],
        balances: [],
      }),
    })
    expect(itemOf(noOverlap.items, 'state').result).toBe('not-comparable')
    expect(itemOf(noOverlap.items, 'state').missing).toContain('common-state-identity')

    const missingHistorical = compare({
      transaction: makeTx({
        realms: [],
        balances: [
          {
            address: CALLER,
            denom: 'ugnot',
            before: '10',
            after: '5',
            delta: '-5',
            source: 'bank-tip',
          },
        ],
      }),
    })
    const state = itemOf(missingHistorical.items, 'state')
    expect(state.result).toBe('not-comparable')
    expect(state.missing).toContain('historical-state-at-height')
    expect(missingHistorical.missingHistoricalState.some((reason) => reason.includes('transaction height'))).toBe(true)

    const unavailable = compare({
      transaction: makeTx({ realms: [], balances: [] }),
    })
    expect(itemOf(unavailable.items, 'state').result).toBe('unavailable')
    expect(itemOf(unavailable.items, 'state').missing).toContain('historical-state')
  })

  it('never compares local VM gas as equal to chain gas', () => {
    const metered = itemOf(compare().items, 'gas')
    expect(metered.result).toBe('partial')
    expect(metered.result).not.toBe('exact')
    expect(metered.explanation).toContain('transaction and execution overhead')
    expect(metered.notes.some((note) => note.includes('not expected to be equal'))).toBe(true)
    expect(metered.method).toBe('separate-measurements')

    const unmetered = itemOf(
      compare({ trace: makeTrace({ runMeta: makeMeta({ metered: false, gasUsed: 0 }) }) }).items,
      'gas',
    )
    expect(unmetered.result).toBe('not-comparable')
    expect(unmetered.missing).toContain('local-gas-meter')
    expect(unmetered.explanation).toContain('unmetered')

    const noChainGas = itemOf(
      compare({ transaction: makeTx({ gasUsed: null, gasWanted: null }) }).items,
      'gas',
    )
    expect(noChainGas.result).toBe('unavailable')
    expect(noChainGas.missing).toContain('historical-gas')
  })
})
