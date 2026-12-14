import { describe, it, expect } from 'vitest'
import { parseTxError, describeErrorType, getErrorHints } from '../errors'

// Shape returned by abci_query for a bad realm path. tx errors use the same
// ABCIError log layout.
const QUERY_ERROR_LOG = `--= Error =--
Data: vm.InvalidPkgPathError{abciError:vm.abciError{}}
Msg Traces:
    0  /gnoroot/gno.land/pkg/sdk/vm/errors.go:89 - package not found: gno.land/r/demo/nope
Stack Trace:
    0  /gnoroot/tm2/pkg/errors/errors.go:93
`

describe('parseTxError', () => {
  it('extracts the meaningful trace line', () => {
    const error = parseTxError({ '@type': '/vm.InvalidPkgPathError' }, QUERY_ERROR_LOG)
    expect(error?.type).toBe('/vm.InvalidPkgPathError')
    expect(error?.message).toBe('package not found: gno.land/r/demo/nope')
    expect(error?.detail).toContain('Msg Traces')
  })

  it('reads a panic value', () => {
    const error = parseTxError(
      { '@type': '/vm.PanicError' },
      'msg:0,success:false,log:panic: abort: not enough funds,events:[]',
    )
    expect(error?.message).toBe('abort: not enough funds')
    // The signature is a search hint; either keyword may come first.
    expect(error?.signature).toMatch(/abort|panic/)
  })

  it('returns null when there is no error', () => {
    expect(parseTxError(null, 'msg:0,success:true,log:,events:[]')).toBeNull()
  })

  it('falls back to the inline error value', () => {
    const error = parseTxError({ '@type': '/std.OutOfGasError', value: 'out of gas' }, '')
    expect(error?.message).toBe('out of gas')
  })
})

describe('describeErrorType', () => {
  it('maps known types to readable labels', () => {
    expect(describeErrorType('/vm.PanicError')).toBe('Realm panic')
    expect(describeErrorType('/std.OutOfGasError')).toBe('Out of gas')
  })

  it('passes unknown types through', () => {
    expect(describeErrorType('/vm.SomeNewError')).toBe('vm.SomeNewError')
    expect(describeErrorType(null)).toBeNull()
  })
})

describe('getErrorHints', () => {
  it('gives out-of-gas advice', () => {
    const hints = getErrorHints({
      type: '/std.OutOfGasError',
      message: 'out of gas',
      detail: 'out of gas in realm call',
      signature: 'out of gas',
    })
    expect(hints?.summary).toMatch(/gas/i)
    expect(hints?.nextSteps.length).toBeGreaterThan(0)
  })

  it('gives realm-path advice', () => {
    const hints = getErrorHints({
      type: '/vm.InvalidPkgPathError',
      message: 'package not found: gno.land/r/x',
      detail: 'package not found: gno.land/r/x',
      signature: 'invalid',
    })
    expect(hints?.summary).toMatch(/does not exist/i)
  })

  it('returns null for no error', () => {
    expect(getErrorHints(null)).toBeNull()
  })

  it('returns null for an unmatched error', () => {
    expect(
      getErrorHints({
        type: '/vm.SomethingNew',
        message: 'odd failure',
        detail: 'odd failure',
        signature: null,
      }),
    ).toBeNull()
  })
})
