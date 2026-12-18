import type {
  GnoCoin,
  GnoEvent,
  GnoMessage,
  GnoNetworkId,
  GnoTransaction,
} from '@/types/gno'
import type { RunMeta, TraceBundle } from '@/types/trace'
import type {
  RealmSourceInfo,
  SourceFileCheck,
  SourceProvenance,
  TransactionSourcesResponse,
} from '@/types/transaction-intelligence'
import type {
  ComparisonEvidence,
  ComparisonItem,
  ComparisonMismatch,
  ComparisonResult,
  ComparisonSide,
  TransactionComparison,
} from '@/types/comparison'
import { buildGnoTransaction } from './transaction-builder'
import { getSourceIntelligence } from './source-intelligence'
import { isValidTraceId, loadTraceBundle } from './trace-store'
import { isSafePackageFileName } from './queries'

type ReconstructionCoin = { denom: string; amount: string }

const CHAIN_PROVENANCES: SourceProvenance[] = [
  'tx-package',
  'qfile-tx-height',
  'qfile-prior-height',
  'qfile-tip',
]

const LOCAL_PROVENANCES = ['env-override', 'trace-manifest', 'default-root']

interface NormalizedInputs {
  package: string
  function: string
  args: string[]
  caller: string
  coins: ReconstructionCoin[]
}

interface InputComparison {
  item: ComparisonItem
  historical: NormalizedInputs | null
  local: NormalizedInputs | null
}

function ev(type: ComparisonEvidence['type'], ref: string, detail: string): ComparisonEvidence {
  return { type, ref, detail }
}

function side(
  source: string,
  available: boolean,
  value: unknown,
  evidence: ComparisonEvidence[],
): ComparisonSide {
  return { source, available, value, evidence }
}

function normalizeCoins(coins: GnoCoin[] | ReconstructionCoin[]): ReconstructionCoin[] | null {
  const totals = new Map<string, bigint>()
  for (const coin of coins) {
    if (typeof coin.denom !== 'string' || coin.denom === '') return null
    if (typeof coin.amount !== 'string' || coin.amount === '') return null
    let amount: bigint
    try {
      amount = BigInt(coin.amount)
    } catch {
      return null
    }
    if (amount < 0n) return null
    totals.set(coin.denom, (totals.get(coin.denom) ?? 0n) + amount)
  }
  return [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([denom, amount]) => ({ denom, amount: amount.toString() }))
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  return a.every((value, index) => value === b[index])
}

function sameCoins(a: ReconstructionCoin[], b: ReconstructionCoin[]): boolean {
  if (a.length !== b.length) return false
  return a.every(
    (coin, index) => coin.denom === b[index]?.denom && coin.amount === b[index]?.amount,
  )
}

function messageInput(messages: GnoMessage[]): GnoMessage | null {
  const calls = messages.filter((message) => message.kind === 'call')
  return calls.length === 1 ? calls[0]! : null
}

function historicalInputSnapshot(message: GnoMessage): {
  inputs: Partial<NormalizedInputs>
  missing: string[]
} {
  const missing: string[] = []
  const packagePath = message.realmPath
  if (!packagePath) missing.push('historical-input-package')
  const fn = message.functionName
  if (!fn) missing.push('historical-input-function')
  const args = message.args
  if (!args) missing.push('historical-input-args')
  const caller = message.sender
  if (!caller) missing.push('historical-input-caller')
  const coins = normalizeCoins(message.coins ?? [])
  if (!coins) missing.push('historical-input-coins')
  return {
    inputs: {
      package: packagePath,
      function: fn,
      args,
      caller,
      coins: coins ?? undefined,
    },
    missing,
  }
}

function localInputSnapshot(meta: RunMeta | null): {
  inputs: Partial<NormalizedInputs>
  missing: string[]
} {
  const inputs = meta?.reconstructionInputs
  if (!inputs) {
    return { inputs: {}, missing: ['local-reconstruction-inputs'] }
  }
  const missing: string[] = []
  if (!inputs.package) missing.push('local-input-package')
  if (!inputs.function) missing.push('local-input-function')
  if (!Array.isArray(inputs.args)) missing.push('local-input-args')
  if (!inputs.caller) missing.push('local-input-caller')
  const coins = normalizeCoins(inputs.coins)
  if (!coins) missing.push('local-input-coins')
  return {
    inputs: {
      package: inputs.package,
      function: inputs.function,
      args: inputs.args,
      caller: inputs.caller,
      coins: coins ?? undefined,
    },
    missing,
  }
}

