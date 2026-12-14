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
  warnings: string[]
}
