"use client"

import type { CallEvent } from "@/types/trace"
import { programPathOf } from "@/lib/gno/trace-format"

/**
 * Call record from the live VM frame stack.
 *
 * Every row is one function entry or exit observed by the tracer in a local
 * GnoVM run. A cross-realm row is a call whose callee package differs from the
 * caller's. This is local execution data, not RPC transaction metadata.
 */
export function CallRecord({ events }: { events: CallEvent[] }) {
  const enters = events.filter((event) => event.kind === "enter").length
  const exits = events.length - enters
  const cross = events.filter((event) => event.crossRealm).length
  const shown = events.slice(0, 500)

  return (
    <div className="border border-border rounded-lg overflow-hidden bg-card">
      <div className="px-4 py-3 border-b border-border text-xs text-muted-foreground">
        {enters} {enters === 1 ? "entry" : "entries"}, {exits}{" "}
        {exits === 1 ? "exit" : "exits"}, {cross} cross-realm call{cross === 1 ? "" : "s"}. Read
        from the live frame stack of a local GnoVM run. No realm event is involved.
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs font-mono">
          <thead>
            <tr className="text-muted-foreground text-left">
              <th className="px-3 py-2">#</th>
              <th className="px-3 py-2">event</th>
              <th className="px-3 py-2">function</th>
              <th className="px-3 py-2">depth</th>
              <th className="px-3 py-2">realm</th>
              <th className="px-3 py-2">caller</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((event) => (
              <tr key={`${event.instruction}-${event.seq}`} className="border-t border-border/50">
                <td className="px-3 py-1 text-muted-foreground">{event.seq}</td>
                <td className="px-3 py-1">
                  {event.kind === "enter" ? "→ enter" : "← exit"}
                  {event.crossRealm && (
                    <span className="ml-2 rounded bg-secondary px-1 py-0.5 text-[10px]">
                      cross-realm
                    </span>
                  )}
                </td>
                <td className="px-3 py-1 text-foreground">
                  {event.function}
                  {event.native && (
                    <span className="ml-2 text-muted-foreground">(native)</span>
                  )}
                </td>
                <td className="px-3 py-1 text-muted-foreground">{event.depth}</td>
                <td className="px-3 py-1 text-muted-foreground">
                  {event.realm ? (programPathOf(event.realm) ?? event.realm) : "—"}
                </td>
                <td className="px-3 py-1 text-muted-foreground">
                  {event.kind === "enter" && event.callerFunction
                    ? `${event.callerFunction}${event.callerFile ? ` (${event.callerFile}:${event.callerLine ?? 0})` : ""}`
                    : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {events.length > shown.length && (
        <div className="px-4 py-2 text-xs text-muted-foreground">
          Showing the first {shown.length} of {events.length} call events.
        </div>
      )}
    </div>
  )
}
