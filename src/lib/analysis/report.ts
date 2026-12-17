import type {
  AnalysisError,
  CallDelta,
  DiagnosisAnalysis,
  EvidenceRef,
  GasAnalysis,
  GasReport,
  GasShare,
  SecurityFinding,
  StateAnalysis,
  StateChangeAt,
} from '@/types/analysis'

/**
 * Pure view helpers for the analysis pages.
 *
 * All numbers (gas, shares, comparisons, findings) come from the Go engine.
 * These functions only format, filter, sort and group that data for display.
 * They never estimate or invent an analysis value.
 */

export function formatGas(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString('en-US') : '—'
}

export function formatShare(share: number): string {
  if (!Number.isFinite(share)) return '—'
  return `${share.toFixed(1)}%`
}

export function analysisErrorMessage(error: unknown): AnalysisError {
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    if (typeof record.error === 'string') {
      return {
        error: record.error,
        code: typeof record.code === 'string' ? record.code : undefined,
        message: typeof record.message === 'string' ? record.message : undefined,
        detail: typeof record.detail === 'string' ? record.detail : undefined,
      }
    }
    if (typeof record.message === 'string') {
      return { error: record.message }
    }
  }
  return { error: 'The analysis request failed.' }
}

/** Fetches one analysis route and returns JSON or a typed error. */
export async function fetchAnalysis<T>(
  path: string,
  signal?: AbortSignal,
): Promise<{ ok: true; data: T } | { ok: false; error: AnalysisError; status: number }> {
  try {
    const response = await fetch(path, { signal })
    let body: unknown
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (!response.ok) {
      return { ok: false, error: analysisErrorMessage(body), status: response.status }
    }
    return { ok: true, data: body as T }
  } catch (error) {
    if ((error as { name?: string }).name === 'AbortError') throw error
    return {
      ok: false,
      error: { error: 'Network error while calling the analysis API.' },
      status: 0,
    }
  }
}

export type FunctionSortKey = 'gas' | 'share' | 'function' | 'realm' | 'ops' | 'file'

export function sortGasShares(rows: GasShare[], key: FunctionSortKey, dir: 'asc' | 'desc'): GasShare[] {
  const factor = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    switch (key) {
      case 'gas':
      case 'share':
        return (a[key] - b[key]) * factor
      case 'ops':
        return (a.ops - b.ops) * factor
      case 'function':
        return ((a.function ?? '').localeCompare(b.function ?? '') || (a.realm ?? '').localeCompare(b.realm ?? '')) * factor
      case 'realm':
        return ((a.realm ?? '').localeCompare(b.realm ?? '') || (a.function ?? '').localeCompare(b.function ?? '')) * factor
      case 'file':
        return ((a.file ?? '').localeCompare(b.file ?? '')) * factor
    }
  })
}

export function filterGasShares(
  rows: GasShare[],
  filters: { query?: string; realm?: string },
): GasShare[] {
  const query = (filters.query ?? '').trim().toLowerCase()
  const realm = filters.realm ?? ''
  return rows.filter((row) => {
    if (realm && (row.realm ?? '') !== realm) return false
    if (!query) return true
    return [row.function ?? '', row.realm ?? '', row.file ?? ''].some((value) =>
      value.toLowerCase().includes(query),
    )
  })
}

export function hotOpSourceLine(gas: GasReport, share: GasShare): { file: string; line: number } | null {
  if (!share.file) return null
  const match = gas.hotOps.find(
    (op) =>
      op.file === share.file &&
      (op.function ?? '') === (share.function ?? '') &&
      (!share.realm || !op.realm || op.realm === share.realm),
  )
  if (match) return { file: match.file ?? share.file, line: match.line }
  return null
}

export interface GasComparison {
  comparable: boolean
  reason: string
  totalDelta?: number
  attributedDelta?: number
  realmDeltas: Array<{ realm: string; gasA: number; gasB: number; delta: number }>
  functionDeltas: Array<{ key: string; realm: string; function: string; gasA: number; gasB: number; delta: number }>
}

/**
 * Compares two Go gas reports. Delta numbers are shown only when both runs
 * were metered by a real VM gas meter; an unmetered run is never treated as
 * zero cost or compared.
 */
