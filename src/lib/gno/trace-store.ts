import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type {
  CallEvent,
  OpLog,
  OpStep,
  RunMeta,
  StateChange,
  StateDiff,
  TraceIntegrity,
  TraceNode,
  TraceStep,
  TraceBundle,
  TraceFile,
} from '@/types/trace'
import { isValidTraceId, parseTraceFileName } from './trace-format'

export { isValidTraceId, parseTraceFileName, programLabelOf, programPathOf } from './trace-format'
export type { ParsedTraceName } from './trace-format'

/**
 * Reader for trace files produced by gnolens.
 *
 * It loads one trace id, lists trace ids, and turns a program path into a
 * short label.
 *
 * Nothing is inferred. A file that does not match the name format or the JSON
 * shape is skipped with a warning instead of being repaired.
 */

export function traceDir(): string {
  return process.env.REALMLENS_TRACE_DIR ?? join(process.cwd(), 'realmlens-traces')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validates a node. Returns null for a node that does not carry the required
 * fields, so the UI never shows invented data.
 */
export function parseTraceNode(value: unknown): TraceNode | null {
  if (!isRecord(value)) return null
  const instruction = value.instruction
  const step = value.step
  const children = value.children
  if (typeof instruction !== 'number' || !isRecord(step)) return null
  if (typeof step.file !== 'string' || typeof step.line !== 'number') return null
  if (typeof step.call !== 'boolean') return null
  if (step.function !== null && typeof step.function !== 'string') return null
  if (!Array.isArray(children)) return null

  const parsedChildren: TraceNode[] = []
  for (const child of children) {
    const parsed = parseTraceNode(child)
    if (!parsed) return null
    parsedChildren.push(parsed)
  }

  const traceStep: TraceStep = {
    file: step.file,
    line: step.line,
    call: step.call,
    function: step.function as string | null,
  }
  // Optional extension: gnolens writes the package path of the frame, so
  // cross-package and cross-realm calls can be marked.
  if (typeof step.realm === 'string' && step.realm !== '') {
    traceStep.realm = step.realm
  }
  return { instruction, step: traceStep, children: parsedChildren }
}

/**
 * Validates one operation record. Returns null when a step does not carry the
 * fields gnolens writes, so a damaged file is skipped and never guessed at.
 */
export function parseOpSteps(value: unknown): OpStep[] | null {
  if (!Array.isArray(value)) return null
  const out: OpStep[] = []
  for (const entry of value) {
    if (!isRecord(entry)) return null
    if (typeof entry.instruction !== 'number') return null
    if (typeof entry.op !== 'string' || entry.op === '') return null
    if (typeof entry.file !== 'string' || typeof entry.line !== 'number') return null
    if (typeof entry.stack !== 'number' || typeof entry.gas !== 'number') return null
    const step: OpStep = {
      instruction: entry.instruction,
      op: entry.op,
      file: entry.file,
      line: entry.line,
      stack: entry.stack,
      gas: entry.gas,
    }
    		if (typeof entry.function === 'string' && entry.function !== '') {
			step.function = entry.function
		}
		// Optional extension: innermost frame's package path. Old traces omit it.
		if (typeof entry.realm === 'string' && entry.realm !== '') {
			step.realm = entry.realm
		}
		out.push(step)
  }
  return out
}

/**
 * Validates a state diff. A missing realm or a change without a kind rejects
 * the file, so a damaged diff is skipped and never guessed at.
 */
export function parseStateDiff(value: unknown): StateDiff | null {
  if (!isRecord(value)) return null
  if (typeof value.realm !== 'string' || value.realm === '') return null
  if (!isRecord(value.before) || !isRecord(value.after)) return null
  if (!Array.isArray(value.changes)) return null

  const strings = (input: Record<string, unknown>): Record<string, string> | null => {
    const out: Record<string, string> = {}
    for (const [key, entry] of Object.entries(input)) {
      if (typeof entry !== 'string') return null
      out[key] = entry
    }
    return out
  }
  const before = strings(value.before)
  const after = strings(value.after)
  if (!before || !after) return null

  const changes: StateChange[] = []
  for (const entry of value.changes) {
    if (!isRecord(entry) || typeof entry.name !== 'string') return null
    if (entry.kind !== 'changed' && entry.kind !== 'added' && entry.kind !== 'removed') return null
    const change: StateChange = { name: entry.name, kind: entry.kind }
    if (typeof entry.before === 'string') change.before = entry.before
    if (typeof entry.after === 'string') change.after = entry.after
    changes.push(change)
  }

  return { realm: value.realm, before, after, changes }
}

/**
 * Validates one call record. An event without a kind, a depth or a function
 * rejects the file, so a damaged record is skipped and never repaired.
 */
export function parseCallEvents(value: unknown): CallEvent[] | null {
  if (!Array.isArray(value)) return null
  const out: CallEvent[] = []
  for (const entry of value) {
    if (!isRecord(entry)) return null
    if (typeof entry.instruction !== 'number' || typeof entry.seq !== 'number') return null
    if (entry.kind !== 'enter' && entry.kind !== 'exit') return null
    if (typeof entry.depth !== 'number' || typeof entry.function !== 'string') return null
    const event: CallEvent = {
      instruction: entry.instruction,
      seq: entry.seq,
      kind: entry.kind,
      depth: entry.depth,
      function: entry.function,
    }
    if (typeof entry.realm === 'string' && entry.realm !== '') event.realm = entry.realm
    if (typeof entry.file === 'string') event.file = entry.file
    if (typeof entry.line === 'number') event.line = entry.line
    if (typeof entry.callerFunction === 'string') event.callerFunction = entry.callerFunction
    if (typeof entry.callerFile === 'string') event.callerFile = entry.callerFile
    if (typeof entry.callerLine === 'number') event.callerLine = entry.callerLine
    if (entry.native === true) event.native = true
    if (entry.crossRealm === true) event.crossRealm = true
    out.push(event)
  }
  return out
}

function parseReconstructionInputs(value: unknown): RunMeta['reconstructionInputs'] | null {
  if (!isRecord(value)) return null
  if (typeof value.package !== 'string' || typeof value.function !== 'string') return null
  if (typeof value.caller !== 'string' || value.callerVerification !== 'not-verified') return null
  if (!Array.isArray(value.args) || !value.args.every((arg) => typeof arg === 'string')) return null
  if (!Array.isArray(value.coins)) return null
  const coins = []
  for (const coin of value.coins) {
    if (!isRecord(coin) || typeof coin.denom !== 'string' || typeof coin.amount !== 'string') {
      return null
    }
    coins.push({ denom: coin.denom, amount: coin.amount })
  }
  if (typeof value.blockHeight !== 'number' || typeof value.blockTimestamp !== 'number') return null
  return {
    package: value.package,
    function: value.function,
    args: [...value.args],
    caller: value.caller,
    callerVerification: 'not-verified',
    coins,
    blockHeight: value.blockHeight,
    blockTimestamp: value.blockTimestamp,
  }
}

/**
 * Validates run metadata. The metered flag and the gas total must be present,
 * because the UI uses them to decide whether a gas value is a measurement.
 */
export function parseRunMeta(value: unknown): RunMeta | null {
  if (!isRecord(value)) return null
  if (typeof value.metered !== 'boolean') return null
  if (typeof value.gasUsed !== 'number' || typeof value.gasLimit !== 'number') return null
  const meta: RunMeta = {
    formatVersion: typeof value.formatVersion === 'number' ? value.formatVersion : 0,
    traceId: typeof value.traceId === 'string' ? value.traceId : '',
    package: typeof value.package === 'string' ? value.package : '',
    instruction: typeof value.instruction === 'number' ? value.instruction : 0,
    metered: value.metered,
    gasLimit: value.gasLimit,
    gasUsed: value.gasUsed,
    steps: typeof value.steps === 'number' ? value.steps : 0,
    sections: typeof value.sections === 'number' ? value.sections : 0,
    engine: typeof value.engine === 'string' ? value.engine : '',
    version: typeof value.version === 'string' ? value.version : '',
  }
  	if (value.outOfGas === true) meta.outOfGas = true
	if (typeof value.panic === 'string' && value.panic !== '') meta.panic = value.panic
	if (typeof value.executionMode === 'string' && value.executionMode !== '') {
		meta.executionMode = value.executionMode
	}
	if (typeof value.source === 'string' && value.source !== '') meta.source = value.source
	if (typeof value.localReproduction === 'boolean') meta.localReproduction = value.localReproduction
	if (typeof value.historicalReplay === 'boolean') meta.historicalReplay = value.historicalReplay
	if (Array.isArray(value.assumptions) && value.assumptions.every((a) => typeof a === 'string')) {
		meta.assumptions = [...value.assumptions]
	}
	const inputs = parseReconstructionInputs(value.reconstructionInputs)
	if (inputs) meta.reconstructionInputs = inputs
	if (typeof value.txHash === 'string' && value.txHash !== '') meta.txHash = value.txHash
	if (typeof value.network === 'string' && value.network !== '') meta.network = value.network
	if (typeof value.reconstructionId === 'string' && value.reconstructionId !== '') {
		meta.reconstructionId = value.reconstructionId
	}
	return meta
}

export function parseTraceFile(value: unknown): TraceNode[] | null {
  if (!Array.isArray(value)) return null
  const out: TraceNode[] = []
  for (const entry of value) {
    const node = parseTraceNode(entry)
    if (!node) return null
    out.push(node)
  }
  return out
}

/** Loads one trace id from a directory. */
export async function loadTraceBundle(
  traceId: string,
  dir: string = traceDir(),
): Promise<TraceBundle> {
  const empty: TraceBundle = {
    traceId,
    dir,
    files: [],
    errorData: null,
    errorSource: null,
    opLogs: [],
    stateDiffs: [],
    callEvents: [],
    runMeta: null,
    integrity: { manifest: false, formatVersion: 0, verified: 0, mismatched: [] },
    warnings: [],
  }
  if (!isValidTraceId(traceId)) {
    return { ...empty, warnings: ['Invalid trace id.'] }
  }

  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return { ...empty, warnings: [`No trace directory at ${dir}.`] }
  }

  const warnings: string[] = []
  const files: TraceFile[] = []
  let errorData: Record<string, unknown> | null = null
  let errorSource: string | null = null
  const opLogs: OpLog[] = []
  const stateDiffs: StateDiff[] = []
  const callEvents: CallEvent[] = []
  let runMeta: RunMeta | null = null

  const matching = entries.filter((f) => f.startsWith(`${traceId}_`) && f.endsWith('.json')).sort()

  for (const filename of matching) {
    const parsed = parseTraceFileName(filename)
    if (!parsed || parsed.traceId !== traceId) {
      warnings.push(`Skipped ${filename}: not a trace file name.`)
      continue
    }

    let body: string
    try {
      body = await readFile(join(dir, filename), 'utf-8')
    } catch {
      warnings.push(`Could not read ${filename}.`)
      continue
    }

    let json: unknown
    try {
      json = JSON.parse(body)
    } catch {
      warnings.push(`Skipped ${filename}: invalid JSON.`)
      continue
    }

    if (parsed.isDiff) {
      const diff = parseStateDiff(json)
      if (!diff) {
        warnings.push(`Skipped ${filename}: does not match the state diff schema.`)
        continue
      }
      stateDiffs.push(diff)
      continue
    }

    if (parsed.isOps) {
      const steps = parseOpSteps(json)
      if (!steps) {
        warnings.push(`Skipped ${filename}: does not match the operation record schema.`)
        continue
      }
      opLogs.push({
        filename,
        traceId,
        instructionNumber: parsed.instructionNumber,
        program: parsed.program,
        steps,
      })
      continue
    }

    if (parsed.isCalls) {
      const events = parseCallEvents(json)
      if (!events) {
        warnings.push(`Skipped ${filename}: does not match the call record schema.`)
        continue
      }
      callEvents.push(...events)
      continue
    }

    		if (parsed.isRun) {
			const meta = parseRunMeta(json)
			if (!meta) {
				warnings.push(`Skipped ${filename}: does not match the run metadata schema.`)
				continue
			}
			runMeta = meta
			continue
		}

		// Call-boundary snapshots are read by the Go analysis engine. They are
		// ignored here, not reported as an unknown file.
		if (parsed.isCallStates) continue

    if (parsed.isErrorState) {
      if (isRecord(json)) {
        errorData = json
        errorSource = filename
      } else {
        warnings.push(`Skipped ${filename}: state dump is not an object.`)
      }
      continue
    }

    const nodes = parseTraceFile(json)
    if (!nodes) {
      warnings.push(`Skipped ${filename}: does not match the trace file schema.`)
      continue
    }

    files.push({
      filename,
      traceId,
      instructionNumber: parsed.instructionNumber,
      program: parsed.program,
      depth: parsed.depth,
      nodes,
    })
  }

  files.sort((a, b) =>
    a.instructionNumber === b.instructionNumber
      ? a.depth - b.depth
      : a.instructionNumber - b.instructionNumber,
  )

  const integrity = await checkManifest(dir, traceId, entries)
  for (const name of integrity.mismatched) {
    warnings.push(`Integrity check failed for ${name}: the file does not match the manifest.`)
  }

  opLogs.sort((a, b) => a.instructionNumber - b.instructionNumber)
  stateDiffs.sort((a, b) => a.realm.localeCompare(b.realm))
  callEvents.sort((a, b) =>
    a.instruction === b.instruction ? a.seq - b.seq : a.instruction - b.instruction,
  )
  return {
    traceId,
    dir,
    files,
    errorData,
    errorSource,
    opLogs,
    stateDiffs,
    callEvents,
    runMeta,
    integrity,
    warnings,
  }
}

