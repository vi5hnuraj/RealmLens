export type DebugStatus =
  | 'starting'
  | 'paused'
  | 'running'
  | 'finished'
  | 'failed'
  | 'stopped'

export interface DebugLocation {
  available: boolean
  pkgPath?: string
  file?: string
  line?: number
  column?: number
  note?: string
}

export interface DebugFrame {
  index: number
  function: string
  pkgPath?: string
  file?: string
  line?: number
  isNative: boolean
  declFile?: string
  declLine?: number
  callFile?: string
  callLine?: number
  variables: Record<string, unknown>
  truncated?: boolean
  note?: string
}

export interface DebugBreakpointInput {
  pkgPath?: string
  file: string
  line: number
}

export interface DebugBreakpoint extends DebugBreakpointInput {
  id: number
}

export interface DebugSourceFile {
  pkgPath: string
  file: string
  lines: number
}

export interface DebugPackageInfo {
  id: string
  pkgPath: string
  files: DebugSourceFile[]
}

export interface DebugState {
  sessionId: string
  status: DebugStatus
  reason?: string
  packageId: string
  pkgPath: string
  location: DebugLocation
  frames: DebugFrame[]
  frameCount: number
  framesTruncated: boolean
  breakpoints: DebugBreakpoint[]
  files: DebugSourceFile[]
  logs: string[]
  error?: string
  messages: string[]
  revision: number
  steps: number
  updatedAt: number
}

export interface DebugCreateResult {
  sessionId: string
  token: string
  state: DebugState
}

export interface DebugSourceContent {
  pkgPath: string
  file: string
  text: string
  lineCount: number
}

export interface DebugApiError {
  error?: string
  code?: string
  message?: string
}

export interface DebugSession {
  id: string
  token: string
  state: DebugState
}
