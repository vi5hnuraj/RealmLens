import type { GnoEvent, GnoEventAttr, GnoLogLine } from '@/types/gno'

/**
 * Gno log and event parsing.
 *
 * A transaction result carries:
 *   - `Log`: one line per message, `msg:<i>,success:<bool>,log:<text>,events:[...]`
 *     (see tm2/pkg/sdk/baseapp.go runMsgs)
 *   - `Events`: a flat array of structured Amino JSON events for the whole tx
 *
 * There is no VM call stack and no per-module depth. We do not invent one.
 */

const MSG_LINE_RE = /^msg:(\d+),success:(true|false),log:([\s\S]*),events:(\[[\s\S]*\])$/

export function parseMessageLog(log: string | null | undefined): GnoLogLine[] {
  if (!log) return []
  const lines = log.split('\n')
  const parsed: GnoLogLine[] = []

  lines.forEach((raw, index) => {
    if (!raw.trim()) return
    const match = MSG_LINE_RE.exec(raw)
    if (match) {
      const messageIndex = Number(match[1])
      const success = match[2] === 'true'
      const message = match[3] ?? ''
      parsed.push({
        index,
        kind: success ? 'message' : 'error',
        raw,
        messageIndex,
        success,
        message,
        events: parseInlineEvents(match[4] ?? '[]'),
      })
      return
    }

    parsed.push({
      index,
      kind: /error|panic|abort/i.test(raw) ? 'error' : 'raw',
      raw,
      message: raw,
    })
  })

  return parsed
}

/**
 * Best-effort read of the inline `events:[...]` fragment in a message log line.
 * It is Go `%v` output, so it is only used for display, never for values that
 * must be exact.
 */
function parseInlineEvents(fragment: string): GnoEvent[] | undefined {
  if (!fragment || fragment === '[]') return undefined
  return undefined
}

/** Convert one Amino JSON event object into the normalized shape. */
export function normalizeEvent(raw: unknown): GnoEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>

  const typeWithPrefix =
    typeof record['@type'] === 'string' ? (record['@type'] as string) : ''
  const type =
    (typeof record.type === 'string' && record.type) ||
    typeWithPrefix.replace(/^\//, '').split('.').pop() ||
    'event'

  const pkgPath =
    (typeof record.pkg_path === 'string' && record.pkg_path) ||
    (typeof record.pkgPath === 'string' && record.pkgPath) ||
    (typeof record.PkgPath === 'string' && record.PkgPath) ||
    ''

  const func =
    (typeof record.func === 'string' && record.func) ||
    (typeof record.Func === 'string' && record.Func) ||
    ''

  const attrs: GnoEventAttr[] = []
  if (Array.isArray(record.attrs)) {
    for (const entry of record.attrs) {
      if (!entry || typeof entry !== 'object') continue
      const attr = entry as Record<string, unknown>
      const key = typeof attr.key === 'string' ? attr.key : ''
      const value =
        typeof attr.value === 'string'
          ? attr.value
          : attr.value === undefined || attr.value === null
            ? ''
            : String(attr.value)
      if (key) attrs.push({ key, value })
    }
  }

  // Events that are not gno events (e.g. /bank.TransferEvent) carry plain fields.
  if (attrs.length === 0) {
    for (const [key, value] of Object.entries(record)) {
      if (key === '@type' || key === 'type' || key === 'pkg_path' || key === 'func') continue
      if (value === null || typeof value === 'object') continue
      attrs.push({ key, value: String(value) })
    }
  }

  return {
    type,
    pkgPath,
    func,
    attrs,
  }
}

export function normalizeEvents(raw: unknown): GnoEvent[] {
  if (!Array.isArray(raw)) return []
  const events: GnoEvent[] = []
  for (const entry of raw) {
    const event = normalizeEvent(entry)
    if (event) events.push(event)
  }
  return events
}

/** Extract coin transfers reported by `/bank.TransferEvent` (or similar). */
export interface ParsedTransfer {
  from: string
  to: string
  coins: Array<{ amount: string; denom: string }>
}

export function extractTransfers(events: GnoEvent[]): ParsedTransfer[] {
  const transfers: ParsedTransfer[] = []
  for (const event of events) {
    const from = event.attrs.find((a) => a.key === 'from')?.value
    const to = event.attrs.find((a) => a.key === 'to')?.value
    const coins = event.attrs.find((a) => a.key === 'coins')?.value
    if (!from || !to || !coins) continue

    const parsedCoins: Array<{ amount: string; denom: string }> = []
    for (const part of coins.split(',')) {
      const match = /^\s*(\d+)([a-zA-Z][a-zA-Z0-9/._-]*)\s*$/.exec(part)
      if (match) parsedCoins.push({ amount: match[1]!, denom: match[2]! })
    }
    if (parsedCoins.length > 0) transfers.push({ from, to, coins: parsedCoins })
  }
  return transfers
}
