"use client"

import { useEffect, useMemo, useState } from 'react'
import { Search, ShieldAlert, ShieldCheck } from 'lucide-react'
import { CodeViewer } from '@/components/code-viewer'
import { AnalysisErrorPanel, EmptyBlock, InfoBlock, JsonExportButton, LoadingBlock, Metric, NotesList, Panel, Pill } from '@/components/analysis/shared'
import { fetchAnalysis, filterFindings, findingRealms, ruleInvestigation, splitFindings } from '@/lib/analysis/report'
import type { AnalysisError, SecurityAnalysis, SecurityFinding } from '@/types/analysis'

interface SourceTarget {
  file: string
  line: number
  realm?: string
  label: string
}

function severityTone(severity: string): 'amber' | 'blue' | 'neutral' {
  if (severity === 'warning') return 'amber'
  if (severity === 'info') return 'blue'
  return 'neutral'
}

function FindingCard({
  finding,
  onSource,
}: {
  finding: SecurityFinding
  onSource: (target: SourceTarget) => void
}) {
  const evidence = finding.evidence
  return (
    <article className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={severityTone(finding.severity)}>{finding.severity}</Pill>
        {finding.confidence === 'confirmed' ? (
          <Pill tone="green" title="Observed in the recorded run">
            confirmed trace observation
          </Pill>
        ) : (
          <Pill tone="amber" title="Static pattern; may be a false alarm">
            heuristic static pattern
          </Pill>
        )}
        <span className="font-mono text-[11px] text-muted-foreground">{finding.rule}</span>
      </div>
      <h4 className="text-sm font-semibold break-words">{finding.title}</h4>
      <p className="text-xs leading-relaxed text-foreground/90 break-words">{finding.message}</p>
      <dl className="grid gap-x-4 gap-y-1 rounded border border-border bg-secondary/30 p-3 text-xs font-mono sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="text-[10px] uppercase tracking-wide text-muted-foreground">realm</dt>
          <dd className="break-all">{evidence.realm || 'not recorded'}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[10px] uppercase tracking-wide text-muted-foreground">function</dt>
          <dd className="break-all">{evidence.function || 'not recorded'}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[10px] uppercase tracking-wide text-muted-foreground">source</dt>
          <dd className="break-all">
            {evidence.file ? (
              <button
                type="button"
                onClick={() => onSource({ file: evidence.file ?? '', line: evidence.line ?? 1, realm: evidence.realm, label: `${finding.rule} finding` })}
                className="text-left text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                {evidence.file}{evidence.line ? `:${evidence.line}` : ''}
              </button>
            ) : (
              'not recorded'
            )}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[10px] uppercase tracking-wide text-muted-foreground">sequence / operation</dt>
          <dd>{evidence.seq !== undefined && evidence.seq !== 0 ? `call event seq ${evidence.seq}` : 'not recorded'}</dd>
        </div>
      </dl>
      <div className="rounded border border-border/70 px-3 py-2 text-xs">
        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Suggested investigation (generic guidance, not a finding)</div>
        <p className="mt-1 leading-relaxed text-muted-foreground break-words">{ruleInvestigation(finding.rule)}</p>
      </div>
    </article>
  )
}

