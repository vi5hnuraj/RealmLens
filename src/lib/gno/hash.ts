/**
 * Transaction hash input handling.
 *
 * A Gno transaction hash is the untruncated sha256 of the raw tx bytes and the
 * node takes it as base64. Users paste it as base64, base64url, hex, or inside
 * a gnoweb URL. We normalize all of those to standard base64.
 */

const BASE64_RE = /^[A-Za-z0-9+/]{43}=?$/
const BASE64URL_RE = /^[A-Za-z0-9_-]{43}=?$/
const HEX_RE = /^[0-9a-fA-F]{64}$/

export interface NormalizedHash {
  base64: string
  hex: string
}

function hexToBase64(hex: string): string {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64')
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function base64ToHex(base64: string): string {
  let bytes: Uint8Array
  if (typeof Buffer !== 'undefined') {
    bytes = new Uint8Array(Buffer.from(base64, 'base64'))
  } else {
    const binary = atob(base64)
    bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  }
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/** Removes surrounding quotes and URL decoding from a gnoweb style link. */
export function unwrapHashInput(input: string): string {
  let value = input.trim()

  // gnoweb/gnoweb-like links: .../tx/<hash>
  const txPath = /\/tx\/([^/?#\s]+)/.exec(value)
  if (txPath?.[1]) value = txPath[1]!
  // JSON quoted form used by the URI transport: "hash"
  if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)

  try {
    value = decodeURIComponent(value)
  } catch {
    // keep the raw value when it is not percent-encoded
  }

  return value.trim()
}

/**
 * Normalizes a base64/base64url/hex hash to `{ base64, hex }`.
 * Returns null when the input is not a 32-byte hash.
 */
export function normalizeHash(input: string): NormalizedHash | null {
  const value = unwrapHashInput(input)
  if (!value) return null

  if (HEX_RE.test(value)) {
    return { base64: hexToBase64(value), hex: value.toLowerCase() }
  }

  const candidate = BASE64URL_RE.test(value)
    ? value.replace(/-/g, '+').replace(/_/g, '/')
    : BASE64_RE.test(value)
      ? value
      : value

  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(candidate)) return null

  const padded = candidate + '='.repeat((4 - (candidate.length % 4)) % 4)

  try {
    if (typeof Buffer !== 'undefined') {
      const bytes = Buffer.from(padded, 'base64')
      if (bytes.length !== 32) return null
      return { base64: padded, hex: base64ToHex(padded) }
    }
    const binary = atob(padded)
    if (binary.length !== 32) return null
    return { base64: padded, hex: base64ToHex(padded) }
  } catch {
    return null
  }
}

export function isValidHash(input: string): boolean {
  return normalizeHash(input) !== null
}

/** Variant used when a node expects the url-safe alphabet. */
export function toBase64Url(base64: string): string {
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
