import type { GnoNetworkId } from './gno'
import type { EvidenceType } from './transaction-intelligence'

export type ComparisonDimension = 'inputs' | 'source' | 'calls' | 'state' | 'errors' | 'gas'

/**
 * Result of one comparison item.
 *
 * `different` means both sides have evidence and the values disagree.
 * `not-comparable` means the evidence kinds or identities cannot be compared.
 * `unavailable` means one side has no evidence at all.
 */
export type ComparisonResult =
  | 'exact'
  | 'partial'
  | 'different'
  | 'unavailable'
  | 'not-comparable'

export type ComparisonConfidence = 'confirmed' | 'strong' | 'heuristic' | 'unverified'

export interface ComparisonEvidence {
  type: EvidenceType
  ref: string
  detail: string
}

export interface ComparisonSide {
  source: string
  available: boolean
  value: unknown
  evidence: ComparisonEvidence[]
}

export interface ComparisonItem {
  dimension: ComparisonDimension
  result: ComparisonResult
  explanation: string
  historical: ComparisonSide
  local: ComparisonSide
  method: string
  confidence: ComparisonConfidence
  missing: string[]
  notes: string[]
}

export interface ComparisonMismatch {
  dimension: ComparisonDimension
  detail: string
}

export interface TransactionComparison {
  hash: string
  network: GnoNetworkId
  traceId: string | null
  localAvailable: boolean
  localReproduction: boolean
  /** Reconstruction record that supplied the local trace, when resolved. */
  reconstructionId?: string | null
  /** A local reproduction is never a historical replay. */
  historicalReplay: false
  /**
   * Explicit list of historical state that could not be reconstructed or
   * compared. It stays visible in the response instead of being hidden.
   */
  missingHistoricalState: string[]
  items: ComparisonItem[]
  mismatches: ComparisonMismatch[]
  warnings: string[]
}
