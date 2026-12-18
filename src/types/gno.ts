/**
 * Normalized Gno.land models.
 *
 * The frontend and API only depend on these types. Nothing outside
 * `src/lib/gno/*` may depend on raw Tendermint2 RPC response shapes.
 */

export type GnoNetworkId = 'mainnet' | 'testnet' | 'local'

export interface GnoNetwork {
  id: GnoNetworkId
  label: string
  chainId: string
  rpcUrl: string
  gnowebUrl: string
  /**
   * Tendermint2 nodes do not expose `tx_search`. A public indexer is needed
   * for anything other than exact-hash lookups.
   */
  indexerUrl?: string
}

/** A coin amount as reported by the chain, e.g. { denom: 'ugnot', amount: '23047' }. */
export interface GnoCoin {
  denom: string
  amount: string
}

export type GnoMessageKind =
  | 'call'
  | 'add_package'
  | 'run'
  | 'send'
  | 'unknown'

/** A decoded message from the signed transaction (std.Tx messages). */
export interface GnoMessage {
  index: number
  /** Amino type URL, e.g. `/vm.m_call`. */
  typeUrl: string
  kind: GnoMessageKind
  label: string
  /** Bech32 address of the message signer, when it can be decoded. */
  sender?: string
  /** Realm or package path (gno.land/r/...). */
  realmPath?: string
  functionName?: string
  args?: string[]
  /** Coins attached to the message. */
  coins: GnoCoin[]
  packageName?: string
  /** Files included in a package deployment. */
  files?: GnoPackageFile[]
  /** True when the message body could not be fully decoded. */
  partial: boolean
}

/** One file carried by a package deploy or script transaction. */
export interface GnoPackageFile {
  name: string
  size: number
  /** UTF-8 body when it fits the decode cap (additive). */
  body?: string
  /** True when the body was over the cap and was omitted. */
  bodyOmitted?: boolean
}

export interface GnoEventAttr {
  key: string
  value: string
}

export interface GnoEvent {
  type: string
  pkgPath: string
  func: string
  attrs: GnoEventAttr[]
}

/**
 * One parsed line of the execution log.
 * Gno reports per-message summaries (`msg:0,success:true,log:...,events:[...]`)
 * rather than a VM call stack. `kind` says which evidence a line is.
 */
export type GnoLogKind = 'message' | 'event' | 'error' | 'info' | 'raw'

export interface GnoLogLine {
  index: number
  kind: GnoLogKind
  raw: string
  messageIndex?: number
  success?: boolean
  message?: string
  events?: GnoEvent[]
}

/** A balance read for one address, at one block height. */
export interface GnoBalanceSnapshot {
  address: string
  height: number | null
  coins: GnoCoin[]
  /** Where the value came from: bank query at height, or the chain tip. */
  source: 'bank-at-height' | 'bank-tip' | 'unavailable'
  error?: string
}

export interface GnoBalanceChange {
  address: string
  denom: string
  before: string | null
  after: string | null
  delta: string | null
  source: 'bank-at-height' | 'bank-tip' | 'unavailable'
  note?: string
}

export interface GnoAccountInfo {
  address: string
  accountNumber: string | null
  sequence: string | null
  source: 'auth-query' | 'unavailable'
  raw?: string
}

export interface GnoRealmInfo {
  path: string
  /** True when `vm/qpkg_json` answered for this path. */
  exists: boolean
  name?: string
  /** Top-level names reported by qpkg_json. */
  names?: string[]
  renderAvailable?: boolean
  source: 'qpkg_json' | 'unavailable'
  error?: string
}

export type GnoTxStatus = 'success' | 'failed'

export interface GnoErrorInfo {
  /** Amino type of the error, e.g. `/vm.PanicError`. */
  type: string | null
  /** Human readable single line message. */
  message: string
  /** Full log text as returned by the node. */
  detail: string
  /** Best-effort signature extracted from the error log, e.g. `abort`. */
  signature: string | null
}

export interface GnoBlockInfo {
  height: number
  time: string | null
  hash: string | null
  chainId: string | null
  proposerAddress: string | null
  numTxs: number
  source: 'block' | 'unavailable'
  error?: string
}

/** A node in the execution view. Every node is backed by real chain data. */
export interface GnoExecutionNode {
  id: string
  kind: 'transaction' | 'message' | 'event' | 'log'
  label: string
  /** Secondary line, e.g. realm path + function. */
  detail?: string
  status: 'success' | 'failed' | 'unknown'
  /** Where this node came from: decoded tx bytes, tx_result, or abci_query. */
  evidence: 'signed-tx' | 'tx-result' | 'block' | 'query'
  children: GnoExecutionNode[]
  messageIndex?: number
}

/** Where one data group in the transaction view came from. */
export type GnoEvidenceTag =
  | 'on-chain'
  | 'decoded-tx'
  | 'tx-result'
  | 'block'
  | 'unavailable'

export interface GnoTransactionEvidence {
  transaction: GnoEvidenceTag
  messages: GnoEvidenceTag
  events: GnoEvidenceTag
  block: GnoEvidenceTag
  balances: GnoEvidenceTag
  accounts: GnoEvidenceTag
  realms: GnoEvidenceTag
}

export interface GnoTransaction {
  hash: string
  hashHex: string
  network: GnoNetworkId
  chainId: string
  status: GnoTxStatus
  block: GnoBlockInfo
  index: number | null
  gasWanted: string | null
  gasUsed: string | null
  fee: GnoCoin[]
  signers: string[]
  messages: GnoMessage[]
  events: GnoEvent[]
  logs: GnoLogLine[]
  error: GnoErrorInfo | null
  execution: GnoExecutionNode
  balances: GnoBalanceChange[]
  accounts: GnoAccountInfo[]
  realms: GnoRealmInfo[]
  /** Raw, undecoded transaction bytes (base64). Always available. */
  rawTxBase64: string | null
  /** Raw tx_result block, for the developer view. */
  rawResult: Record<string, unknown> | null
  /** Decoded memo, when the transaction carried one. */
  memo?: string | null
  /** Number of signatures in the signed transaction, when decoded. */
  signatureCount?: number | null
  /** Sender values are decoded from bytes; signatures are not checked here. */
  signerVerification?: 'not-verified'
  /** Evidence tag for each data group (additive). */
  evidence?: GnoTransactionEvidence
  warnings: string[]
  /** True when the chain exposes no VM call trace for this transaction. */
  hasCallTrace: boolean
  fetchedAt: string
}