function compareInputs(
  transaction: GnoTransaction,
  trace: TraceBundle | null,
  traceId: string | null,
): InputComparison {
  const meta = trace?.runMeta ?? null
  const historicalRef = ev(
    'decoded-tx',
    `tx:${transaction.index ?? 0}`,
    `${transaction.messages.length} decoded message(s) from signed transaction bytes`,
  )
  const localRef = ev(
    'local-vm',
    traceId ? `trace:${traceId}:run-meta` : 'trace:none',
    meta ? 'local run metadata' : 'no local trace metadata',
  )

  const callMessages = transaction.messages.filter((message) => message.kind === 'call')
  const call = messageInput(transaction.messages)
  const localSnapshot = localInputSnapshot(meta)
  const localAvailable = meta !== null
  const historicalValue: Record<string, unknown> = {
    messages: transaction.messages.map((message) => ({
      index: message.index,
      kind: message.kind,
      realmPath: message.realmPath ?? null,
      functionName: message.functionName ?? null,
      args: message.args ?? null,
      sender: message.sender ?? null,
      coins: normalizeCoins(message.coins ?? []),
      partial: message.partial,
    })),
  }
  const historicalSide = side(
    'decoded-tx',
    transaction.messages.length > 0,
    historicalValue,
    transaction.messages.length > 0 ? [historicalRef] : [],
  )
  const localSide = side(
    'local-reproduction',
    localAvailable,
    meta
      ? {
          runMeta: {
            package: meta.package,
            executionMode: meta.executionMode ?? null,
            source: meta.source ?? null,
            localReproduction: meta.localReproduction ?? false,
            historicalReplay: meta.historicalReplay ?? null,
            reconstructionInputs: meta.reconstructionInputs ?? null,
          },
        }
      : null,
    localAvailable ? [localRef] : [],
  )

  if (callMessages.length === 0) {
    return {
      item: {
        dimension: 'inputs',
        result: transaction.messages.length === 0 ? 'unavailable' : 'not-comparable',
        explanation:
          transaction.messages.length === 0
            ? 'No decoded call message is available on the historical side.'
            : 'The decoded transaction has no single m_call message; local call reproduction supports one m_call at a time.',
        historical: historicalSide,
        local: localSide,
        method: 'not-comparable',
        confidence: 'unverified',
        missing:
          transaction.messages.length === 0
            ? ['historical-decoded-message']
            : ['single-m_call-message'],
        notes: [
          transaction.messages.length > 1
            ? `The transaction has ${transaction.messages.length} decoded messages; 5C local traces cover one message only.`
            : 'Only m_call local reproduction is implemented so far.',
        ],
      },
      historical: null,
      local: null,
    }
  }
  if (callMessages.length > 1) {
    return {
      item: {
        dimension: 'inputs',
        result: 'not-comparable',
        explanation:
          'The transaction has multiple decoded call messages; a single local trace cannot be compared with all of them.',
        historical: historicalSide,
        local: localSide,
        method: 'not-comparable',
        confidence: 'unverified',
        missing: ['single-m_call-message'],
        notes: [`Found ${callMessages.length} decoded m_call messages.`],
      },
      historical: null,
      local: null,
    }
  }

  const message = call!
  const historicalSnap = historicalInputSnapshot(message)
  const missing = [...historicalSnap.missing, ...localSnapshot.missing]

  if (!localAvailable || localSnapshot.missing.includes('local-reconstruction-inputs')) {
    return {
      item: {
        dimension: 'inputs',
        result: 'unavailable',
        explanation: localAvailable
          ? 'This local trace has no reconstruction input snapshot; decoded transaction inputs cannot be compared with local inputs.'
          : 'No local trace is available to compare with the decoded transaction inputs.',
        historical: historicalSide,
        local: localSide,
        method: 'not-comparable',
        confidence: 'unverified',
        missing: [...new Set([...(localAvailable ? [] : ['local-trace']), ...missing])],
        notes: localAvailable
          ? ['Old or non-call traces have no reconstruction input metadata.']
          : [],
      },
      historical: null,
      local: null,
    }
  }

  const h = historicalSnap.inputs
  const l = localSnapshot.inputs
  const diffs: string[] = []
  const compareField = (
    label: string,
    historicalValue: string | undefined,
    localValue: string | undefined,
  ) => {
    if (historicalValue === undefined || localValue === undefined) return
    if (historicalValue !== localValue) {
      diffs.push(`${label}: historical ${JSON.stringify(historicalValue)} vs local ${JSON.stringify(localValue)}`)
    }
  }
  compareField('package', h.package, l.package)
  compareField('function', h.function, l.function)
  compareField('caller', h.caller, l.caller)
  if (h.args !== undefined && l.args !== undefined && !sameStringArray(h.args, l.args)) {
    diffs.push(`args: historical ${JSON.stringify(h.args)} vs local ${JSON.stringify(l.args)}`)
  }
  if (h.coins !== undefined && l.coins !== undefined && !sameCoins(h.coins, l.coins)) {
    diffs.push(`coins: historical ${JSON.stringify(h.coins)} vs local ${JSON.stringify(l.coins)}`)
  }

  const notes: string[] = [
    'Caller values are decoded from transaction/local inputs; signatures are not verified.',
  ]
  if (transaction.messages.length > 1) {
    notes.push(
      `The transaction has ${transaction.messages.length} messages; this comparison uses one call message and does not replay earlier messages.`,
    )
  }
  if (message.partial) {
    notes.push('The decoded message is marked partial; its decoded fields may be incomplete.')
  }
  if (meta?.historicalReplay === true) {
    notes.push('WARNING: local metadata claims historical replay; local runs are never historical replay.')
  }

  const local = meta?.reconstructionInputs
  if (local && transaction.block.height > 0) {
    if (local.blockHeight > 0) {
      if (local.blockHeight === transaction.block.height) {
        notes.push(`Local block height matches the transaction block height ${transaction.block.height}.`)
      } else {
        notes.push(
          `Local block height ${local.blockHeight} differs from transaction block height ${transaction.block.height}; block height is execution context, not a decoded message input.`,
        )
      }
    } else {
      notes.push(
        'Local run used the Gno test default block height (0 recorded); block height is execution context, not a decoded message input.',
      )
    }
    if (local.blockTimestamp > 0 && transaction.block.time) {
      const historicalSec = Math.floor(Date.parse(transaction.block.time) / 1000)
      if (Number.isFinite(historicalSec)) {
        if (historicalSec === local.blockTimestamp) {
          notes.push('Local block timestamp matches the transaction block time.')
        } else {
          notes.push(
            `Local block timestamp ${local.blockTimestamp} differs from transaction block time (${historicalSec} seconds); timestamp is execution context, not a decoded message input.`,
          )
        }
      }
    }
  }

  const historicalFull = !missing.some((reason) => reason.startsWith('historical-input-'))
  const localFull = !missing.some((reason) => reason.startsWith('local-'))
  const value = {
    historical: {
      package: h.package ?? null,
      function: h.function ?? null,
      args: h.args ?? null,
      caller: h.caller ?? null,
      coins: h.coins ?? null,
    },
    local: {
      package: l.package ?? null,
      function: l.function ?? null,
      args: l.args ?? null,
      caller: l.caller ?? null,
      coins: l.coins ?? null,
    },
  }

  let result: ComparisonResult
  let explanation: string
  let confidence: ComparisonItem['confidence'] = 'confirmed'
  if (diffs.length > 0) {
    result = 'different'
    explanation = `Decoded transaction inputs differ from local reconstruction inputs: ${diffs.join('; ')}.`
  } else if (!historicalFull || !localFull) {
    result = 'partial'
    confidence = 'unverified'
    explanation =
      'Only the available decoded input fields could be compared; some input evidence is missing.'
  } else if (message.partial || transaction.messages.length > 1) {
    result = 'partial'
    confidence = 'strong'
    explanation = message.partial
      ? 'Decoded inputs and local inputs match, but the decoded message is marked partial.'
      : 'Decoded call inputs and local inputs match, but the transaction has multiple messages and earlier messages are not replayed.'
  } else {
    result = 'exact'
    explanation = 'Decoded transaction inputs match the local reconstruction inputs.'
  }

  const item: ComparisonItem = {
    dimension: 'inputs',
    result,
    explanation,
    historical: side('decoded-tx', transaction.messages.length > 0, value.historical, [historicalRef]),
    local: side('local-reproduction', localAvailable, value.local, localAvailable ? [localRef] : []),
    method: 'value-compare',
    confidence,
    missing: [...new Set(missing)],
    notes,
  }
  return {
    item,
    historical: historicalFull ? (h as NormalizedInputs) : null,
    local: localFull ? (l as NormalizedInputs) : null,
  }
}

