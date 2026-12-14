import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  shortenAddress,
  formatGnot,
  formatDelta,
  formatNumber,
  formatCoins,
  formatRelativeTime,
  safeJson,
  cn,
} from '../utils'

describe('shortenAddress', () => {
  it('keeps the first and last N chars', () => {
    const address = 'g1juss2tuc97sr77rn6vprhh9lr7d9e07uu68x59'
    expect(shortenAddress(address, 6)).toBe('g1juss...u68x59')
  })

  it('leaves short values alone', () => {
    expect(shortenAddress('g1abc', 4)).toBe('g1abc')
  })
})

describe('formatGnot', () => {
  it('formats whole GNOT', () => {
    expect(formatGnot('1000000')).toBe('1 GNOT')
  })

  it('keeps fractional digits and trims zeros', () => {
    expect(formatGnot('1500000')).toBe('1.5 GNOT')
    expect(formatGnot('1234')).toBe('0.001234 GNOT')
  })

  it('handles missing values', () => {
    expect(formatGnot(null)).toBe('-')
    expect(formatGnot('')).toBe('-')
  })
})

describe('formatDelta', () => {
  it('adds a sign', () => {
    expect(formatDelta('1500000')).toBe('+1.5 GNOT')
    expect(formatDelta('-1500000')).toBe('-1.5 GNOT')
    expect(formatDelta('0')).toBe('0')
    expect(formatDelta(null)).toBe('-')
  })
})

describe('formatNumber', () => {
  it('adds separators', () => {
    expect(formatNumber(2257100)).toBe('2,257,100')
    expect(formatNumber('48155706')).toBe('48,155,706')
  })

  it('passes through non numeric values', () => {
    expect(formatNumber('n/a')).toBe('n/a')
    expect(formatNumber(null)).toBe('-')
  })
})

describe('formatCoins', () => {
  it('formats ugnot as GNOT', () => {
    expect(formatCoins([{ amount: '23047', denom: 'ugnot' }])).toBe('0.023047 GNOT')
  })

  it('keeps other denoms as is', () => {
    expect(formatCoins([{ amount: '5', denom: 'uatom' }])).toBe('5 uatom')
  })

  it('handles an empty list', () => {
    expect(formatCoins([])).toBe('0 GNOT')
  })
})

describe('formatRelativeTime', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('formats ISO timestamps', () => {
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    const iso = new Date(now - 120_000).toISOString()
    expect(formatRelativeTime(iso)).toBe('2m ago')
  })

  it('returns a dash for bad input', () => {
    expect(formatRelativeTime(null)).toBe('-')
    expect(formatRelativeTime('not a date')).toBe('-')
  })
})

describe('safeJson', () => {
  it('stringifies bigint values', () => {
    expect(safeJson({ gas: BigInt(10) })).toContain('"gas": "10"')
  })
})

describe('cn', () => {
  it('merges tailwind classes', () => {
    expect(cn('px-4 py-2', 'px-6')).toBe('py-2 px-6')
  })
})
