import { readdir, readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type { TraceNode, TraceStep, TraceBundle, TraceFile } from '@/types/trace'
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

  return { traceId, dir, files, errorData, errorSource, warnings }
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
