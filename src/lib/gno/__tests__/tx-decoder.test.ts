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

// Minimal Amino writer for building a package deploy fixture.
function pushVarint(out: number[], value: number): void {
  let n = value
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80)
    n = Math.floor(n / 128)
  }
  out.push(n)
}

function fieldBytes(number: number, payload: number[]): number[] {
  const out: number[] = []
  pushVarint(out, (number << 3) | 2)
  pushVarint(out, payload.length)
  for (const byte of payload) out.push(byte)
  return out
}

function fieldString(number: number, value: string): number[] {
  return fieldBytes(number, Array.from(new TextEncoder().encode(value)))
}

function concat(...parts: number[][]): number[] {
  return parts.flat()
}

function encodeAddPkgTx(files: Array<{ name: string; body: string }>, memo: string): Uint8Array {
  const fileFields = files.map((file) =>
    fieldBytes(3, concat(fieldString(1, file.name), fieldString(3, file.body))),
  )
  const pkg = concat(fieldString(1, 'demo'), fieldString(2, 'gno.land/r/demo/demo'), ...fileFields)
  const msg = concat(fieldString(1, 'g1sender'), fieldBytes(2, pkg))
  const any = concat(fieldString(1, '/vm.m_addpkg'), fieldBytes(2, msg))
  const tx = concat(fieldBytes(1, any), fieldString(4, memo))
  return new Uint8Array(tx)
}

describe('decodeStdTx on a package deploy', () => {
  it('keeps package file bodies and the memo', () => {
    const decoded = decodeStdTx(
      encodeAddPkgTx([{ name: 'demo.gno', body: 'package demo\n\nfunc Hello() string { return "hi" }\n' }], 'deploy demo'),
    )
    expect(decoded.partial).toBe(false)
    expect(decoded.memo).toBe('deploy demo')
    const message = decoded.messages[0]!
    expect(message.kind).toBe('add_package')
    expect(message.realmPath).toBe('gno.land/r/demo/demo')
    expect(message.files?.[0]?.name).toBe('demo.gno')
    expect(message.files?.[0]?.body).toContain('func Hello()')
    expect(message.files?.[0]?.bodyOmitted).toBeUndefined()
  })

  it('omits an oversized body instead of truncating it silently', () => {
    const body = 'a'.repeat(128 * 1024 + 1)
    const decoded = decodeStdTx(encodeAddPkgTx([{ name: 'big.gno', body }], ''))
    const message = decoded.messages[0]!
    expect(message.files?.[0]?.name).toBe('big.gno')
    expect(message.files?.[0]?.body).toBeUndefined()
    expect(message.files?.[0]?.bodyOmitted).toBe(true)
    expect(message.partial).toBe(true)
  })
})
