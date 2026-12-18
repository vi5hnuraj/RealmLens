/**
 * Trace file format.
 *
 * gnolens writes one JSON file per (transaction, instruction, program, depth):
 *   [{ "instruction": 0,
 *      "step": { "file": "src/lib.rs", "line": 42,
 *                "call": true, "function": "process" },
 *      "children": [] }]
 *
 * The Go port (gnolens) writes the same schema, with a Gno source location in
 * `file`/`line` and a Gno function name in `function`. Logs and errors keep
 * Log and error nodes use this encoding: file "", line 0, and the message in `function`.
 */
export interface TraceStep {
  file: string
  line: number
  call: boolean
  function: string | null
  /**
   * RealmLens extension: the package path of the frame. Present on whole-line
   * steps, so a cross-package or cross-realm call can carry a badge. Older traces did
   * not write this key.
   */
  realm?: string
}

export interface TraceNode {
  instruction: number
  step: TraceStep
  children: TraceNode[]
}

export interface TraceFile {
  filename: string
  traceId: string
  instructionNumber: number
  /** Package path with "/" replaced by "~" so it fits the file name format. */
  program: string
  /** Execution order within the instruction (`executionOrder`). */
  depth: number
  nodes: TraceNode[]
}

export interface TraceBundle {
  traceId: string
  dir: string
  files: TraceFile[]
  /** Present only when the `_error.json` state dump exists. */
  errorData: Record<string, unknown> | null
  errorSource: string | null
  /** Operation-level records, when the run used `gnolens -ops`. */
  opLogs: OpLog[]
  /** Package state changes, read from real store snapshots. */
  stateDiffs: StateDiff[]
  /** Function entries and exits read from the live VM frames. */
  callEvents: CallEvent[]
  /** Run metadata: whether a real gas meter ran, and its total. */
  runMeta: RunMeta | null
  /** Integrity check against the manifest, when one exists. */
  integrity: TraceIntegrity
  warnings: string[]
}

/** One function entry or exit seen in the local VM frame stack. */
export interface CallEvent {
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

/** One coin in local reconstruction inputs. */
export interface ReconstructionCoin {
  denom: string
  amount: string
}

/** Exact local call-mode inputs recorded in run metadata. */
export interface ReconstructionInputs {
  package: string
  function: string
  args: string[]
  caller: string
  callerVerification: 'not-verified'
  coins: ReconstructionCoin[]
  blockHeight: number
  blockTimestamp: number
}

/** How one local run was executed. `metered` is true only with a real meter. */
export interface RunMeta {
  formatVersion: number
  traceId: string
  package: string
  instruction: number
  metered: boolean
  gasLimit: number
  gasUsed: number
  outOfGas?: boolean
  steps: number
  sections: number
  panic?: string
  engine: string
  version: string
  /** Additive call-mode evidence. Old traces omit all of these. */
  executionMode?: string
  source?: string
  localReproduction?: boolean
  historicalReplay?: boolean
  assumptions?: string[]
  reconstructionInputs?: ReconstructionInputs
  /** Optional additive links for reconstruction traces. */
  txHash?: string
  network?: string
  reconstructionId?: string
}

/**
 * One frame local rendered as a tree. This is what gnolens writes into the
 * `_error.json` state dump: scalars carry text, composites carry children, and
 * an unavailable value carries a note instead of a guess.
 */
export interface ValueNode {
  kind: string
  type?: string
  text?: string
  key?: string
  children?: ValueNode[]
  note?: string
}

/**
 * One VM operation recorded by `gnolens -ops`.
 *
 * The Gno VM pauses before every operation, so this is the real execution
 * order. Gno is a stack machine: `stack` is the value-stack depth. `gas` is the
 * meter reading at the step; a local run with no gas meter reports 0.
 */
export interface OpStep {
	instruction: number
	op: string
	file: string
	line: number
	function?: string
	/** Optional (newer traces): innermost frame's package path. */
	realm?: string
	stack: number
	gas: number
}

/** All operations of one program run, in execution order. */
export interface OpLog {
  filename: string
  traceId: string
  instructionNumber: number
  program: string
  steps: OpStep[]
}

/** One package-level value that moved during a local run. */
export interface StateChange {
  name: string
  before?: string
  after?: string
  kind: 'changed' | 'added' | 'removed'
}

/** Before-and-after view of one package, written as `_diff.json`. */
export interface StateDiff {
  realm: string
  before: Record<string, string>
  after: Record<string, string>
  changes: StateChange[]
}

/** Result of checking a run against its integrity manifest. */
export interface TraceIntegrity {
  /** True when a manifest entry for this trace id exists. */
  manifest: boolean
  /** Format version from the manifest, 0 when absent. */
  formatVersion: number
  /** Files whose digest matched. */
  verified: number
  /** Files whose digest did not match, or that are missing. */
  mismatched: string[]
}
