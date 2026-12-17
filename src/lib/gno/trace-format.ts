/**
 * Pure helpers for the trace file format.
 *
 * Kept free of `node:fs` so a client component can import them. The file
 * reading lives in `trace-store.ts`, which is server-only.
 */

export interface ParsedTraceName {
  traceId: string
  instructionNumber: number
  program: string
  depth: number
  isErrorState: boolean
  /** True for the `_ops.json` operation record. */
  isOps: boolean
  /** True for the `_diff.json` state diff. */
  isDiff: boolean
  /** True for the `_calls.json` call record. Omitted on other files. */
  isCalls?: boolean
  	/** True for the `_run.json` run metadata. Omitted on other files. */
	isRun?: boolean
	/** True for the `_callstates.json` call-boundary snapshots. Omitted on other files. */
	isCallStates?: boolean
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

export function isValidTraceId(id: string): boolean {
  return ID_RE.test(id)
}

/**
 * File names:
 *   {tx}_{instruction}_{program}_{depth}.json
 *   {tx}_{instruction}_{program}_error.json
 *   {tx}_{instruction}_{program}_ops.json
 *   {tx}_{instruction}_{program}_diff.json
 *
 * gnolens encodes the Gno package path into `program`: "/" becomes "~" and
 * "_" becomes "-", because "_" is the field separator. A Gno package path
 * cannot contain "~" or "-", so the encoding is exact and reversible.
 */
export function parseTraceFileName(filename: string): ParsedTraceName | null {
  if (!filename.endsWith('.json')) return null
  const stem = filename.slice(0, -'.json'.length)
  const parts = stem.split('_')
  if (parts.length < 4) return null

  const traceId = parts[0]
  const rawInstruction = parts[1]
  if (!traceId || !rawInstruction) return null

  const instructionNumber = Number.parseInt(rawInstruction, 10)
  if (!Number.isInteger(instructionNumber) || instructionNumber < 0) return null

  const last = parts[parts.length - 1]
  const isErrorState = last === 'error'
  if (isErrorState) {
    return {
      traceId,
      instructionNumber,
      program: parts.slice(2, -1).join('_'),
      depth: 0,
      isErrorState: true,
      isOps: false,
      isDiff: false,
    }
  }
  if (last === 'diff') {
    return {
      traceId,
      instructionNumber,
      program: parts.slice(2, -1).join('_'),
      depth: 0,
      isErrorState: false,
      isOps: false,
      isDiff: true,
    }
  }
  if (last === 'ops') {
    return {
      traceId,
      instructionNumber,
      program: parts.slice(2, -1).join('_'),
      depth: 0,
      isErrorState: false,
      isOps: true,
      isDiff: false,
    }
  }
  if (last === 'calls') {
    return {
      traceId,
      instructionNumber,
      program: parts.slice(2, -1).join('_'),
      depth: 0,
      isErrorState: false,
      isOps: false,
      isDiff: false,
      isCalls: true,
    }
  }
  	if (last === 'run') {
		return {
			traceId,
			instructionNumber,
			program: parts.slice(2, -1).join('_'),
			depth: 0,
			isErrorState: false,
			isOps: false,
			isDiff: false,
			isRun: true,
		}
	}
	if (last === 'callstates') {
		return {
			traceId,
			instructionNumber,
			program: parts.slice(2, -1).join('_'),
			depth: 0,
			isErrorState: false,
			isOps: false,
			isDiff: false,
			isCallStates: true,
		}
	}

  const depth = Number.parseInt(last ?? '', 10)
  if (!Number.isInteger(depth) || depth < 0) return null

  return {
    traceId,
    instructionNumber,
    program: parts.slice(2, -1).join('_'),
    depth,
    isErrorState: false,
    isOps: false,
    isDiff: false,
  }
}

/**
 * Turns the file-safe program id back into a package path for display.
 * Returns null for an id that is not a gno.land path (e.g. "local").
 */
export function programPathOf(program: string): string | null {
  if (!program.startsWith('gno.land~')) return null
  return program.replace(/~/g, '/').replace(/-/g, '_')
}

/** Short label for a package: the last path segment. */
export function programLabelOf(program: string): string {
  const parts = program.split(/[.~]/)
  return parts[parts.length - 1] || program
}
