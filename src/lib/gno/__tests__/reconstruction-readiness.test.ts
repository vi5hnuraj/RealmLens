import { describe, expect, it } from 'vitest'
import { buildReconstructionReadiness } from '@/lib/gno/reconstruction-readiness'
import type { GnoMessage, GnoTransaction } from '@/types/gno'
import type { TransactionSourcesResponse } from '@/types/transaction-intelligence'

const SENDER = 'g1d8yap89zasfcpfhvr7mrgqlsgve4zyw46pfzau'
const ENGINE = { available: true, reason: null, executionMode: 'local-child' as const, timeoutMs: 45000 }

function msg(overrides: Partial<GnoMessage> = {}): GnoMessage {
  return {
    index: 0,
    typeUrl: '/vm.m_call',
    kind: 'call',
    label: 'call',
    sender: SENDER,
    realmPath: 'gno.land/r/demo/rlbank',
    functionName: 'Deposit',
    args: ['10'],
    coins: [],
    partial: false,
    ...overrides,
  }
}

function tx(messages: GnoMessage[]): GnoTransaction {
  return {
    hash: 'tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo=',
    hashHex: 'ABCDEF0123456789ABCDEF0123456789',
    network: 'mainnet',
    block: { height: 123, time: '2026-01-01T00:00:00Z' },
    messages,
    accounts: [],
  } as unknown as GnoTransaction
}

function sources(overrides: Partial<TransactionSourcesResponse> = {}): TransactionSourcesResponse {
  return {
    hash: 'tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo=',
    network: 'mainnet',
    checkedAt: '2026-01-01T00:00:00Z',
    traceAvailable: false,
    warnings: [],
    realms: [
      {
        path: 'gno.land/r/demo/rlbank',
        roles: ['call'],
        existsOnChain: true,
        namedValues: [],
        functions: ['Deposit'],
        functionSignatures: [{ name: 'Deposit', params: [{ name: 'cur', type: '.uverse.realm' }, { name: 'amount', type: 'int' }] }],
        source: {
          status: 'verified-transaction-height',
          provenance: 'qfile-tx-height',
          checkedHeight: 123,
          attemptedHeights: [123],
          mismatchedFiles: [],
          functionLocations: {},
          notes: [],
          files: [
            {
              file: 'rlbank.gno',
              localSha256: 'a'.repeat(64),
              chainSha256: 'a'.repeat(64),
              localBytes: 10,
              chainBytes: 10,
              status: 'verified-transaction-height',
              localDir: '/safe/root',
              localProvenance: 'default-root',
              checkedHeight: 123,
            },
          ],
        },
      },
    ],
    ...overrides,
  }
}

