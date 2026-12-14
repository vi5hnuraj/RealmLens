import type { GnoNetwork, GnoNetworkId } from '@/types/gno'

/**
 * Network configuration.
 *
 * Chain IDs and default RPC endpoints come from
 * https://docs.gno.land/resources/gnoland-networks
 * Nothing here is guessed: an operator can override every URL with env vars.
 */
export const NETWORKS: Record<GnoNetworkId, GnoNetwork> = {
  mainnet: {
    id: 'mainnet',
    label: 'Mainnet',
    chainId: 'gnoland-1',
    rpcUrl: 'https://rpc.gno.land',
    gnowebUrl: 'https://gno.land',
  },
  testnet: {
    id: 'testnet',
    label: 'Testnet (Onyx)',
    chainId: 'onyx-1',
    rpcUrl: 'https://rpc.onyx.testnets.gno.land',
    gnowebUrl: 'https://onyx.testnets.gno.land',
  },
  local: {
    id: 'local',
    label: 'Local (gnodev)',
    chainId: 'dev',
    rpcUrl: 'http://127.0.0.1:26657',
    gnowebUrl: 'http://127.0.0.1:8888',
  },
}

const ALIASES: Record<string, GnoNetworkId> = {
  mainnet: 'mainnet',
  main: 'mainnet',
  'gnoland-1': 'mainnet',
  testnet: 'testnet',
  test: 'testnet',
  onyx: 'testnet',
  'onyx-1': 'testnet',
  local: 'local',
  gnodev: 'local',
  dev: 'local',
}

export const DEFAULT_NETWORK: GnoNetworkId = 'mainnet'

export function isGnoNetworkId(value: string): value is GnoNetworkId {
  return value === 'mainnet' || value === 'testnet' || value === 'local'
}

export function resolveNetwork(value: string | null | undefined): GnoNetworkId | null {
  if (!value) return null
  return ALIASES[value.trim().toLowerCase()] ?? null
}

/**
 * Returns the network with environment overrides applied.
 * `GNO_RPC_URL_MAINNET`, `GNO_RPC_URL_TESTNET` and `GNO_RPC_URL_LOCAL`
 * replace the defaults.
 */
export function getNetwork(id: GnoNetworkId): GnoNetwork {
  const base = NETWORKS[id]
  const overrides: Record<GnoNetworkId, string | undefined> = {
    mainnet: process.env.GNO_RPC_URL_MAINNET,
    testnet: process.env.GNO_RPC_URL_TESTNET,
    local: process.env.GNO_RPC_URL_LOCAL,
  }
  const rpcUrl = overrides[id]?.trim() || base.rpcUrl
  const gnowebUrl =
    (id === 'mainnet' && process.env.GNO_GNOWEB_URL_MAINNET?.trim()) ||
    (id === 'testnet' && process.env.GNO_GNOWEB_URL_TESTNET?.trim()) ||
    base.gnowebUrl

  return {
    ...base,
    rpcUrl: rpcUrl.replace(/\/+$/, ''),
    gnowebUrl: gnowebUrl.replace(/\/+$/, ''),
    indexerUrl: process.env.GNO_INDEXER_URL?.trim() || undefined,
  }
}

export function gnowebTxUrl(network: GnoNetworkId, hash: string): string {
  const net = getNetwork(network)
  // gnoweb exposes transaction pages under /tx/<base64-url-safe-hash>.
  const encoded = encodeURIComponent(hash)
  return `${net.gnowebUrl}/tx/${encoded}`
}

/**
 * gnoweb puts realms at `<gnoweb host>/r/...`, not at `<host>/gno.land/r/...`.
 * A full package path is accepted here and the chain prefix is removed.
 */
export function gnowebRealmUrl(network: GnoNetworkId, path: string): string {
  const net = getNetwork(network)
  const clean = path.trim().replace(/^\/+/, '')
  const suffix = clean.startsWith('gno.land/') ? clean.slice('gno.land/'.length) : clean
  return `${net.gnowebUrl}/${suffix}`
}
