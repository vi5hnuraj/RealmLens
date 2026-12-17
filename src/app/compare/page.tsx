"use client"

import type React from "react"
import Link from "next/link"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import { ArrowLeft, ArrowRight, Loader2, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { AnalysisErrorPanel, EmptyBlock, InfoBlock, LoadingBlock, Metric, Panel, Pill } from "@/components/analysis/shared"
import {
  callRowLabel,
  compareGasReports,
  fetchAnalysis,
  filterCallRows,
} from "@/lib/analysis/report"
import type {
  AnalysisError,
  CallCompareAnalysis,
  GasAnalysis,
  StateCompareAnalysis,
} from "@/types/analysis"
import type { CompareResult, CompareRow } from "@/types/compare"

const ROW_STYLE: Record<CompareRow["kind"], string> = {
  same: "",
  changed: "bg-amber-500/10",
  inserted: "bg-emerald-500/10",
  removed: "bg-rose-500/10",
}

function StepCell({ step, traceId }: { step?: CompareRow["a"]; traceId: string }) {
  if (!step) return <div className="px-2 py-1 text-muted-foreground">—</div>
  const href = `/trace/${encodeURIComponent(traceId)}?file=${encodeURIComponent(step.file)}&line=${step.line}`
  return (
    <div className="min-w-0 px-2 py-1 font-mono text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-foreground">{step.op}</span>
        <Link href={href} className="break-all text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200">
          {step.file}:{step.line}
        </Link>
      </div>
      <div className="break-words text-muted-foreground">
        {step.function ?? "—"} · stack {step.stack}
        {step.gas > 0 ? ` · gas ${step.gas}` : ""}
      </div>
    </div>
  )
}

type LoadState<T> = {
  key: string
  status: "loading" | "done" | "error"
  data?: T
  error?: AnalysisError
  httpStatus?: number
}

function initialLoad<T>(): LoadState<T> {
  return { key: "", status: "loading" }
}

/**
 * Compares two recorded executions side by side.
 *
 * Every number and row comes from the Go engine over the HTTP API: operations
 * from /api/trace-compare, calls and state from /api/analysis/*, and gas from
 * /api/analysis/gas. The page never re-runs a package and never derives a
 * difference itself. When an exact comparison is unavailable (large traces,
 * digest-only, unmetered gas), the page says so.
 */
export default function ComparePage() {
  const searchParams = useSearchParams()
  const [ids, setIds] = useState<string[]>([])
  const [idsLoaded, setIdsLoaded] = useState(false)
  const [a, setA] = useState("")
  const [b, setB] = useState("")
  const [runKey, setRunKey] = useState("")
  const [running, setRunning] = useState(false)
  const [ops, setOps] = useState<LoadState<CompareResult>>(initialLoad)
  const [calls, setCalls] = useState<LoadState<CallCompareAnalysis>>(initialLoad)
  const [state, setState] = useState<LoadState<StateCompareAnalysis>>(initialLoad)
  const [gasA, setGasA] = useState<LoadState<GasAnalysis>>(initialLoad)
  const [gasB, setGasB] = useState<LoadState<GasAnalysis>>(initialLoad)

  const [opsDiffOnly, setOpsDiffOnly] = useState(false)
  const [opsKind, setOpsKind] = useState<"all" | CompareRow["kind"]>("all")
  const [showMatchedCalls, setShowMatchedCalls] = useState(false)
  const [callKind, setCallKind] = useState("all")
  const [callQuery, setCallQuery] = useState("")
  const opsResult = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch("/api/traces")
      .then((response) => response.json())
      .then((body: { ids?: string[] }) => {
        if (cancelled) return
        const list = body.ids ?? []
        setIds(list)
        const urlA = searchParams.get("a") ?? ""
        const urlB = searchParams.get("b") ?? ""
        setA(list.includes(urlA) ? urlA : (list[0] ?? ""))
        setB(list.includes(urlB) && urlB !== urlA ? urlB : (list.find((id) => id !== urlA) ?? list[1] ?? ""))
        setIdsLoaded(true)
      })
      .catch(() => {
        if (!cancelled) setIdsLoaded(true)
      })
    return () => {
      cancelled = true
    }
    // Only the initial url query should seed the selects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const loadAll = useCallback(async (idA: string, idB: string) => {
    if (!idA || !idB || idA === idB) return
    const key = `${idA}|${idB}`
    setRunKey(key)
    setRunning(true)
    setOps({ key, status: "loading" })
    setCalls({ key, status: "loading" })
    setState({ key, status: "loading" })
    setGasA({ key, status: "loading" })
    setGasB({ key, status: "loading" })
    setOpsDiffOnly(false)
    setOpsKind("all")
    setShowMatchedCalls(false)
    setCallKind("all")
    setCallQuery("")

    const params = `a=${encodeURIComponent(idA)}&b=${encodeURIComponent(idB)}`
    const single = (id: string) => `traceId=${encodeURIComponent(id)}`

    await Promise.all([
      fetchAnalysis<CompareResult>(`/api/trace-compare?${params}`).then((r) => {
        if (r.ok) setOps({ key, status: "done", data: r.data })
        else setOps({ key, status: "error", error: r.error, httpStatus: r.status })
      }),
      fetchAnalysis<CallCompareAnalysis>(`/api/analysis/compare-calls?${params}`).then((r) => {
        if (r.ok) setCalls({ key, status: "done", data: r.data })
        else setCalls({ key, status: "error", error: r.error, httpStatus: r.status })
      }),
      fetchAnalysis<StateCompareAnalysis>(`/api/analysis/compare-state?${params}`).then((r) => {
        if (r.ok) setState({ key, status: "done", data: r.data })
        else setState({ key, status: "error", error: r.error, httpStatus: r.status })
      }),
      fetchAnalysis<GasAnalysis>(`/api/analysis/gas?${single(idA)}&top=20`).then((r) => {
        if (r.ok) setGasA({ key, status: "done", data: r.data })
        else setGasA({ key, status: "error", error: r.error, httpStatus: r.status })
      }),
      fetchAnalysis<GasAnalysis>(`/api/analysis/gas?${single(idB)}&top=20`).then((r) => {
        if (r.ok) setGasB({ key, status: "done", data: r.data })
        else setGasB({ key, status: "error", error: r.error, httpStatus: r.status })
      }),
    ])
    setRunning(false)
  }, [])

  useEffect(() => {
    if (!idsLoaded || !a || !b || a === b) return
    const urlA = searchParams.get("a")
    const urlB = searchParams.get("b")
    if (urlA === a && urlB === b && runKey === "") {
      queueMicrotask(() => {
        void loadAll(a, b)
      })
    }
  }, [idsLoaded, a, b, searchParams, runKey, loadAll])

  const handleCompare = (event: React.FormEvent) => {
    event.preventDefault()
    void loadAll(a, b)
  }

  const opsResultData = ops.key === runKey ? ops.data : undefined
  const callsData = calls.key === runKey ? calls.data : undefined
  const stateData = state.key === runKey ? state.data : undefined
  const gasAData = gasA.key === runKey ? gasA.data : undefined
  const gasBData = gasB.key === runKey ? gasB.data : undefined

  const opsRows = useMemo(() => {
    if (!opsResultData) return []
    return (opsResultData.ops.rows ?? []).filter((row) => {
      if (opsDiffOnly && row.kind === "same") return false
      if (opsKind !== "all" && row.kind !== opsKind) return false
      return true
    })
  }, [opsResultData, opsDiffOnly, opsKind])

  const visibleOpsRows = opsRows.slice(0, 500)

  const callRows = useMemo(() => {
    if (!callsData) return []
    return filterCallRows(callsData.rows ?? [], {
      differencesOnly: !showMatchedCalls,
      query: callQuery,
      kind: callKind === "all" ? "" : callKind,
    })
  }, [callsData, showMatchedCalls, callQuery, callKind])

  const stateRealms = stateData ? Array.from(new Set(stateData.deltas.map((delta) => delta.realm))).sort() : []
  const gasComparison = gasAData && gasBData ? compareGasReports(gasAData, gasBData) : null

  const firstDiffIndex = opsResultData?.ops.rows.findIndex((row) => row.kind !== "same") ?? -1
  const jumpToFirstDiff = () => {
    if (firstDiffIndex < 0) return
    setOpsDiffOnly(true)
    setOpsKind("all")
    opsResult.current?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  return (
    <div className="flex min-h-screen w-full flex-col overflow-x-hidden">
      <header className="sticky top-0 z-10 border-b border-border bg-card">
        <div className="container mx-auto max-w-full px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="ghost" size="sm" asChild>
              <Link href="/" className="gap-2 hover:bg-secondary">
                <ArrowLeft className="h-4 w-4" />
                Back
              </Link>
            </Button>
            <h1 className="font-mono text-lg font-semibold sm:text-xl">Compare runs</h1>
            <span className="hidden rounded border border-border bg-secondary px-2 py-0.5 font-mono text-[11px] text-muted-foreground md:inline">
              recorded traces, Go engine
            </span>
          </div>
          {runKey !== "" && (
            <nav aria-label="Comparison sections" className="mt-3 flex flex-wrap gap-2 text-xs">
              <a href="#summary" className="rounded border border-border bg-secondary px-2 py-1 text-muted-foreground hover:text-foreground">Summary</a>
              <a href="#operations" className="rounded border border-border bg-secondary px-2 py-1 text-muted-foreground hover:text-foreground">Operations</a>
              <a href="#calls" className="rounded border border-border bg-secondary px-2 py-1 text-muted-foreground hover:text-foreground">Calls</a>
              <a href="#state" className="rounded border border-border bg-secondary px-2 py-1 text-muted-foreground hover:text-foreground">State</a>
              <a href="#gas" className="rounded border border-border bg-secondary px-2 py-1 text-muted-foreground hover:text-foreground">Gas</a>
            </nav>
          )}
        </div>
      </header>

      <main className="container mx-auto w-full max-w-full flex-1 space-y-6 px-4 py-6 sm:py-8">
        <form onSubmit={handleCompare} className="flex flex-wrap items-end gap-4">
          <label className="min-w-[10rem] flex-1 text-sm sm:flex-none">
            <span className="block pb-1 text-xs text-muted-foreground">Run A</span>
            <select
              value={a}
              onChange={(event) => setA(event.target.value)}
              className="block w-full rounded-md border border-border bg-secondary px-3 py-2 font-mono text-sm"
            >
              {ids.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-[10rem] flex-1 text-sm sm:flex-none">
            <span className="block pb-1 text-xs text-muted-foreground">Run B</span>
            <select
              value={b}
              onChange={(event) => setB(event.target.value)}
              className="block w-full rounded-md border border-border bg-secondary px-3 py-2 font-mono text-sm"
            >
              {ids.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" disabled={!a || !b || a === b || running} aria-label={running ? "Comparing traces" : undefined}>
            {running ? <Loader2 className="h-4 w-4 animate-spin" /> : "Compare"}
          </Button>
          <span className="text-xs text-muted-foreground">trace ids come from the local trace folder</span>
        </form>

        {idsLoaded && ids.length < 2 && (
          <p className="text-sm text-muted-foreground">
            Two or more recorded runs are needed. Run <span className="font-mono">gnolens -ops</span> twice with different
            trace ids.
          </p>
        )}

        {runKey !== "" && (
          <>
            <section id="summary" className="scroll-mt-24 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold">Summary</h2>
                <span className="break-all font-mono text-xs text-muted-foreground">
                  <Link href={`/trace/${encodeURIComponent(a)}?tab=overview`} className="text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200">{a}</Link>
                  {" ↔ "}
                  <Link href={`/trace/${encodeURIComponent(b)}?tab=overview`} className="text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200">{b}</Link>
                </span>
              </div>
              <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
                <Metric
                  label="Operation rows"
                  value={
                    opsResultData
                      ? opsResultData.ops.firstDivergence < 0
                        ? "identical"
                        : `first diff #${opsResultData.ops.firstDivergence}`
                      : ops.status === "error"
                        ? "error"
                        : "..."
                  }
                  hint={
                    opsResultData
                      ? `${opsResultData.ops.stepsA} vs ${opsResultData.ops.stepsB} ops · ${opsResultData.ops.changed} changed, ${opsResultData.ops.removed} removed, ${opsResultData.ops.inserted} inserted`
                      : undefined
                  }
                />
                <Metric
                  label="Function calls"
                  value={callsData ? `${callsData.callsA} vs ${callsData.callsB}` : calls.status === "error" ? "error" : "..."}
                  hint={callsData ? `${callsData.changed} changed, ${callsData.removed} removed, ${callsData.inserted} only in B` : undefined}
                />
                <Metric
                  label="State values"
                  value={stateData ? `${stateData.differs} differ` : state.status === "error" ? "error" : "..."}
                  hint={stateData ? `${stateData.onlyInA} only in A, ${stateData.onlyInB} only in B, ${stateData.same} same` : undefined}
                />
                <Metric
                  label="Gas delta (B - A)"
                  value={
                    gasComparison?.comparable
                      ? `${(gasComparison.totalDelta ?? 0) >= 0 ? "+" : ""}${gasComparison.totalDelta ?? 0}`
                      : gasAData || gasBData || gasA.status === "error" || gasB.status === "error"
                        ? "not comparable"
                        : "..."
                  }
                  hint={
                    gasComparison?.comparable
                      ? `Measured: ${gasAData?.totalGas ?? 0} → ${gasBData?.totalGas ?? 0}`
                      : gasComparison
                        ? "At least one run is unmetered"
                        : undefined
                  }
                />
              </div>
              {opsResultData && opsResultData.ops.stepsA === opsResultData.ops.stepsB && opsResultData.ops.changed === 0 && opsResultData.ops.inserted === 0 && opsResultData.ops.removed === 0 && !opsResultData.ops.digestOnly && (
                <InfoBlock>The two operation records are identical in this comparison. State and call sections can still show differences.</InfoBlock>
              )}
            </section>

            <section id="operations" ref={opsResult} className="scroll-mt-24 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">Operations</h2>
                {opsResultData && firstDiffIndex >= 0 && (
                  <button type="button" onClick={jumpToFirstDiff} className="inline-flex items-center gap-1.5 rounded border border-border bg-secondary px-2.5 py-1 text-xs hover:bg-secondary/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                    Jump to first difference <ArrowRight className="h-3 w-3" />
                  </button>
                )}
              </div>
              {ops.key === runKey && ops.status === "loading" && <LoadingBlock label="Comparing operation records..." />}
              {ops.key === runKey && ops.status === "error" && ops.error && <AnalysisErrorPanel error={ops.error} status={ops.httpStatus} />}
              {opsResultData && (
                <>
                  <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
                    <Metric label="Aligned identical" value={opsResultData.ops.same} />
                    <Metric label="Changed" value={opsResultData.ops.changed} />
                    <Metric label="Only in A / only in B" value={`${opsResultData.ops.removed} / ${opsResultData.ops.inserted}`} />
                    <Metric label="First divergence" value={opsResultData.ops.firstDivergence < 0 ? "none" : opsResultData.ops.firstDivergence} />
                  </div>

                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {opsResultData.ops.stepsA} operations in A, {opsResultData.ops.stepsB} in B.{" "}
                    {opsResultData.ops.gasComparable
                      ? "Both runs are metered, so operation gas differences count."
                      : "At least one run has no gas meter, so gas is not compared in the operation rows."}{" "}
                    {opsResultData.note}
                  </p>

                  {opsResultData.ops.digestOnly && (
                    <InfoBlock tone="amber">
                      Both recordings are longer than the row-alignment limit, so the engine compared a whole-sequence digest
                      instead of a row-by-row alignment. Counts and the first divergence are exact; the row table is not
                      available for this pair. This is a digest-only comparison, not an exact row diff.
                    </InfoBlock>
                  )}

                  {opsResultData.ops.strategy === "windowed" && (
                    <InfoBlock tone="amber">
                      Exact operation difference is unavailable for this pair: the sequences are too large for a full exact
                      table, so the engine used bounded-window realignment. Rows are aligned by resynchronising inside a
                      bounded window; this is not an exact longest-common-subsequence diff, and a local edit can shift rows
                      around the edit.
                    </InfoBlock>
                  )}

                  {opsResultData.ops.firstChange && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
                      <div className="font-semibold">First changed operation</div>
                      <div className="mt-1 break-all font-mono text-xs">
                        {opsResultData.ops.firstChange.a.op} at {opsResultData.ops.firstChange.a.file}:
                        {opsResultData.ops.firstChange.a.line} → {opsResultData.ops.firstChange.b.op} at{" "}
                        {opsResultData.ops.firstChange.b.file}:{opsResultData.ops.firstChange.b.line} (
                        {opsResultData.ops.firstChange.fields.join(", ")})
                      </div>
                    </div>
                  )}

                  {!opsResultData.ops.digestOnly && (
                    <>
                      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-3 text-xs">
                        <label className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={opsDiffOnly}
                            onChange={(event) => setOpsDiffOnly(event.target.checked)}
                            className="h-4 w-4 rounded border-border bg-secondary accent-primary"
                          />
                          Show only differences
                        </label>
                        <label className="flex items-center gap-2">
                          <span className="text-muted-foreground">Row kind</span>
                          <select
                            value={opsKind}
                            onChange={(event) => setOpsKind(event.target.value as "all" | CompareRow["kind"])}
                            className="rounded border border-border bg-secondary px-2 py-1 font-mono text-xs"
                          >
                            <option value="all">All kinds</option>
                            <option value="changed">changed</option>
                            <option value="removed">only in A</option>
                            <option value="inserted">only in B</option>
                            <option value="same">same</option>
                          </select>
                        </label>
                        <span className="text-muted-foreground">
                          Showing {visibleOpsRows.length} of {opsRows.length} matching rows ({opsResultData.ops.rows.length} returned by the engine)
                        </span>
                      </div>
                      <div className="overflow-hidden rounded-lg border border-border bg-card">
                        <div className="overflow-x-auto">
                          <div className="min-w-[40rem]">
                            <div className="grid grid-cols-[3.5rem_1fr_1fr] bg-secondary text-xs text-muted-foreground">
                              <div className="px-2 py-2">#</div>
                              <div className="min-w-0 px-2 py-2 break-all">
                                A · <Link className="underline" href={`/trace/${encodeURIComponent(opsResultData.ops.a)}?tab=overview`}>{opsResultData.ops.a}</Link>
                              </div>
                              <div className="min-w-0 px-2 py-2 break-all">
                                B · <Link className="underline" href={`/trace/${encodeURIComponent(opsResultData.ops.b)}?tab=overview`}>{opsResultData.ops.b}</Link>
                              </div>
                            </div>
                            <div className="max-h-[32rem] overflow-y-auto">
                              {visibleOpsRows.length === 0 ? (
                                <div className="px-3 py-4 text-xs text-muted-foreground">No operation rows match the current filter.</div>
                              ) : (
                                visibleOpsRows.map((row, index) => (
                                  <div key={`${row.index}-${index}`} className={`grid grid-cols-[3.5rem_1fr_1fr] border-t border-border/50 ${ROW_STYLE[row.kind]}`}>
                                    <div className="px-2 py-1 font-mono text-xs text-muted-foreground">
                                      {row.index}
                                      <div className="text-[10px]">{row.kind === "same" ? "same" : row.kind === "inserted" ? "only in B" : row.kind === "removed" ? "only in A" : "changed"}</div>
                                    </div>
                                    <StepCell step={row.a} traceId={opsResultData.ops.a} />
                                    <StepCell step={row.b} traceId={opsResultData.ops.b} />
                                  </div>
                                ))
                              )}
                            </div>
                          </div>
                        </div>
                        {(opsResultData.ops.truncated || opsRows.length > visibleOpsRows.length) && (
                          <div className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
                            Showing {visibleOpsRows.length} of {opsRows.length} filtered rows from {opsResultData.ops.rows.length} returned rows
                            {opsResultData.ops.truncated ? " (engine row cap reached)" : ""}.
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </>
              )}
            </section>

            <section id="calls" className="scroll-mt-24 space-y-3">
              <h2 className="text-lg font-semibold">Function calls</h2>
              {calls.key === runKey && calls.status === "loading" && <LoadingBlock label="Comparing function calls..." />}
              {calls.key === runKey && calls.status === "error" && calls.error && <AnalysisErrorPanel error={calls.error} status={calls.httpStatus} />}
              {callsData && (
                <>
                  <div className="grid gap-3 grid-cols-2 lg:grid-cols-5">
                    <Metric label="Entries A / B" value={`${callsData.callsA} / ${callsData.callsB}`} />
                    <Metric label="Same" value={callsData.same} />
                    <Metric label="Changed" value={callsData.changed} />
                    <Metric label="Only in A / B" value={`${callsData.removed} / ${callsData.inserted}`} />
                    <Metric label="Strategy" value={callsData.strategy} hint={callsData.truncated ? "Row cap reached" : callsData.strategy === "exact" ? "Exact alignment" : "Bounded alignment"} />
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Only function entries are aligned, by function name. A matched pair shows &quot;changed&quot; when realm, depth,
                    caller, source location, cross-realm flag or native flag differs. {callsData.note}
                  </p>
                  {callsData.strategy === "too-large" && (
                    <InfoBlock tone="amber">
                      The call record is too large to align, so only counts are available. No row-by-row call difference is
                      invented.
                    </InfoBlock>
                  )}
                  {callsData.rows.length > 0 && (
                    <>
                      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-3 text-xs">
                        <label className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={showMatchedCalls}
                            onChange={(event) => setShowMatchedCalls(event.target.checked)}
                            className="h-4 w-4 rounded border-border bg-secondary accent-primary"
                          />
                          Show matching calls
                        </label>
                        <label className="flex items-center gap-2">
                          <span className="text-muted-foreground">Kind</span>
                          <select value={callKind} onChange={(event) => setCallKind(event.target.value)} className="rounded border border-border bg-secondary px-2 py-1 font-mono text-xs">
                            <option value="all">All kinds</option>
                            <option value="changed">changed</option>
                            <option value="removed">only in A</option>
                            <option value="inserted">only in B</option>
                            <option value="same">same</option>
                          </select>
                        </label>
                        <label className="min-w-[10rem] flex-1">
                          <span className="relative block">
                            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                            <input
                              type="search"
                              value={callQuery}
                              onChange={(event) => setCallQuery(event.target.value)}
                              placeholder="Filter by function, realm or file"
                              aria-label="Filter calls"
                              className="w-full rounded border border-border bg-secondary py-1.5 pl-7 pr-2 font-mono text-xs"
                            />
                          </span>
                        </label>
                        <span className="text-muted-foreground">
                          Showing {Math.min(callRows.length, 400)} of {callRows.length} rows
                        </span>
                      </div>
                      <div className="overflow-hidden rounded-lg border border-border bg-card">
                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[48rem] text-left text-xs font-mono">
                            <thead className="bg-secondary text-muted-foreground">
                              <tr>
                                <th scope="col" className="px-2 py-2">#</th>
                                <th scope="col" className="px-2 py-2">kind</th>
                                <th scope="col" className="px-2 py-2">A · {callsData.traceA}</th>
                                <th scope="col" className="px-2 py-2">B · {callsData.traceB}</th>
                                <th scope="col" className="px-2 py-2">changed fields</th>
                              </tr>
                            </thead>
                            <tbody>
                              {callRows.length === 0 ? (
                                <tr>
                                  <td colSpan={5} className="px-3 py-4 text-muted-foreground">
                                    No call rows match the current filter.
                                  </td>
                                </tr>
                              ) : (
                                callRows.slice(0, 400).map((row, index) => (
                                  <tr key={`${row.index}-${index}`} className={`border-t border-border/50 align-top ${row.kind === "same" ? "" : row.kind === "changed" ? "bg-amber-500/10" : row.kind === "inserted" ? "bg-emerald-500/10" : "bg-rose-500/10"}`}>
                                    <td className="px-2 py-1.5 text-muted-foreground">{row.index}</td>
                                    <td className="px-2 py-1.5">{callRowLabel(row.kind)}</td>
                                    <td className="min-w-0 px-2 py-1.5">
                                      {row.a ? (
                                        <div style={{ paddingLeft: `${Math.min(row.a.depth, 8) * 0.6}rem` }}>
                                          <span className="text-foreground">{row.a.function}</span>
                                          {row.a.native && <span className="ml-1 text-[10px] text-muted-foreground">[native]</span>}
                                          {row.a.crossRealm && <span className="ml-1 text-[10px] text-sky-300">[cross-realm]</span>}
                                          <div className="break-all text-[11px] text-muted-foreground">{row.a.realm ?? "(unknown realm)"}</div>
                                          <div className="flex flex-wrap gap-2 text-[11px] text-muted-foreground">
                                            {row.a.file && (
                                              <Link href={`/trace/${encodeURIComponent(callsData.traceA)}?file=${encodeURIComponent(row.a.file)}&line=${row.a.line ?? 1}`} className="text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200">
                                                {row.a.file}:{row.a.line ?? "?"}
                                              </Link>
                                            )}
                                            <span>depth {row.a.depth}</span>
                                            {row.a.callerFunction && <span>caller {row.a.callerFunction}</span>}
                                          </div>
                                        </div>
                                      ) : (
                                        <span className="text-muted-foreground">—</span>
                                      )}
                                    </td>
                                    <td className="min-w-0 px-2 py-1.5">
                                      {row.b ? (
                                        <div style={{ paddingLeft: `${Math.min(row.b.depth, 8) * 0.6}rem` }}>
                                          <span className="text-foreground">{row.b.function}</span>
                                          {row.b.native && <span className="ml-1 text-[10px] text-muted-foreground">[native]</span>}
                                          {row.b.crossRealm && <span className="ml-1 text-[10px] text-sky-300">[cross-realm]</span>}
                                          <div className="break-all text-[11px] text-muted-foreground">{row.b.realm ?? "(unknown realm)"}</div>
                                          <div className="flex flex-wrap gap-2 text-[11px] text-muted-foreground">
                                            {row.b.file && (
                                              <Link href={`/trace/${encodeURIComponent(callsData.traceB)}?file=${encodeURIComponent(row.b.file)}&line=${row.b.line ?? 1}`} className="text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200">
                                                {row.b.file}:{row.b.line ?? "?"}
                                              </Link>
                                            )}
                                            <span>depth {row.b.depth}</span>
                                            {row.b.callerFunction && <span>caller {row.b.callerFunction}</span>}
                                          </div>
                                        </div>
                                      ) : (
                                        <span className="text-muted-foreground">—</span>
                                      )}
                                    </td>
                                    <td className="px-2 py-1.5 text-muted-foreground break-words">{row.fields?.join(", ") ?? "—"}</td>
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </div>
                        <div className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
                          Rows show call depth indentation from each side&apos;s recorded frame stack.
                          {callsData.truncated ? " The engine row cap was reached; later rows are omitted." : ""}
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}
            </section>

            <section id="state" className="scroll-mt-24 space-y-3">
              <h2 className="text-lg font-semibold">State changes</h2>
              {state.key === runKey && state.status === "loading" && <LoadingBlock label="Comparing state diffs..." />}
              {state.key === runKey && state.status === "error" && state.error && <AnalysisErrorPanel error={state.error} status={state.httpStatus} />}
              {stateData && (
                <>
                  <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
                    <Metric label="Values differing" value={stateData.differs} />
                    <Metric label="Only in A / only in B" value={`${stateData.onlyInA} / ${stateData.onlyInB}`} />
                    <Metric label="Identical changes" value={stateData.same} />
                    <Metric label="Realms compared" value={stateData.realms.length} />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {stateData.note}. A value that changed the same way in both runs is counted as same and not listed.
                  </p>
                  {stateData.deltas.length === 0 ? (
                    <EmptyBlock>Both runs changed the same state, or neither changed any.</EmptyBlock>
                  ) : (
                    <div className="space-y-3">
                      {stateRealms.map((realm) => (
                        <Panel key={realm} title={realm}>
                          <div className="overflow-x-auto">
                            <table className="w-full min-w-[46rem] text-left text-xs font-mono">
                              <thead className="bg-secondary/40 text-muted-foreground">
                                <tr>
                                  <th scope="col" className="px-3 py-2">name</th>
                                  <th scope="col" className="px-3 py-2">kind</th>
                                  <th scope="col" className="px-3 py-2">A before → after</th>
                                  <th scope="col" className="px-3 py-2">B before → after</th>
                                </tr>
                              </thead>
                              <tbody>
                                {stateData.deltas.filter((delta) => delta.realm === realm).map((delta) => (
                                  <tr key={`${realm}-${delta.name}`} className="border-t border-border/50 align-top">
                                    <td className="px-3 py-1.5">{delta.name}</td>
                                    <td className="px-3 py-1.5"><Pill tone={delta.kind === "differs" ? "amber" : delta.kind === "only-in-a" ? "red" : "green"}>{delta.kind}</Pill></td>
                                    <td className="max-w-[16rem] whitespace-pre-wrap break-all px-3 py-1.5 text-muted-foreground">{delta.beforeA ?? "—"} → {delta.afterA ?? "—"}</td>
                                    <td className="max-w-[16rem] whitespace-pre-wrap break-all px-3 py-1.5 text-muted-foreground">{delta.beforeB ?? "—"} → {delta.afterB ?? "—"}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </Panel>
                      ))}
                    </div>
                  )}
                </>
              )}
            </section>

            <section id="gas" className="scroll-mt-24 space-y-3">
              <h2 className="text-lg font-semibold">Gas</h2>
              {(gasA.key === runKey && gasA.status === "loading") || (gasB.key === runKey && gasB.status === "loading") ? (
                <LoadingBlock label="Loading gas reports..." />
              ) : null}
              {gasA.key === runKey && gasA.status === "error" && gasA.error && (
                <AnalysisErrorPanel error={gasA.error} status={gasA.httpStatus} />
              )}
              {gasB.key === runKey && gasB.status === "error" && gasB.error && (
                <AnalysisErrorPanel error={gasB.error} status={gasB.httpStatus} />
              )}
              {gasAData && gasBData && gasComparison && (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <Pill tone={gasAData.metered ? "green" : "amber"}>A: {gasAData.metered ? "metered" : "unmetered"}</Pill>
                    <Pill tone={gasBData.metered ? "green" : "amber"}>B: {gasBData.metered ? "metered" : "unmetered"}</Pill>
                  </div>
                  <InfoBlock tone={gasComparison.comparable ? "neutral" : "amber"}>{gasComparison.reason}</InfoBlock>
                  <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
                    <Metric label="Total gas A" value={gasAData.metered ? gasAData.totalGas.toLocaleString("en-US") : "—"} hint={gasAData.metered ? `${gasAData.opCount} operations` : "No meter readings"} />
                    <Metric label="Total gas B" value={gasBData.metered ? gasBData.totalGas.toLocaleString("en-US") : "—"} hint={gasBData.metered ? `${gasBData.opCount} operations` : "No meter readings"} />
                    <Metric label="Total delta (B - A)" value={gasComparison.comparable ? `${(gasComparison.totalDelta ?? 0) >= 0 ? "+" : ""}${(gasComparison.totalDelta ?? 0).toLocaleString("en-US")}` : "—"} hint={gasComparison.comparable ? "Metered delta" : "Not computed: an unmetered side"} />
                    <Metric label="Attributed delta (B - A)" value={gasComparison.comparable ? `${(gasComparison.attributedDelta ?? 0) >= 0 ? "+" : ""}${(gasComparison.attributedDelta ?? 0).toLocaleString("en-US")}` : "—"} hint={gasComparison.comparable ? "Operation gas deltas" : "Not computed: an unmetered side"} />
                  </div>
                  {gasComparison.comparable && (
                    <>
                      {gasComparison.realmDeltas.length > 0 && (
                        <Panel title="Gas by realm delta" subtitle="Measured totals from both Go gas reports, ordered by size of change.">
                          <div className="overflow-x-auto">
                            <table className="w-full min-w-[34rem] text-left text-xs font-mono">
                              <thead className="bg-secondary/40 text-muted-foreground">
                                <tr>
                                  <th scope="col" className="px-3 py-2">realm</th>
                                  <th scope="col" className="px-3 py-2 text-right">A</th>
                                  <th scope="col" className="px-3 py-2 text-right">B</th>
                                  <th scope="col" className="px-3 py-2 text-right">delta</th>
                                </tr>
                              </thead>
                              <tbody>
                                {gasComparison.realmDeltas.map((row) => (
                                  <tr key={row.realm} className="border-t border-border/50">
                                    <td className="px-3 py-1.5 break-all">{row.realm}</td>
                                    <td className="px-3 py-1.5 text-right">{row.gasA.toLocaleString("en-US")}</td>
                                    <td className="px-3 py-1.5 text-right">{row.gasB.toLocaleString("en-US")}</td>
                                    <td className={`px-3 py-1.5 text-right ${row.delta > 0 ? "text-rose-300" : row.delta < 0 ? "text-emerald-300" : "text-muted-foreground"}`}>
                                      {row.delta >= 0 ? "+" : ""}{row.delta.toLocaleString("en-US")}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </Panel>
                      )}
                      {gasComparison.functionDeltas.length > 0 && (
                        <Panel title="Gas by function delta" subtitle="Largest absolute change first. A function row aggregates every recorded call of that function.">
                          <div className="max-h-80 overflow-auto">
                            <table className="w-full min-w-[40rem] text-left text-xs font-mono">
                              <thead className="bg-secondary/40 text-muted-foreground">
                                <tr>
                                  <th scope="col" className="px-3 py-2">function</th>
                                  <th scope="col" className="px-3 py-2">realm</th>
                                  <th scope="col" className="px-3 py-2 text-right">A</th>
                                  <th scope="col" className="px-3 py-2 text-right">B</th>
                                  <th scope="col" className="px-3 py-2 text-right">delta</th>
                                </tr>
                              </thead>
                              <tbody>
                                {gasComparison.functionDeltas.slice(0, 80).map((row) => (
                                  <tr key={row.key} className="border-t border-border/50">
                                    <td className="px-3 py-1.5">{row.function || "(top level)"}</td>
                                    <td className="max-w-[16rem] break-all px-3 py-1.5 text-muted-foreground">{row.realm || "(unknown realm)"}</td>
                                    <td className="px-3 py-1.5 text-right">{row.gasA.toLocaleString("en-US")}</td>
                                    <td className="px-3 py-1.5 text-right">{row.gasB.toLocaleString("en-US")}</td>
                                    <td className={`px-3 py-1.5 text-right ${row.delta > 0 ? "text-rose-300" : row.delta < 0 ? "text-emerald-300" : "text-muted-foreground"}`}>
                                      {row.delta >= 0 ? "+" : ""}{row.delta.toLocaleString("en-US")}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </Panel>
                      )}
                    </>
                  )}
                  <div className="flex flex-wrap gap-4 text-xs">
                    <Link href={`/trace/${encodeURIComponent(a)}?tab=gas`} className="text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200">
                      Open gas profiler for {a}
                    </Link>
                    <Link href={`/trace/${encodeURIComponent(b)}?tab=gas`} className="text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200">
                      Open gas profiler for {b}
                    </Link>
                  </div>
                </>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  )
}
