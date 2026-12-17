"use client"

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, GitCompare } from 'lucide-react'

/**
 * Comparison entry point inside a trace workspace. The full comparison runs
 * on /compare, which calls the same Go engine as the CLI and MCP tools.
 */
export function TraceComparePanel({ traceId }: { traceId: string }) {
  const [ids, setIds] = useState<string[]>([])
  const [other, setOther] = useState('')
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    let cancelled = false
    fetch('/api/traces')
      .then((response) => response.json())
      .then((body: { ids?: string[] }) => {
        if (cancelled) return
        const list = (body.ids ?? []).filter((id) => id !== traceId)
        setIds(list)
        if (list[0]) setOther(list[0])
      })
      .catch(() => {
        if (!cancelled) setLoadError('Could not list recorded trace ids.')
      })
    return () => {
      cancelled = true
    }
  }, [traceId])

  return (
    <section className="rounded-lg border border-border bg-card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <GitCompare className="h-4 w-4 text-muted-foreground" />
        <h3 className="font-mono text-sm font-semibold">Compare this run with another</h3>
      </div>
      <div className="space-y-4 p-4">
        <p className="text-xs leading-relaxed text-muted-foreground">
          The comparison view shows operation differences (exact, windowed or digest-only), function-call differences with
          caller hierarchy, state-diff differences and a gas delta. Every number comes from the Go comparison engine over
          recorded traces; nothing is re-run. Gas deltas appear only when both runs were metered.
        </p>
        {loadError && <p className="text-xs text-rose-300">{loadError}</p>}
        {!loadError && ids.length === 0 && (
          <p className="text-xs text-muted-foreground">
            No other recorded trace exists. Record a second run with <span className="font-mono">gnolens -ops</span> and a
            different <span className="font-mono">-tx</span> id, then reload this page.
          </p>
        )}
        {ids.length > 0 && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-[14rem] flex-1 text-xs">
              <span className="block pb-1 text-muted-foreground">Run B (this run is A)</span>
              <select
                value={other}
                onChange={(event) => setOther(event.target.value)}
                className="w-full rounded border border-border bg-secondary px-2 py-2 font-mono text-xs"
                aria-label="Select the other trace to compare"
              >
                {ids.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>
            <Link
              href={`/compare?a=${encodeURIComponent(traceId)}&b=${encodeURIComponent(other)}`}
              className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-2 text-xs font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              Open comparison <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        )}
        <div className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
          <div className="rounded border border-border bg-secondary/30 px-3 py-2">
            <span className="font-medium text-foreground">Operations</span>: aligned operation rows, first divergence, gas
            comparison.
          </div>
          <div className="rounded border border-border bg-secondary/30 px-3 py-2">
            <span className="font-medium text-foreground">Calls</span>: function entries aligned by name, with realm, caller and
            location changes. Matched calls can be shown.
          </div>
          <div className="rounded border border-border bg-secondary/30 px-3 py-2">
            <span className="font-medium text-foreground">State</span>: per-realm state-diff values only in A, only in B or
            differing.
          </div>
          <div className="rounded border border-border bg-secondary/30 px-3 py-2">
            <span className="font-medium text-foreground">Gas</span>: delta summary for two metered runs; an unmetered side is
            reported as not comparable.
          </div>
        </div>
      </div>
    </section>
  )
}
