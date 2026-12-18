import type { GnoNetworkId } from './gno'

/** Evidence classes used across Phase 5. */
export type EvidenceType =
  | 'on-chain'
  | 'decoded-tx'
  | 'historical-source'
  | 'current-chain-source'
  | 'local-source'
  | 'local-vm'
  | 'inferred'

export type SourceVerificationStatus =
  | 'verified-execution-time'
  | 'verified-transaction-height'
  | 'verified-prior-height'
  | 'verified-current'
  | 'local-capture'
  | 'unverified'
  | 'mismatch'
  | 'unavailable'

export type SourceProvenance =
  | 'tx-package'
  | 'qfile-tx-height'
  | 'qfile-prior-height'
  | 'qfile-tip'
  | 'trace-manifest'
  | 'env-override'
  | 'default-root'
  | 'none'

export type SourceLocalProvenance = 'env-override' | 'trace-manifest' | 'default-root'

export type SourceFileStatus =
  | 'verified-execution-time'
  | 'verified-transaction-height'
  | 'verified-prior-height'
  | 'verified-current'
  | 'mismatch'
  | 'unverified'
  | 'local-only'
  | 'chain-only'
  | 'unavailable'

/** One source file compared against chain evidence. */
export interface SourceFileCheck {
  file: string
  localSha256: string | null
  chainSha256: string | null
  localBytes: number | null
  chainBytes: number | null
  status: SourceFileStatus
  localDir: string | null
  /** Where the local file was read from, when available. */
  localProvenance?: SourceLocalProvenance
  /** Height that answered `vm/qfile`, null for tip, undefined when no chain bytes. */
  checkedHeight?: number | null
}

export interface SourceFunctionLocation {
  file: string
  line: number
}

export interface RealmSourceVerification {
  status: SourceVerificationStatus
  provenance: SourceProvenance
  checkedHeight: number | null
  attemptedHeights: Array<number | null>
  files: SourceFileCheck[]
  mismatchedFiles: string[]
  functionLocations: Record<string, SourceFunctionLocation[]>
  notes: string[]
}

export type RealmRole = 'call' | 'deploy' | 'run'

export interface RealmSourceInfo {
  path: string
  roles: RealmRole[]
  existsOnChain: boolean | null
  namedValues: string[] | null
  functions: string[] | null
  /** Exported function signatures from vm/qfuncs, when available (additive). */
  functionSignatures?: Array<{ name: string; params: Array<{ name: string; type: string }> }> | null
  source: RealmSourceVerification
}

export interface TransactionSourcesResponse {
  hash: string
  network: GnoNetworkId
  checkedAt: string
  realms: RealmSourceInfo[]
  traceAvailable: boolean
  warnings: string[]
}

export type ReconstructionMessageStatus =
  | 'reproduction-ready'
  | 'unsupported-transaction-type'
  | 'missing-source'
  | 'missing-arguments'
  | 'incompatible-execution-context'

export interface ReconstructionTarget {
  realmPath: string | null
  functionName: string | null
  args: string[] | null
  sender: string | null
  coins: Array<{ amount: string; denom: string }>
}

export interface HistoricalStateCheck {
  dimension: 'source' | 'package-state' | 'signer-auth' | 'call-stack'
  status: 'available' | 'partial' | 'unavailable'
  detail: string
}

export interface ReconstructionMessageReadiness {
  messageIndex: number
  kind: string
  status: ReconstructionMessageStatus
  reasonCode: string | null
  reason: string | null
  canRun: boolean
  target: ReconstructionTarget
  assumptions: string[]
  missing: string[]
}

export interface ReconstructionReadinessResponse {
  hash: string
  network: GnoNetworkId
  checkedAt: string
  localEngine: {
    available: boolean
    reason: string | null
    executionMode: 'local-child' | 'unavailable'
  }
  messages: ReconstructionMessageReadiness[]
  defaultMessageIndex: number
  historicalState: {
    overall: 'available' | 'partial' | 'unavailable'
    checks: HistoricalStateCheck[]
  }
  assumptions: string[]
  warnings: string[]
  /** Newest stored local reconstruction for this transaction, when present. */
  latestReconstruction?: ReconstructionRecord | null
}

export type ReconstructionStatus = 'queued' | 'running' | 'completed' | 'failed'

export type ReconstructionResultStatus =
  | 'pending'
  | 'success'
  | 'execution-failed'
  | 'out-of-gas'
  | 'failed'

export interface ReconstructionSourceFileEvidence {
  file: string
  localSha256: string | null
  chainSha256: string | null
  status: SourceFileStatus
  localProvenance?: SourceLocalProvenance
}

export interface ReconstructionRecord {
  formatVersion: 1
  reconstructionId: string
  txHash: string
  txHashHex: string
  network: GnoNetworkId
  messageIndex: number
  traceId: string | null
  status: ReconstructionStatus
  resultStatus: ReconstructionResultStatus
  source: 'local-reproduction'
  historicalReplay: false
  executionMode: 'call'
  startedAt: string
  finishedAt: string | null
  durationMs: number | null
  inputs: {
    package: string
    function: string
    args: string[]
    caller: string
    callerVerification: 'not-verified'
    coins: Array<{ denom: string; amount: string }>
    blockHeight: number | null
    blockTimestamp: string | null
  }
  sourceEvidence: {
    package: string
    provenance: SourceProvenance
    verification: SourceVerificationStatus
    checkedHeight: number | null
    files: ReconstructionSourceFileEvidence[]
  }
  metered: boolean
  gasUsed: number | null
  gasLimit: number | null
  outOfGas: boolean
  panicked: boolean
  error: string | null
  assumptions: string[]
  limits: { maxSteps: number; gasLimit: number; timeoutMs: number }
  traceAvailable: boolean
}

export interface ReconstructionStatusResponse {
  reconstructionId: string
  status: ReconstructionStatus
  traceId: string | null
  traceAvailable: boolean
  record: ReconstructionRecord | null
  warnings: string[]
}
