import { describe, it, expect } from 'vitest'
import { normalizeHash, unwrapHashInput, toBase64Url, isValidHash } from '../hash'

// Captured from mainnet block 2,256,906 (a /vm.m_call on gno.land/r/akkadia/beta/abt).
const REAL_BASE64 = 'tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo='
const REAL_HEX = 'b73c541e2530be54f746ae38399245b218f0f2f5950fd653ab7bdbfc09b619da'

describe('normalizeHash', () => {
  it('accepts a base64 hash', () => {
    const result = normalizeHash(REAL_BASE64)
    expect(result?.base64).toBe(REAL_BASE64)
    expect(result?.hex).toBe(REAL_HEX)
  })

  it('accepts the same hash as hex', () => {
    const result = normalizeHash(REAL_HEX)
    expect(result?.base64).toBe(REAL_BASE64)
  })

  it('accepts base64url', () => {
    const urlSafe = toBase64Url(REAL_BASE64)
    const result = normalizeHash(urlSafe)
    expect(result?.base64).toBe(REAL_BASE64)
  })

  it('reads a gnoweb tx link', () => {
    const result = normalizeHash(
      `https://gno.land/tx/${encodeURIComponent(REAL_BASE64)}?network=mainnet`,
    )
    expect(result?.base64).toBe(REAL_BASE64)
  })

  it('handles the quoted JSON form', () => {
    const result = normalizeHash(`"${REAL_BASE64}"`)
    expect(result?.base64).toBe(REAL_BASE64)
  })

  it('trims whitespace', () => {
    expect(normalizeHash(`  ${REAL_BASE64}\n`)?.base64).toBe(REAL_BASE64)
  })

  it('rejects a short value', () => {
    expect(normalizeHash('abc')).toBeNull()
    expect(normalizeHash('')).toBeNull()
  })

  it('rejects a valid base64 value of the wrong length', () => {
    expect(normalizeHash(Buffer.from('hello world').toString('base64'))).toBeNull()
  })

  it('rejects random text', () => {
    expect(normalizeHash('not-a-transaction-hash')).toBeNull()
  })
})

describe('unwrapHashInput', () => {
  it('keeps a bare hash unchanged', () => {
    expect(unwrapHashInput(REAL_BASE64)).toBe(REAL_BASE64)
  })

  it('removes JSON quotes', () => {
    expect(unwrapHashInput(`"${REAL_BASE64}"`)).toBe(REAL_BASE64)
  })
})

describe('isValidHash', () => {
  it('mirrors normalizeHash', () => {
    expect(isValidHash(REAL_BASE64)).toBe(true)
    expect(isValidHash('nope')).toBe(false)
  })
})
