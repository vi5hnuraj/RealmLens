import { describe, expect, it } from 'vitest'
import {
  classifyEvidence,
  compareGasReports,
  evidenceLocation,
  failureLabel,
  fallbackStateRows,
  filterCallRows,
  filterFindings,
  filterGasShares,
  filterStateRows,
  findingRealms,
  flattenStateGroups,
  formatShare,
  groupEvidence,
  hotOpSourceLine,
  splitFindings,
  stateGroupCounts,
  stateRealms,
} from '../report'
import type {
  CallDelta,
  DiagnosisAnalysis,
  EvidenceRef,
  GasReport,
  GasShare,
  SecurityFinding,
  StateAnalysis,
} from '@/types/analysis'

const share = (over: Partial<GasShare>): GasShare => ({
  gas: 0,
  ops: 0,
  share: 0,
  ...over,
})

const meteredA: GasReport = {
  metered: true,
  source: 'measured by the GnoVM gas meter (gnolens -meter)',
  totalGas: 1000,
  attributedGas: 1000,
  opCount: 10,
  byRealm: [share({ realm: 'r/a', gas: 700, share: 70, ops: 7 }), share({ realm: 'r/b', gas: 300, share: 30, ops: 3 })],
  byFunction: [
    share({ realm: 'r/a', function: 'main', file: 'main.gno', gas: 700, share: 70, ops: 7 }),
    share({ realm: 'r/b', function: 'Deposit', file: 'main.gno', gas: 300, share: 30, ops: 3 }),
  ],
  hotOps: [{ index: 4, op: 'OpCall', function: 'main', realm: 'r/a', file: 'main.gno', line: 12, gas: 400 }],
  note: 'delta rule',
}

const meteredB: GasReport = {
  ...meteredA,
  totalGas: 1250,
  attributedGas: 1250,
  byRealm: [share({ realm: 'r/a', gas: 800, share: 64, ops: 8 }), share({ realm: 'r/b', gas: 450, share: 36, ops: 4 })],
  byFunction: [
    share({ realm: 'r/a', function: 'main', file: 'main.gno', gas: 800, share: 64, ops: 8 }),
    share({ realm: 'r/b', function: 'Deposit', file: 'main.gno', gas: 450, share: 36, ops: 4 }),
  ],
}

const unmetered: GasReport = {
  metered: false,
  source: 'unmetered: no VM gas meter on this run',
  totalGas: 0,
  attributedGas: 0,
  opCount: 10,
  byRealm: [],
  byFunction: [],
  hotOps: [],
}

describe('gas view helpers', () => {
  it('compares gas only when both runs are metered', () => {
    const both = compareGasReports(meteredA, meteredB)
    expect(both.comparable).toBe(true)
    expect(both.totalDelta).toBe(250)
    expect(both.attributedDelta).toBe(250)
    expect(both.realmDeltas[0]).toEqual({ realm: 'r/b', gasA: 300, gasB: 450, delta: 150 })
    expect(both.functionDeltas[0]).toMatchObject({ function: 'Deposit', gasA: 300, gasB: 450, delta: 150 })

    const one = compareGasReports(meteredA, unmetered)
    expect(one.comparable).toBe(false)
    expect(one.totalDelta).toBeUndefined()
    expect(one.realmDeltas).toEqual([])
    expect(one.reason).toContain('Run B is unmetered')

    const none = compareGasReports(unmetered, unmetered)
    expect(none.comparable).toBe(false)
    expect(none.reason).toContain('Both runs are unmetered')
    expect(none.functionDeltas).toEqual([])
  })

  it('filters and sorts shares by query and realm', () => {
    const rows = filterGasShares(meteredA.byFunction, { query: 'dep' })
    expect(rows.map((r) => r.function)).toEqual(['Deposit'])
    expect(filterGasShares(meteredA.byFunction, { realm: 'r/a' })).toHaveLength(1)
    expect(filterGasShares(meteredA.byFunction, { query: 'nomatch' })).toHaveLength(0)
  })

  it('formats shares and finds a hotspot source line only from recorded hot ops', () => {
    expect(formatShare(45.94)).toBe('45.9%')
    expect(hotOpSourceLine(meteredA, share({ realm: 'r/a', function: 'main', file: 'main.gno' }))).toEqual({
      file: 'main.gno',
      line: 12,
    })
    expect(hotOpSourceLine(meteredA, share({ realm: 'r/b', function: 'Deposit', file: 'main.gno' }))).toBeNull()
    expect(hotOpSourceLine(meteredA, share({ realm: 'r/a', function: 'main' }))).toBeNull()
  })

  it('keeps operation gas values unchanged and does not estimate missing ones', () => {
    expect(meteredA.hotOps.map((op) => op.gas)).toEqual([400])
    expect(meteredA.attributedGas).toBe(1000)
  })
})

