'use client'

import type React from 'react'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  Bug,
  CheckCircle2,
  Cpu,
  Database,
  ExternalLink,
  FileCode2,
  GitCompare,
  LayoutDashboard,
  Loader2,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getNetwork, gnowebRealmUrl } from '@/lib/gno/networks'
import type { GnoEvent, GnoMessage, GnoNetworkId, GnoTransaction } from '@/types/gno'
import type { TransactionComparison } from '@/types/comparison'
import type {
  ReconstructionReadinessResponse,
  ReconstructionRecord,
  TransactionSourcesResponse,
} from '@/types/transaction-intelligence'
import { ToneBadge } from './badges'
import { SourcePanel } from './source-panel'
import { ReconstructionPanel } from './reconstruction-panel'
import { ComparisonPanel } from './comparison-panel'

type WorkspaceTab = 'overview' | 'messages' | 'source' | 'reconstruction' | 'comparison'

const TABS: Array<{ id: WorkspaceTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'messages', label: 'Messages & evidence', icon: MessageSquare },
  { id: 'source', label: 'Source', icon: FileCode2 },
  { id: 'reconstruction', label: 'Reconstruction', icon: Cpu },
  { id: 'comparison', label: 'Comparison', icon: GitCompare },
]

function shortAddress(value: string): string {
  return value.length > 16 ? `${value.slice(0, 10)}…${value.slice(-4)}` : value
}

function coinText(coins: Array<{ amount: string; denom: string }>): string {
  if (!coins.length) return 'none reported'
  return coins.map((coin) => `${coin.amount}${coin.denom}`).join(', ')
}

function formatEvent(event: GnoEvent): string {
  const attrs = event.attrs.map((attr) => `${attr.key}=${attr.value}`).join(' ')
  return `${event.type} ${event.pkgPath}.${event.func}${attrs ? ` ${attrs}` : ''}`
}