describe('reconstruction readiness', () => {
  it('marks a verified crossing m_call as ready with explicit local assumptions', () => {
    const internal = buildReconstructionReadiness(tx([msg()]), sources(), ENGINE)
    const entry = internal.response.messages[0]!
    expect(entry.status).toBe('reproduction-ready')
    expect(entry.canRun).toBe(true)
    expect(internal.sourceDirs.get(0)).toBe('/safe/root')
    expect(entry.assumptions.join(' ')).toContain('LOCAL REPRODUCTION')
    expect(entry.assumptions.join(' ')).toContain('Missing historical state')
    expect(internal.response.historicalState.checks.find((c) => c.dimension === 'package-state')?.status).toBe('unavailable')
    expect(JSON.stringify(internal.response)).not.toContain('/safe/root')
  })

  it('rejects bank sends and unknown message kinds without pretending to run', () => {
    const internal = buildReconstructionReadiness(
      tx([msg({ kind: 'send', typeUrl: '/bank.MsgSend', realmPath: undefined, functionName: undefined })]),
      sources(),
      ENGINE,
    )
    expect(internal.response.messages[0]!.status).toBe('unsupported-transaction-type')
    expect(internal.response.messages[0]!.reasonCode).toBe('bank-send-unsupported')
    expect(internal.response.messages[0]!.canRun).toBe(false)
  })

  it('classifies partial decode and missing sender as missing arguments', () => {
    const partial = buildReconstructionReadiness(tx([msg({ partial: true })]), sources(), ENGINE)
    expect(partial.response.messages[0]!.reasonCode).toBe('package-partial-decode')
    expect(partial.response.messages[0]!.canRun).toBe(false)

    const noSender = buildReconstructionReadiness(tx([msg({ sender: undefined })]), sources(), ENGINE)
    expect(noSender.response.messages[0]!.reasonCode).toBe('missing-sender')
    expect(noSender.response.messages[0]!.canRun).toBe(false)
  })

  it('requires safe local source files', () => {
    const noSource = buildReconstructionReadiness(tx([msg()]), sources({ realms: [] }), ENGINE)
    expect(noSource.response.messages[0]!.status).toBe('missing-source')
    expect(noSource.response.messages[0]!.reasonCode).toBe('source-not-found')
    expect(noSource.response.messages[0]!.canRun).toBe(false)

    const noLocal = sources()
    noLocal.realms[0]!.source.files[0]!.localDir = null
    noLocal.realms[0]!.source.files[0]!.localSha256 = null
    noLocal.realms[0]!.source.files[0]!.localProvenance = undefined
    const result = buildReconstructionReadiness(tx([msg()]), noLocal, ENGINE)
    expect(result.response.messages[0]!.status).toBe('missing-source')
  })

  it('accepts the expanded realm interface printed by vm/qfuncs', () => {
    const expanded = sources()
    expanded.realms[0]!.functionSignatures = [
      {
        name: 'Deposit',
        params: [
          {
            name: 'cur',
            type: 'interface {.seal func(); Address func() .uverse.address; IsCurrent func() bool; Previous func() .uverse.realm}',
          },
          { name: 'amount', type: 'int64' },
        ],
      },
    ]
    const result = buildReconstructionReadiness(tx([msg()]), expanded, ENGINE)
    expect(result.response.messages[0]!.status).toBe('reproduction-ready')
    expect(result.response.messages[0]!.canRun).toBe(true)
  })

  it('checks crossing, arity and declared argument support', () => {
    const nonCrossing = sources()
    nonCrossing.realms[0]!.functionSignatures = [
      { name: 'Deposit', params: [{ name: 'x', type: 'int' }] },
    ]
    expect(
      buildReconstructionReadiness(tx([msg()]), nonCrossing, ENGINE).response.messages[0]!,
    ).toMatchObject({ status: 'incompatible-execution-context', reasonCode: 'non-crossing-function' })

    const wrongArity = buildReconstructionReadiness(tx([msg({ args: ['10', '20'] })]), sources(), ENGINE)
    expect(wrongArity.response.messages[0]!).toMatchObject({
      status: 'missing-arguments',
      reasonCode: 'wrong-arity',
    })

    const unsupportedType = sources()
    unsupportedType.realms[0]!.functionSignatures = [
      {
        name: 'Deposit',
        params: [
          { name: 'cur', type: '.uverse.realm' },
          { name: 'value', type: '[]string' },
        ],
      },
    ]
    const result = buildReconstructionReadiness(tx([msg({ args: ['x'] })]), unsupportedType, ENGINE)
    expect(result.response.messages[0]!).toMatchObject({
      status: 'incompatible-execution-context',
      reasonCode: 'argument-type-unsupported',
    })
  })

  it('marks each message in a multi-message transaction and selects one', () => {
    const messages = [msg({ index: 0 }), msg({ index: 1, functionName: 'Withdraw' })]
    const internal = buildReconstructionReadiness(tx(messages), sources(), ENGINE)
    expect(internal.response.messages).toHaveLength(2)
    expect(internal.response.messages[0]!).toMatchObject({
      status: 'reproduction-ready',
      reasonCode: 'multiple-messages-select-one',
    })
    expect(internal.response.messages[0]!.assumptions.join(' ')).toContain('Only message 0 is reproduced')
  })

  it('reports an unavailable engine without changing message readiness', () => {
    const internal = buildReconstructionReadiness(tx([msg()]), sources(), {
      available: false,
      reason: 'hosted build',
      executionMode: 'unavailable',
      timeoutMs: 45000,
    })
    expect(internal.response.localEngine.available).toBe(false)
    expect(internal.response.messages[0]!.canRun).toBe(true)
    expect(internal.response.warnings).toContain('hosted build')
  })
})
