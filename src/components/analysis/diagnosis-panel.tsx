"use client"

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { AlertOctagon, CheckCircle2, Info } from 'lucide-react'
import { CodeViewer } from '@/components/code-viewer'
import { AnalysisErrorPanel, EmptyBlock, InfoBlock, JsonExportButton, LoadingBlock, Metric, NotesList, Panel, Pill } from '@/components/analysis/shared'
import {
  evidenceGasText,
  evidenceLocation,
  failureLabel,
  fetchAnalysis,
  formatGas,
  groupEvidence,
} from '@/lib/analysis/report'
import type { AnalysisError, DiagnosisAnalysis, EvidenceRef, SuggestAnalysis, Suggestion } from '@/types/analysis'

interface SourceTarget {
  file: string
  line: number
  realm?: string
  label: string
}

function EvidenceItem({
  refItem,
  category,
  onSource,
}: {
  refItem: EvidenceRef
  category: 'observed' | 'heuristic' | 'meta'
  onSource: (target: SourceTarget) => void
}) {
  const label =
    category === 'observed' ? 'observed fact' : category === 'heuristic' ? 'heuristic warning' : 'analysis metadata'
  const tone = category === 'observed' ? 'green' : category === 'heuristic' ? 'amber' : 'neutral'
  const gasText = refItem.gas !== undefined ? evidenceGasText(refItem) : ''
  return (
    <li className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Pill tone={tone} title={label}>
          {label}
        </Pill>
        <Pill>{refItem.kind}</Pill>
        {refItem.confidence && <span className="font-mono text-[11px] text-muted-foreground">confidence: {refItem.confidence}</span>}
        {refItem.kind === 'gas-meta' && <Pill tone="amber">{refItem.gasMeasurement ?? 'unmetered'}</Pill>}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs">
        {refItem.operationIndex !== undefined && <span>operation #{refItem.operationIndex}</span>}
        {refItem.seq !== undefined && <span>seq {refItem.seq}</span>}
        {refItem.function && <span>{refItem.function}</span>}
        {refItem.realm && <span className="break-all text-muted-foreground">{refItem.realm}</span>}
        {refItem.rule && <span className="text-muted-foreground">{refItem.rule}</span>}
        {refItem.file ? (
          <button
            type="button"
            onClick={() => onSource({ file: refItem.file ?? '', line: refItem.line ?? 1, realm: refItem.realm, label: `${refItem.kind} evidence` })}
            className="text-left text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            {refItem.file}{refItem.line ? `:${refItem.line}` : ''}
          </button>
        ) : (
          <span className="text-muted-foreground">{evidenceLocation(refItem)}</span>
        )}
        {gasText && <span>{gasText}</span>}
      </div>
      {refItem.stateChange && (
        <div className="rounded border border-border bg-secondary/30 px-2 py-1.5 font-mono text-xs break-all">
          state change · <span className="text-muted-foreground">{refItem.stateChange.realm}.{refItem.stateChange.name}</span> ·{' '}
          {refItem.stateChange.before ?? '—'} → {refItem.stateChange.after ?? '—'} ({refItem.stateChange.kind})
        </div>
      )}
      {refItem.sourceLine && (
        <pre className="overflow-x-auto rounded border border-border bg-background/60 px-2 py-1.5 font-mono text-[11px] text-foreground">{refItem.sourceLine}</pre>
      )}
      {refItem.note && <p className="text-[11px] leading-relaxed text-muted-foreground break-words">{refItem.note}</p>}
    </li>
  )
}

function BasisItem({ refItem, onSource }: { refItem: EvidenceRef; onSource: (target: SourceTarget) => void }) {
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded border border-border bg-secondary/20 px-2 py-1.5 font-mono text-[11px]">
      <Pill tone="violet">{refItem.kind}</Pill>
      {refItem.operationIndex !== undefined && <span>op #{refItem.operationIndex}</span>}
      {refItem.seq !== undefined && <span>seq {refItem.seq}</span>}
      {refItem.function && <span>{refItem.function}</span>}
      {refItem.realm && <span className="break-all text-muted-foreground">{refItem.realm}</span>}
      {refItem.file && (
        <button
          type="button"
          onClick={() => onSource({ file: refItem.file ?? '', line: refItem.line ?? 1, realm: refItem.realm, label: 'suggestion basis' })}
          className="text-left text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200"
        >
          {refItem.file}{refItem.line ? `:${refItem.line}` : ''}
        </button>
      )}
      {refItem.gas !== undefined && <span>{formatGas(refItem.gas)} gas</span>}
      {refItem.stateChange && <span className="break-all">{refItem.stateChange.realm}.{refItem.stateChange.name}</span>}
      {refItem.note && <span className="w-full text-muted-foreground break-words">{refItem.note}</span>}
    </li>
  )
}

function SuggestionCard({ suggestion, onSource }: { suggestion: Suggestion; onSource: (target: SourceTarget) => void }) {
  return (
    <article className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold break-words">{suggestion.title}</h4>
        <Pill tone="violet" title="Recommendation from recorded evidence, not a verified fix">
          {suggestion.label || 'recommendation, not a verified fix'}
        </Pill>
      </div>
      <p className="text-xs leading-relaxed text-foreground/90 break-words">{suggestion.recommendation}</p>
      <div>
        <div className="mb-1 text-[10px] uppercase tracking-wide text-muted-foreground">Basis evidence ({suggestion.basis.length})</div>
        <ul className="space-y-1">
          {suggestion.basis.map((refItem, index) => (
            <BasisItem key={`${refItem.kind}-${index}`} refItem={refItem} onSource={onSource} />
          ))}
        </ul>
      </div>
    </article>
  )
}

export function DiagnosisPanel({ traceId }: { traceId: string }) {
  const [reload, setReload] = useState(0)
  const diagKey = `${traceId}:${reload}`
  const suggestKey = `${traceId}:${reload}`
  const [diagRequest, setDiagRequest] = useState<{
    key: string
    data: DiagnosisAnalysis | null
    error: AnalysisError | null
    status: number
  } | null>(null)
  const [suggestRequest, setSuggestRequest] = useState<{
    key: string
    data: SuggestAnalysis | null
    error: AnalysisError | null
    status: number
  } | null>(null)
  const [source, setSource] = useState<SourceTarget | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    fetchAnalysis<DiagnosisAnalysis>(`/api/analysis/diagnosis?traceId=${encodeURIComponent(traceId)}`, controller.signal)
      .then((result) => {
        setSource(null)
        if (result.ok) setDiagRequest({ key: diagKey, data: result.data, error: null, status: 200 })
        else setDiagRequest({ key: diagKey, data: null, error: result.error, status: result.status })
      })
      .catch(() => {})
    fetchAnalysis<SuggestAnalysis>(`/api/analysis/suggest-fix?traceId=${encodeURIComponent(traceId)}`, controller.signal)
      .then((result) => {
        if (result.ok) setSuggestRequest({ key: suggestKey, data: result.data, error: null, status: 200 })
        else setSuggestRequest({ key: suggestKey, data: null, error: result.error, status: result.status })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [traceId, diagKey, suggestKey])

  const diagLoading = diagRequest?.key !== diagKey
  const diagnosis = diagRequest?.key === diagKey ? diagRequest.data : null
  const diagError = diagRequest?.key === diagKey ? diagRequest.error : null
  const diagStatus = diagRequest?.key === diagKey ? diagRequest.status : 0
  const suggestLoading = suggestRequest?.key !== suggestKey
  const suggestionData = suggestRequest?.key === suggestKey ? suggestRequest.data : null
  const suggestError = suggestRequest?.key === suggestKey ? suggestRequest.error : null
  const suggestStatus = suggestRequest?.key === suggestKey ? suggestRequest.status : 0

  const grouped = useMemo(() => groupEvidence(diagnosis?.evidence ?? []), [diagnosis])

  if (diagLoading) return <LoadingBlock label="Loading failure diagnosis..." />
  if (diagError) return <AnalysisErrorPanel error={diagError} status={diagStatus} onRetry={() => setReload((v) => v + 1)} />
  if (!diagnosis) return <EmptyBlock>No diagnosis was returned.</EmptyBlock>

  const exportData = { diagnosis, suggestions: suggestionData ?? null }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={diagnosis.failed ? 'red' : 'green'}>{diagnosis.failed ? 'Run failed' : 'No recorded failure'}</Pill>
          <Pill tone="blue">failure type: {diagnosis.failureType}</Pill>
          <span className="text-xs text-muted-foreground">Deterministic rules only. No model was called.</span>
        </div>
        <JsonExportButton filename={`realmlens-diagnosis-${traceId}.json`} data={exportData} />
      </div>

      <section
        className={`rounded-lg border p-4 ${diagnosis.failed ? 'border-rose-500/40 bg-rose-500/10' : 'border-emerald-500/30 bg-emerald-500/5'}`}
        aria-label="Diagnosis summary"
      >
        <div className="flex items-start gap-3">
          {diagnosis.failed ? (
            <AlertOctagon className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-300" />
          )}
          <div className="min-w-0 space-y-2">
            <div className="text-sm font-semibold">{failureLabel(diagnosis)}</div>
            {diagnosis.panic && (
              <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded border border-border bg-background/70 px-3 py-2 font-mono text-xs">{diagnosis.panic}</pre>
            )}
            <p className="text-xs leading-relaxed text-foreground/90 break-words">{diagnosis.summary}</p>
          </div>
        </div>
      </section>

      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <Metric label="Failure type" value={diagnosis.failureType} hint={diagnosis.failed ? 'From run metadata, error node or error state file' : 'No failure recorded'} />
        <Metric label="Gas measurement" value={diagnosis.gas.metered ? formatGas(diagnosis.gas.totalGas) : '—'} hint={diagnosis.gas.metered ? 'Measured by the GnoVM gas meter' : 'Unmetered: no gas claimed'} />
        <Metric label="Observations" value={diagnosis.observations.length} hint="Rule results listed below" />
        <Metric label="Evidence items" value={`${diagnosis.evidence.length} / ${diagnosis.evidenceTotal}`} hint={diagnosis.evidenceTruncated ? 'Capped; more exist in the trace' : 'All cited references shown'} />
      </div>

      <InfoBlock>
        <span className="font-medium text-foreground">Source of this diagnosis: </span>
        {diagnosis.note ?? diagnosis.source ?? 'Recorded trace data and rule results.'} Every evidence link opens the recorded
        file and line; nothing is invented.
      </InfoBlock>

      <div className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <div className="flex items-center gap-2 rounded border border-emerald-500/30 bg-emerald-500/5 px-3 py-2">
          <span className="h-2 w-2 rounded-full bg-emerald-400" /> Observed facts: recorded in the trace or run
        </div>
        <div className="flex items-center gap-2 rounded border border-sky-500/30 bg-sky-500/5 px-3 py-2">
          <span className="h-2 w-2 rounded-full bg-sky-400" /> Analysis results: deterministic rules over the trace
        </div>
        <div className="flex items-center gap-2 rounded border border-amber-500/30 bg-amber-500/5 px-3 py-2">
          <span className="h-2 w-2 rounded-full bg-amber-400" /> Heuristic warnings: static patterns, may be wrong
        </div>
        <div className="flex items-center gap-2 rounded border border-violet-500/30 bg-violet-500/5 px-3 py-2">
          <span className="h-2 w-2 rounded-full bg-violet-400" /> Recommendations: unverified, not fixes
        </div>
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

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Observations" subtitle="Deterministic analysis results from the recorded trace and rules.">
          {diagnosis.observations.length === 0 ? (
            <div className="p-4 text-xs text-muted-foreground">No observations were produced.</div>
          ) : (
            <ul className="space-y-2 p-4 text-xs leading-relaxed">
              {diagnosis.observations.map((observation, index) => (
                <li key={`${index}-${observation}`} className="flex gap-2 break-words">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span>{observation}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Gas hotspots from the diagnosis" subtitle="Taken from the same Go gas report. Only measured values are shown.">
          {!diagnosis.gas.metered ? (
            <div className="p-4 text-xs leading-relaxed text-muted-foreground">
              {diagnosis.gas.note ?? 'No gas meter ran on this trace, so no gas cost or hotspot is claimed.'}
            </div>
          ) : diagnosis.gas.hotOps.length === 0 ? (
            <div className="p-4 text-xs text-muted-foreground">No operation gas rows were returned.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[26rem] text-left text-xs font-mono">
                <thead className="bg-secondary/40 text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2">op</th>
                    <th scope="col" className="px-3 py-2">location</th>
                    <th scope="col" className="px-3 py-2 text-right">gas</th>
                  </tr>
                </thead>
                <tbody>
                  {diagnosis.gas.hotOps.map((op) => (
                    <tr key={`${op.index}-${op.op}`} className="border-t border-border/50">
                      <td className="px-3 py-1.5">
                        #{op.index} {op.op}
                        {op.function ? <div className="text-[10px] text-muted-foreground">{op.function}</div> : null}
                      </td>
                      <td className="px-3 py-1.5">
                        {op.file ? (
                          <button
                            type="button"
                            onClick={() => setSource({ file: op.file ?? '', line: op.line, realm: op.realm, label: `hot operation #${op.index}` })}
                            className="text-left text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200"
                          >
                            {op.file}:{op.line}
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-right">{formatGas(op.gas)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
                <Link href={`/trace/${encodeURIComponent(traceId)}?tab=gas`} className="text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200">
                  Open the full gas profiler
                </Link>
              </div>
            </div>
          )}
        </Panel>
      </div>

      <Panel
        title="Evidence"
        subtitle="Each item says what it is: observed fact, heuristic warning or analysis metadata."
      >
        <div className="divide-y divide-border/60">
          {grouped.observed.length > 0 && (
            <ul className="divide-y divide-border/60">
              {grouped.observed.map((refItem, index) => (
                <EvidenceItem key={`obs-${refItem.kind}-${index}`} refItem={refItem} category="observed" onSource={setSource} />
              ))}
            </ul>
          )}
          {grouped.heuristic.length > 0 && (
            <ul className="divide-y divide-border/60">
              {grouped.heuristic.map((refItem, index) => (
                <EvidenceItem key={`heur-${refItem.kind}-${index}`} refItem={refItem} category="heuristic" onSource={setSource} />
              ))}
            </ul>
          )}
          {grouped.meta.length > 0 && (
            <ul className="divide-y divide-border/60">
              {grouped.meta.map((refItem, index) => (
                <EvidenceItem key={`meta-${refItem.kind}-${index}`} refItem={refItem} category="meta" onSource={setSource} />
              ))}
            </ul>
          )}
          {diagnosis.evidence.length === 0 && <div className="p-4 text-xs text-muted-foreground">No evidence references were returned.</div>}
        </div>
        {diagnosis.evidenceTruncated && (
          <div className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
            Showing {diagnosis.evidence.length} of {diagnosis.evidenceTotal} evidence references (capped by the engine).
          </div>
        )}
      </Panel>

      <Panel
        title="Suggested fixes"
        subtitle="Recommendations grounded in recorded evidence. They are not verified fixes and no tool applies them."
        right={<Pill tone="violet">unverified recommendations</Pill>}
      >
        {suggestLoading ? (
          <div className="p-4"><LoadingBlock label="Loading suggestions..." /></div>
        ) : suggestError ? (
          <div className="p-4"><AnalysisErrorPanel error={suggestError} status={suggestStatus} onRetry={() => setReload((v) => v + 1)} /></div>
        ) : !suggestionData ? (
          <div className="p-4 text-xs text-muted-foreground">No suggestion report was returned.</div>
        ) : suggestionData.suggestions.length === 0 ? (
          <div className="space-y-2 p-4 text-xs text-muted-foreground">
            <p>No evidence-based suggestion was produced for this trace.</p>
            {suggestionData.note && <p>{suggestionData.note}</p>}
          </div>
        ) : (
          <>
            <InfoBlock tone="amber">
              These are recommendations from recorded evidence, not verified fixes. Apply a change and test it yourself. Each
              recommendation lists the exact evidence it is based on.
            </InfoBlock>
            <div className="divide-y divide-border/60">
              {suggestionData.suggestions.map((suggestion, index) => (
                <SuggestionCard key={`${suggestion.title}-${index}`} suggestion={suggestion} onSource={setSource} />
              ))}
            </div>
            {suggestionData.note && <div className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground">{suggestionData.note}</div>}
          </>
        )}
      </Panel>

      <NotesList notes={Array.from(new Set([...(diagnosis.notes ?? []), ...(suggestionData?.notes ?? [])]))} />
    </div>
  )
}
