import { describe, it, expect } from 'vitest'
import { parseMessageLog, normalizeEvent, normalizeEvents, extractTransfers } from '../logs'

describe('parseMessageLog', () => {
  it('parses a successful single message', () => {
    const lines = parseMessageLog('msg:0,success:true,log:,events:[]')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ kind: 'message', messageIndex: 0, success: true })
  })

  it('parses two messages', () => {
    const lines = parseMessageLog(
      'msg:0,success:true,log:,events:[]\nmsg:1,success:true,log:done,events:[]',
    )
    expect(lines).toHaveLength(2)
    expect(lines[1]?.messageIndex).toBe(1)
    expect(lines[1]?.message).toBe('done')
  })

  it('marks a failed message', () => {
    const lines = parseMessageLog('msg:0,success:false,log:abort: unauthorized,events:[]')
    expect(lines[0]?.kind).toBe('error')
    expect(lines[0]?.success).toBe(false)
    expect(lines[0]?.message).toBe('abort: unauthorized')
  })

  it('keeps lines that do not match the format', () => {
    const lines = parseMessageLog('some raw line\nmsg:0,success:false,log:abort,events:[]')
    expect(lines).toHaveLength(2)
    expect(lines[0]?.kind).toBe('raw')
  })

  it('handles an empty log', () => {
    expect(parseMessageLog('')).toEqual([])
    expect(parseMessageLog(null)).toEqual([])
  })
})

describe('normalizeEvent', () => {
  it('reads a bank transfer event', () => {
    const event = normalizeEvent({
      '@type': '/bank.TransferEvent',
      from: 'g1juss2tuc97sr77rn6vprhh9lr7d9e07uu68x59',
      to: 'g19ulvh44r54nc44pekne4cy6e7lptheq7a0wavt',
      coins: '61213ugnot',
    })
    expect(event?.type).toBe('TransferEvent')
    expect(event?.attrs).toEqual([
      { key: 'from', value: 'g1juss2tuc97sr77rn6vprhh9lr7d9e07uu68x59' },
      { key: 'to', value: 'g19ulvh44r54nc44pekne4cy6e7lptheq7a0wavt' },
      { key: 'coins', value: '61213ugnot' },
    ])
  })

  it('reads a gno event with attrs', () => {
    const event = normalizeEvent({
      type: 'OwnershipChange',
      pkg_path: 'gno.land/r/demo/example',
      func: 'ChangeOwner',
      attrs: [{ key: 'newOwner', value: 'g1zzqd6phlfx0a809vhmykg5c6m44ap9756s7cjj' }],
    })
    expect(event).toEqual({
      type: 'OwnershipChange',
      pkgPath: 'gno.land/r/demo/example',
      func: 'ChangeOwner',
      attrs: [{ key: 'newOwner', value: 'g1zzqd6phlfx0a809vhmykg5c6m44ap9756s7cjj' }],
    })
  })

  it('returns null for junk', () => {
    expect(normalizeEvent(null)).toBeNull()
    expect(normalizeEvent('event')).toBeNull()
  })

  it('normalizes a list and skips junk entries', () => {
    expect(normalizeEvents([null, { type: 'A' }])).toHaveLength(1)
    expect(normalizeEvents(undefined)).toEqual([])
  })
})

describe('extractTransfers', () => {
  it('reads coins from a transfer event', () => {
    const events = normalizeEvents([
      {
        '@type': '/bank.TransferEvent',
        from: 'g1juss2tuc97sr77rn6vprhh9lr7d9e07uu68x59',
        to: 'g19ulvh44r54nc44pekne4cy6e7lptheq7a0wavt',
        coins: '61213ugnot,5uatom',
      },
    ])
    const transfers = extractTransfers(events)
    expect(transfers).toEqual([
      {
        from: 'g1juss2tuc97sr77rn6vprhh9lr7d9e07uu68x59',
        to: 'g19ulvh44r54nc44pekne4cy6e7lptheq7a0wavt',
        coins: [
          { amount: '61213', denom: 'ugnot' },
          { amount: '5', denom: 'uatom' },
        ],
      },
    ])
  })

  it('ignores events without transfer fields', () => {
    expect(extractTransfers(normalizeEvents([{ type: 'Other', attrs: [] }]))).toEqual([])
  })
})
