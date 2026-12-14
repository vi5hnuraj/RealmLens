"use client"

import type { StateDiff } from "@/types/trace"

/**
 * Package state before and after a local run.
 *
 * Both sides are real store reads taken around the run, so a row is a measured
 * change, not a diff of guesses.
 */
export function StateTimeline({ diffs }: { diffs: StateDiff[] }) {
  const total = diffs.reduce((sum, diff) => sum + diff.changes.length, 0)

  return (
    <div className="border border-border rounded-lg overflow-hidden bg-card">
      <div className="px-4 py-3 border-b border-border flex items-center gap-3 flex-wrap">
        <span className="font-mono font-semibold">State changes</span>
        <span className="text-xs text-muted-foreground">
          {total} value{total === 1 ? "" : "s"} in {diffs.length} package
          {diffs.length === 1 ? "" : "s"}
        </span>
      </div>
      <div className="px-4 py-2 text-xs text-muted-foreground">
        Read from the VM store before and after the run. Function values are
        shown as types, never as invented output.
      </div>
      {diffs.map((diff) => (
        <div key={diff.realm} className="border-t border-border">
          <div className="px-4 py-2 bg-secondary/40 font-mono text-xs">{diff.realm}</div>
          <table className="w-full text-xs font-mono">
            <thead>
              <tr className="text-muted-foreground text-left">
                <th className="px-3 py-2">name</th>
                <th className="px-3 py-2">before</th>
                <th className="px-3 py-2">after</th>
                <th className="px-3 py-2">change</th>
              </tr>
            </thead>
            <tbody>
              {diff.changes.map((change) => (
                <tr key={change.name} className="border-t border-border/50">
                  <td className="px-3 py-1">{change.name}</td>
                  <td className="px-3 py-1 text-muted-foreground">{change.before ?? "—"}</td>
                  <td className="px-3 py-1">{change.after ?? "—"}</td>
                  <td className="px-3 py-1 text-muted-foreground">{change.kind}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  )
}
