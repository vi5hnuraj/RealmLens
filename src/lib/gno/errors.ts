import type { GnoErrorInfo } from '@/types/gno'

/**
 * Error parsing for Gno transaction results.
 *
 * `tx_result.ResponseBase.Error` is an Amino JSON object such as
 * `{ "@type": "/vm.PanicError", ... }`. The node puts the readable text in
 * `Log`, which for a value error looks like:
 *
 *   --= Error =--
 *   Data: vm.InvalidPkgPathError{...}
 *   Msg Traces:
 *       0  /gnoroot/gno.land/pkg/sdk/vm/errors.go:89 - package not found: ...
 *
 * We keep the raw log and extract a single line for display. Nothing is
 * renamed or guessed beyond the well-known error type prefixes below.
 */

const KNOWN_ERROR_TYPES: Record<string, string> = {
  'vm.PanicError': 'Realm panic',
  'vm.InvalidPkgPathError': 'Invalid or unknown realm path',
  'vm.InvalidExprError': 'Invalid expression',
  'vm.InvalidStmtError': 'Invalid statement',
  'vm.InvalidInputError': 'Invalid input',
  'vm.InvalidArgsError': 'Invalid function arguments',
  'vm.InvalidTypeError': 'Invalid type',
  'vm.InvalidConvertError': 'Invalid conversion',
  'vm.TypeCheckError': 'Type check failed',
  'vm.ExceededMaxCallDepthError': 'Exceeded max call depth',
  'vm.RestrictedExpressionError': 'Restricted expression',
  'vm.UnhandledPanicError': 'Unhandled panic',
  'vm.OOMError': 'Out of memory',
  'std.OutOfGasError': 'Out of gas',
  'std.InsufficientCoinsError': 'Insufficient coins',
  'std.InvalidCoinsError': 'Invalid coin amount',
  'std.UnauthorizedError': 'Unauthorized',
  'std.InvalidSequenceError': 'Invalid account sequence',
  'std.TxDecodeError': 'Transaction could not be decoded',
  'bank.InsufficientCoinsError': 'Insufficient coins',
}

export function describeErrorType(type: string | null | undefined): string | null {
  if (!type) return null
  const clean = type.replace(/^\//, '')
  return KNOWN_ERROR_TYPES[clean] ?? clean
}

function firstMeaningfulLine(log: string): string {
  const lines = log
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  // Prefer the `Msg Traces:` detail line ("file.go:89 - message").
  for (const line of lines) {
    const trace = /^\d+\s+\S+:\d+\s*-\s*(.+)$/.exec(line)
    if (trace?.[1]) return trace[1].trim()
  }

  for (const line of lines) {
    if (/^(Data:|--= Error =--|Msg Traces:|Stack Trace:|\d+\s)/.test(line)) continue
    return line
  }

  return lines[0] ?? 'Transaction failed'
}

function extractPanicValue(log: string): string | null {
  const match = /panic:\s*(.+)/.exec(log)
  if (match?.[1]) return match[1].trim()
  return null
}

export function parseTxError(
  rawError: unknown,
  log: string | null | undefined,
): GnoErrorInfo | null {
  if (!rawError) return null

  let type: string | null = null
  let inlineDetail = ''
  if (typeof rawError === 'object' && rawError !== null) {
    const record = rawError as Record<string, unknown>
    if (typeof record['@type'] === 'string') type = record['@type']
    const value = record.value ?? record.message
    if (typeof value === 'string') inlineDetail = value
  } else if (typeof rawError === 'string') {
    inlineDetail = rawError
  }

  let detail = (log && log.trim()) || inlineDetail || 'Transaction failed'

  // `msg:0,success:false,log:<text>,events:[...]` -> keep only <text>.
  const msgLine = /^msg:\d+,success:(?:true|false),log:([\s\S]*),events:\[[\s\S]*\]$/.exec(
    detail,
  )
  if (msgLine?.[1]?.trim()) detail = msgLine[1].trim()

  const signature =
    /abort|panic|out of gas|insufficient|unauthorized|invalid|exceeded/i.exec(detail)?.[0]?.toLowerCase() ??
    null

  const panicValue = extractPanicValue(detail)

  return {
    type,
    message: panicValue ?? firstMeaningfulLine(detail),
    detail,
    signature,
  }
}

/**
 * Offline explanations for the most common Gno failure families.
 * These are heuristics: the UI labels them as such and always shows the raw
 * error next to them.
 */
export interface ErrorHint {
  summary: string
  likelyCauses: string[]
  nextSteps: string[]
  docsUrl?: string
}

export function getErrorHints(error: GnoErrorInfo | null): ErrorHint | null {
  if (!error) return null
  const text = `${error.type ?? ''} ${error.detail}`.toLowerCase()

  if (/out of gas|outofgas/.test(text)) {
    return {
      summary: 'The transaction ran out of gas before it finished.',
      likelyCauses: [
        'The function does too much work for the gas limit set with --gas.',
        'A loop or recursion in the realm did not end.',
      ],
      nextSteps: [
        'Re-run with a higher gas value, for example `gnokey maketx call --gas-fee 1000000ugnot --gas-wanted 50000000`.',
        'If the cost stays high, measure the loop in the realm code.',
      ],
      docsUrl: 'https://docs.gno.land/users/interact-with-gnokey',
    }
  }

  if (/insufficient coins|insufficient funds/.test(text)) {
    return {
      summary: 'The account does not have enough GNOT for the fee or the transfer.',
      likelyCauses: [
        'The wallet balance is lower than the gas fee plus the sent amount.',
        'A realm send exceeds the coins attached to the message.',
      ],
      nextSteps: [
        'Check the balance with `gnokey query bank/balances/<address>`.',
        'Lower the attached amount or fund the account first.',
      ],
    }
  }

  if (/package not found|invalidpkgpath/.test(text)) {
    return {
      summary: 'The realm or package path does not exist on this network.',
      likelyCauses: [
        'The path was typed with a wrong prefix, for example `gno.land/p/` instead of `gno.land/r/`.',
        'The realm was deployed on another network (testnet vs mainnet).',
      ],
      nextSteps: [
        'Open the path on gnoweb to confirm it renders.',
        'Compare the path with the deploy output of `gnokey maketx addpkg`.',
      ],
    }
  }

  if (/panic|abort/.test(text)) {
    return {
      summary: 'The realm stopped execution with a panic.',
      likelyCauses: [
        'A require or assert check failed inside the called function.',
        'An unexpected input value reached the realm.',
      ],
      nextSteps: [
        'Read the panic text in the raw log: it usually names the failed check.',
        'Reproduce the call on a local gnodev node with the same arguments.',
      ],
      docsUrl: 'https://docs.gno.land/resources/gnodev',
    }
  }

  if (/unauthorized|not authorized|invalid sequence/.test(text)) {
    return {
      summary: 'The signature or account sequence was rejected.',
      likelyCauses: [
        'The account sequence moved on: another transaction landed first.',
        'The signer key does not own the account that sent the message.',
      ],
      nextSteps: [
        'Query the account with `gnokey query auth/accounts/<address>`.',
        'Broadcast again with the current sequence.',
      ],
    }
  }

  if (/type check|invalid type|invalid args/.test(text)) {
    return {
      summary: 'The arguments do not match the realm function signature.',
      likelyCauses: [
        'A numeric argument was passed as text, or the count is wrong.',
      ],
      nextSteps: [
        'Check the function signature with `gnokey query vm/qfuncs --data <realm path>`.',
        'Pass arguments in the declared order, as plain strings.',
      ],
    }
  }

  return null
}