function sourceEvidenceType(
  status: SourceFileCheck['status'],
  provenance: SourceProvenance,
): ComparisonEvidence['type'] {
  if (status === 'verified-execution-time' && provenance === 'tx-package') return 'decoded-tx'
  if (status === 'verified-current' || provenance === 'qfile-tip') return 'current-chain-source'
  return 'historical-source'
}

function sourceEvidenceLabel(file: SourceFileCheck, provenance: SourceProvenance): string {
  const height = file.checkedHeight
  if (provenance === 'tx-package' || file.status === 'verified-execution-time') {
    return 'package bytes carried by the transaction (execution-time source evidence)'
  }
  if (file.status === 'verified-transaction-height') {
    return `vm/qfile at transaction height ${height ?? 'unknown'} (post-block state)`
  }
  if (file.status === 'verified-prior-height') {
    return `vm/qfile at prior height ${height ?? 'height-1'} (not transaction height)`
  }
  if (file.status === 'verified-current') {
    return `vm/qfile at current tip (${height === null ? 'tip' : `height ${height}`})`
  }
  if (provenance === 'qfile-tx-height') return `vm/qfile at transaction height ${height ?? 'unknown'}`
  if (provenance === 'qfile-prior-height') return `vm/qfile at prior height ${height ?? 'height-1'}`
  if (provenance === 'qfile-tip') return 'vm/qfile at current tip'
  return `source provenance ${provenance}`
}

function sourceRealmFor(
  sources: TransactionSourcesResponse | null,
  trace: TraceBundle | null,
  message: GnoMessage | null,
): RealmSourceInfo | null {
  if (!sources) return null
  const localPackage = trace?.runMeta?.reconstructionInputs?.package ?? trace?.runMeta?.package
  if (localPackage) {
    const exact = sources.realms.find((realm) => realm.path === localPackage)
    if (exact) return exact
  }
  if (message?.realmPath) {
    const exact = sources.realms.find((realm) => realm.path === message.realmPath)
    if (exact) return exact
  }
  return sources.realms[0] ?? null
}