describe('state view helpers', () => {
  const state: StateAnalysis = {
    traceId: 's',
    kind: 'state',
    available: true,
    groups: [
      {
        seq: 2,
        event: 'enter',
        function: 'bump',
        callRealm: 'gno.land/r/demo/state',
        depth: 1,
        changes: [
          {
            realm: 'gno.land/r/demo/state',
            name: 'Counter',
            before: '0',
            after: '1',
            kind: 'changed',
            seq: 2,
            event: 'enter',
            function: 'bump',
            callRealm: 'gno.land/r/demo/state',
            file: 'main.gno',
            line: 8,
          },
          {
            realm: 'gno.land/r/demo/state',
            name: 'Extra',
            after: '1',
            kind: 'added',
            seq: 2,
            event: 'enter',
          },
        ],
      },
    ],
    changeCount: 2,
    snapshotCount: 4,
    evidence: [],
    evidenceTotal: 0,
    evidenceTruncated: false,
    fallbackDiffs: {
      'gno.land/r/demo/state': {
        realm: 'gno.land/r/demo/state',
        before: {},
        after: { Counter: '3' },
        changes: [{ name: 'Counter', before: '0', after: '3', kind: 'changed' }],
      },
    },
  }

  it('flattens call-boundary groups with the owning call attached', () => {
    const rows = flattenStateGroups(state)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ name: 'Counter', groupSeq: 2, groupFunction: 'bump', groupRealm: 'gno.land/r/demo/state' })
    expect(stateGroupCounts(state)).toEqual({ changed: 1, added: 1, removed: 0 })
    expect(stateRealms(rows)).toEqual(['gno.land/r/demo/state'])
  })

  it('filters by kind, realm and query', () => {
    const rows = flattenStateGroups(state)
    expect(filterStateRows(rows, { kind: 'added' }).map((r) => r.name)).toEqual(['Extra'])
    expect(filterStateRows(rows, { realm: 'other' })).toHaveLength(0)
    expect(filterStateRows(rows, { query: '3' })).toHaveLength(0)
    expect(filterStateRows(rows, { query: 'count' }).map((r) => r.name)).toEqual(['Counter'])
  })

  it('uses fallback diffs only when a trace has no snapshots', () => {
    const rows = fallbackStateRows({ ...state, available: false, groups: [], fallbackDiffs: state.fallbackDiffs })
    expect(rows).toEqual([
      {
        realm: 'gno.land/r/demo/state',
        name: 'Counter',
        before: '0',
        after: '3',
        kind: 'changed',
        seq: -1,
        event: 'diff',
      },
    ])
    expect(fallbackStateRows({ ...state, fallbackDiffs: undefined })).toEqual([])
  })
})

describe('call comparison helpers', () => {
  const rows: CallDelta[] = [
    { index: 0, kind: 'same', a: { function: 'main', realm: 'r/a', instruction: 0, seq: 0, kind: 'enter', depth: 0 }, b: { function: 'main', realm: 'r/a', instruction: 0, seq: 0, kind: 'enter', depth: 0 } },
    { index: 1, kind: 'changed', a: { function: 'Deposit', realm: 'r/b', instruction: 0, seq: 1, kind: 'enter', depth: 1 }, b: { function: 'Deposit', realm: 'r/c', instruction: 0, seq: 1, kind: 'enter', depth: 1 }, fields: ['realm'] },
    { index: 2, kind: 'removed', a: { function: 'bump', realm: 'r/a', instruction: 0, seq: 2, kind: 'enter', depth: 1 } },
  ]

  it('hides matched rows only when differences-only is on', () => {
    expect(filterCallRows(rows, { differencesOnly: true }).map((r) => r.kind)).toEqual(['changed', 'removed'])
    expect(filterCallRows(rows, {})).toHaveLength(3)
  })

  it('filters by kind and query across both sides', () => {
    expect(filterCallRows(rows, { kind: 'removed' }).map((r) => r.index)).toEqual([2])
    expect(filterCallRows(rows, { query: 'r/c' }).map((r) => r.index)).toEqual([1])
    expect(filterCallRows(rows, { query: 'bump' }).map((r) => r.index)).toEqual([2])
  })
})