/** Manifest written by gnolens next to the trace files. */
export const TRACE_MANIFEST = 'realmlens-manifest.json'

interface ManifestEntry {
  name: string
  kind: string
  sha256: string
}

/**
 * Checks a run against its manifest.
 *
 * A missing manifest is not an error: traces captured before version 2 have
 * none, and they still load. A digest mismatch is reported, because a trace
 * that does not match its manifest may have been edited after capture.
 */
async function checkManifest(
  dir: string,
  traceId: string,
  entries: string[],
): Promise<TraceIntegrity> {
  const empty: TraceIntegrity = { manifest: false, formatVersion: 0, verified: 0, mismatched: [] }
  let raw: string
  try {
    raw = await readFile(join(dir, TRACE_MANIFEST), 'utf-8')
  } catch {
    return empty
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return empty
  }
  if (!isRecord(parsed) || !isRecord(parsed.runs)) return empty
  const run = parsed.runs[traceId]
  if (!isRecord(run) || !Array.isArray(run.files)) return empty

  const integrity: TraceIntegrity = {
    manifest: true,
    formatVersion: typeof parsed.formatVersion === 'number' ? parsed.formatVersion : 0,
    verified: 0,
    mismatched: [],
  }

  for (const item of run.files) {
    if (!isRecord(item) || typeof item.name !== 'string') continue
    const entry = item as unknown as ManifestEntry
    if (!entries.includes(entry.name)) {
      integrity.mismatched.push(entry.name)
      continue
    }
    let body: Buffer
    try {
      body = await readFile(join(dir, entry.name))
    } catch {
      integrity.mismatched.push(entry.name)
      continue
    }
    const digest = createHash('sha256').update(body).digest('hex')
    if (typeof entry.sha256 === 'string' && entry.sha256 === digest) integrity.verified++
    else integrity.mismatched.push(entry.name)
  }
  return integrity
}

