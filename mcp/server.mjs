#!/usr/bin/env node
/**
 * RealmLens MCP server.
 *
 * Speaks the Model Context Protocol over stdio (newline-delimited JSON-RPC 2.0)
 * and calls the RealmLens HTTP API, so there is exactly one implementation of
 * the Gno parsing logic. Read-only: no tool signs or broadcasts a transaction.
 *
 * Configure with:
 *   REALMLENS_API_URL   default http://127.0.0.1:3000
 *   REALMLENS_NETWORK   default mainnet
 */

import { createInterface } from 'node:readline'

const API_URL = (process.env.REALMLENS_API_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '')
const DEFAULT_NETWORK = process.env.REALMLENS_NETWORK || 'mainnet'
const SERVER_INFO = { name: 'realmlens', version: '0.1.0' }
const PROTOCOL_VERSION = '2025-06-18'

const NETWORK_SCHEMA = {
  type: 'string',
  enum: ['mainnet', 'testnet', 'local'],
  description: 'Gno network to query. Defaults to the server setting.',
}

const TOOLS = [
  {
    name: 'get_transaction',
    description:
      'Full RealmLens view of a Gno transaction: decoded messages, per-message status, events, gas, error, block header and balance changes.',
    inputSchema: {
      type: 'object',
      properties: {
        hash: { type: 'string', description: 'Base64 or hex transaction hash, or a gnoweb /tx link.' },
        network: NETWORK_SCHEMA,
      },
      required: ['hash'],
    },
  },
  {
    name: 'get_status',
    description: 'Status, block height, gas and error type for one Gno transaction. Small response.',
    inputSchema: {
      type: 'object',
      properties: {
        hash: { type: 'string' },
        network: NETWORK_SCHEMA,
      },
      required: ['hash'],
    },
  },
  {
    name: 'get_execution_errors',
    description:
      'Error details for a failed Gno transaction: node error type, message, raw log, and the messages that ran.',
    inputSchema: {
      type: 'object',
      properties: {
        hash: { type: 'string' },
        network: NETWORK_SCHEMA,
      },
      required: ['hash'],
    },
  },
  {
    name: 'inspect_realm',
    description:
      'Realm information from abci_query: named values, render availability, and the rendered Markdown.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'gno.land/r/... or gno.land/p/... path.' },
        network: NETWORK_SCHEMA,
      },
      required: ['path'],
    },
  },
  {
    name: 'inspect_transaction',
    description:
      'Read-only transaction inspection from the node: status, block, gas, messages, events, error and balance changes. Each fact is labelled with its source. Never returns a VM call trace.',
    inputSchema: {
      type: 'object',
      properties: {
        hash: { type: 'string', description: 'Base64 or hex transaction hash, or a gnoweb /tx link.' },
        network: NETWORK_SCHEMA,
      },
      required: ['hash'],
    },
  },
  {
    name: 'get_execution_trace',
    description:
      'Locally captured VM trace for a trace id, produced by gnolens. The Gno RPC does not provide traces, so this tool says so when no local trace exists.',
    inputSchema: {
      type: 'object',
      properties: {
        hash: { type: 'string', description: 'Trace id, normally the transaction hash used with gnolens -tx.' },
      },
      required: ['hash'],
    },
  },
  {
    name: 'get_execution_logs',
    description:
      'Execution logs from two separate sources: per-message result logs and events from the node, and LOG nodes from a local VM trace when one exists. The sources are never merged.',
    inputSchema: {
      type: 'object',
      properties: {
        hash: { type: 'string' },
        network: NETWORK_SCHEMA,
      },
      required: ['hash'],
    },
  },
  {
    name: 'inspect_state_changes',
    description:
      'State changes that can be observed: bank balance changes before and after the block from abci_query, plus the failing frame variable dump from a local VM trace when one exists.',
    inputSchema: {
      type: 'object',
      properties: {
        hash: { type: 'string' },
        network: NETWORK_SCHEMA,
      },
      required: ['hash'],
    },
  },
  {
    name: 'diagnose_transaction',
    description:
      'AI explanation of a Gno transaction. The result is labelled as inference and grounded in the chain data.',
    inputSchema: {
      type: 'object',
      properties: {
        hash: { type: 'string' },
        network: NETWORK_SCHEMA,
      },
      required: ['hash'],
    },
  },
  {
    name: 'list_networks',
    description: 'Configured Gno networks and whether each RPC is reachable right now.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'compare_traces',
    description:
      'Compares two recorded local executions with the Go comparison engine: aligned operation counts, inserted and removed operations, the first divergence and per-realm state changes.',
    inputSchema: {
      type: 'object',
      properties: {
        traceA: { type: 'string', description: 'Trace id of the first recording.' },
        traceB: { type: 'string', description: 'Trace id of the second recording.' },
      },
      required: ['traceA', 'traceB'],
    },
  },
  {
    name: 'inspect_trace_state',
    description:
      'State diff of one local recording: which package names changed, from which value to which value, and whether the trace files match their manifest.',
    inputSchema: {
      type: 'object',
      properties: {
        traceId: { type: 'string', description: 'Trace id of the recording.' },
      },
      required: ['traceId'],
    },
  },
  {
    name: 'inspect_trace_call_graph',
    description:
      'Cross-realm call graph of one local recording: realms in call order, the function edges between them and the call depth at each edge.',
    inputSchema: {
      type: 'object',
      properties: {
        traceId: { type: 'string', description: 'Trace id of the recording.' },
      },
      required: ['traceId'],
    },
  },
  {
    name: 'explain_failure',
    description:
      'Evidence-backed diagnosis of a recorded local trace: did it fail, by panic or out of gas, which operations and state changes support that, and what gas was measured. Deterministic; no model is called. Every observation cites trace evidence.',
    inputSchema: {
      type: 'object',
      properties: {
        traceId: { type: 'string', description: 'Trace id of the local recording.' },
      },
      required: ['traceId'],
    },
  },
  {
    name: 'gas_hotspots',
    description:
      'Gas breakdown of a metered local trace: gas by function, by realm and the most expensive operations. An unmetered trace says so and claims no cost.',
    inputSchema: {
      type: 'object',
      properties: {
        traceId: { type: 'string', description: 'Trace id of the local recording.' },
        top: { type: 'integer', minimum: 1, maximum: 100, description: 'How many expensive operations to list (default 10).' },
      },
      required: ['traceId'],
    },
  },
  {
    name: 'state_changes_detailed',
    description:
      'Package state changes grouped by the call that owned them, from call-boundary store snapshots (gnolens -callstates). When snapshots are absent it says so and falls back to the recorded before/after diffs.',
    inputSchema: {
      type: 'object',
      properties: {
        traceId: { type: 'string', description: 'Trace id of the local recording.' },
      },
      required: ['traceId'],
    },
  },
  {
    name: 'security_findings',
    description:
      'Security findings for a local trace: confirmed observations from the recorded run (for example a cross-realm call or state changed before failure) and heuristic warnings from static rules on local .gno source. Each finding is classified confirmed or heuristic with file, line and function.',
    inputSchema: {
      type: 'object',
      properties: {
        traceId: { type: 'string', description: 'Trace id of the local recording.' },
        realm: { type: 'string', description: 'Optional gno.land package path to restrict source rules to one realm.' },
      },
      required: ['traceId'],
    },
  },
  {
    name: 'suggest_fix',
    description:
      'Recommendations grounded in the recorded trace and local source: panic location, out-of-gas cause, cross-realm review, heuristic source warnings and the highest gas operation. Each suggestion is labelled a recommendation, not a verified fix, and cites the evidence it is based on.',
    inputSchema: {
      type: 'object',
      properties: {
        traceId: { type: 'string', description: 'Trace id of the local recording.' },
      },
      required: ['traceId'],
    },
  },
]