function compareSource(
  sources: TransactionSourcesResponse | null,
  trace: TraceBundle | null,
  traceId: string | null,
  message: GnoMessage | null,
): ComparisonItem {
  const meta = trace?.runMeta ?? null
  const localRef = ev(
    'local-source',
    traceId ? `trace:${traceId}:sources` : 'trace:none',
    'local source files read through the local source roots',
  )
  const realm = sourceRealmFor(sources, trace, message)
  if (!realm) {
    return {
      dimension: 'source',
      result: 'unavailable',
      explanation: sources
        ? 'No matching realm was found in the source intelligence response.'
        : 'Source intelligence is unavailable for this transaction.',
      historical: side('vm/qfile', false, null, []),
      local: side('local-source', Boolean(meta), meta ? { package: meta.package } : null, meta ? [localRef] : []),
      method: 'not-comparable',
      confidence: 'unverified',
      missing: [sources ? 'historical-source-realm' : 'source-intelligence-unavailable'],
      notes: [],
    }
  }

  const files = realm.source.files
  const notes: string[] = []
  const missing: string[] = []
  const mismatches: string[] = []
  const evidenceNotes = new Set<string>()
  const chainFiles = files.filter((file) => file.chainSha256 !== null)
  const localFiles = files.filter((file) => file.localSha256 !== null)
  const chainProvenance = realm.source.provenance
  const hasValidChainProvenance = CHAIN_PROVENANCES.includes(chainProvenance)

  const evaluated = files.map((file) => {
    const identityValid = isSafePackageFileName(file.file)
    const chainValid = file.chainSha256 !== null && hasValidChainProvenance
    const localValid =
      file.localSha256 !== null &&
      Boolean(file.localDir) &&
      file.localProvenance !== undefined &&
      LOCAL_PROVENANCES.includes(file.localProvenance)
    const label = sourceEvidenceLabel(file, chainProvenance)
    if (file.status === 'verified-execution-time') evidenceNotes.add('source was verified at execution time from bytes carried by the transaction')
    else if (file.status === 'verified-transaction-height') {
      evidenceNotes.add(
        `source was verified at transaction block height (post-block state); this does not prove the same bytes were active at execution time`,
      )
    } else if (file.status === 'verified-prior-height') {
      evidenceNotes.add('source was verified at a prior block height (height-1), not at transaction height or execution time')
    } else if (file.status === 'verified-current') {
      evidenceNotes.add('source was verified at the current chain tip, not at transaction height or execution time')
    }
    if (!identityValid) {
      missing.push(`source-identity-invalid:${file.file}`)
      return { file, outcome: 'invalid' as const, label }
    }
    if (file.chainSha256 === null) {
      missing.push(`historical-source-missing:${file.file}`)
      return { file, outcome: 'missing' as const, label }
    }
    if (file.localSha256 === null) {
      missing.push(`local-source-missing:${file.file}`)
      return { file, outcome: 'missing' as const, label }
    }
    if (!chainValid || !localValid) {
      if (!chainValid) missing.push(`historical-source-provenance-invalid:${file.file}`)
      if (!localValid) missing.push(`local-source-provenance-invalid:${file.file}`)
      return { file, outcome: 'invalid' as const, label }
    }
    if (file.chainSha256 !== file.localSha256) {
      mismatches.push(
        `${file.file}: local sha256 ${file.localSha256} differs from ${label} sha256 ${file.chainSha256}`,
      )
      return { file, outcome: 'different' as const, label }
    }
    if (file.status === 'verified-execution-time') {
      return { file, outcome: 'execution-time' as const, label }
    }
    if (file.status === 'verified-transaction-height') {
      return { file, outcome: 'tx-height' as const, label }
    }
    if (file.status === 'verified-prior-height') {
      return { file, outcome: 'prior-height' as const, label }
    }
    if (file.status === 'verified-current') {
      return { file, outcome: 'current-tip' as const, label }
    }
    return { file, outcome: 'matched-other' as const, label }
  })

  for (const note of evidenceNotes) notes.push(`${note}.`)
  if (realm.source.status === 'mismatch' && mismatches.length === 0) {
    missing.push('source-mismatch-detail-unavailable')
  }
  if (localFiles.length === 0) missing.push('local-source-unavailable')
  if (chainFiles.length === 0) missing.push('historical-source-unavailable')
  if (realm.source.provenance === 'none' && chainFiles.length > 0) {
    missing.push('historical-source-provenance-missing')
  }

  const historicalValue = {
    realm: realm.path,
    status: realm.source.status,
    provenance: realm.source.provenance,
    checkedHeight: realm.source.checkedHeight,
    attemptedHeights: realm.source.attemptedHeights,
    files: files.map((file) => ({
      file: file.file,
      chainSha256: file.chainSha256,
      checkedHeight: file.checkedHeight ?? null,
      status: file.status,
      evidence: sourceEvidenceLabel(file, chainProvenance),
    })),
  }
  const localValue = {
    files: files.map((file) => ({
      file: file.file,
      localSha256: file.localSha256,
      localBytes: file.localBytes,
      localDir: file.localDir,
      localProvenance: file.localProvenance ?? null,
    })),
  }
  const historicalEvidence: ComparisonEvidence[] = chainFiles.map((file) =>
    ev(
      sourceEvidenceType(file.status, chainProvenance),
      `vm/qfile:${realm.path}/${file.file}${file.checkedHeight !== undefined && file.checkedHeight !== null ? `@${file.checkedHeight}` : ''}`,
      sourceEvidenceLabel(file, chainProvenance),
    ),
  )
  const localEvidence: ComparisonEvidence[] = localFiles.map((file) =>
    ev(
      'local-source',
      `${file.localDir ?? 'local'}/${file.file}`,
      `local source via ${file.localProvenance ?? 'unknown provenance'}`,
    ),
  )

  let result: ComparisonResult
  let explanation: string
  let confidence: ComparisonItem['confidence'] = 'strong'
  if (mismatches.length > 0) {
    result = 'different'
    confidence = 'confirmed'
    explanation = `Source digest mismatch: ${mismatches.length} file(s) differ between local source and chain evidence.`
  } else if (chainFiles.length === 0 || localFiles.length === 0) {
    result = 'unavailable'
    confidence = 'unverified'
    explanation =
      chainFiles.length === 0
        ? 'No historical chain source bytes are available for comparison.'
        : 'No local source files are available for comparison.'
  } else if (evaluated.every((entry) => entry.outcome === 'invalid')) {
    result = 'not-comparable'
    confidence = 'unverified'
    explanation = 'Source digests cannot be compared because provenance or file identity is not valid.'
  } else if (evaluated.some((entry) => entry.outcome === 'missing' || entry.outcome === 'invalid')) {
    result = 'partial'
    confidence = 'unverified'
    explanation = 'Some source files matched, but other files lack valid provenance, identity, or one side of the evidence.'
  } else {
    const outcomes = new Set(evaluated.map((entry) => entry.outcome))
    if (outcomes.has('execution-time') && outcomes.size === 1) {
      result = 'exact'
      confidence = 'confirmed'
      explanation =
        'Local source digests match package bytes carried by the transaction (execution-time source evidence).'
    } else if (outcomes.has('tx-height') && !outcomes.has('prior-height') && !outcomes.has('current-tip')) {
      result = 'exact'
      confidence = 'strong'
      explanation =
        'Local source digests match vm/qfile at the transaction block height (post-block state). This does not prove the same bytes were active at execution time.'
    } else {
      result = 'partial'
      confidence = outcomes.has('current-tip') ? 'heuristic' : 'strong'
      explanation =
        'Local source digests match chain evidence, but at least one file is verified at prior height or current tip rather than transaction height or execution time.'
    }
  }
  if (result === 'exact' && evaluated.some((entry) => entry.outcome === 'tx-height')) {
    notes.push(
      'Transaction-height source verification uses post-block state; another transaction in the same block could have changed the package before or after this transaction.',
    )
  }

  return {
    dimension: 'source',
    result,
    explanation,
    historical: side('vm/qfile', chainFiles.length > 0 || realm.source.status !== 'unavailable', historicalValue, historicalEvidence),
    local: side('local-source', localFiles.length > 0, localValue, localEvidence),
    method: mismatches.length > 0 || files.length > 0 ? 'sha256-compare' : 'not-comparable',
    confidence,
    missing: [...new Set(missing)],
    notes,
  }
}

