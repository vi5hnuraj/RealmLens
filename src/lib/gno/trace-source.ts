import { readFile, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { loadTraceBundle, resolveSourceRoots, traceDir } from './trace-store'
import type { TraceNode } from '@/types/trace'

/**
 * Source access for the trace code viewer.
 *
 * An arbitrary path from a trace is not safe once traces come from a project
 * the server did not start. A file is served only if:
 *   1. it appears as a step in one of the traces for this id, and
 *   2. it resolves inside a known source root.
 */

const MAX_BYTES = 512 * 1024

export interface SourceSnippet {
  file: string
  line: number
  startLine: number
  lines: string[]
  totalLines: number
}

function collectFiles(nodes: TraceNode[], into: Set<string>): void {
  for (const node of nodes) {
    if (node.step.file) into.add(node.step.file)
    collectFiles(node.children, into)
  }
}

export async function readTraceSource(
  traceId: string,
  file: string,
  line: number,
  dir: string = traceDir(),
  realm?: string,
): Promise<SourceSnippet | null> {
  if (!Number.isInteger(line) || line <= 0) return null

  const bundle = await loadTraceBundle(traceId, dir)
  const allowed = new Set<string>()
  for (const entry of bundle.files) collectFiles(entry.nodes, allowed)
  if (!allowed.has(file)) return null

  for (const root of await resolveSourceRoots(realm, dir)) {
    const candidate = resolve(root, file)
    if (candidate !== root && !candidate.startsWith(root + sep)) continue

    try {
      const info = await stat(candidate)
      if (!info.isFile() || info.size > MAX_BYTES) continue
      const text = await readFile(candidate, 'utf-8')
      const all = text.split('\n')
      const start = Math.max(1, line - 5)
      const end = Math.min(all.length, line + 5)
      return {
        file: join(file),
        line,
        startLine: start,
        lines: all.slice(start - 1, end),
        totalLines: all.length,
      }
    } catch {
      // try the next root
    }
  }

  return null
}
