/** Result shape of the Go comparison engine, as the HTTP API returns it. */

export interface CompareStep {
  instruction: number
  op: string
  file: string
  line: number
  function?: string
  stack: number
  gas: number
}

export type CompareKind = 'same' | 'changed' | 'inserted' | 'removed'

export interface CompareRow {
  index: number
  kind: CompareKind
  a?: CompareStep
  b?: CompareStep
  fields?: string[]
}

export interface CompareOpsReport {
  a: string
  b: string
  stepsA: number
  stepsB: number
  same: number
  inserted: number
  removed: number
  changed: number
  firstDivergence: number
  gasComparable: boolean
  firstChange?: { index: number; a: CompareStep; b: CompareStep; fields: string[] }
  rows: CompareRow[]
  truncated: boolean
  strategy?: string
  digestOnly?: boolean
}

export interface CompareStateChange {
  name: string
  before?: string
  after?: string
  kind: string
}

export interface CompareResult {
  ops: CompareOpsReport
  state: Record<string, CompareStateChange[]>
  note?: string
}

export interface CompareError {
  error: string
  code?: string
  detail?: string
}
