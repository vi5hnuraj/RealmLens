import { NextResponse } from 'next/server'
import { NETWORKS, getNetwork } from '@/lib/gno/networks'
import { getStatus, GnoRpcError } from '@/lib/gno/rpc'
import type { GnoNetworkId } from '@/types/gno'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Network list plus a live reachability check. Used by the selector. */
export async function GET() {
  const ids = Object.keys(NETWORKS) as GnoNetworkId[]

  const entries = await Promise.all(
    ids.map(async (id) => {
      const network = getNetwork(id)
      try {
        const status = await getStatus({ network: id, timeoutMs: 6000, retries: 0 })
        return {
          id,
          label: network.label,
          chainId: status.chainId || network.chainId,
          rpcUrl: network.rpcUrl,
          gnowebUrl: network.gnowebUrl,
          online: !status.catchingUp,
          latestHeight: status.latestHeight,
          latestBlockTime: status.latestBlockTime,
          error: null,
        }
      } catch (error) {
        return {
          id,
          label: network.label,
          chainId: network.chainId,
          rpcUrl: network.rpcUrl,
          gnowebUrl: network.gnowebUrl,
          online: false,
          latestHeight: null,
          latestBlockTime: null,
          error: error instanceof GnoRpcError ? error.message : 'RPC unreachable',
        }
      }
    }),
  )

  return NextResponse.json({ networks: entries })
}
