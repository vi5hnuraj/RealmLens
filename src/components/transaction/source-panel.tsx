'use client'

import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, FileCode2, Loader2, RefreshCw, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { GnoNetworkId } from '@/types/gno'
import type { TransactionSourcesResponse } from '@/types/transaction-intelligence'
import { ToneBadge, humanize, sourceTone } from './badges'

interface SourceViewerState {
  realm: string
  file: string
  loading: boolean
  error: string | null
  text: string | null
  provenance: string | null
  source: 'chain' | 'local' | null
  checkedHeight: number | null
  highlightLine: number | null
}

export function SourcePanel({
  hash,
  network,
  sources,
  loading,
  error,
  onRetry,
}: {
  hash: string
  network: GnoNetworkId
  sources: TransactionSourcesResponse | null
  loading: boolean
  error: string | null
  onRetry: () => void
}) {
  const [viewer, setViewer] = useState<SourceViewerState | null>(null)
  const viewerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!viewer?.text || !viewer.highlightLine) return
    const target = viewerRef.current?.querySelector(`[data-line="${viewer.highlightLine}"]`)
    target?.scrollIntoView({ block: 'center' })
  }, [viewer?.text, viewer?.highlightLine, viewer?.file, viewer?.realm])

  const openFile = async (realm: string, file: string, line: number | null = null) => {
    setViewer({
      realm,
      file,
      loading: true,
      error: null,
      text: null,
      provenance: null,
      source: null,
      checkedHeight: null,
      highlightLine: line,
    })
    try {
      const params = new URLSearchParams({ hash, network, realm, file })
      const response = await fetch(`/api/transaction/source-file?${params.toString()}`)
      const body = await response.json()
      if (!response.ok) {
        throw new Error(body.message ?? `Could not read source (${response.status}).`)
      }
      setViewer({
        realm,
        file,
        loading: false,
        error: null,
        text: typeof body.text === 'string' ? body.text : '',
        provenance: typeof body.provenance === 'string' ? body.provenance : null,
        source: body.source === 'chain' || body.source === 'local' ? body.source : null,
        checkedHeight: typeof body.checkedHeight === 'number' ? body.checkedHeight : null,
        highlightLine: line,
      })
    } catch (caught: unknown) {
      setViewer({
        realm,
        file,
        loading: false,
        error: caught instanceof Error ? caught.message : 'Could not read source.',
        text: null,
        provenance: null,
        source: null,
        checkedHeight: null,
        highlightLine: line,
      })
    }
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading source intelligence...
      </div>
    )
  }
  if (error) {
    return (
      <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4" role="alert">
        <div className="flex items-center gap-2 font-semibold text-destructive">
          <XCircle className="h-4 w-4" /> Source intelligence unavailable
        </div>
        <p className="text-sm text-muted-foreground">{error}</p>
        <Button variant="outline" size="sm" onClick={onRetry} className="gap-2">
          <RefreshCw className="h-3.5 w-3.5" /> Retry
        </Button>
      </div>
    )
  }
  if (!sources) return null

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">Source intelligence</h2>
            <p className="mt-1 max-w-3xl text-xs text-muted-foreground">
              Local package source is checked against real chain evidence (transaction package payload or{' '}
              <span className="font-mono">vm/qfile</span> queries). No file is marked verified without a SHA-256 match.
              Raw filesystem paths are never shown.
            </p>
          </div>
          <span className="text-[11px] text-muted-foreground">checked {sources.checkedAt}</span>
        </div>
        {sources.warnings.length > 0 && (
          <div className="mt-3 space-y-1 rounded border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
            {sources.warnings.map((warning) => (
              <div key={warning} className="flex gap-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{warning}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {sources.realms.length === 0 && (
        <div className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
          This transaction has no realm or package source target. Source intelligence is unavailable, and no source
          evidence is fabricated.
        </div>
      )}

      {sources.realms.map((realm) => (
        <section key={realm.path} className="rounded-lg border border-border bg-card p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="font-mono text-sm break-all">{realm.path}</h3>
              <div className="mt-1 flex flex-wrap gap-1.5 text-[11px]">
                {realm.roles.map((role) => (
                  <ToneBadge key={role} tone="blue">
                    role: {role}
                  </ToneBadge>
                ))}
                {realm.existsOnChain !== null && (
                  <ToneBadge tone={realm.existsOnChain ? 'green' : 'muted'}>
                    on-chain package: {realm.existsOnChain ? 'found' : 'not found'}
                  </ToneBadge>
                )}
              </div>
            </div>
            <ToneBadge tone={sourceTone(realm.source.status)}>{humanize(realm.source.status)}</ToneBadge>
          </div>

          <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
            <div className="rounded border border-border bg-secondary/30 p-2">
              <dt className="text-muted-foreground">Provenance</dt>
              <dd className="mt-1 font-mono break-all">{realm.source.provenance}</dd>
            </div>
            <div className="rounded border border-border bg-secondary/30 p-2">
              <dt className="text-muted-foreground">Checked height</dt>
              <dd className="mt-1 font-mono">
                {realm.source.checkedHeight === null ? 'latest (tip)' : realm.source.checkedHeight}
              </dd>
            </div>
            <div className="rounded border border-border bg-secondary/30 p-2">
              <dt className="text-muted-foreground">Attempted heights</dt>
              <dd className="mt-1 font-mono break-all">
                {realm.source.attemptedHeights.length
                  ? realm.source.attemptedHeights.map((height) => (height === null ? 'tip' : height)).join(', ')
                  : 'none'}
              </dd>
            </div>
          </dl>

          {realm.source.notes.length > 0 && (
            <div className="space-y-1 rounded border border-border bg-secondary/20 p-3 text-xs text-muted-foreground">
              {realm.source.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </div>
          )}
          {realm.source.mismatchedFiles.length > 0 && (
            <div className="rounded border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
              Local/chain digest mismatch for: {realm.source.mismatchedFiles.join(', ')}. A local run would execute the
              local bytes, not the verified chain bytes.
            </div>
          )}

          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-muted-foreground">Package files</h4>
            {realm.source.files.length === 0 ? (
              <p className="text-xs text-muted-foreground">No package files were discovered from chain or local evidence.</p>
            ) : (
              <div className="space-y-2">
                {realm.source.files.map((file) => (
                  <div key={file.file} className="rounded border border-border bg-secondary/20 p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-mono break-all">
                        <FileCode2 className="h-3.5 w-3.5 shrink-0" /> {file.file}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <ToneBadge tone={sourceTone(file.status)}>{humanize(file.status)}</ToneBadge>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-6 px-2 text-[11px]"
                          onClick={() => void openFile(realm.path, file.file)}
                        >
                          View source
                        </Button>
                      </div>
                    </div>
                    <dl className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <dt className="text-muted-foreground">Local SHA-256</dt>
                        <dd className="font-mono break-all">{file.localSha256 ?? 'not available'}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Chain SHA-256</dt>
                        <dd className="font-mono break-all">{file.chainSha256 ?? 'not available'}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Local provenance</dt>
                        <dd>{file.localProvenance ?? 'none'}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Checked height / bytes</dt>
                        <dd className="font-mono">
                          {file.checkedHeight === null
                            ? 'tip'
                            : file.checkedHeight === undefined
                              ? 'not queried'
                              : file.checkedHeight}{' '}
                          · local {file.localBytes ?? 'n/a'} B / chain {file.chainBytes ?? 'n/a'} B
                        </dd>
                      </div>
                    </dl>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-muted-foreground">Functions & locations</h4>
            {realm.functions === null || realm.functions.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Exported functions are unavailable from vm/qfuncs. No function list is guessed.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {realm.functions.map((name) => {
                  const locations = realm.source.functionLocations[name] ?? []
                  return (
                    <div key={name} className="rounded border border-border bg-secondary/20 p-2 text-xs">
                      <div className="font-mono break-all">{name}</div>
                      {locations.length === 0 ? (
                        <div className="mt-1 text-muted-foreground">location unavailable</div>
                      ) : (
                        <div className="mt-1 flex flex-wrap gap-2">
                          {locations.map((location) => (
                            <button
                              key={`${location.file}:${location.line}`}
                              type="button"
                              onClick={() => void openFile(realm.path, location.file, location.line)}
                              className="font-mono text-primary hover:underline"
                            >
                              {location.file}:{location.line}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </section>
      ))}

      {viewer && (
        <div ref={viewerRef} className="overflow-hidden rounded-lg border border-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary px-3 py-2 text-xs">
            <div className="min-w-0">
              <div className="font-mono break-all">
                {viewer.realm}/{viewer.file}
              </div>
              {!viewer.loading && !viewer.error && (
                <div className="mt-0.5 flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                  <span>source: {viewer.source ?? 'unavailable'}</span>
                  <span>· provenance: {viewer.provenance ?? 'none'}</span>
                  <span>· checked height: {viewer.checkedHeight === null ? 'n/a' : viewer.checkedHeight}</span>
                </div>
              )}
            </div>
            <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => setViewer(null)}>
              Close viewer
            </Button>
          </div>
          {viewer.loading && (
            <div className="flex items-center gap-2 p-4 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading bounded source read...
            </div>
          )}
          {viewer.error && (
            <div className="p-4 text-xs text-destructive" role="alert">
              {viewer.error}
            </div>
          )}
          {viewer.text !== null && (
            <div className="max-h-[28rem] overflow-auto font-mono text-xs">
              <pre className="min-w-full p-0">
                {viewer.text.split('\n').map((line, index) => {
                  const lineNumber = index + 1
                  const highlighted = viewer.highlightLine === lineNumber
                  return (
                    <div
                      key={lineNumber}
                      data-line={lineNumber}
                      className={`grid grid-cols-[3.5rem_minmax(0,1fr)] ${highlighted ? 'bg-primary/15' : ''}`}
                    >
                      <span className="select-none border-r border-border px-2 text-right text-muted-foreground">
                        {lineNumber}
                      </span>
                      <span className="whitespace-pre-wrap break-all px-3">{line || ' '}</span>
                    </div>
                  )
                })}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
