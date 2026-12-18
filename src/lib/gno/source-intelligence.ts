import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import type { GnoMessage, GnoNetworkId, GnoPackageFile, GnoTransaction } from '@/types/gno'
import type {
  RealmRole,
  RealmSourceInfo,
  RealmSourceVerification,
  SourceFileCheck,
  	SourceFileStatus,
	SourceFunctionLocation,
	SourceLocalProvenance,
  SourceProvenance,
  SourceVerificationStatus,
  TransactionSourcesResponse,
} from '@/types/transaction-intelligence'
import { normalizeHash } from './hash'
import { GnoRpcError } from './rpc'
import {
  getPackageFile,
  getPackageFileList,
  getPackageFunctions,
  getRealmInfo,
  isSafePackageFileName,
} from './queries'
import { loadTraceBundle, manifestSourceRoots, sourceRootEntries, traceDir } from './trace-store'
import { buildGnoTransaction } from './transaction-builder'

/** Max bytes read from one local or chain source file. */
export const MAX_SOURCE_BYTES = 512 * 1024
/** Max source files checked per package. */
const MAX_REALM_FILES = 32

type RootProvenance = 'env-override' | 'trace-manifest' | 'default-root'

interface LocalRoot {
  dir: string
  provenance: RootProvenance
}

interface LocalFileRead {
  bytes: Uint8Array
  dir: string
  provenance: RootProvenance
}

interface RealmWork {
  path: string
  roles: RealmRole[]
  messages: GnoMessage[]
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes)
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++
      if (index >= items.length) return
      out[index] = await fn(items[index]!, index)
    }
  })
  await Promise.all(workers)
  return out
}

/**
 * Local source roots for one realm, in the same priority order as the trace
 * source viewer: env override, then capture manifest, then built-in defaults.
 */
async function localRootsForRealm(realm: string): Promise<LocalRoot[]> {
  const dir = traceDir()
  const configured = (process.env.REALMLENS_TRACE_SOURCE_ROOTS ?? '').trim()
  let entries: Array<{ realm?: string; dir: string }>
  let provenance: RootProvenance
  if (configured) {
    entries = sourceRootEntries(dir)
    provenance = 'env-override'
  } else {
    const manifest = await manifestSourceRoots(dir)
    if (manifest.length > 0) {
      entries = manifest
      provenance = 'trace-manifest'
    } else {
      entries = sourceRootEntries(dir)
      provenance = 'default-root'
    }
  }
  const matched = entries.filter((entry) => entry.realm === realm)
  const chosen = matched.length > 0 ? matched : entries
  return chosen.map((entry) => ({ dir: resolve(entry.dir), provenance }))
}

/**
 * Reads one local source file. The name must be a safe base name, the path must
 * stay inside a known root after symlink resolution, and the file must be
 * regular and no larger than MAX_SOURCE_BYTES. Returns null for anything else.
 */
async function readLocalSourceFile(
  file: string,
  roots: LocalRoot[],
): Promise<LocalFileRead | null> {
  if (!isSafePackageFileName(file)) return null
  for (const root of roots) {
    const base = resolve(root.dir)
    const candidate = resolve(base, file)
    if (candidate === base || !candidate.startsWith(base + sep)) continue
    try {
      const realBase = await realpath(base)
      const realCandidate = await realpath(candidate)
      if (realCandidate === realBase || !realCandidate.startsWith(realBase + sep)) continue
      const info = await stat(realCandidate)
      if (!info.isFile() || info.size > MAX_SOURCE_BYTES) continue
      const buf = await readFile(realCandidate)
      return { bytes: new Uint8Array(buf), dir: base, provenance: root.provenance }
    } catch {
      // Try the next root.
    }
  }
  return null
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Finds `func <Name>(` at line start in the given source texts. */
function findFunctionLocations(
  texts: Array<{ file: string; text: string }>,
  names: string[],
): Record<string, SourceFunctionLocation[]> {
  const out: Record<string, SourceFunctionLocation[]> = {}
  for (const name of names) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue
    const re = new RegExp(`^\\s*func\\s+${escapeRegExp(name)}\\s*\\(`, 'm')
    const locations: SourceFunctionLocation[] = []
    for (const entry of texts) {
      const lines = entry.text.split('\n')
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i]!)) locations.push({ file: entry.file, line: i + 1 })
      }
    }
    if (locations.length > 0) out[name] = locations
  }
  return out
}

