"use client"

import type { OpLog, RunMeta } from "@/types/trace"
import { programLabelOf, programPathOf } from "@/lib/gno/trace-format"

/**
 * Operation-level execution record.
 *
 * Every row is one VM operation captured by the Gno debugger hook in a local
 * run. The opcode, source line, function, stack depth and gas meter reading
 * come from the live machine. Nothing here is derived from RPC data.
 */
export function OpSteps({ logs, runMeta }: { logs: OpLog[]; runMeta?: RunMeta | null }) {
  const total = logs.reduce((sum, log) => sum + log.steps.length, 0)
  // The run metadata is the authority on whether a meter was installed. For
  // an older trace with no metadata, a non-zero reading is the only signal.
  const metered = runMeta
    ? runMeta.metered
    : logs.some((log) => log.steps.some((step) => step.gas > 0))

  return (
    <div className="border border-border rounded-lg overflow-hidden bg-card">
      <div className="px-4 py-3 border-b border-border text-xs text-muted-foreground">
        {total} operations, in execution order, from the local GnoVM.
      </div>
      <div className="px-4 py-3 text-xs text-muted-foreground space-y-1">
        <p>
          Recorded in execution order by the VM debugger hook. Gno is a stack
          machine, so &quot;stack&quot; is the value-stack depth, not a register.
        </p>
        {metered && runMeta && (
          <p>
            Metered run: the chain gas meter ran on this machine and used{" "}
            {runMeta.gasUsed} gas{runMeta.gasLimit > 0 ? ` of a ${runMeta.gasLimit} limit` : ""}
            {runMeta.outOfGas ? ". The run ran out of gas." : "."}
          </p>
        )}
        {!metered && (
          <p>
            The local VM ran without a gas meter, so every gas reading is 0.
            That is an unmetered run, not a measurement.
          </p>
        )}
      </div>

      {logs.map((log) => {
        const path = programPathOf(log.program)
        const shown = log.steps.slice(0, 500)
        return (
          <div key={log.filename} className="border-t border-border">
            <div className="px-4 py-2 text-xs font-mono text-muted-foreground bg-secondary/40">
              {path ?? log.program} · {programLabelOf(log.program)} ·{" "}
              {log.steps.length} operations
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs font-mono">
                <thead>
                  <tr className="text-muted-foreground text-left">
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">opcode</th>
                    <th className="px-3 py-2">location</th>
                    <th className="px-3 py-2">function</th>
                    <th className="px-3 py-2 text-right">stack</th>
                    {metered && <th className="px-3 py-2 text-right">gas</th>}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((step, index) => (
                    <tr key={index} className="border-t border-border/50">
                      <td className="px-3 py-1 text-muted-foreground">{index}</td>
                      <td className="px-3 py-1 text-foreground">{step.op}</td>
                      <td className="px-3 py-1">
                        {step.file}:{step.line}
                      </td>
                      <td className="px-3 py-1 text-muted-foreground">
                        {step.function ?? "—"}
                      </td>
                      <td className="px-3 py-1 text-right">{step.stack}</td>
                      {metered && <td className="px-3 py-1 text-right">{step.gas}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {log.steps.length > shown.length && (
              <div className="px-4 py-2 text-xs text-muted-foreground">
                Showing the first {shown.length} of {log.steps.length} operations.
                Open the JSON file for the full record.
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