function compareCalls(
  transaction: GnoTransaction,
  trace: TraceBundle | null,
  traceId: string | null,
): ComparisonItem {
  const callEvents = trace?.callEvents ?? []
  const localEntries = callEvents.filter(
    (event) => event.kind === 'enter' && event.function !== '' && !event.native,
  )
  const historicalEvents: GnoEvent[] = transaction.events
  const historicalRef = ev(
    'on-chain',
    'tx-result:events',
    `${historicalEvents.length} emitted event(s); RPC has no VM call stack`,
  )
  const localRef = ev(
    'local-vm',
    traceId ? `trace:${traceId}:calls` : 'trace:none',
    `${localEntries.length} local call entry event(s) from the VM frame stack`,
  )
  const historicalSide = side(
    'tx-result',
    historicalEvents.length > 0,
    {
      events: historicalEvents.map((event) => ({
        type: event.type,
        pkgPath: event.pkgPath,
        func: event.func,
      })),
    },
    historicalEvents.length > 0 ? [historicalRef] : [],
  )
  const localSide = side(
    'trace',
    Boolean(trace?.runMeta) && localEntries.length > 0,
    {
      calls: localEntries.slice(0, 200).map((event) => ({
        function: event.function,
        realm: event.realm ?? null,
        file: event.file ?? null,
        line: event.line ?? null,
      })),
    },
    localEntries.length > 0 ? [localRef] : [],
  )
  const notes = [
    'On-chain evidence has emitted events only; Gno RPC exposes no historical VM call stack.',
  ]
  if (!trace?.runMeta) {
    return {
      dimension: 'calls',
      result: 'unavailable',
      explanation: 'No local trace metadata is available for call comparison.',
      historical: historicalSide,
      local: localSide,
      method: 'not-comparable',
      confidence: 'unverified',
      missing: ['local-trace'],
      notes,
    }
  }
  if (localEntries.length === 0) {
    return {
      dimension: 'calls',
      result: 'unavailable',
      explanation: 'The local trace has no call record entries to compare.',
      historical: historicalSide,
      local: localSide,
      method: 'not-comparable',
      confidence: 'unverified',
      missing: ['local-call-record'],
      notes,
    }
  }
  if (historicalEvents.length === 0) {
    return {
      dimension: 'calls',
      result: 'unavailable',
      explanation: 'The transaction emitted no events, so there is no historical call observation to compare.',
      historical: historicalSide,
      local: localSide,
      method: 'not-comparable',
      confidence: 'unverified',
      missing: ['historical-events', 'historical-call-stack'],
      notes,
    }
  }

  const matchEvent = (event: GnoEvent) => {
    if (!event.func) return false
    return localEntries.some((entry) => {
      if (entry.function !== event.func) return false
      if (!event.pkgPath) return true
      return entry.realm === event.pkgPath
    })
  }
  const matched = historicalEvents.filter(matchEvent)
  const uniqueMatched = [
    ...new Set(matched.map((event) => `${event.pkgPath}.${event.func}`)),
  ]
  if (matched.length > 0) {
    return {
      dimension: 'calls',
      result: 'partial',
      explanation:
        'Some on-chain event targets match local call entry names. This is a partial observation only: RPC has no historical call stack, so it is not proof of equivalent calls.',
      historical: historicalSide,
      local: localSide,
      method: 'event-overlap',
      confidence: 'heuristic',
      missing: ['historical-call-stack'],
      notes: [
        ...notes,
        `Matched event targets: ${uniqueMatched.join(', ')}.`,
        `${historicalEvents.length - matched.length} historical event(s) did not match a local call entry.`,
      ],
    }
  }
  return {
    dimension: 'calls',
    result: 'not-comparable',
    explanation:
      'On-chain events do not name any local call entry. Without a historical call stack, this cannot prove the call stacks differed.',
    historical: historicalSide,
    local: localSide,
    method: 'not-comparable',
    confidence: 'unverified',
    missing: ['historical-call-stack'],
    notes,
  }
}

