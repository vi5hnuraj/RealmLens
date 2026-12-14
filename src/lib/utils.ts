import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function shortenAddress(address: string, chars = 4): string {
  if (address.length <= chars * 2 + 3) return address
  return `${address.slice(0, chars)}...${address.slice(-chars)}`
}

export const UGNOT_PER_GNOT = 1_000_000

/** Format a ugnot amount as GNOT, keeping full precision when needed. */
export function formatGnot(amount: string | number | null | undefined): string {
  if (amount === null || amount === undefined || amount === '') return '-'
  try {
    const big = BigInt(typeof amount === 'number' ? Math.trunc(amount) : amount)
    const whole = big / BigInt(UGNOT_PER_GNOT)
    const frac = (big % BigInt(UGNOT_PER_GNOT)).toString().padStart(6, '0').replace(/0+$/, '')
    return frac ? `${whole}.${frac} GNOT` : `${whole} GNOT`
  } catch {
    return `${amount} ugnot`
  }
}

export function formatCoins(coins: Array<{ amount: string; denom: string }>): string {
  if (coins.length === 0) return '0 GNOT'
  return coins
    .map((coin) =>
      coin.denom === 'ugnot' ? formatGnot(coin.amount) : `${coin.amount} ${coin.denom}`,
    )
    .join(', ')
}

export function formatDelta(delta: string | null): string {
  if (delta === null) return '-'
  if (delta === '0') return '0'
  const positive = !delta.startsWith('-')
  const absolute = positive ? delta : delta.slice(1)
  return `${positive ? '+' : '-'}${formatGnot(absolute)}`
}

export function formatNumber(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '-'
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return String(value)
  return parsed.toLocaleString('en-US')
}

export function formatRelativeTime(unixSecondsOrIso: number | string | null | undefined): string {
  if (!unixSecondsOrIso) return '-'
  const ms =
    typeof unixSecondsOrIso === 'number'
      ? unixSecondsOrIso * 1000
      : Date.parse(unixSecondsOrIso)
  if (!Number.isFinite(ms)) return '-'

  const diff = Math.floor((Date.now() - ms) / 1000)
  if (diff < 0) return 'just now'
  if (diff < 60) return `${diff}s ago`
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`
  return `${Math.floor(diff / 86400)}d ago`
}

export function formatAbsoluteTime(unixSecondsOrIso: number | string | null | undefined): string {
  if (!unixSecondsOrIso) return '-'
  const ms =
    typeof unixSecondsOrIso === 'number'
      ? unixSecondsOrIso * 1000
      : Date.parse(unixSecondsOrIso)
  if (!Number.isFinite(ms)) return '-'
  return new Date(ms).toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  })
}

/** JSON with BigInt-safe formatting, used by the developer view. */
export function safeJson(value: unknown): string {
  return JSON.stringify(
    value,
    (_key, inner) => (typeof inner === 'bigint' ? inner.toString() : inner),
    2,
  )
}
