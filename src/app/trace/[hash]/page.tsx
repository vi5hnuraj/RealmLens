"use client"

import type React from "react"
import { useEffect, useState } from "react"
import Link from "next/link"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Cpu,
  Database,
  GitCompare,
  LayoutDashboard,
  Loader2,
  Network,
  Search,
  Shield,
  Stethoscope,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { TraceTree } from "@/components/trace-tree"
import { OpSteps } from "@/components/op-steps"
import { RealmGraph } from "@/components/realm-graph"
import { CallRecord } from "@/components/call-record"
import { ValueTree } from "@/components/value-tree"
import { CodeViewer } from "@/components/code-viewer"
import { GasProfiler } from "@/components/analysis/gas-profiler"
import { StateInspector } from "@/components/analysis/state-inspector"
import { SecurityDashboard } from "@/components/analysis/security-dashboard"
import { DiagnosisPanel } from "@/components/analysis/diagnosis-panel"
import { TraceComparePanel } from "@/components/analysis/trace-compare-panel"
import { Metric, Panel, Pill } from "@/components/analysis/shared"
import { buildCallGraph, countInvocations } from "@/lib/gno/call-graph"
import type { TraceBundle, TraceFile } from "@/types/trace"
import { programLabelOf, programPathOf } from "@/lib/gno/trace-format"

type TraceTab = "overview" | "execution" | "gas" | "state" | "calls" | "compare" | "security" | "diagnosis"

const TABS: Array<{ id: TraceTab; label: string; short: string; icon: React.ReactNode }> = [
  { id: "overview", label: "Overview", short: "Summary, integrity and quick links", icon: <LayoutDashboard className="h-3.5 w-3.5" /> },
  { id: "execution", label: "Execution", short: "Trace tree, call record and VM operations", icon: <Cpu className="h-3.5 w-3.5" /> },
  { id: "gas", label: "Gas Profiler", short: "Metered gas by realm, function and operation", icon: <Activity className="h-3.5 w-3.5" /> },
  { id: "state", label: "State Inspector", short: "Before/after values and call-boundary changes", icon: <Database className="h-3.5 w-3.5" /> },
  { id: "calls", label: "Call Graph", short: "Cross-realm call edges and function invocations", icon: <Network className="h-3.5 w-3.5" /> },
  { id: "compare", label: "Comparison", short: "Compare with another recorded run", icon: <GitCompare className="h-3.5 w-3.5" /> },
  { id: "security", label: "Security", short: "Confirmed trace observations and heuristic patterns", icon: <Shield className="h-3.5 w-3.5" /> },
  { id: "diagnosis", label: "Diagnosis", short: "Failure diagnosis, evidence and recommendations", icon: <Stethoscope className="h-3.5 w-3.5" /> },
]

function isTraceTab(value: string): value is TraceTab {
  return TABS.some((tab) => tab.id === value)
}

/**
 * Local VM trace workspace.
 *
 *   - Base data comes from a local gnolens run. No RPC node provides this.
 *   - Analysis tabs call /api/analysis/* and render the Go engine's report.
 *     When the Go engine is not available (for example a hosted build), the
 *     analysis tabs show an explicit unavailable state instead of a fake view.
 *   - The tree is a local VM trace; it must not look like an RPC result.
 */