function compareState(
  transaction: GnoTransaction,
  trace: TraceBundle | null,
  traceId: string | null,
): { item: ComparisonItem; historicalAtHeight: boolean; historicalHasState: boolean } {
  const meta = trace?.runMeta ?? null
  const balances = transaction.balances
  const namedValues = transaction.realms.map((realm) => ({
    path: realm.path,
    namedValues: realm.names ?? null,
  }))
  const hasHistoricalBalances = balances.length > 0
  const hasHistoricalNames = namedValues.some(
    (realm) => Array.isArray(realm.namedValues) && realm.namedValues.length > 0,
  )
  const historicalAvailable = hasHistoricalBalances || hasHistoricalNames
  const historicalAtHeight =
    hasHistoricalBalances && balances.every((change) => change.source === 'bank-at-height')
  const notes: string[] = []
  const missing: string[] = []
  const historicalValue = {
    balances: balances.map((change) => ({
      address: change.address,
      denom: change.denom,
      before: change.before,
      after: change.after,
      delta: change.delta,
      source: change.source,
      note: change.note ?? null,
    })),
    namedValues,
  }
  const historicalEvidence: ComparisonEvidence[] = []
  if (hasHistoricalBalances) {
    historicalEvidence.push(
      ev(
        'on-chain',
        'bank/balances',
        historicalAtHeight
          ? 'bank balances read at transaction height'
          : 'bank balances with tip or unavailable height provenance',
      ),
    )
  }
  if (hasHistoricalNames) {
    historicalEvidence.push(
      ev(
        'on-chain',
        'vm/qpkg_json',
        'package named values read from current chain info; names only, no historical values at height',
      ),
    )
  }
  if (!historicalAtHeight) {
    if (hasHistoricalBalances) {
      notes.push('Historical bank balances at transaction height are unavailable; some balances are tip-based or missing height provenance.')
      missing.push('historical-state-at-height')
    }
    if (hasHistoricalNames) {
      notes.push('Package named values come from current chain package info and expose names only, not values at transaction height.')
      missing.push('historical-package-values')
    }
  }

  const localDiffs = trace?.stateDiffs ?? []
  const localAvailable = meta !== null
  const localValue = {
    stateDiffs: localDiffs,
    note: 'Local package state changes from fresh local initialization; mock bank balances are not part of this diff.',
  }
  const localEvidence: ComparisonEvidence[] = localAvailable
    ? [
        ev(
          'local-vm',
          traceId ? `trace:${traceId}:state-diff` : 'trace:local-state',
          'local state diff from VM store snapshots before and after the run',
        ),
      ]
    : []

  const historicalSide = side('on-chain', historicalAvailable, historicalValue, historicalEvidence)
  const localSide = side('local-reproduction', localAvailable, localValue, localEvidence)

  if (!historicalAvailable) {
    return {
      item: {
        dimension: 'state',
        result: 'unavailable',
        explanation: 'No historical state observation is available for this transaction.',
        historical: historicalSide,
        local: localSide,
        method: 'not-comparable',
        confidence: 'unverified',
        missing: [...new Set([...missing, 'historical-state'])],
        notes: [...notes, 'Historical state was not available from the node; no state equivalence is claimed.'],
      },
      historicalAtHeight,
      historicalHasState: false,
    }
  }
  if (!localAvailable) {
    return {
      item: {
        dimension: 'state',
        result: 'unavailable',
        explanation: 'No local trace is available for state comparison.',
        historical: historicalSide,
        local: localSide,
        method: 'not-comparable',
        confidence: 'unverified',
        missing: [...new Set([...missing, 'local-trace'])],
        notes,
      },
      historicalAtHeight,
      historicalHasState: true,
    }
  }

  const localChangedNames = new Set(
    localDiffs.flatMap((diff) => diff.changes.map((change) => change.name)),
  )
  const historicalNames = new Set(
    namedValues.flatMap((realm) => realm.namedValues ?? []),
  )
  const overlap = [...localChangedNames].filter((name) => historicalNames.has(name)).sort()
  const sharedNote =
    'Local state diffs cover package variables after fresh local initialization; historical evidence covers bank balances and package value names, not a full historical store snapshot.'

  if (overlap.length > 0) {
    notes.push(`Shared same-named package variables: ${overlap.join(', ')}.`)
    notes.push('Historical package named values expose names only, so values are not compared.')
    return {
      item: {
        dimension: 'state',
        result: 'partial',
        explanation:
          'Local changed variables and historical package named values share the same names, but historical values are unavailable. This is a partial observation, not proof of historical equivalence.',
        historical: historicalSide,
        local: localSide,
        method: 'name-overlap',
        confidence: 'heuristic',
        missing: [...new Set([...missing, 'historical-package-state-values'])],
        notes: [...notes, sharedNote],
      },
      historicalAtHeight,
      historicalHasState: true,
    }
  }

  return {
    item: {
      dimension: 'state',
      result: 'not-comparable',
      explanation:
        'No same-named state value exists on both sides. Historical evidence has bank balances and package value names; local evidence has package state diffs. They are shown separately and never treated as equivalent.',
      historical: historicalSide,
      local: localSide,
      method: 'not-comparable',
      confidence: 'unverified',
      missing: [...new Set([...missing, 'common-state-identity'])],
      notes: [...notes, sharedNote],
    },
    historicalAtHeight,
    historicalHasState: true,
  }
}

function normalizeErrorText(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim()
}

