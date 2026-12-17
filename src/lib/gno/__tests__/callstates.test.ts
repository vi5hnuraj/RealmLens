import { describe, expect, it } from 'vitest'
import { parseTraceFileName } from '../trace-format'
import { parseOpSteps } from '../trace-store'

describe('call-state file names and op realm', () => {
  it('parses a call-state file name instead of treating it as a trace file', () => {
    const parsed = parseTraceFileName('anx_0_gno.land~r~demo~rlmain_callstates.json')
    expect(parsed).not.toBeNull()
    expect(parsed?.traceId).toBe('anx')
    expect(parsed?.program).toBe('gno.land~r~demo~rlmain')
    expect(parsed?.isCallStates).toBe(true)
    expect(parsed?.isOps).toBe(false)
  })

  it('keeps operation realm when present and accepts old records without it', () => {
    const withRealm = parseOpSteps([
      { instruction: 0, op: 'OpCall', file: 'main.gno', line: 3, function: 'Deposit', realm: 'gno.land/r/demo/rlbank', stack: 2, gas: 10 },
      { instruction: 0, op: 'OpCall', file: 'main.gno', line: 4, function: 'depositTwice', stack: 1, gas: 20 },
    ])
    expect(withRealm).not.toBeNull()
    expect(withRealm?.[0]?.realm).toBe('gno.land/r/demo/rlbank')
    expect(withRealm?.[1]?.realm).toBeUndefined()
    expect(withRealm?.[1]?.stack).toBe(1)
  })
})