function collectRealms(tx: GnoTransaction): RealmWork[] {
  const byPath = new Map<string, { roles: Set<RealmRole>; messages: GnoMessage[] }>()
  for (const message of tx.messages) {
    const path = message.realmPath
    if (!path || !path.startsWith('gno.land/')) continue
    const role: RealmRole | null =
      message.kind === 'call'
        ? 'call'
        : message.kind === 'add_package'
          ? 'deploy'
          : message.kind === 'run'
            ? 'run'
            : null
    if (!role) continue
    let entry = byPath.get(path)
    if (!entry) {
      entry = { roles: new Set(), messages: [] }
      byPath.set(path, entry)
    }
    entry.roles.add(role)
    entry.messages.push(message)
  }
  return Array.from(byPath.entries())
    .slice(0, 4)
    .map(([path, entry]) => ({
      path,
      roles: (['call', 'deploy', 'run'] as RealmRole[]).filter((role) => entry.roles.has(role)),
      messages: entry.messages,
    }))
}

async function inspectRealm(
  work: RealmWork,
  tx: GnoTransaction,
  network: GnoNetworkId,
): Promise<RealmSourceInfo> {
  const txHeight = tx.block.height > 0 ? tx.block.height : 0
  const attempts: Array<number | null> = []
  if (txHeight > 0) {
    attempts.push(txHeight)
    if (txHeight > 1) attempts.push(txHeight - 1)
  }
  attempts.push(null)

  const roots = await localRootsForRealm(work.path)
  const notes: string[] = []
  const functionNames = new Set<string>()
  for (const message of work.messages) {
    if (message.functionName) functionNames.add(message.functionName)
  }

  // Package bytes carried by the transaction itself (m_addpkg / m_run).
  const txFiles = new Map<string, GnoPackageFile>()
  let omittedBodies = 0
  for (const message of work.messages) {
    for (const file of message.files ?? []) {
      if (!isSafePackageFileName(file.name)) continue
      if (file.body !== undefined) txFiles.set(file.name, file)
      else if (file.bodyOmitted) omittedBodies++
    }
  }
  if (omittedBodies > 0) {
    notes.push(
      `${omittedBodies} package file body was over the decode cap and could not be checked.`,
    )
  }

  const files: SourceFileCheck[] = []
  const texts: Array<{ file: string; text: string }> = []
  let status: SourceVerificationStatus = 'unavailable'
  let provenance: SourceProvenance = 'none'
  let checkedHeight: number | null = null
  let attemptedHeights: Array<number | null> = []

  if (txFiles.size > 0) {
    provenance = 'tx-package'
    checkedHeight = txHeight > 0 ? txHeight : null
    attemptedHeights = [checkedHeight]
    for (const name of Array.from(txFiles.keys()).sort()) {
      const body = txFiles.get(name)?.body ?? ''
      const chainBytes = new TextEncoder().encode(body)
      const chainSha = sha256Hex(chainBytes)
      const local = await readLocalSourceFile(name, roots)
      const localSha = local ? sha256Hex(local.bytes) : null
      const fileStatus: SourceFileStatus =
        localSha === null
          ? 'chain-only'
          : localSha === chainSha
            ? 'verified-execution-time'
            : 'mismatch'
      files.push({
        file: name,
        localSha256: localSha,
        chainSha256: chainSha,
        localBytes: local ? local.bytes.length : null,
        chainBytes: chainBytes.length,
        status: fileStatus,
        localDir: local?.dir ?? null,
        ...(local ? { localProvenance: local.provenance } : {}),
        checkedHeight,
      })
      texts.push({ file: name, text: body })
    }
    const anyMismatch = files.some((file) => file.status === 'mismatch')
    const anyLocal = files.some((file) => file.localSha256 !== null)
    const allVerified =
      omittedBodies === 0 &&
      files.length > 0 &&
      files.every((file) => file.status === 'verified-execution-time')
    status = anyMismatch
      ? 'mismatch'
      : allVerified
        ? 'verified-execution-time'
        : anyLocal
          ? 'unverified'
          : 'unavailable'
    if (status === 'verified-execution-time') {
      notes.push(
        'Local source matched package files carried by the transaction payload (execution-time source evidence).',
      )
    }
  } else {
    // vm/qfile path: all heights are real queries; each fallback is recorded.
    let listFiles: string[] | null = null
    let listHeight: number | null = null
    let listAnswered = false
    const listErrors: string[] = []
    for (const height of attempts) {
      attemptedHeights.push(height)
      const result = await getPackageFileList(work.path, network, height ?? undefined)
      if (result.ok) {
        listFiles = result.files
        listHeight = height
        listAnswered = true
        break
      }
      listErrors.push(`${height === null ? 'tip' : `height ${height}`}: ${result.error ?? 'failed'}`)
    }

    if (!listAnswered) {
      notes.push(`vm/qfile did not answer for this package (${listErrors.join('; ')}).`)
    } else {
      checkedHeight = listHeight
      const safeNames = (listFiles ?? []).filter(isSafePackageFileName).sort()
      if (safeNames.length > MAX_REALM_FILES) {
        notes.push(`Only the first ${MAX_REALM_FILES} of ${safeNames.length} source files were checked.`)
      }
      const chainFileNames = safeNames.slice(0, MAX_REALM_FILES)
      if (chainFileNames.length === 0) {
        notes.push('vm/qfile returned no .gno source files for this package.')
      }

      const reads = await mapLimit(chainFileNames, 6, async (name) => {
        let chainBytes: Uint8Array | null = null
        let usedHeight: number | null = null
        let lastError = ''
        for (const height of attempts) {
          const result = await getPackageFile(work.path, name, network, height ?? undefined)
          if (result.ok && result.bytes) {
            chainBytes = result.bytes
            usedHeight = height
            break
          }
          lastError = result.error ?? lastError
        }
        if (!chainBytes) {
          notes.push(`vm/qfile could not read ${name}${lastError ? `: ${lastError}` : ''}.`)
        }
        const local = await readLocalSourceFile(name, roots)
        return { name, chainBytes, usedHeight, local }
      })

      for (const read of reads) {
        const chainSha = read.chainBytes ? sha256Hex(read.chainBytes) : null
        const localSha = read.local ? sha256Hex(read.local.bytes) : null
        let fileStatus: SourceFileStatus
        if (chainSha && localSha) {
          if (chainSha !== localSha) fileStatus = 'mismatch'
          else if (read.usedHeight !== null && txHeight > 0 && read.usedHeight === txHeight) {
            fileStatus = 'verified-transaction-height'
          } else if (read.usedHeight !== null && txHeight > 0 && read.usedHeight < txHeight) {
            fileStatus = 'verified-prior-height'
          } else fileStatus = 'verified-current'
        } else if (chainSha) fileStatus = 'chain-only'
        else if (localSha) fileStatus = 'local-only'
        else fileStatus = 'unavailable'

        files.push({
          file: read.name,
          localSha256: localSha,
          chainSha256: chainSha,
          localBytes: read.local?.bytes.length ?? null,
          chainBytes: read.chainBytes?.length ?? null,
          status: fileStatus,
          localDir: read.local?.dir ?? null,
          ...(read.local ? { localProvenance: read.local.provenance } : {}),
          ...(read.chainBytes ? { checkedHeight: read.usedHeight } : {}),
        })
        if (read.chainBytes) texts.push({ file: read.name, text: decodeUtf8(read.chainBytes) })
        else if (read.local) texts.push({ file: read.name, text: decodeUtf8(read.local.bytes) })
      }

      const anyMismatch = files.some((file) => file.status === 'mismatch')
      const anyLocal = files.some((file) => file.localSha256 !== null)
      const verifiedStatuses: SourceFileStatus[] = [
        'verified-transaction-height',
        'verified-prior-height',
        'verified-current',
      ]
      const allVerified =
        files.length > 0 && files.every((file) => verifiedStatuses.includes(file.status))
      if (anyMismatch) status = 'mismatch'
      else if (!anyLocal) status = 'unavailable'
      else if (allVerified) {
        const allTxHeight = files.every((file) => file.status === 'verified-transaction-height')
        const allPrior = files.every((file) => file.status === 'verified-prior-height')
        const anyCurrent = files.some((file) => file.status === 'verified-current')
        if (allTxHeight) {
          status = 'verified-transaction-height'
          notes.push(
            'Local source matched vm/qfile queried at the transaction block height (post-block state). This does not prove the same bytes were active at execution time; another transaction in the block may have changed the package first.',
          )
        } else if (anyCurrent) {
          status = 'verified-current'
          notes.push(
            'At least one source file was verified against current chain state (tip), not the transaction height.',
          )
        } else {
          status = 'verified-prior-height'
          notes.push(
            allPrior
              ? 'Local source matched vm/qfile queried at a prior block height (height-1), not the transaction height. It may not match the state at execution time.'
              : 'At least one source file was verified only at a prior block height (height-1), not the transaction height. It may not match the state at execution time.',
          )
        }
      } else status = 'unverified'

      const chainFiles = files.filter((file) => file.chainSha256 !== null)
      if (chainFiles.length > 0) {
        const usedTip = chainFiles.some(
          (file) =>
            file.checkedHeight === null ||
            file.checkedHeight === undefined ||
            (typeof file.checkedHeight === 'number' &&
              (txHeight === 0 || file.checkedHeight > txHeight)),
        )
        const usedPrior = chainFiles.some(
          (file) =>
            typeof file.checkedHeight === 'number' &&
            txHeight > 0 &&
            file.checkedHeight < txHeight,
        )
        provenance = usedTip
          ? 'qfile-tip'
          : usedPrior
            ? 'qfile-prior-height'
            : 'qfile-tx-height'
      } else if (anyLocal) {
        const local = files.find((file) => file.localDir !== null)
        provenance = local
          ? (roots.find((root) => root.dir === local.localDir)?.provenance ?? 'none')
          : 'none'
      } else provenance = 'none'
    }
  }

  const [info, funcs] = await Promise.all([
    getRealmInfo(work.path, network),
    getPackageFunctions(work.path, network),
  ])
  const chainEvidence = files.some((file) => file.chainSha256 !== null) || txFiles.size > 0
  let existsOnChain: boolean | null
  if (info.exists || chainEvidence) existsOnChain = true
  else if (info.error) existsOnChain = null
  else existsOnChain = false
  	const functions = funcs.ok ? funcs.functions.map((fn) => fn.name) : null
	const functionSignatures = funcs.ok ? funcs.functions : null
	if (functions) for (const name of functions) functionNames.add(name)

  const source: RealmSourceVerification = {
    status,
    provenance,
    checkedHeight,
    attemptedHeights,
    files,
    mismatchedFiles: files.filter((file) => file.status === 'mismatch').map((file) => file.file),
    functionLocations: findFunctionLocations(texts, Array.from(functionNames).sort()),
    notes,
  }

  return {
    path: work.path,
    roles: work.roles,
    existsOnChain,
    namedValues: info.names ?? null,
    		functions,
		functionSignatures,
		source,
	}
}

