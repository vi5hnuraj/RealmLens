import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { AddressInfo } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER = path.resolve(__dirname, '..', 'server.mjs')

interface RpcResponse {
  jsonrpc: string
  id: number | null
  result?: unknown
  error?: { code: number; message: string }
}

let httpServer: Server
let apiUrl = ''
const requests: string[] = []

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

const EVIDENCE = [
  {
    traceId: 'xrealm',
    kind: 'operation',
    operationIndex: 3,
    function: 'Deposit',
    realm: 'gno.land/r/demo/rlbank',
    file: 'main.gno',
    line: 9,
    gas: 500,
    gasMeasurement: 'measured: GnoVM gas meter (gnolens -meter)',
  },
]

beforeAll(async () => {
  httpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? ''
    requests.push(url)
    const parsed = new URL(url, 'http://localhost')
    if (parsed.pathname === '/api/analysis/diagnosis') {
      return json(res, 200, {
        traceId: parsed.searchParams.get('traceId'),
        kind: 'diagnosis',
        failed: true,
        failureType: 'panic',
        summary: 'The run failed with a panic: "boom".',
        evidence: EVIDENCE,
      })
    }
    if (parsed.pathname === '/api/analysis/gas') {
      return json(res, 200, {
        traceId: parsed.searchParams.get('traceId'),
        kind: 'gas',
        measurement: 'measured',
        totalGas: 500,
        byFunction: [{ function: 'Deposit', realm: 'gno.land/r/demo/rlbank', gas: 500, share: 100 }],
        evidence: EVIDENCE,
      })
    }
    if (parsed.pathname === '/api/analysis/state') {
      return json(res, 200, {
        traceId: parsed.searchParams.get('traceId'),
        kind: 'state',
        available: true,
        groups: [{ seq: 1, function: 'Deposit', realm: 'gno.land/r/demo/rlbank', changes: [] }],
        evidence: EVIDENCE,
      })
    }
    if (parsed.pathname === '/api/analysis/security') {
      return json(res, 200, {
        traceId: parsed.searchParams.get('traceId'),
        kind: 'security',
        findings: [{ rule: 'cross-realm-call', confidence: 'confirmed' }],
        evidence: EVIDENCE,
      })
    }
    if (parsed.pathname === '/api/analysis/suggest-fix') {
      return json(res, 200, {
        traceId: parsed.searchParams.get('traceId'),
        kind: 'suggest-fix',
        suggestions: [
          {
            title: 'Panic location',
            recommendation: 'Start at main.gno:9. This is a recommendation, not a verified fix.',
            label: 'recommendation, not a verified fix',
            confidence: 'recommendation',
            basis: EVIDENCE,
          },
        ],
        evidence: EVIDENCE,
      })
    }
    if (parsed.pathname === '/api/networks') {
      return json(res, 200, { networks: [{ id: 'mainnet', label: 'Mainnet' }] })
    }
    if (parsed.pathname === '/api/transaction') {
      return json(res, 404, { error: 'TX_NOT_FOUND', message: 'No transaction with that hash.' })
    }
    return json(res, 404, { error: 'NOT_FOUND', message: `No API route at ${parsed.pathname}.` })
  })
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()))
  const address = httpServer.address() as AddressInfo
  apiUrl = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => httpServer.close(() => resolve()))
})

class McpClient {
  child: ChildProcessWithoutNullStreams
  buffer = ''
  nextId = 1
  pending = new Map<number, { resolve: (v: RpcResponse) => void; reject: (e: Error) => void }>()
  messages: RpcResponse[] = []

  constructor() {
    this.child = spawn(process.execPath, [SERVER], {
      env: { ...process.env, REALMLENS_API_URL: apiUrl, REALMLENS_NETWORK: 'mainnet' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk
      let index = this.buffer.indexOf('\n')
      while (index >= 0) {
        const line = this.buffer.slice(0, index).trim()
        this.buffer = this.buffer.slice(index + 1)
        index = this.buffer.indexOf('\n')
        if (!line) continue
        const message = JSON.parse(line) as RpcResponse
        this.messages.push(message)
        if (message.id !== null && message.id !== undefined) {
          const waiter = this.pending.get(message.id)
          if (waiter) {
            this.pending.delete(message.id)
            waiter.resolve(message)
          }
        }
      }
    })
  }

  sendRaw(line: string) {
    this.child.stdin.write(`${line}\n`)
  }

  request(method: string, params?: unknown): Promise<RpcResponse> {
    const id = this.nextId++
    const promise = new Promise<RpcResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`timeout waiting for ${method}`))
      }, 8000)
      const original = resolve
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          original(value)
        },
        reject,
      })
    })
    this.sendRaw(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    return promise
  }

  async tool(name: string, args: Record<string, unknown> = {}) {
    const response = await this.request('tools/call', { name, arguments: args })
    expect(response.error).toBeUndefined()
    const result = response.result as { content: Array<{ type: string; text: string }>; isError: boolean }
    		const content = result.content[0]
		const text = content?.text ?? ''
		let parsed: Record<string, unknown> | null = null
		try {
			parsed = JSON.parse(text)
		} catch {
			parsed = null
		}
		return { result, text, json: parsed }
  }

  close() {
    this.child.kill()
  }
}