function compareErrors(
  transaction: GnoTransaction,
  trace: TraceBundle | null,
  traceId: string | null,
  inputs: ComparisonItem,
  source: ComparisonItem,
): ComparisonItem {
  const meta = trace?.runMeta ?? null
  const historicalRef = ev(
    'on-chain',
    'tx-result',
    `transaction status ${transaction.status}${transaction.error ? ` with error: ${transaction.error.message}` : ''}`,
  )
  const localRef = ev(
    'local-vm',
    traceId ? `trace:${traceId}:run-meta` : 'trace:none',
    meta
      ? `local run ${meta.panic || meta.outOfGas ? 'failed' : 'finished without panic'}`
      : 'no local trace metadata',
  )
  const historicalValue = {
    status: transaction.status,
    errorType: transaction.error?.type ?? null,
    errorMessage: transaction.error?.message ?? null,
    errorDetail: transaction.error?.detail ?? null,
  }
  const localStatusAvailable = meta !== null
  const localFailed = Boolean(meta && ((meta.panic && meta.panic.trim() !== '') || meta.outOfGas))
  const localValue = meta
    ? {
        status: localFailed ? 'failed' : 'success',
        panic: meta.panic ?? null,
        outOfGas: meta.outOfGas === true,
      }
    : null
  const historicalSide = side('tx-result', true, historicalValue, [historicalRef])
  const localSide = side('local-reproduction', localStatusAvailable, localValue, localStatusAvailable ? [localRef] : [])

  if (!localStatusAvailable) {
    return {
      dimension: 'errors',
      result: 'unavailable',
      explanation: 'No local trace metadata is available to compare execution status.',
      historical: historicalSide,
      local: localSide,
      method: 'status-compare',
      confidence: 'unverified',
      missing: ['local-trace'],
      notes: [],
    }
  }

  const historicalStatus = transaction.status
  const localStatus = localFailed ? 'failed' : 'success'
  const notes = [
    'Error text comparison uses explicit normalization only: line endings are normalized and surrounding whitespace is trimmed. No fuzzy matching is used.',
  ]
  if (historicalStatus !== localStatus) {
    return {
      dimension: 'errors',
      result: 'different',
      explanation: `Execution status differs: historical transaction ${historicalStatus}, local run ${localStatus}.`,
      historical: historicalSide,
      local: localSide,
      method: 'status-compare',
      confidence: 'confirmed',
      missing: [],
      notes,
    }
  }

  const contextDiff = inputs.result === 'different' || source.result === 'different'
  const contextExact = inputs.result === 'exact'
  const baseNote =
    contextDiff
      ? 'Inputs or source differ, so matching status or error text is not the same execution.'
      : !contextExact
        ? 'Input equality is not exact, so matching status or error text is only a partial observation.'
        : ''

  if (historicalStatus === 'success') {
    const result: ComparisonResult = contextDiff || !contextExact ? 'partial' : 'exact'
    const explanation =
      result === 'exact'
        ? 'Both the historical transaction and the local run report success.'
        : 'Both sides report success, but the input/source context is not exact, so this is a partial observation only.'
    return {
      dimension: 'errors',
      result,
      explanation,
      historical: historicalSide,
      local: localSide,
      method: 'status-compare',
      confidence: result === 'exact' ? 'confirmed' : 'heuristic',
      missing: contextExact ? [] : ['exact-input-context'],
      notes: [...notes, ...(baseNote ? [baseNote] : [])],
    }
  }

  const historicalText = transaction.error?.message
    ? normalizeErrorText(transaction.error.message)
    : null
  const localText = meta?.panic ? normalizeErrorText(meta.panic) : null
  if (historicalText === null || localText === null) {
    return {
      dimension: 'errors',
      result: 'partial',
      explanation:
        'Both sides report failure, but one side has no error text to compare after explicit normalization.',
      historical: historicalSide,
      local: localSide,
      method: 'status-compare',
      confidence: 'strong',
      missing: [
        ...(historicalText === null ? ['historical-error-text'] : []),
        ...(localText === null ? ['local-error-text'] : []),
      ],
      notes,
    }
  }
  if (historicalText !== localText) {
    return {
      dimension: 'errors',
      result: 'different',
      explanation: `Both sides failed, but normalized error text differs: historical ${JSON.stringify(historicalText)} vs local ${JSON.stringify(localText)}.`,
      historical: historicalSide,
      local: localSide,
      method: 'string-compare',
      confidence: 'confirmed',
      missing: [],
      notes,
    }
  }
  const result: ComparisonResult = contextDiff || !contextExact ? 'partial' : 'exact'
  return {
    dimension: 'errors',
    result,
    explanation:
      result === 'exact'
        ? 'Both sides failed with the same error text after explicit normalization.'
        : 'Both sides failed with the same normalized error text, but the input/source context is not exact, so this is a partial observation only.',
    historical: historicalSide,
    local: localSide,
    method: 'string-compare',
    confidence: result === 'exact' ? 'confirmed' : 'heuristic',
    missing: contextExact ? [] : ['exact-input-context'],
    notes: [...notes, ...(baseNote ? [baseNote] : [])],
  }
}

function compareGas(
  transaction: GnoTransaction,
  trace: TraceBundle | null,
  traceId: string | null,
): ComparisonItem {
  const meta = trace?.runMeta ?? null
  const historicalAvailable = transaction.gasUsed !== null || transaction.gasWanted !== null
  const historicalValue = {
    gasUsed: transaction.gasUsed,
    gasWanted: transaction.gasWanted,
    source: 'tx-result',
    note: 'Chain gas includes transaction overhead and all execution work in the transaction.',
  }
  const localAvailable = meta !== null
  const localValue = meta
    ? {
        metered: meta.metered,
        gasUsed: meta.metered ? meta.gasUsed : null,
        gasLimit: meta.gasLimit,
        outOfGas: meta.outOfGas === true,
        note: 'Local gas is VM-only and exists only when a real gas meter was installed.',
      }
    : null
  const historicalSide = side(
    'tx-result',
    historicalAvailable,
    historicalValue,
    historicalAvailable
      ? [ev('on-chain', 'tx-result:gas', `GasUsed=${transaction.gasUsed ?? 'unknown'} GasWanted=${transaction.gasWanted ?? 'unknown'}`)]
      : [],
  )
  const localSide = side(
    'local-reproduction',
    localAvailable,
    localValue,
    meta
      ? [ev('local-vm', traceId ? `trace:${traceId}:run-meta` : 'trace:local-gas', meta.metered ? `metered VM gas ${meta.gasUsed}` : 'unmetered local run')]
      : [],
  )
  const gasNotes = [
    'Chain gas and local VM gas are separate measurements. Chain gas includes transaction and execution overhead in addition to VM work, so the two values are not expected to be equal.',
  ]

  if (!localAvailable) {
    return {
      dimension: 'gas',
      result: 'unavailable',
      explanation: 'No local trace metadata is available for gas comparison.',
      historical: historicalSide,
      local: localSide,
      method: 'not-comparable',
      confidence: 'unverified',
      missing: ['local-trace'],
      notes: gasNotes,
    }
  }
  if (!historicalAvailable) {
    return {
      dimension: 'gas',
      result: 'unavailable',
      explanation: 'The historical transaction has no chain gas values to compare.',
      historical: historicalSide,
      local: localSide,
      method: 'not-comparable',
      confidence: 'unverified',
      missing: ['historical-gas'],
      notes: gasNotes,
    }
  }
  if (!meta?.metered) {
    return {
      dimension: 'gas',
      result: 'not-comparable',
      explanation:
        'The local run is unmetered, so local VM gas was not measured. Chain gas is shown, but no value comparison is made.',
      historical: historicalSide,
      local: localSide,
      method: 'not-comparable',
      confidence: 'unverified',
      missing: ['local-gas-meter'],
      notes: gasNotes,
    }
  }
  return {
    dimension: 'gas',
    result: 'partial',
    explanation:
      'Both sides have gas values, but they are separate measurements. Chain gas includes additional transaction and execution overhead, so this comparison never claims equality.',
    historical: historicalSide,
    local: localSide,
    method: 'separate-measurements',
    confidence: 'heuristic',
    missing: [],
    notes: gasNotes,
  }
}

