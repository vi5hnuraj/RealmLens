"use client"

import type React from "react"
import { useEffect, useState } from "react"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import { ArrowLeft, ChevronDown, ChevronRight, Loader2, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { TraceTree } from "@/components/trace-tree"
import { OpSteps } from "@/components/op-steps"
import { RealmGraph } from "@/components/realm-graph"
import { StateTimeline } from "@/components/state-timeline"
import { CallRecord } from "@/components/call-record"
import { ValueTree } from "@/components/value-tree"
import { CodeViewer } from "@/components/code-viewer"
import { buildCallGraph, countInvocations } from "@/lib/gno/call-graph"
import type { TraceBundle, TraceFile } from "@/types/trace"
import { programLabelOf, programPathOf } from "@/lib/gno/trace-format"

/**
 * Local VM trace view.
 *
 *   - Data comes from a local gnolens run. No RPC node provides this.
 *   - The page says so. The tree is a local VM trace; it must not look like
 *     an RPC result.
 *   - The error state dump is labelled as a variable dump of the failing frame.
 */
export default function TracePage() {
  const params = useParams()
  const router = useRouter()
  const hash = params.hash as string
  const searchParams = useSearchParams()
  const focusFile = searchParams.get("file") ?? ""
  const focusLine = Number(searchParams.get("line") ?? "0")

  const [request, setRequest] = useState<{ key: string; bundle: TraceBundle | null } | null>(null)
  const [searchId, setSearchId] = useState(hash)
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

  const handleSearch = (event: React.FormEvent) => {
    event.preventDefault()
    const next = searchId.trim()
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

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b border-border bg-card sticky top-0 z-10">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center gap-4">
            <Button variant="ghost" size="sm" onClick={() => router.push("/")} className="gap-2 hover:bg-secondary">
              <ArrowLeft className="h-4 w-4" />
              Back
            </Button>
            <h1 className="text-xl font-mono font-semibold">RealmLens Trace</h1>
          </div>
          <form onSubmit={handleSearch} className="mt-4">
            <div className="relative max-w-2xl">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                type="text"
                placeholder="Search another trace id..."
                value={searchId}
                onChange={(event) => setSearchId(event.target.value)}
                className="pl-10 font-mono bg-secondary border-border"
              />
            </div>
          </form>
        </div>
      </header>

      <main className="flex-1 container mx-auto px-4 py-8">
        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        ) : files.length === 0 ? (
          <div className="text-center py-20 space-y-4">
            <div className="text-6xl">🔍</div>
            <h2 className="text-2xl font-bold">No Trace Found</h2>
            <p className="text-muted-foreground">
              No trace files found for id: <span className="font-mono">{hash}</span>
            </p>
            <p className="text-sm text-muted-foreground max-w-xl mx-auto">
              Traces are produced by <span className="font-mono">gnolens</span> inside a local
              GnoVM run. They are not available from a Gno RPC node. Run{" "}
              <span className="font-mono">gnolens -pkg ./myrealm -pkgpath gno.land/r/... -tx {hash}</span>{" "}
              first.
            </p>
          </div>
        ) : (
          <div className="space-y-8">
            <div className="space-y-2">
              <h2 className="text-2xl font-bold">Execution Trace</h2>
              <p className="text-muted-foreground font-mono text-sm break-all">{hash}</p>
              <p className="text-xs text-muted-foreground">
                Captured from a local GnoVM run. File, line and function come from the VM&apos;s own
                frames. Logs and errors use the trace node format.
              </p>
            </div>

            {bundle && bundle.integrity.manifest && (
              <div className="text-xs text-muted-foreground">
                Integrity: {bundle.integrity.verified} file
                {bundle.integrity.verified === 1 ? "" : "s"} match the manifest
                (format {bundle.integrity.formatVersion})
                {bundle.integrity.mismatched.length > 0
                  ? `, ${bundle.integrity.mismatched.length} do not`
                  : ""}
                .
              </div>
            )}

            {bundle?.runMeta && (
              <div className="text-xs text-muted-foreground">
                {bundle.runMeta.metered
                  ? `Gas: metered run, ${bundle.runMeta.gasUsed} gas used${bundle.runMeta.gasLimit > 0 ? ` of a ${bundle.runMeta.gasLimit} limit` : ""}${bundle.runMeta.outOfGas ? " (out of gas)" : ""}.`
                  : "Gas: unmetered run. No gas meter was installed, so zero readings are not a cost."}
              </div>
            )}

            {bundle && bundle.warnings.length > 0 && (
              <div className="rounded-lg border border-border bg-secondary/40 p-3 text-xs text-muted-foreground space-y-1">
                {bundle.warnings.map((warning) => (
                  <div key={warning}>{warning}</div>
                ))}
              </div>
            )}

            {bundle && focusFile !== "" && focusLine > 0 && (
              <div className="rounded-lg border border-border bg-card overflow-hidden">
                <div className="bg-secondary px-4 py-2 text-xs text-muted-foreground">
                  Source from the comparison: {focusFile}:{focusLine}
                </div>
                <CodeViewer traceId={hash} file={focusFile} line={focusLine} depth={0} />
              </div>
            )}

            <div className="space-y-6">
              {instructions.map(([instruction, group]) => (
                <div key={instruction} className="border border-border rounded-lg overflow-hidden bg-card">
                  <div className="bg-secondary px-4 py-3 border-b border-border">
                    <div className="flex items-center gap-4 flex-wrap">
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
                          <div className="mb-1 text-xs text-muted-foreground font-mono">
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

              {bundle && (
                <RealmGraph
                  graph={buildCallGraph(files)}
                  invocations={countInvocations(bundle.opLogs)}
                />
              )}

              {bundle && bundle.stateDiffs.length > 0 && (
                <StateTimeline diffs={bundle.stateDiffs} />
              )}

              {bundle && bundle.callEvents.length > 0 && (
                <div>
                  <button
                    type="button"
                    aria-expanded={isCallsOpen}
                    onClick={() => setIsCallsOpen(!isCallsOpen)}
                    className="w-full rounded-lg border border-border bg-secondary px-4 py-3 text-left hover:bg-secondary/80 transition-colors flex items-center gap-2"
                  >
                    {isCallsOpen ? (
                      <ChevronDown className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                    )}
                    <span className="font-mono font-semibold">Call record</span>
                    <span className="text-xs text-muted-foreground">
                      ({bundle.callEvents.length} entry and exit event
                      {bundle.callEvents.length === 1 ? "" : "s"})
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
                    className="w-full rounded-lg border border-border bg-secondary px-4 py-3 text-left hover:bg-secondary/80 transition-colors flex items-center gap-2"
                  >
                    {isOpsOpen ? (
                      <ChevronDown className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                    )}
                    <span className="font-mono font-semibold">VM operation steps</span>
                    <span className="text-xs text-muted-foreground">
                      ({bundle.opLogs.reduce((sum, log) => sum + log.steps.length, 0)} operations)
                    </span>
                  </button>
                  {isOpsOpen && (
                    <div className="mt-3">
                      <OpSteps logs={bundle.opLogs} runMeta={bundle.runMeta} />
                    </div>
                  )}
                </div>
              )}

              {bundle?.errorData && (
                <div className="border border-border rounded-lg overflow-hidden bg-card">
                  <div
                    className="bg-secondary px-4 py-3 border-b border-border cursor-pointer hover:bg-secondary/80 transition-colors"
                    onClick={() => setIsStateOpen(!isStateOpen)}
                  >
                    <div className="flex items-center gap-2">
                      {isStateOpen ? (
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                      )}
                      <span className="font-mono font-semibold">Local Variable Dump</span>
                      <span className="text-xs text-muted-foreground">
                        (frame at the panic, expandable composite values)
                      </span>
                    </div>
                  </div>
                  {isStateOpen && (
                    <div className="p-3">
                      <ValueTree data={bundle.errorData} />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
