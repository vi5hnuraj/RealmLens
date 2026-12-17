import type { DebugBreakpointInput, DebugLocation, DebugStatus, DebugState } from '@/types/debug'

export interface DebugControls {
  canContinue: boolean
  canPause: boolean
  canStep: boolean
  canStop: boolean
  isPaused: boolean
  isRunning: boolean
  isTerminal: boolean
}

const TERMINAL: DebugStatus[] = ['finished', 'failed', 'stopped']

export function isTerminalStatus(status: DebugStatus): boolean {
  return TERMINAL.includes(status)
}

/** Which toolbar controls are enabled for the current session state. */
export function controlsFor(
  status: DebugStatus | null,
  pendingCommand: boolean,
  stopping: boolean,
): DebugControls {
  const isPaused = status === 'paused'
  const isRunning = status === 'running'
  const isTerminal = status ? isTerminalStatus(status) : true
  const active = status !== null && !isTerminal
  return {
    canContinue: isPaused && !pendingCommand && !stopping,
    // Pause must stay available while a Continue request is still waiting.
    canPause: isRunning && !stopping,
    canStep: isPaused && !pendingCommand && !stopping,
    canStop: active && !stopping,
    isPaused,
    isRunning,
    isTerminal,
  }
}

export function statusLabel(status: DebugStatus | null): string {
  switch (status) {
    case 'starting':
      return 'Starting'
    case 'paused':
      return 'Paused'
    case 'running':
      return 'Running'
    case 'finished':
      return 'Finished'
    case 'failed':
      return 'Failed'
    case 'stopped':
      return 'Stopped'
    default:
      return 'No session'
  }
}

export function statusTone(status: DebugStatus | null): 'neutral' | 'green' | 'amber' | 'red' | 'blue' {
  switch (status) {
    case 'paused':
      return 'blue'
    case 'running':
      return 'amber'
    case 'finished':
      return 'green'
    case 'failed':
      return 'red'
    case 'stopped':
      return 'neutral'
    case 'starting':
      return 'amber'
    default:
      return 'neutral'
  }
}

export function reasonLabel(reason: string | undefined, location?: DebugLocation): string {
  switch (reason) {
    case 'entry':
      return 'Paused at the first source line of main.'
    case 'step':
      return 'Paused after a step.'
    case 'breakpoint':
      return location?.file && location.line
        ? `Breakpoint hit at ${location.file}:${location.line}.`
        : 'Breakpoint hit.'
    case 'pause':
      return 'Paused by request at the next source line.'
    case 'completed':
      return 'Program finished normally.'
    case 'panic':
      return 'Program stopped with a Gno panic or execution error.'
    case 'limit':
      return 'Stopped because the debugger step limit was reached.'
    case 'stop':
      return 'Session stopped by request.'
    default:
      return ''
  }
}

export function breakpointKey(bp: { pkgPath?: string; file: string; line: number }): string {
  return `${bp.pkgPath ?? ''}|${bp.file}|${bp.line}`
}

/** Adds a breakpoint when absent, removes it when present. */
export function toggleBreakpoint(
  list: DebugBreakpointInput[],
  bp: DebugBreakpointInput,
): DebugBreakpointInput[] {
  const key = breakpointKey(bp)
  const without = list.filter((item) => breakpointKey(item) !== key)
  if (without.length !== list.length) return without
  return [...list, bp]
}

/**
 * Applies a newer state snapshot. A response that arrives after a newer one is
 * ignored so slow polling cannot move the UI backward.
 */
export function applyState(previous: DebugState | null, incoming: DebugState): DebugState {
  if (!previous) return incoming
  if (previous.sessionId !== incoming.sessionId) return incoming
  if (incoming.revision < previous.revision) return previous
  return incoming
}

export function unavailableMessage(code?: string, status?: number): string | null {
  if (code === 'debug-engine-missing' || status === 503) {
    return 'The local debugger engine is not available. Run the app from the repository with Go installed, or set GNOLENS_BIN to a built gnolens binary. Debugger control is not available on the hosted build.'
  }
  if (code === 'local-only' || status === 403) {
    return 'Debugger control endpoints accept loopback requests only. Open RealmLens on 127.0.0.1 or localhost to start a session.'
  }
  return null
}

/** Finds the source tab that matches the current VM location. */
export function currentSourceFile(state: DebugState | null): { pkgPath: string; file: string } | null {
  if (!state || !state.location.available || !state.location.pkgPath || !state.location.file) {
    return null
  }
  const match = state.files.find(
    (item) => item.pkgPath === state.location.pkgPath && item.file === state.location.file,
  )
  return match ? { pkgPath: match.pkgPath, file: match.file } : null
}
