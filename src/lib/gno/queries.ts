import type {
  GnoAccountInfo,
  GnoBalanceSnapshot,
  GnoCoin,
  GnoNetworkId,
  GnoRealmInfo,
} from '@/types/gno'
import { abciQuery, decodeBase64Utf8, encodeBase64, GnoRpcError, type RpcOptions } from './rpc'

/**
 * State queries exposed through `abci_query`.
 *
 * Paths and payloads follow the gno.land module routes:
 *   `bank/balances/<addr>`      -> JSON encoded Coins
 *   `auth/accounts/<addr>`      -> JSON encoded Account
 *   `vm/qpkg_json`   data=<pkgpath>          -> named package variables
 *   `vm/qfuncs`      data=<pkgpath>          -> exported functions
 *   `vm/qrender`     data=<pkgpath>:<args>   -> rendered Markdown
 * Every call costs nothing and is read-only.
 */

const COIN_RE = /(\d+)([a-zA-Z][a-zA-Z0-9/._-]*)/g

export function parseCoins(value: unknown): GnoCoin[] {
  if (value === null || value === undefined) return []

  if (typeof value === 'string') {
    if (!value.trim()) return []
    if (value.trim() === '0') return []
    const coins: GnoCoin[] = []
    for (const part of value.split(',')) {
      COIN_RE.lastIndex = 0
      const match = COIN_RE.exec(part.trim())
      if (match) coins.push({ amount: match[1]!, denom: match[2]! })
    }
    return coins
  }

  if (Array.isArray(value)) {
    const coins: GnoCoin[] = []
    for (const entry of value) {
      if (entry && typeof entry === 'object') {
        const record = entry as Record<string, unknown>
        const denom = typeof record.denom === 'string' ? record.denom : ''
        const amount =
          typeof record.amount === 'string'
            ? record.amount
            : typeof record.amount === 'number'
              ? String(record.amount)
              : ''
        if (denom && amount) coins.push({ denom, amount })
      } else if (typeof entry === 'string') {
        coins.push(...parseCoins(entry))
      }
    }
    return coins
  }

  return []
}

function isAddress(value: string): boolean {
  return /^g1[a-z0-9]{38}$/.test(value.trim())
}

export async function getBankBalance(
  address: string,
  network: GnoNetworkId,
  height?: number,
  options: { timeoutMs?: number } = {},
): Promise<GnoBalanceSnapshot> {
  const base: GnoBalanceSnapshot = {
    address,
    height: height ?? null,
    coins: [],
    source: 'unavailable',
  }

  if (!isAddress(address)) {
    return { ...base, error: 'Not a valid Gno address' }
  }

  const rpcOptions: RpcOptions & { height?: number } = { network, ...options, height }

  try {
    const result = await abciQuery(`bank/balances/${address}`, null, rpcOptions)
    const text = result.data ? decodeBase64Utf8(result.data) : ''
    let parsed: unknown = text
    try {
      parsed = JSON.parse(text)
    } catch {
      // Older nodes answer a plain coin string; keep the raw text.
    }
    return {
      ...base,
      coins: parseCoins(parsed),
      source: height === undefined ? 'bank-tip' : 'bank-at-height',
    }
  } catch (error) {
    const message =
      error instanceof GnoRpcError ? error.detail ?? error.message : 'Balance query failed'
    return { ...base, error: message }
  }
}

export async function getAccountInfo(
  address: string,
  network: GnoNetworkId,
): Promise<GnoAccountInfo> {
  if (!isAddress(address)) {
    return { address, accountNumber: null, sequence: null, source: 'unavailable' }
  }

  try {
    const result = await abciQuery(`auth/accounts/${address}`, null, { network })
    const text = result.data ? decodeBase64Utf8(result.data) : ''
    const parsed = JSON.parse(text) as {
      BaseAccount?: {
        account_number?: string
        sequence?: string
      }
      account_number?: string
      sequence?: string
    }
    const account = parsed.BaseAccount ?? parsed
    return {
      address,
      accountNumber: account.account_number ?? null,
      sequence: account.sequence ?? null,
      source: 'auth-query',
    }
  } catch {
    return { address, accountNumber: null, sequence: null, source: 'unavailable' }
  }
}

function decodeQpkg(data: string | null): { names: string[] } | null {
  if (!data) return null
  try {
    const text = decodeBase64Utf8(data)
    const parsed = JSON.parse(text) as { names?: unknown }
    if (!Array.isArray(parsed.names)) return null
    return { names: parsed.names.filter((n): n is string => typeof n === 'string') }
  } catch {
    return null
  }
}

export async function getRealmInfo(
  path: string,
  network: GnoNetworkId,
): Promise<GnoRealmInfo> {
  const base: GnoRealmInfo = {
    path,
    exists: false,
    source: 'unavailable',
  }

  if (!/^gno\.land\/(r|p|e)\//.test(path)) {
    return { ...base, error: 'Not a gno.land package path' }
  }

  try {
    const result = await abciQuery('vm/qpkg_json', encodeBase64(path), { network })
    const decoded = decodeQpkg(result.data)
    if (!decoded) {
      return { ...base, exists: true, source: 'qpkg_json', error: 'No named values returned' }
    }

    let renderAvailable: boolean | undefined
    try {
      await abciQuery('vm/qrender', encodeBase64(`${path}:`), { network, timeoutMs: 8000 })
      renderAvailable = true
    } catch {
      renderAvailable = false
    }

    return {
      path,
      exists: true,
      names: decoded.names,
      renderAvailable,
      source: 'qpkg_json',
    }
  } catch (error) {
    const message =
      error instanceof GnoRpcError ? error.detail ?? error.message : 'Realm query failed'
    return { ...base, error: message }
  }
}

export async function getRealmRender(
  path: string,
  network: GnoNetworkId,
): Promise<{ ok: boolean; markdown?: string; error?: string }> {
  try {
    const result = await abciQuery('vm/qrender', encodeBase64(`${path}:`), { network })
    return { ok: true, markdown: result.data ? decodeBase64Utf8(result.data) : '' }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof GnoRpcError ? error.detail ?? error.message : 'Render failed',
    }
  }
}
