import { describe, it, expect } from 'vitest'
import { getStatus, getTxByHash, getBlock, abciQuery } from '../rpc'
import { buildGnoTransaction } from '../transaction-builder'
import { getRealmInfo } from '../queries'
import { decodeStdTx } from '../tx-decoder'
import { decodeBase64 } from '../rpc'

/**
 * Live integration test against rpc.gno.land.
 *
 * Run with:
 *   REALMLENS_INTEGRATION=1 npm run test:integration
 *
 * Without that variable the suite is skipped, so `npm test` stays offline.
 * These tests use real mainnet data only; nothing is mocked.
 */
const RUN = process.env.REALMLENS_INTEGRATION === '1'
const NETWORK = 'mainnet' as const
// Real mainnet transaction: a /vm.m_call on gno.land/r/akkadia/beta/abt at block 2,256,906.
const KNOWN_TX = 'tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo='

describe.runIf(RUN)('live mainnet RPC', () => {
  it('reports the chain id and a recent height', async () => {
    const status = await getStatus({ network: NETWORK, timeoutMs: 20000 })
    expect(status.chainId).toBe('gnoland-1')
    expect(status.latestHeight).toBeGreaterThan(1_000_000)
  }, 30_000)

  it('finds a real transaction by exact hash', async () => {
    const result = await getTxByHash(KNOWN_TX, { network: NETWORK, timeoutMs: 20000 })
    expect(result.height).toBe('2256906')
    expect(result.index).toBe(0)
    expect(result.tx_result?.ResponseBase?.Error ?? null).toBeNull()
    expect(result.tx).toBeTruthy()
  }, 30_000)

  it('decodes the real signed transaction', async () => {
    const result = await getTxByHash(KNOWN_TX, { network: NETWORK, timeoutMs: 20000 })
    const decoded = decodeStdTx(decodeBase64(result.tx!))
    expect(decoded.messages[0]?.realmPath).toBe('gno.land/r/akkadia/beta/abt')
    expect(decoded.messages[0]?.functionName).toBe('Mint')
    expect(decoded.messages[0]?.sender).toMatch(/^g1/)
  }, 30_000)

  it('builds the full normalized transaction', async () => {
    const tx = await buildGnoTransaction(KNOWN_TX, { network: NETWORK })
    expect(tx.status).toBe('success')
    expect(tx.chainId).toBe('gnoland-1')
    expect(tx.block.height).toBe(2256906)
    expect(tx.block.time).toBeTruthy()
    expect(tx.gasUsed).toBeTruthy()
    expect(tx.messages).toHaveLength(1)
    expect(tx.execution.kind).toBe('transaction')
    expect(tx.hasCallTrace).toBe(false)
    expect(Array.isArray(tx.warnings)).toBe(true)
  }, 60_000)

  it('rejects an unknown hash with TX_NOT_FOUND', async () => {
    // 32 zero bytes, base64 encoded: no such transaction.
    const unknown = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
    await expect(getTxByHash(unknown, { network: NETWORK, timeoutMs: 20000 })).rejects.toMatchObject({
      code: 'TX_NOT_FOUND',
    })
  }, 30_000)

  it('reads a real block header', async () => {
    const block = await getBlock(2_256_906, { network: NETWORK, timeoutMs: 20000 })
    expect(block.block?.header?.chain_id).toBe('gnoland-1')
  }, 30_000)

  it('queries a live realm', async () => {
    const info = await getRealmInfo('gno.land/r/akkadia/beta/abt', NETWORK)
    expect(info.exists).toBe(true)
    expect(info.names?.length).toBeGreaterThan(0)
  }, 30_000)

  it('reports an error object for a missing realm', async () => {
    await expect(
      abciQuery('vm/qpkg_json', Buffer.from('gno.land/r/this/does/not/exist').toString('base64'), {
        network: NETWORK,
        timeoutMs: 20000,
      }),
    ).rejects.toMatchObject({ code: 'QUERY_FAILED' })
  }, 30_000)
})
