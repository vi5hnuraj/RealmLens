"use client"

import type React from 'react'
import { AlertTriangle, Download, Loader2, RefreshCw } from 'lucide-react'
import type { AnalysisError } from '@/types/analysis'

export function Panel({
  title,
  subtitle,
  right,
  children,
  className = '',
}: {
  title?: string
  subtitle?: string
  right?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  return (
    <section className={`rounded-lg border border-border bg-card overflow-hidden ${className}`}>
      {(title || right) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0">
            {title && <h3 className="font-mono text-sm font-semibold break-words">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-xs text-muted-foreground break-words">{subtitle}</p>}
          </div>
          {right && <div className="flex flex-wrap items-center gap-2">{right}</div>}
        </div>
      )}
      {children}
    </section>
  )
}

export function Pill({
  tone = 'neutral',
  children,
  title,
}: {
  tone?: 'neutral' | 'green' | 'amber' | 'red' | 'blue' | 'violet'
  children: React.ReactNode
  title?: string
}) {
  const tones: Record<string, string> = {
    neutral: 'border-border bg-secondary text-muted-foreground',
    green: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    amber: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
    red: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
    blue: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
    violet: 'border-violet-500/40 bg-violet-500/10 text-violet-300',
  }
  return (
    <span
      title={title}
      className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide ${tones[tone]}`}
    >
      {children}
    </span>
  )
}

export function Metric({
  label,
  value,
  hint,
}: {
  label: string
  value: React.ReactNode
  hint?: string
}) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-card p-3">
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-1 break-words font-mono text-xl font-semibold">{value}</div>
      {hint && <div className="mt-1 text-[11px] text-muted-foreground break-words">{hint}</div>}
    </div>
  )
}

export function LoadingBlock({ label = 'Loading analysis...' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 py-10 text-sm text-muted-foreground" role="status">
      <Loader2 className="h-4 w-4 animate-spin" />
      {label}
    </div>
  )
}

export function EmptyBlock({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-border bg-card/50 px-4 py-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  )
}

export function InfoBlock({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: 'neutral' | 'amber' }) {
  const cls =
    tone === 'amber'
      ? 'border-amber-500/40 bg-amber-500/10 text-amber-100'
      : 'border-border bg-secondary/40 text-muted-foreground'
  return <div className={`rounded-lg border px-4 py-3 text-xs leading-relaxed break-words ${cls}`}>{children}</div>
}

/**
 * Error view for an analysis call. A hosted build without the Go engine gets
 * an explicit "unavailable" state instead of an empty or fake report.
 */
export function AnalysisErrorPanel({
  error,
  status,
  onRetry,
}: {
  error: AnalysisError
  status?: number
  onRetry?: () => void
}) {
  const missing = error.code === 'engine-missing' || status === 503
  const message = error.message ?? error.error
  return (
    <div
      className={`rounded-lg border p-4 text-sm ${missing ? 'border-amber-500/40 bg-amber-500/10' : 'border-rose-500/40 bg-rose-500/10'}`}
      role="alert"
    >
      <div className="flex flex-wrap items-center gap-2">
        <AlertTriangle className="h-4 w-4 text-amber-300" />
        <span className="font-semibold">{missing ? 'Analysis engine unavailable' : 'Analysis request failed'}</span>
        {error.code && <Pill tone="amber">{error.code}</Pill>}
        {status !== undefined && status > 0 && <span className="font-mono text-xs text-muted-foreground">HTTP {status}</span>}
      </div>
      <p className="mt-2 break-words text-xs leading-relaxed text-foreground/90">{message}</p>
      {missing && (
        <div className="mt-2 space-y-1 text-xs text-muted-foreground">
          <p>
            Analysis runs the local Go engine (<span className="font-mono">gnolens analyze</span>). Recorded traces and
            existing trace pages still work. This hosted build cannot run the engine, so analysis stays off until a
            local or separately deployed engine is connected.
          </p>
          <p>
            To run it locally: use <span className="font-mono">npm run dev</span> from the repository, or set{' '}
            <span className="font-mono">GNOLENS_BIN</span> to a built <span className="font-mono">gnolens</span> binary.
          </p>
        </div>
      )}
      {error.detail && (
        <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-background/60 p-2 text-[11px] text-muted-foreground">
          {error.detail}
        </pre>
      )}
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 inline-flex items-center gap-1.5 rounded border border-border bg-background/60 px-2.5 py-1 text-xs hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <RefreshCw className="h-3 w-3" /> Retry
        </button>
      )}
    </div>
  )
}

export function NotesList({ notes }: { notes?: string[] }) {
  if (!notes || notes.length === 0) return null
  return (
    <ul className="space-y-1 rounded-lg border border-border bg-secondary/30 px-3 py-2 text-[11px] text-muted-foreground">
      {notes.map((note, index) => (
        <li key={`${index}-${note}`} className="break-words">
          Note: {note}
        </li>
      ))}
    </ul>
  )
}

export function JsonExportButton({ filename, data }: { filename: string; data: unknown }) {
  const download = () => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    URL.revokeObjectURL(url)
  }
  return (
    <button
      type="button"
      onClick={download}
      className="inline-flex items-center gap-1.5 rounded border border-border bg-secondary px-2.5 py-1 text-xs text-foreground hover:bg-secondary/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    >
      <Download className="h-3.5 w-3.5" /> Export JSON
    </button>
  )
}

export function KindBadge({ kind }: { kind: string }) {
  const tone = kind === 'added' ? 'green' : kind === 'removed' ? 'red' : 'amber'
  return <Pill tone={tone}>{kind}</Pill>
}
