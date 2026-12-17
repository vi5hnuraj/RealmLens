"use client"

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowDown, ArrowUp, Search } from 'lucide-react'
import { CodeViewer } from '@/components/code-viewer'
import { AnalysisErrorPanel, EmptyBlock, InfoBlock, JsonExportButton, LoadingBlock, Metric, NotesList, Panel, Pill } from '@/components/analysis/shared'
import {
  compareGasReports,
  fetchAnalysis,
  filterGasShares,
  formatGas,
  formatShare,
  hotOpSourceLine,
  sortGasShares,
  sortHotOps,
  type FunctionSortKey,
} from '@/lib/analysis/report'
import type { AnalysisError, GasAnalysis, GasShare, HotOp } from '@/types/analysis'

interface SourceTarget {
  file: string
  line: number
  realm?: string
  label: string
}

function SortHeader({
  label,
  active,
  dir,
  onClick,
  align = 'left',
}: {
  label: string
  active: boolean
  dir: 'asc' | 'desc'
  onClick: () => void
  align?: 'left' | 'right'
}) {
  return (
    <th scope="col" className={`px-3 py-2 ${align === 'right' ? 'text-right' : 'text-left'}`}>
      <button
        type="button"
        onClick={onClick}
        className="inline-flex items-center gap-1 font-medium uppercase tracking-wide hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        aria-label={`Sort by ${label}`}
      >
        {label}
        {active && (dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
      </button>
    </th>
  )
}

export function GasProfiler({ traceId }: { traceId: string }) {
  const [request, setRequest] = useState<{
    key: string
    data: GasAnalysis | null
    error: AnalysisError | null
    status: number
  } | null>(null)
  const [reload, setReload] = useState(0)

  const [query, setQuery] = useState('')
  const [realmFilter, setRealmFilter] = useState('')
  const [funcSort, setFuncSort] = useState<{ key: FunctionSortKey; dir: 'asc' | 'desc' }>({ key: 'gas', dir: 'desc' })
  const [realmSort, setRealmSort] = useState<'asc' | 'desc'>('desc')
  const [opSort, setOpSort] = useState<'asc' | 'desc'>('desc')
  const [selectedFunction, setSelectedFunction] = useState<GasShare | null>(null)
  const [selectedRealm, setSelectedRealm] = useState<string | null>(null)
  const [source, setSource] = useState<SourceTarget | null>(null)

  const [traceIds, setTraceIds] = useState<string[]>([])
  const [compareId, setCompareId] = useState('')
  const [compareRequest, setCompareRequest] = useState<{
    key: string
    data: GasAnalysis | null
    error: AnalysisError | null
    status: number
  } | null>(null)

  const key = `${traceId}:${reload}`
  useEffect(() => {
    const controller = new AbortController()
    fetchAnalysis<GasAnalysis>(`/api/analysis/gas?traceId=${encodeURIComponent(traceId)}&top=100`, controller.signal)
      .then((result) => {
        setSelectedFunction(null)
        setSelectedRealm(null)
        setSource(null)
        setQuery('')
        setRealmFilter('')
        if (result.ok) setRequest({ key, data: result.data, error: null, status: 200 })
        else setRequest({ key, data: null, error: result.error, status: result.status })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [traceId, key])

  useEffect(() => {
    let cancelled = false
    fetch('/api/traces')
      .then((response) => response.json())
      .then((body: { ids?: string[] }) => {
        if (!cancelled) setTraceIds((body.ids ?? []).filter((id) => id !== traceId))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [traceId])

  useEffect(() => {
    if (!compareId) return
    const controller = new AbortController()
    const compareKey = `${compareId}`
    fetchAnalysis<GasAnalysis>(`/api/analysis/gas?traceId=${encodeURIComponent(compareId)}&top=10`, controller.signal)
      .then((result) => {
        if (result.ok) setCompareRequest({ key: compareKey, data: result.data, error: null, status: 200 })
        else setCompareRequest({ key: compareKey, data: null, error: result.error, status: result.status })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [compareId])

  const loading = request?.key !== key
  const data = request?.key === key ? request.data : null
  const error = request?.key === key ? request.error : null
  const status = request?.key === key ? request.status : 0

  const realms = useMemo(() => data?.byRealm.map((row) => row.realm ?? '(unknown realm)') ?? [], [data])
  const filteredFunctions = useMemo(() => {
    if (!data) return []
    return sortGasShares(filterGasShares(data.byFunction, { query, realm: realmFilter }), funcSort.key, funcSort.dir)
  }, [data, query, realmFilter, funcSort])
  const filteredRealms = useMemo(() => {
    if (!data) return []
    const rows = filterGasShares(
      data.byRealm.map((row) => ({ ...row, function: row.realm ?? '(unknown realm)', file: '' })),
      { query, realm: realmFilter },
    )
    return rows.sort((a, b) => (realmSort === 'desc' ? b.gas - a.gas : a.gas - b.gas) || (a.realm ?? '').localeCompare(b.realm ?? ''))
  }, [data, query, realmFilter, realmSort])
  const hotOps = useMemo(() => {
    if (!data) return []
    const lowered = query.trim().toLowerCase()
    const rows = data.hotOps.filter((op) => {
      if (realmFilter && (op.realm ?? '(unknown realm)') !== realmFilter) return false
      if (!lowered) return true
      return [op.op, op.function ?? '', op.realm ?? '', op.file ?? '', String(op.index)].some((v) =>
        v.toLowerCase().includes(lowered),
      )
    })
    return sortHotOps(rows, opSort)
  }, [data, query, realmFilter, opSort])
  const filteredFunctionBar = useMemo(() => {
    if (!data) return []
    return data.byFunction.filter((row) => !realmFilter || (row.realm ?? '') === realmFilter)
  }, [data, realmFilter])

  const retry = () => setReload((value) => value + 1)

  if (loading) return <LoadingBlock label="Loading gas analysis..." />
  if (error) return <AnalysisErrorPanel error={error} status={status} onRetry={retry} />
  if (!data) return <EmptyBlock>No gas report was returned.</EmptyBlock>

  const toggleFuncSort = (next: FunctionSortKey) =>
    setFuncSort((current) => (current.key === next ? { key: next, dir: current.dir === 'desc' ? 'asc' : 'desc' } : { key: next, dir: 'desc' }))

  const compareData = compareRequest?.key === compareId ? compareRequest.data : null
  const compareError = compareRequest?.key === compareId ? compareRequest.error : null
  const compareStatus = compareRequest?.key === compareId ? compareRequest.status : 0
  const comparison = compareData ? compareGasReports(data, compareData) : null

  const pickFunction = (row: GasShare) => {
    setSelectedFunction(row)
    setSelectedRealm(null)
    const line = hotOpSourceLine(data, row)
    if (line) {
      setSource({ file: line.file, line: line.line, realm: row.realm || undefined, label: `${row.function ?? '(top level)'} in ${row.realm ?? 'realm'}` })
    } else {
      setSource(null)
    }
  }

  const pickHotOp = (op: HotOp) => {
    setSelectedRealm(null)
    setSelectedFunction(
      data.byFunction.find(
        (row) => (row.function ?? '') === (op.function ?? '') && (row.realm ?? '') === (op.realm ?? '') && row.file === op.file,
      ) ?? null,
    )
    if (op.file) {
      setSource({ file: op.file, line: op.line, realm: op.realm, label: `operation #${op.index} ${op.op}` })
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={data.metered ? 'green' : 'amber'}>{data.metered ? 'Metered' : 'Unmetered'}</Pill>
          {data.metered ? (
            <span className="text-xs text-muted-foreground">{data.meter ?? 'GnoVM gas meter (gnolens -meter)'}</span>
          ) : (
            <span className="text-xs text-muted-foreground">No gas meter ran on this trace; zero readings are not a cost.</span>
          )}
        </div>
        <JsonExportButton filename={`realmlens-gas-${traceId}.json`} data={data} />
      </div>

      {!data.metered && (
        <InfoBlock tone="amber">
          Unmetered trace. The engine reports no cost and no shares. Re-run with{' '}
          <span className="font-mono">gnolens -ops -meter</span> to get measured gas. This report is not comparable with a
          metered run.
        </InfoBlock>
      )}

      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <Metric label="Total gas" value={data.metered ? formatGas(data.totalGas) : '—'} hint={data.metered ? (data.gasLimit ? `meter used ${formatGas(data.gasUsed ?? data.totalGas)} of limit ${formatGas(data.gasLimit)}` : undefined) : 'Unmetered'} />
        <Metric label="Attributed gas" value={data.metered ? formatGas(data.attributedGas) : '—'} hint={data.metered ? `${data.byFunction.length} function rows, ${data.byRealm.length} realm rows` : 'No shares'} />
        <Metric label="Operation count" value={formatGas(data.opCount)} hint="Recorded VM operations in the merged record" />
        <Metric label="Hot operations listed" value={data.hotOps.length} hint="Ranked by attributed gas delta" />
      </div>

      <InfoBlock>
        <span className="font-medium text-foreground">How operation gas is attributed: </span>
        {data.note ?? data.source}
      </InfoBlock>

      <NotesList notes={data.notes} />

      {data.metered && (
        <Panel
          title="Flame graph"
          subtitle="Width is the measured share of total gas from the Go gas report. Click a block to inspect it."
        >
          <div className="space-y-3 p-4">
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px] uppercase tracking-wide text-muted-foreground">
                <span>Realm level</span>
                <span>{formatGas(data.totalGas)} gas total</span>
              </div>
              <div className="flex w-full flex-wrap gap-0.5 overflow-hidden rounded" role="group" aria-label="Gas by realm">
                {data.byRealm.map((row) => {
                  const realm = row.realm ?? '(unknown realm)'
                  const active = realmFilter === realm
                  return (
                    <button
                      key={realm}
                      type="button"
                      onClick={() => {
                        setRealmFilter(active ? '' : realm)
                        setSelectedRealm(active ? null : realm)
                        setSelectedFunction(null)
                        setSource(null)
                      }}
                      style={{ flexBasis: `${Math.max(row.share, 0.4)}%`, flexGrow: row.share }}
                      title={`${realm}: ${formatGas(row.gas)} gas (${formatShare(row.share)}), ${row.ops} ops`}
                      aria-pressed={active}
                      aria-label={`${realm}: ${formatShare(row.share)} of gas`}
                      className={`h-10 min-w-[2px] overflow-hidden border px-2 text-left font-mono text-[11px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                        active
                          ? 'border-primary bg-primary/30 text-foreground'
                          : 'border-border bg-secondary/70 text-foreground hover:bg-secondary'
                      }`}
                    >
                      <span className="block truncate">{row.share >= 7 ? realm.split('/').pop() : ''}</span>
                      <span className="block truncate text-[10px] text-muted-foreground">{row.share >= 7 ? formatShare(row.share) : ''}</span>
                    </button>
                  )
                })}
              </div>
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px] uppercase tracking-wide text-muted-foreground">
                <span>Function level{realmFilter ? ` · ${realmFilter.split('/').pop()}` : ''}</span>
                <span>{filteredFunctionBar.length} functions</span>
              </div>
              <div className="flex w-full flex-wrap gap-0.5 overflow-hidden rounded" role="group" aria-label="Gas by function">
                {filteredFunctionBar.map((row) => {
                  const selected =
                    selectedFunction?.function === row.function &&
                    selectedFunction?.realm === row.realm &&
                    selectedFunction?.file === row.file
                  return (
                    <button
                      key={`${row.realm ?? ''}-${row.function ?? ''}-${row.file ?? ''}`}
                      type="button"
                      onClick={() => pickFunction(row)}
                      style={{ flexBasis: `${Math.max(row.share, 0.4)}%`, flexGrow: row.share }}
                      title={`${row.function ?? '(top level)'} · ${row.realm ?? 'unknown realm'}: ${formatGas(row.gas)} gas (${formatShare(row.share)}), ${row.ops} ops`}
                      aria-pressed={selected}
                      aria-label={`${row.function ?? '(top level)'}: ${formatShare(row.share)} of gas`}
                      className={`h-10 min-w-[2px] overflow-hidden border px-2 text-left font-mono text-[11px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                        selected
                          ? 'border-primary bg-primary/30 text-foreground'
                          : 'border-border bg-sky-500/15 text-foreground hover:bg-sky-500/25'
                      }`}
                    >
                      <span className="block truncate">{row.share >= 5 ? (row.function ?? '(top level)') : ''}</span>
                      <span className="block truncate text-[10px] text-muted-foreground">{row.share >= 5 ? `${formatShare(row.share)} · ${formatGas(row.gas)}` : ''}</span>
                    </button>
                  )
                })}
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Blocks are ordered by gas, the same order as the Go report rows. Widths use the recorded share; blocks under 0.4%
              keep a small minimum width so they stay clickable. A function row aggregates every call of that function in the
              run; the call graph tab shows the hierarchy.
            </p>
          </div>
        </Panel>
      )}

      {(selectedFunction || selectedRealm) && (
        <Panel
          title={selectedFunction ? `Selected function · ${selectedFunction.function ?? '(top level)'}` : `Selected realm · ${selectedRealm}`}
          right={
            <button
              type="button"
              onClick={() => {
                setSelectedFunction(null)
                setSelectedRealm(null)
                setSource(null)
              }}
              className="rounded border border-border bg-secondary px-2 py-1 text-xs hover:bg-secondary/70"
            >
              Clear
            </button>
          }
        >
          <div className="space-y-3 p-4">
            {selectedFunction && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Pill tone="blue">{selectedFunction.function ?? '(top level)'}</Pill>
                <span className="break-all font-mono text-muted-foreground">{selectedFunction.realm ?? '(unknown realm)'}</span>
                {selectedFunction.file && <span className="font-mono text-muted-foreground">{selectedFunction.file}</span>}
                <span className="font-mono">{formatGas(selectedFunction.gas)} gas</span>
                <span className="font-mono text-muted-foreground">{formatShare(selectedFunction.share)}</span>
                <span className="font-mono text-muted-foreground">{selectedFunction.ops} operations</span>
                {hotOpSourceLine(data, selectedFunction) ? (
                  <Link
                    href={`/trace/${encodeURIComponent(traceId)}?tab=execution&file=${encodeURIComponent(selectedFunction.file ?? '')}&line=${hotOpSourceLine(data, selectedFunction)?.line ?? 0}`}
                    className="underline decoration-dotted hover:text-foreground"
                  >
                    Open in Execution
                  </Link>
                ) : (
                  <span className="text-muted-foreground">No source line in the gas report for this function.</span>
                )}
              </div>
            )}
            {selectedRealm && !selectedFunction && (
              <div className="text-xs text-muted-foreground">
                Filtered to realm <span className="font-mono text-foreground">{selectedRealm}</span>. Pick a function block or
                row below to inspect it.
              </div>
            )}
            {source && <CodeViewer traceId={traceId} file={source.file} line={source.line} depth={0} realm={source.realm} />}
            {selectedFunction && !source && (
              <InfoBlock>
                This function has no recorded source location in the hot operation list. Its gas total still comes from the
                measured operation deltas in the Go report.
              </InfoBlock>
            )}
          </div>
        </Panel>
      )}

      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-3">
        <label className="min-w-[12rem] flex-1 text-xs">
          <span className="block pb-1 text-muted-foreground">Search functions, realms, files, opcodes</span>
          <span className="relative block">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="e.g. Deposit, OpCall, rlbank"
              className="w-full rounded border border-border bg-secondary py-1.5 pl-7 pr-2 font-mono text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            />
          </span>
        </label>
        <label className="text-xs">
          <span className="block pb-1 text-muted-foreground">Realm filter</span>
          <select
            value={realmFilter}
            onChange={(event) => {
              setRealmFilter(event.target.value)
              setSelectedRealm(event.target.value || null)
            }}
            className="rounded border border-border bg-secondary px-2 py-1.5 font-mono text-xs"
          >
            <option value="">All realms</option>
            {realms.map((realm) => (
              <option key={realm} value={realm}>
                {realm}
              </option>
            ))}
          </select>
        </label>
      </div>

      <Panel title="Gas by function" subtitle="Measured totals from the Go report. Click a row to inspect its source.">
        {filteredFunctions.length === 0 ? (
          <div className="p-4 text-xs text-muted-foreground">No function rows match the current filter.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[42rem] text-left text-xs font-mono">
              <thead className="bg-secondary/60 text-muted-foreground">
                <tr>
                  <SortHeader label="function" active={funcSort.key === 'function'} dir={funcSort.dir} onClick={() => toggleFuncSort('function')} />
                  <SortHeader label="realm" active={funcSort.key === 'realm'} dir={funcSort.dir} onClick={() => toggleFuncSort('realm')} />
                  <SortHeader label="file" active={funcSort.key === 'file'} dir={funcSort.dir} onClick={() => toggleFuncSort('file')} />
                  <SortHeader label="gas" active={funcSort.key === 'gas'} dir={funcSort.dir} onClick={() => toggleFuncSort('gas')} align="right" />
                  <SortHeader label="share" active={funcSort.key === 'share'} dir={funcSort.dir} onClick={() => toggleFuncSort('share')} align="right" />
                  <SortHeader label="ops" active={funcSort.key === 'ops'} dir={funcSort.dir} onClick={() => toggleFuncSort('ops')} align="right" />
                </tr>
              </thead>
              <tbody>
                {filteredFunctions.slice(0, 300).map((row) => (
                  <tr
                    key={`${row.realm ?? ''}-${row.function ?? ''}-${row.file ?? ''}`}
                    className={`border-t border-border/50 ${selectedFunction === row ? 'bg-primary/10' : 'hover:bg-secondary/30'}`}
                  >
                    <td className="px-3 py-1.5">
                      <button type="button" onClick={() => pickFunction(row)} className="text-left text-foreground underline decoration-dotted underline-offset-2 hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                        {row.function ?? '(top level)'}
                      </button>
                    </td>
                    <td className="max-w-[16rem] truncate px-3 py-1.5 text-muted-foreground" title={row.realm}>{row.realm ?? '(unknown realm)'}</td>
                    <td className="px-3 py-1.5 text-muted-foreground">{row.file ?? '—'}</td>
                    <td className="px-3 py-1.5 text-right">{formatGas(row.gas)}</td>
                    <td className="px-3 py-1.5 text-right">{formatShare(row.share)}</td>
                    <td className="px-3 py-1.5 text-right text-muted-foreground">{row.ops}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {filteredFunctions.length > 300 && (
          <div className="border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
            Showing the first 300 of {filteredFunctions.length} function rows. Use search or the realm filter to narrow the table.
          </div>
        )}
      </Panel>

      <Panel title="Gas by realm" subtitle="Realm comes from each operation's recorded package path. Old traces without it show (unknown realm), not a guess.">
        {filteredRealms.length === 0 ? (
          <div className="p-4 text-xs text-muted-foreground">No realm rows match the current filter.</div>
        ) : (
          <div className="max-h-72 overflow-auto">
            <table className="w-full min-w-[28rem] text-left text-xs font-mono">
              <thead className="sticky top-0 bg-secondary text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2">realm</th>
                  <th scope="col" className="px-3 py-2 text-right">
                    <button type="button" onClick={() => setRealmSort((d) => (d === 'desc' ? 'asc' : 'desc'))} className="inline-flex items-center gap-1 uppercase tracking-wide hover:text-foreground" aria-label="Sort realms by gas">
                      gas {realmSort === 'desc' ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />}
                    </button>
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">share</th>
                  <th scope="col" className="px-3 py-2 text-right">ops</th>
                </tr>
              </thead>
              <tbody>
                {filteredRealms.map((row) => {
                  const realm = row.realm ?? '(unknown realm)'
                  return (
                    <tr key={realm} className="border-t border-border/50 hover:bg-secondary/30">
                      <td className="px-3 py-1.5 break-all">{realm}</td>
                      <td className="px-3 py-1.5 text-right">{formatGas(row.gas)}</td>
                      <td className="px-3 py-1.5 text-right">{formatShare(row.share)}</td>
                      <td className="px-3 py-1.5 text-right text-muted-foreground">{row.ops}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="Expensive VM operations" subtitle="Each row is one operation with its attributed gas delta. Click a row to open its source location.">
        {hotOps.length === 0 ? (
          <div className="p-4 text-xs text-muted-foreground">
            {data.metered ? 'No operation gas rows match the current filter.' : 'No gas values are attributed on an unmetered trace.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-left text-xs font-mono">
              <thead className="bg-secondary/60 text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2">index</th>
                  <th scope="col" className="px-3 py-2">opcode</th>
                  <th scope="col" className="px-3 py-2">function</th>
                  <th scope="col" className="px-3 py-2">realm</th>
                  <th scope="col" className="px-3 py-2">location</th>
                  <th scope="col" className="px-3 py-2 text-right">
                    <button type="button" onClick={() => setOpSort((d) => (d === 'desc' ? 'asc' : 'desc'))} className="inline-flex items-center gap-1 uppercase tracking-wide hover:text-foreground" aria-label="Sort operations by gas">
                      gas {opSort === 'desc' ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {hotOps.map((op) => (
                  <tr key={`${op.index}-${op.op}`} className="border-t border-border/50 hover:bg-secondary/30">
                    <td className="px-3 py-1.5 text-muted-foreground">#{op.index}</td>
                    <td className="px-3 py-1.5">{op.op}</td>
                    <td className="px-3 py-1.5">{op.function ?? '—'}</td>
                    <td className="max-w-[12rem] truncate px-3 py-1.5 text-muted-foreground" title={op.realm}>{op.realm ?? '(unknown realm)'}</td>
                    <td className="px-3 py-1.5">
                      {op.file ? (
                        <button type="button" onClick={() => pickHotOp(op)} className="text-left text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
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
          </div>
        )}
      </Panel>

      <Panel
        title="Compare gas with another run"
        subtitle="Delta numbers appear only when both reports come from a real gas meter. Nothing is re-run."
      >
        <div className="space-y-3 p-4">
          <label className="block max-w-md text-xs">
            <span className="block pb-1 text-muted-foreground">Other trace</span>
            <select
              value={compareId}
              onChange={(event) => {
                setCompareRequest(null)
                setCompareId(event.target.value)
              }}
              className="w-full rounded border border-border bg-secondary px-2 py-1.5 font-mono text-xs"
              aria-label="Compare gas with another trace"
            >
              <option value="">Pick a trace to compare...</option>
              {traceIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          {compareId && !compareData && !compareError && compareRequest?.key !== compareId && <LoadingBlock label={`Loading gas report for ${compareId}...`} />}
          {compareError && <AnalysisErrorPanel error={compareError} status={compareStatus} />}
          {compareData && comparison && !comparison.comparable && <InfoBlock tone="amber">{comparison.reason}</InfoBlock>}
          {compareData && comparison?.comparable && (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">{comparison.reason}</p>
              <div className="grid gap-3 grid-cols-1 sm:grid-cols-3">
                <Metric label="Total gas delta (B - A)" value={`${(comparison.totalDelta ?? 0) >= 0 ? '+' : ''}${formatGas(comparison.totalDelta ?? 0)}`} hint={`A ${formatGas(data.totalGas)} → B ${formatGas(compareData.totalGas)}`} />
                <Metric label="Attributed gas delta" value={`${(comparison.attributedDelta ?? 0) >= 0 ? '+' : ''}${formatGas(comparison.attributedDelta ?? 0)}`} hint={`A ${formatGas(data.attributedGas)} → B ${formatGas(compareData.attributedGas)}`} />
                <Metric label="Measured operations" value={`${formatGas(data.opCount)} → ${formatGas(compareData.opCount)}`} hint="Recorded operation count" />
              </div>
              {comparison.realmDeltas.length > 0 && (
                <div className="overflow-x-auto rounded border border-border">
                  <table className="w-full min-w-[28rem] text-left text-xs font-mono">
                    <caption className="bg-secondary/50 px-3 py-2 text-left text-muted-foreground">Realm gas delta (B - A)</caption>
                    <thead className="bg-secondary/30 text-muted-foreground">
                      <tr>
                        <th scope="col" className="px-3 py-1.5">realm</th>
                        <th scope="col" className="px-3 py-1.5 text-right">A</th>
                        <th scope="col" className="px-3 py-1.5 text-right">B</th>
                        <th scope="col" className="px-3 py-1.5 text-right">delta</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comparison.realmDeltas.map((row) => (
                        <tr key={row.realm} className="border-t border-border/50">
                          <td className="px-3 py-1.5 break-all">{row.realm}</td>
                          <td className="px-3 py-1.5 text-right">{formatGas(row.gasA)}</td>
                          <td className="px-3 py-1.5 text-right">{formatGas(row.gasB)}</td>
                          <td className={`px-3 py-1.5 text-right ${row.delta > 0 ? 'text-rose-300' : row.delta < 0 ? 'text-emerald-300' : 'text-muted-foreground'}`}>
                            {row.delta >= 0 ? '+' : ''}{formatGas(row.delta)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {comparison.functionDeltas.length > 0 && (
                <div className="max-h-64 overflow-auto rounded border border-border">
                  <table className="w-full min-w-[34rem] text-left text-xs font-mono">
                    <caption className="sticky top-0 bg-secondary px-3 py-2 text-left text-muted-foreground">Function gas delta (B - A), largest change first</caption>
                    <thead className="bg-secondary/60 text-muted-foreground">
                      <tr>
                        <th scope="col" className="px-3 py-1.5">function</th>
                        <th scope="col" className="px-3 py-1.5">realm</th>
                        <th scope="col" className="px-3 py-1.5 text-right">A</th>
                        <th scope="col" className="px-3 py-1.5 text-right">B</th>
                        <th scope="col" className="px-3 py-1.5 text-right">delta</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comparison.functionDeltas.slice(0, 100).map((row) => (
                        <tr key={row.key} className="border-t border-border/50">
                          <td className="px-3 py-1.5">{row.function || '(top level)'}</td>
                          <td className="max-w-[14rem] truncate px-3 py-1.5 text-muted-foreground" title={row.realm}>{row.realm || '(unknown realm)'}</td>
                          <td className="px-3 py-1.5 text-right">{formatGas(row.gasA)}</td>
                          <td className="px-3 py-1.5 text-right">{formatGas(row.gasB)}</td>
                          <td className={`px-3 py-1.5 text-right ${row.delta > 0 ? 'text-rose-300' : row.delta < 0 ? 'text-emerald-300' : 'text-muted-foreground'}`}>
                            {row.delta >= 0 ? '+' : ''}{formatGas(row.delta)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Link href={`/compare?a=${encodeURIComponent(traceId)}&b=${encodeURIComponent(compareId)}`} className="text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200">
                  Open full side-by-side comparison of {traceId} and {compareId}
                </Link>
              </div>
            </div>
          )}
          {compareData?.metered && data.metered && compareData.gasLimit !== data.gasLimit && (
            <p className="text-[11px] text-muted-foreground">
              Note: gas limits differ (A {formatGas(data.gasLimit ?? 0)}, B {formatGas(compareData.gasLimit ?? 0)}). Metered gas used
              is still measured by the same VM meter; limits affect when a run stops, not the cost of work already done.
            </p>
          )}
        </div>
      </Panel>

      {data.evidence.length > 0 && (
        <Panel title="Evidence" subtitle={`${data.evidence.length} of ${data.evidenceTotal} references${data.evidenceTruncated ? ' (capped)' : ''}`}>
          <ul className="divide-y divide-border/60">
            {data.evidence.map((ref, index) => (
              <li key={`${ref.kind}-${ref.operationIndex ?? index}`} className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs font-mono">
                <Pill tone={ref.kind === 'operation' ? 'green' : 'amber'}>{ref.kind}</Pill>
                {ref.operationIndex !== undefined && <span className="text-muted-foreground">op #{ref.operationIndex}</span>}
                {ref.function && <span>{ref.function}</span>}
                {ref.file && (
                  <button
                    type="button"
                    onClick={() => setSource({ file: ref.file ?? '', line: ref.line ?? 1, realm: ref.realm, label: `${ref.kind} evidence` })}
                    className="text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200"
                  >
                    {ref.file}{ref.line ? `:${ref.line}` : ''}
                  </button>
                )}
                {ref.gas !== undefined && <span className="text-muted-foreground">{formatGas(ref.gas)} gas</span>}
                {ref.gasMeasurement && <span className="text-muted-foreground">{ref.gasMeasurement}</span>}
                {ref.note && <span className="w-full text-[11px] text-muted-foreground break-words">{ref.note}</span>}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  )
}