export function compareGasReports(a: GasReport, b: GasReport): GasComparison {
  if (!a.metered || !b.metered) {
    const side = !a.metered && !b.metered ? 'Both runs are' : !a.metered ? 'Run A is' : 'Run B is'
    return {
      comparable: false,
      reason: `${side} unmetered. No gas meter ran on that trace, so gas totals and deltas are not comparable. Re-run with gnolens -meter -ops.`,
      realmDeltas: [],
      functionDeltas: [],
    }
  }
  const realms = new Map<string, { gasA: number; gasB: number }>()
  for (const row of a.byRealm) {
    const entry = realms.get(row.realm ?? '') ?? { gasA: 0, gasB: 0 }
    entry.gasA += row.gas
    realms.set(row.realm ?? '', entry)
  }
  for (const row of b.byRealm) {
    const entry = realms.get(row.realm ?? '') ?? { gasA: 0, gasB: 0 }
    entry.gasB += row.gas
    realms.set(row.realm ?? '', entry)
  }
  const realmDeltas = Array.from(realms.entries())
    .map(([realm, entry]) => ({ realm, gasA: entry.gasA, gasB: entry.gasB, delta: entry.gasB - entry.gasA }))
    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta) || x.realm.localeCompare(y.realm))

  const functions = new Map<string, { realm: string; function: string; gasA: number; gasB: number }>()
  const add = (row: GasShare, side: 'gasA' | 'gasB') => {
    const realm = row.realm ?? ''
    const fn = row.function ?? ''
    const key = `${realm}\u0000${fn}\u0000${row.file ?? ''}`
    const entry = functions.get(key) ?? { realm, function: fn, gasA: 0, gasB: 0 }
    entry[side] += row.gas
    functions.set(key, entry)
  }
  for (const row of a.byFunction) add(row, 'gasA')
  for (const row of b.byFunction) add(row, 'gasB')
  const functionDeltas = Array.from(functions.entries())
    .map(([key, entry]) => ({ key, ...entry, delta: entry.gasB - entry.gasA }))
    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta) || x.function.localeCompare(y.function))

  return {
    comparable: true,
    reason: 'Both runs are metered by the GnoVM gas meter, so totals and deltas are comparable.',
    totalDelta: b.totalGas - a.totalGas,
    attributedDelta: b.attributedGas - a.attributedGas,
    realmDeltas,
    functionDeltas,
  }
}

export interface StateRow extends StateChangeAt {
  groupSeq?: number
  groupEvent?: string
  groupFunction?: string
  groupRealm?: string
  groupDepth?: number
}

export function flattenStateGroups(state: StateAnalysis): StateRow[] {
  const rows: StateRow[] = []
  for (const group of state.groups ?? []) {
    for (const change of group.changes ?? []) {
      rows.push({
        ...change,
        groupSeq: group.seq,
        groupEvent: group.event,
        groupFunction: group.function,
        groupRealm: group.callRealm,
        groupDepth: group.depth,
      })
    }
  }
  return rows
}

export function fallbackStateRows(state: StateAnalysis): StateRow[] {
  const rows: StateRow[] = []
  const diffs = state.fallbackDiffs ?? {}
  for (const realm of Object.keys(diffs).sort()) {
    const diff = diffs[realm]
    if (!diff) continue
    for (const change of diff.changes ?? []) {
      rows.push({
        realm,
        name: change.name,
        before: change.before,
        after: change.after,
        kind: change.kind,
        seq: -1,
        event: 'diff',
      })
    }
  }
  return rows
}

export function filterStateRows(
  rows: StateRow[],
  filters: { query?: string; kind?: string; realm?: string },
): StateRow[] {
  const query = (filters.query ?? '').trim().toLowerCase()
  const kind = filters.kind ?? ''
  const realm = filters.realm ?? ''
  return rows.filter((row) => {
    if (kind && row.kind !== kind) return false
    if (realm && row.realm !== realm) return false
    if (!query) return true
    return [row.name, row.realm, row.before ?? '', row.after ?? '', row.function ?? ''].some((value) =>
      value.toLowerCase().includes(query),
    )
  })
}

export function stateRealms(rows: StateRow[]): string[] {
  return Array.from(new Set(rows.map((row) => row.realm))).sort()
}

export function stateGroupCounts(state: StateAnalysis): { changed: number; added: number; removed: number } {
  const counts = { changed: 0, added: 0, removed: 0 }
  for (const row of flattenStateGroups(state)) counts[row.kind]++
  return counts
}

export function callRowLabel(kind: CallDelta['kind']): string {
  switch (kind) {
    case 'same':
      return 'same'
    case 'changed':
      return 'changed'
    case 'inserted':
      return 'only in B'
    case 'removed':
      return 'only in A'
  }
}

