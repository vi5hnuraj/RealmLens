"use client"

import type React from "react"
import { useEffect, useState } from "react"
import { useParams, useRouter } from "next/navigation"
import { ArrowLeft, ChevronDown, ChevronRight, Loader2, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { TraceTree } from "@/components/trace-tree"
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

  const [request, setRequest] = useState<{ key: string; bundle: TraceBundle | null } | null>(null)
  const [searchId, setSearchId] = useState(hash)
  const [isStateOpen, setIsStateOpen] = useState(false)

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

            {bundle && bundle.warnings.length > 0 && (
              <div className="rounded-lg border border-border bg-secondary/40 p-3 text-xs text-muted-foreground space-y-1">
                {bundle.warnings.map((warning) => (
                  <div key={warning}>{warning}</div>
                ))}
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
                        (frame at the panic)
                      </span>
                    </div>
                  </div>
                  {isStateOpen && (
                    <pre className="p-3 text-xs leading-relaxed font-mono text-foreground overflow-x-auto whitespace-pre">
                      {JSON.stringify(bundle.errorData, null, 2)}
                    </pre>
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
