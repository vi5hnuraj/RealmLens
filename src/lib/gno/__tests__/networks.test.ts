import { describe, it, expect } from 'vitest'
import { getNetwork, resolveNetwork, gnowebRealmUrl, gnowebTxUrl, isGnoNetworkId } from '../networks'

describe('resolveNetwork', () => {
  it('accepts the canonical ids', () => {
    expect(resolveNetwork('mainnet')).toBe('mainnet')
    expect(resolveNetwork('testnet')).toBe('testnet')
    expect(resolveNetwork('local')).toBe('local')
  })

  it('accepts aliases and chain ids', () => {
    expect(resolveNetwork('gnoland-1')).toBe('mainnet')
    expect(resolveNetwork('onyx-1')).toBe('testnet')
    expect(resolveNetwork('gnodev')).toBe('local')
    expect(resolveNetwork(' MAINNET ')).toBe('mainnet')
  })

  it('rejects unknown values', () => {
    expect(resolveNetwork('not-a-network')).toBeNull()
    expect(resolveNetwork(null)).toBeNull()
  })
})

describe('getNetwork', () => {
  it('returns the documented mainnet endpoint', () => {
    const network = getNetwork('mainnet')
    expect(network.chainId).toBe('gnoland-1')
    expect(network.rpcUrl).toBe('https://rpc.gno.land')
  })

  it('returns the Onyx testnet endpoint', () => {
    const network = getNetwork('testnet')
    expect(network.chainId).toBe('onyx-1')
    expect(network.rpcUrl).toBe('https://rpc.onyx.testnets.gno.land')
  })

  it('returns a local gnodev endpoint on loopback', () => {
    const network = getNetwork('local')
    expect(network.rpcUrl).toContain('127.0.0.1')
  })
})

describe('gnowebTxUrl', () => {
  it('encodes the hash for the URL', () => {
    const url = gnowebTxUrl('mainnet', 'tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo=')
    expect(url).toContain('https://gno.land/tx/')
    expect(url).toContain('%2F')
    expect(url).toContain('%3D')
  })
})

describe('gnowebRealmUrl', () => {
  it('drops the chain prefix from a full package path', () => {
    expect(gnowebRealmUrl('testnet', 'gno.land/r/sys/users')).toBe(
      'https://onyx.testnets.gno.land/r/sys/users',
    )
    expect(gnowebRealmUrl('mainnet', 'gno.land/r/gnoland/home')).toBe(
      'https://gno.land/r/gnoland/home',
    )
  })

  it('accepts a path that is already relative', () => {
    expect(gnowebRealmUrl('mainnet', '/r/gnoland/home')).toBe('https://gno.land/r/gnoland/home')
  })
})

describe('isGnoNetworkId', () => {
  it('narrows valid ids', () => {
    expect(isGnoNetworkId('testnet')).toBe(true)
    expect(isGnoNetworkId('devnet')).toBe(false)
  })
})
