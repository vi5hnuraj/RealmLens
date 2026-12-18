import type React from 'react'

export type BadgeTone = 'green' | 'amber' | 'red' | 'muted' | 'blue' | 'violet'

const TONE_CLASS: Record<BadgeTone, string> = {
  green: 'bg-accent/15 text-accent border-accent/30',
  amber: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  red: 'bg-destructive/15 text-destructive border-destructive/30',
  muted: 'bg-secondary text-muted-foreground border-border',
  blue: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  violet: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
}

export function ToneBadge({
  tone,
  children,
  className,
}: {
  tone: BadgeTone
  children: React.ReactNode
  className?: string
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium ${TONE_CLASS[tone]} ${className ?? ''}`}
    >
      {children}
    </span>
  )
}

export function resultTone(result: string): BadgeTone {
  if (result === 'exact') return 'green'
  if (result === 'partial') return 'amber'
  if (result === 'different') return 'red'
  if (result === 'not-comparable') return 'violet'
  return 'muted'
}

export function sourceTone(status: string): BadgeTone {
  if (
    status === 'verified-execution-time' ||
    status === 'verified-transaction-height' ||
    status === 'verified-prior-height' ||
    status === 'verified-current'
  ) {
    return 'green'
  }
  if (status === 'mismatch') return 'red'
  if (status === 'local-only' || status === 'unverified' || status === 'local-capture') return 'amber'
  return 'muted'
}

export function readinessTone(status: string): BadgeTone {
  if (status === 'reproduction-ready') return 'green'
  if (status === 'unsupported-transaction-type' || status === 'incompatible-execution-context') return 'red'
  if (status === 'missing-arguments' || status === 'missing-source') return 'amber'
  return 'muted'
}

export function reconstructionTone(status: string): BadgeTone {
  if (status === 'completed' || status === 'success') return 'green'
  if (status === 'failed' || status === 'out-of-gas') return 'red'
  if (status === 'execution-failed') return 'amber'
  if (status === 'running' || status === 'queued') return 'blue'
  return 'muted'
}

export function humanize(value: string | null | undefined): string {
  if (!value) return 'unavailable'
  return value.replace(/_/g, ' ').replace(/-/g, ' ')
}
