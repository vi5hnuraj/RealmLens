"use client"

import type { CallGraph, Invocation } from "@/lib/gno/call-graph"

/**
 * Cross-realm call graph from the recorded frames.
 *
 * An edge exists only where the VM reported a call whose frame package differs
 * from the caller's package. No edge is derived from names or imports.
 */
export function RealmGraph({ graph, invocations = [] }: { graph: CallGraph; invocations?: Invocation[] }) {
  if (graph.edges.length === 0) {
    return (
      <div className="border border-border rounded-lg bg-card px-4 py-3 text-xs text-muted-foreground">
        No realm boundary in this trace. Every call stayed inside{" "}
        {graph.entry[0] ?? "one package"}.
      </div>
    )
  }

  return (
    <div className="border border-border rounded-lg overflow-hidden bg-card">
      <div className="px-4 py-3 border-b border-border flex items-center gap-3 flex-wrap">
        <span className="font-mono font-semibold">Realm call graph</span>
        <span className="text-xs text-muted-foreground">
          {graph.edges.length} boundar{graph.edges.length === 1 ? "y" : "ies"} ·{" "}
          {graph.nodes.length} package{graph.nodes.length === 1 ? "" : "s"}
        </span>
      </div>
      <div className="px-4 py-2 text-xs text-muted-foreground">
        Each edge is a package boundary the VM recorded, with the first call
        site. Identical repeated steps collapse in the tree, so the count is a
        number of recorded boundary nodes, not an invocation count.
      </div>
      <table className="w-full text-xs font-mono">
        <thead>
          <tr className="text-muted-foreground text-left">
            <th className="px-3 py-2">caller</th>
            <th className="px-3 py-2">callee</th>
            <th className="px-3 py-2 text-right">boundaries</th>
            <th className="px-3 py-2">first call site</th>
          </tr>
        </thead>
        <tbody>
          {graph.edges.map((edge) => (
            <tr key={`${edge.from}->${edge.to}`} className="border-t border-border/50">
              <td className="px-3 py-1 break-all">{edge.from}</td>
              <td className="px-3 py-1 break-all">{edge.to}</td>
              <td className="px-3 py-1 text-right">{edge.calls}</td>
              <td className="px-3 py-1 text-muted-foreground">
                {edge.file ? `${edge.file}:${edge.line}` : "native call"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {invocations.length > 0 && (
        <div className="border-t border-border">
          <div className="px-4 py-2 text-xs text-muted-foreground bg-secondary/40">
            Function invocations, counted from the opcode record (one call per
            pair of pauses)
          </div>
          <table className="w-full text-xs font-mono">
            <thead>
              <tr className="text-muted-foreground text-left">
                <th className="px-3 py-2">function</th>
                <th className="px-3 py-2">call site</th>
                <th className="px-3 py-2 text-right">calls</th>
              </tr>
            </thead>
            <tbody>
              {invocations.map((entry) => (
                <tr key={`${entry.function}-${entry.line}`} className="border-t border-border/50">
                  <td className="px-3 py-1">{entry.function}</td>
                  <td className="px-3 py-1 text-muted-foreground">
                    {entry.file}:{entry.line}
                  </td>
                  <td className="px-3 py-1 text-right">{entry.calls}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