async function api(path, options = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    signal: AbortSignal.timeout(60_000),
  })
  const text = await response.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    body = { raw: text }
  }
  if (!response.ok) {
    const message = body?.message || body?.error || `HTTP ${response.status}`
    throw new Error(`${message} (${API_URL}${path})`)
  }
  return body
}

function pickNetwork(args) {
  const value = typeof args?.network === 'string' ? args.network : DEFAULT_NETWORK
  return ['mainnet', 'testnet', 'local'].includes(value) ? value : DEFAULT_NETWORK
}

function requireHash(args) {
  if (!args || typeof args.hash !== 'string' || !args.hash.trim()) {
    throw new Error('A transaction hash is required.')
  }
  return args.hash.trim()
}

function requireTraceId(args) {
  if (!args || typeof args.traceId !== 'string' || !args.traceId.trim()) {
    throw new Error('A local trace id is required.')
  }
  const id = args.traceId.trim()
  if (!/^[A-Za-z0-9_.:~-]+$/.test(id)) {
    throw new Error('The trace id has characters that no trace file uses.')
  }
  return id
}

async function requireBundle(traceId) {
  const bundle = await fetchTrace(traceId)
  if (!bundle) {
    throw new Error(`No local trace for ${traceId}. Capture one with gnolens -ops.`)
  }
  return bundle
}