/** Lists trace ids, newest first, using file order as the clock. */
export async function listTraceIds(dir: string = traceDir()): Promise<string[]> {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }

  const ids: string[] = []
  for (const entry of entries) {
    const parsed = parseTraceFileName(entry)
    if (!parsed) continue
    if (!ids.includes(parsed.traceId)) ids.push(parsed.traceId)
  }
  return ids.sort().reverse()
}

/** Root directories allowed to serve source for the code viewer. */
export interface SourceRoot {
  /** Optional package path, when the entry is written as `pkgpath=dir`. */
  realm?: string
  dir: string
}

/**
 * Source roots from `REALMLENS_TRACE_SOURCE_ROOTS` (colon separated).
 * An entry can be a plain directory, or `pkgpath=dir`. The second form lets a
 * trace that calls into another package show that package's source instead of
 * a file with the same name from the traced package.
 */
export function sourceRootEntries(dir: string = traceDir()): SourceRoot[] {
  const configured = (process.env.REALMLENS_TRACE_SOURCE_ROOTS ?? '')
    .split(':')
    .map((entry) => entry.trim())
    .filter(Boolean)

  const entries: SourceRoot[] =
    configured.length > 0
      ? configured.map((entry) => {
          const index = entry.indexOf('=')
          if (index > 0 && index < entry.length - 1) {
            return { realm: entry.slice(0, index), dir: resolve(entry.slice(index + 1)) }
          }
          return { dir: resolve(entry) }
        })
      : [{ dir: process.cwd() }, { dir: resolve(dir, '..') }]
  return entries
}

