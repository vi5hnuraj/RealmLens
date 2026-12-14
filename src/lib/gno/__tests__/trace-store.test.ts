import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  isValidTraceId,
  loadTraceBundle,
  parseTraceFile,
  parseTraceFileName,
  programLabelOf,
  programPathOf,
} from '../trace-store'

const node = (file: string, line: number, call: boolean, fn: string | null) => ({
  instruction: 0,
  step: { file, line, call, function: fn },
  children: [],
})

async function fixture(names: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'reallens-trace-'))
  for (const [name, body] of Object.entries(names)) {
    await writeFile(join(dir, name), JSON.stringify(body), 'utf-8')
  }
  return dir
}

describe('parseTraceFileName', () => {
  it('parses trace file names', () => {
    expect(parseTraceFileName('tx1_2_gno.land~r~demo~bank_3.json')).toEqual({
      traceId: 'tx1',
      instructionNumber: 2,
      program: 'gno.land~r~demo~bank',
      depth: 3,
      isErrorState: false,
    })
  })

  it('parses the error state file', () => {
    expect(parseTraceFileName('tx1_0_p_error.json')).toEqual({
      traceId: 'tx1',
      instructionNumber: 0,
      program: 'p',
      depth: 0,
      isErrorState: true,
    })
  })

  it('rejects names that do not match', () => {
    expect(parseTraceFileName('notes.json')).toBeNull()
    expect(parseTraceFileName('tx_0_p_x.json')).toBeNull()
    expect(parseTraceFileName('tx_0_p.json')).toBeNull()
  })
})

describe('parseTraceFile', () => {
  it('accepts log and error nodes', () => {
    const parsed = parseTraceFile([
      node('main.gno', 3, false, 'main'),
      node('', 0, false, 'deposit 2'),
      node('', 0, true, 'campaign vault is short'),
    ])
    expect(parsed).not.toBeNull()
    expect(parsed).toHaveLength(3)
  })

  it('rejects invented or incomplete nodes instead of repairing them', () => {
    expect(parseTraceFile([{ instruction: 0, step: { file: 'x' } }])).toBeNull()
    expect(parseTraceFile([node('x.gno', 1, false, 'f')].map((n) => ({ ...n, children: 'no' })))).toBeNull()
    expect(parseTraceFile({})).toBeNull()
  })
})

describe('loadTraceBundle', () => {
  it('loads trace files sorted by instruction and depth, plus the state dump', async () => {
    const dir = await fixture({
      'tx_0_gno.land.r.demo.a_1.json': [node('b.gno', 9, false, 'second')],
      'tx_0_gno.land.r.demo.a_0.json': [node('a.gno', 4, false, 'first')],
      'tx_0_gno.land.r.demo.a_error.json': { amount: '12' },
      'other_0_x_0.json': [node('x.gno', 1, false, 'x')],
    })

    const bundle = await loadTraceBundle('tx', dir)
    expect(bundle.files).toHaveLength(2)
    expect(bundle.files[0]?.depth).toBe(0)
    expect(bundle.files[1]?.depth).toBe(1)
    expect(bundle.errorData).toEqual({ amount: '12' })
    expect(bundle.warnings).toEqual([])
  })

  it('skips malformed files with a warning', async () => {
    const dir = await fixture({
      'tx_0_p_0.json': { not: 'an array' },
      'tx_0_p_1.json': [node('a.gno', 1, false, 'ok')],
    })
    const bundle = await loadTraceBundle('tx', dir)
    expect(bundle.files).toHaveLength(1)
    expect(bundle.warnings[0]).toContain('does not match the trace file schema')
  })

  it('refuses a path traversal id and a missing directory', async () => {
    const bundle = await loadTraceBundle('../../etc/passwd', '/tmp/definitely-not-here')
    expect(bundle.files).toEqual([])
    expect(bundle.warnings.length).toBeGreaterThan(0)

    const missing = await loadTraceBundle('tx', '/tmp/definitely-not-here')
    expect(missing.files).toEqual([])
  })
})

describe('trace id and program helpers', () => {
  it('accepts safe ids and rejects separators', () => {
    expect(isValidTraceId('local')).toBe(true)
    expect(isValidTraceId('tx_1-2.3:4')).toBe(true)
    expect(isValidTraceId('../tx')).toBe(false)
    expect(isValidTraceId('a/b')).toBe(false)
    expect(isValidTraceId('')).toBe(false)
  })

  it('maps the file-safe program back to a package path', () => {
    expect(programPathOf('gno.land~r~demo~bank')).toBe('gno.land/r/demo/bank')
    expect(programPathOf('local')).toBeNull()
    expect(programLabelOf('gno.land~r~demo~bank')).toBe('bank')
  })

  it('parses an encoded underscore in a package path', () => {
    expect(parseTraceFileName('tx_0_gno.land~r~my-realm_1.json')?.program).toBe(
      'gno.land~r~my-realm',
    )
    expect(programPathOf('gno.land~r~my-realm')).toBe('gno.land/r/my_realm')
  })
})
