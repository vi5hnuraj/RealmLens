"use client"

import type React from "react"
import Link from "next/link"
import { useEffect, useState } from "react"
import { ArrowLeft, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { CompareError, CompareResult, CompareRow } from "@/types/compare"

const ROW_STYLE: Record<CompareRow["kind"], string> = {
  same: "",
  changed: "bg-amber-500/10",
  inserted: "bg-emerald-500/10",
  removed: "bg-rose-500/10",
}

const ROW_LABEL: Record<CompareRow["kind"], string> = {
  same: "same",
  changed: "changed",
  inserted: "only in B",
  removed: "only in A",
}

function StepCell({ step, traceId }: { step?: CompareRow["a"]; traceId: string }) {
  if (!step) return <div className="px-2 py-1 text-muted-foreground">—</div>
  const href = `/trace/${encodeURIComponent(traceId)}?file=${encodeURIComponent(step.file)}&line=${step.line}`
  return (
    <div className="px-2 py-1 font-mono text-xs">
      <div className="flex items-center gap-2">
        <span className="text-foreground">{step.op}</span>
        <Link href={href} className="text-muted-foreground underline decoration-dotted">
          {step.file}:{step.line}
        </Link>
      </div>
      <div className="text-muted-foreground">
        {step.function ?? "—"} · stack {step.stack}
        {step.gas > 0 ? ` · gas ${step.gas}` : ""}
      </div>
    </div>
  )
}

/**
 * Compares two recorded executions.
 *
 * The numbers and rows come from the Go comparison engine over the HTTP API.
 * The page never re-runs a package and never derives a difference itself.
 */
export default function ComparePage() {
  const [ids, setIds] = useState<string[]>([])
  const [a, setA] = useState("")
  const [b, setB] = useState("")
  const [state, setState] = useState<
    { status: "idle" | "loading" | "done" | "error"; result?: CompareResult; error?: CompareError }
  >({ status: "idle" })

  useEffect(() => {
    fetch("/api/traces")
      .then((response) => response.json())
      .then((body: { ids?: string[] }) => {
        const list = body.ids ?? []
        setIds(list)
        if (list.length > 1) {
          setA(list[0] ?? "")
          setB(list[1] ?? "")
        }
      })
      .catch(() => setIds([]))
  }, [])

  const handleCompare = async (event: React.FormEvent) => {
    event.preventDefault()
    setState({ status: "loading" })
    try {
      const response = await fetch(
        `/api/trace-compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`,
      )
      const body = await response.json()
      if (!response.ok) setState({ status: "error", error: body as CompareError })
      else setState({ status: "done", result: body as CompareResult })
    } catch (error) {
      setState({
        status: "error",
        error: { error: error instanceof Error ? error.message : "Comparison failed." },
      })
    }
  }

  const result = state.result
  const rows = result ? (result.ops.rows ?? []).slice(0, 500) : []
  const stateRealms = result ? Object.entries(result.state) : []

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b border-border bg-card sticky top-0 z-10">
        <div className="container mx-auto px-4 py-4 flex items-center gap-4">
          <Button variant="ghost" size="sm" asChild>
            <Link href="/" className="gap-2 hover:bg-secondary">
              <ArrowLeft className="h-4 w-4" />
              Back
            </Link>
          </Button>
          <h1 className="text-xl font-mono font-semibold">Compare runs</h1>
        </div>
      </header>

      <main className="flex-1 container mx-auto px-4 py-8 space-y-6">
        <form onSubmit={handleCompare} className="flex flex-wrap items-end gap-4">
          <label className="text-sm space-y-1">
            <span className="text-muted-foreground">Run A</span>
            <select
              value={a}
              onChange={(event) => setA(event.target.value)}
              className="block rounded-md border border-border bg-secondary px-3 py-2 font-mono text-sm"
            >
              {ids.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm space-y-1">
            <span className="text-muted-foreground">Run B</span>
            <select
              value={b}
              onChange={(event) => setB(event.target.value)}
              className="block rounded-md border border-border bg-secondary px-3 py-2 font-mono text-sm"
            >
              {ids.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" disabled={!a || !b || a === b || state.status === "loading"}>
            {state.status === "loading" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Compare"}
          </Button>
          <span className="text-xs text-muted-foreground">
            trace ids come from the local trace folder
          </span>
        </form>

        {ids.length < 2 && (
          <p className="text-sm text-muted-foreground">
            Two or more recorded runs are needed. Run{" "}
            <span className="font-mono">gnolens -ops</span> twice with different trace ids.
          </p>
        )}

        {state.status === "error" && state.error && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm">
            <div className="font-semibold">{state.error.error}</div>
            {state.error.code && (
              <div className="text-xs text-muted-foreground mt-1">code: {state.error.code}</div>
            )}
            {state.error.detail && (
              <pre className="mt-2 text-xs whitespace-pre-wrap text-muted-foreground">
                {state.error.detail}
              </pre>
            )}
          </div>
        )}

        {result && (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-xs text-muted-foreground">Aligned identical</div>
                <div className="text-2xl font-mono">{result.ops.same}</div>
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-xs text-muted-foreground">Changed</div>
                <div className="text-2xl font-mono">{result.ops.changed}</div>
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-xs text-muted-foreground">Only in A / only in B</div>
                <div className="text-2xl font-mono">
                  {result.ops.removed} / {result.ops.inserted}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-xs text-muted-foreground">First divergence</div>
                <div className="text-2xl font-mono">
                  {result.ops.firstDivergence < 0 ? "none" : result.ops.firstDivergence}
                </div>
              </div>
            </div>

            <p className="text-xs text-muted-foreground">
              {result.ops.stepsA} operations in A, {result.ops.stepsB} in B.{" "}
              {result.ops.gasComparable
                ? "Both runs are metered, so gas differences count."
                : "At least one run has no gas meter, so gas is not compared."}{" "}
              {result.note}
            </p>

            {result.ops.digestOnly && (
              <div className="rounded-lg border border-border bg-secondary/40 p-4 text-sm">
                Both recordings are longer than 8000 operations, so the engine compared a
                whole-sequence digest instead of a row-by-row alignment. Counts and the
                first divergence are exact; the row table is not available for this pair.
              </div>
            )}

            {result.ops.firstChange && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
                <div className="font-semibold">First changed operation</div>
                <div className="font-mono text-xs mt-1">
                  {result.ops.firstChange.a.op} at {result.ops.firstChange.a.file}:
                  {result.ops.firstChange.a.line} → {result.ops.firstChange.b.op} at{" "}
                  {result.ops.firstChange.b.file}:{result.ops.firstChange.b.line} (
                  {result.ops.firstChange.fields.join(", ")})
                </div>
              </div>
            )}

            <div className="rounded-lg border border-border overflow-hidden bg-card">
              <div className="grid grid-cols-[auto_1fr_1fr] bg-secondary text-xs text-muted-foreground">
                <div className="px-3 py-2">#</div>
                <div className="px-3 py-2">
                  A · <Link className="underline" href={`/trace/${encodeURIComponent(result.ops.a)}`}>{result.ops.a}</Link>
                </div>
                <div className="px-3 py-2">
                  B · <Link className="underline" href={`/trace/${encodeURIComponent(result.ops.b)}`}>{result.ops.b}</Link>
                </div>
              </div>
              <div className="max-h-[32rem] overflow-y-auto">
                {rows.map((row, index) => (
                  <div
                    key={`${row.index}-${index}`}
                    className={`grid grid-cols-[auto_1fr_1fr] border-t border-border/50 ${ROW_STYLE[row.kind]}`}
                  >
                    <div className="px-3 py-1 text-xs font-mono text-muted-foreground">
                      {row.index}
                      <div className="text-[10px]">{ROW_LABEL[row.kind]}</div>
                    </div>
                    <StepCell step={row.a} traceId={result.ops.a} />
                    <StepCell step={row.b} traceId={result.ops.b} />
                  </div>
                ))}
              </div>
              {(result.ops.truncated || result.ops.rows.length > rows.length) && (
                <div className="px-3 py-2 text-xs text-muted-foreground border-t border-border">
                  Showing {rows.length} of {result.ops.rows.length} rows
                  {result.ops.truncated ? " (engine cap reached)" : ""}.
                </div>
              )}
            </div>

            <div className="rounded-lg border border-border overflow-hidden bg-card">
              <div className="px-4 py-3 border-b border-border font-mono font-semibold">
                State changes
              </div>
              {stateRealms.length === 0 ? (
                <div className="px-4 py-3 text-xs text-muted-foreground">
                  Both runs changed the same state, or neither changed any.
                </div>
              ) : (
                stateRealms.map(([realm, changes]) => (
                  <div key={realm}>
                    <div className="px-4 py-2 bg-secondary/40 font-mono text-xs">{realm}</div>
                    <table className="w-full text-xs font-mono">
                      <thead>
                        <tr className="text-muted-foreground text-left">
                          <th className="px-3 py-2">name</th>
                          <th className="px-3 py-2">before</th>
                          <th className="px-3 py-2">after</th>
                          <th className="px-3 py-2">difference</th>
                        </tr>
                      </thead>
                      <tbody>
                        {changes.map((change) => (
                          <tr key={change.name} className="border-t border-border/50">
                            <td className="px-3 py-1">{change.name}</td>
                            <td className="px-3 py-1 text-muted-foreground">{change.before ?? "—"}</td>
                            <td className="px-3 py-1">{change.after ?? "—"}</td>
                            <td className="px-3 py-1">{change.kind}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </main>
    </div>
  )
}