describe('MCP server analysis tools', () => {
  it('keeps the 13 existing tools and adds the 5 analysis tools with schemas', async () => {
    const client = new McpClient()
    try {
      const init = await client.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      })
      expect((init.result as { serverInfo: { name: string } }).serverInfo.name).toBe('realmlens')
      client.sendRaw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))

      const listed = await client.request('tools/list', {})
      const tools = (listed.result as { tools: Array<{ name: string; inputSchema: { required?: string[]; properties?: Record<string, unknown> } }> }).tools
      const names = tools.map((t) => t.name)
      const existing = [
        'get_transaction',
        'get_status',
        'get_execution_errors',
        'inspect_realm',
        'inspect_transaction',
        'get_execution_trace',
        'get_execution_logs',
        'inspect_state_changes',
        'diagnose_transaction',
        'list_networks',
        'compare_traces',
        'inspect_trace_state',
        'inspect_trace_call_graph',
      ]
      for (const name of existing) expect(names).toContain(name)
      expect(names).toHaveLength(18)
      const added = ['explain_failure', 'gas_hotspots', 'state_changes_detailed', 'security_findings', 'suggest_fix']
      for (const name of added) {
        const tool = tools.find((t) => t.name === name)
        expect(tool, name).toBeTruthy()
        expect(tool?.inputSchema.required).toContain('traceId')
      }
      expect(tools.find((t) => t.name === 'gas_hotspots')?.inputSchema.properties).toHaveProperty('top')
      expect(tools.find((t) => t.name === 'security_findings')?.inputSchema.properties).toHaveProperty('realm')
    } finally {
      client.close()
    }
  })

  it('calls the analysis API for each new tool and returns evidence', async () => {
    const client = new McpClient()
    try {
      requests.length = 0
      const diagnosis = await client.tool('explain_failure', { traceId: 'xrealm' })
      expect(diagnosis.result.isError).toBe(false)
      expect(diagnosis.json?.traceId).toBe('xrealm')
      expect((diagnosis.json?.evidence as unknown[]).length).toBe(1)
      expect(requests.at(-1)).toBe('/api/analysis/diagnosis?traceId=xrealm')

      const gas = await client.tool('gas_hotspots', { traceId: 'xrealm', top: 5 })
      expect(gas.result.isError).toBe(false)
      expect(gas.json?.measurement).toBe('measured')
      expect(requests.at(-1)).toBe('/api/analysis/gas?traceId=xrealm&top=5')

      const state = await client.tool('state_changes_detailed', { traceId: 'xrealm' })
      expect(state.result.isError).toBe(false)
      expect(state.json?.available).toBe(true)
      expect(requests.at(-1)).toBe('/api/analysis/state?traceId=xrealm')

      const security = await client.tool('security_findings', { traceId: 'xrealm', realm: 'gno.land/r/demo/rlbank' })
      expect(security.result.isError).toBe(false)
      const securityUrl = new URL(requests.at(-1) ?? '', 'http://localhost')
      expect(securityUrl.pathname).toBe('/api/analysis/security')
      expect(securityUrl.searchParams.get('realm')).toBe('gno.land/r/demo/rlbank')

      const fix = await client.tool('suggest_fix', { traceId: 'xrealm' })
      expect(fix.result.isError).toBe(false)
      const suggestions = fix.json?.suggestions as Array<{ label: string }>
      expect(suggestions[0]?.label).toBe('recommendation, not a verified fix')
      expect(requests.at(-1)).toBe('/api/analysis/suggest-fix?traceId=xrealm')
    } finally {
      client.close()
    }
  })

  it('preserves existing tools and their interfaces', async () => {
    const client = new McpClient()
    try {
      requests.length = 0
      const networks = await client.tool('list_networks', {})
      expect(networks.result.isError).toBe(false)
      expect((networks.json?.networks as unknown[]).length).toBe(1)
      expect(requests.at(-1)).toBe('/api/networks')

      const missingTx = await client.tool('get_transaction', { hash: 'ghost' })
      expect(missingTx.result.isError).toBe(true)
      expect(missingTx.text).toContain('No transaction with that hash.')
      expect(requests.at(-1)).toContain('/api/transaction?hash=ghost')
    } finally {
      client.close()
    }
  })

  it('validates tool arguments and reports API errors as tool errors', async () => {
    const client = new McpClient()
    try {
      requests.length = 0
      const noId = await client.tool('explain_failure', {})
      expect(noId.result.isError).toBe(true)
      expect(noId.text).toContain('A local trace id is required.')

      const badTop = await client.tool('gas_hotspots', { traceId: 'xrealm', top: 0 })
      expect(badTop.result.isError).toBe(true)
      expect(badTop.text).toContain('top must be a whole number from 1 to 100.')

      const badRealm = await client.tool('security_findings', { traceId: 'xrealm', realm: 'bad realm' })
      expect(badRealm.result.isError).toBe(true)
      expect(badRealm.text).toContain('realm must be a gno.land package path.')

      const badId = await client.tool('state_changes_detailed', { traceId: '../etc' })
      expect(badId.result.isError).toBe(true)
      expect(badId.text).toContain('characters that no trace file uses')

      const unknown = await client.tool('not_a_tool', {})
      expect(unknown.result.isError).toBe(true)
      expect(unknown.text).toContain('Unknown tool: not_a_tool')
      expect(requests).toHaveLength(0)
    } finally {
      client.close()
    }
  })

  it('answers malformed JSON lines with a JSON-RPC parse error', async () => {
    const client = new McpClient()
    try {
      client.sendRaw('{not json')
      const deadline = Date.now() + 4000
      while (Date.now() < deadline) {
        const found = client.messages.find((m) => m.error?.code === -32700)
        if (found) {
          expect(found.error?.message).toBe('Parse error')
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      throw new Error('no parse error response')
    } finally {
      client.close()
    }
  })
})
