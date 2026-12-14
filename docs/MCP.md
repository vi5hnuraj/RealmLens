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

## Honesty rules

- `get_execution_trace` never invents a trace. Without a local trace file it says
  so, and points at `gnolens`.
- Chain logs and trace logs stay in separate fields, so a client can tell which
  source answered.
- `diagnose_transaction` sets `inference: true`.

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
| `inspect_transaction` on mainnet tx `4FjW3GQ9...` | `success`, 2 messages |
| `get_execution_trace` with `demomain` | `available: true`, 1 file, 3 calls |
| `get_execution_trace` with an unknown id | `available: false` (no invented trace) |
| `inspect_realm` on `gno.land/r/gnoswap/order/dca` | 95 named values |
| `get_execution_logs` | 2 node logs, 2 events, separate `vmTraceLogs` field |
| `inspect_state_changes` | 1 balance row with `delta` |

The trace folder change is covered: the app read the new `realmlens-traces`
default, and `REALMLENS_TRACE_DIR` pointed at a different folder for this run.