function EvidenceTag({ label, value }: { label: string; value: string | undefined }) {
  const unavailable = !value || value === 'unavailable'
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-mono ${
        unavailable ? 'border-border bg-secondary text-muted-foreground' : 'border-sky-500/30 bg-sky-500/10 text-sky-300'
      }`}
    >
      {label}: {value ?? 'unavailable'}
    </span>
  )
}

interface AsyncState<T> {
  key: string
  data: T | null
  error: string | null
  loading: boolean
}

export function TransactionWorkspace({
  hash,
  network,
  initialTab = 'overview',
}: {
  hash: string
  network: GnoNetworkId
  initialTab?: WorkspaceTab
}) {
  const net = getNetwork(network)
  const requestKey = `${network}|${hash}`
  const [tab, setTab] = useState<WorkspaceTab>(initialTab)
  const [txRetry, setTxRetry] = useState(0)
  const [sourcesRetry, setSourcesRetry] = useState(0)
  const [readinessRetry, setReadinessRetry] = useState(0)
  const txKey = `${requestKey}|${txRetry}`
  const sourcesKey = `${requestKey}|${sourcesRetry}`
  const readinessKey = `${requestKey}|${readinessRetry}`

  const [txState, setTxState] = useState<AsyncState<GnoTransaction>>({
    key: '',
    data: null,
    error: null,
    loading: true,
  })
  const [sourcesState, setSourcesState] = useState<AsyncState<TransactionSourcesResponse>>({
    key: '',
    data: null,
    error: null,
    loading: true,
  })
  const [readinessState, setReadinessState] = useState<AsyncState<ReconstructionReadinessResponse>>({
    key: '',
    data: null,
    error: null,
    loading: true,
  })

  const [selectedMessage, setSelectedMessage] = useState(0)
  const [activeRecord, setActiveRecord] = useState<ReconstructionRecord | null>(null)
  const [starting, setStarting] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)

  const [comparisonNonce, setComparisonNonce] = useState(0)
  const comparisonKey = `${requestKey}|${activeRecord?.reconstructionId ?? ''}|${activeRecord?.status ?? ''}|${comparisonNonce}`
  const [comparisonState, setComparisonState] = useState<AsyncState<TransactionComparison>>({
    key: '',
    data: null,
    error: null,
    loading: true,
  })

  useEffect(() => {
    let cancelled = false
    fetch(`/api/transaction?hash=${encodeURIComponent(hash)}&network=${network}`)
      .then(async (response) => {
        const body = await response.json()
        if (!response.ok) throw new Error(body.message ?? `Request failed (${response.status})`)
        return body.data as GnoTransaction
      })
      .then((data) => {
        if (!cancelled) setTxState({ key: txKey, data, error: null, loading: false })
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setTxState({
            key: txKey,
            data: null,
            error: caught instanceof Error ? caught.message : 'Could not read the transaction.',
            loading: false,
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [hash, network, txKey])

  useEffect(() => {
    let cancelled = false
    fetch(`/api/transaction/sources?hash=${encodeURIComponent(hash)}&network=${network}`)
      .then(async (response) => {
        const body = await response.json()
        if (!response.ok) throw new Error(body.message ?? `Request failed (${response.status})`)
        return body as TransactionSourcesResponse
      })
      .then((data) => {
        if (!cancelled) setSourcesState({ key: sourcesKey, data, error: null, loading: false })
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setSourcesState({
            key: sourcesKey,
            data: null,
            error: caught instanceof Error ? caught.message : 'Could not read source intelligence.',
            loading: false,
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [hash, network, sourcesKey])

  useEffect(() => {
    let cancelled = false
    fetch(`/api/transaction/reconstruction?hash=${encodeURIComponent(hash)}&network=${network}`)
      .then(async (response) => {
        const body = await response.json()
        if (!response.ok) throw new Error(body.message ?? `Request failed (${response.status})`)
        return body as ReconstructionReadinessResponse
      })
      .then((data) => {
        if (cancelled) return
        setReadinessState({ key: readinessKey, data, error: null, loading: false })
        setSelectedMessage(data.defaultMessageIndex)
        if (data.latestReconstruction) setActiveRecord(data.latestReconstruction)
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setReadinessState({
            key: readinessKey,
            data: null,
            error: caught instanceof Error ? caught.message : 'Could not read reconstruction readiness.',
            loading: false,
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [hash, network, readinessKey])

  // Poll one active reconstruction until it reaches a terminal state.
  useEffect(() => {
    if (!activeRecord) return
    if (activeRecord.status !== 'queued' && activeRecord.status !== 'running') return
    const id = activeRecord.reconstructionId
    let cancelled = false
    const tick = async () => {
      try {
        const response = await fetch(`/api/transaction/reconstruction/${encodeURIComponent(id)}`)
        const body = await response.json()
        if (cancelled || !response.ok || !body.record) return
        setActiveRecord(body.record as ReconstructionRecord)
      } catch {
        // Keep the last recorded state; polling will try again.
      }
    }
    const timer = setInterval(() => void tick(), 500)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [activeRecord])

  useEffect(() => {
    let cancelled = false
    const params = new URLSearchParams({ hash, network })
    if (activeRecord?.status === 'completed' && activeRecord.traceAvailable) {
      params.set('reconstructionId', activeRecord.reconstructionId)
    }
    fetch(`/api/transaction/comparison?${params.toString()}`)
      .then(async (response) => {
        const body = await response.json()
        if (!response.ok) throw new Error(body.message ?? `Comparison failed (${response.status})`)
        return body as TransactionComparison
      })
      .then((data) => {
        if (!cancelled) setComparisonState({ key: comparisonKey, data, error: null, loading: false })
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setComparisonState({
            key: comparisonKey,
            data: null,
            error: caught instanceof Error ? caught.message : 'Could not compare evidence.',
            loading: false,
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [hash, network, comparisonKey, activeRecord])

  const runReconstruction = async (messageIndex: number) => {
    setStarting(true)
    setRunError(null)
    try {
      const response = await fetch('/api/transaction/reconstruction', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hash,
          network,
          messageIndex,
          options: { ops: false, callStates: true },
        }),
      })
      const body = await response.json()
      if (!response.ok) {
        throw new Error(body.message ?? `Local reconstruction could not start (${response.status}).`)
      }
      setSelectedMessage(messageIndex)
      setActiveRecord(body.record as ReconstructionRecord)
    } catch (caught: unknown) {
      setRunError(caught instanceof Error ? caught.message : 'Local reconstruction could not start.')
    } finally {
      setStarting(false)
    }
  }

  const tx = txState.key === txKey ? txState.data : null
  const txLoading = txState.key !== txKey || txState.loading
  const txError = txState.key === txKey ? txState.error : null
  const sources = sourcesState.key === sourcesKey ? sourcesState.data : null
  const sourcesLoading = sourcesState.key !== sourcesKey || sourcesState.loading
  const sourcesError = sourcesState.key === sourcesKey ? sourcesState.error : null
  const readiness = readinessState.key === readinessKey ? readinessState.data : null
  const readinessLoading = readinessState.key !== readinessKey || readinessState.loading
  const readinessError = readinessState.key === readinessKey ? readinessState.error : null
  const comparison = comparisonState.key === comparisonKey ? comparisonState.data : null
  const comparisonLoading = comparisonState.key !== comparisonKey || comparisonState.loading
  const comparisonError = comparisonState.key === comparisonKey ? comparisonState.error : null
  const realmPath = tx?.messages.find((message) => message.realmPath)?.realmPath

  return (
    <div className="space-y-4">
      {txLoading && (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      )}

      {!txLoading && txError && (
        <div className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/10 p-4" role="alert">
          <div className="flex items-center gap-2 font-semibold text-destructive">
            <XCircle className="h-4 w-4" /> Cannot read this transaction
          </div>
          <p className="text-sm text-muted-foreground">{txError}</p>
          <p className="text-xs text-muted-foreground">
            RealmLens did not invent a result. Check the hash, the network, and that the node is reachable.
          </p>
          <Button variant="outline" size="sm" onClick={() => setTxRetry((value) => value + 1)} className="gap-2">
            <RefreshCw className="h-3.5 w-3.5" /> Retry transaction lookup
          </Button>
        </div>
      )}

      {!txLoading && tx && (
        <>
          <div className="rounded-lg border border-border bg-card p-3 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {tx.status === 'success' ? (
                <ToneBadge tone="green">
                  <CheckCircle2 className="h-3 w-3" /> success
                </ToneBadge>
              ) : (
                <ToneBadge tone="red">
                  <XCircle className="h-3 w-3" /> failed
                </ToneBadge>
              )}
              <span className="font-mono text-xs break-all text-muted-foreground">{tx.hash}</span>
              <ToneBadge tone="muted">{net.label}</ToneBadge>
              <ToneBadge tone="muted">{net.chainId}</ToneBadge>
            </div>
            <nav aria-label="Transaction intelligence sections" className="flex gap-1 overflow-x-auto pb-1" role="tablist">
              {TABS.map((item) => {
                const Icon = item.icon
                const active = tab === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(item.id)}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:bg-secondary hover:text-foreground'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" /> {item.label}
                  </button>
                )
              })}
            </nav>
          </div>

          {tab === 'overview' && (
            <div className="space-y-4" role="tabpanel" aria-label="Overview">
              <section className="rounded-lg border border-border bg-card p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h2 className="text-sm font-semibold">Transaction metadata</h2>
                  <div className="flex flex-wrap gap-1.5">
                    <ToneBadge tone="amber">
                      <ShieldAlert className="h-3 w-3" /> signer verification: not verified
                    </ToneBadge>
                    <ToneBadge tone="blue">decoded from transaction bytes</ToneBadge>
                  </div>
                </div>
                <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <dt className="text-xs text-muted-foreground">Block</dt>
                    <dd className="font-mono">{tx.block.height > 0 ? tx.block.height : 'unavailable'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Time</dt>
                    <dd className="font-mono text-xs break-all">{tx.block.time ?? 'unavailable'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Gas used / wanted</dt>
                    <dd className="font-mono">
                      {tx.gasUsed ?? 'unavailable'} / {tx.gasWanted ?? 'unavailable'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Fee</dt>
                    <dd className="font-mono break-all">{coinText(tx.fee)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Tx index in block</dt>
                    <dd className="font-mono">{tx.index ?? 'unavailable'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Signatures decoded</dt>
                    <dd className="font-mono">{tx.signatureCount ?? 'unavailable'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Memo</dt>
                    <dd className="font-mono text-xs break-all">{tx.memo ?? 'none'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Chain ID</dt>
                    <dd className="font-mono text-xs break-all">{tx.chainId}</dd>
                  </div>
                </dl>
                <div className="space-y-1">
                  <h3 className="text-xs font-semibold text-muted-foreground">Signers (decoded, unverified)</h3>
                  {tx.signers.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No signer could be decoded from the transaction bytes. Signature verification was not performed.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {tx.signers.map((signer) => (
                        <span
                          key={signer}
                          title={signer}
                          className="rounded border border-border bg-secondary px-2 py-1 font-mono text-xs"
                        >
                          {shortAddress(signer)}
                        </span>
                      ))}
                    </div>
                  )}
                  <p className="text-[11px] text-muted-foreground">
                    RealmLens decodes sender addresses from signed transaction bytes. It does not verify signatures
                    locally and does not claim on-chain signer verification.
                  </p>
                </div>
                {tx.evidence && (
                  <div className="flex flex-wrap gap-1.5">
                    <EvidenceTag label="transaction" value={tx.evidence.transaction} />
                    <EvidenceTag label="messages" value={tx.evidence.messages} />
                    <EvidenceTag label="events" value={tx.evidence.events} />
                    <EvidenceTag label="block" value={tx.evidence.block} />
                    <EvidenceTag label="balances" value={tx.evidence.balances} />
                    <EvidenceTag label="accounts" value={tx.evidence.accounts} />
                    <EvidenceTag label="realms" value={tx.evidence.realms} />
                  </div>
                )}
                <div className="flex flex-wrap gap-3 text-xs">
                  {realmPath ? (
                    <Link
                      href={gnowebRealmUrl(network, realmPath)}
                      target="_blank"
                      className="inline-flex items-center gap-1 text-primary hover:underline"
                    >
                      Open {realmPath} on gnoweb <ExternalLink className="h-3 w-3" />
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">
                      gnoweb has no transaction page, so this transaction is shown here only.
                    </span>
                  )}
                  <Link
                    href={`/trace/${encodeURIComponent(tx.hash)}`}
                    className="text-primary hover:underline"
                  >
                    Open legacy local trace for this hash
                  </Link>
                </div>
              </section>

              <section className="rounded-lg border border-border bg-card p-4 space-y-3">
                <h2 className="text-sm font-semibold">End-to-end workflow</h2>
                <ol className="grid grid-cols-1 gap-2 text-xs text-muted-foreground sm:grid-cols-3">
                  <li className="rounded border border-border bg-secondary/20 p-3">
                    <div className="font-semibold text-foreground">1. Verify decoded evidence</div>
                    <p className="mt-1">
                      Check messages, signers (unverified), events, balances and evidence tags on the Messages tab.
                    </p>
                  </li>
                  <li className="rounded border border-border bg-secondary/20 p-3">
                    <div className="font-semibold text-foreground">2. Inspect source & reproduce locally</div>
                    <p className="mt-1">
                      View bounded source files and digests, then run supported m_call messages as LOCAL REPRODUCTION.
                    </p>
                  </li>
                  <li className="rounded border border-border bg-secondary/20 p-3">
                    <div className="font-semibold text-foreground">3. Compare, analyze, debug</div>
                    <p className="mt-1">
                      Compare six dimensions, open the trace in Phase 3 analysis tabs, and link to the Phase 4 local
                      debugger.
                    </p>
                  </li>
                </ol>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => setTab('source')} className="gap-1.5">
                    <FileCode2 className="h-3.5 w-3.5" /> Source intelligence
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setTab('reconstruction')} className="gap-1.5">
                    <Cpu className="h-3.5 w-3.5" /> Reconstruction
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setTab('comparison')} className="gap-1.5">
                    <GitCompare className="h-3.5 w-3.5" /> Comparison
                  </Button>
                </div>
              </section>

              {tx.warnings.length > 0 && (
                <section className="rounded-lg border border-border bg-secondary/40 p-4 space-y-1">
                  <h2 className="text-sm font-semibold">Limits of this view</h2>
                  {tx.warnings.map((warning) => (
                    <p key={warning} className="text-xs text-muted-foreground">
                      {warning}
                    </p>
                  ))}
                </section>
              )}
            </div>
          )}

          {tab === 'messages' && (
            <div className="space-y-4" role="tabpanel" aria-label="Messages and evidence">
              {tx.error && (
                <section className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 space-y-2">
                  <h2 className="font-semibold">Execution error</h2>
                  <p className="text-sm font-mono break-all">{tx.error.message}</p>
                  <p className="text-xs text-muted-foreground">
                    Type: <span className="font-mono">{tx.error.type ?? 'not reported'}</span>
                  </p>
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs text-muted-foreground">
                    {tx.error.detail}
                  </pre>
                </section>
              )}

              <section className="rounded-lg border border-border bg-card p-4 space-y-3">
                <h2 className="text-sm font-semibold">Decoded messages</h2>
                <div className="space-y-2">
                  {tx.messages.map((message: GnoMessage) => (
                    <div key={message.index} className="rounded border border-border bg-secondary/30 p-3 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="rounded border border-accent/30 bg-accent/20 px-1.5 py-0.5 font-mono text-accent">
                          #{message.index} · {message.kind}
                        </span>
                        <span className="font-mono break-all">{message.label}</span>
                        {message.partial && <ToneBadge tone="amber">partial decode</ToneBadge>}
                      </div>
                      {message.realmPath && (
                        <div className="font-mono text-xs break-all text-muted-foreground">
                          {message.realmPath}
                          {message.functionName ? `.${message.functionName}` : ''}
                        </div>
                      )}
                      {message.args && message.args.length > 0 && (
                        <div className="font-mono text-xs break-all text-muted-foreground">
                          args: {message.args.join(', ')}
                        </div>
                      )}
                      {message.sender && (
                        <div className="font-mono text-xs break-all text-muted-foreground">
                          sender: {message.sender} <span className="font-sans">(decoded tx, unverified)</span>
                        </div>
                      )}
                      {message.coins.length > 0 && (
                        <div className="font-mono text-xs break-all text-muted-foreground">
                          coins: {coinText(message.coins)}
                        </div>
                      )}
                      {message.typeUrl && (
                        <div className="text-[11px] text-muted-foreground">type: {message.typeUrl}</div>
                      )}
                    </div>
                  ))}
                </div>
              </section>

              <section className="rounded-lg border border-border bg-card p-4 space-y-3">
                <h2 className="text-sm font-semibold">Events ({tx.events.length})</h2>
                {tx.events.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No events were reported by tx_result.</p>
                ) : (
                  <div className="space-y-1 font-mono text-xs break-all text-muted-foreground">
                    {tx.events.map((event, index) => (
                      <div key={index}>{formatEvent(event)}</div>
                    ))}
                  </div>
                )}
              </section>

              <section className="rounded-lg border border-border bg-card p-4 space-y-3">
                <h2 className="text-sm font-semibold">Execution logs</h2>
                {tx.logs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No execution log lines were reported.</p>
                ) : (
                  <div className="max-h-72 space-y-1 overflow-auto rounded border border-border bg-secondary/20 p-3 font-mono text-xs">
                    {tx.logs.map((line) => (
                      <div key={line.index} className="break-all">
                        <span className="text-muted-foreground">[{line.kind}]</span> {line.raw}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="rounded-lg border border-border bg-card p-4 space-y-3">
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <Database className="h-4 w-4" /> Balance changes
                </h2>
                {tx.balances.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No balance changes were available from RPC.</p>
                ) : (
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                    {tx.balances.map((change, index) => (
                      <div key={index} className="rounded border border-border bg-secondary/30 p-3 font-mono text-xs space-y-1">
                        <div>{shortAddress(change.address)}</div>
                        <div className="text-muted-foreground">
                          {change.denom}: {change.before ?? 'unavailable'} → {change.after ?? 'unavailable'}{' '}
                          {change.delta ? `(delta ${change.delta})` : ''}
                        </div>
                        <div className="text-muted-foreground">source: {change.source}</div>
                        {change.note && <div className="text-muted-foreground">{change.note}</div>}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {tx.accounts.length > 0 && (
                <section className="rounded-lg border border-border bg-card p-4 space-y-2">
                  <h2 className="text-sm font-semibold">Accounts</h2>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                    {tx.accounts.map((account) => (
                      <div key={account.address} className="rounded border border-border bg-secondary/30 p-3 font-mono text-xs">
                        <div className="break-all">{account.address}</div>
                        <div className="text-muted-foreground">
                          account #{account.accountNumber ?? 'unavailable'} · sequence {account.sequence ?? 'unavailable'} ·{' '}
                          {account.source}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}

          {tab === 'source' && (
            <div role="tabpanel" aria-label="Source">
              <SourcePanel
                hash={hash}
                network={network}
                sources={sources}
                loading={sourcesLoading}
                error={sourcesError}
                onRetry={() => setSourcesRetry((value) => value + 1)}
              />
            </div>
          )}

          {tab === 'reconstruction' && (
            <div role="tabpanel" aria-label="Reconstruction">
              <ReconstructionPanel
                hash={hash}
                network={network}
                tx={tx}
                readiness={readiness}
                loading={readinessLoading}
                error={readinessError}
                onRetry={() => setReadinessRetry((value) => value + 1)}
                selectedMessage={selectedMessage}
                onSelectMessage={setSelectedMessage}
                activeRecord={activeRecord}
                starting={starting}
                runError={runError}
                onRun={(index) => void runReconstruction(index)}
                onViewComparison={() => setTab('comparison')}
              />
            </div>
          )}

          {tab === 'comparison' && (
            <div role="tabpanel" aria-label="Comparison">
              <ComparisonPanel
                hash={hash}
                network={network}
                comparison={comparison}
                loading={comparisonLoading}
                error={comparisonError}
                onReload={() => setComparisonNonce((value) => value + 1)}
              />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-secondary/20 p-3 text-xs">
            {activeRecord ? (
              <>
                <Link
                  href={`/debug?reconstruction=${encodeURIComponent(activeRecord.reconstructionId)}`}
                  className="inline-flex items-center gap-1.5 text-primary hover:underline"
                >
                  <Bug className="h-3.5 w-3.5" /> Local debugger context
                </Link>
                {activeRecord.traceId && activeRecord.traceAvailable && (
                  <Link
                    href={`/trace/${encodeURIComponent(activeRecord.traceId)}`}
                    className="inline-flex items-center gap-1.5 text-primary hover:underline"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> Reconstruction trace
                  </Link>
                )}
              </>
            ) : (
              <span className="text-muted-foreground">
                Debugger and trace links appear after a reconstruction record exists for this transaction.
              </span>
            )}
            <span className="text-muted-foreground">
              <AlertTriangle className="mr-1 inline h-3 w-3" /> Local-only execution; no hosted execution and no mainnet
              transaction is sent.
            </span>
          </div>
        </>
      )}
    </div>
  )
}
