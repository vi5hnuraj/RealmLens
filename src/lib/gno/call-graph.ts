import type { OpLog, TraceFile, TraceNode } from '@/types/trace'
import { programPathOf } from './trace-format'

/**
 * Cross-realm call graph, derived from one trace bundle.
 *
 * Every node carries the package path of its frame (`step.realm`). A call node
 * whose realm differs from the caller's realm is a realm boundary, which is
 * exactly what a `cross(cur)` call produces on chain. Nothing is inferred from
 * names: an edge exists only when the VM reported it.
 */
export interface GraphEdge {
  from: string
  to: string
  calls: number
  /** First observed call site. */
  file: string
  line: number
}

export interface GraphNode {
  realm: string
  callsOut: number
  callsIn: number
}

export interface CallGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  /** Realms that started a section, in trace order. */
  entry: string[]
}

export function buildCallGraph(files: TraceFile[]): CallGraph {
  const edges = new Map<string, GraphEdge>()
  const entry: string[] = []

  for (const file of files) {
    const root = programPathOf(file.program) ?? file.program
    if (root && !entry.includes(root)) entry.push(root)

    const walk = (nodes: TraceNode[], caller: string) => {
      for (const node of nodes) {
        const realm = node.step.realm || caller
        if (node.step.call && realm !== caller && caller && realm) {
          const key = `${caller}\u0000${realm}`
          const existing = edges.get(key)
          if (existing) existing.calls += 1
          else
            edges.set(key, {
              from: caller,
              to: realm,
              calls: 1,
              file: node.step.file,
              line: node.step.line,
            })
        }
        walk(node.children, realm || caller)
      }
    }

    walk(file.nodes, root)
  }

  const nodes = new Map<string, GraphNode>()
  const node = (realm: string): GraphNode => {
    const existing = nodes.get(realm)
    if (existing) return existing
    const created: GraphNode = { realm, callsOut: 0, callsIn: 0 }
    nodes.set(realm, created)
    return created
  }

  for (const edge of edges.values()) {
    node(edge.from).callsOut += edge.calls
    node(edge.to).callsIn += edge.calls
  }
  for (const realm of entry) node(realm)

  return {
    nodes: Array.from(nodes.values()).sort((a, b) => a.realm.localeCompare(b.realm)),
    edges: Array.from(edges.values()).sort(
      (a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
    ),
    entry,
  }
}

/** Exact call counts per function, taken from the opcode record. */
export interface Invocation {
  function: string
  file: string
  line: number
  calls: number
}

/**
 * Counts real calls from the operation record.
 *
 * The VM pauses twice around a pending call, so identical adjacent `OpCall`
 * records are one call. Two calls from different source lines stay separate.
 * This is an invocation count, unlike the tree, which collapses repeated steps.
 */
export function countInvocations(logs: OpLog[]): Invocation[] {
  const counts = new Map<string, Invocation>()
  for (const log of logs) {
    let previous = ''
    for (const step of log.steps) {
      if (step.op !== 'OpCall' || !step.function) {
        previous = ''
        continue
      }
      const key = `${step.function}\u0000${step.file}\u0000${step.line}`
      if (key === previous) continue
      previous = key
      const existing = counts.get(key)
      if (existing) existing.calls += 1
      else counts.set(key, { function: step.function, file: step.file, line: step.line, calls: 1 })
    }
  }
  return Array.from(counts.values()).sort(
    (a, b) => a.function.localeCompare(b.function) || a.line - b.line,
  )
}