export default function TracePage() {
  const params = useParams()
  const router = useRouter()
  const hash = params.hash as string
  const searchParams = useSearchParams()
  const focusFile = searchParams.get("file") ?? ""
  const focusLine = Number(searchParams.get("line") ?? "0")
  const rawTab = searchParams.get("tab") ?? "overview"
  const tab: TraceTab = isTraceTab(rawTab) ? rawTab : "overview"

  const [request, setRequest] = useState<{ key: string; bundle: TraceBundle | null } | null>(null)
  const [isStateOpen, setIsStateOpen] = useState(false)
  const [isOpsOpen, setIsOpsOpen] = useState(false)
  const [isCallsOpen, setIsCallsOpen] = useState(false)

  useEffect(() => {
    let cancelled = false

    fetch(`/api/trace/${encodeURIComponent(hash)}`)
      .then((response) => response.json())
      .then((body: TraceBundle) => {
        if (!cancelled) setRequest({ key: hash, bundle: body })
      })
      .catch(() => {
        if (!cancelled) setRequest({ key: hash, bundle: null })
      })

    return () => {
      cancelled = true
    }
  }, [hash])

  const loading = request?.key !== hash
  const bundle = request?.key === hash ? request.bundle : null

  const handleSearch = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const next = String(new FormData(event.currentTarget).get("traceId") ?? "").trim()
    if (next && next !== hash) router.push(`/trace/${encodeURIComponent(next)}`)
  }

  const files = bundle?.files ?? []
  const groups = new Map<number, TraceFile[]>()
  for (const file of files) {
    const list = groups.get(file.instructionNumber) ?? []
    list.push(file)
    groups.set(file.instructionNumber, list)
  }
  const instructions = Array.from(groups.entries()).sort((a, b) => a[0] - b[0])
  const opCount = bundle?.opLogs.reduce((sum, log) => sum + log.steps.length, 0) ?? 0
  const callEntries = bundle?.callEvents.filter((event) => event.kind === "enter") ?? []
  const stateChangeCount = bundle?.stateDiffs.reduce((sum, diff) => sum + diff.changes.length, 0) ?? 0
  const tabHref = (id: TraceTab) => `/trace/${encodeURIComponent(hash)}?tab=${id}`
  const focusSource =
    focusFile !== "" && focusLine > 0 ? (
      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="bg-secondary px-4 py-2 text-xs text-muted-foreground">Source from the comparison: {focusFile}:{focusLine}</div>
        <CodeViewer traceId={hash} file={focusFile} line={focusLine} depth={0} />
      </div>
    ) : null

  return (
    <div className="flex min-h-screen w-full flex-col overflow-x-hidden">
      <header className="sticky top-0 z-20 border-b border-border bg-card">
        <div className="container mx-auto max-w-full px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => router.push("/")} className="gap-2 hover:bg-secondary">
              <ArrowLeft className="h-4 w-4" />
              Back
            </Button>
            <h1 className="font-mono text-lg font-semibold sm:text-xl">RealmLens Trace</h1>
            {bundle?.runMeta?.localReproduction ? (
              <span className="rounded border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-mono text-[11px] text-sky-300">
                LOCAL REPRODUCTION
              </span>
            ) : (
              <span className="hidden rounded border border-border bg-secondary px-2 py-0.5 font-mono text-[11px] text-muted-foreground md:inline">
                local GnoVM recording
              </span>
            )}
            {bundle?.runMeta?.txHash && (
              <Link
                href={`/transaction/${encodeURIComponent(bundle.runMeta.txHash)}?network=${encodeURIComponent(bundle.runMeta.network ?? 'mainnet')}&tab=reconstruction`}
                className="text-xs text-primary hover:underline"
              >
                Back to transaction
              </Link>
            )}
          </div>
          <form onSubmit={handleSearch} className="mt-3">
            <div className="relative max-w-2xl">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                key={hash}
                type="text"
                name="traceId"
                defaultValue={hash}
                aria-label="Search another trace id"
                placeholder="Search another trace id..."
                className="bg-secondary pl-10 font-mono"
              />
            </div>
          </form>
          {!loading && files.length > 0 && (
            <nav aria-label="Trace sections" className="mt-3 flex gap-1 overflow-x-auto pb-1">
              {TABS.map((item) => {
                const active = item.id === tab
                return (
                  <Link
                    key={item.id}
                    href={tabHref(item.id)}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                      active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                    }`}
                  >
                    {item.icon}
                    {item.label}
                  </Link>
                )
              })}
            </nav>
          )}
        </div>
      </header>

      <main className="container mx-auto w-full max-w-full flex-1 px-4 py-6 sm:py-8">
        {loading ? (
          <div className="flex items-center justify-center py-20" role="status" aria-label="Loading trace">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        ) : files.length === 0 ? (
          <div className="space-y-4 py-20 text-center">
            <div className="text-6xl">🔍</div>
            <h2 className="text-2xl font-bold">No Trace Found</h2>
            <p className="text-muted-foreground">
              No trace files found for id: <span className="font-mono break-all">{hash}</span>
            </p>
            <p className="mx-auto max-w-xl text-sm text-muted-foreground">
              Traces are produced by <span className="font-mono">gnolens</span> inside a local GnoVM run. They are not
              available from a Gno RPC node. Run{" "}
              <span className="font-mono">gnolens -pkg ./myrealm -pkgpath gno.land/r/... -tx {hash}</span> first.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-2xl font-bold">Execution Trace</h2>
                <Pill tone={bundle?.runMeta?.metered ? "green" : "amber"}>
                  {bundle?.runMeta ? (bundle.runMeta.metered ? "metered" : "unmetered") : "no run metadata"}
                </Pill>
                {bundle?.runMeta?.localReproduction && <Pill tone="blue">LOCAL REPRODUCTION</Pill>}
                {bundle?.runMeta?.outOfGas && <Pill tone="red">out of gas</Pill>}
                {bundle?.errorData && <Pill tone="red">failure dump present</Pill>}
              </div>
              <p className="break-all font-mono text-sm text-muted-foreground">{hash}</p>
              <p className="text-xs text-muted-foreground">
                Captured from a local GnoVM run. File, line and function come from the VM&apos;s own frames. Logs and errors
                use the trace node format.
              </p>
            </div>

            {tab === "overview" && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <Metric label="Trace files" value={files.length} hint={`${instructions.length} instruction section${instructions.length === 1 ? "" : "s"}`} />
                  <Metric label="Function calls" value={callEntries.length} hint={bundle && bundle.callEvents.length === 0 ? "No call record in this trace" : "Function entries from the VM frame stack"} />
                  <Metric label="VM operations" value={opCount} hint={opCount === 0 ? "No operation record in this trace" : "Recorded by the debugger hook"} />
                  <Metric label="State values changed" value={stateChangeCount} hint={bundle && bundle.stateDiffs.length === 0 ? "No state diff in this trace" : `Across ${bundle?.stateDiffs.length ?? 0} package diff${(bundle?.stateDiffs.length ?? 0) === 1 ? "" : "s"}`} />
                </div>

                {bundle?.runMeta && (
                  <div className="space-y-2 rounded-lg border border-border bg-card px-4 py-3 text-xs text-muted-foreground">
                    <div>
                      {bundle.runMeta.metered
                        ? `Gas: metered run, ${bundle.runMeta.gasUsed} gas used${bundle.runMeta.gasLimit > 0 ? ` of a ${bundle.runMeta.gasLimit} limit` : ""}${bundle.runMeta.outOfGas ? " (out of gas)" : ""}.`
                        : "Gas: unmetered run. No gas meter was installed, so zero readings are not a cost."}
                    </div>
                    {bundle.runMeta.localReproduction && (
                      <div className="space-y-1 rounded border border-sky-500/30 bg-sky-500/10 p-3 text-sky-100">
                        <div>
                          <span className="font-semibold">LOCAL REPRODUCTION.</span> Mode:{' '}
                          <span className="font-mono">{bundle.runMeta.executionMode ?? 'call'}</span> · source:{' '}
                          <span className="font-mono">{bundle.runMeta.source ?? 'local-reproduction'}</span> · historical
                          replay: <span className="font-mono">{String(bundle.runMeta.historicalReplay ?? false)}</span>
                        </div>
                        {(bundle.runMeta.assumptions?.length ?? 0) > 0 && (
                          <ul className="list-disc space-y-0.5 pl-5 text-[11px]">
                            {bundle.runMeta.assumptions!.map((item) => (
                              <li key={item} className="break-words">
                                {item}
                              </li>
                            ))}
                          </ul>
                        )}
                        {bundle.runMeta.txHash && (
                          <div className="flex flex-wrap gap-3 pt-1">
                            <Link
                              href={`/transaction/${encodeURIComponent(bundle.runMeta.txHash)}?network=${encodeURIComponent(bundle.runMeta.network ?? 'mainnet')}&tab=reconstruction`}
                              className="text-primary hover:underline"
                            >
                              Back to transaction reconstruction
                            </Link>
                            {bundle.runMeta.reconstructionId && (
                              <Link
                                href={`/debug?reconstruction=${encodeURIComponent(bundle.runMeta.reconstructionId)}`}
                                className="text-primary hover:underline"
                              >
                                Open reconstruction in debugger
                              </Link>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {bundle && bundle.integrity.manifest && (
                  <div className="text-xs text-muted-foreground">
                    Integrity: {bundle.integrity.verified} file{bundle.integrity.verified === 1 ? "" : "s"} match the manifest (format{" "}
                    {bundle.integrity.formatVersion})
                    {bundle.integrity.mismatched.length > 0 ? `, ${bundle.integrity.mismatched.length} do not` : ""}.
                  </div>
                )}

                {bundle && bundle.warnings.length > 0 && (
                  <div className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100">
                    {bundle.warnings.map((warning) => (
                      <div key={warning} className="break-words">
                        {warning}
                      </div>
                    ))}
                  </div>
                )}

                {focusSource}

                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {TABS.filter((item) => item.id !== "overview").map((item) => (
                    <Link
                      key={item.id}
                      href={tabHref(item.id)}
                      className="flex items-start gap-3 rounded-lg border border-border bg-card p-4 transition-colors hover:border-primary/60 hover:bg-secondary/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    >
                      <span className="mt-0.5 rounded border border-border bg-secondary p-1.5 text-primary">{item.icon}</span>
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold">{item.label}</span>
                        <span className="mt-0.5 block text-xs text-muted-foreground">{item.short}</span>
                      </span>
                    </Link>
                  ))}
                </div>

                <div className="rounded-lg border border-border bg-secondary/30 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
                  <span className="font-medium text-foreground">Data source: </span>
                  Everything on this page comes from recorded files for trace <span className="font-mono">{hash}</span>. The
                  Gas Profiler, State Inspector, Security and Diagnosis tabs call the local Go analysis engine and show its
                  evidence. Nothing is re-executed and nothing is fetched from a chain node.
                </div>
              </div>
            )}

            {tab === "execution" && (
              <div className="space-y-6">
                {focusSource}
                {instructions.map(([instruction, group]) => (
                  <div key={instruction} className="overflow-hidden rounded-lg border border-border bg-card">
                    <div className="border-b border-border bg-secondary px-4 py-3">
                      <div className="flex flex-wrap items-center gap-4">
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-muted-foreground">Instruction</span>
                          <span className="font-mono font-semibold">{instruction}</span>
                        </div>
                      </div>
                    </div>
                    <div className="p-4">
                      {group.map((file) => {
                        const path = programPathOf(file.program)
                        const label = programLabelOf(file.program)
                        return (
                          <div key={file.filename} className="mb-4 last:mb-0">
                            <div className="mb-1 break-all font-mono text-xs text-muted-foreground">
                              depth {file.depth}
                              {path ? <> · {path}</> : <> · {file.program}</>}
                            </div>
                            {file.nodes.map((node, index) => (
                              <TraceTree
                                key={index}
                                entry={node}
                                traceId={file.traceId}
                                depth={0}
                                programLabel={label}
                                isFirstInProgram={index === 0}
                                sectionRealm={path ?? undefined}
                              />
                            ))}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ))}

                {bundle && bundle.callEvents.length > 0 && (
                  <div>
                    <button
                      type="button"
                      aria-expanded={isCallsOpen}
                      onClick={() => setIsCallsOpen(!isCallsOpen)}
                      className="flex w-full items-center gap-2 rounded-lg border border-border bg-secondary px-4 py-3 text-left transition-colors hover:bg-secondary/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    >
                      {isCallsOpen ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                      <span className="font-mono font-semibold">Call record</span>
                      <span className="text-xs text-muted-foreground">
                        ({bundle.callEvents.length} entry and exit event{bundle.callEvents.length === 1 ? "" : "s"})
                      </span>
                    </button>
                    {isCallsOpen && (
                      <div className="mt-3">
                        <CallRecord events={bundle.callEvents} />
                      </div>
                    )}
                  </div>
                )}

                {bundle && bundle.opLogs.length > 0 && (
                  <div>
                    <button
                      type="button"
                      aria-expanded={isOpsOpen}
                      onClick={() => setIsOpsOpen(!isOpsOpen)}
                      className="flex w-full items-center gap-2 rounded-lg border border-border bg-secondary px-4 py-3 text-left transition-colors hover:bg-secondary/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    >
                      {isOpsOpen ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                      <span className="font-mono font-semibold">VM operation steps</span>
                      <span className="text-xs text-muted-foreground">({opCount} operations)</span>
                    </button>
                    {isOpsOpen && (
                      <div className="mt-3">
                        <OpSteps logs={bundle.opLogs} runMeta={bundle.runMeta} />
                      </div>
                    )}
                  </div>
                )}

                {bundle?.errorData && (
                  <div className="overflow-hidden rounded-lg border border-border bg-card">
                    <button
                      type="button"
                      aria-expanded={isStateOpen}
                      onClick={() => setIsStateOpen(!isStateOpen)}
                      className="flex w-full items-center gap-2 bg-secondary px-4 py-3 text-left transition-colors hover:bg-secondary/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    >
                      {isStateOpen ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                      <span className="font-mono font-semibold">Local Variable Dump</span>
                      <span className="text-xs text-muted-foreground">(frame at the panic, expandable composite values)</span>
                    </button>
                    {isStateOpen && (
                      <div className="p-3">
                        <ValueTree data={bundle.errorData} />
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {tab === "gas" && <GasProfiler key={hash} traceId={hash} />}

            {tab === "state" && <StateInspector key={hash} traceId={hash} errorData={bundle?.errorData} />}

            {tab === "calls" && (
              <div className="space-y-4">
                {bundle && (
                  <RealmGraph graph={buildCallGraph(files)} invocations={countInvocations(bundle.opLogs)} />
                )}
                {bundle && bundle.callEvents.length > 0 && (
                  <Panel
                    title="Call record"
                    subtitle={`${callEntries.length} function entries and ${bundle.callEvents.length - callEntries.length} exits, in VM execution order.`}
                  >
                    <div className="p-3">
                      <CallRecord events={bundle.callEvents} />
                    </div>
                  </Panel>
                )}
                {bundle && bundle.callEvents.length === 0 && (
                  <div className="flex items-start gap-2 rounded-lg border border-border bg-card p-4 text-xs text-muted-foreground">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    This trace has no call record. The realm graph above comes from the recorded trace tree; no call stack is
                    drawn from guesses.
                  </div>
                )}
              </div>
            )}

            {tab === "compare" && <TraceComparePanel traceId={hash} />}

            {tab === "security" && <SecurityDashboard key={hash} traceId={hash} />}

            {tab === "diagnosis" && <DiagnosisPanel key={hash} traceId={hash} />}

          </div>
        )}
      </main>
    </div>
  )
}
