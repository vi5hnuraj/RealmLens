'use client'

import type React from 'react'
import Link from 'next/link'
import { AlertTriangle, GitCompare, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { TransactionComparison } from '@/types/comparison'
import { ToneBadge, humanize, resultTone } from './badges'

function previewValue(value: unknown): string {
  if (value === null || value === undefined) return 'unavailable'
  try {
    const text = JSON.stringify(value, null, 2)
    if (!text) return 'unavailable'
    return text.length > 3500 ? `${text.slice(0, 3500)}\n… (truncated for display)` : text
  } catch {
    return 'unavailable'
  }
}

export function ComparisonPanel({
  hash,
  network,
  comparison,
  loading,
  error,
  onReload,
}: {
  hash: string
  network: string
  comparison: TransactionComparison | null
  loading: boolean
  error: string | null
  onReload: () => void
}) {
  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading comparison evidence...
      </div>
    )
  }
  if (error) {
    return (
      <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4" role="alert">
        <div className="font-semibold text-destructive">Comparison unavailable</div>
        <p className="text-sm text-muted-foreground">{error}</p>
        <Button variant="outline" size="sm" onClick={onReload} className="gap-2">
          <RefreshCw className="h-3.5 w-3.5" /> Retry comparison
        </Button>
      </div>
    )
  }
  if (!comparison) return null

  return (
    <div className="space-y-4" data-testid="comparison-panel">
      <div className="rounded-lg border border-border bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <GitCompare className="h-4 w-4" /> Historical evidence vs local reproduction
            </h2>
            <p className="mt-1 max-w-3xl text-xs text-muted-foreground">
              Each dimension is compared independently. Local execution is a local reproduction, never a historical
              replay. Gas is never reported as exact.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {comparison.localAvailable ? (
              <ToneBadge tone="blue">LOCAL REPRODUCTION</ToneBadge>
            ) : (
              <ToneBadge tone="muted">no local trace</ToneBadge>
            )}
            <ToneBadge tone="muted">historical replay: false</ToneBadge>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {comparison.reconstructionId ? (
            <span>
              reconstruction:{' '}
              <span className="font-mono break-all" data-testid="comparison-reconstruction-id">
                {comparison.reconstructionId}
              </span>
            </span>
          ) : (
            <span>No reconstruction record resolved; comparison uses existing trace lookup only.</span>
          )}
          {comparison.traceId && (
            <>
              <span>·</span>
              <Link
                href={`/trace/${encodeURIComponent(comparison.traceId)}`}
                className="font-mono text-primary hover:underline break-all"
              >
                trace {comparison.traceId}
              </Link>
            </>
          )}
          <Button variant="ghost" size="sm" onClick={onReload} className="h-6 gap-1.5 px-2 text-[11px]">
            <RefreshCw className="h-3 w-3" /> Refresh
          </Button>
        </div>
        {comparison.reconstructionId && (
          <div className="flex flex-wrap gap-2 text-xs">
            <Link
              href={`/debug?reconstruction=${encodeURIComponent(comparison.reconstructionId)}`}
              className="text-primary hover:underline"
            >
              Open linked reconstruction in debugger
            </Link>
          </div>
        )}
      </div>

      {comparison.missingHistoricalState.length > 0 && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          <div className="mb-1 flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5" /> Missing historical state
          </div>
          <ul className="list-disc space-y-1 pl-5">
            {comparison.missingHistoricalState.map((item) => (
              <li key={item} className="break-all">
                {humanize(item)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {comparison.mismatches.length > 0 && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
          <div className="mb-1 font-semibold">Differences</div>
          <ul className="list-disc space-y-1 pl-5">
            {comparison.mismatches.map((item, index) => (
              <li key={`${item.dimension}-${index}`} className="break-all">
                <span className="font-mono">{item.dimension}</span>: {item.detail}
              </li>
            ))}
          </ul>
        </div>
      )}

      {comparison.warnings.length > 0 && (
        <div className="rounded-lg border border-border bg-secondary/30 p-3 text-xs text-muted-foreground">
          {comparison.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {comparison.items.map((item) => (
          <section key={item.dimension} className="rounded-lg border border-border bg-card p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold capitalize">{item.dimension}</h3>
              <ToneBadge tone={resultTone(item.result)}>{humanize(item.result)}</ToneBadge>
            </div>
            <p className="text-xs leading-relaxed text-foreground/90">{item.explanation}</p>
            <div className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
              <span>method: {item.method}</span>
              <span>· confidence: {item.confidence}</span>
            </div>
            {item.missing.length > 0 && (
              <div className="rounded border border-amber-500/25 bg-amber-500/10 p-2 text-[11px] text-amber-200">
                Missing: {item.missing.map(humanize).join(', ')}
              </div>
            )}
            {item.notes.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-[11px] text-muted-foreground">
                {item.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            )}
            <details className="rounded border border-border bg-secondary/20 p-2 text-xs">
              <summary className="cursor-pointer text-muted-foreground">Evidence and values</summary>
              <div className="mt-2 grid grid-cols-1 gap-2">
                <div>
                  <div className="mb-1 flex items-center gap-2 text-[11px] font-medium text-muted-foreground">
                    Historical <ToneBadge tone="muted">{item.historical.source}</ToneBadge>
                  </div>
                  <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-all rounded bg-background/60 p-2 text-[11px]">
                    {previewValue(item.historical.value)}
                  </pre>
                  {item.historical.evidence.map((evidence, index) => (
                    <p key={index} className="mt-1 text-[11px] text-muted-foreground break-all">
                      {evidence.type} · {evidence.ref} — {evidence.detail}
                    </p>
                  ))}
                </div>
                <div>
                  <div className="mb-1 flex items-center gap-2 text-[11px] font-medium text-muted-foreground">
                    Local <ToneBadge tone="blue">{item.local.source}</ToneBadge>
                  </div>
                  <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-all rounded bg-background/60 p-2 text-[11px]">
                    {previewValue(item.local.value)}
                  </pre>
                  {item.local.evidence.map((evidence, index) => (
                    <p key={index} className="mt-1 text-[11px] text-muted-foreground break-all">
                      {evidence.type} · {evidence.ref} — {evidence.detail}
                    </p>
                  ))}
                </div>
              </div>
            </details>
          </section>
        ))}
      </div>

      <p className="text-[11px] text-muted-foreground">
        Transaction <span className="font-mono break-all">{hash}</span> on {network}. Refresh this comparison after a
        new local reconstruction completes.
      </p>
    </div>
  )
}
