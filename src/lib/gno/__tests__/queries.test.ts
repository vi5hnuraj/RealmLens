import { describe, it, expect } from 'vitest'
import { parseCoins } from '../queries'

describe('parseCoins', () => {
  it('parses a single coin string', () => {
    expect(parseCoins('23047ugnot')).toEqual([{ amount: '23047', denom: 'ugnot' }])
  })

  it('parses a comma separated list', () => {
    expect(parseCoins('100ugnot,5uatom')).toEqual([
      { amount: '100', denom: 'ugnot' },
      { amount: '5', denom: 'uatom' },
    ])
  })

  it('handles the empty balance', () => {
    expect(parseCoins('')).toEqual([])
    expect(parseCoins('0')).toEqual([])
    expect(parseCoins(null)).toEqual([])
  })

  it('parses the JSON array form', () => {
    expect(parseCoins([{ denom: 'ugnot', amount: '42' }])).toEqual([
      { amount: '42', denom: 'ugnot' },
    ])
  })

  it('parses numbers inside the JSON array form', () => {
    expect(parseCoins([{ denom: 'ugnot', amount: 42 }])).toEqual([
      { amount: '42', denom: 'ugnot' },
    ])
  })

  it('accepts large balances without precision loss', () => {
    expect(parseCoins('28635659903ugnot')).toEqual([
      { amount: '28635659903', denom: 'ugnot' },
    ])
  })

  it('ignores malformed entries', () => {
    expect(parseCoins('nonsense')).toEqual([])
    expect(parseCoins([null, {}, 'x'])).toEqual([])
  })
})
