import { describe, it, expect } from 'vitest'
import { decodeStdTx } from '../tx-decoder'
import { decodeBase64 } from '../rpc'

/**
 * Real transaction captured from gno.land mainnet, block 2,256,906, index 0.
 * Hash: tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo=
 * It is a MsgCall: gno.land/r/akkadia/beta/abt.Mint(...)
 */
const CAPTURED_CALL_TX =
  'CpEBCgovdm0ubV9jYWxsEoIBCihnMWQ4eWFwODl6YXNmY3BmaHZyN21yZ3Fsc2d2ZTR6eXc0NnBmemF1Ihtnbm8ubGFuZC9yL2Fra2FkaWEvYmV0YS9hYnQqBE1pbnQyKGcxZTJwdWd0ZGdmcjBzNG0wczM0ZXlyOXMzODVqd2N2OTI1Njh2dWQyCTEwMDAwMDAwMBIRCJSq/RUSCjIzMDQ3dWdub3Qafgo6ChMvdG0uUHViS2V5U2VjcDI1NmsxEiMKIQP0XL0rK3aHdILqhFXLawYPAMblBICrPLlDCyurXKK9zRJA/UAIyjRMzBDTQPISoscImMaY718lmhTsGLlUbC6lizBMpx+gPjRJD2e0Q3eBHul7z9Hxpl2ah73z+/kJ9bPANw=='


describe('decodeStdTx on a real MsgCall', () => {
  const decoded = decodeStdTx(decodeBase64(CAPTURED_CALL_TX))

  it('finds one message', () => {
    expect(decoded.messages).toHaveLength(1)
    expect(decoded.partial).toBe(false)
  })

  it('decodes the message type and target', () => {
    const message = decoded.messages[0]!
    expect(message.typeUrl).toBe('/vm.m_call')
    expect(message.kind).toBe('call')
    expect(message.realmPath).toBe('gno.land/r/akkadia/beta/abt')
    expect(message.functionName).toBe('Mint')
  })

  it('decodes the caller and arguments', () => {
    const message = decoded.messages[0]!
    expect(message.sender).toBe('g1d8yap89zasfcpfhvr7mrgqlsgve4zyw46pfzau')
    expect(message.args).toEqual([
      'g1e2pugtdgfr0s4m0s34eyr9s385jwcv92568vud',
      '100000000',
    ])
    expect(decoded.signers).toEqual(['g1d8yap89zasfcpfhvr7mrgqlsgve4zyw46pfzau'])
  })

  it('reports no attached coins (this call attached none)', () => {
    const message = decoded.messages[0]!
    expect(message.coins).toEqual([])
    // The 23047ugnot in this tx is the gas fee, not a message send.
    expect(decoded.fee).toEqual([{ amount: '23047', denom: 'ugnot' }])
  })

  it('decodes the fee and gas', () => {
    expect(decoded.fee).toEqual([{ amount: '23047', denom: 'ugnot' }])
    expect(decoded.gasWanted).toBe('46093588')
    expect(decoded.signatureCount).toBe(1)
  })
})

describe('decodeStdTx on a truncated package deploy body', () => {
  // First bytes of a real /vm.m_addpkg deploy. The body is cut short on
  // purpose, so the decoder must stay partial instead of inventing fields.
  const TRUNCATED =
    'CqvjAQoML3ZtLm1fYWRkcGtnEpnjAQooZzFrMnd1ZGd6NTJ3NGo1YWRteHNxdHNqNmtlNzNoOXN6M2Y2cnQ3bRLr4gEKBnNpZ25hbBJSZ25vLmxhbmQvci9nMWsyd3VkZ3o1Mnc0ajVhZG14c3F0c2o2a2U3M2g5c3ozZjZydDdtL3JlbGF5X3dvcmxkcy9sYW50ZXJuL3NpZ25hbC92MQ=='

  it('does not invent a message from a short body', () => {
    const decoded = decodeStdTx(decodeBase64(TRUNCATED))
    expect(decoded.messages).toHaveLength(0)
    expect(decoded.partial).toBe(true)
  })
})

describe('decodeStdTx on invalid bytes', () => {
  it('returns no messages instead of throwing', () => {
    const decoded = decodeStdTx(new Uint8Array([0xff, 0xff, 0xff]))
    expect(decoded.messages).toHaveLength(0)
    expect(decoded.partial).toBe(true)
  })

  it('handles empty input', () => {
    const decoded = decodeStdTx(new Uint8Array())
    expect(decoded.messages).toHaveLength(0)
    expect(decoded.gasWanted).toBeNull()
  })
})
