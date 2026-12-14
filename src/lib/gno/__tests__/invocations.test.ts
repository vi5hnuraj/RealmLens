import { describe, expect, it } from 'vitest'
import { countInvocations } from '../call-graph'
import type { OpLog, OpStep } from '@/types/trace'

const call = (fn: string, line: number): OpStep => ({
  instruction: 0,
  op: 'OpCall',
  file: 'main.gno',
  line,
  function: fn,
  stack: 2,
  gas: 0,
})

const other = (op: string, line: number): OpStep => ({
  instruction: 0,
  op,
  file: 'main.gno',
  line,
  stack: 1,
  gas: 0,
})

const log = (steps: OpStep[]): OpLog => ({
  filename: 'a_ops.json',
  traceId: 'a',
  instructionNumber: 0,
  program: 'x',
  steps,
})

describe('countInvocations', () => {
  it('counts one call from the two pauses the VM reports', () => {
    const got = countInvocations([log([other('OpPrecall', 9), call('Deposit', 9), call('Deposit', 9)])])
    expect(got).toEqual([{ function: 'Deposit', file: 'main.gno', line: 9, calls: 1 }])
  })

  it('keeps two calls from different lines apart', () => {
    const got = countInvocations([
      log([call('Deposit', 9), call('Deposit', 9), other('OpEval', 9), call('Deposit', 10), call('Deposit', 10)]),
    ])
    expect(got.map((entry) => [entry.function, entry.line, entry.calls])).toEqual([
      ['Deposit', 9, 1],
      ['Deposit', 10, 1],
    ])
  })

  it('ignores non-call operations and calls without a function', () => {
    expect(countInvocations([log([other('OpEval', 1), other('OpCall', 2)])])).toEqual([])
  })
})