export function SecurityDashboard({ traceId }: { traceId: string }) {
  const [request, setRequest] = useState<{
    key: string
    data: SecurityAnalysis | null
    error: AnalysisError | null
    status: number
  } | null>(null)
  const [reload, setReload] = useState(0)
  const [query, setQuery] = useState('')
  const [realm, setRealm] = useState('')
  const [source, setSource] = useState<SourceTarget | null>(null)

  const key = `${traceId}:${reload}`
  useEffect(() => {
    const controller = new AbortController()
    fetchAnalysis<SecurityAnalysis>(`/api/analysis/security?traceId=${encodeURIComponent(traceId)}`, controller.signal)
      .then((result) => {
        setQuery('')
        setRealm('')
        setSource(null)
        if (result.ok) setRequest({ key, data: result.data, error: null, status: 200 })
        else setRequest({ key, data: null, error: result.error, status: result.status })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [traceId, key])

  const loading = request?.key !== key
  const data = request?.key === key ? request.data : null
  const error = request?.key === key ? request.error : null
  const status = request?.key === key ? request.status : 0

  const realms = useMemo(() => findingRealms(data?.findings ?? []), [data])
  const searched = useMemo(() => {
    if (!data) return []
    const lowered = query.trim().toLowerCase()
    const byRealm = filterFindings(data.findings, realm)
    if (!lowered) return byRealm
    return byRealm.filter((finding) =>
      [finding.rule, finding.title, finding.message, finding.severity, finding.evidence.realm ?? '', finding.evidence.function ?? '', finding.evidence.file ?? ''].some(
        (value) => value.toLowerCase().includes(lowered),
      ),
    )
  }, [data, query, realm])
  const split = useMemo(() => splitFindings(searched), [searched])

  if (loading) return <LoadingBlock label="Loading security analysis..." />
  if (error) return <AnalysisErrorPanel error={error} status={status} onRetry={() => setReload((v) => v + 1)} />
  if (!data) return <EmptyBlock>No security report was returned.</EmptyBlock>

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone="green">Confirmed: {data.counts.confirmed}</Pill>
          <Pill tone="amber">Heuristic: {data.counts.heuristic}</Pill>
          <span className="text-xs text-muted-foreground">
            {data.realmFilter ? `Source rules limited to ${data.realmFilter}` : 'All referenced realms checked'}
          </span>
        </div>
        <JsonExportButton filename={`realmlens-security-${traceId}.json`} data={data} />
      </div>

      <InfoBlock>
        <span className="font-medium text-foreground">How to read this: </span>
        Confirmed findings are facts recorded in this run (for example a cross-realm call). They are observations, not
        vulnerability verdicts. Heuristic findings come from static source patterns and can be false alarms. Severity and
        confidence are the values the Go engine recorded; this page does not change them.
      </InfoBlock>

      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <Metric label="Confirmed observations" value={data.counts.confirmed} hint="Observed in the recorded run" />
        <Metric label="Heuristic patterns" value={data.counts.heuristic} hint="Static source matches; may be false alarms" />
        <Metric label="Findings shown" value={searched.length} hint={`${data.findings.length} total before filter`} />
        <Metric label="Realms referenced" value={realms.length} hint={data.source ? 'Source rules use local .gno files' : undefined} />
      </div>

      <NotesList notes={data.notes} />

      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-3">
        <label className="min-w-[12rem] flex-1 text-xs">
          <span className="block pb-1 text-muted-foreground">Search rules, titles, messages, files</span>
          <span className="relative block">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="e.g. cross-realm, recursion, main.gno"
              className="w-full rounded border border-border bg-secondary py-1.5 pl-7 pr-2 font-mono text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            />
          </span>
        </label>
        <label className="text-xs">
          <span className="block pb-1 text-muted-foreground">Realm filter</span>
          <select value={realm} onChange={(event) => setRealm(event.target.value)} className="max-w-[20rem] rounded border border-border bg-secondary px-2 py-1.5 font-mono text-xs">
            <option value="">All realms</option>
            {realms.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
      </div>

      {source && (
        <Panel
          title={`Source · ${source.label}`}
          right={
            <button type="button" onClick={() => setSource(null)} className="rounded border border-border bg-secondary px-2 py-1 text-xs hover:bg-secondary/70">
              Close
            </button>
          }
        >
          <div className="p-4">
            <CodeViewer traceId={traceId} file={source.file} line={source.line} depth={0} realm={source.realm} />
          </div>
        </Panel>
      )}

      <Panel
        title="Confirmed trace observations"
        subtitle="Facts recorded by the VM during this run. 'Confirmed' means the run showed this, not that it is a vulnerability."
        right={<ShieldCheck className="h-4 w-4 text-emerald-300" />}
      >
        {split.confirmed.length === 0 ? (
          <div className="p-4 text-xs text-muted-foreground">No confirmed trace observation matches the current filter.</div>
        ) : (
          <div className="divide-y divide-border/60">
            {split.confirmed.map((finding, index) => (
              <FindingCard key={`${finding.rule}-${finding.evidence.seq ?? index}-${index}`} finding={finding} onSource={setSource} />
            ))}
          </div>
        )}
      </Panel>

      <Panel
        title="Heuristic static patterns"
        subtitle="Matches from the Gno AST of local source files. These are warnings to check, never confirmed vulnerabilities."
        right={<ShieldAlert className="h-4 w-4 text-amber-300" />}
      >
        {split.heuristic.length === 0 ? (
          <div className="p-4 text-xs text-muted-foreground">No heuristic finding matches the current filter.</div>
        ) : (
          <div className="divide-y divide-border/60">
            {split.heuristic.map((finding, index) => (
              <FindingCard key={`${finding.rule}-${finding.evidence.file ?? ''}-${finding.evidence.line ?? 0}-${index}`} finding={finding} onSource={setSource} />
            ))}
          </div>
        )}
      </Panel>
    </div>
  )
}
