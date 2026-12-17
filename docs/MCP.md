# MCP server

`mcp/server.mjs` exposes RealmLens to an MCP client over stdio. It calls the
local HTTP API, so the parsing logic exists once. No tool signs, broadcasts or
changes state.

## Start

```bash
npm run dev          # terminal 1
npm run mcp          # terminal 2, speaks MCP on stdio
```

Client configuration:

```json
{
  "mcpServers": {
    "realmlens": {
      "command": "node",
      "args": ["/absolute/path/to/realmlens/mcp/server.mjs"],
      "env": {
        "REALMLENS_API_URL": "http://127.0.0.1:3000",
        "REALMLENS_NETWORK": "mainnet"
      }
    }
  }
}
```

`REALMLENS_API_URL` is needed when the app does not run on port 3000.
`REALMLENS_NETWORK` sets the default network (`mainnet`, `testnet`, `local`).

## Tools

| Tool | Input | Returns |
| --- | --- | --- |
| `inspect_transaction` | `hash`, `network?` | Status, gas, messages, events, balances, block |
| `get_execution_trace` | `traceId`, `dir?` | Local VM trace tree, or a clear "no trace" answer |
| `inspect_realm` | `path`, `network?` | Realm named values and render output |
| `get_execution_logs` | `hash` or `traceId` | Node logs and events, and trace LOG nodes, in separate fields |
| `inspect_state_changes` | `hash` or `traceId` | Balance before/after, plus the failing-frame dump |
| `get_transaction` | `hash`, `network?` | Raw normalized transaction model |
| `get_status` | `network?` | Chain id, height, reachability |
| `get_execution_errors` | `hash` or `traceId` | Parsed errors with hints |
| `diagnose_transaction` | `hash`, `network?` | Explanation, marked as inference |
| `list_networks` | none | Known networks and endpoints |
| `compare_traces` | `traceA`, `traceB` | Aligned operation counts, inserted/removed rows, first divergence, state changes |
| `inspect_trace_state` | `traceId` | Per-realm before/after values and manifest status |
| `inspect_trace_call_graph` | `traceId` | Realms in call order, function edges, depth |
| `explain_failure` | `traceId` | Evidence-backed failure diagnosis; old traces read error-node text |
| `gas_hotspots` | `traceId`, `top?` (1..100) | Gas by function and realm, hot operations, measurement type |
| `state_changes_detailed` | `traceId` | State changes grouped by call, or `available: false` with the reason |
| `security_findings` | `traceId`, `realm?` | Confirmed trace findings and heuristic source rules |
| `suggest_fix` | `traceId` | Recommendations, each labelled `recommendation, not a verified fix` |

The trace tools read local recordings only. They return a clear error when
a recording does not exist or has no operation record. The five analysis tools
call `/api/analysis/*` and return the same JSON as the route, including the
`evidence` list. Each new tool validates `traceId` and optional arguments
before it calls the API; a bad value returns a tool error and no request.

Full reference: [docs/ANALYSIS.md](docs/ANALYSIS.md).

## Example: compare two runs

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": { "name": "compare_traces", "arguments": { "traceA": "statedemo", "traceB": "statedemo" } }
}
```

The answer includes `stepsA`, `stepsB`, `same`, `changed`, `firstDivergence`
and `rows` with `kind` set to `changed`, `inserted` or `removed`. A run without
an operation record gives the error "Trace ... has no operation record".

## Honesty rules

- `get_execution_trace` never invents a trace. Without a local trace file it says
  so, and points at `gnolens`.
- Chain logs and trace logs stay in separate fields, so a client can tell which
  source answered.
- `diagnose_transaction` sets `inference: true`.
- The five analysis tools never cite evidence that is not in the trace. Each
  evidence item names the trace and the recorded operation, state change,
  finding or failure fact. Suggestions are labelled `recommendation, not a
  verified fix`.
- `gas_hotspots` on an unmetered run gives the unmetered label and no gas
  numbers. `suggest_fix` and `explain_failure` on an old failing trace without
  metadata say that the error text came from the trace error node.

## Test (2026-12-14, after the trace folder rename)

Setup: `npm run build`, then `REALMLENS_TRACE_DIR=/tmp/rl-mcp-traces npx next
start -p 3145`. Traces were generated first with `gnolens`: `demoerr` (panic, 27 steps, plus
the `_error.json` dump) and `demomain` (cross-realm call). A scripted MCP client
then spoke stdio to the server.

Result:

```
MCP_OK tools=10 traceCalls=3 realmNames=95 nodeLogs=2 nodeEvents=2
       balances=1 msgs=2
```

| Assertion | Result |
| --- | --- |
| `tools/list` returns 10 tools, including the 5 required | pass |
| 2026-12-14: `tools/list` returns 13 tools; the 3 trace tools were called through MCP Inspector CLI and a separate stdio client | pass |
| `inspect_transaction` on mainnet tx `4FjW3GQ9...` | `success`, 2 messages |
| `get_execution_trace` with `demomain` | `available: true`, 1 file, 3 calls |
| `get_execution_trace` with an unknown id | `available: false` (no invented trace) |
| `inspect_realm` on `gno.land/r/gnoswap/order/dca` | 95 named values |
| `get_execution_logs` | 2 node logs, 2 events, separate `vmTraceLogs` field |
| `inspect_state_changes` | 1 balance row with `delta` |

The trace folder change is covered: the app read the new `realmlens-traces`
default, and `REALMLENS_TRACE_DIR` pointed at a different folder for this run.

### Phase 2 automated test (2026-12-17)

`mcp/__tests__/server.test.ts` spawns `node mcp/server.mjs` with a fake HTTP
API on a local port. It checks:

| Assertion | Result |
| --- | --- |
| `tools/list` returns 18 tools: the 13 old tools plus the 5 analysis tools | pass |
| Each new tool calls the right `/api/analysis/*` path and passes `top`/`realm` | pass |
| `suggest_fix` keeps the `recommendation, not a verified fix` label | pass |
| Old tools (`list_networks`, `get_transaction`) keep their behavior | pass |
| Bad `traceId`, `top`, `realm`, unknown tool: tool error, no API call | pass |
| Malformed JSON line returns JSON-RPC error `-32700` | pass |