/**
 * Reads one source file from the allowed local roots for a realm. Returns
 * null when the file is unsafe, missing, too large, or outside the roots.
 * The filesystem location is never returned to callers, so APIs can serve the
 * text without exposing paths.
 */
export async function readLocalRealmFile(
  realm: string,
  file: string,
): Promise<{ text: string; sha256: string; bytes: number; provenance: SourceLocalProvenance } | null> {
  if (!realm.startsWith('gno.land/') || !isSafePackageFileName(file)) return null
  const roots = await localRootsForRealm(realm)
  const read = await readLocalSourceFile(file, roots)
  if (!read) return null
  return {
    text: decodeUtf8(read.bytes),
    sha256: sha256Hex(read.bytes),
    bytes: read.bytes.length,
    provenance: read.provenance,
  }
}

/**
 * Source intelligence for one transaction. Uses real RPC evidence (`vm/qfile`
 * at the transaction height when the node keeps it, otherwise tip) and local
 * source roots. A source is never marked verified without SHA-256 equality.
 */
export async function getSourceIntelligence(
  hashInput: string,
  network: GnoNetworkId,
): Promise<TransactionSourcesResponse> {
  const normalized = normalizeHash(hashInput)
  if (!normalized) {
    throw new GnoRpcError('NOT_FOUND', 'That is not a valid Gno transaction hash.')
  }
  const tx = await buildGnoTransaction(hashInput, { network, skipState: true })
  const warnings = [...tx.warnings]
  const work = collectRealms(tx)
  const realms = await mapLimit(work, 3, (item) => inspectRealm(item, tx, network))

  let traceAvailable = false
  try {
    const bundle = await loadTraceBundle(normalized.base64)
    traceAvailable = bundle.files.length > 0
  } catch {
    traceAvailable = false
  }

  return {
    hash: normalized.base64,
    network,
    checkedAt: new Date().toISOString(),
    realms,
    traceAvailable,
    warnings,
  }
}