function summarize(tx) {
  return {
    hash: tx.hash,
    network: tx.network,
    chainId: tx.chainId,
    status: tx.status,
    block: tx.block,
    gasUsed: tx.gasUsed,
    gasWanted: tx.gasWanted,
    fee: tx.fee,
    messages: tx.messages.map((message) => ({
      kind: message.kind,
      realmPath: message.realmPath,
      function: message.functionName,
      args: message.args,
      sender: message.sender,
      coins: message.coins,
    })),
    events: tx.events,
    error: tx.error,
    balances: tx.balances,
    warnings: tx.warnings,
    hasCallTrace: tx.hasCallTrace,
  }
}

async function fetchTransaction(hash, network) {
  const data = await api(`/api/transaction?hash=${encodeURIComponent(hash)}&network=${network}`)
  return data.data
}

/** Returns null when no local trace exists for the id. */
async function fetchTrace(traceId) {
  const response = await fetch(`${API_URL}/api/trace/${encodeURIComponent(traceId)}`, {
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) return null
  const body = await response.json()
  if (!Array.isArray(body?.files) || body.files.length === 0) return null
  return body
}

function traceLogs(bundle) {
  const logs = []
  const visit = (nodes, file) => {
    for (const node of nodes ?? []) {
      const step = node.step ?? {}
      if (step.function && !step.call && step.line === 0 && step.file === '') {
        logs.push({ message: step.function, program: file.program, depth: file.depth })
      }
      visit(node.children, file)
    }
  }
  for (const file of bundle.files) visit(file.nodes, file)
  return logs
}

function traceCallTree(bundle) {
  const nodes = []
  const visit = (entries, depth, file) => {
    for (const node of entries ?? []) {
      const step = node.step ?? {}
      if (step.call && step.line > 0) {
        nodes.push({
          function: step.function,
          file: step.file,
          line: step.line,
          realm: step.realm ?? file.program,
          depth,
        })
      }
      visit(node.children, depth + 1, file)
    }
  }
  for (const file of bundle.files) visit(file.nodes, 0, file)
  return nodes
}

async function callTool(name, args) {
  switch (name) {
    case 'get_transaction': {
      const hash = requireHash(args)
      const data = await api(
        `/api/transaction?hash=${encodeURIComponent(hash)}&network=${pickNetwork(args)}`,
      )
      return summarize(data.data)
    }
    case 'get_status': {
      const hash = requireHash(args)
      const data = await api(
        `/api/transaction?hash=${encodeURIComponent(hash)}&network=${pickNetwork(args)}`,
      )
      const tx = data.data
      return {
        hash: tx.hash,
        network: tx.network,
        status: tx.status,
        height: tx.block.height,
        time: tx.block.time,
        gasUsed: tx.gasUsed,
        gasWanted: tx.gasWanted,
        errorType: tx.error?.type ?? null,
        errorMessage: tx.error?.message ?? null,
      }
    }
    case 'get_execution_errors': {
      const hash = requireHash(args)
      const data = await api(
        `/api/transaction?hash=${encodeURIComponent(hash)}&network=${pickNetwork(args)}`,
      )
      const tx = data.data
      if (tx.status === 'success') {
        return { hash: tx.hash, status: 'success', error: null, note: 'This transaction did not fail.' }
      }
      return {
        hash: tx.hash,
        status: tx.status,
        error: tx.error,
        messages: tx.messages,
        events: tx.events,
      }
    }
    case 'inspect_realm': {
      if (!args?.path) throw new Error('A realm path is required.')
      return api(
        `/api/realm?path=${encodeURIComponent(args.path)}&network=${pickNetwork(args)}`,
      ).then((data) => ({
        info: data.info,
        renderMarkdown: data.render?.ok ? data.render.markdown : null,
        renderError: data.render?.ok ? null : data.render?.error,
      }))
    }
    case 'inspect_transaction': {
      const hash = requireHash(args)
      const network = pickNetwork(args)
      const tx = await fetchTransaction(hash, network)
      return {
        hash: tx.hash,
        network: tx.network,
        chainId: tx.chainId,
        status: tx.status,
        block: tx.block,
        gasUsed: tx.gasUsed,
        gasWanted: tx.gasWanted,
        fee: tx.fee,
        messages: tx.messages,
        events: tx.events,
        error: tx.error,
        balances: tx.balances,
        warnings: tx.warnings,
        vmTrace: {
          available: false,
          reason: 'The Gno RPC does not expose a VM call trace. Use get_execution_trace with a locally captured trace id.',
        },
      }
    }
    case 'get_execution_trace': {
      const traceId = requireHash(args)
      const bundle = await fetchTrace(traceId)
      if (!bundle) {
        return {
          traceId,
          available: false,
          reason:
            'No local trace exists for this id. Gno RPC nodes do not expose VM traces, so gnolens must run first with the same -tx id.',
          command: `gnolens -pkg ./myrealm -pkgpath gno.land/r/demo/myrealm -tx ${traceId}`,
        }
      }
      return {
        traceId: bundle.traceId,
        available: true,
        source: 'local GnoVM trace captured by gnolens',
        files: bundle.files.map((file) => ({
          filename: file.filename,
          program: file.program,
          depth: file.depth,
          instruction: file.instructionNumber,
        })),
        calls: traceCallTree(bundle),
        warnings: bundle.warnings,
      }
    }
    case 'get_execution_logs': {
      const hash = requireHash(args)
      const network = pickNetwork(args)
      const tx = await fetchTransaction(hash, network)
      const bundle = await fetchTrace(hash)
      return {
        hash: tx.hash,
        network: tx.network,
        status: tx.status,
        nodeLogs: tx.logs.map((line) => ({
          kind: line.kind,
          messageIndex: line.messageIndex ?? null,
          success: line.success ?? null,
          message: line.message ?? null,
          raw: line.raw,
        })),
        nodeEvents: tx.events,
        vmTraceLogs: bundle
          ? { available: true, source: 'local GNOVM trace', logs: traceLogs(bundle) }
          : {
              available: false,
              reason: 'No local trace exists for this hash. RPC does not provide VM logs.',
            },
      }
    }
    case 'inspect_state_changes': {
      const hash = requireHash(args)
      const network = pickNetwork(args)
      const tx = await fetchTransaction(hash, network)
      const bundle = await fetchTrace(hash)
      return {
        hash: tx.hash,
        network: tx.network,
        blockHeight: tx.block.height,
        balances: tx.balances,
        balanceSource: 'abci_query bank/balances at the block before and after the transaction',
        events: tx.events,
        failingFrameVariables:
          bundle && bundle.errorData
            ? {
                available: true,
                source: 'local GNOVM trace state dump',
                variables: bundle.errorData,
              }
            : {
                available: false,
                reason: bundle
                  ? 'The local trace has no state dump, which means the run did not fail.'
                  : 'No local trace exists for this hash.',
              },
        note: 'Gno RPC does not expose per-key store writes. Balance changes are derived from bank queries and events.',
      }
    }
    case 'diagnose_transaction': {
      const hash = requireHash(args)
      const data = await api('/api/diagnose', {
        method: 'POST',
        body: JSON.stringify({ hash, network: pickNetwork(args) }),
      })
      return data.diagnosis
    }
    case 'list_networks': {
      return api('/api/networks')
    }
    case 'compare_traces': {
      const a = typeof args?.traceA === 'string' ? args.traceA.trim() : ''
      const b = typeof args?.traceB === 'string' ? args.traceB.trim() : ''
      if (!a || !b) throw new Error('Both traceA and traceB are required.')
      if (a === b) throw new Error('traceA and traceB must be different.')
      const report = await api(`/api/trace-compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`)
      return {
        a: report.ops.a,
        b: report.ops.b,
        source: 'Go comparison engine over the recorded operation files; nothing was re-run',
        stepsA: report.ops.stepsA,
        stepsB: report.ops.stepsB,
        same: report.ops.same,
        changed: report.ops.changed,
        inserted: report.ops.inserted,
        removed: report.ops.removed,
        firstDivergence: report.ops.firstDivergence,
        gasComparable: report.ops.gasComparable,
        firstChange: report.ops.firstChange ?? null,
        stateChanges: report.state,
        rows: report.ops.rows.filter((row) => row.kind !== 'same').slice(0, 200),
        truncated: report.ops.truncated,
      }
    }
    case 'inspect_trace_state': {
      const traceId = requireTraceId(args)
      const bundle = await requireBundle(traceId)
      const diffs = Array.isArray(bundle.stateDiffs) ? bundle.stateDiffs : []
      return {
        traceId,
        source: 'local GNOVM trace state diff',
        integrity: bundle.integrity ?? { manifest: false },
        changedRealmCount: diffs.length,
        realms: diffs.map((diff) => ({
          realm: diff.realm,
          changes: diff.changes ?? [],
        })),
        note:
          diffs.length === 0
            ? 'This run wrote no state diff, or the run changed no stored value.'
            : 'Values are read from package block values before and after the run.',
      }
    }
    case 'inspect_trace_call_graph': {
      const traceId = requireTraceId(args)
      const bundle = await requireBundle(traceId)
      const nodes = traceCallTree(bundle)
      const realms = []
      const edges = []
      const seenRealms = new Set()
      let previous = null
      for (const node of nodes) {
        if (!seenRealms.has(node.realm)) {
          seenRealms.add(node.realm)
          realms.push(node.realm)
        }
        if (previous) {
          edges.push({
            from: `${previous.realm}.${previous.function}`,
            to: `${node.realm}.${node.function}`,
            depth: node.depth,
            file: node.file,
            line: node.line,
          })
        }
        previous = node
      }
      return {
        traceId,
        source: 'local GNOVM trace node tree',
        realms,
        callCount: nodes.length,
        edges,
        note:
          'Edges come from the call tree, which merges repeated identical steps. Exact invocation counts are on the web page, counted from the opcode record.',
      }
    }
    case 'explain_failure': {
      const traceId = requireTraceId(args)
      return api(`/api/analysis/diagnosis?traceId=${encodeURIComponent(traceId)}`)
    }
    case 'gas_hotspots': {
      const traceId = requireTraceId(args)
      const query = new URLSearchParams({ traceId })
      if (args?.top !== undefined) {
        if (!Number.isInteger(args.top) || args.top < 1 || args.top > 100) {
          throw new Error('top must be a whole number from 1 to 100.')
        }
        query.set('top', String(args.top))
      }
      return api(`/api/analysis/gas?${query.toString()}`)
    }
    case 'state_changes_detailed': {
      const traceId = requireTraceId(args)
      return api(`/api/analysis/state?traceId=${encodeURIComponent(traceId)}`)
    }
    case 'security_findings': {
      const traceId = requireTraceId(args)
      const query = new URLSearchParams({ traceId })
      if (args?.realm !== undefined) {
        if (typeof args.realm !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_./~-]{0,199}$/.test(args.realm.trim())) {
          throw new Error('realm must be a gno.land package path.')
        }
        query.set('realm', args.realm.trim())
      }
      return api(`/api/analysis/security?${query.toString()}`)
    }
    case 'suggest_fix': {
      const traceId = requireTraceId(args)
      return api(`/api/analysis/suggest-fix?traceId=${encodeURIComponent(traceId)}`)
    }
    default:
      throw new Error(`Unknown tool: ${name}`)
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function result(id, value) {
  send({ jsonrpc: '2.0', id, result: value })
}

function error(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

async function handle(request) {
  const { id, method, params } = request

  if (method === 'initialize') {
    return result(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions:
        'Read-only Gno.land tools. Use inspect_transaction for node data, get_execution_trace only for locally captured VM traces, get_execution_logs for both log sources, inspect_state_changes for balances and the failing-frame dump, and inspect_realm for packages. diagnose_transaction is labelled inference. For local traces, explain_failure, gas_hotspots, state_changes_detailed, security_findings and suggest_fix return deterministic results with structured evidence; suggest_fix results are recommendations, not verified fixes.',
    })
  }

  if (method === 'notifications/initialized' || method === 'initialized') {
    return null
  }

  if (method === 'ping') {
    return result(id, {})
  }

  if (method === 'tools/list') {
    return result(id, { tools: TOOLS })
  }

  if (method === 'tools/call') {
    const name = params?.name
    const args = params?.arguments ?? {}
    try {
      const value = await callTool(name, args)
      return result(id, {
        content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        isError: false,
      })
    } catch (toolError) {
      const message = toolError instanceof Error ? toolError.message : String(toolError)
      return result(id, {
        content: [{ type: 'text', text: `RealmLens error: ${message}` }],
        isError: true,
      })
    }
  }

  return error(id, -32601, `Method not found: ${method}`)
}

const rl = createInterface({ input: process.stdin, terminal: false })

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let request
  try {
    request = JSON.parse(trimmed)
  } catch {
    error(null, -32700, 'Parse error')
    return
  }

  // A batch is allowed by JSON-RPC; answer each entry.
  const requests = Array.isArray(request) ? request : [request]
  for (const entry of requests) {
    if (!entry || typeof entry !== 'object') continue
    if (entry.id === undefined || entry.id === null) {
      // Notification: run it, send nothing.
      void handle(entry).catch(() => {})
      continue
    }
    void handle(entry).catch((caught) => {
      error(entry.id, -32603, caught instanceof Error ? caught.message : 'Internal error')
    })
  }
})

rl.on('close', () => process.exit(0))
