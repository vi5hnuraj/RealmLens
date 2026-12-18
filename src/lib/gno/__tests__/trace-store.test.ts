import { createHash } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  isValidTraceId,
  loadTraceBundle,
  parseCallEvents,
  parseRunMeta,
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
      isOps: false,
      isDiff: false,
    })
  })

  it('parses the error state file', () => {
    expect(parseTraceFileName('tx1_0_p_error.json')).toEqual({
      traceId: 'tx1',
      instructionNumber: 0,
      program: 'p',
      depth: 0,
      isErrorState: true,
      isOps: false,
      isDiff: false,
    })
  })

  it('parses the operation record name', () => {
    expect(parseTraceFileName('tx1_0_gno.land~r~demo~bank_ops.json')).toEqual({
      traceId: 'tx1',
      instructionNumber: 0,
      program: 'gno.land~r~demo~bank',
      depth: 0,
      isErrorState: false,
      isOps: true,
      isDiff: false,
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

const sha256 = (body: string): string => createHash('sha256').update(body).digest('hex')

describe('manifest integrity', () => {
  it('verifies files listed in the manifest', async () => {
    const trace = JSON.stringify([node('a.gno', 1, false, 'main')])
    const dir = await fixture({
      'tx_0_p_0.json': JSON.parse(trace),
      'realmlens-manifest.json': {
        formatVersion: 2,
        runs: {
          tx: {
            traceId: 'tx',
            instruction: 0,
            formatVersion: 2,
            files: [{ name: 'tx_0_p_0.json', kind: 'trace', sha256: sha256(trace) }],
          },
        },
      },
    })
    const bundle = await loadTraceBundle('tx', dir)
    expect(bundle.integrity).toEqual({
      manifest: true,
      formatVersion: 2,
      verified: 1,
      mismatched: [],
    })
    expect(bundle.warnings).toEqual([])
  })

  it('reports a file that changed after capture', async () => {
    const dir = await fixture({
      'tx_0_p_0.json': [node('a.gno', 1, false, 'main')],
      'realmlens-manifest.json': {
        formatVersion: 2,
        runs: {
          tx: {
            traceId: 'tx',
            instruction: 0,
            formatVersion: 2,
            files: [{ name: 'tx_0_p_0.json', kind: 'trace', sha256: 'deadbeef' }],
          },
        },
      },
    })
    const bundle = await loadTraceBundle('tx', dir)
    expect(bundle.integrity.mismatched).toEqual(['tx_0_p_0.json'])
    expect(bundle.warnings[0]).toContain('Integrity check failed')
  })

  it('loads a trace that has no manifest, and says so', async () => {
    const dir = await fixture({ 'tx_0_p_0.json': [node('a.gno', 1, false, 'main')] })
    const bundle = await loadTraceBundle('tx', dir)
    expect(bundle.integrity.manifest).toBe(false)
    expect(bundle.files).toHaveLength(1)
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

  it('loads the operation record when the run recorded one', async () => {
    const dir = await fixture({
      'tx_0_gno.land.r.demo.a_0.json': [node('a.gno', 4, false, 'first')],
      'tx_0_gno.land.r.demo.a_ops.json': [
        { instruction: 0, op: 'OpCall', file: 'a.gno', line: 4, function: 'first', stack: 2, gas: 0 },
        { instruction: 0, op: 'OpReturn', file: 'a.gno', line: 5, stack: 1, gas: 0 },
      ],
    })
    const bundle = await loadTraceBundle('tx', dir)
    expect(bundle.files).toHaveLength(1)
    expect(bundle.opLogs).toHaveLength(1)
    expect(bundle.opLogs[0]?.steps.map((step) => step.op)).toEqual(['OpCall', 'OpReturn'])
    expect(bundle.warnings).toEqual([])
  })

  it('parses the state diff file name', () => {
    expect(parseTraceFileName('tx1_0_gno.land~r~demo~bank_diff.json')).toEqual({
      traceId: 'tx1',
      instructionNumber: 0,
      program: 'gno.land~r~demo~bank',
      depth: 0,
      isErrorState: false,
      isOps: false,
      isDiff: true,
    })
  })

  it('loads a state diff with its changes', async () => {
    const dir = await fixture({
      'tx_0_gno.land.r.demo.a_diff.json': {
        realm: 'gno.land/r/demo/a',
        before: { Total: '0' },
        after: { Total: '10' },
        changes: [{ name: 'Total', before: '0', after: '10', kind: 'changed' }],
      },
    })
    const bundle = await loadTraceBundle('tx', dir)
    expect(bundle.stateDiffs).toHaveLength(1)
    expect(bundle.stateDiffs[0]?.changes[0]).toEqual({
      name: 'Total',
      before: '0',
      after: '10',
      kind: 'changed',
    })
    expect(bundle.warnings).toEqual([])
  })

  it('skips a state diff that does not match the schema', async () => {
    const dir = await fixture({
      'tx_0_p_diff.json': { realm: 'gno.land/r/demo/a', changes: [{ name: 'X', kind: 'nope' }] },
    })
    const bundle = await loadTraceBundle('tx', dir)
    expect(bundle.stateDiffs).toEqual([])
    expect(bundle.warnings[0]).toContain('state diff schema')
  })

  it('skips an operation record that does not match the schema', async () => {
    const dir = await fixture({
      'tx_0_p_ops.json': [{ instruction: 0, op: '' }],
    })
    const bundle = await loadTraceBundle('tx', dir)
    expect(bundle.opLogs).toEqual([])
    expect(bundle.warnings[0]).toContain('operation record schema')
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

describe('call record and run metadata', () => {
  it('parses the call record and run metadata file names', () => {
    expect(parseTraceFileName('tx1_0_gno.land~r~demo~bank_calls.json')).toMatchObject({
      isCalls: true,
      isOps: false,
      isDiff: false,
    })
    expect(parseTraceFileName('tx1_0_gno.land~r~demo~bank_run.json')).toMatchObject({
      isRun: true,
    })
  })

  it('loads call events in order', async () => {
    const dir = await fixture({
      'tx_0_gno.land.r.demo.a_0.json': [node('a.gno', 4, false, 'first')],
      'tx_0_gno.land.r.demo.a_calls.json': [
        { instruction: 0, seq: 0, kind: 'enter', depth: 0, function: 'main', realm: 'gno.land/r/demo/a', file: 'a.gno', line: 2 },
        {
          instruction: 0,
          seq: 1,
          kind: 'enter',
          depth: 1,
          function: 'deposit',
          realm: 'gno.land/r/demo/bank',
          file: 'bank.gno',
          line: 3,
          callerFunction: 'main',
          callerFile: 'a.gno',
          callerLine: 6,
          crossRealm: true,
        },
        { instruction: 0, seq: 2, kind: 'exit', depth: 1, function: 'deposit' },
      ],
    })
    const bundle = await loadTraceBundle('tx', dir)
    expect(bundle.callEvents).toHaveLength(3)
    expect(bundle.callEvents[1]).toMatchObject({
      kind: 'enter',
      crossRealm: true,
      callerFunction: 'main',
      callerLine: 6,
    })
    expect(bundle.warnings).toEqual([])
  })

  it('skips a damaged call record with a warning', async () => {
    const dir = await fixture({
      'tx_0_gno.land.r.demo.a_0.json': [node('a.gno', 4, false, 'first')],
      'tx_0_gno.land.r.demo.a_calls.json': [
        { instruction: 0, seq: 0, kind: 'jump', depth: 0, function: 'x' },
      ],
    })
    const bundle = await loadTraceBundle('tx', dir)
    expect(bundle.callEvents).toEqual([])
    expect(bundle.warnings.some((warning) => warning.includes('call record'))).toBe(true)
  })

  it('rejects a damaged call event', () => {
    expect(parseCallEvents([{ instruction: 0, seq: 0, kind: 'enter' }])).toBeNull()
    expect(parseCallEvents('nope')).toBeNull()
  })

  it('loads run metadata and reads the metered flag', async () => {
    const dir = await fixture({
      'tx_0_gno.land.r.demo.a_0.json': [node('a.gno', 4, false, 'first')],
      'tx_0_gno.land.r.demo.a_run.json': {
        formatVersion: 1,
        traceId: 'tx',
        package: 'gno.land/r/demo/a',
        instruction: 0,
        metered: true,
        gasLimit: 1000000,
        gasUsed: 4200,
        steps: 12,
        sections: 1,
        engine: 'gnolens',
        version: '3.0',
      },
    })
    const bundle = await loadTraceBundle('tx', dir)
    expect(bundle.runMeta).toMatchObject({ metered: true, gasUsed: 4200, gasLimit: 1000000 })
    expect(bundle.warnings).toEqual([])
  })

  it('rejects run metadata without the metered flag', () => {
    expect(parseRunMeta({ gasUsed: 1, gasLimit: 0 })).toBeNull()
    expect(parseRunMeta({ metered: false, gasUsed: 0, gasLimit: 0 })).toMatchObject({
      metered: false,
    })
  })

  it('keeps old run metadata unchanged without call-mode fields', () => {
    const oldMeta = parseRunMeta({
      formatVersion: 1,
      traceId: 'old',
      package: 'gno.land/r/demo/a',
      instruction: 0,
      metered: false,
      gasLimit: 0,
      gasUsed: 0,
      steps: 3,
      sections: 1,
      engine: 'gnolens',
      version: '3.0',
    })
    expect(oldMeta).toEqual({
      formatVersion: 1,
      traceId: 'old',
      package: 'gno.land/r/demo/a',
      instruction: 0,
      metered: false,
      gasLimit: 0,
      gasUsed: 0,
      steps: 3,
      sections: 1,
      engine: 'gnolens',
      version: '3.0',
    })
  })

  it('parses additive call-mode run metadata and reconstruction inputs', () => {
    const meta = parseRunMeta({
      formatVersion: 1,
      traceId: 'call',
      package: 'gno.land/r/demo/a',
      instruction: 0,
      metered: true,
      gasLimit: 1000,
      gasUsed: 200,
      steps: 3,
      sections: 1,
      engine: 'gnolens',
      version: '3.0',
      executionMode: 'call',
      source: 'local-reproduction',
      localReproduction: true,
      historicalReplay: false,
      assumptions: ['LOCAL REPRODUCTION'],
      reconstructionInputs: {
        package: 'gno.land/r/demo/a',
        function: 'Increment',
        args: ['1'],
        caller: 'g1caller',
        callerVerification: 'not-verified',
        coins: [{ denom: 'ugnot', amount: '10' }],
        blockHeight: 42,
        blockTimestamp: 1700000000,
      },
    })
    expect(meta).toMatchObject({
      executionMode: 'call',
      source: 'local-reproduction',
      localReproduction: true,
      historicalReplay: false,
      assumptions: ['LOCAL REPRODUCTION'],
      reconstructionInputs: {
        package: 'gno.land/r/demo/a',
        function: 'Increment',
        args: ['1'],
        caller: 'g1caller',
        callerVerification: 'not-verified',
        coins: [{ denom: 'ugnot', amount: '10' }],
        blockHeight: 42,
        blockTimestamp: 1700000000,
      },
    })
  })

  it('ignores malformed reconstruction inputs without rejecting old metadata', () => {
    const meta = parseRunMeta({
      metered: false,
      gasUsed: 0,
      gasLimit: 0,
      reconstructionInputs: { package: 'gno.land/r/demo/a' },
    })
    expect(meta).not.toBeNull()
    expect(meta?.reconstructionInputs).toBeUndefined()
  })
})
