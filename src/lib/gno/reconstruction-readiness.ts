import type { GnoMessage, GnoTransaction } from '@/types/gno'
import type {
  HistoricalStateCheck,
  ReconstructionMessageReadiness,
  ReconstructionReadinessResponse,
  RealmSourceInfo,
  TransactionSourcesResponse,
} from '@/types/transaction-intelligence'
import type { LocalEngineStatus } from '@/lib/reconstruct/engine'

export interface ReadinessInternal {
  response: ReconstructionReadinessResponse
  /** Internal only: never returned to the browser or written to public APIs. */
  sourceDirs: Map<number, string>
  realms: Map<number, string>
}

const ADDRESS_RE = /^g1[a-z0-9]{38}$/
const SUPPORTED_ARG_TYPES = new Set([
  'bool',
  'string',
  'int',
  'int8',
  'int16',
  'int32',
  'int64',
  'uint',
  'uint8',
  'uint16',
  'uint32',
  'uint64',
  'float32',
  'float64',
  '[]byte',
])

function supportedArgType(type: string): boolean {
  const clean = type.replace(/^\.\.\./, '').replace(/^\.uverse\./, '')
  if (SUPPORTED_ARG_TYPES.has(clean)) return true
  return /^\[\d+\]byte$/.test(clean)
}

function isVariadic(type: string): boolean {
  return type.startsWith('...')
}

/** vm/qfuncs text prints the realm interface expanded; accept both forms. */
function isRealmParamType(type: string): boolean {
  if (type === '.uverse.realm' || type === 'realm') return true
  return (
    type.startsWith('interface {') &&
    type.includes('.uverse.realm') &&
    type.includes('IsCurrent func() bool')
  )
}

function baseAssumptions(tx: GnoTransaction, message: GnoMessage, messageCount: number): string[] {
  const assumptions = [
    'LOCAL REPRODUCTION: this run uses the local GnoVM and fixture state, not the historical chain state.',
    'Missing historical state: package storage, prior transactions and bank balances are local defaults, not the state at this block.',
    'Local source files are not proof of the code active at execution time unless source verification shows an exact match.',
    'The caller address is decoded from transaction bytes; its signature is not verified locally.',
    'The local mock bank credits only the attached send to the realm address; full sender balances and prior transfers are not modelled.',
    'Gas is metered locally with local limits and is not historical gas.',
  ]
  if (tx.block.height > 0) {
    assumptions.push(`Context height uses transaction block height ${tx.block.height}; timestamp availability depends on the transaction response.`)
  } else {
    assumptions.push('Block height and timestamp are unknown; the local VM uses test defaults.')
  }
  if (messageCount > 1) {
    assumptions.push(`Only message ${message.index} is reproduced; earlier and later messages are not replayed.`)
  }
  return assumptions
}

function targetOf(message: GnoMessage): ReconstructionMessageReadiness['target'] {
  return {
    realmPath: message.realmPath ?? null,
    functionName: message.functionName ?? null,
    args: message.args ?? null,
    sender: message.sender ?? null,
    coins: (message.coins ?? []).map((coin) => ({ amount: coin.amount, denom: coin.denom })),
  }
}

function readyEntry(message: GnoMessage, assumptions: string[]): ReconstructionMessageReadiness {
  return {
    messageIndex: message.index,
    kind: message.kind,
    status: 'reproduction-ready',
    reasonCode: null,
    reason: null,
    canRun: true,
    target: targetOf(message),
    assumptions,
    missing: [],
  }
}

function blockedEntry(
  message: GnoMessage,
  status: ReconstructionMessageReadiness['status'],
  reasonCode: string,
  reason: string,
  missing: string[] = [],
  assumptions: string[] = [],
): ReconstructionMessageReadiness {
  return {
    messageIndex: message.index,
    kind: message.kind,
    status,
    reasonCode,
    reason,
    canRun: false,
    target: targetOf(message),
    assumptions,
    missing,
  }
}

