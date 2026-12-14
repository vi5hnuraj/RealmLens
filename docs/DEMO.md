# Reproducible demo

This is the demo used for the hackathon. Every number below was measured in
this workspace, on 2026-12-13, with the commands shown.

Nothing in the demo needs a private key. The local trace comes from a real
GnoVM run, and the network views are read-only RPC reads.

---

## 0. Requirements

| Tool | Version used | Check |
| --- | --- | --- |
| Node.js | 22 | `node --version` |
| Go | 1.26.5 | `go version` |
| npm | 10 | `npm --version` |

The Go module downloads `github.com/gnolang/gno v1.8.1` on the first build.

---

## 1. Install (clean checkout)

```bash
cd realmlens
npm install
cp .env.example .env.local        # optional; AI needs a key, everything else works without
cd gnolens && go build ./... && cd ..
```

Build check:

```bash
npm run build
# Route (app)
# /                     /
# /realm/[...path]      /transaction/[hash]
# /trace/[hash]         /api/realm  /api/trace/[hash]  /api/transaction ...
```

---

## 2. Capture a local VM trace

`gnolens` runs a Gno package with the VM debugger hook and writes trace files in
trace files. The fixtures are real Gno packages under `gnolens/testdata`.

```bash
cd gnolens

# A cross-realm call: rlmain calls rlbank.Deposit twice.
go run ./cmd/gnolens \
  -pkg ./testdata/rlmain -pkgpath gno.land/r/demo/rlmain \
  -dep gno.land/r/demo/rlbank=./testdata/rlbank \
  -tx demomain -out /tmp/rl-traces

# A failing run: index out of range.
go run ./cmd/gnolens \
  -pkg ./testdata/execerror -pkgpath gno.land/r/demo/execerror \
  -tx demoerr -out /tmp/rl-traces

# A recovered panic plus state mutation.
go run ./cmd/gnolens \
  -pkg ./testdata/state -pkgpath gno.land/r/demo/state \
  -tx demostat -out /tmp/rl-traces
```

Measured output for `demomain`:

```
bank deposit 5 total 5
bank deposit 5 total 10
main sees total 15
{
  "exitError": null,
  "files": ["/tmp/rl-traces/demomain_0_gno.land~r~demo~rlmain_0.json"],
  "package": "gno.land/r/demo/rlmain",
  "panic": "",
  "sections": 1,
  "steps": 23,
  "traceId": "demomain"
}
```

Measured output for `demoerr`:

```
"panic": "runtime error: slice index out of bounds: 7 (len=3)",
"files": [ ".../execerror_0_..._0.json", ".../execerror_0_..._error.json" ]
```

The second file is the failing-frame variable dump. It is named `_error.json`
because that is the trace file name. It is not an RPC error object.

---

## 3. Start the app

```bash
cd realmlens
REALMLENS_TRACE_DIR=/tmp/rl-traces \
REALMLENS_TRACE_SOURCE_ROOTS="gno.land/r/demo/rlmain=$PWD/gnolens/testdata/rlmain:gno.land/r/demo/rlbank=$PWD/gnolens/testdata/rlbank" \
npm run dev                      # http://127.0.0.1:3000
```

A source root may be a plain directory, or `pkgpath=dir`. The second form
matters when two packages have a file with the same name: `main.gno` in
`rlmain` and in `rlbank` are different files, and the `realm` value on a step
selects the right one.

Open:

| Page | What to look at |
| --- | --- |
| `/trace/demomain` | CALL tree, source line for each step, `realm rlbank` badges on the crossing calls |
| `/trace/demoerr` | ERROR node with the VM error text, variable dump |
| `/trace/demostat` | LOG nodes for three `println` calls, including the recovered panic |
| `/realm/gno.land/r/gnoswap/order/dca?network=mainnet` | Named values and rendered Markdown from RPC |
| `/transaction/4FjW3GQ9K51IkX6Fv5PWQEpztQp8mVsJmL2wNWjH1PE%3D?network=mainnet` | Two messages, events, gas, balance change |

The trace page states that the trace is a local GnoVM run. The transaction page
states that RPC has no VM trace.

---

## 4. Onyx testnet

Onyx (`onyx-1`) is the public Gno testnet: `https://rpc.onyx.testnets.gno.land`.

A real transaction from block 1835723:

```
YYic5PLY4VRlvjvrqmoZ1kPR63Bu+SGPl7irRIzcg2E=
```

Open:

```
/transaction/YYic5PLY4VRlvjvrqmoZ1kPR63Bu%2BSGPl7irRIzcg2E%3D?network=testnet
```

Measured result at demo time:

- status `success`, chain `onyx-1`, height 1835723
- gas used 13135689, wanted 25000000
- one `/vm.m_call` message, args `["6", "A tidal wave of wanderers…"]`
- 2 events (`AnswerGiven`)
- balance before `41757601ugnot`, after `41656500ugnot`, delta `-101101`
- warning: this node has the transaction index off, so lookups work by exact
  hash only

The hash above is the SHA-256 of the raw transaction bytes. `block.data.txs`
returns the raw bytes, so hash them before lookup; the app rejects a raw
transaction byte string with `INVALID_HASH` on purpose.

---

## 5. MCP server

```bash
REALMLENS_API_URL=http://127.0.0.1:3000 node mcp/server.mjs
```

A client configuration:

```json
{
  "mcpServers": {
    "realmlens": {
      "command": "node",
      "args": ["/absolute/path/to/realmlens/mcp/server.mjs"],
      "env": { "REALMLENS_API_URL": "http://127.0.0.1:3000", "REALMLENS_NETWORK": "mainnet" }
    }
  }
}
```

The five required tools were exercised over stdio against the running app:

| Tool | Result |
| --- | --- |
| `inspect_transaction` | Real Onyx transaction: status, block, gas, messages, events, error, balances, `vmTrace.available=false` |
| `get_execution_trace` | `demotx` returned 27 call nodes and the log list; unknown id returned `available=false` with the gnolens command |
| `get_execution_logs` | Node logs and events, plus local trace LOG nodes, in separate fields |
| `inspect_state_changes` | Balance before/after from `abci_query`, failing-frame variables from the local trace |
| `inspect_realm` | `gno.land/r/gnoswap/order/dca` named values and render status |

---

## 6. Limits of the demo

1. The RPC has no VM call trace. The trace views work only for `gnolens` runs.
2. The testnet node has no transaction index. Search by exact hash only.
3. `vm/qpkg_json` returns names, not values or types.
4. Historical balances can be pruned; the UI then reports the source as
   unavailable instead of zero.
5. The trace captures scalar locals only. Composite values show their type;
   printing them would call `Eval` and re-enter the tracer.
