'use client'

import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bug,
  CornerDownRight,
  Layers,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Square,
  Terminal,
} from 'lucide-react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { Panel, Pill, InfoBlock, EmptyBlock, LoadingBlock } from '@/components/analysis/shared'
import { ValueTree } from '@/components/value-tree'
import type {
  DebugBreakpointInput,
  DebugCreateResult,
  DebugPackageInfo,
  DebugSession,
  DebugSourceContent,
  DebugState,
} from '@/types/debug'
import type { ReconstructionRecord } from '@/types/transaction-intelligence'
import {
  applyState,
  controlsFor,
  currentSourceFile,
  reasonLabel,
  statusLabel,
  statusTone,
  toggleBreakpoint,
  unavailableMessage,
} from '@/lib/debug/session'

interface PackagesError {
  code?: string
  status?: number
  message: string
}

interface SourceLoad {
  key: string
  loading: boolean
  data?: DebugSourceContent
  error?: string
}

function ToolButton({
  onClick,
  disabled,
  title,
  children,
  tone = 'neutral',
}: {
  onClick: () => void
  disabled?: boolean
  title?: string
  children: React.ReactNode
  tone?: 'neutral' | 'primary'
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40 ${
        tone === 'primary'
          ? 'border-primary bg-primary text-primary-foreground hover:bg-primary/90'
          : 'border-border bg-secondary text-foreground hover:bg-secondary/70'
      }`}
    >
      {children}
    </button>
  )
}

function UnavailablePanel({
  error,
  onRetry,
}: {
  error: PackagesError
  onRetry: () => void
}) {
  const unavailable = unavailableMessage(error.code, error.status)
  const isUnavailable = unavailable !== null
  return (
    <div
      role="alert"
      className={`rounded-lg border p-4 text-sm ${
        isUnavailable ? 'border-amber-500/40 bg-amber-500/10' : 'border-rose-500/40 bg-rose-500/10'
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <AlertTriangle className="h-4 w-4 text-amber-300" />
        <span className="font-semibold">
          {isUnavailable ? 'Debugger unavailable' : 'Could not load debug packages'}
        </span>
        {error.code && <Pill tone="amber">{error.code}</Pill>}
        {error.status !== undefined && (
          <span className="font-mono text-xs text-muted-foreground">HTTP {error.status}</span>
        )}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-foreground/90 break-words">
        {isUnavailable ? unavailable : error.message}
      </p>
      {isUnavailable && (
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
          To run it locally: use <span className="font-mono">npm run dev</span> from the repository with Go
          installed, or set <span className="font-mono">GNOLENS_BIN</span> to a built{' '}
          <span className="font-mono">gnolens</span> binary. Existing traces, analysis, comparison, security
          and diagnosis pages still work.
        </p>
      )}
      <button
        type="button"
        onClick={onRetry}
        className="mt-3 inline-flex items-center gap-1.5 rounded border border-border bg-background/60 px-2.5 py-1 text-xs hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <RefreshCw className="h-3 w-3" /> Retry
      </button>
    </div>
  )
}

export default function DebugWorkspace() {
  const router = useRouter()
  const search = useSearchParams()
  const reconstructionParam = (search.get('reconstruction') ?? '').trim()
  const [reconstructionContext, setReconstructionContext] = useState<ReconstructionRecord | null>(null)
  const [reconstructionError, setReconstructionError] = useState('')
  const [packages, setPackages] = useState<DebugPackageInfo[] | null>(null)
  const [packagesError, setPackagesError] = useState<PackagesError | null>(null)
  const [packagesReload, setPackagesReload] = useState(0)
  const [packageId, setPackageId] = useState('')
  const [creating, setCreating] = useState(false)
  const [session, setSession] = useState<DebugSession | null>(null)
  const [stopping, setStopping] = useState(false)
  const [pendingCount, setPendingCount] = useState(0)
  const [optimisticRunning, setOptimisticRunning] = useState(false)
  const [actionError, setActionError] = useState('')
  const [selectedFrame, setSelectedFrame] = useState(0)
  const [activeSource, setActiveSource] = useState<{ pkgPath: string; file: string } | null>(null)
  const [sourceLoad, setSourceLoad] = useState<SourceLoad>({ key: '', loading: false })
  const [busyBreakpoints, setBusyBreakpoints] = useState(false)
  const lastLocRef = useRef('')

  const sessionId = session?.id ?? ''
  const sessionToken = session?.token ?? ''
  const stateStatus = session?.state.status ?? null
  const sourcePkg = activeSource?.pkgPath ?? ''
  const sourceFile = activeSource?.file ?? ''

  useEffect(() => {
    if (!reconstructionParam) return
    let cancelled = false
    fetch(`/api/transaction/reconstruction/${encodeURIComponent(reconstructionParam)}`)
      .then(async (response) => {
        const body = await response.json()
        if (cancelled) return
        if (!response.ok) {
          setReconstructionError(body.message ?? 'Could not load the reconstruction context.')
          return
        }
        setReconstructionContext((body.record ?? null) as ReconstructionRecord | null)
      })
      .catch(() => {
        if (!cancelled) setReconstructionError('Could not reach the reconstruction record API.')
      })
    return () => {
      cancelled = true
    }
  }, [reconstructionParam])

  useEffect(() => {
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) {
        setPackages(null)
        setPackagesError(null)
      }
    })
    fetch('/api/debug/packages')
      .then(async (response) => {
        const body = await response.json()
        if (cancelled) return
        if (!response.ok) {
          setPackagesError({
            code: body.code,
            status: response.status,
            message: body.message ?? body.error ?? 'Could not load debug packages.',
          })
          return
        }
        const list = (body.packages ?? []) as DebugPackageInfo[]
        setPackages(list)
        setPackageId((previous) => {
          if (reconstructionContext) {
            const target = reconstructionContext.inputs.package
            const match = list.find((item) => item.pkgPath === target)
            if (match) return match.id
          }
          if (previous && list.some((item) => item.id === previous)) return previous
          return list.find((item) => item.id === 'debugstep')?.id ?? list[0]?.id ?? ''
        })
      })
      .catch(() => {
        if (!cancelled) {
          setPackagesError({ message: 'Could not reach the debugger engine.' })
        }
      })
    return () => {
      cancelled = true
    }
  }, [packagesReload, reconstructionContext])

  // Move the source viewer and selected frame to the new VM location when it changes.
  useEffect(() => {
    if (!session) {
      lastLocRef.current = ''
      return
    }
    const match = currentSourceFile(session.state)
    const key = `${match?.pkgPath ?? ''}|${match?.file ?? ''}|${session.state.location.line ?? 0}`
    	    if (key !== lastLocRef.current) {
      lastLocRef.current = key
      queueMicrotask(() => {
        if (match) {
          setActiveSource((previous) =>
            previous && previous.pkgPath === match.pkgPath && previous.file === match.file ? previous : match,
          )
        }
        setSelectedFrame(0)
      })
    }
  }, [session])

  // Load the source file for the selected tab through the owned session route.
  useEffect(() => {
    if (!sessionId || !sessionToken || !sourcePkg || !sourceFile) return
    const key = `${sourcePkg}|${sourceFile}`
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) setSourceLoad({ key, loading: true })
    })
    const query = new URLSearchParams({ pkgPath: sourcePkg, file: sourceFile })
    fetch(`/api/debug/sessions/${encodeURIComponent(sessionId)}/source?${query.toString()}`, {
      headers: { 'x-debug-token': sessionToken },
    })
      .then(async (response) => {
        const body = await response.json()
        if (cancelled) return
        if (!response.ok) {
          setSourceLoad({
            key,
            loading: false,
            error: body.message ?? 'Source is not available for this location.',
          })
          return
        }
        setSourceLoad({ key, loading: false, data: body as DebugSourceContent })
      })
      .catch(() => {
        if (!cancelled) {
          setSourceLoad({ key, loading: false, error: 'Source is not available for this location.' })
        }
      })
    return () => {
      cancelled = true
    }
  }, [sessionId, sessionToken, sourcePkg, sourceFile])

  // Poll only while running; a paused or finished session does not poll.
  useEffect(() => {
    if (!sessionId || !sessionToken || stateStatus !== 'running') return
    let cancelled = false
    const timer = setInterval(() => {
      fetch(`/api/debug/sessions/${encodeURIComponent(sessionId)}`, {
        headers: { 'x-debug-token': sessionToken },
      })
        .then(async (response) => {
          if (cancelled || !response.ok) return
          const next = (await response.json()) as DebugState
          setSession((previous) =>
            previous && previous.id === sessionId
              ? { ...previous, state: applyState(previous.state, next) }
              : previous,
          )
        })
        .catch(() => {
          // The next poll or command reports a lost engine.
        })
    }, 500)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [sessionId, sessionToken, stateStatus])

  async function startSession() {
    if (!packageId || creating) return
    setCreating(true)
    setActionError('')
    setSourceLoad({ key: '', loading: false })
    try {
      const response = await fetch('/api/debug/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ packageId }),
      })
      const body = await response.json()
      if (!response.ok) {
        if (unavailableMessage(body.code, response.status)) {
          setPackagesError({
            code: body.code,
            status: response.status,
            message: body.message ?? body.error ?? 'The debugger is not available.',
          })
        } else {
          setActionError(body.message ?? body.error ?? 'Could not start the debugger session.')
        }
        return
      }
      const created = body as DebugCreateResult
      const state = created.state
      const match =
        currentSourceFile(state) ??
        state.files.find((item) => item.pkgPath === state.pkgPath) ??
        state.files[0] ??
        null
      setSession({ id: created.sessionId, token: created.token, state })
      setSelectedFrame(0)
      setOptimisticRunning(false)
      if (match) {
        setActiveSource({ pkgPath: match.pkgPath, file: match.file })
        lastLocRef.current = `${match.pkgPath}|${match.file}|${state.location.line ?? 0}`
      } else {
        setActiveSource(null)
      }
    } catch {
      setActionError('Could not reach the debugger engine.')
    } finally {
      setCreating(false)
    }
  }

  async function runControl(action: 'continue' | 'pause' | 'stepInto' | 'stepOver' | 'stepOut') {
    if (!session) return
    const id = session.id
    const token = session.token
    setActionError('')
    setPendingCount((count) => count + 1)
    if (action === 'continue') setOptimisticRunning(true)
    try {
      const response = await fetch(`/api/debug/sessions/${encodeURIComponent(id)}/command`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-debug-token': token },
        body: JSON.stringify({ action }),
      })
      const body = await response.json()
      if (!response.ok) {
        setActionError(body.message ?? body.error ?? 'The debugger command failed.')
        return
      }
      const next = body as DebugState
      setSession((previous) =>
        previous && previous.id === id
          ? { ...previous, state: applyState(previous.state, next) }
          : previous,
      )
    } catch {
      setActionError('Could not reach the debugger engine.')
    } finally {
      setPendingCount((count) => Math.max(0, count - 1))
      if (action === 'continue') setOptimisticRunning(false)
    }
  }

  async function updateBreakpoints(next: DebugBreakpointInput[]) {
    if (!session || busyBreakpoints) return
    const id = session.id
    const token = session.token
    setBusyBreakpoints(true)
    setActionError('')
    try {
      const response = await fetch(`/api/debug/sessions/${encodeURIComponent(id)}/breakpoints`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-debug-token': token },
        body: JSON.stringify({ breakpoints: next }),
      })
      const body = await response.json()
      if (!response.ok) {
        setActionError(body.message ?? body.error ?? 'Could not update breakpoints.')
        return
      }
      const nextState = body as DebugState
      setSession((previous) =>
        previous && previous.id === id
          ? { ...previous, state: applyState(previous.state, nextState) }
          : previous,
      )
    } catch {
      setActionError('Could not reach the debugger engine.')
    } finally {
      setBusyBreakpoints(false)
    }
  }

  async function endSession() {
    if (!session || stopping) return
    const id = session.id
    const token = session.token
    setStopping(true)
    setActionError('')
    try {
      const response = await fetch(`/api/debug/sessions/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'x-debug-token': token },
      })
      if (response.ok || response.status === 404 || response.status === 403) {
        setSession(null)
        setActiveSource(null)
        setSourceLoad({ key: '', loading: false })
        setOptimisticRunning(false)
        setSelectedFrame(0)
        lastLocRef.current = ''
        return
      }
      const body = await response.json()
      setActionError(body.message ?? body.error ?? 'Could not stop the debugger session.')
    } catch {
      setActionError('Could not reach the debugger engine.')
    } finally {
      setStopping(false)
    }
  }

  function toggleLineBreakpoint(line: number) {
    if (!session || !activeSource || busyBreakpoints) return
    const current: DebugBreakpointInput[] = session.state.breakpoints.map((bp) => ({
      pkgPath: bp.pkgPath,
      file: bp.file,
      line: bp.line,
    }))
    const activeKey = `${activeSource.pkgPath}|${activeSource.file}`
    const sameFile = current.filter((bp) => `${bp.pkgPath ?? ''}|${bp.file}` === activeKey)
    const otherFiles = current.filter((bp) => `${bp.pkgPath ?? ''}|${bp.file}` !== activeKey)
    const toggled = toggleBreakpoint(sameFile, {
      pkgPath: activeSource.pkgPath,
      file: activeSource.file,
      line,
    })
    void updateBreakpoints([...otherFiles, ...toggled])
  }

  const state = session?.state ?? null
  const pending = pendingCount > 0
  const effectiveStatus =
    state && pending && optimisticRunning && state.status === 'paused' ? 'running' : state?.status ?? null
  const controls = controlsFor(effectiveStatus, pending, stopping)
  const currentFrame = state
    ? state.frames.find((frame) => frame.index === selectedFrame) ?? state.frames[0] ?? null
    : null
  const frameAtTopLevel = !state || state.frames.length <= 1
  const activeKey = activeSource ? `${activeSource.pkgPath}|${activeSource.file}` : ''
  const sourceReady = sourceLoad.key === activeKey && !sourceLoad.loading ? sourceLoad : null
  const sourceContent = sourceReady?.data ?? null
  const sourceError = sourceReady?.error ?? ''
  const sourceLines = sourceContent
    ? sourceContent.text.split('\n').slice(0, Math.max(1, sourceContent.lineCount))
    : []
  const location = state?.location
  const isCurrentFile =
    !!activeSource &&
    !!location?.available &&
    location.pkgPath === activeSource.pkgPath &&
    location.file === activeSource.file
  const localBreakpoints =
    state && activeSource
      ? state.breakpoints.filter(
          (bp) => bp.file === activeSource.file && (!bp.pkgPath || bp.pkgPath === activeSource.pkgPath),
        )
      : []
  const breakpointLines = new Set(localBreakpoints.map((bp) => bp.line))
  const canEditBreakpoints =
    !!session && !busyBreakpoints && !controls.isTerminal && !stopping
  const selectedPackage = packages?.find((item) => item.id === packageId) ?? null
  const statusText = !state
    ? ''
    : optimisticRunning && state.status === 'paused'
      ? 'Running until the next breakpoint or pause point.'
      : state.status === 'running'
        ? 'VM is running. Pause takes effect at the next source line.'
        : reasonLabel(state.reason, state.location) || statusLabel(state.status)

  return (
    <div className="flex min-h-screen w-full flex-col overflow-x-hidden">
      <header className="sticky top-0 z-20 border-b border-border bg-card">
        <div className="container mx-auto max-w-full px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => router.push('/')}
              className="inline-flex items-center gap-2 rounded px-2 py-1 text-sm font-medium hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <ArrowLeft className="h-4 w-4" /> Back
            </button>
            <h1 className="flex items-center gap-2 font-mono text-lg font-semibold sm:text-xl">
              <Bug className="h-5 w-5 text-primary" /> RealmLens Debugger
            </h1>
            <span className="hidden rounded border border-border bg-secondary px-2 py-0.5 font-mono text-[11px] text-muted-foreground md:inline">
              local GnoVM session
            </span>
          </div>
          <p className="mt-2 max-w-3xl text-xs text-muted-foreground">
            Interactive local debugging with the real GnoVM debugger hook. Sessions run fixture packages from
            the repository; no RPC node, hosted execution or mainnet state is used.
          </p>
        </div>
      </header>

      <main className="container mx-auto w-full max-w-full flex-1 space-y-5 px-4 py-6 sm:py-8">
        {reconstructionParam && (
          <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 text-xs text-sky-100">
            {reconstructionError ? (
              <div role="alert">{reconstructionError}</div>
            ) : reconstructionContext ? (
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Pill tone="blue">LOCAL REPRODUCTION context</Pill>
                  <span className="font-mono break-all">{reconstructionContext.reconstructionId}</span>
                </div>
                <div className="break-all">
                  Target: <span className="font-mono">{reconstructionContext.inputs.package}.{reconstructionContext.inputs.function}</span>{' '}
                  (message #{reconstructionContext.messageIndex}, {reconstructionContext.status})
                </div>
                <div className="text-muted-foreground">
                  This link preselects the matching local fixture package in the existing main-entry debugger. The
                  reconstruction call arguments are shown on the transaction page; this debugger session still starts at
                  the package entry point.
                </div>
                <div className="flex flex-wrap gap-3">
                  <Link
                    href={`/transaction/${encodeURIComponent(reconstructionContext.txHash)}?network=${encodeURIComponent(reconstructionContext.network)}&tab=reconstruction`}
                    className="text-primary hover:underline"
                  >
                    Back to transaction reconstruction
                  </Link>
                  {reconstructionContext.traceId && reconstructionContext.traceAvailable && (
                    <Link
                      href={`/trace/${encodeURIComponent(reconstructionContext.traceId)}`}
                      className="text-primary hover:underline"
                    >
                      Open reconstruction trace
                    </Link>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading reconstruction context...
              </div>
            )}
          </div>
        )}
        {packagesError ? (
          <UnavailablePanel
            error={packagesError}
            onRetry={() => {
              setPackagesError(null)
              setPackagesReload((value) => value + 1)
            }}
          />
        ) : (
          <>
            {!session && (
              <Panel
                title="Start a local debugging session"
                subtitle="Choose a safe fixture package. The VM pauses at the first real source line of main."
              >
                <div className="space-y-4 p-4">
                  {packages === null ? (
                    <LoadingBlock label="Loading local debug packages..." />
                  ) : packages.length === 0 ? (
                    <EmptyBlock>
                      No debug fixture packages were found under the local debug root. Add a package folder with
                      a <span className="font-mono">.gno</span> file, or set{' '}
                      <span className="font-mono">REALMLENS_DEBUG_ROOT</span>.
                    </EmptyBlock>
                  ) : (
                    <>
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                        <label
                          htmlFor="debug-package"
                          className="min-w-0 flex-1 text-xs font-medium text-muted-foreground"
                        >
                          Package
                          <select
                            id="debug-package"
                            value={packageId}
                            onChange={(event) => setPackageId(event.target.value)}
                            disabled={creating}
                            className="mt-1 w-full min-w-0 rounded-md border border-border bg-secondary px-3 py-2 font-mono text-xs text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                          >
                            {packages.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.id} — {item.pkgPath}
                              </option>
                            ))}
                          </select>
                        </label>
                        <ToolButton
                          tone="primary"
                          onClick={() => void startSession()}
                          disabled={creating || !packageId}
                          title="Start a local GnoVM session paused at entry."
                        >
                          {creating ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Play className="h-3.5 w-3.5" />
                          )}
                          {creating ? 'Starting...' : 'Start debugging'}
                        </ToolButton>
                      </div>
                      {selectedPackage && (
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="font-mono break-all">{selectedPackage.pkgPath}</span>
                          <span>·</span>
                          <span>
                            {selectedPackage.files.map((file) => file.file).join(', ')}
                          </span>
                        </div>
                      )}
                      <div className="rounded-lg border border-border bg-secondary/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
                        The debugger starts the real GnoVM machine for this package. Package loading and{' '}
                        <span className="font-mono">init</span> run first; the session then pauses before{' '}
                        <span className="font-mono">main</span> executes. Set breakpoints after the session
                        starts, then Continue.
                      </div>
                      {actionError && (
                        <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-100 break-words">
                          {actionError}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </Panel>
            )}

            {session && state && (
              <>
                <Panel
                  title={`Session · ${state.packageId}`}
                  subtitle={`${state.pkgPath} · session ${state.sessionId}`}
                  right={<Pill tone={statusTone(effectiveStatus)}>{statusLabel(effectiveStatus)}</Pill>}
                >
                  <div className="space-y-3 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Pill tone={statusTone(effectiveStatus)}>{statusLabel(effectiveStatus)}</Pill>
                      <span role="status" aria-live="polite" className="min-w-0 text-xs text-muted-foreground break-words">
                        {statusText}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <ToolButton
                        tone="primary"
                        onClick={() => void runControl('continue')}
                        disabled={!controls.canContinue}
                        title="Run to the next breakpoint, program end, or until paused."
                      >
                        <Play className="h-3.5 w-3.5" /> Continue
                      </ToolButton>
                      <ToolButton
                        onClick={() => void runControl('pause')}
                        disabled={!controls.canPause}
                        title="Pause at the next source line."
                      >
                        <Pause className="h-3.5 w-3.5" /> Pause
                      </ToolButton>
                      <ToolButton
                        onClick={() => void runControl('stepInto')}
                        disabled={!controls.canStep}
                        title="Step into the next called function at the next source line."
                      >
                        <CornerDownRight className="h-3.5 w-3.5" /> Step Into
                      </ToolButton>
                      <ToolButton
                        onClick={() => void runControl('stepOver')}
                        disabled={!controls.canStep}
                        title="Step over the next source line without stopping inside calls."
                      >
                        <ArrowDown className="h-3.5 w-3.5" /> Step Over
                      </ToolButton>
                      <ToolButton
                        onClick={() => void runControl('stepOut')}
                        disabled={!controls.canStep || frameAtTopLevel}
                        title={
                          frameAtTopLevel
                            ? 'Step Out is not available at the top-level frame: there is no caller to return to.'
                            : 'Run until the current function returns to its caller.'
                        }
                      >
                        <ArrowUp className="h-3.5 w-3.5" /> Step Out
                      </ToolButton>
                      <ToolButton
                        onClick={() => void endSession()}
                        disabled={controls.isTerminal ? stopping : !controls.canStop}
                        title={controls.isTerminal ? 'Close this session and return to package selection.' : 'Stop the VM safely and remove the session.'}
                      >
                        <Square className="h-3.5 w-3.5" /> {controls.isTerminal ? 'Close session' : 'Stop'}
                      </ToolButton>
                      {optimisticRunning && (
                        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Running...
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs text-muted-foreground">
                      <span>
                        Location:{' '}
                        {location?.available && location.file
                          ? `${location.file}:${location.line}`
                          : 'source unavailable'}
                      </span>
                      <span>
                        Frame: {state.frames.length > 0 ? `0 of ${state.frameCount}` : 'none'}
                      </span>
                      <span>Checkpoints: {state.steps}</span>
                    </div>

                    {state.status === 'paused' && frameAtTopLevel && (
                      <p className="text-[11px] text-muted-foreground">
                        Step Out is disabled at the top-level frame because the VM has no caller to return to.
                      </p>
                    )}

                    {state.messages.length > 0 && (
                      <ul className="space-y-1 text-[11px] text-muted-foreground">
                        {state.messages.map((message) => (
                          <li key={message}>Note: {message}</li>
                        ))}
                      </ul>
                    )}

                    {state.error && (
                      <div
                        role="alert"
                        className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-100"
                      >
                        <div className="font-semibold">Execution error</div>
                        <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px]">
                          {state.error}
                        </pre>
                      </div>
                    )}

                    {actionError && (
                      <div
                        role="alert"
                        className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-100 break-words"
                      >
                        {actionError}
                      </div>
                    )}

                    {!location?.available && !controls.isTerminal && state.status === 'paused' && (
                      <InfoBlock tone="amber">
                        Source location unavailable: {location?.note ?? 'The VM reported no source file at this stop.'}{' '}
                        The call stack and variables below still come from the live VM. No source line is
                        invented.
                      </InfoBlock>
                    )}
                  </div>
                </Panel>

                <div className="grid min-w-0 grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(300px,400px)]">
                  <div className="min-w-0 space-y-5">
                    <Panel
                      title="Source"
                      subtitle={
                        activeSource
                          ? `${activeSource.pkgPath}/${activeSource.file}`
                          : 'No source file selected'
                      }
                      right={
                        <Pill tone={localBreakpoints.length > 0 ? 'red' : 'neutral'}>
                          {state.breakpoints.length} breakpoint{state.breakpoints.length === 1 ? '' : 's'}
                        </Pill>
                      }
                    >
                      <div className="space-y-3 p-3">
                        {state.files.length > 0 && (
                          <nav aria-label="Source files" className="flex gap-1 overflow-x-auto pb-1">
                            {state.files.map((file) => {
                              const fileKey = `${file.pkgPath}|${file.file}`
                              const active = fileKey === activeKey
                              const shortPkg = file.pkgPath.split('/').pop() ?? file.pkgPath
                              return (
                                <button
                                  key={fileKey}
                                  type="button"
                                  aria-pressed={active}
                                  title={`${file.pkgPath}/${file.file}`}
                                  onClick={() => setActiveSource({ pkgPath: file.pkgPath, file: file.file })}
                                  className={`shrink-0 whitespace-nowrap rounded border px-2 py-1 font-mono text-[11px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                                    active
                                      ? 'border-primary/60 bg-primary/15 text-foreground'
                                      : 'border-border bg-secondary text-muted-foreground hover:text-foreground'
                                  }`}
                                >
                                  {shortPkg}/{file.file}
                                </button>
                              )
                            })}
                          </nav>
                        )}

                        {!location?.available && (
                          <InfoBlock tone="amber">
                            The current stop has no available source location
                            {location?.note ? `: ${location.note}` : '.'} The editor below shows a loaded source
                            file if one is available; breakpoints and variables still use the live VM.
                          </InfoBlock>
                        )}

                        {!activeSource ? (
                          <EmptyBlock>No source file is loaded for this package.</EmptyBlock>
                        ) : !sourceContent && !sourceError ? (
                          <LoadingBlock label="Loading source..." />
                        ) : sourceError ? (
                          <InfoBlock tone="amber">
                            Source unavailable: {sourceError} The debugger does not invent source text for this
                            location.
                          </InfoBlock>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                              <span>
                                Click a line marker to add or remove a breakpoint. The current line is shown in
                                green.
                              </span>
                              <span className="font-mono">{sourceContent?.lineCount ?? 0} lines</span>
                            </div>
                            <div className="max-h-[60vh] overflow-auto rounded border border-border bg-background/60">
                              <div className="min-w-max py-1 font-mono text-xs leading-relaxed">
                                {sourceLines.map((text, index) => {
                                  const lineNumber = index + 1
                                  const hasBreakpoint = breakpointLines.has(lineNumber)
                                  const isCurrent = isCurrentFile && location?.line === lineNumber
                                  return (
                                    <div
                                      key={lineNumber}
                                      className={`flex items-start ${
                                        isCurrent
                                          ? 'bg-emerald-500/15'
                                          : hasBreakpoint
                                            ? 'bg-rose-500/10'
                                            : ''
                                      }`}
                                    >
                                      <button
                                        type="button"
                                        onClick={() => toggleLineBreakpoint(lineNumber)}
                                        disabled={!canEditBreakpoints}
                                        aria-label={`${hasBreakpoint ? 'Remove' : 'Add'} breakpoint at line ${lineNumber}`}
                                        aria-pressed={hasBreakpoint}
                                        title={
                                          controls.isTerminal
                                            ? 'Breakpoints cannot be changed after the session ended.'
                                            : hasBreakpoint
                                              ? `Remove breakpoint at line ${lineNumber}`
                                              : `Add breakpoint at line ${lineNumber}`
                                        }
                                        className={`w-7 shrink-0 text-center focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary disabled:cursor-not-allowed ${
                                          hasBreakpoint ? 'text-rose-400' : 'text-muted-foreground hover:text-foreground'
                                        }`}
                                      >
                                        {hasBreakpoint ? '●' : isCurrent ? '▶' : ' '}
                                      </button>
                                      <span className="w-9 shrink-0 select-none pr-2 text-right text-muted-foreground/70">
                                        {lineNumber}
                                      </span>
                                      <span
                                        className={`whitespace-pre pr-4 ${
                                          isCurrent ? 'text-foreground' : 'text-muted-foreground'
                                        }`}
                                      >
                                        {text || ' '}
                                      </span>
                                      {isCurrent && <span className="sr-only">current execution line</span>}
                                    </div>
                                  )
                                })}
                              </div>
                            </div>
                            {controls.isTerminal && (
                              <p className="text-[11px] text-muted-foreground">
                                The session has ended. Start or close the session to edit breakpoints.
                              </p>
                            )}
                          </>
                        )}
                      </div>
                    </Panel>

                    <Panel title="VM output" subtitle="Captured println and log output from this session.">
                      <div className="p-3">
                        {state.logs.length === 0 ? (
                          <EmptyBlock>No VM output has been captured yet.</EmptyBlock>
                        ) : (
                          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-background/60 p-3 font-mono text-[11px] leading-relaxed text-foreground">
                            {state.logs.join('\n')}
                          </pre>
                        )}
                      </div>
                    </Panel>
                  </div>

                  <div className="min-w-0 space-y-5">
                    <Panel
                      title="Call stack"
                      subtitle={`${state.frameCount} named frame${state.frameCount === 1 ? '' : 's'} from the live VM stack`}
                      right={state.framesTruncated ? <Pill tone="amber">truncated</Pill> : undefined}
                    >
                      <div className="space-y-2 p-3">
                        {state.frames.length === 0 ? (
                          <EmptyBlock>No named frames are available at this stop.</EmptyBlock>
                        ) : (
                          state.frames.map((frame) => {
                            const selected = currentFrame?.index === frame.index
                            return (
                              <button
                                key={frame.index}
                                type="button"
                                aria-pressed={selected}
                                onClick={() => setSelectedFrame(frame.index)}
                                className={`w-full rounded-md border px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                                  selected
                                    ? 'border-primary/60 bg-primary/10'
                                    : 'border-border bg-secondary/40 hover:bg-secondary'
                                }`}
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="min-w-0 break-all font-mono text-xs font-semibold text-foreground">
                                    #{frame.index} {frame.function}
                                  </span>
                                  {frame.isNative && <Pill tone="amber">native</Pill>}
                                </div>
                                <div className="mt-0.5 break-all font-mono text-[11px] text-muted-foreground">
                                  {frame.pkgPath ?? 'unknown package'}
                                  {frame.file ? ` · ${frame.file}${frame.line ? `:${frame.line}` : ''}` : ' · source unavailable'}
                                </div>
                                {frame.note && (
                                  <div className="mt-1 text-[11px] text-muted-foreground break-words">{frame.note}</div>
                                )}
                              </button>
                            )
                          })
                        )}
                      </div>
                    </Panel>

                    <Panel
                      title="Variables"
                      subtitle={
                        currentFrame
                          ? `Frame #${currentFrame.index} · ${currentFrame.function}`
                          : 'Select a frame to inspect its locals.'
                      }
                      right={currentFrame?.truncated ? <Pill tone="amber">truncated</Pill> : undefined}
                    >
                      <div className="p-3">
                        {!currentFrame ? (
                          <EmptyBlock>No frame is selected.</EmptyBlock>
                        ) : Object.keys(currentFrame.variables).length === 0 ? (
                          <EmptyBlock>
                            No local variables are available for this frame
                            {currentFrame.isNative ? ' (native function).' : '.'}
                          </EmptyBlock>
                        ) : (
                          <ValueTree data={currentFrame.variables} />
                        )}
                      </div>
                    </Panel>

                    <div className="rounded-lg border border-border bg-secondary/30 px-3 py-3 text-[11px] leading-relaxed text-muted-foreground">
                      <div className="mb-1 flex items-center gap-1.5 font-medium text-foreground">
                        <Layers className="h-3.5 w-3.5" /> Debugger limits
                      </div>
                      <p>
                        Pause and Stop take effect at the next source-line boundary. Values are inspect-only:
                        Gno v1.8.1 exposes no set-variable, expression-evaluation or reverse-step API, so these
                        are not offered. Function values, package values and stored references show an explicit
                        not-inspected note. Source comes only from files loaded by the selected package and its
                        catalog dependencies.
                      </p>
                    </div>
                  </div>
                </div>
              </>
            )}

            {!session && (
              <div className="flex items-start gap-2 rounded-lg border border-border bg-card px-4 py-3 text-xs leading-relaxed text-muted-foreground">
                <Terminal className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Debugger control endpoints are loopback-only and require a per-session token. No hosted
                  execution endpoint is added.
                </span>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  )
}
