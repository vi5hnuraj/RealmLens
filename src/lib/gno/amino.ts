/**
 * Tiny reader for the Amino binary encoding used by Tendermint2.
 *
 * Amino binary on the wire is protobuf-compatible for the subset Gno uses:
 * fields are `<tag><payload>`, where `tag = (fieldNumber << 3) | wireType`.
 * We only need length-delimited (2) and varint (0) fields.
 *
 * This is a decoder, not a full Amino implementation. It never invents data:
 * a field that is not understood is reported as `partial`.
 */

export interface AminoField {
  number: number
  wire: 0 | 2
  bytes?: Uint8Array
  string?: string
  varint?: number
}

export interface AminoMessage {
  fields: AminoField[]
  /** Bytes that could not be parsed (truncated or unsupported wire type). */
  trailing?: boolean
}

class Reader {
  private offset = 0

  constructor(private readonly buf: Uint8Array) {}

  get done(): boolean {
    return this.offset >= this.buf.length
  }

  get remaining(): number {
    return this.buf.length - this.offset
  }

  readByte(): number {
    if (this.offset >= this.buf.length) throw new RangeError('unexpected end of buffer')
    return this.buf[this.offset++]!
  }

  readVarint(): number {
    let value = 0
    let shift = 0
    for (;;) {
      const byte = this.readByte()
      value += (byte & 0x7f) * 2 ** shift
      shift += 7
      if ((byte & 0x80) === 0) break
      if (shift > 63) throw new RangeError('varint too long')
    }
    return value
  }

  readBytes(length: number): Uint8Array {
    if (length < 0 || this.offset + length > this.buf.length) {
      throw new RangeError('length out of range')
    }
    const slice = this.buf.subarray(this.offset, this.offset + length)
    this.offset += length
    return slice
  }

  skip(length: number): void {
    if (this.offset + length > this.buf.length) throw new RangeError('skip out of range')
    this.offset += length
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true })

function tryUtf8(bytes: Uint8Array): string | undefined {
  try {
    const text = utf8.decode(bytes)
    // Reject control characters: they mean this is not a text field.
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) return undefined
    return text
  } catch {
    return undefined
  }
}

/** Parse one level of Amino/protobuf fields. Never throws on bad input. */
export function parseAmino(bytes: Uint8Array): AminoMessage {
  const reader = new Reader(bytes)
  const fields: AminoField[] = []

  while (!reader.done) {
    try {
      const tag = reader.readVarint()
      const number = Math.floor(tag / 8)
      const wire = tag & 0x7

      if (number <= 0) return { fields, trailing: true }

      if (wire === 0) {
        fields.push({ number, wire: 0, varint: reader.readVarint() })
        continue
      }

      if (wire === 2) {
        const length = reader.readVarint()
        const payload = reader.readBytes(length)
        const field: AminoField = { number, wire: 2, bytes: payload }
        const text = tryUtf8(payload)
        if (text !== undefined) field.string = text
        fields.push(field)
        continue
      }

      if (wire === 1) {
        reader.skip(8)
        continue
      }
      if (wire === 5) {
        reader.skip(4)
        continue
      }

      // Unknown wire type: stop, keep what we have.
      return { fields, trailing: true }
    } catch {
      return { fields, trailing: true }
    }
  }

  return { fields }
}

export function firstString(fields: AminoField[], number: number): string | undefined {
  return fields.find((f) => f.number === number && f.string !== undefined)?.string
}

export function allStrings(fields: AminoField[], number: number): string[] {
  return fields
    .filter((f) => f.number === number && f.string !== undefined)
    .map((f) => f.string as string)
}

export function firstBytes(fields: AminoField[], number: number): Uint8Array | undefined {
  return fields.find((f) => f.number === number)?.bytes
}

export function firstVarint(fields: AminoField[], number: number): number | undefined {
  return fields.find((f) => f.number === number)?.varint
}

export interface AminoAny {
  typeUrl?: string
  value?: Uint8Array
}

export function parseAny(bytes: Uint8Array): AminoAny {
  const { fields } = parseAmino(bytes)
  const typeUrl = firstString(fields, 1)
  const value = firstBytes(fields, 2)
  return { typeUrl, value }
}

const COIN_RE = /(\d+)([a-zA-Z][a-zA-Z0-9/._-]{1,20})/g

/**
 * Collect coin amounts from an Amino fragment.
 * Gno encodes `std.Coins` as a comma separated string inside a length field
 * (`23047ugnot`), so both the string form and repeated {amount, denom} pairs
 * are handled.
 */
export function extractCoins(bytes: Uint8Array | undefined): Array<{ amount: string; denom: string }> {
  if (!bytes || bytes.length === 0) return []
  const coins: Array<{ amount: string; denom: string }> = []

  // A `std.Coins` value can arrive as one UTF-8 coin string ("23047ugnot").
  const asText = tryUtf8(bytes)
  if (asText && /^\s*\d+[a-zA-Z]/.test(asText)) {
    for (const part of asText.split(',')) {
      COIN_RE.lastIndex = 0
      const match = COIN_RE.exec(part.trim())
      if (match) coins.push({ amount: match[1]!, denom: match[2]! })
    }
    return coins
  }

  const visit = (buf: Uint8Array, depth: number): void => {
    const { fields } = parseAmino(buf)
    for (const field of fields) {
      if (field.string !== undefined) {
        const text = field.string
        if (/^\d+[a-zA-Z]/.test(text) || text.includes(',')) {
          for (const part of text.split(',')) {
            COIN_RE.lastIndex = 0
            const match = COIN_RE.exec(part.trim())
            if (match) coins.push({ amount: match[1]!, denom: match[2]! })
          }
        }
      } else if (field.bytes && depth < 3) {
        visit(field.bytes, depth + 1)
      }
    }
  }

  visit(bytes, 0)

  // De-duplicate identical entries while preserving order.
  const seen = new Set<string>()
  return coins.filter((coin) => {
    const key = `${coin.amount}:${coin.denom}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