describe('security and evidence helpers', () => {
  const findings: SecurityFinding[] = [
    { rule: 'cross-realm-call', title: 'Cross-realm call', severity: 'info', confidence: 'confirmed', message: 'm', evidence: { realm: 'r/b', file: 'main.gno', line: 9 } },
    { rule: 'self-recursion', title: 'Direct self-recursion', severity: 'info', confidence: 'heuristic', message: 'm', evidence: { realm: 'r/a', file: 'main.gno', line: 10 } },
    { rule: 'missing-origin-check', title: 'Missing', severity: 'warning', confidence: 'heuristic', message: 'm', evidence: { realm: 'r/b', file: 'main.gno', line: 9 } },
  ]

  it('keeps confirmed and heuristic findings separate and never upgrades heuristic', () => {
    const split = splitFindings(findings)
    expect(split.confirmed.map((f) => f.rule)).toEqual(['cross-realm-call'])
    expect(split.heuristic.map((f) => f.rule)).toEqual(['self-recursion', 'missing-origin-check'])
    expect(split.heuristic.every((f) => f.confidence === 'heuristic')).toBe(true)
  })

  it('filters findings by realm and lists the recorded realms', () => {
    expect(findingRealms(findings)).toEqual(['r/a', 'r/b'])
    expect(filterFindings(findings, 'r/a').map((f) => f.rule)).toEqual(['self-recursion'])
    expect(filterFindings(findings, '')).toHaveLength(3)
  })

  it('classifies evidence without changing its confidence', () => {
    const refs: EvidenceRef[] = [
      { traceId: 't', kind: 'operation', operationIndex: 3, file: 'main.gno', line: 9, confidence: 'confirmed' },
      { traceId: 't', kind: 'finding', rule: 'self-recursion', confidence: 'heuristic' },
      { traceId: 't', kind: 'gas-meta', gasMeasurement: 'unmetered: no VM gas meter on this run' },
    ]
    const groups = groupEvidence(refs)
    expect(groups.observed).toHaveLength(1)
    expect(groups.heuristic).toHaveLength(1)
    expect(groups.meta).toHaveLength(1)
    const heuristicGroup = groups.heuristic
    const observedRef = refs[0]
    const heuristicRef = refs[1]
    if (!observedRef || !heuristicRef) throw new Error('fixture refs missing')
    expect(heuristicGroup.map((r) => r.confidence)).toEqual(['heuristic'])
    expect(classifyEvidence(heuristicRef)).toBe('heuristic')
    expect(evidenceLocation(observedRef)).toBe('main.gno:9')
    expect(evidenceLocation({ traceId: 't', kind: 'state-change', stateChange: { realm: 'r/a', name: 'Counter', kind: 'changed' } })).toBe('r/a.Counter')
  })

  it('builds a failure label only from the recorded failure type', () => {
    const base: DiagnosisAnalysis = {
      traceId: 't',
      kind: 'diagnosis',
      failed: false,
      failureType: 'none',
      summary: 'ok',
      observations: [],
      gas: unmetered,
      evidence: [],
      evidenceTotal: 0,
      evidenceTruncated: false,
    }
    expect(failureLabel(base)).toContain('Completed')
    expect(failureLabel({ ...base, failed: true, failureType: 'panic' })).toBe('Panic')
    expect(failureLabel({ ...base, failed: true, failureType: 'out-of-gas' })).toBe('Out of gas')
    expect(failureLabel({ ...base, failed: true, failureType: 'error' })).toContain('Error state')
  })
})