function historicalStateFor(
  tx: GnoTransaction,
  realm: RealmSourceInfo | null,
): ReconstructionReadinessResponse['historicalState'] {
  const checks: HistoricalStateCheck[] = []
  const chainFiles = realm?.source.files.filter((file) => file.chainSha256 !== null) ?? []
  if (!realm) {
    checks.push({ dimension: 'source', status: 'unavailable', detail: 'No realm source target was identified.' })
  } else if (realm.source.provenance === 'tx-package') {
    checks.push({
      dimension: 'source',
      status: 'available',
      detail: 'Package files were carried by the transaction payload (execution-time bytes).',
    })
  } else if (chainFiles.length > 0) {
    checks.push({
      dimension: 'source',
      status: 'available',
      detail: `Chain source bytes were queried (${realm.source.provenance}, checked height ${realm.source.checkedHeight ?? 'latest'}).`,
    })
  } else {
    checks.push({
      dimension: 'source',
      status: 'unavailable',
      detail: 'No historical chain source bytes were available; only local or provider lists exist.',
    })
  }
  checks.push({
    dimension: 'package-state',
    status: 'unavailable',
    detail: 'Full VM storage at the transaction height is not available. The local run starts from fixture state and package init.',
  })
  const authKnown = tx.accounts.some((account) => account.source === 'auth-query')
  checks.push({
    dimension: 'signer-auth',
    status: authKnown ? 'partial' : 'unavailable',
    detail: authKnown
      ? 'Account number/sequence came from RPC queries. Signatures are decoded but not verified locally.'
      : 'Signer auth state is unavailable and signatures are not verified locally.',
  })
  checks.push({
    dimension: 'call-stack',
    status: 'unavailable',
    detail: 'The node does not expose the historical VM call stack, opcodes or locals.',
  })
  const anyPartialOrAvailable = checks.some((check) => check.status !== 'unavailable')
  return { overall: anyPartialOrAvailable ? 'partial' : 'unavailable', checks }
}

/**
 * Pure readiness calculation. Every message is classified separately; a run
 * is offered only when inputs, sender, source and declared argument types are
 * all supported. Missing evidence never turns into a guessed result.
 */