export function filterCallRows(
  rows: CallDelta[],
  filters: { differencesOnly?: boolean; query?: string; kind?: string },
): CallDelta[] {
  const query = (filters.query ?? '').trim().toLowerCase()
  const kind = filters.kind ?? ''
  return rows.filter((row) => {
    if (filters.differencesOnly && row.kind === 'same') return false
    if (kind && row.kind !== kind) return false
    if (!query) return true
    const fields = [row.a?.function ?? '', row.b?.function ?? '', row.a?.realm ?? '', row.b?.realm ?? '', row.a?.file ?? '', row.b?.file ?? '']
    return fields.some((value) => value.toLowerCase().includes(query))
  })
}

export function splitFindings(findings: SecurityFinding[]): {
  confirmed: SecurityFinding[]
  heuristic: SecurityFinding[]
} {
  return {
    confirmed: findings.filter((finding) => finding.confidence === 'confirmed'),
    heuristic: findings.filter((finding) => finding.confidence !== 'confirmed'),
  }
}

export function findingRealms(findings: SecurityFinding[]): string[] {
  return Array.from(new Set(findings.map((finding) => finding.evidence.realm ?? '').filter(Boolean))).sort()
}

export function filterFindings(findings: SecurityFinding[], realm: string): SecurityFinding[] {
  if (!realm) return findings
  return findings.filter((finding) => (finding.evidence.realm ?? '') === realm)
}

/** Generic investigation prompts per rule. They are guidance, not findings. */
export const RULE_INVESTIGATION: Record<string, string> = {
  'cross-realm-call': 'Check that the callee realm is trusted and that inputs and return values are validated at this boundary.',
  'state-change-before-failure': 'Compare the write order with the failing call. On chain a failed transaction does not commit writes; confirm the partial writes exist only in the local store.',
  'missing-origin-check': 'Check whether this exported function is meant to be callable by users, and whether a guard exists outside the function body or in another form.',
  'recover-in-state-function': 'Check whether recover() can hide a broken invariant while package state stays partly written.',
  'unbounded-loop': 'Check whether the loop has a break, return or bounded input, and measure the gas cost on the largest realistic input.',
  'self-recursion': 'Check that the base case is reached for every input and that recursion depth is bounded.',
}

export function ruleInvestigation(rule: string): string {
  return (
    RULE_INVESTIGATION[rule] ??
    'Review the cited location and the recorded evidence. No rule-specific prompt exists for this rule yet.'
  )
}

export type EvidenceCategory = 'observed' | 'heuristic' | 'meta'

/** Classifies evidence for the diagnosis UI without changing its confidence. */
export function classifyEvidence(ref: EvidenceRef): EvidenceCategory {
  if (ref.confidence === 'heuristic') return 'heuristic'
  if (ref.kind === 'gas-meta') return 'meta'
  return 'observed'
}

export function groupEvidence(refs: EvidenceRef[]): {
  observed: EvidenceRef[]
  heuristic: EvidenceRef[]
  meta: EvidenceRef[]
} {
  const out = { observed: [] as EvidenceRef[], heuristic: [] as EvidenceRef[], meta: [] as EvidenceRef[] }
  for (const ref of refs) out[classifyEvidence(ref)].push(ref)
  return out
}

export function evidenceLocation(ref: EvidenceRef): string {
  if (ref.file) return ref.line ? `${ref.file}:${ref.line}` : ref.file
  if (ref.stateChange) return `${ref.stateChange.realm}.${ref.stateChange.name}`
  if (ref.realm) return ref.realm
  return 'no source location recorded'
}

export function sortHotOps<T extends { gas: number; index: number }>(rows: T[], dir: 'asc' | 'desc'): T[] {
  const factor = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => (a.gas - b.gas) * factor || a.index - b.index)
}

/** True when a diagnosis response says the run failed. */
export function failureLabel(diagnosis: DiagnosisAnalysis): string {
  if (!diagnosis.failed) return 'Completed without a recorded failure'
  switch (diagnosis.failureType) {
    case 'panic':
      return 'Panic'
    case 'out-of-gas':
      return 'Out of gas'
    case 'panic-and-out-of-gas':
      return 'Panic and out of gas'
    case 'error':
      return 'Error state recorded (no error text)'
    default:
      return diagnosis.failureType
  }
}

export function gasMeasurementText(gas: Pick<GasAnalysis, 'metered' | 'measurement' | 'source'>): string {
  return gas.metered ? 'Metered: real GnoVM gas meter readings' : 'Unmetered: no gas meter ran on this trace'
}

export function evidenceGasText(ref: EvidenceRef): string {
  if (ref.gas === undefined) return ''
  return `${formatGas(ref.gas)} gas${ref.gasMeasurement ? ` · ${ref.gasMeasurement}` : ''}`
}
