"use client"

import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Search } from 'lucide-react'
import { CodeViewer } from '@/components/code-viewer'
import { ValueTree } from '@/components/value-tree'
import { AnalysisErrorPanel, EmptyBlock, InfoBlock, JsonExportButton, KindBadge, LoadingBlock, Metric, NotesList, Panel, Pill } from '@/components/analysis/shared'
import {
  fallbackStateRows,
  fetchAnalysis,
  filterStateRows,
  flattenStateGroups,
  stateGroupCounts,
  stateRealms,
  type StateRow,
} from '@/lib/analysis/report'
import type { AnalysisError, StateAnalysis } from '@/types/analysis'

interface SourceTarget {
  file: string
  line: number
  realm?: string
  label: string
}

export function StateInspector({ traceId, errorData }: { traceId: string; errorData?: Record<string, unknown> | null }) {
  const [request, setRequest] = useState<{
    key: string
    data: StateAnalysis | null
    error: AnalysisError | null
    status: number
  } | null>(null)
  const [reload, setReload] = useState(0)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [realm, setRealm] = useState('')
  const [openGroups, setOpenGroups] = useState<Record<number, boolean>>({})
  const [source, setSource] = useState<SourceTarget | null>(null)

  const key = `${traceId}:${reload}`
  useEffect(() => {
    const controller = new AbortController()
    fetchAnalysis<StateAnalysis>(`/api/analysis/state?traceId=${encodeURIComponent(traceId)}`, controller.signal)
      .then((result) => {
        setQuery('')
        setKind('')
        setRealm('')
        setSource(null)
        setOpenGroups({})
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

  const allRows = useMemo(() => {
    if (!data) return []
    return data.available ? flattenStateGroups(data) : fallbackStateRows(data)
  }, [data])
  const rows = useMemo(() => filterStateRows(allRows, { query, kind, realm }), [allRows, query, kind, realm])
  const realms = useMemo(() => stateRealms(allRows), [allRows])

  if (loading) return <LoadingBlock label="Loading state analysis..." />
  if (error) return <AnalysisErrorPanel error={error} status={status} onRetry={() => setReload((v) => v + 1)} />
  if (!data) return <EmptyBlock>No state report was returned.</EmptyBlock>

  const exportData = { ...data, frameValuesAtFailure: errorData ?? undefined }

  const openSource = (row: StateRow, label: string) => {
    if (!row.file) return
    setSource({ file: row.file, line: row.line ?? 1, realm: row.realm, label })
  }

  const groupList = (data.groups ?? []).map((group) => {
    const visible = filterStateRows(
      group.changes.map((change) => ({
        ...change,
        groupSeq: group.seq,
        groupEvent: group.event,
        groupFunction: group.function,
        groupRealm: group.callRealm,
        groupDepth: group.depth,
      })),
      { query, kind, realm },
    )
    return { group, visible }
  }).filter(({ visible }) => visible.length > 0 || (!query && !kind && !realm))
  const counts = stateGroupCounts(data)
  const fallback = !data.available

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={data.available ? 'green' : 'amber'}>{data.available ? 'Call-boundary snapshots' : 'Diff fallback'}</Pill>
          <span className="text-xs text-muted-foreground">
            {data.available
              ? 'Each change is attributed to the innermost call active between two real store snapshots.'
              : 'Call grouping is unavailable for this trace.'}
          </span>
        </div>
        <JsonExportButton filename={`realmlens-state-${traceId}.json`} data={exportData} />
      </div>

      {fallback && (
        <InfoBlock tone="amber">
          <div className="font-semibold">Call-state snapshots are not available for this trace.</div>
          <p className="mt-1 break-words">{data.reason ?? 'No call-boundary snapshots were recorded.'}</p>
          <p className="mt-1">
            The rows below come from the package-level <span className="font-mono">_diff.json</span> before/after store
            snapshot. They show what changed, but not which call or line changed it. No call-boundary data is reconstructed.
          </p>
        </InfoBlock>
      )}

      {data.truncated && (
        <InfoBlock tone="amber">
          The caller-state capture hit its snapshot cap. Snapshots after the cap are missing, so the grouped changes below may
          be incomplete.
        </InfoBlock>
      )}

      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <Metric label="Changed values" value={data.available ? data.changeCount : allRows.length} hint={fallback ? 'From the package diff snapshot' : 'Changes with a call owner'} />
        <Metric label="Changed / added / removed" value={data.available ? `${counts.changed} / ${counts.added} / ${counts.removed}` : '—'} hint={fallback ? 'Kind counts are per row' : 'Across all snapshots'} />
        <Metric label="Snapshots read" value={data.available ? data.snapshotCount : 0} hint={fallback ? 'No callstates file' : 'Real store reads at call boundaries'} />
        <Metric label="Groups" value={data.available ? data.groups.length : 0} hint={fallback ? 'Fallback has no call groups' : 'Calls that changed state'} />
      </div>

      {data.note && <InfoBlock>{data.note}</InfoBlock>}
      <NotesList notes={data.notes} />

      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-3">
        <label className="min-w-[12rem] flex-1 text-xs">
          <span className="block pb-1 text-muted-foreground">Search names, values, functions</span>
          <span className="relative block">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="e.g. Counter, bump, gno.land/r/demo/state"
              className="w-full rounded border border-border bg-secondary py-1.5 pl-7 pr-2 font-mono text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            />
          </span>
        </label>
        <label className="text-xs">
          <span className="block pb-1 text-muted-foreground">Change type</span>
          <select value={kind} onChange={(event) => setKind(event.target.value)} className="rounded border border-border bg-secondary px-2 py-1.5 font-mono text-xs">
            <option value="">All types</option>
            <option value="changed">changed</option>
            <option value="added">added</option>
            <option value="removed">removed</option>
          </select>
        </label>
        <label className="text-xs">
          <span className="block pb-1 text-muted-foreground">Realm filter</span>
          <select value={realm} onChange={(event) => setRealm(event.target.value)} className="max-w-[18rem] rounded border border-border bg-secondary px-2 py-1.5 font-mono text-xs">
            <option value="">All realms</option>
            {realms.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
        <span className="text-[11px] text-muted-foreground">
          Showing {rows.length} of {allRows.length} value changes
        </span>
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

      {data.available ? (
        groupList.length === 0 ? (
          <EmptyBlock>No state changes match the current filter.</EmptyBlock>
        ) : (
          <div className="space-y-3">
            {groupList.map(({ group, visible }) => {
              const open = openGroups[group.seq] ?? true
              return (
                <section key={`${group.seq}-${group.event}`} className="overflow-hidden rounded-lg border border-border bg-card">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setOpenGroups((current) => ({ ...current, [group.seq]: !open }))}
                    className="flex w-full flex-wrap items-center gap-2 px-4 py-3 text-left hover:bg-secondary/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    {open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                    <span className="font-mono text-sm font-semibold">{group.function ?? '(top level)'}</span>
                    {group.callRealm && <span className="break-all font-mono text-[11px] text-muted-foreground">{group.callRealm}</span>}
                    <Pill>{group.event} snapshot</Pill>
                    <span className="font-mono text-[11px] text-muted-foreground">seq {group.seq} · depth {group.depth}</span>
                    <span className="ml-auto text-[11px] text-muted-foreground">{group.changes.length} change{group.changes.length === 1 ? '' : 's'}</span>
                  </button>
                  {open && (
                    <div className="overflow-x-auto border-t border-border">
                      <table className="w-full min-w-[46rem] text-left text-xs font-mono">
                        <thead className="bg-secondary/40 text-muted-foreground">
                          <tr>
                            <th scope="col" className="px-3 py-2">realm</th>
                            <th scope="col" className="px-3 py-2">name</th>
                            <th scope="col" className="px-3 py-2">before</th>
                            <th scope="col" className="px-3 py-2">after</th>
                            <th scope="col" className="px-3 py-2">change</th>
                            <th scope="col" className="px-3 py-2">source</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visible.map((change, index) => (
                            <tr key={`${change.realm}-${change.name}-${index}`} className="border-t border-border/50 align-top">
                              <td className="max-w-[14rem] break-all px-3 py-1.5 text-muted-foreground">{change.realm}</td>
                              <td className="px-3 py-1.5 text-foreground">{change.name}</td>
                              <td className="max-w-[16rem] whitespace-pre-wrap break-all px-3 py-1.5 text-muted-foreground">{change.before ?? '—'}</td>
                              <td className="max-w-[16rem] whitespace-pre-wrap break-all px-3 py-1.5">{change.after ?? '—'}</td>
                              <td className="px-3 py-1.5"><KindBadge kind={change.kind} /></td>
                              <td className="px-3 py-1.5">
                                {change.file ? (
                                  <button type="button" onClick={() => openSource(change, `${change.realm}.${change.name} at seq ${change.seq}`)} className="text-left text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                                    {change.file}:{change.line ?? 1}
                                  </button>
                                ) : (
                                  <span className="text-muted-foreground">not recorded in snapshot</span>
                                )}
                                <div className="mt-0.5 text-[10px] text-muted-foreground">call event seq {change.seq}</div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        )
      ) : (
        <Panel
          title="Package-level state diff fallback"
          subtitle="Grouped by realm from the recorded before/after store snapshot. No function or call attribution is added."
        >
          {rows.length === 0 ? (
            <div className="p-4 text-xs text-muted-foreground">No package state changes match the current filter.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[44rem] text-left text-xs font-mono">
                <thead className="bg-secondary/50 text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2">realm</th>
                    <th scope="col" className="px-3 py-2">name</th>
                    <th scope="col" className="px-3 py-2">before</th>
                    <th scope="col" className="px-3 py-2">after</th>
                    <th scope="col" className="px-3 py-2">change</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => (
                    <tr key={`${row.realm}-${row.name}-${index}`} className="border-t border-border/50 align-top">
                      <td className="max-w-[14rem] break-all px-3 py-1.5 text-muted-foreground">{row.realm}</td>
                      <td className="px-3 py-1.5">{row.name}</td>
                      <td className="max-w-[16rem] whitespace-pre-wrap break-all px-3 py-1.5 text-muted-foreground">{row.before ?? '—'}</td>
                      <td className="max-w-[16rem] whitespace-pre-wrap break-all px-3 py-1.5">{row.after ?? '—'}</td>
                      <td className="px-3 py-1.5"><KindBadge kind={row.kind} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {errorData && Object.keys(errorData).length > 0 && (
        <Panel title="Frame values at failure" subtitle="Nested structs, maps, slices, arrays and pointers from the recorded frame dump. Values are read without running guest code.">
          <div className="p-4">
            <ValueTree data={errorData} />
          </div>
        </Panel>
      )}

      {data.evidence.length > 0 && (
        <Panel title="Evidence" subtitle={`${data.evidence.length} of ${data.evidenceTotal} references${data.evidenceTruncated ? ' (capped)' : ''}`}>
          <ul className="divide-y divide-border/60">
            {data.evidence.slice(0, 100).map((ref, index) => (
              <li key={`${ref.kind}-${ref.stateChange?.realm ?? ''}-${ref.stateChange?.name ?? ''}-${index}`} className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs font-mono">
                <Pill tone="green">{ref.kind}</Pill>
                {ref.seq !== undefined && <span className="text-muted-foreground">seq {ref.seq}</span>}
                {ref.realm && <span className="break-all text-muted-foreground">{ref.realm}</span>}
                {ref.function && <span>{ref.function}</span>}
                {ref.stateChange && (
                  <span>
                    {ref.stateChange.name}: <span className="text-muted-foreground">{ref.stateChange.before ?? '—'}</span> → {ref.stateChange.after ?? '—'}
                  </span>
                )}
                {ref.file && (
                  <button
                    type="button"
                    onClick={() => setSource({ file: ref.file ?? '', line: ref.line ?? 1, realm: ref.stateChange?.realm ?? ref.realm, label: 'state evidence' })}
                    className="text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200"
                  >
                    {ref.file}{ref.line ? `:${ref.line}` : ''}
                  </button>
                )}
                {ref.note && <span className="w-full text-[11px] text-muted-foreground break-words">{ref.note}</span>}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  )
}
