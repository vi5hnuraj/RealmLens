'use client'

import type React from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  Bug,
  Cpu,
  ExternalLink,
  GitCompare,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { GnoTransaction } from '@/types/gno'
import type {
  ReconstructionMessageReadiness,
  ReconstructionReadinessResponse,
  ReconstructionRecord,
} from '@/types/transaction-intelligence'
import {
  ToneBadge,
  humanize,
  readinessTone,
  reconstructionTone,
  sourceTone,
} from './badges'

function CheckList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null
  return (
    <div>
      <h4 className="text-xs font-semibold text-muted-foreground">{title}</h4>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
        {items.map((item) => (
          <li key={item} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function ReconstructionPanel({
  readiness,
  loading,
  error,
  onRetry,
  selectedMessage,
  onSelectMessage,
  activeRecord,
  starting,
  runError,
  onRun,
  onViewComparison,
}: {
  hash: string
  network: string
  tx: GnoTransaction | null
  readiness: ReconstructionReadinessResponse | null
  loading: boolean
  error: string | null
  onRetry: () => void
  selectedMessage: number
  onSelectMessage: (index: number) => void
  activeRecord: ReconstructionRecord | null
  starting: boolean
  runError: string | null
  onRun: (index: number) => void
  onViewComparison: () => void
}) {
  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading reconstruction readiness...
      </div>
    )
  }
  if (error) {
    return (
      <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4" role="alert">
        <div className="font-semibold text-destructive">Reconstruction readiness unavailable</div>
        <p className="text-sm text-muted-foreground">{error}</p>
        <Button variant="outline" size="sm" onClick={onRetry} className="gap-2">
          <RefreshCw className="h-3.5 w-3.5" /> Retry
        </Button>
      </div>
    )
  }
  if (!readiness) return null

  const entry: ReconstructionMessageReadiness | null =
    readiness.messages.find((item) => item.messageIndex === selectedMessage) ?? null
  const busy =
    starting ||
    activeRecord?.status === 'queued' ||
    activeRecord?.status === 'running'
  const blockedReason = !entry
    ? 'No message is available to reproduce.'
    : !entry.canRun
      ? entry.reason ?? 'This message is not supported for local reconstruction.'
      : !readiness.localEngine.available
        ? readiness.localEngine.reason ?? 'Local reconstruction engine is unavailable.'
        : null

  return (
    <div className="space-y-4" data-testid="reconstruction-panel">
      <div className="rounded-lg border border-border bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Cpu className="h-4 w-4" /> Local GnoVM reconstruction
            </h2>
            <p className="mt-1 max-w-3xl text-xs text-muted-foreground">
              Supported <span className="font-mono">m_call</span> messages run the real local GnoVM in call mode. Every
              execution here is a <strong>LOCAL REPRODUCTION</strong> from fixture state, not a historical replay.
              Missing historical state is never filled with invented evidence.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {readiness.localEngine.available ? (
              <ToneBadge tone="green">local engine available</ToneBadge>
            ) : (
              <ToneBadge tone="red">local engine unavailable</ToneBadge>
            )}
            <ToneBadge tone="muted">execution: local child</ToneBadge>
          </div>
        </div>
        {!readiness.localEngine.available && (
          <div className="rounded border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
            {readiness.localEngine.reason ?? 'Local reconstruction is unavailable in this environment.'}
          </div>
        )}
        {readiness.warnings.length > 0 && (
          <div className="space-y-1 rounded border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
            {readiness.warnings.map((warning) => (
              <div key={warning} className="flex gap-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{warning}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <section className="rounded-lg border border-border bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h3 className="text-sm font-semibold">Message readiness</h3>
          {readiness.messages.length > 1 && (
            <span className="text-[11px] text-muted-foreground">
              Only the selected message is reproduced; earlier messages are not replayed.
            </span>
          )}
        </div>

        {readiness.messages.length === 0 ? (
          <p className="text-xs text-muted-foreground">This transaction has no decoded messages.</p>
        ) : (
          <>
            {readiness.messages.length > 1 && (
              <label className="block text-xs text-muted-foreground">
                Select message
                <select
                  aria-label="Select message for reconstruction"
                  value={selectedMessage}
                  onChange={(event) => onSelectMessage(Number(event.target.value))}
                  className="mt-1 w-full rounded-md border border-border bg-secondary px-3 py-2 font-mono text-xs text-foreground sm:max-w-md"
                >
                  {readiness.messages.map((item) => (
                    <option key={item.messageIndex} value={item.messageIndex}>
                      #{item.messageIndex} · {item.kind} · {item.target.realmPath ?? 'no package'}.
                      {item.target.functionName ?? ''} · {humanize(item.status)}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {entry && (
              <div className="space-y-3 rounded border border-border bg-secondary/20 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs">message #{entry.messageIndex}</span>
                  <ToneBadge tone={readinessTone(entry.status)}>{humanize(entry.status)}</ToneBadge>
                  {entry.reasonCode && (
                    <span className="font-mono text-[11px] text-muted-foreground">{entry.reasonCode}</span>
                  )}
                </div>
                {!entry.canRun && (
                  <div className="rounded border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                    <div className="font-semibold">Not runnable locally</div>
                    <p className="mt-1">{entry.reason}</p>
                    {entry.missing.length > 0 && (
                      <p className="mt-1 text-muted-foreground">Missing: {entry.missing.join(', ')}</p>
                    )}
                  </div>
                )}
                {entry.canRun && entry.reasonCode === 'multiple-messages-select-one' && (
                  <p className="text-xs text-muted-foreground">{entry.reason}</p>
                )}

                <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                  <div className="rounded border border-border bg-background/40 p-2">
                    <dt className="text-muted-foreground">Target</dt>
                    <dd className="mt-1 font-mono break-all">
                      {entry.target.realmPath ?? 'unavailable'}.{entry.target.functionName ?? 'unavailable'}
                    </dd>
                  </div>
                  <div className="rounded border border-border bg-background/40 p-2">
                    <dt className="text-muted-foreground">Sender (decoded tx, signature not verified)</dt>
                    <dd className="mt-1 font-mono break-all">{entry.target.sender ?? 'unavailable'}</dd>
                  </div>
                  <div className="rounded border border-border bg-background/40 p-2">
                    <dt className="text-muted-foreground">Decoded args</dt>
                    <dd className="mt-1 font-mono break-all">
                      {entry.target.args === null
                        ? 'unavailable'
                        : entry.target.args.length === 0
                          ? 'none'
                          : entry.target.args.map((arg, index) => (
                              <div key={index}>
                                [{index}] {arg.length > 200 ? `${arg.slice(0, 200)}…` : arg}
                              </div>
                            ))}
                    </dd>
                  </div>
                  <div className="rounded border border-border bg-background/40 p-2">
                    <dt className="text-muted-foreground">Attached coins</dt>
                    <dd className="mt-1 font-mono break-all">
                      {entry.target.coins.length === 0
                        ? 'none'
                        : entry.target.coins.map((coin) => `${coin.amount}${coin.denom}`).join(', ')}
                    </dd>
                  </div>
                </dl>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    onClick={() => onRun(entry.messageIndex)}
                    disabled={!entry.canRun || !readiness.localEngine.available || busy}
                    className="gap-2"
                  >
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                    {busy ? 'Running local reproduction...' : 'Run local reproduction'}
                  </Button>
                  <span className="text-[11px] text-muted-foreground">
                    LOCAL ONLY · loopback control · child process has no network listener
                  </span>
                </div>
                {blockedReason && (
                  <p className="text-xs text-muted-foreground" data-testid="run-blocked-reason">
                    {blockedReason}
                  </p>
                )}
                {runError && (
                  <div role="alert" className="rounded border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                    {runError}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>

      <section className="rounded-lg border border-border bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <ShieldAlert className="h-4 w-4" /> Historical state availability
          </h3>
          <ToneBadge
            tone={
              readiness.historicalState.overall === 'available'
                ? 'green'
                : readiness.historicalState.overall === 'partial'
                  ? 'amber'
                  : 'red'
            }
          >
            {humanize(readiness.historicalState.overall)}
          </ToneBadge>
        </div>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {readiness.historicalState.checks.map((check) => (
            <div key={check.dimension} className="rounded border border-border bg-secondary/20 p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono">{check.dimension}</span>
                <ToneBadge
                  tone={
                    check.status === 'available'
                      ? 'green'
                      : check.status === 'partial'
                        ? 'amber'
                        : 'muted'
                  }
                >
                  {check.status}
                </ToneBadge>
              </div>
              <p className="mt-1 text-muted-foreground">{check.detail}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-lg border border-border bg-card p-4 space-y-3">
        <h3 className="text-sm font-semibold">Reconstruction assumptions</h3>
        <CheckList title="Before any run" items={entry?.assumptions ?? readiness.assumptions} />
      </section>

      {activeRecord && (
        <section className="rounded-lg border border-primary/30 bg-card p-4 space-y-3" data-testid="reconstruction-record">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                Reconstruction record
                <ToneBadge tone="blue">LOCAL REPRODUCTION</ToneBadge>
              </h3>
              <p className="mt-1 font-mono text-[11px] break-all text-muted-foreground">
                id: {activeRecord.reconstructionId}
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <ToneBadge tone={reconstructionTone(activeRecord.status)}>{activeRecord.status}</ToneBadge>
              <ToneBadge tone={reconstructionTone(activeRecord.resultStatus)}>
                result: {humanize(activeRecord.resultStatus)}
              </ToneBadge>
            </div>
          </div>

          <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
            <div className="rounded border border-border bg-secondary/20 p-2">
              <dt className="text-muted-foreground">Source / replay</dt>
              <dd className="mt-1 font-mono">
                {activeRecord.source} · historicalReplay: {String(activeRecord.historicalReplay)}
              </dd>
            </div>
            <div className="rounded border border-border bg-secondary/20 p-2">
              <dt className="text-muted-foreground">Execution mode</dt>
              <dd className="mt-1 font-mono">{activeRecord.executionMode}</dd>
            </div>
            <div className="rounded border border-border bg-secondary/20 p-2">
              <dt className="text-muted-foreground">Message / trace</dt>
              <dd className="mt-1 font-mono break-all">
                #{activeRecord.messageIndex} · {activeRecord.traceId ?? 'no trace id'}
              </dd>
            </div>
            <div className="rounded border border-border bg-secondary/20 p-2">
              <dt className="text-muted-foreground">Gas (local meter)</dt>
              <dd className="mt-1 font-mono">
                {activeRecord.metered
                  ? `${activeRecord.gasUsed ?? 'unavailable'} used of ${activeRecord.gasLimit ?? 'unavailable'} limit`
                  : 'not metered'}
                {activeRecord.outOfGas ? ' (out of gas)' : ''}
              </dd>
            </div>
            <div className="rounded border border-border bg-secondary/20 p-2">
              <dt className="text-muted-foreground">Timing</dt>
              <dd className="mt-1 font-mono">
                {activeRecord.durationMs === null ? 'in progress' : `${activeRecord.durationMs} ms`}
              </dd>
            </div>
            <div className="rounded border border-border bg-secondary/20 p-2">
              <dt className="text-muted-foreground">Limits</dt>
              <dd className="mt-1 font-mono">
                steps {activeRecord.limits.maxSteps} · gas {activeRecord.limits.gasLimit} · timeout{' '}
                {activeRecord.limits.timeoutMs} ms
              </dd>
            </div>
          </dl>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded border border-border bg-secondary/20 p-3 text-xs">
              <h4 className="font-semibold text-muted-foreground">Recorded local inputs</h4>
              <dl className="mt-2 space-y-1">
                <div className="font-mono break-all">
                  {activeRecord.inputs.package}.{activeRecord.inputs.function}
                </div>
                <div>
                  caller:{' '}
                  <span className="font-mono break-all">{activeRecord.inputs.caller}</span>{' '}
                  <ToneBadge tone="amber">{activeRecord.inputs.callerVerification}</ToneBadge>
                </div>
                <div>args: {activeRecord.inputs.args.length ? activeRecord.inputs.args.join(', ') : 'none'}</div>
                <div>
                  coins:{' '}
                  {activeRecord.inputs.coins.length
                    ? activeRecord.inputs.coins.map((coin) => `${coin.amount}${coin.denom}`).join(', ')
                    : 'none'}
                </div>
                <div>
                  block height: {activeRecord.inputs.blockHeight ?? 'test default'} · block time:{' '}
                  {activeRecord.inputs.blockTimestamp ?? 'test default'}
                </div>
              </dl>
            </div>
            <div className="rounded border border-border bg-secondary/20 p-3 text-xs">
              <h4 className="font-semibold text-muted-foreground">Source evidence used</h4>
              <div className="mt-2 space-y-1">
                <div>
                  <span className="font-mono break-all">{activeRecord.sourceEvidence.package || 'none'}</span>{' '}
                  <ToneBadge tone={sourceTone(activeRecord.sourceEvidence.verification)}>
                    {humanize(activeRecord.sourceEvidence.verification)}
                  </ToneBadge>
                </div>
                <div className="text-muted-foreground">
                  provenance: {activeRecord.sourceEvidence.provenance} · checked height:{' '}
                  {activeRecord.sourceEvidence.checkedHeight === null
                    ? 'n/a'
                    : activeRecord.sourceEvidence.checkedHeight}
                </div>
                {activeRecord.sourceEvidence.files.map((file) => (
                  <div key={file.file} className="rounded border border-border bg-background/40 p-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono break-all">{file.file}</span>
                      <ToneBadge tone={sourceTone(file.status)}>{humanize(file.status)}</ToneBadge>
                    </div>
                    <div className="mt-1 break-all text-[11px] text-muted-foreground">
                      local sha256: <span className="font-mono">{file.localSha256 ?? 'n/a'}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {activeRecord.error && (
            <div className="rounded border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
              <div className="font-semibold">Execution error / panic (local reproduction)</div>
              <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all">{activeRecord.error}</pre>
            </div>
          )}

          <CheckList title="Assumptions recorded for this run" items={activeRecord.assumptions} />

          {activeRecord.status === 'completed' && activeRecord.traceAvailable && activeRecord.traceId && (
            <div className="flex flex-wrap items-center gap-3 rounded border border-border bg-secondary/20 p-3 text-xs">
              <Link
                href={`/trace/${encodeURIComponent(activeRecord.traceId)}`}
                className="inline-flex items-center gap-1.5 text-primary hover:underline"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Open trace in Phase 3 analysis tabs
              </Link>
              <Button variant="outline" size="sm" onClick={onViewComparison} className="h-7 gap-1.5 px-2 text-xs">
                <GitCompare className="h-3.5 w-3.5" /> View comparison
              </Button>
            </div>
          )}
          {activeRecord.status === 'failed' && (
            <p className="text-xs text-muted-foreground">
              This attempt failed and produced no usable trace. The failure is recorded instead of being replaced with
              fabricated evidence.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <Link
              href={`/debug?reconstruction=${encodeURIComponent(activeRecord.reconstructionId)}`}
              className="inline-flex items-center gap-1.5 text-primary hover:underline"
            >
              <Bug className="h-3.5 w-3.5" /> Open this reconstruction context in the local debugger
            </Link>
            <span className="text-[11px] text-muted-foreground">
              Debugger opens the matching local fixture package; it does not expose the daemon beyond loopback.
            </span>
          </div>
        </section>
      )}

      {!activeRecord && (
        <div className="rounded-lg border border-border bg-card p-4 text-xs text-muted-foreground">
          No reconstruction has been run for this transaction yet. Run a supported message above after source readiness
          is green. The resulting trace, comparison, and debugger links will appear here automatically.
        </div>
      )}
    </div>
  )
}
