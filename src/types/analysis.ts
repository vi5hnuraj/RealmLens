import type { StateDiff } from './trace'

/** Response shapes of the `/api/analysis/*` routes (Go analysis engine). */

export interface EvidenceRef {
  traceId: string
  kind: string
  operationIndex?: number
  seq?: number
  function?: string
  realm?: string
  file?: string
  line?: number
  gas?: number
  gasMeasurement?: string
  stateChange?: {
    realm: string
    name: string
    kind: string
    before?: string
    after?: string
  }
  otherStateChange?: {
    realm: string
    name: string
    kind: string
    before?: string
    after?: string
  }
  confidence?: string
  rule?: string
  sourceLine?: string
  note?: string
}

export interface AnalysisEnvelope {
  evidence: EvidenceRef[]
  evidenceTotal: number
  evidenceTruncated: boolean
  notes?: string[]
}

export interface AnalysisError {
  error: string
  code?: string
  message?: string
  detail?: string
}

export interface GasShare {
  realm?: string
  function?: string
  file?: string
  gas: number
  ops: number
  share: number
}

export interface HotOp {
  index: number
  op: string
  function?: string
  realm?: string
  file?: string
  line: number
  gas: number
}

export interface GasReport {
  metered: boolean
  source: string
  totalGas: number
  attributedGas: number
  opCount: number
  byRealm: GasShare[]
  byFunction: GasShare[]
  hotOps: HotOp[]
  note?: string
}

export interface GasAnalysis extends GasReport, AnalysisEnvelope {
  traceId: string
  kind: 'gas'
  measurement: 'measured' | 'unmetered'
  meter?: string
  gasLimit?: number
  gasUsed?: number
}

export interface StateChangeAt {
  realm: string
  name: string
  before?: string
  after?: string
  kind: 'changed' | 'added' | 'removed'
  seq: number
  event: string
  function?: string
  callRealm?: string
  file?: string
  line?: number
}

export interface StateGroup {
  seq: number
  event: string
  function?: string
  callRealm?: string
  depth: number
  changes: StateChangeAt[]
}

export interface StateAnalysis extends AnalysisEnvelope {
  traceId: string
  kind: 'state'
  available: boolean
  reason?: string
  groups: StateGroup[]
  changeCount: number
  snapshotCount: number
  truncated?: boolean
  note?: string
  fallbackDiffs?: Record<string, StateDiff>
}

export interface CallDeltaEvent {
  instruction: number
  seq: number
  kind: 'enter' | 'exit'
  depth: number
  function: string
  realm?: string
  file?: string
  line?: number
  callerFunction?: string
  callerFile?: string
  callerLine?: number
  native?: boolean
  crossRealm?: boolean
}

export interface CallDelta {
  index: number
  kind: 'same' | 'changed' | 'removed' | 'inserted'
  a?: CallDeltaEvent
  b?: CallDeltaEvent
  fields?: string[]
}

export interface CallCompareAnalysis extends AnalysisEnvelope {
  traceId?: string
  kind: 'calls'
  traceA: string
  traceB: string
  callsA: number
  callsB: number
  same: number
  inserted: number
  removed: number
  changed: number
  firstDivergence: number
  rows: CallDelta[]
  truncated: boolean
  strategy: string
  note?: string
  source?: string
}

export interface StateDelta {
  realm: string
  name: string
  kind: 'only-in-a' | 'only-in-b' | 'differs'
  beforeA?: string
  afterA?: string
  beforeB?: string
  afterB?: string
}

export interface StateCompareAnalysis extends AnalysisEnvelope {
  kind: 'statediff'
  traceA: string
  traceB: string
  realms: string[]
  deltas: StateDelta[]
  onlyInA: number
  onlyInB: number
  differs: number
  same: number
  note?: string
  source?: string
}

export interface FindingEvidence {
  realm?: string
  file?: string
  line?: number
  function?: string
  seq?: number
}

export interface SecurityFinding {
  rule: string
  title: string
  severity: string
  confidence: 'confirmed' | 'heuristic' | string
  message: string
  evidence: FindingEvidence
}

export interface SecurityAnalysis extends AnalysisEnvelope {
  traceId: string
  kind: 'security'
  findings: SecurityFinding[]
  counts: { confirmed: number; heuristic: number }
  realmFilter?: string
  source?: string
}

export interface DiagnosisAnalysis extends AnalysisEnvelope {
  traceId: string
  kind: 'diagnosis'
  failed: boolean
  failureType: string
  panic?: string
  summary: string
  observations: string[]
  gas: GasReport
  note?: string
  source?: string
}

export interface Suggestion {
  title: string
  recommendation: string
  basis: EvidenceRef[]
  label: string
  confidence: string
}

export interface SuggestAnalysis extends AnalysisEnvelope {
  traceId: string
  kind: 'suggest-fix'
  suggestions: Suggestion[]
  note?: string
  source?: string
}
