import type {
  GnoAccountInfo,
  GnoBalanceSnapshot,
  GnoCoin,
  GnoNetworkId,
  GnoRealmInfo,
} from '@/types/gno'
import { abciQuery, decodeBase64, decodeBase64Utf8, encodeBase64, GnoRpcError, type RpcOptions } from './rpc'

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

const PKG_PATH_RE = /^gno\.land\/(r|p|e)\/[A-Za-z0-9_./-]+$/

/** A source file name is a base name only, with no path segment. */
export function isSafePackageFileName(name: string): boolean {
  if (!name || name.length > 200) return false
  if (!name.endsWith('.gno')) return false
  if (name.includes('/') || name.includes('\\') || name.includes('..')) return false
  return /^[A-Za-z0-9._-]+$/.test(name)
}

export interface PackageFileListResult {
  ok: boolean
  files: string[]
  error?: string
}

/** Reads the file name list of one package from chain state (vm/qfile). */
export async function getPackageFileList(
  pkgPath: string,
  network: GnoNetworkId,
  height?: number,
): Promise<PackageFileListResult> {
  if (!PKG_PATH_RE.test(pkgPath)) {
    return { ok: false, files: [], error: 'Not a gno.land package path' }
  }
  try {
    const result = await abciQuery('vm/qfile', encodeBase64(pkgPath), {
      network,
      ...(height !== undefined ? { height } : {}),
    })
    if (result.data === null) return { ok: true, files: [] }
    const text = decodeBase64Utf8(result.data)
    const files = text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    return { ok: true, files }
  } catch (error) {
    return {
      ok: false,
      files: [],
      error: error instanceof GnoRpcError ? error.detail ?? error.message : 'File list query failed',
    }
  }
}

export interface PackageFileResult {
  ok: boolean
  bytes: Uint8Array | null
  error?: string
}

/** Reads one file's exact bytes from chain state (vm/qfile). */
export async function getPackageFile(
  pkgPath: string,
  file: string,
  network: GnoNetworkId,
  height?: number,
): Promise<PackageFileResult> {
  if (!PKG_PATH_RE.test(pkgPath)) {
    return { ok: false, bytes: null, error: 'Not a gno.land package path' }
  }
  if (!isSafePackageFileName(file)) {
    return { ok: false, bytes: null, error: 'Invalid package file name' }
  }
  try {
    const result = await abciQuery('vm/qfile', encodeBase64(`${pkgPath}/${file}`), {
      network,
      ...(height !== undefined ? { height } : {}),
    })
    if (result.data === null) {
      return { ok: false, bytes: null, error: 'vm/qfile returned no data' }
    }
    return { ok: true, bytes: decodeBase64(result.data) }
  } catch (error) {
    return {
      ok: false,
      bytes: null,
      error: error instanceof GnoRpcError ? error.detail ?? error.message : 'File query failed',
    }
  }
}

export interface PackageFunctionParam {
  name: string
  type: string
}

export interface PackageFunctionSignature {
  name: string
  params: PackageFunctionParam[]
}

export interface PackageFunctionsResult {
  ok: boolean
  functions: PackageFunctionSignature[]
  error?: string
}

function parseFunctionList(text: string): PackageFunctionSignature[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null
  const out: PackageFunctionSignature[] = []
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    const rawName = record.FuncName ?? record.funcName ?? record.name
    if (typeof rawName !== 'string' || !rawName) continue
    const rawParams = record.Params ?? record.params
    const params: PackageFunctionParam[] = []
    if (Array.isArray(rawParams)) {
      for (const item of rawParams) {
        if (!item || typeof item !== 'object') continue
        const p = item as Record<string, unknown>
        const name = typeof p.Name === 'string' ? p.Name : typeof p.name === 'string' ? p.name : ''
        const type = typeof p.Type === 'string' ? p.Type : typeof p.type === 'string' ? p.type : ''
        params.push({ name, type })
      }
    }
    out.push({ name: rawName, params })
  }
  return out
}

/** Reads exported function signatures from chain state (vm/qfuncs). */
export async function getPackageFunctions(
  pkgPath: string,
  network: GnoNetworkId,
  height?: number,
): Promise<PackageFunctionsResult> {
  if (!PKG_PATH_RE.test(pkgPath)) {
    return { ok: false, functions: [], error: 'Not a gno.land package path' }
  }
  try {
    const result = await abciQuery('vm/qfuncs', encodeBase64(pkgPath), {
      network,
      ...(height !== undefined ? { height } : {}),
    })
    if (result.data === null) return { ok: false, functions: [], error: 'vm/qfuncs returned no data' }
    const parsed = parseFunctionList(decodeBase64Utf8(result.data))
    if (!parsed) return { ok: false, functions: [], error: 'vm/qfuncs returned unexpected data' }
    return { ok: true, functions: parsed }
  } catch (error) {
    return {
      ok: false,
      functions: [],
      error: error instanceof GnoRpcError ? error.detail ?? error.message : 'Function query failed',
    }
  }
}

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