export function buildReconstructionReadiness(
  tx: GnoTransaction,
  sources: TransactionSourcesResponse | null,
  localEngine: LocalEngineStatus,
  extraWarnings: string[] = [],
): ReadinessInternal {
  const warnings = [...extraWarnings, ...(sources?.warnings ?? [])]
  const sourceDirs = new Map<number, string>()
  const realms = new Map<number, string>()

  const messages = tx.messages.map((message): ReconstructionMessageReadiness => {
    const base = baseAssumptions(tx, message, tx.messages.length)

    if (message.kind !== 'call') {
      return blockedEntry(
        message,
        'unsupported-transaction-type',
        message.kind === 'send' ? 'bank-send-unsupported' : 'unsupported-transaction-type',
        message.kind === 'send'
          ? 'Bank send messages are not supported by the local GnoVM reconstruction engine. Only m_call is supported.'
          : `Transaction message type "${message.typeUrl || message.kind}" is not supported for local reconstruction. Only m_call is supported.`,
        ['local-execution-unsupported'],
        ['No local execution was performed for this message.'],
      )
    }

    if (message.partial) {
      return blockedEntry(
        message,
        'missing-arguments',
        'package-partial-decode',
        'The transaction message could not be fully decoded, so the target arguments cannot be reproduced safely.',
        ['decoded-arguments'],
      )
    }

    if (!message.sender || !ADDRESS_RE.test(message.sender)) {
      return blockedEntry(
        message,
        'missing-arguments',
        'missing-sender',
        'The decoded transaction does not contain a valid sender address for this call.',
        ['sender'],
      )
    }
    if (!message.realmPath || !message.realmPath.startsWith('gno.land/')) {
      return blockedEntry(
        message,
        'missing-arguments',
        'missing-package',
        'The decoded transaction does not contain a valid realm package path for this call.',
        ['package-path'],
      )
    }
    if (!message.functionName || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(message.functionName)) {
      return blockedEntry(
        message,
        'missing-arguments',
        'missing-function',
        'The decoded transaction does not contain a valid function name for this call.',
        ['function-name'],
      )
    }
    if (!Array.isArray(message.args)) {
      return blockedEntry(
        message,
        'missing-arguments',
        'missing-arguments',
        'The decoded transaction does not contain argument values for this call.',
        ['arguments'],
      )
    }

    const realm = sources?.realms.find((item) => item.path === message.realmPath) ?? null
    if (!realm) {
      return blockedEntry(
        message,
        'missing-source',
        'source-not-found',
        `No source evidence was found for ${message.realmPath}.`,
        ['local-source', 'historical-source'],
      )
    }
    const sourceFile = realm.source.files.find(
      (file) => file.localSha256 !== null && file.localDir !== null && file.localProvenance !== undefined,
    )
    const sourceDir = sourceFile?.localDir ?? null
    if (!sourceDir) {
      return blockedEntry(
        message,
        'missing-source',
        'source-not-found',
        `No safe local source files were found for ${message.realmPath}, so the local GnoVM cannot load the package.`,
        ['local-source'],
      )
    }
    sourceDirs.set(message.index, sourceDir)
    realms.set(message.index, realm.path)

    const signatures = realm.functionSignatures ?? null
    if (signatures) {
      const fn = signatures.find((item) => item.name === message.functionName)
      if (!fn) {
        return blockedEntry(
          message,
          'missing-arguments',
          'function-not-found',
          `Function ${message.functionName} is not exported by ${message.realmPath} according to vm/qfuncs.`,
          ['function-signature'],
        )
      }
      const params = fn.params ?? []
      const firstType = params[0]?.type ?? ''
      if (!isRealmParamType(firstType)) {
        return blockedEntry(
          message,
          'incompatible-execution-context',
          'non-crossing-function',
          `Function ${message.functionName} is not a crossing function (first parameter is not cur realm).`,
          ['crossing-function'],
        )
      }
      const declared = params.slice(1)
      const variadic = declared.length > 0 && isVariadic(declared[declared.length - 1]!.type)
      const fixed = variadic ? declared.length - 1 : declared.length
      const argCount = message.args.length
      if (variadic ? argCount < fixed : argCount !== fixed) {
        return blockedEntry(
          message,
          'missing-arguments',
          'wrong-arity',
          `Function ${message.functionName} expects ${variadic ? `at least ${fixed}` : fixed} argument(s), but the transaction decoded ${argCount}.`,
          ['argument-count'],
        )
      }
      for (let i = 0; i < argCount; i++) {
        const param = declared[Math.min(i, declared.length - 1)]
        const type = param?.type ?? ''
        if (!supportedArgType(type)) {
          return blockedEntry(
            message,
            'incompatible-execution-context',
            'argument-type-unsupported',
            `Argument ${i + 1} of ${message.functionName} has declared type "${type}", which local conversion does not support.`,
            [`argument-${i + 1}-type`],
          )
        }
      }
    }

    const entry = readyEntry(message, base)
    if (tx.messages.length > 1) {
      entry.reasonCode = 'multiple-messages-select-one'
      entry.reason = `Select message ${message.index}; other messages are not replayed.`
    }
    return entry
  })

  const firstRunnable = messages.find((message) => message.canRun)
  const defaultMessageIndex = firstRunnable?.messageIndex ?? tx.messages[0]?.index ?? 0
  const defaultMessage = tx.messages.find((message) => message.index === defaultMessageIndex) ?? null
  const defaultRealm = defaultMessage ? realms.get(defaultMessage.index) ?? null : null
  const realmInfo = defaultRealm ? sources?.realms.find((item) => item.path === defaultRealm) ?? null : null
  const assumptions = defaultMessage
    ? baseAssumptions(tx, defaultMessage, tx.messages.length)
    : []

  if (sources) {
    for (const realm of sources.realms) {
      if (realm.source.status === 'mismatch') {
        warnings.push(
          `Local source for ${realm.path} does not match the chain evidence. A local run would execute the local source, not the verified chain bytes.`,
        )
      }
    }
  }
  if (!localEngine.available && messages.some((message) => message.canRun)) {
    warnings.push(localEngine.reason ?? 'Local reconstruction engine is unavailable.')
  }

  return {
    response: {
      hash: tx.hash,
      network: tx.network,
      checkedAt: new Date().toISOString(),
      localEngine: {
        available: localEngine.available,
        reason: localEngine.reason,
        executionMode: localEngine.executionMode,
      },
      messages,
      defaultMessageIndex,
      historicalState: historicalStateFor(tx, realmInfo),
      assumptions,
      warnings,
    },
    sourceDirs,
    realms,
  }
}
