import type { GnoCoin, GnoMessage, GnoPackageFile } from '@/types/gno'
import {
  allStrings,
  extractCoins,
  firstString,
  firstVarint,
  parseAmino,
  parseAny,
} from './amino'

/**
 * Decodes a `std.Tx` from its raw Amino binary form.
 *
 * Structure (tm2/pkg/std/tx.go):
 *   field 1: repeated msg (Any)  -> { field 1: type_url, field 2: value }
 *   field 2: fee                 -> { field 1: gas_wanted, field 2: gas_fee }
 *   field 3: repeated signature  -> { field 1: pubkey, field 2: signature }
 *
 * Message bodies follow gno.land/pkg/sdk/vm/msgs.go and
 * tm2/pkg/sdk/bank/msgs.go. Field numbers are positional in Amino.
 */

export interface DecodedTx {
  messages: GnoMessage[]
  fee: GnoCoin[]
  gasWanted: string | null
  signatureCount: number
  signers: string[]
  memo?: string
  /** Bytes that the decoder could not read as a message. */
  partial: boolean
}

const GNO_PATH_RE = /\bgno\.land\/(?:r|p|e)\/[A-Za-z0-9_./-]+/g

function toCoins(entries: Array<{ amount: string; denom: string }>): GnoCoin[] {
  return entries.map((entry) => ({ amount: entry.amount, denom: entry.denom }))
}

// Bounds for package bodies kept in memory. A deploy can carry many large
// files; keeping every body unbounded would grow the API response without a
// limit. A body that does not fit is marked bodyOmitted, never truncated
// silently.
const MAX_PACKAGE_FILES = 64
const MAX_FILE_BODY_CHARS = 128 * 1024
const MAX_TOTAL_BODY_CHARS = 512 * 1024

function findPackagePath(fields: ReturnType<typeof parseAmino>['fields']): {
  path?: string
  name?: string
  files: GnoPackageFile[]
  truncated: boolean
} {
  // `Package` is a std.MemPackage: field 1 name, field 2 path, field 3 files.
  const pkgBytes = fields.find((f) => f.number === 2)?.bytes
  if (!pkgBytes) {
    const fallback = fields
      .map((f) => f.string)
      .filter((s): s is string => Boolean(s))
      .join(' ')
    const match = fallback.match(GNO_PATH_RE)
    return { path: match?.[0], files: [], truncated: false }
  }

  const inner = parseAmino(pkgBytes)
  const name = firstString(inner.fields, 1)
  const path = firstString(inner.fields, 2)

  const files: GnoPackageFile[] = []
  let storedBodyChars = 0
  let truncated = false

  for (const field of inner.fields) {
    if (field.number !== 3 || !field.bytes) continue
    if (files.length >= MAX_PACKAGE_FILES) {
      truncated = true
      break
    }
    const file = parseAmino(field.bytes)
    const fileName = firstString(file.fields, 1)
    const body = file.fields.find((f) => f.number === 3)?.string
    if (!fileName) continue

    const entry: GnoPackageFile = { name: fileName, size: body ? body.length : 0 }
    if (body !== undefined) {
      if (body.length > MAX_FILE_BODY_CHARS || storedBodyChars + body.length > MAX_TOTAL_BODY_CHARS) {
        entry.bodyOmitted = true
      } else {
        entry.body = body
        storedBodyChars += body.length
      }
    }
    files.push(entry)
  }

  return { path, name, files, truncated }
}

function decodeMessage(index: number, typeUrl: string, value: Uint8Array): GnoMessage {
  const base: GnoMessage = {
    index,
    typeUrl,
    kind: 'unknown',
    label: typeUrl.replace(/^\//, ''),
    coins: [],
    partial: false,
  }

  const { fields, trailing } = parseAmino(value)
  const partial = Boolean(trailing)

  switch (typeUrl) {
    case '/vm.m_call': {
      const sender = firstString(fields, 1)
      const send = fields.find((f) => f.number === 2)?.bytes
      const realmPath = firstString(fields, 4)
      const functionName = firstString(fields, 5)
      const args = allStrings(fields, 6)
      return {
        ...base,
        kind: 'call',
        label: 'Realm call',
        sender,
        realmPath,
        functionName,
        args,
        coins: toCoins(extractCoins(send)),
        partial,
      }
    }

    case '/vm.m_addpkg': {
      const sender = firstString(fields, 1)
      const send = fields.find((f) => f.number === 3)?.bytes
      const pkg = findPackagePath(fields)
      return {
        ...base,
        kind: 'add_package',
        label: 'Deploy package',
        sender,
        realmPath: pkg.path,
        packageName: pkg.name,
        files: pkg.files,
        coins: toCoins(extractCoins(send)),
        partial:
          partial || !pkg.path || pkg.truncated || pkg.files.some((file) => file.bodyOmitted),
      }
    }

    case '/vm.m_run': {
      const sender = firstString(fields, 1)
      const send = fields.find((f) => f.number === 2)?.bytes
      const pkg = findPackagePath(fields)
      return {
        ...base,
        kind: 'run',
        label: 'Run script',
        sender,
        realmPath: pkg.path,
        packageName: pkg.name ?? 'main',
        files: pkg.files,
        coins: toCoins(extractCoins(send)),
        partial: partial || pkg.truncated || pkg.files.some((file) => file.bodyOmitted),
      }
    }

    case '/bank.MsgSend':
    case '/bank.m_send': {
      const sender = firstString(fields, 1)
      const recipient = firstString(fields, 2)
      const amount = fields.find((f) => f.number === 3)?.bytes
      return {
        ...base,
        kind: 'send',
        label: 'Send coins',
        sender,
        realmPath: recipient ? `account:${recipient}` : undefined,
        coins: toCoins(extractCoins(amount)),
        partial,
      }
    }

    default: {
      // Unknown message type: keep the type URL and any readable strings.
      const readable = fields
        .map((f) => f.string)
        .filter((s): s is string => Boolean(s) && s!.length < 120)
      const path = readable.find((s) => GNO_PATH_RE.test(s!))
      return {
        ...base,
        realmPath: path,
        args: readable.slice(0, 6),
        partial: true,
      }
    }
  }
}

export function decodeStdTx(bytes: Uint8Array): DecodedTx {
  const { fields, trailing } = parseAmino(bytes)
  const messages: GnoMessage[] = []
  const signers: string[] = []
  let partial = Boolean(trailing)

  const messageFields = fields.filter((f) => f.number === 1 && f.bytes)
  for (const [index, field] of messageFields.entries()) {
    const any = parseAny(field.bytes!)
    if (!any.typeUrl || !any.value) {
      partial = true
      continue
    }
    const message = decodeMessage(index, any.typeUrl, any.value)
    messages.push(message)
    if (message.sender && !signers.includes(message.sender)) signers.push(message.sender)
  }

  let fee: GnoCoin[] = []
  let gasWanted: string | null = null
  const feeBytes = fields.find((f) => f.number === 2)?.bytes
  if (feeBytes) {
    const feeFields = parseAmino(feeBytes).fields
    const gas = firstVarint(feeFields, 1)
    if (gas !== undefined) gasWanted = String(gas)
    const feeCoins = feeFields.find((f) => f.number === 2)?.bytes
    fee = toCoins(extractCoins(feeCoins))
  }

  const signatureFields = fields.filter((f) => f.number === 3 && f.bytes)
  if (messages.length === 0) partial = true

  return {
    messages,
    fee,
    gasWanted,
    signatureCount: signatureFields.length,
    signers,
    memo: firstString(fields, 4),
    partial,
  }
}