export function sourceRoots(dir: string = traceDir()): string[] {
  return sourceRootEntries(dir).map((entry) => entry.dir)
}

/** Roots that can contain the source of `realm`, most specific first. */
export function sourceRootsForRealm(realm: string | undefined, dir: string = traceDir()): string[] {
  const entries = sourceRootEntries(dir)
  if (realm) {
    const matched = entries.filter((entry) => entry.realm === realm)
    if (matched.length > 0) return matched.map((entry) => entry.dir)
  }
  return entries.map((entry) => entry.dir)
}

/** Manifest written by gnolens next to the trace files. */
export const SOURCE_MANIFEST = 'realmlens-sources.json'

/**
 * Package directories recorded by gnolens when it captured the trace.
 * The manifest makes the source viewer work with no extra configuration.
 */
export async function manifestSourceRoots(dir: string = traceDir()): Promise<SourceRoot[]> {
  try {
    const raw = await readFile(join(dir, SOURCE_MANIFEST), 'utf-8')
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: SourceRoot[] = []
    for (const entry of parsed) {
      if (!isRecord(entry)) continue
      const path = typeof entry.dir === 'string' ? entry.dir : undefined
      if (!path || !isAbsolute(path)) continue
      const realm = typeof entry.realm === 'string' && entry.realm ? entry.realm : undefined
      out.push({ realm, dir: resolve(path) })
    }
    return out
  } catch {
    return []
  }
}

/**
 * Roots for the code viewer, in priority order: `REALMLENS_TRACE_SOURCE_ROOTS`
 * when set, then the gnolens manifest, then the built-in defaults.
 */
export async function resolveSourceRoots(
  realm: string | undefined,
  dir: string = traceDir(),
): Promise<string[]> {
  const configured = (process.env.REALMLENS_TRACE_SOURCE_ROOTS ?? '').trim()
  let entries = configured ? sourceRootEntries(dir) : await manifestSourceRoots(dir)
  if (entries.length === 0) entries = sourceRootEntries(dir)
  if (realm) {
    const matched = entries.filter((entry) => entry.realm === realm)
    if (matched.length > 0) return matched.map((entry) => entry.dir)
  }
  return entries.map((entry) => entry.dir)
}
