import { describe, expect, it } from 'vitest'
import type { DebugState } from '@/types/debug'
import {
  applyState,
  controlsFor,
  currentSourceFile,
  reasonLabel,
  statusLabel,
  toggleBreakpoint,
  unavailableMessage,
} from '../session'

function state(over: Partial<DebugState> = {}): DebugState {
  return {
    sessionId: 'a'.repeat(32),
    status: 'paused',
    reason: 'entry',
    packageId: 'debugstep',
    pkgPath: 'gno.land/r/demo/debugstep',
    location: { available: true, pkgPath: 'gno.land/r/demo/debugstep', file: 'main.gno', line: 17 },
    frames: [],
    frameCount: 0,
    framesTruncated: false,
    breakpoints: [],
    files: [{ pkgPath: 'gno.land/r/demo/debugstep', file: 'main.gno', lines: 30 }],
    logs: [],
    messages: [],
    revision: 1,
    steps: 1,
    updatedAt: 1,
    ...over,
  }
}

describe('debug controls', () => {
  it('enables stepping only when paused and no command is pending', () => {
    const paused = controlsFor('paused', false, false)
    expect(paused).toMatchObject({ canContinue: true, canStep: true, canPause: false, canStop: true })
    const pending = controlsFor('paused', true, false)
    expect(pending).toMatchObject({ canContinue: false, canStep: false, canPause: false, canStop: true })
  })

  it('keeps Pause and Stop available while Continue is running', () => {
    const running = controlsFor('running', true, false)
    expect(running).toMatchObject({ canContinue: false, canStep: false, canPause: true, canStop: true })
    const stopping = controlsFor('running', true, true)
    expect(stopping).toMatchObject({ canPause: false, canStop: false })
  })

  it('disables execution controls for terminal and missing sessions', () => {
    for (const status of ['finished', 'failed', 'stopped'] as const) {
      const c = controlsFor(status, false, false)
      expect(c.canContinue).toBe(false)
      expect(c.canStep).toBe(false)
      expect(c.canPause).toBe(false)
      expect(c.canStop).toBe(false)
      expect(c.isTerminal).toBe(true)
    }
    const none = controlsFor(null, false, false)
    expect(none.canStop).toBe(false)
    expect(none.isTerminal).toBe(true)
  })

  it('has labels and pause reasons for every status', () => {
    expect(statusLabel('paused')).toBe('Paused')
    expect(statusLabel('failed')).toBe('Failed')
    expect(reasonLabel('entry')).toContain('first source line')
    expect(reasonLabel('breakpoint', { available: true, file: 'main.gno', line: 21 })).toContain('main.gno:21')
    expect(reasonLabel('panic')).toContain('panic')
    expect(reasonLabel('limit')).toContain('step limit')
  })
})

describe('breakpoint toggling', () => {
  it('adds and removes a breakpoint by package, file and line', () => {
    const bp = { pkgPath: 'gno.land/r/demo/debugstep', file: 'main.gno', line: 21 }
    const added = toggleBreakpoint([], bp)
    expect(added).toEqual([bp])
    const other = { pkgPath: 'gno.land/r/demo/debugstep', file: 'main.gno', line: 22 }
    const two = toggleBreakpoint(added, other)
    expect(two).toHaveLength(2)
    expect(toggleBreakpoint(two, bp)).toEqual([other])
  })
})

describe('state application and source selection', () => {
  it('ignores stale revisions but accepts equal or newer states', () => {
    const older = state({ revision: 3 })
    const stale = state({ revision: 2, status: 'running' })
    expect(applyState(older, stale)).toBe(older)
    const newer = state({ revision: 4, status: 'finished' })
    expect(applyState(older, newer)).toBe(newer)
    const otherSession = state({ sessionId: 'b'.repeat(32), revision: 1 })
    expect(applyState(older, otherSession)).toBe(otherSession)
  })

  it('finds the current source file only when source is available', () => {
    expect(currentSourceFile(state())).toEqual({ pkgPath: 'gno.land/r/demo/debugstep', file: 'main.gno' })
    expect(currentSourceFile(state({ location: { available: false, file: 'native' } }))).toBeNull()
    expect(currentSourceFile(null)).toBeNull()
  })

  it('explains unavailable engine and non-loopback states', () => {
    expect(unavailableMessage('debug-engine-missing', 503)).toContain('not available')
    expect(unavailableMessage('local-only', 403)).toContain('loopback')
    expect(unavailableMessage('internal', 500)).toBeNull()
  })
})