export interface ComparisonEvidenceInput {
  transaction: GnoTransaction
  sources: TransactionSourcesResponse | null
  trace: TraceBundle | null
  traceId: string | null
  sourceWarning?: string
}

/**
 * Pure comparison engine: normalizes evidence from decoded transaction data,
 * source intelligence and a local trace bundle. It never calls RPC and never
 * claims historical replay.
 */
export function compareTransactionEvidence(input: ComparisonEvidenceInput): TransactionComparison {
  const { transaction, sources, trace, traceId } = input
  const message = transaction.messages.filter((m) => m.kind === 'call')[0] ?? null
  const warnings: string[] = []
  if (trace) warnings.push(...trace.warnings)
  if (sources) warnings.push(...sources.warnings)
  if (input.sourceWarning) warnings.push(input.sourceWarning)
  if (transaction.messages.length > 1) {
    warnings.push(
      `Transaction has ${transaction.messages.length} messages. Local reproduction compares one message at a time and does not replay earlier messages.`,
    )
  }
  if (trace?.runMeta?.historicalReplay === true) {
    warnings.push('Local trace metadata claims historical replay, which local reproduction never provides.')
  }

  const inputComparison = compareInputs(transaction, trace, traceId)
  const sourceItem = compareSource(sources, trace, traceId, message)
  const callsItem = compareCalls(transaction, trace, traceId)
  const stateResult = compareState(transaction, trace, traceId)
  const errorsItem = compareErrors(
    transaction,
    trace,
    traceId,
    inputComparison.item,
    sourceItem,
  )
  const gasItem = compareGas(transaction, trace, traceId)

  const items: ComparisonItem[] = [
    inputComparison.item,
    sourceItem,
    callsItem,
    stateResult.item,
    errorsItem,
    gasItem,
  ]

  const mismatches: ComparisonMismatch[] = []
  for (const item of items) {
    if (item.result !== 'different') continue
    if (item.dimension === 'inputs') {
      mismatches.push({ dimension: 'inputs', detail: item.explanation })
    } else if (item.dimension === 'source') {
      for (const missingNote of item.missing) {
        if (missingNote.startsWith('source-identity-invalid')) {
          mismatches.push({ dimension: 'source', detail: missingNote })
        }
      }
      mismatches.push({ dimension: 'source', detail: item.explanation })
    } else {
      mismatches.push({ dimension: item.dimension, detail: item.explanation })
    }
  }

  const meta = trace?.runMeta ?? null
  const localAvailable = Boolean(trace?.runMeta || trace?.files.length)
  const localReproduction =
    meta?.localReproduction === true ||
    meta?.source === 'local-reproduction' ||
    meta?.executionMode === 'call'

  const missingHistoricalState = [
    'Exact historical chain state at transaction execution is not available; local reconstruction uses fresh package initialization, local source, and a mock bank.',
  ]
  if (!stateResult.historicalAtHeight) {
    missingHistoricalState.push(
      'Historical state at the transaction height is incomplete or unavailable; current or missing state is shown explicitly.',
    )
  }
  if (sourceItem.result !== 'exact' || sourceItem.notes.some((note) => note.includes('does not prove'))) {
    missingHistoricalState.push(
      'The source active at execution time is not proven unless source evidence is marked verified-execution-time.',
    )
  }
  if (callsItem.missing.includes('historical-call-stack')) {
    missingHistoricalState.push('The historical VM call stack is unavailable; on-chain events are only partial observations.')
  }

  return {
    hash: transaction.hash,
    network: transaction.network,
    traceId,
    localAvailable,
    localReproduction,
    historicalReplay: false,
    missingHistoricalState: [...new Set(missingHistoricalState)],
    items,
    mismatches,
    warnings: [...new Set(warnings)],
  }
}

export interface GetComparisonOptions {
  traceId?: string | null
}

/**
 * Builds the historical-vs-local comparison for one transaction. Historical
 * evidence comes from the decoded transaction and source intelligence. Local
 * evidence comes from an existing trace id; no reconstruction is started here.
 */
export async function getTransactionComparison(
  hashInput: string,
  network: GnoNetworkId,
  options: GetComparisonOptions = {},
): Promise<TransactionComparison> {
  const traceId = (options.traceId ?? '').trim() || null
  if (traceId && !isValidTraceId(traceId)) {
    const error = new Error('Invalid trace id.') as Error & { code?: string }
    error.code = 'INVALID_REQUEST'
    throw error
  }

  const transaction = await buildGnoTransaction(hashInput, { network })
  let sources: TransactionSourcesResponse | null = null
  let sourceWarning: string | undefined
  try {
    sources = await getSourceIntelligence(hashInput, network)
  } catch (error) {
    sourceWarning = `Source intelligence failed: ${error instanceof Error ? error.message : 'unknown error'}`
  }
  const trace = traceId ? await loadTraceBundle(traceId) : null
  return compareTransactionEvidence({ transaction, sources, trace, traceId, sourceWarning })
}
